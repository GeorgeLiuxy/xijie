"""Run from this directory with unittest. Set ELYNEAR_TEST_ENCODER_DIR for real inference."""

import contextlib
import http.client
import io
import json
import math
import os
from pathlib import Path
import tempfile
import threading
import unittest

from artifacts import MODEL_ID, verify
from server import Encoder, HOST, LocalServer, MAX_BYTES, parse


@contextlib.contextmanager
def running(encoder):
    with LocalServer(0, encoder) as server:
        thread = threading.Thread(target=server.serve_forever, args=(0.05,), daemon=True)
        thread.start()
        try:
            yield server.server_port
        finally:
            server.shutdown()
            thread.join()


def post(port, data, headers=None, path="/embed"):
    raw = data if isinstance(data, bytes) else json.dumps(data, ensure_ascii=False).encode()
    client = http.client.HTTPConnection(HOST, port, timeout=30)
    try:
        client.request("POST", path, raw, {"Content-Type": "application/json", **(headers or {})})
        response = client.getresponse()
        assert response.getheader("Cache-Control") == "no-store"
        return response.status, json.loads(response.read())
    finally:
        client.close()


class ProtocolTests(unittest.TestCase):
    payload = {"kind": "query", "texts": ["PRIVATE_TEST_TEXT"]}

    def test_rejects_bad_requests_without_echo_or_inference(self):
        with running(None) as port:
            for request in [b"\xff", b'{"kind":"query","texts":["\\ud800"]}', b'[' * 1200,
                            [], {**self.payload, "extra": True}, {**self.payload, "kind": "chat"},
                            *[{"kind": "query", "texts": v} for v in
                              [[], [None], [" "], ["\0"], ["x" * 4097], ["s"] * 17, "abc"]]]:
                self.assertEqual(post(port, request), (400, {}))
            for header in [{"Origin": "null"}, {"Host": "rebind.example"}, {"Sec-Fetch-Site": "cross-site"},
                           {"Referer": "https://outside.example/"}, {"Forwarded": "for=unknown"}]:
                self.assertEqual(post(port, b"", header), (403, {}))
            self.assertEqual(post(port, b"", {"Content-Type": "text/plain"}), (415, {}))
            # Reject the declaration before reading. Sending the oversized
            # body anyway can reset the connection before the client reads 413.
            self.assertEqual(post(port, b"", {"Content-Length": str(MAX_BYTES + 1)}), (413, {}))
            self.assertEqual(post(port, b"", path="/embed?text=PRIVATE_TEST_TEXT"), (404, {}))

    def test_accepts_unicode_boundary(self):
        data = {"kind": "passage", "texts": ["🌧" * 4096] * 16}
        raw = json.dumps(data, ensure_ascii=False).encode()
        self.assertLess(len(raw), MAX_BYTES)
        self.assertEqual(parse(raw), ("passage", data["texts"]))

    def test_errors_do_not_log_inputs(self):
        class Broken:
            def encode(self, kind, text):
                raise RuntimeError(text)
        sink = io.StringIO()
        with running(Broken()) as port, contextlib.redirect_stdout(sink), contextlib.redirect_stderr(sink):
            self.assertEqual(post(port, self.payload), (503, {}))
        self.assertEqual(sink.getvalue(), "")

    def test_corrupt_files_fail_closed(self):
        with tempfile.TemporaryDirectory() as tmp:
            file = Path(tmp) / "tokenizer.json"
            file.write_bytes(b"corrupt")
            with self.assertRaises(ValueError):
                verify(file, "tokenizer.json")


@unittest.skipUnless(os.getenv("ELYNEAR_TEST_ENCODER_DIR"), "set ELYNEAR_TEST_ENCODER_DIR for verified model")
class RealModelTests(unittest.TestCase):
    def test_retrieves_cross_language_and_preserves_the_tail(self):
        model = Encoder(Path(os.environ["ELYNEAR_TEST_ENCODER_DIR"]))
        with running(model) as port:
            def encode(kind, texts):
                status, result = post(port, {"kind": kind, "texts": texts})
                self.assertEqual(status, 200)
                self.assertEqual(result["model"], MODEL_ID)
                self.assertEqual(len(result["vectors"]), len(texts))
                for value in result["vectors"]:
                    self.assertEqual(len(value), 384)
                    self.assertAlmostEqual(math.hypot(*value), 1.0, places=6)
                return result["vectors"]

            passages = [
                "那天我们在沙滩上捡到一只流浪小猫，我给它起名为米糕。",
                "最近我胃不好，医生嘱咐少吃辛辣食物。",
                "我在公司遇到麻烦时，希望你先耐心听我说完，不用急着给建议。",
                "我最近想学会弹钢琴。",
            ]
            queries = ["猫咪的名字？", "How do you comfort me when work goes badly?"]
            docs = encode("passage", passages)
            questions = encode("query", queries)
            for query, expected in zip(questions, [0, 2]):
                scores = [sum(a * b for a, b in zip(query, doc)) for doc in docs]
                self.assertEqual(scores.index(max(scores)), expected)
            self.assertEqual(encode("passage", passages[:1]), docs[:1])
            head = "天气很好。" * 200
            left, right = encode("passage", [head + passages[0] * 12, head + passages[2] * 12])
            self.assertGreater(math.dist(left, right), 0.01)


if __name__ == "__main__":
    unittest.main()
