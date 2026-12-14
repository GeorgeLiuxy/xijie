"""Fetch the pinned Android ARM64 chat runtime and weights for local preview."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import argparse
import hashlib
import http.client
import shutil
import time
import urllib.request

OUT = Path(__file__).resolve().parents[1] / ".tmp/offline-chat"
ASSETS = OUT / "assets/offline/chat"
MODEL = ASSETS / "qwen.gguf"
LENGTH = 491400032
DIGEST = "74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db"
REPO = "Qwen/Qwen2.5-0.5B-Instruct-GGUF"
REV = "9217f5db79a29953eb74d5343926648285ec7e67"
WEIGHT = "qwen2.5-0.5b-instruct-q4_k_m.gguf"
URLS = [
    f"https://huggingface.co/{REPO}/resolve/{REV}/{WEIGHT}",
    f"https://modelscope.cn/models/{REPO}/resolve/master/{WEIGHT}",
    f"https://hf-mirror.com/{REPO}/resolve/main/{WEIGHT}",
]
FILES = [
    (OUT / "llama-android-0.1.1.aar", "https://repo.maven.apache.org/maven2/dev/ffmpegkit-maintained/llama-android/0.1.1/llama-android-0.1.1.aar", "fdccf04c77de470004d7e54679bb918074ee9dbf31ea75af8c014d19c31e7501"),
    (ASSETS / "LICENSE.llama", "https://raw.githubusercontent.com/ffmpegkit-maintained/llama-android/main/LICENSE", "e10e3d37bbc2731fe88c808d998f6b5d840bd94d30b4651dd79381f69c93730a"),
    (ASSETS / "LICENSE.cpp", "https://raw.githubusercontent.com/ggml-org/llama.cpp/b9878/LICENSE", "94f29bbed6a22c35b992c5c6ebf0e7c92f13b836b90f36f461c9cf2f0f1d010d"),
    (ASSETS / "LICENSE.qwen", f"https://huggingface.co/{REPO}/resolve/{REV}/LICENSE", "832dd9e00a68dd83b3c3fb9f5588dad7dcf337a0db50f7d9483f310cd292e92e"),
]


def matches(path, expected):
    if not path.is_file():
        return False
    h = hashlib.sha256()
    with path.open("rb") as src:
        for chunk in iter(lambda: src.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest() == expected


def fetch_part(start):
    end = min(start + 4 * 1024 * 1024, LENGTH)
    part = OUT / f"chunk-{start}.part"
    for attempt in range(15):
        offset = part.stat().st_size if part.exists() else 0
        if offset == end - start:
            return part
        if offset > end - start:
            part.unlink()
            offset = 0
        source = URLS[(attempt + start // 4194304) % len(URLS)]
        request = urllib.request.Request(source, headers={"Range": f"bytes={start + offset}-{end - 1}"})
        try:
            with urllib.request.urlopen(request, timeout=35) as response:
                if response.headers.get("Content-Range") != f"bytes {start + offset}-{end - 1}/{LENGTH}":
                    raise ValueError("Server failed range validation")
                with part.open("ab") as dst:
                    shutil.copyfileobj(response, dst)
            if part.stat().st_size == end - start:
                return part
        except (OSError, ValueError, http.client.HTTPException) as error:
            print(start, attempt, type(error).__name__, flush=True)
            time.sleep(1)
    raise RuntimeError(f"Could not fetch chunk {start}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--offline', action='store_true')
    parser.add_argument('--assets-dir', type=Path)
    args = parser.parse_args()
    if args.offline:
        selected = [(path, digest) for path, _, digest in FILES] + [(MODEL, DIGEST)]
        for path, digest in selected:
            if not matches(path, digest):
                parser.error(f'Missing or invalid {path.name}. Run mobile/prepare-local-chat.py to verify the cache.')
        if args.assets_dir:
            target = args.assets_dir / 'offline/chat'
            target.mkdir(parents=True, exist_ok=True)
            for path, _ in selected:
                if path.parent == ASSETS:
                    shutil.copyfile(path, target / path.name)
        return
    if args.assets_dir:
        parser.error('Staging requires --offline')
    ASSETS.mkdir(parents=True, exist_ok=True)
    for path, url, digest in FILES:
        if matches(path, digest):
            continue
        tmp = OUT / (path.name + ".part")
        with urllib.request.urlopen(url, timeout=50) as src, tmp.open("wb") as dst:
            shutil.copyfileobj(src, dst)
        if not matches(tmp, digest):
            raise RuntimeError(f"Invalid hash for {path.name}")
        tmp.replace(path)
    if matches(MODEL, DIGEST):
        return
    with ThreadPoolExecutor(10) as pool:
        parts = list(pool.map(fetch_part, range(0, LENGTH, 4 * 1024 * 1024)))
    tmp = OUT / "qwen.verified.part"
    with tmp.open("wb") as dst:
        for part in parts:
            with part.open("rb") as src:
                shutil.copyfileobj(src, dst)
    if not matches(tmp, DIGEST):
        for part in parts:
            part.unlink()
        raise RuntimeError("Invalid model hash")
    tmp.replace(MODEL)
    for part in parts:
        part.unlink()
    print("Verified", MODEL, DIGEST)


if __name__ == "__main__":
    main()
