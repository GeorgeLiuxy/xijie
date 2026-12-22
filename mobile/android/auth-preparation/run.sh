#!/usr/bin/env bash
# Use only a disposable emulator. The target contains the same files as the
# unsigned internal APK. Neither the test nor its signing key ships to users.
set -euo pipefail
: "${ANDROID_HOME:?Set ANDROID_HOME to an SDK with API 36}"
: "${JAVA_HOME:?Set JAVA_HOME to JDK 21}"
[[ $# == 2 && "$1" =~ ^emulator-[0-9]+$ && "$2" == *-unsigned.apk ]] ||
    { echo 'Usage: run.sh emulator-PORT path/to/internal-global-unsigned.apk' >&2; exit 2; }
dir=$(cd "$(dirname "$0")" && pwd)
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/build-tools/36.0.0:$ANDROID_HOME/platform-tools:$PATH"
serial=$1
device() { adb -s "$serial" "$@"; }
[[ "$(device shell getprop ro.kernel.qemu)" == 1 && "$(device shell getprop ro.hardware)" == ranchu ]]
app=app.elysium.figma.dev
testId=qa.elynear.preparation
for name in "$app" "$testId"; do
    packages=$(device shell pm list packages -u "$name" | tr -d '\r')
    if grep -Fxq "package:$name" <<< "$packages"; then
        echo "Use a fresh emulator. $name already exists." >&2
        exit 1
    fi
done
key="$HOME/.android/debug.keystore"
[[ -f "$key" ]] || { echo 'Use a separate Android SDK debug key in your home directory.' >&2; exit 1; }
platform="$ANDROID_HOME/platforms/android-36/android.jar"
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
mkdir -p "$tmp/classes" "$tmp/bin"
sign_for_emulator() {
    apksigner sign --ks "$key" --ks-key-alias androiddebugkey --ks-pass stdin \
        --v1-signing-enabled false --v4-signing-enabled false --out "$2" "$1" <<<android
    apksigner verify "$2"
}
# Do not re-sign an existing distribution or a different package.
if apksigner verify "$2" >/dev/null 2>&1; then echo 'Use the unsigned build only.' >&2; exit 1; fi
badging=$(aapt2 dump badging "$2")
[[ "$badging" == "package: name='$app' "* && "$badging" == *"-internal."* ]]
sign_for_emulator "$2" "$tmp/internal.apk"
python3 -B - "$dir/.." "$2" "$tmp/internal.apk" <<'PY'
import json, re, subprocess, sys
from pathlib import Path
from zipfile import ZipFile
android = Path(sys.argv[1]).resolve(strict=True)
sys.path.insert(0, str(android.parent))
from internal_version import content_sha256
signed = sys.argv[3]
if content_sha256(sys.argv[2]) != content_sha256(signed):
    raise SystemExit('The signed files differ from the unsigned build.')
profile = json.loads((android/'internal-version.json').read_text(encoding='utf-8'))
info = subprocess.check_output(['apksigner', 'verify', '--print-certs', signed], text=True)
certs = re.findall(r'^Signer #\d+ certificate SHA-256 digest: ([0-9a-f]{64})$', info, re.M)
if len(certs) != 1 or certs[0] == profile['internalSignerSha256']:
    raise SystemExit('Use a separate SDK emulator certificate.')
with ZipFile(signed) as apk:
    config = json.loads(apk.read('assets/capacitor.config.json'))
    if (config.get('appId') != 'app.elysium.figma.dev'
            or config['server'].get('url') != 'https://app.reunion.chat'
            or config['android'].get('appendUserAgent') != 'ElynearMarket/global'):
        raise SystemExit('Expected the global main-site internal build.')
PY
javac --release 17 -classpath "$platform" -d "$tmp/classes" "$dir/AuthPreparation.java"
d8 --min-api 28 --lib "$platform" --output "$tmp/bin" "$tmp/classes/qa/elynear/"*.class
aapt2 link -I "$platform" --manifest "$dir/AndroidManifest.xml" -o "$tmp/test.apk"
(cd "$tmp/bin" && zip -q ../test.apk classes.dex)
zipalign -f 4 "$tmp/test.apk" "$tmp/aligned.apk"
sign_for_emulator "$tmp/aligned.apk" "$tmp/qa.apk"
device install "$tmp/internal.apk"
device install "$tmp/qa.apk"
resolved=$(device shell cmd package resolve-activity --brief -a android.intent.action.VIEW \
    -c android.intent.category.BROWSABLE -d https://app.reunion.chat/native-auth/complete -p "$app")
grep -Fq "$app/.MainActivity" <<< "$resolved"
device shell am instrument -w "$testId/qa.elynear.AuthPreparation" > "$tmp/result.txt"
grep '^INSTRUMENTATION_RESULT: preparation=' "$tmp/result.txt"
grep -q '^INSTRUMENTATION_RESULT: preparation=PASS$' "$tmp/result.txt"
