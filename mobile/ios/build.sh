#!/bin/bash
set -euo pipefail

usage() {
  echo 'Usage: bash mobile/ios/build.sh simulator HTTPS_ORIGIN' >&2
  echo '       bash mobile/ios/build.sh archive HTTPS_ORIGIN TEAM_ID VERSION BUILD_NUMBER' >&2
  exit 2
}

mode=${1:-}
origin=${2:-}
case "$mode" in
  simulator) [[ $# == 2 ]] || usage ;;
  archive)
    [[ $# == 5 && $3 =~ ^[A-Z0-9]{10}$ && $4 =~ ^[0-9]+(\.[0-9]+){0,2}$ && $5 =~ ^[1-9][0-9]*$ ]] || usage
    case "$origin" in *.invalid|*.invalid/) echo 'Archive requires a deployed service origin.' >&2; exit 2 ;; esac
    ;;
  *) usage ;;
esac

ios_dir=$(cd "$(dirname "$0")" && pwd)
project="$ios_dir/App/App.xcodeproj"
command -v xcodebuild >/dev/null || { echo 'Select Xcode on a Mac to build the iOS app.' >&2; exit 1; }
lock="$ios_dir/App/.prepare-lock"
mkdir "$lock" || { echo 'Another iOS resource preparation or build holds the project lock.' >&2; exit 1; }
trap 'rmdir "$lock"' EXIT
XIJIE_IOS_BUILD_PID=$$ node "$ios_dir/prepare.mjs" "$origin"
args=(-project "$project" -scheme App -derivedDataPath "$ios_dir/DerivedData")
if [[ $mode == simulator ]]; then
  # Sign only for local execution. SpringBoard validates the launch resources
  # even in Simulator. This does not select a team or a distribution identity.
  xcodebuild "${args[@]}" -jobs 2 -configuration Debug -destination 'generic/platform=iOS Simulator' \
    CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=- build
  app="$ios_dir/DerivedData/Build/Products/Debug-iphonesimulator/App.app"
  codesign --verify --strict "$app"
else
  suffix=""
  [[ ${XIJIE_MARKET:-global} != mainland ]] || suffix="-mainland"
  archive="$ios_dir/App-$4-$5$suffix.xcarchive"
  [[ ! -e "$archive" ]] || { echo "Archive already exists: $archive" >&2; exit 1; }
  mkdir -p "$ios_dir/DerivedData"
  stage=$(mktemp -d "$ios_dir/DerivedData/archive.XXXXXXXX")
  xcodebuild "${args[@]}" -configuration Release -destination 'generic/platform=iOS' \
    -archivePath "$stage/App.xcarchive" "DEVELOPMENT_TEAM=$3" "MARKETING_VERSION=$4" "CURRENT_PROJECT_VERSION=$5" archive
  app="$stage/App.xcarchive/Products/Applications/App.app"
  codesign --verify --strict "$app"
fi

python3 -B - "$app" "$origin" "$mode" "${4:-}" "${5:-}" "$ios_dir/App/Generated/AppEntry.html" "$ios_dir/.." <<'PY'
import json, os, plistlib, subprocess, sys
from pathlib import Path
from urllib.parse import urlsplit
sys.path.insert(0, sys.argv[7])
from service_entry import verify_entry, verify_service_client, web_hashes

app = Path(sys.argv[1])
origin = sys.argv[2].rstrip("/")
with (app / "Info.plist").open("rb") as file:
    info = plistlib.load(file)
config = json.loads((app / "capacitor.config.json").read_text())
market = os.environ.get("XIJIE_MARKET", "global")
fallback = "Elynear" if market == "global" else "西界"
assert info["CFBundleDevelopmentRegion"] == ("en" if market == "global" else "zh-Hans")
assert info["CFBundleDisplayName"] == info["CFBundleName"] == config["appName"] == fallback
for locale, label in (("en", "Elynear"), ("zh-Hans", "西界"), ("zh-Hant", "西界")):
    strings = app / (locale + ".lproj") / "InfoPlist.strings"
    localized = plistlib.loads(subprocess.check_output(["plutil", "-convert", "xml1", "-o", "-", str(strings)]))
    assert localized["CFBundleDisplayName"] == localized["CFBundleName"] == label, locale
assert info["CFBundleIdentifier"] == config["appId"] == "app.elysium.xijie"
assert info["XijieServiceOrigin"] == config["server"]["url"] == origin
assert config["loggingBehavior"] == "none" and config["ios"]["limitsNavigationsToAppBoundDomains"]
assert config["ios"]["appendUserAgent"] == "ElynearMarket/" + market
assert info["UILaunchStoryboardName"] == "LaunchScreen"
for relative in [info["CFBundleExecutable"], "public/index.html", "public/release-offline.html", "AppEntry.html",
                 "Assets.car", "PrivacyInfo.xcprivacy", "LaunchScreen.storyboardc/Info.plist",
                 "LaunchEmblem.png", "LaunchEmblem@2x.png", "LaunchEmblem@3x.png"]:
    assert (app / relative).stat().st_size > 0, relative
assert any((app / "public/assets").glob("*.js"))
assert (app / "AppEntry.html").read_bytes() == Path(sys.argv[6]).read_bytes()
entry = (app / "AppEntry.html").read_bytes()
verify_entry(entry, "service", market)
verify_service_client(entry)
assert info["XijiePushEnvironment"] == ("development" if sys.argv[3] == "simulator" else "production")
for token in (b'PostageStore', b'OfflineCache', b'CallAudio', b'openPermissionSettings',
              b'elynear-art://bundle/', b'ChatPush'):
    assert token in entry, token
assert not list(app.rglob("PairedEntry.js")) and not list(app.rglob("*.storekit")), "Test resources in app"
public = app / "public"
files = web_hashes(public)
verify_entry((public / "index.html").read_bytes(), "service", market, files)
if files != web_hashes(Path(sys.argv[6]).parent / "public"):
    raise ValueError("The iOS public directory differs from the prepared service build.")
if sys.argv[3] == "archive":
    assert info["CFBundleShortVersionString"] == sys.argv[4] and info["CFBundleVersion"] == sys.argv[5]
    signed = plistlib.loads(subprocess.check_output(["codesign", "-d", "--entitlements", "-", str(app)]))
    host = urlsplit(origin).hostname
    assert info["XijiePushEnvironment"] == signed["aps-environment"] == "production"
    assert signed["application-identifier"].endswith("." + info["CFBundleIdentifier"])
    assert set(signed["com.apple.developer.associated-domains"]) == {"applinks:" + host, "webcredentials:" + host}
print("Verified iOS app resources:", app)
PY
if [[ $mode == archive ]]; then
  mv "$stage/App.xcarchive" "$archive"
  rmdir "$stage"
  echo "Archive ready: $archive"
fi
