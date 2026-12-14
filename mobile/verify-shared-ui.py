"""Compare the Android and iOS web release and optionally check the deployed site."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
from http.client import HTTPException
import json
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import quote, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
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


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, request, response, status, message, headers, new_url):
        return None


SCRIPT_CONTENT_TYPES = {"application/javascript", "text/javascript", "application/ecmascript", "text/ecmascript"}
EXPECTED_CONTENT_TYPES = {
    ".html": {"text/html"},
    ".js": SCRIPT_CONTENT_TYPES,
    ".mjs": SCRIPT_CONTENT_TYPES,
    ".css": {"text/css"},
}


def deployed_match(origin, url_path, expected):
    request = Request(origin + url_path, headers={
        "Accept-Encoding": "identity",
        "Cache-Control": "no-cache",
    })
    try:
        with build_opener(NoRedirect()).open(request, timeout=8) as response:
            if response.status != 200:
                return f"{url_path}: HTTP {response.status}"
            allowed = EXPECTED_CONTENT_TYPES.get(expected.suffix.lower())
            if allowed and response.headers.get_content_type() not in allowed:
                return f"{url_path}: wrong Content-Type for the packaged file"
            # Limit the read to the known package size plus a byte so an HTML
            # error page or unexpectedly large response cannot inflate the check.
            limit = expected.stat().st_size
            remaining = limit + 1
            actual = hashlib.sha256()
            while remaining and (chunk := response.read(min(1024 * 1024, remaining))):
                actual.update(chunk)
                remaining -= len(chunk)
            with expected.open("rb") as local:
                if remaining != 1 or actual.digest() != digest(local):
                    return f"{url_path}: deployed bytes differ from the packaged release"
    except HTTPError as exc:
        exc.close()
        return f"{url_path}: HTTP {exc.code}"
    except (OSError, HTTPException):
        return f"{url_path}: failed to reach the site"
    return None


def verify_deployed(origin, public, files):
    for route in ("/", "/?action=delete-account"):
        failure = deployed_match(origin, route, public / "index.html")
        if failure:
            raise ValueError(failure)
    paths = [(f"/{quote(name, safe='/')}", public / name) for name in sorted(files - {"index.html"})]
    with ThreadPoolExecutor(max_workers=4) as executor:
        differences = list(filter(None, executor.map(lambda path: deployed_match(origin, *path), paths)))
    if differences:
        raise ValueError("\n".join(differences))
    print(f"Matched {len(files)} deployed web files and the account deletion entry at {origin}.")


def compare(apk, ios, check_deployed=False):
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
    if check_deployed:
        verify_deployed(android_origin, public, ios_files)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("apk", type=Path)
    parser.add_argument("ios", type=Path, help="built .app or mobile/ios/App/Generated")
    parser.add_argument("--check-deployed", action="store_true",
                        help="also compare the site at the common service origin using verified HTTPS")
    args = parser.parse_args()
    try:
        compare(args.apk, args.ios, check_deployed=args.check_deployed)
    except (OSError, KeyError, ValueError) as exc:
        parser.exit(1, f"{exc}\n")
