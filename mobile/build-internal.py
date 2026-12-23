"""Build an HTTPS test update for the main site, never a store release."""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import re
from shutil import copyfile
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZipFile
from urllib.parse import urlsplit

from internal_version import artifact_name, build_lock, check_contents, check_version
from internal_signing import check_original_key, internal_home, require_signer
from native_auth_package_checks import aapt_manifest, verify_app_labels, verify_auth_manifest, verify_auth_dex
from service_entry import verify_entry, verify_service_client, verify_staged_web

base = Path(__file__).resolve().parent
args = argparse.ArgumentParser(description=__doc__)
args.add_argument('--web-root', type=Path, help='Optional matching service build (defaults to rebuilding Vite).')
args.add_argument('--revision', help='Optional expected web revision for the controlled internal version.')
args.add_argument('--jdk', type=Path, required=True)
args.add_argument('--sdk', type=Path, default=Path(os.environ.get('ANDROID_HOME') or os.environ.get('ANDROID_SDK_ROOT')
                  or Path.home()/('AppData/Local/Android/Sdk' if os.name == 'nt' else 'Library/Android/sdk')))
signing = args.add_mutually_exclusive_group()
signing.add_argument('--check-signer', action='store_true', help='Check the existing internal certificate without building.')
signing.add_argument('--unsigned', action='store_true', help='Check a separate, non-installable APK without the signing key.')
args.add_argument('--offline', action='store_true')
args.add_argument('--verify-only', action='store_true', help='Build and validate without replacing the last distributed APK.')
args.add_argument('--market', choices=['global','mainland'], default='global')
opts = args.parse_args()
if not __debug__:
    args.error('Enable Python assertions for APK verification.')
version = json.loads((base/'android/internal-version.json').read_text(encoding='utf8'))
try:
    check_version(version, opts.market)
except ValueError as error:
    args.error(str(error))
name, code = version['versionName'], version['versionCode']
assert re.fullmatch(r'[0-9]+-[A-Za-z0-9_-]+[.]apps[.]googleusercontent[.]com', version['googleWebClientId'])
revision = f'v{name}-b{code}'
if opts.revision is not None and opts.revision != revision:
    args.error(f'Use {revision} from android/internal-version.json. Feature-specific revisions are retired.')
app_id = 'app.elysium.figma.dev'
origin = 'https://app.reunion.chat'
app_label = '西界' if opts.market == 'mainland' else 'Elynear'
web = opts.web_root.resolve(strict=True) if opts.web_root else base/'.tmp'/('internal-web-'+opts.market)
tools = opts.sdk/'build-tools/36.0.0'
output = base/'artifacts'
reference = output/'xijie-figma-usb-debug.apk'
home = internal_home(base, Path.home(), os.environ.get('XIJIE_INTERNAL_ANDROID_HOME'))
if not opts.unsigned:
    try:
        check_original_key(home, opts.jdk, version)
    except ValueError as error:
        args.error(str(error))
    if opts.check_signer:
        print('PASS original internal signing certificate. No APK or device needed.')
        raise SystemExit(0)
windows = os.name == 'nt'
aapt = tools/('aapt2.exe' if windows else 'aapt2')
signer = tools/('apksigner.bat' if windows else 'apksigner')
assert (opts.jdk/'bin'/('java.exe' if windows else 'java')).is_file() and aapt.is_file() and signer.is_file()
(base/'.tmp').mkdir(exist_ok=True)
output.mkdir(exist_ok=True)
env = dict(os.environ, JAVA_HOME=str(opts.jdk), ANDROID_HOME=str(opts.sdk), ANDROID_SDK_ROOT=str(opts.sdk),
           ANDROID_USER_HOME=str(base/'.tmp/unsigned-android-home' if opts.unsigned else home), CAP_PUBLISH='false',
           TEMP=str(base/'.tmp'), TMP=str(base/'.tmp'))
for key in ('XIJIE_ANDROID_KEYSTORE', 'XIJIE_ANDROID_KEY_ALIAS', 'XIJIE_ANDROID_STORE_PASSWORD', 'XIJIE_ANDROID_KEY_PASSWORD'):
    env.pop(key, None)


def run(*cmd):
    return subprocess.check_output([str(arg) for arg in cmd], env=env, text=True, encoding='utf-8', errors='replace')


def cert(path):
    signature = run(signer, 'verify', '--verbose', '--print-certs', path)
    assert 'Verified using v2 scheme (APK Signature Scheme v2): true' in signature
    digests = re.findall(r'^Signer #\d+ certificate SHA-256 digest: ([a-f0-9]{64})$', signature, re.M)
    require_signer(version, digests)
    return digests[0]


def stage(path):
    config = dict(appId=app_id, appName=app_label, webDir='public', loggingBehavior='none', includePlugins=[],
                  server=dict(url=origin, errorPath='release-offline.html'),
                  android=dict(allowMixedContent=False, webContentsDebuggingEnabled=False, appendUserAgent='ElynearMarket/'+opts.market))
    (path/'capacitor.config.json').write_text(json.dumps(config), encoding='utf8')
    (path/'capacitor.plugins.json').write_text('[]', encoding='utf8')
    public = path/'public'
    for rel in ['index.html', 'elynear.png', 'apple-touch-icon.png', 'world-themes/builtin.json',
                'assets', 'legal', 'experience', 'robots.txt', 'world-themes/builtin']:
        item = web/rel
        assert item.exists(), 'Incomplete web release: ' + rel
        for src in (item.rglob('*') if item.is_dir() else [item]):
            assert src.resolve().is_relative_to(web) and not src.is_symlink()
            if src.is_file():
                dst = public/src.relative_to(web)
                dst.parent.mkdir(parents=True, exist_ok=True)
                copyfile(src, dst)
    offline = (base/'release-offline.html').read_text(encoding='utf8')
    (public/'release-offline.html').write_text(offline.replace('{{APP_HOME}}',origin+'/'), encoding='utf8')


def verify(apk, assets):
    if opts.unsigned:
        result = subprocess.run([str(signer), 'verify', str(apk)], env=env, capture_output=True)
        assert result.returncode and b'DOES NOT VERIFY' in result.stderr + result.stdout, 'Expected an unsigned APK'
    else:
        cert(apk)
        if reference.is_file():
            cert(reference)
    badging = run(aapt, 'dump', 'badging', apk)
    assert 'application-debuggable' not in badging
    assert verify_app_labels(badging, opts.market) == app_label
    assert f"versionCode='{code}'" in badging and f"versionName='{name}-internal.{code}'" in badging
    manifest = run(aapt, 'dump', 'xmltree', apk, '--file', 'AndroidManifest.xml')
    tree = aapt_manifest(manifest)
    push = bool(env.get('XIJIE_FIREBASE_CONFIG', '').strip())
    verify_auth_manifest(tree, app_id, push=push)
    app = next(x['attrs'] for x in tree['children'] if x['tag']=='application')
    assert not app.get('android:debuggable') and app['android:allowBackup'] is False
    application = next(x for x in tree['children'] if x['tag']=='application')
    main = next(x for x in application['children'] if x['attrs'].get('android:name')=='app.elysium.figma.dev.MainActivity')
    links = [x for x in main['children'] if x['tag']=='intent-filter' and x['attrs'].get('android:autoVerify') is True]
    assert len(links) == 1
    elements = links[0]['children']
    assert [x['attrs'] for x in elements if x['tag']=='data'] == [
        {'android:scheme':'https', 'android:host':urlsplit(origin).hostname, 'android:path':'/native-auth/complete'}]
    assert any(x['tag']=='action' and x['attrs'].get('android:name')=='android.intent.action.VIEW' for x in elements)
    assert {x['attrs'].get('android:name') for x in elements if x['tag']=='category'} == {
        'android.intent.category.DEFAULT','android.intent.category.BROWSABLE'}
    resources = run(aapt,'dump','resources',apk)
    xml = re.search(r'xml/network_security_config\s+\(\) \(file\) (\S+) type=XML',resources)
    network = run(aapt,'dump','xmltree',apk,'--file',xml.group(1))
    assert '127.0.0.1' not in network and 'cleartextTrafficPermitted' in network and 'false' in network
    with ZipFile(apk) as z:
        for src in assets.rglob('*'):
            if src.is_file():
                assert src.read_bytes()==z.read('assets/'+src.relative_to(assets).as_posix()), src
        js = b'\n'.join(z.read(f) for f in z.namelist() if f.startswith('assets/public/assets/') and f.endswith('.js'))
        for feature in (revision, '/v1/operations/activity', 'home.recommendation', 'googleLink', 'link_google',
                        'google_sdk', 'important-days', 'memory-bookmark-action', 'today-choice',
                        'native-launch', 'launch-emblem', 'OfflineHome', 'OfflineCache', 'data-offline-thread',
                        '/v1/conversations/changes', '选择季节', '看看手记', '先听我说'):
            assert feature.encode() in js, 'Missing main-site web capability or revision: ' + feature
        files = {n.removeprefix('assets/public/'): sha256(z.read(n)).digest()
                 for n in z.namelist() if n.startswith('assets/public/') and not n.endswith('/')}
        verify_entry(z.read('assets/public/index.html'), 'service', opts.market, files)
        verify_staged_web(web, files)
        verify_service_client(js)
        dex = [z.read(f) for f in z.namelist() if f.endswith('.dex')]
        assert any(b'getClientInfo' in data for data in dex)
        assert any(b'OfflineCachePlugin' in data and b'OfflineCacheStore' in data for data in dex)
        if push:
            assert b'ChatPush' in js and b'/v1/conversations/push' in js
            assert any(b'ChatPushService;' in data for data in dex)
        assert not any(b'BEGIN PRIVATE KEY' in data for data in dex + [js])
        assert any(version['googleWebClientId'].encode() in data for data in dex) == (opts.market == 'global')
        verify_auth_dex(z, opts.sdk, application_id=app_id, play=False, push=push,
                        google_audience=version['googleWebClientId'] if opts.market == 'global' else '')
    print('PASS internal HTTPS, callback, network, manifest, bundled service and native plugins.',
          'UNSIGNED. Not installable.' if opts.unsigned else 'Original internal signer verified.')


def build_web():
    web_env = dict(env, VITE_XIJIE_AUTH_MODE='service', VITE_XIJIE_MARKET=opts.market,
                   VITE_XIJIE_WEB_REVISION=revision, VITE_XIJIE_OPERATIONS_STATS='1', VITE_XIJIE_CAMPAIGNS='1')
    web_env.pop('FIGMA_PUBLIC_URL', None)
    assert not web.is_symlink() and web.resolve().parent == (base/'.tmp').resolve()
    subprocess.run(['node', 'node_modules/vite/bin/vite.js', 'build', '--outDir', str(web), '--emptyOutDir'],
                   cwd=base.parent, env=web_env, check=True)


with build_lock(base/'.tmp/internal-build.lock'), TemporaryDirectory(prefix='internal-', dir=base/'.tmp') as tmp:
    if not opts.web_root:
        build_web()
    assets = Path(tmp)
    stage(assets)
    cmd = [str(base/'android'/('gradlew.bat' if windows else 'gradlew')),'--no-daemon','--console=plain','--max-workers=2',
           '-PxijieInternalAssetsDir='+assets.as_posix(), ':app:assembleInternal']
    if opts.unsigned:
        cmd.append('-PxijieUnsignedInternal=true')
    if opts.offline:
        cmd.append('--offline')
    subprocess.run(cmd, check=True, env=env, cwd=base/'android')
    apk = base/'android/app/build/outputs/apk/internal'/('app-internal-unsigned.apk' if opts.unsigned else 'app-internal.apk')
    verify(apk, assets)
    target = output/artifact_name(version, opts.market)

    def previous_code(path):
        old = run(aapt, 'dump', 'badging', path).splitlines()[0]
        package = re.match(r"package: name='([^']+)' versionCode='([0-9]+)'", old)
        assert package, 'Cannot determine package or versionCode: ' + path.name
        if package[1] != app_id:
            assert path != target, 'Unexpected previous application ID'
            return None
        previous = int(package[2])
        if path == target or previous == code:
            cert(path)
        return previous

    try:
        record = check_contents(version, opts.market, apk, output, previous_code)
    except ValueError as error:
        args.error(str(error))
    # An identical rebuild can have different ZIP metadata. Keep the exact
    # signed file already installed on devices and referenced in release records.
    if opts.verify_only:
        print('Checked candidate without replacing the distributed APK:', sha256(apk.read_bytes()).hexdigest())
    elif opts.unsigned:
        target = output/'unsigned'/f'elynear-{name}-internal.{code}-{opts.market}-unsigned.apk'
        target.parent.mkdir(exist_ok=True)
        staged = Path(tmp)/target.name
        copyfile(apk, staged)
        staged.replace(target)
    elif target.exists() and previous_code(target) == code:
        print('Verified identical APK contents. Keeping original signed artifact.')
    else:
        staged = Path(tmp)/target.name
        copyfile(apk, staged)
        staged.replace(target)
    print('Android', name, 'build', code, 'web revision', revision)
    if not opts.verify_only:
        print(target, sha256(target.read_bytes()).hexdigest())
    print('Web entry SHA-256',sha256((web/'index.html').read_bytes()).hexdigest())
    if not opts.verify_only and not opts.unsigned:
        print('After release, record as published:', json.dumps(record, sort_keys=True))
