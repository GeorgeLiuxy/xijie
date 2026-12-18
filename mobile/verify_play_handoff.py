"""Fetch or check the exact, already signed Elynear Play candidate. Never writes to GitHub or Play."""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import zipfile

from native_auth_package_checks import protobuf_manifest, verify_auth_manifest

HERE = Path(__file__).resolve().parent
REPO = "GeorgeLiuxy/xijie"
TAG = "elynear-play-1.0.2-20261218"
NAME = "xijie-20261218-signed.aab"
DEFAULT_FILE = HERE / "artifacts" / NAME
PACKAGE, VERSION, CODE = "app.elysium.xijie", "1.0.2", 20261218
SIZE = 23_706_102
SHA256 = "5bf1c8bd086bdaf7e550fe9b9a527d3ce71454be011f9968caf771afe48b7a68"
INDEX_SHA256 = "fed93811ff403a2fde95974ea2321e9511905f799428bc2e7dee1235dca547cf"
UPLOAD_CERT = "dee72d029a030c852883e683d14c6f2665b2cca692375fc5000532a4493645f0"


def gh_get(endpoint, binary=False):
    executable = shutil.which("gh")
    if not executable:
        raise ValueError("Install GitHub CLI and sign in, or verify a manually downloaded file.")
    accept = "application/octet-stream" if binary else "application/vnd.github+json"
    result = subprocess.run(
        [executable, "api", "--hostname", "github.com", "--method", "GET",
         "-H", "Accept: " + accept, f"repos/{REPO}/{endpoint}"],
        capture_output=True, timeout=300,
    )
    if result.returncode:
        raise ValueError("GitHub read failed. Check gh auth status and repository write access.")
    return result.stdout


def asset_id(releases):
    matches = [r for r in releases if r.get("tag_name") == TAG]
    if len(matches) != 1 or matches[0].get("draft") is not True:
        raise ValueError("Expected a single matching draft. Check the account and repository access.")
    assets = matches[0]["assets"]
    if len(assets) != 1:
        raise ValueError("Unexpected number of draft assets.")
    asset = assets[0]
    if (asset.get("name") != NAME or asset.get("state") != "uploaded"
            or asset.get("size") != SIZE or asset.get("digest") not in (None, "sha256:" + SHA256)
            or type(asset.get("id")) is not int or asset["id"] <= 0):
        raise ValueError("Unexpected draft asset. Stop before uploading to Play.")
    return asset["id"]


def check_bytes(data):
    if len(data) != SIZE or hashlib.sha256(data).hexdigest() != SHA256:
        raise ValueError("File size or SHA-256 differs from the signed 20261218 candidate.")
    with zipfile.ZipFile(io.BytesIO(data)) as bundle:
        manifest = protobuf_manifest(bundle.read("base/manifest/AndroidManifest.xml"))
        attrs = manifest["attrs"]
        if (attrs["package"], attrs["android:versionName"], attrs["android:versionCode"]) != (PACKAGE, VERSION, CODE):
            raise ValueError("Android package or version mismatch.")
        verify_auth_manifest(manifest, PACKAGE, play=False, push=True)
        config = json.loads(bundle.read("base/assets/capacitor.config.json"))
        if config["appId"] != PACKAGE or config["android"]["appendUserAgent"] != "ElynearMarket/global ElynearRelease/free-v1":
            raise ValueError("Unexpected release profile.")
        if hashlib.sha256(bundle.read("base/assets/public/index.html")).hexdigest() != INDEX_SHA256:
            raise ValueError("Unexpected bundled web entry.")


def download(path):
    if path.exists() or path.is_symlink():
        raise ValueError("Destination already exists. Run without --download to verify it.")
    # Drafts have no public tag lookup. Read the authenticated releases list instead.
    releases = json.loads(gh_get("releases?per_page=100"))
    data = gh_get(f"releases/assets/{asset_id(releases)}", binary=True)
    check_bytes(data)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("xb") as out:
        out.write(data)


def verify(path, signature):
    if not path.is_file() or path.stat().st_size != SIZE:
        raise ValueError("Missing file or unexpected size. Supply the signed AAB or use --download.")
    check_bytes(path.read_bytes())
    if signature:
        home = os.environ.get("JAVA_HOME")
        java = Path(home) / "bin" / ("java.exe" if os.name == "nt" else "java") if home else shutil.which("java")
        if not java:
            raise ValueError("Set JAVA_HOME to a JDK 17 or newer for --signature.")
        subprocess.run([str(java), str(HERE / "android" / "VerifyBundleSignature.java"),
                        str(path), UPLOAD_CERT], check=True, timeout=180)
    print(f"OK  {PACKAGE}  {VERSION} ({CODE})  global free  |  SHA-256 {SHA256}")
    print("Upload certificate and signed entries verified." if signature else
          "Pinned file hash verified. Add --signature for a JDK signature check.")
    print(path.resolve())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", nargs="?", type=Path, default=DEFAULT_FILE, help="Existing signed AAB")
    parser.add_argument("--download", action="store_true", help="Read the draft via gh into mobile/artifacts")
    parser.add_argument("--signature", action="store_true", help="Also verify signed entries with the JDK")
    args = parser.parse_args()
    if args.download and args.file != DEFAULT_FILE:
        parser.error("--download uses the ignored mobile/artifacts directory only")
    if not __debug__:
        parser.error("Run without Python optimization so all manifest checks are enabled.")
    try:
        if args.download:
            download(DEFAULT_FILE)
        verify(args.file, args.signature)
    except (ValueError, OSError, KeyError, AssertionError, subprocess.SubprocessError, zipfile.BadZipFile) as exc:
        sys.exit(f"STOP  {exc}")


if __name__ == "__main__":
    main()
