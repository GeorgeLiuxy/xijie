"""Build and inspect optional asset-only APKs for the arm64 Android preview."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import zipfile

from native_auth_package_checks import aapt_manifest

ROOT = Path(__file__).resolve().parent
OUTPUT = ROOT / 'artifacts/split-models'
PACKAGE = 'app.elysium.figma.dev'
VERSION = '0.1-experience'
# Pin the complete sorted path -> file SHA-256 map, including rules, notices and
# all 355 eSpeak files, from the verified, self-contained arm64 preview.
TREES = {
    'voice': '94245f9ca9e8796943be810ebaa0552dcc07311564e9b3b2edbec4915c837e54',
    'tts': 'f9cc2652cb90087aad3f941377d76abfa836c7ab2bc86ce978f5b79e8b3ab8b8',
    'clone': '8c47789f31581f7991b9caa908a68e0020c56d66c24baee3bad31077e8148cbb',
    'chat': '2a8b4fef4767c9e55cb0adb9485e4f00aa467e5f18d487bc9c24fdcae4d531d7',
}
STORED = ('.onnx', '.gguf', '.bin')
OLD_SIGNATURE = re.compile(r'META-INF/(?:MANIFEST\.MF|[^/]+\.(?:SF|RSA|DSA|EC)|SIG-[^/]+)$', re.I)
MAX_BASE_BYTES = 80 * 1024 * 1024
MAX_ZIP_OVERHEAD = 1024 * 1024


def verify_light_payload(path):
    """Also count unreachable data left by incremental Android packaging."""
    size = path.stat().st_size
    with zipfile.ZipFile(path) as apk:
        entries = apk.infolist()
        if len(entries) != len(set(apk.namelist())):
            raise ValueError('Duplicate light APK entry')
        if any(i.filename.startswith('assets/offline/') or i.filename.endswith(('.onnx', '.gguf')) for i in entries):
            raise ValueError('Model data in the light preview')
        native = [i for i in entries if i.filename.startswith('lib/') and i.filename.endswith('.so')]
        if not native or any(i.compress_type != zipfile.ZIP_STORED for i in native):
            raise ValueError('Missing or compressed native libraries in light preview')
        payload = sum(i.compress_size for i in entries)
    overhead = size - payload
    if size > MAX_BASE_BYTES or not 0 <= overhead <= MAX_ZIP_OVERHEAD:
        raise ValueError(f'Light APK size or ZIP overhead is excessive: {size} bytes, {payload} live, {overhead} overhead')
    return {'compressedPayloadBytes': payload, 'zipOverheadBytes': overhead, 'nativeLibraries': len(native)}


def run(*command):
    result = subprocess.run(list(map(str, command)), capture_output=True, encoding='utf-8', errors='replace')
    if result.returncode:
        raise RuntimeError(f'{command[0]} failed: {result.stderr or result.stdout}')
    return result.stdout


def digest(file):
    with file.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def check_tree(files, pack):
    fingerprint = hashlib.sha256(json.dumps(files, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    if fingerprint != TREES[pack]:
        raise ValueError(f'{pack}: model files differ from the approved full preview ({fingerprint})')


class SplitTools:
    def __init__(self, sdk):
        tools = sdk / 'build-tools/36.0.0'
        self.aapt = tools / 'aapt2.exe'
        self.platform = sdk / 'platforms/android-36/android.jar'
        self.align = tools / 'zipalign.exe'
        java = Path(os.environ['JAVA_HOME']) / 'bin/java.exe' if os.getenv('JAVA_HOME') else 'java'
        self.signer = [java, '-jar', tools / 'lib/apksigner.jar']

    def sign(self, source, output, keystore):
        run(*self.signer, 'sign', '--ks', keystore, '--ks-key-alias', 'androiddebugkey',
            '--ks-pass', 'pass:android', '--key-pass', 'pass:android', '--v1-signing-enabled', 'false',
            '--v2-signing-enabled', 'true', '--v4-signing-enabled', 'false',
            '--out', output, source)

    def verify_apk(self, apk, pack=None):
        manifest = aapt_manifest(run(self.aapt, 'dump', 'xmltree', apk, '--file', 'AndroidManifest.xml'))
        attrs = manifest['attrs']
        if (attrs.get('package'), attrs.get('android:versionCode'), attrs.get('android:versionName')) != (PACKAGE, 1, VERSION):
            raise ValueError(f'Unexpected preview package or version in {apk}')
        if pack:
            if attrs.get('split') != f'config.{pack}' or attrs.get('android:isFeatureSplit') or attrs.get('configForSplit'):
                raise ValueError(f'Unexpected split name or dependency in {apk}')
            children = manifest['children']
            if ([e['tag'] for e in children] != ['uses-sdk', 'application']
                    or children[0]['attrs'] != {'android:minSdkVersion': 24, 'android:targetSdkVersion': 36}
                    or children[1]['attrs'] != {'android:hasCode': False}
                    or any(e['children'] for e in children)):
                raise ValueError(f'Expected only a code-free application and uses-sdk in {apk}')
        elif 'split' in attrs or attrs.get('android:isolatedSplits') or attrs.get('android:isSplitRequired'):
            raise ValueError('Expected a standalone base that shares its AssetManager with installed splits')
        run(self.align, '-c', '-P', '16', '4', apk)
        result = run(*self.signer, 'verify', '--verbose', '--print-certs', apk)
        certs = re.findall(r'^Signer #\d+ certificate SHA-256 digest: ([a-f0-9]{64})$', result, re.M)
        if len(certs) != 1 or 'Verified using v2 scheme (APK Signature Scheme v2): true' not in result:
            raise ValueError(f'{apk} needs one verified v2 signer')
        return certs[0]

    def build_base(self, source, directory, keystore):
        # An incremental Gradle APK can contain gigabytes of deleted entries
        # between live ZIP records. Re-signing alone would retain these gaps.
        compact = directory / 'compact.apk'
        aligned = directory / 'base-aligned.apk'
        signed = directory / 'base.apk'
        live = {}
        with zipfile.ZipFile(source) as src, zipfile.ZipFile(compact, 'w') as dst:
            for item in src.infolist():
                name = item.filename
                if OLD_SIGNATURE.fullmatch(name):
                    continue
                if name in live or name.startswith('assets/offline/') or name.endswith(('.gguf', '.onnx')):
                    raise ValueError(f'Unexpected light APK entry: {name}')
                data = src.read(item)
                live[name] = (item.compress_type, hashlib.sha256(data).digest())
                dst.writestr(name, data, compress_type=item.compress_type)
        run(self.align, '-f', '-P', '16', '4', compact, aligned)
        self.sign(aligned, signed, keystore)
        stats = verify_light_payload(signed)
        with zipfile.ZipFile(signed) as result:
            for item in result.infolist():
                expected = live.pop(item.filename, None)
                if expected != (item.compress_type, hashlib.sha256(result.read(item)).digest()):
                    raise ValueError(f'Changed light APK entry: {item.filename}')
        if live:
            raise ValueError(f'Missing light APK entries: {list(live)}')
        signer = self.verify_apk(signed)
        print(f'Verified base ({signed.stat().st_size} bytes): {stats}', flush=True)
        return signer

    def build_pack(self, pack, source, directory, keystore):
        manifest = directory / 'AndroidManifest.xml'
        manifest.write_text(f"""<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    package="{PACKAGE}" split="config.{pack}" android:versionCode="1" android:versionName="{VERSION}">
    <uses-sdk android:minSdkVersion="24" android:targetSdkVersion="36"/>
    <application android:hasCode="false"/>
</manifest>""", encoding='utf-8')
        raw = directory / 'unsigned.apk'
        aligned = directory / 'aligned.apk'
        run(self.aapt, 'link', '-I', self.platform, '--manifest', manifest, '-o', raw)
        prefix = f'assets/offline/{pack}/'
        with zipfile.ZipFile(raw, 'a') as out:
            for item in source.infolist():
                if item.is_dir() or not item.filename.startswith(prefix):
                    continue
                entry = zipfile.ZipInfo(item.filename)
                if not entry.filename.endswith(STORED):
                    entry.compress_type = zipfile.ZIP_DEFLATED
                with source.open(item) as src, out.open(entry, 'w') as dst:
                    shutil.copyfileobj(src, dst, 1024 * 1024)
        run(self.align, '-f', '4', raw, aligned)
        self.sign(aligned, directory / f'{pack}.apk', keystore)
        raw.unlink()
        aligned.unlink()

    def verify_pack(self, apk, pack, signer):
        if self.verify_apk(apk, pack) != signer:
            raise ValueError(f'{apk} does not share the base signing certificate')
        prefix = f'assets/offline/{pack}/'
        hashes = {}
        with zipfile.ZipFile(apk) as z:
            if len(z.namelist()) != len(set(z.namelist())):
                raise ValueError(f'Duplicate entries in {apk}')
            for entry in z.infolist():
                name = entry.filename
                if name in ('AndroidManifest.xml', 'resources.arsc'):
                    continue
                if not name.startswith(prefix) or (name.endswith(STORED) and entry.compress_type != zipfile.ZIP_STORED):
                    raise ValueError(f'Unexpected file or compressed weight in {apk}: {name}')
                with z.open(entry) as stream:
                    hashes[name] = hashlib.file_digest(stream, 'sha256').hexdigest()
        check_tree(hashes, pack)
        return {'split': f'config.{pack}', 'sha256': digest(apk), 'bytes': apk.stat().st_size,
                'assetCount': len(hashes), 'assetTreeSha256': TREES[pack], 'signerSha256': signer}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source-apk', type=Path, default=ROOT / 'artifacts/xijie-local-arm64.apk')
    parser.add_argument('--base-apk', type=Path, help='Gradle light preview to re-sign. Omit to prepare model splits only.')
    parser.add_argument('--keystore', type=Path, required=True, help='Android debug keystore matching the installed preview.')
    parser.add_argument('--output-dir', type=Path, default=OUTPUT)
    parser.add_argument('--sdk', type=Path, default=os.getenv('ANDROID_HOME') or os.getenv('ANDROID_SDK_ROOT')
                        or Path.home() / 'AppData/Local/Android/Sdk')
    args = parser.parse_args()
    tools = SplitTools(args.sdk)
    out = args.output_dir.resolve()
    out.mkdir(parents=True, exist_ok=True)
    if args.source_apk.resolve() in {out / f'{name}.apk' for name in ['base', *TREES]}:
        parser.error('The full reference APK must be separate from the split outputs.')
    report = {}
    with tempfile.TemporaryDirectory(dir=out) as scratch, zipfile.ZipFile(args.source_apk) as source:
        stage = Path(scratch)
        if args.base_apk:
            signer = tools.build_base(args.base_apk, stage, args.keystore)
        else:
            signer = tools.verify_apk(args.source_apk)
        for pack in TREES:
            apk = stage / f'{pack}.apk'
            tools.build_pack(pack, source, stage, args.keystore)
            report[pack] = tools.verify_pack(apk, pack, signer)
            print(f'Verified {pack} ({apk.stat().st_size} bytes)', flush=True)
        for name in [*TREES, *(['base'] if args.base_apk else [])]:
            (stage / f'{name}.apk').replace(out / f'{name}.apk')
    print(json.dumps(report, indent=2))


if __name__ == '__main__':
    main()
