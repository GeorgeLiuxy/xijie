import argparse
import hashlib
import json
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import numpy as np
import sherpa_onnx
from decode import MAX_BYTES, MAX_PCM_BYTES, SAMPLE_RATE


INPUT_FORMATS = {
    'audio/webm': 'matroska',
    'video/webm': 'matroska',
    'audio/ogg': 'ogg',
    'audio/mp4': 'mov',
    'video/mp4': 'mov',
    'audio/aac': 'aac',
    'audio/wav': 'wav',
    'audio/x-wav': 'wav',
}
MODEL_SHA256 = 'c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51'
TOKENS_SHA256 = 'f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc'
VAD_SHA256 = '2623a2953f6ff3d2c1e61740c6cdb7168133479b267dfef114a4a3cc5bdd788f'


class TranscriptionError(Exception):
    def __init__(self, status, code):
        self.status = status
        self.code = code


def decode_audio(media_format, body):
    try:
        result = subprocess.run(
            [sys.executable, str(Path(__file__).with_name('decode.py')), media_format],
            input=body, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            timeout=8, check=False,
        )
    except subprocess.TimeoutExpired as error:
        raise TranscriptionError(400, 'ASR_AUDIO_UNREADABLE') from error
    except OSError as error:
        raise TranscriptionError(503, 'ASR_UNAVAILABLE') from error
    if result.returncode == 2:
        raise TranscriptionError(400, 'ASR_AUDIO_UNREADABLE')
    if result.returncode == 3 or len(result.stdout) > MAX_PCM_BYTES:
        raise TranscriptionError(413, 'ASR_AUDIO_TOO_LONG')
    if result.returncode:
        raise TranscriptionError(503, 'ASR_UNAVAILABLE')
    samples = np.frombuffer(result.stdout, dtype='<i2').astype(np.float32) / 32768.0
    if not samples.size:
        raise TranscriptionError(422, 'ASR_NO_SPEECH')
    return samples


def speech_detector(model):
    config = sherpa_onnx.VadModelConfig()
    config.sample_rate = SAMPLE_RATE
    config.silero_vad.model = str(model)
    config.silero_vad.threshold = 0.5
    config.silero_vad.min_speech_duration = 0.14
    config.silero_vad.min_silence_duration = 0.18
    buffer_seconds = MAX_PCM_BYTES / (2 * SAMPLE_RATE) + 2
    return sherpa_onnx.VoiceActivityDetector(config, buffer_seconds)


def has_speech(detector, samples):
    peak = float(np.max(np.abs(samples)))
    if not peak:
        return False
    # Normalize detector input without changing the audio passed to recognition.
    detector.reset()
    try:
        detector.accept_waveform(samples * np.float32(0.5 / peak))
        detector.flush()
        return not detector.empty()
    finally:
        detector.reset()


class TranscriptionWorker(ThreadingHTTPServer):
    def __init__(self, address, recognizer, detector):
        super().__init__(address, RequestHandler)
        self.recognizer = recognizer
        self.detector = detector
        self.transcription_slot = threading.BoundedSemaphore()

    def transcribe(self, body, media_format):
        samples = decode_audio(media_format, body)
        try:
            if not has_speech(self.detector, samples):
                raise TranscriptionError(422, 'ASR_NO_SPEECH')
            stream = self.recognizer.create_stream()
            stream.accept_waveform(SAMPLE_RATE, samples)
            self.recognizer.decode_stream(stream)
            text = stream.result.text.strip()
        except (RuntimeError, ValueError) as error:
            raise TranscriptionError(503, 'ASR_UNAVAILABLE') from error
        if not any(character.isalnum() for character in text):
            raise TranscriptionError(422, 'ASR_NO_SPEECH')
        return text

    def handle_error(self, request, client_address):
        # A client disconnect or an unexpected failure must not log its request.
        pass


class RequestHandler(BaseHTTPRequestHandler):
    timeout = 8

    def log_message(self, format, *args):
        pass

    def send_json(self, status, value):
        body = json.dumps(value, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == '/healthz':
            self.send_json(200, {'status': 'ready'})
        else:
            self.send_json(404, {'code': 'ASR_NOT_FOUND'})

    def do_POST(self):
        if self.path != '/transcribe':
            self.send_json(404, {'code': 'ASR_NOT_FOUND'})
            return
        try:
            text = self.read_and_transcribe()
        except TranscriptionError as error:
            self.send_json(error.status, {'code': error.code})
            return
        except TimeoutError:
            self.send_json(408, {'code': 'ASR_REQUEST_TIMEOUT'})
            return
        self.send_json(200, {'text': text})

    def read_and_transcribe(self):
        lengths = self.headers.get_all('Content-Length', [])
        if self.headers.get('Transfer-Encoding') or len(lengths) != 1:
            raise TranscriptionError(400, 'ASR_INVALID_LENGTH')
        length = lengths[0]
        if not length.isascii() or not length.isdecimal():
            raise TranscriptionError(400, 'ASR_INVALID_LENGTH')
        if len(length) > 8 or int(length) > MAX_BYTES:
            raise TranscriptionError(413, 'ASR_AUDIO_TOO_LARGE')
        length = int(length)
        if not length:
            raise TranscriptionError(422, 'ASR_NO_SPEECH')
        media_format = INPUT_FORMATS.get(self.headers.get_content_type())
        if media_format is None or self.headers.get('Content-Encoding'):
            raise TranscriptionError(415, 'ASR_UNSUPPORTED_AUDIO')
        if not self.server.transcription_slot.acquire(blocking=False):
            raise TranscriptionError(429, 'ASR_BUSY')
        try:
            body = self.rfile.read(length)
            if len(body) != length:
                raise TranscriptionError(400, 'ASR_INCOMPLETE_AUDIO')
            return self.server.transcribe(body, media_format)
        finally:
            self.server.transcription_slot.release()


def main():
    parser = argparse.ArgumentParser(description='Run the local SenseVoice transcription worker.')
    parser.add_argument('--model-dir', required=True, type=Path)
    parser.add_argument('--port', default=8796, type=int)
    parser.add_argument('--threads', default=4, type=int, choices=range(1, 9))
    args = parser.parse_args()
    model = args.model_dir / 'model.int8.onnx'
    tokens = args.model_dir / 'tokens.txt'
    vad = args.model_dir / 'silero_vad.onnx'
    if not model.is_file() or not tokens.is_file() or not vad.is_file():
        parser.error('model.int8.onnx, tokens.txt and silero_vad.onnx are required.')
    for path, expected in ((model, MODEL_SHA256), (tokens, TOKENS_SHA256), (vad, VAD_SHA256)):
        with path.open('rb') as source:
            if hashlib.file_digest(source, 'sha256').hexdigest() != expected:
                parser.error(f'{path.name} does not match the pinned distribution.')

    recognizer = sherpa_onnx.OfflineRecognizer.from_sense_voice(
        model=str(model), tokens=str(tokens), num_threads=args.threads,
        language='auto', use_itn=True, provider='cpu',
    )
    with TranscriptionWorker(('127.0.0.1', args.port), recognizer, speech_detector(vad)) as server:
        print(f'Voice worker ready on http://127.0.0.1:{server.server_port}', flush=True)
        server.serve_forever()


if __name__ == '__main__':
    main()
