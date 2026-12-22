"""Read the installed Android base APK and compare it with this build. Never installs or launches."""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from internal_signing import require_signer
from native_auth_package_checks import aapt_manifest, protobuf_manifest, verify_auth_dex, verify_auth_manifest
from service_entry import verify_entry, verify_service_client, verify_staged_web


HERE = Path(__file__).resolve().parent
PACKAGE = 'app.elysium.xijie'
TARGETS = {'play': PACKAGE, 'internal': 'app.elysium.figma.dev', 'localtest': PACKAGE + '.localtest'}


def read(*arguments):
    result = subprocess.run([str(v) for v in arguments], capture_output=True, timeout=90)
    if result.returncode:
        raise ValueError('Device or SDK verification failed at ' + Path(arguments[0]).name)
    return result.stdout.decode('utf-8', errors='strict')


def installed_path(output, package):
    paths = [line.removeprefix('package:') for line in output.splitlines()
             if line.startswith('package:') and line.endswith('/base.apk')]
    if (len(paths) != 1 or not paths[0].startswith('/data/app/') or '..' in paths[0].split('/')
            or not paths[0].split('/')[-2].startswith(package + '-')):
        raise ValueError('Expected one matching base APK for the selected Android user.')
    return paths[0]


def verify_play_source(installer, certificates):
    # pm list packages -i can pad columns and returns substring matches for
    # other packages installed alongside this one. Require one exact record.
    selected = [fields for line in installer.splitlines()
                if (fields := line.split()) and fields[0] == 'package:' + PACKAGE]
    if selected != [['package:' + PACKAGE, 'installer=com.android.vending']]:
        raise ValueError('Play installation source has not been confirmed.')
    links = json.loads((HERE.parent / 'deploy/production/play-v1/assetlinks.json').read_text(encoding='utf8'))
    expected = {fingerprint.replace(':', '').lower() for link in links
                if link['target'].get('package_name') == PACKAGE
                and 'delegate_permission/common.handle_all_urls' in link['relation']
                for fingerprint in link['target']['sha256_cert_fingerprints']}
    if len(certificates) != 1 or certificates[0].lower() not in expected:
        raise ValueError('Installed signer does not match a published distribution certificate.')


def verify_return_profile(application, kind):
    activities = [item for item in application['children'] if item['tag'] == 'activity'
                  and item['attrs'].get('android:name') == 'app.elysium.figma.dev.MainActivity']
    if len(activities) != 1 or activities[0]['attrs'].get('android:exported') is not True:
        raise ValueError('Expected the exported Android entry activity.')
    filters = [item for item in activities[0]['children'] if item['tag'] == 'intent-filter'
               and any(child['tag'] == 'data' for child in item['children'])]
    if kind == 'localtest':
        if filters:
            raise ValueError('A side-by-side install may not claim another app’s sign-in return.')
        return 'NO_GOOGLE_RETURN'
    expected = {'android:scheme': 'https', 'android:host': 'app.reunion.chat', 'android:path': '/native-auth/complete'}
    if len(filters) != 1 or filters[0]['attrs'].get('android:autoVerify') is not True:
        raise ValueError('Expected one Android sign-in return filter.')
    children = filters[0]['children']
    if ([node['attrs'] for node in children if node['tag'] == 'data'] != [expected]
            or [node['attrs'].get('android:name') for node in children if node['tag'] == 'action'] != ['android.intent.action.VIEW']
            or {node['attrs'].get('android:name') for node in children if node['tag'] == 'category'}
            != {'android.intent.category.DEFAULT', 'android.intent.category.BROWSABLE'}):
        raise ValueError('The sign-in return destination differs from the main site.')
    return 'DECLARED_ONLY'


def payload(archive, bundle=False):
    assets = 'base/assets/' if bundle else 'assets/'
    dex = 'base/dex/' if bundle else ''
    hashes = {}
    for entry in archive.infolist():
        if entry.is_dir():
            continue
        if entry.filename.startswith((assets + 'public/', assets + 'capacitor.')):
            key = entry.filename[len(assets):]
        elif entry.filename.startswith(dex) and re.fullmatch(r'classes\d*\.dex', entry.filename[len(dex):]):
            key = entry.filename[len(dex):]
        else:
            continue
        if key in hashes:
            raise ValueError('Duplicate packaged entry: ' + key)
        hashes[key] = sha256(archive.read(entry)).digest()
    return hashes


def compare_candidate(installed, candidate, manifest, kind):
    if kind != 'play':
        if candidate.suffix != '.apk' or sha256(installed.read_bytes()).digest() != sha256(candidate.read_bytes()).digest():
            raise ValueError('Installed APK differs from the selected local APK.')
        return
    # Play signs and splits an AAB. Compare the version, executable code and
    # bundled frontend, not the bytes of two different container formats.
    if candidate.suffix != '.aab':
        raise ValueError('A Play install requires the corresponding AAB.')
    with ZipFile(candidate) as source, ZipFile(installed) as apk:
        reference = protobuf_manifest(source.read('base/manifest/AndroidManifest.xml'))
        for key in ('package', 'android:versionCode', 'android:versionName'):
            if reference['attrs'][key] != manifest['attrs'][key]:
                raise ValueError('Installed identity differs from the AAB: ' + key)
        if payload(source, bundle=True) != payload(apk):
            raise ValueError('Installed DEX or frontend differs from the AAB. Review the delivered split packages.')


def inspect(installed, args, installer):
    sdk = args.sdk
    tools = sdk / 'build-tools/36.0.0'
    signer = tools / ('apksigner.bat' if os.name == 'nt' else 'apksigner')
    aapt = tools / ('aapt2.exe' if os.name == 'nt' else 'aapt2')
    info = read(signer, 'verify', '--print-certs', installed)
    certificates = re.findall(r'^Signer #\d+ certificate SHA-256 digest: ([a-fA-F0-9]{64})\s*$', info, re.M)
    if len(certificates) != 1:
        raise ValueError('Expected one valid signer.')
    package = TARGETS[args.kind]
    version = json.loads((HERE / 'android/internal-version.json').read_text(encoding='utf8'))
    play = args.kind == 'play'
    if play:
        verify_play_source(installer, certificates)
    elif args.kind == 'internal':
        require_signer(version, certificates)
    manifest = aapt_manifest(read(aapt, 'dump', 'xmltree', installed, '--file', 'AndroidManifest.xml'))
    compare_candidate(installed, args.candidate, manifest, args.kind)
    push = any(item['attrs'].get('android:name') == 'android.permission.POST_NOTIFICATIONS'
               for item in manifest['children'] if item['tag'] == 'uses-permission')
    if (play and not push) or (args.kind == 'localtest' and push):
        raise ValueError('Wrong notification configuration for this target.')
    verify_auth_manifest(manifest, package, play=play, push=push)
    app = next(x for x in manifest['children'] if x['tag'] == 'application')
    return_profile = verify_return_profile(app, args.kind)
    if app['attrs'].get('android:debuggable') or app['attrs'].get('android:allowBackup', True):
        raise ValueError('A non-debuggable service build with backups disabled is required.')
    with ZipFile(installed) as apk:
        config = json.loads(apk.read('assets/capacitor.config.json'))
        android = config['android']
        agent = 'ElynearMarket/global' + (' ElynearRelease/play-v1' if play else '')
        if (config['appId'] != package or config['server'].get('url') != 'https://app.reunion.chat'
                or android.get('appendUserAgent') != agent or android.get('allowMixedContent') is not False
                or android.get('webContentsDebuggingEnabled') is not False):
            raise ValueError('Unexpected service origin, package or distribution.')
        files = {k[7:]: v for k, v in payload(apk).items() if k.startswith('public/')}
        entry = verify_entry(apk.read('assets/public/index.html'), 'service', 'global', files)
        count = verify_staged_web(args.web_root, files)
        verify_service_client(b'\n'.join(apk.read('assets/public/' + k) for k in files
                                         if k.startswith('assets/') and k.endswith('.js')))
        audience = version['googleWebClientId']
        dex = verify_auth_dex(apk, sdk, application_id=package, play=play, push=push, google_audience=audience)
    return dict(result='PASS', verificationScope='installed Android base APK only', kind=args.kind,
                package=package, versionCode=manifest['attrs']['android:versionCode'],
                versionName=manifest['attrs']['android:versionName'], entryProfile=entry,
                baseSha256=sha256(installed.read_bytes()).hexdigest(), stagedAssetCount=count,
                evidence='Play installer, signer, AAB identity, DEX and web assets' if play else 'identical signed APK',
                startupPluginRegistrations=dex['startupPluginRegistrations'], pushConfigured=push,
                billingIncluded=play, androidReturn=return_profile, deviceLoginVerified='NOT_RUN', paymentVerified='NOT_RUN')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--transport-id', type=int, required=True, help='Transport from adb devices -l')
    parser.add_argument('--kind', choices=TARGETS, required=True, help='Global service builds only')
    parser.add_argument('--candidate', type=Path, required=True, help='Play AAB or exact signed local APK')
    parser.add_argument('--web-root', type=Path, required=True, help='Original Vite output for this build')
    parser.add_argument('--sdk', type=Path, default=os.environ.get('ANDROID_HOME') or os.environ.get('ANDROID_SDK_ROOT'))
    args = parser.parse_args()
    if not __debug__ or args.transport_id <= 0 or not args.sdk:
        parser.error('Use an explicit device transport, Android SDK and Python with assertions enabled.')
    adb = shutil.which('adb') or args.sdk / 'platform-tools' / ('adb.exe' if os.name == 'nt' else 'adb')
    device = [adb, '-t', args.transport_id]
    package = TARGETS[args.kind]
    with TemporaryDirectory(prefix='elynear-installed-') as folder:
        installed = Path(folder) / 'base.apk'
        path = installed_path(read(*device, 'shell', 'pm', 'path', '--user', '0', package), package)
        read(*device, 'pull', path, installed)
        installer = read(*device, 'shell', 'pm', 'list', 'packages', '-i', '--user', '0', package)
        report = inspect(installed, args, installer)
        if installed_path(read(*device, 'shell', 'pm', 'path', '--user', '0', package), package) != path:
            raise ValueError('Package changed during inspection.')
        print(json.dumps(report, indent=2))


if __name__ == '__main__':
    main()
