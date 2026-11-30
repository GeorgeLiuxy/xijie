"""Compare the shared web release in an Android APK and an iOS .app or Generated directory."""
import argparse
import hashlib
import json
from pathlib import Path
from urllib.parse import urlsplit
from zipfile import ZipFile


def service_origin(raw):
    config = json.loads(raw.decode("utf-8-sig"))
    server = config["server"]
    url = server["url"]
    parsed = urlsplit(url)
    if (parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password
            or parsed.path not in ("", "/") or parsed.query or parsed.fragment):
        raise ValueError("Expected a first-party HTTPS service origin")
    if server.get("errorPath") != "release-offline.html":
        raise ValueError("Expected the platform release offline page")
    return url.rstrip("/")


def shared_files(files):
    files = set(files)
    if not {"index.html", "release-offline.html"} <= files or not any(
            name.startswith("assets/") and name.endswith(".js") for name in files):
        raise ValueError("Incomplete web release (entry point, JavaScript or offline page missing)")
    files.remove("release-offline.html")
    return files


def digest(stream):
    result = hashlib.sha256()
    for chunk in iter(lambda: stream.read(1024 * 1024), b""):
        result.update(chunk)
    return result.digest()


def compare(apk, ios):
    prefix = "assets/public/"
    with ZipFile(apk) as archive:
        android_origin = service_origin(archive.read("assets/capacitor.config.json"))
        ios_origin = service_origin((ios / "capacitor.config.json").read_bytes())
        if android_origin != ios_origin:
            raise ValueError(f"Service origins differ: Android {android_origin}, iOS {ios_origin}")
        android_files = shared_files(name[len(prefix):] for name in archive.namelist()
                                     if name.startswith(prefix) and not name.endswith("/"))
        public = ios / "public"
        ios_files = shared_files(file.relative_to(public).as_posix() for file in public.rglob("*") if file.is_file())
        differences = []
        for name in sorted(android_files | ios_files):
            if name not in ios_files:
                differences.append(f"Only in Android: {name}")
            elif name not in android_files:
                differences.append(f"Only in iOS: {name}")
            else:
                with archive.open(prefix + name) as left, (public / name).open("rb") as right:
                    if digest(left) != digest(right):
                        differences.append(f"Different contents: {name}")
        if differences:
            raise ValueError("\n".join(differences))
        print(f"Matched {len(android_files)} shared web files and service origin {android_origin}.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("apk", type=Path)
    parser.add_argument("ios", type=Path, help="built .app or mobile/ios/App/Generated")
    args = parser.parse_args()
    try:
        compare(args.apk, args.ios)
    except (OSError, KeyError, ValueError) as exc:
        parser.exit(1, f"{exc}\n")
