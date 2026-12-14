"""Prepare Kokoro v1.1 Chinese and English voices for the local Android preview."""
import argparse
import hashlib
import http.client
import io
from pathlib import Path
import tarfile
import time
import urllib.request

MODEL = "kokoro-int8-multi-lang-v1_1"
URL = f"https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/{MODEL}.tar.bz2"
# Pinned to the upstream release asset, including the voice bank and pronunciation rules.
SHA256 = "259c9c8bc906d6078e4e0570421885dabb68b539c2f970fcbb890a58eeaf3e9c"
SIZE = 147052523
CACHE = Path(__file__).resolve().parents[1] / f".tmp/role-tts/{MODEL}.tar.bz2"
FILES = {"model.int8.onnx", "voices.bin", "tokens.txt", "lexicon-us-en.txt", "lexicon-zh.txt",
         "phone-zh.fst", "date-zh.fst", "number-zh.fst", "LICENSE", "README.md",
         "espeak-ng-data/phondata", "espeak-ng-data/phontab", "espeak-ng-data/phonindex",
         "espeak-ng-data/intonations", "espeak-ng-data/en_dict", "espeak-ng-data/cmn_dict"}


def download():
    data = bytearray()
    failures = 0
    while len(data) < SIZE:
        start = len(data)
        end = min(SIZE, start + 1024 * 1024) - 1
        req = urllib.request.Request(URL, headers={"Range": f"bytes={start}-{end}"})
        try:
            with urllib.request.urlopen(req, timeout=60) as response:
                if response.status == 200 and start == 0:
                    data.extend(response.read(SIZE + 1))
                elif response.headers.get("Content-Range") == f"bytes {start}-{end}/{SIZE}":
                    data.extend(response.read())
                else:
                    raise ValueError("Unexpected range from the Kokoro model host")
        except http.client.IncompleteRead as error:
            data.extend(error.partial)
        except (OSError, http.client.HTTPException):
            pass
        failures = failures + 1 if start == len(data) else 0
        if failures >= 5:
            raise RuntimeError(f"Could not fetch {URL} at byte {start}")
        if failures:
            time.sleep(failures)
    return data


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--offline", action="store_true", help="Only use the local, verified archive.")
    parser.add_argument("--assets-dir", type=Path, help="Root of the bundled preview assets.")
    args = parser.parse_args()
    cached = CACHE.is_file()
    if args.offline and not cached:
        parser.error(f"Missing {CACHE}. Run mobile/prepare-local-tts.py once with network access.")
    data = CACHE.read_bytes() if cached else download()
    if len(data) != SIZE or hashlib.sha256(data).hexdigest() != SHA256:
        parser.error(f"Unexpected Kokoro archive digest. Check {CACHE} before continuing.")
    if not cached:
        CACHE.parent.mkdir(parents=True, exist_ok=True)
        temp = CACHE.with_suffix(".part")
        temp.write_bytes(data)
        temp.replace(CACHE)
    if args.assets_dir:
        target = args.assets_dir / "offline/tts"
        target.mkdir(parents=True, exist_ok=True)
        expected = {f"{MODEL}/{name}": name for name in FILES}
        with tarfile.open(fileobj=io.BytesIO(data), mode="r|bz2") as archive:
            for member in archive:
                if not member.isfile() or not member.name.startswith(f"{MODEL}/"):
                    continue
                name = member.name[len(MODEL) + 1:]
                if member.name not in expected and not name.startswith("espeak-ng-data/"):
                    continue
                path = (target / name).resolve()
                if not path.is_relative_to(target.resolve()):
                    parser.error(f"Invalid path in voice archive: {name}")
                path.parent.mkdir(parents=True, exist_ok=True)
                with archive.extractfile(member) as src:
                    path.write_bytes(src.read())
                expected.pop(member.name, None)
        if expected:
            parser.error(f"Missing archive entries: {sorted(expected)}")
    print("Verified Kokoro INT8 multilingual v1.1", SHA256)


if __name__ == "__main__":
    main()
