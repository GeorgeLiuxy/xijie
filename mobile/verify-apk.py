"""Verify the generated package without connecting to an Android device."""
from pathlib import Path
import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import zipfile
from contextlib import ExitStack
from native_auth_package_checks import aapt_manifest, verify_app_labels, verify_auth_manifest, verify_auth_dex
from model_splits import SplitTools, TREES, check_tree, verify_light_payload
from service_entry import verify_entry

sys.stdout.reconfigure(encoding='utf-8')

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--origin', default='http://127.0.0.1:5174',
                    help='Expected debug HTTP 127.0.0.1 origin; defaults to port 5174.')
parser.add_argument('--apk', type=Path, help='Package to inspect; defaults to the current debug artifact.')
parser.add_argument('--bundled-preview', action='store_true', help='Require the self-contained Android preview assets.')
parser.add_argument('--push', action='store_true', help='Require the opt-in Firebase Messaging build (also selected by XIJIE_FIREBASE_CONFIG).')
parser.add_argument('--offline-models', action='store_true', help='Verify bundled arm64 speech models and plugins.')
parser.add_argument('--local-chat', action='store_true', help='Also verify the bundled Qwen model and JNI.')
parser.add_argument('--split-models', action='store_true', help='Verify the lightweight preview and four adjacent model splits.')
args = parser.parse_args()
if not __debug__:
    parser.error('Python assertions must be enabled to verify Android packages.')
if args.split_models:
    args.local_chat = True
if args.local_chat:
    args.offline_models = True
if args.offline_models and not args.bundled_preview:
    parser.error('Offline models are restricted to bundled previews.')
if args.push and args.bundled_preview:
    parser.error('Bundled previews cannot register for push.')
push = args.push or (not args.bundled_preview and bool(os.environ.get('XIJIE_FIREBASE_CONFIG', '').strip()))

def sha256(stream):
    digest = hashlib.sha256()
    for chunk in iter(lambda: stream.read(1024 * 1024), b''):
        digest.update(chunk)
    return digest.hexdigest()

models = {}
origin = re.fullmatch(r'http://127\.0\.0\.1:([1-9][0-9]{0,4})/?', args.origin)
if not origin or int(origin.group(1)) > 65535:
    parser.error('--origin must be an HTTP 127.0.0.1 origin with an explicit port (1-65535).')
expected_origin = args.origin.rstrip('/')

root = Path(__file__).resolve().parent
default_apk = 'xijie-android-experience.apk' if args.bundled_preview else 'xijie-figma-usb-debug.apk'
if args.offline_models:
    default_apk = 'xijie-local-arm64.apk'
if args.split_models:
    default_apk = 'split-models/base.apk'
artifact = args.apk.resolve() if args.apk else root / 'artifacts' / default_apk
output = artifact.parent if args.split_models else root / ('artifacts/preview' if args.bundled_preview else 'artifacts')
output.mkdir(parents=True, exist_ok=True)
if args.split_models:
    light_payload = verify_light_payload(artifact)
sdk = Path(os.environ.get('ANDROID_HOME') or os.environ.get('ANDROID_SDK_ROOT')
           or Path(os.environ['LOCALAPPDATA']) / 'Android' / 'Sdk')
tools_dir = sdk / 'build-tools/36.0.0'
aapt = tools_dir / ('aapt2.exe' if os.name == 'nt' else 'aapt2')

def run(*args):
    result = subprocess.run([str(x) for x in args], capture_output=True)
    output = result.stdout.decode('utf-8', errors='replace')
    error = result.stderr.decode('utf-8', errors='replace')
    if result.returncode:
        raise RuntimeError(f'{args[0]} failed ({result.returncode}): {error or output}')
    return output + error

def camera_query_declared(xmltree):
    elements = []
    for line in xmltree.splitlines():
        element = re.match(r'^(\s*)E: (\S+)', line)
        if element:
            indent, name = len(element.group(1)), element.group(2)
            while elements and elements[-1][0] >= indent:
                elements.pop()
            elements.append((indent, name))
        elif 'android.media.action.IMAGE_CAPTURE' in line:
            if [name for _, name in elements][-3:] == ['queries', 'intent', 'action']:
                return True
    return False

badging = run(aapt, 'dump', 'badging', artifact)
assert "package: name='app.elysium.figma.dev'" in badging
if args.bundled_preview:
    assert "versionCode='1'" in badging and "versionName='0.1-experience'" in badging
assert 'application-debuggable' in badging
assert "launchable-activity: name='app.elysium.figma.dev.MainActivity'" in badging
app_label = verify_app_labels(badging)
assert "minSdkVersion:'24'" in badging and "targetSdkVersion:'36'" in badging
manifest = run(aapt, 'dump', 'xmltree', artifact, '--file', 'AndroidManifest.xml')
auth_manifest = verify_auth_manifest(aapt_manifest(manifest), 'app.elysium.figma.dev', push=push)
assert 'windowSoftInputMode' in manifest and '0x00000010' in manifest
assert 'android.permission.ACCESS_NETWORK_STATE' in manifest, 'WebView offline recovery needs network state.'
assert 'android.permission.RECORD_AUDIO' in manifest, 'Microphone capture requires RECORD_AUDIO.'
assert 'android.permission.MODIFY_AUDIO_SETTINGS' in manifest, 'Capacitor audio capture also requires MODIFY_AUDIO_SETTINGS.'
assert camera_query_declared(manifest), 'The external camera intent must be visible inside manifest queries.'
assert 'android.permission.CAMERA' not in manifest, 'External camera capture does not request direct camera permission.'
assert 'android.permission.QUERY_ALL_PACKAGES' not in manifest, 'Camera discovery must use a scoped intent query.'
network = run(aapt, 'dump', 'xmltree', artifact, '--file', 'res/xml/network_security_config.xml')
assert '127.0.0.1' in network and 'includeSubdomains' in network

splits = {}
with ExitStack() as stack:
    package = stack.enter_context(zipfile.ZipFile(artifact))
    config = json.loads(package.read('assets/capacitor.config.json'))
    assert config['appId'] == 'app.elysium.figma.dev'
    assert config['appName'] == app_label
    if args.bundled_preview:
        assert 'url' not in config['server']
        assert config['server']['androidScheme'] + '://' + config['server']['hostname'] == expected_origin
        profile = verify_entry(package.read('assets/public/index.html'), 'preview',
                               os.environ.get('VITE_XIJIE_MARKET') or 'global',
                               {k.removeprefix('assets/public/') for k in package.namelist() if k.startswith('assets/public/')})
    else:
        assert config['server']['url'] == expected_origin
    assert config['server']['errorPath'] == 'usb-offline.html'
    assert config['android']['webContentsDebuggingEnabled'] is True
    assert config['android']['allowMixedContent'] is False
    assert config.get('includePlugins') == []
    assert json.loads(package.read('assets/capacitor.plugins.json')) == []
    offline_page = package.read('assets/public/' + config['server']['errorPath']).decode('utf-8')
    retry_links = re.findall(r'<a\b[^>]*\bhref="([^"]+)"', offline_page, re.IGNORECASE)
    assert retry_links == [expected_origin + '/'], f'Debug offline reconnect address does not match {expected_origin}: {retry_links}'
    dex = b''.join(package.read(name) for name in package.namelist() if name.endswith('.dex'))
    assert b'Lapp/elysium/figma/dev/ChatCapturePlugin;' in dex, 'Native camera recovery plugin is missing.'
    assert all(value in dex for value in [b'reconcileOwner', b'CAPTURE_VERSION_CONFLICT', b'xijie-chat-capture']), 'Native camera recovery protocol is incomplete.'
    auth_dex = verify_auth_dex(package, sdk, application_id='app.elysium.figma.dev', offline_preview=args.offline_models, push=push)
    if args.offline_models:
        assert config['loggingBehavior'] == 'none'
        packages = dict.fromkeys(TREES, package)
        if args.split_models:
            tools = SplitTools(sdk)
            signer = tools.verify_apk(artifact)
            for pack in TREES:
                path = artifact.parent / f'{pack}.apk'
                splits[pack] = tools.verify_pack(path, pack, signer)
                packages[pack] = stack.enter_context(zipfile.ZipFile(path))
        weights = {
            'voice/model.int8.onnx': 'c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51',
            'voice/silero_vad.onnx': '2623a2953f6ff3d2c1e61740c6cdb7168133479b267dfef114a4a3cc5bdd788f',
            'voice/tokens.txt': 'f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc',
            'clone/decoder.int8.onnx': '3cc2e08a96610d7ea1b227398e97cdbbe0414499741d3aec0b8113db2a2ab251',
            'clone/encoder.int8.onnx': 'f2de9a761a85e5ddd125dee6e05bad1c7ee92c11b83b4d775dab216a6aa41379',
            'clone/lexicon.txt': 'c94b049d970e971acdc2a7e5e7b23ca594222a9d640e417c711f2ad1e7bb7d46',
            'clone/NOTICE.txt': 'cb6dc5e88da84fc8cd2113959527aa1a910206956a3dd98e0dfa63104c604260',
            'clone/tokens.txt': 'ce98c1afc5f7a20c2484dffdd68a1fff0a4a2cc707328833750c4476c37cdbda',
            'clone/vocos_24khz.onnx': 'bcb3b970e384161c4d634f0bb9e999ff1c471b34c9bc0b1049a5014065ed3cc0',
            'tts/model.int8.onnx': '05d793700b0b507f760c183c0e39bdd6a97b43d32fdc7bf7b54a5179f1b11222',
            'tts/voices.bin': 'e64a5a581d8c2a350d848f51c3121657cd83aa07ed6109172177345874a7244c',
            'tts/lexicon-zh.txt': 'fea060803db3e59193987f1a3436f56917bda09f3b3595b6588e46ae60cebf93',
            'tts/lexicon-us-en.txt': '7daaab53a181be9885b853a8582bf1838186317e5dadacbcef9c426d6fa0da14',
        }
        plugins = ['LocalVoicePlugin', 'LocalSpeechPlugin']
        libraries = ['libonnxruntime.so', 'libsherpa-onnx-jni.so']
        pronunciation = [i for i in packages['tts'].infolist() if i.filename.startswith('assets/offline/tts/espeak-ng-data/') and not i.is_dir()]
        assert len(pronunciation) == 355 and sum(i.file_size for i in pronunciation) == 17991651
        for name in ['tokens.txt', 'date-zh.fst', 'phone-zh.fst', 'number-zh.fst', 'LICENSE',
                     'espeak-ng-data/phondata', 'espeak-ng-data/phonindex', 'espeak-ng-data/phontab', 'espeak-ng-data/intonations']:
            assert packages['tts'].getinfo('assets/offline/tts/' + name).file_size
        if args.local_chat:
            weights['chat/qwen.gguf'] = '74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db'
            plugins.append('LocalChatPlugin')
            libraries.extend(['libllama.so', 'libllama_jni.so'])
        for plugin in plugins:
            assert f'Lapp/elysium/figma/dev/{plugin};'.encode() in dex, plugin
        for lib in libraries:
            assert package.getinfo('lib/arm64-v8a/' + lib).file_size
        for name, expected in weights.items():
            with packages[name.split('/')[0]].open('assets/offline/' + name) as stream:
                assert sha256(stream) == expected, name
            models[name] = expected
        if not args.split_models:
            # Pin the complete asset set, including notices and phoneme files.
            # Reject stray recordings, example voices and unexpected packs.
            trees = {key: {} for key in TREES if args.local_chat or key != 'chat'}
            for entry in package.infolist():
                if entry.is_dir() or not entry.filename.startswith('assets/offline/'):
                    continue
                name = entry.filename.removeprefix('assets/offline/')
                pack = name.split('/', 1)[0]
                assert pack in trees and entry.filename not in trees[pack], 'Unexpected or duplicate offline asset.'
                if name in models:
                    trees[pack][entry.filename] = models[name]
                else:
                    with package.open(entry) as stream:
                        trees[pack][entry.filename] = sha256(stream)
            for pack, files in trees.items():
                check_tree(files, pack)

main = json.loads((root / 'android/app/src/main/assets/capacitor.config.json').read_text(encoding='utf-8'))
assert 'server' not in main and not main['android']['webContentsDebuggingEnabled']
main_xml = (root / 'android/app/src/main/res/xml/network_security_config.xml').read_text()
assert 'cleartextTrafficPermitted="false"' in main_xml
debug_xml = (root / 'android/app/src/debug/res/xml/network_security_config.xml').read_text()
assert debug_xml.count('<domain ') == 1 and 'includeSubdomains="false">127.0.0.1' in debug_xml
assert 'base-config cleartextTrafficPermitted="false"' in debug_xml
gradle = (root / 'android/app/build.gradle').read_text()
assert "withBuildType('release')" in gradle and 'variant.enable = releaseRequested' in gradle
assert "implementation 'com.tencent.mm.opensdk:wechat-sdk-android:6.8.40'" in gradle, 'The official SDK dependency must remain pinned.'
signature = run(tools_dir / ('apksigner.bat' if os.name == 'nt' else 'apksigner'), 'verify', '--verbose', artifact)
assert 'Verifies' in signature

for name, text in [('apk-badging.txt', badging), ('apk-manifest.txt', manifest), ('apk-network-config.txt', network), ('apk-signature.txt', signature)]:
    (output / name).write_text(text, encoding='utf-8')
with artifact.open('rb') as stream:
    package_hash = sha256(stream)
report = {
    'result': 'PASS', 'apk': str(artifact), 'bytes': artifact.stat().st_size,
    'sha256': package_hash, 'offlineAssetHashes': models,
    'package': 'app.elysium.figma.dev', 'label': app_label,
    'debuggable': True, 'launcher': 'app.elysium.figma.dev.MainActivity',
    'minSdk': 24, 'targetSdk': 36, 'adjustResize': True,
    'developmentUrl': expected_origin,
    'bundledPreview': args.bundled_preview,
    'authMode': 'preview' if args.bundled_preview else 'remote debug page',
    'entryProfile': profile if args.bundled_preview else 'NOT_BUNDLED',
    'deviceLoginVerified': 'NOT_RUN',
    'offlineReconnectUrl': retry_links[0],
    'cleartextScope': 'debug only, 127.0.0.1 without subdomains',
    'webViewDebugging': True, 'additionalPlugins': plugins if args.offline_models else [],
    'microphonePermissionDeclared': True, 'audioSettingsPermissionDeclared': True,
    'cameraCaptureQueryDeclared': True, 'directCameraPermissionDeclared': False,
    'nativeChatCaptureBridgeCompiled': True,
    'releaseVariant': 'disabled; main configuration contains no development URL',
    'deviceInstallation': 'NOT_RUN', 'deviceUserPaths': 'NOT_RUN'
}
report.update(auth_manifest)
report.update(auth_dex)
if args.split_models:
    report.update(splitModels=splits, baseSignerSha256=signer, embeddedModelAssets=0,
                  modelDependencies={'clone': ['tts', 'voice']}, nativeAlignmentKiB=16, **light_payload)
report['wechatSdkDeclaredVersion'] = '6.8.40'
report['networkStatePermissionDeclared'] = True
report['variantPermissionsVerified'] = True
(output / 'verification.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
print(json.dumps(report, ensure_ascii=False, indent=2))
