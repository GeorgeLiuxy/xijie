"""Local-only E5 inference for Elynear Memories. No remote inference or text cache."""

import argparse
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
from threading import BoundedSemaphore, Lock
from time import monotonic

os.environ["TOKENIZERS_PARALLELISM"] = "false"
os.environ["HF_HUB_OFFLINE"] = "1"

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

from artifacts import FILES, MODEL_ID, verify


HOST = "127.0.0.1"
MAX_BYTES = 272 * 1024


class Encoder:
    def __init__(self, directory: Path):
        for name in FILES:
            verify(directory / Path(name).name, name)
        self.tokenizer = Tokenizer.from_file(str(directory / "tokenizer.json"))
        self.prefixes = {kind: self.tokenizer.encode(kind + ":", add_special_tokens=False).ids
                         for kind in ("query", "passage")}
        ort.disable_telemetry_events()
        options = ort.SessionOptions()
        options.intra_op_num_threads = 2
        options.inter_op_num_threads = 1
        options.log_severity_level = 4
        self.lock = Lock()
        self.session = ort.InferenceSession(str(directory / "model_quantized.onnx"), options,
                                            providers=["CPUExecutionProvider"])

    def encode(self, kind: str, text: str):
        # Keep the tail of long memories. Repeat the E5 prefix in every window,
        # pool each unpadded sequence, then weight by the number of content tokens.
        prefix = self.prefixes[kind]
        tokens = self.tokenizer.encode(text.strip(), add_special_tokens=False).ids
        if not tokens:
            raise ValueError("Empty input")
        width = 512 - len(prefix) - 2
        total = np.zeros(384, dtype=np.float64)
        for start in range(0, len(tokens), width):
            chunk = tokens[start:start + width]
            ids = np.array([[0, *prefix, *chunk, 2]], dtype=np.int64)
            # Quantized activations depend on batch extrema. One input per run
            # also prevents unrelated items from changing a memory's vector.
            with self.lock:
                hidden, = self.session.run(["last_hidden_state"], {
                    "input_ids": ids, "attention_mask": np.ones_like(ids),
                    "token_type_ids": np.zeros_like(ids),
                })
            total += hidden[0].mean(axis=0) * len(chunk)
        norm = np.linalg.norm(total)
        if not np.isfinite(norm) or norm <= 0:
            raise RuntimeError("Invalid embedding")
        return (total / norm).tolist()


def parse(raw: bytes):
    data = json.loads(raw.decode("utf-8"))
    if not isinstance(data, dict) or set(data) != {"texts", "kind"} or data["kind"] not in ("query", "passage"):
        raise ValueError
    texts = data["texts"]
    if not isinstance(texts, list) or not 1 <= len(texts) <= 16:
        raise ValueError
    for text in texts:
        if not isinstance(text, str) or not text.strip() or len(text) > 4096 or "\0" in text:
            raise ValueError
        text.encode("utf-8", errors="strict")  # Reject isolated escaped surrogates.
    return data["kind"], texts


class Handler(BaseHTTPRequestHandler):
    timeout = 4

    def log_message(self, *args):
        pass

    def send_error(self, code, *args):
        self.reply(code)

    def reply(self, code, vectors=None):
        body = b"{}" if vectors is None else json.dumps(
            {"model": MODEL_ID, "vectors": vectors}, allow_nan=False, separators=(",", ":")
        ).encode()
        self.close_connection = True
        self.send_response_only(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        if self.path != "/embed":
            return self.reply(404)
        if (self.client_address[0] != HOST or self.headers.get_all("Host") != [f"{HOST}:{self.server.server_port}"]
                or any(h in self.headers for h in ("Origin", "Referer", "Sec-Fetch-Site", "Forwarded", "X-Forwarded-For"))):
            return self.reply(403)
        if ("Transfer-Encoding" in self.headers or "Content-Encoding" in self.headers
                or self.headers.get_content_type() != "application/json"):
            return self.reply(415)
        lengths = self.headers.get_all("Content-Length", [])
        if len(lengths) != 1 or not lengths[0].isascii() or not lengths[0].isdigit():
            return self.reply(400)
        if len(lengths[0]) > 6 or int(lengths[0]) > MAX_BYTES:
            return self.reply(413)
        try:
            raw = self.rfile.read(int(lengths[0]))
            if len(raw) != int(lengths[0]):
                return self.reply(400)
            kind, texts = parse(raw)
            vectors = [self.server.encoder.encode(kind, text) for text in texts]
        except (ValueError, RecursionError):
            return self.reply(400)
        except Exception:
            return self.reply(503)
        self.reply(200, vectors)


class LocalServer(ThreadingHTTPServer):
    def __init__(self, port, encoder):
        self.encoder = encoder
        self.capacity = BoundedSemaphore(4)
        self.arrivals = deque()
        super().__init__((HOST, port), Handler)

    def process_request(self, request, client_address):
        now = monotonic()
        while self.arrivals and self.arrivals[0] <= now - 1:
            self.arrivals.popleft()
        if len(self.arrivals) >= 32 or not self.capacity.acquire(blocking=False):
            try:
                request.sendall(b"HTTP/1.0 429 Too Many Requests\r\nContent-Length: 0\r\n\r\n")
            finally:
                self.shutdown_request(request)
            return
        self.arrivals.append(now)
        try:
            super().process_request(request, client_address)
        except Exception:
            self.capacity.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.capacity.release()

    def handle_error(self, request, client_address):
        # Avoid default traceback/error logging on disconnects.
        pass


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--model-dir", required=True, type=Path)
    parser.add_argument("--port", default=53149, type=int)
    options = parser.parse_args()
    with LocalServer(options.port, Encoder(options.model_dir)) as server:
        print(MODEL_ID, "ready", server.server_port, flush=True)
        server.serve_forever()
