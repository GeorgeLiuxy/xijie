"""Prepare bilingual ZipVoice Distill INT8 for the non-commercial Android preview."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import http.client
from pathlib import Path
import shutil
import tarfile
import tempfile
import time
import urllib.request


MODEL = "sherpa-onnx-zipvoice-distill-int8-zh-en-emilia"
VOCODER = "vocos_24khz.onnx"
RELEASES = "https://github.com/k2-fsa/sherpa-onnx/releases/download"
CACHE = Path(__file__).resolve().parents[1] / ".tmp/role-clone"
FILES = ("encoder.int8.onnx", "decoder.int8.onnx", "tokens.txt", "lexicon.txt")
ARCHIVE_SHA = "77219c8b40f4ee8d73a7f902305ff6c1128ef9b54461c41b4ca6ed890b6c2803"
VOCODER_SHA = "bcb3b970e384161c4d634f0bb9e999ff1c471b34c9bc0b1049a5014065ed3cc0"
NOTICE = """ZipVoice Distill INT8, Chinese and English, trained on Emilia
Pretrained weights by the ZipVoice authors (k2-fsa), CC BY-NC. Non-commercial use only.
https://huggingface.co/k2-fsa/ZipVoice
https://github.com/k2-fsa/ZipVoice
https://creativecommons.org/licenses/by-nc/4.0/
ONNX conversion and quantization distributed by the sherpa-onnx project.
https://github.com/k2-fsa/sherpa-onnx/releases/tag/tts-models
Vocos 24 kHz vocoder by Hubert Siuzdak, ONNX conversion distributed by sherpa-onnx.
https://huggingface.co/charactr/vocos-mel-24khz
https://github.com/k2-fsa/sherpa-onnx/releases/tag/vocoder-models
"""


def fetch_range(url, start, end, size):
    data = bytearray()
    for attempt in range(10):
        offset = start + len(data)
        request = urllib.request.Request(url, headers={"Range": f"bytes={offset}-{end}"})
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                if response.headers.get("Content-Range") != f"bytes {offset}-{end}/{size}":
                    raise ValueError(f"Unexpected response range for {url}")
                data.extend(response.read())
        except http.client.IncompleteRead as error:
            data.extend(error.partial)
        except (OSError, http.client.HTTPException):
            pass
        if len(data) == end - start + 1:
            return data
        time.sleep(min(attempt + 1, 5))
    raise RuntimeError(f"Could not fetch {url} at byte {start + len(data)}")


def verified_file(url, size, sha, offline):
    path = CACHE / url.rsplit("/", 1)[1]
    if not path.is_file():
        if offline:
            raise FileNotFoundError(f"Missing {path}. Run mobile/prepare-local-clone.py once online.")
        CACHE.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=CACHE) as directory:
            temp = Path(directory) / path.name
            chunk = 1024 * 1024
            with temp.open("wb") as out, ThreadPoolExecutor(max_workers=6) as pool:
                def get(start):
                    return fetch_range(url, start, min(start + chunk, size) - 1, size)

                for block in pool.map(get, range(0, size, chunk)):
                    out.write(block)
            verify(temp, size, sha)
            temp.replace(path)
    else:
        verify(path, size, sha)
    return path


def verify(path, size, sha):
    with path.open("rb") as source:
        digest = hashlib.file_digest(source, "sha256").hexdigest()
    if path.stat().st_size != size or digest != sha:
        raise ValueError(f"Unexpected size or SHA-256 for {path}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--offline", action="store_true", help="Only use verified local files.")
    parser.add_argument("--assets-dir", type=Path, help="Root of the bundled Android assets.")
    args = parser.parse_args()
    archive = verified_file(f"{RELEASES}/tts-models/{MODEL}.tar.bz2", 109162785, ARCHIVE_SHA, args.offline)
    vocoder = verified_file(f"{RELEASES}/vocoder-models/{VOCODER}", 54157409, VOCODER_SHA, args.offline)
    if args.assets_dir:
        target = args.assets_dir / "offline/clone"
        target.mkdir(parents=True, exist_ok=True)
        # Use the existing Kokoro espeak-ng-data directory. Never package example voices.
        expected = {f"{MODEL}/{name}": name for name in FILES}
        with tarfile.open(archive, mode="r|bz2") as bundle:
            for member in bundle:
                if member.isfile() and member.name in expected:
                    filename = expected.pop(member.name)
                    with bundle.extractfile(member) as src, (target / filename).open("wb") as out:
                        shutil.copyfileobj(src, out)
        if expected:
            parser.error(f"Missing archive entries: {sorted(expected)}")
        shutil.copyfile(vocoder, target / VOCODER)
        (target / "NOTICE.txt").write_text(NOTICE, encoding="utf-8", newline="\n")
    print("Verified ZipVoice Distill INT8 (non-commercial preview)", ARCHIVE_SHA)
    print("Verified Vocos 24 kHz", VOCODER_SHA)


if __name__ == "__main__":
    main()
