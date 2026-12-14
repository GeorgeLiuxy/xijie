"""Pinned static assets. Only the explicit preparation command uses the network."""

import argparse
import hashlib
import os
from pathlib import Path
import tempfile
import urllib.request


REVISION = "761b726dd34fb83930e26aab4e9ac3899aa1fa78"
MODEL_ID = f"multilingual-e5-small-q8-{REVISION[:8]}-v1"
FILES = {
    "tokenizer.json": (17082730, "0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39"),
    "onnx/model_quantized.onnx": (118308185, "f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193"),
}


def verify(path: Path, name: str):
    length, digest = FILES[name]
    if not path.is_file() or path.stat().st_size != length:
        raise ValueError(f"Missing or incomplete model asset: {name}")
    with path.open("rb") as src:
        if hashlib.file_digest(src, "sha256").hexdigest() != digest:
            raise ValueError(f"Unexpected model asset digest: {name}")


def prepare(directory: Path):
    directory.mkdir(parents=True, exist_ok=True)
    for name, (length, _) in FILES.items():
        dest = directory / Path(name).name
        if dest.exists():
            verify(dest, name)
            continue
        url = f"https://huggingface.co/Xenova/multilingual-e5-small/resolve/{REVISION}/{name}"
        with tempfile.TemporaryDirectory(dir=directory) as staging:
            part = Path(staging) / dest.name
            with urllib.request.urlopen(url, timeout=90) as response, part.open("wb") as output:
                while chunk := response.read(1024 * 1024):
                    if output.tell() + len(chunk) > length:
                        raise ValueError(f"Oversized model asset: {name}")
                    output.write(chunk)
            verify(part, name)
            os.replace(part, dest)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--model-dir", required=True, type=Path)
    prepare(parser.parse_args().model_dir)
    print(MODEL_ID, "verified")
