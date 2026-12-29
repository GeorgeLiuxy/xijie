"""Read installed Android APKs and compare them with this build. Never installs or launches."""
import argparse
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZIP_STORED, ZipFile

from internal_signing import require_signer
from verify_play_handoff import UPLOAD_CERT as LEGACY_UPLOAD_CERT
from native_auth_package_checks import (
    aapt_manifest, android_web_assets, native_library_inventory, protobuf_manifest, verify_auth_dex, verify_auth_manifest,
)
from service_entry import verify_entry, verify_service_client, verify_staged_web


HERE = Path(__file__).resolve().parent
PACKAGE = 'app.elysium.xijie'
# The reviewed, unsigned Play upload from ef8beb5. A version number alone
# doesn't distinguish two rebuilds of the same release.
CURRENT_PLAY_AAB = 'ea3631ccf2ade189b3554333530809045c4e7e79d6e53b6be6962cc02f7209d8'
# The upload-key reset affects only the upload, never Android App Links or
# the Play distribution signer. Bind the new pin to the one signed 1.0.6 file.
CURRENT_PLAY_SIGNED_AAB = '8880b914c2f06669370380e74d8a4b4d420ed7d1b060a85196e28b94328f476f'
CURRENT_UPLOAD_CERT = '538f098fcd894daecfc26398fb63404902445ce76e0b4f614a9d81b182577d67'
RETURN_URL = 'https://app.reunion.chat/native-auth/complete'
# Match implicit startActivity as documented for PackageManager.resolveActivity.
# MATCH_DEFAULT_ONLY (0x10000) filters out handlers that cannot be defaults.
# Do not set a package or component. A browser or chooser must still fail.
RETURN_QUERY = ('cmd', 'package', 'resolve-activity', '--brief', '--query-flags', '65536',
                '--user', '0', '-a', 'android.intent.action.VIEW',
                '-c', 'android.intent.category.BROWSABLE', '-d', RETURN_URL)
# Observed on both Play Console's signed universal APK and the store-delivered
# base APK. This is distinct from the application and upload signers.
PLAY_STAMP = '3257d599a49d2c961a471ca9843f59d341a405884583fc087df4237b733bbd6d'
SIDE_BY_SIDE = {'localtest': PACKAGE + '.localtest', 'sessionqa': PACKAGE + '.sessionqa'}
TARGETS = {'play': PACKAGE, 'internal': 'app.elysium.figma.dev', **SIDE_BY_SIDE}


def verify_service_config(config, kind):
    """The same package and web assets may have been built for a USB-only server."""
    server = config.get('server')
    origin = server.get('url') if isinstance(server, dict) else None
    if origin != 'https://app.reunion.chat':
        raise ValueError('Expected the HTTPS main site. A USB or preview build cannot verify main-site features.')
    android = config.get('android', {})
    agent = 'ElynearMarket/global' + (' ElynearRelease/play-v1' if kind == 'play' else '')
    if (config.get('appId') != TARGETS[kind] or not isinstance(android, dict) or android.get('appendUserAgent') != agent
            or android.get('allowMixedContent') is not False or android.get('webContentsDebuggingEnabled') is not False):
        raise ValueError('Unexpected package, WebView settings or distribution.')
    return origin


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


def configuration_paths(output, base):
    """Only accept configuration APKs installed alongside this exact base APK."""
    parent = base.removesuffix('base.apk')
    parts = {}
    for line in output.splitlines():
        if not line.startswith('package:') or line == 'package:' + base:
            continue
        path = line.removeprefix('package:')
        name = path.removeprefix(parent)
        if (not path.startswith(parent) or not re.fullmatch(r'split_config\.[A-Za-z0-9_-]+\.apk', name)
                or name.casefold() in parts):
            raise ValueError('Unexpected or duplicate Play configuration APK.')
        parts[name.casefold()] = path
    return sorted(parts.values())


def check_configuration(manifest, name, code):
    attrs = manifest['attrs']
    if (attrs.get('package') != PACKAGE or attrs.get('android:versionCode') != code
            or attrs.get('split') != name.removeprefix('split_').removesuffix('.apk')):
        raise ValueError('Play configuration APK identity differs from the base.')
    apps = [node for node in manifest['children'] if node['tag'] == 'application']
    if len(apps) != 1 or apps[0]['attrs'].get('android:hasCode') is not False:
        raise ValueError('Expected a configuration APK without executable DEX.')


def check_libraries(bundle, apks, abi):
    """Compare native code for the device ABI across the base and all configuration APKs."""
    with ZipFile(bundle) as source:
        expected = {k: v for k, v in native_library_inventory(source, bundle=True).items()
                    if k.split('/')[1] == abi}
    if not expected:
        raise ValueError('Device ABI is missing from the reviewed Play bundle.')
    actual = {}
    for index, path in enumerate(apks):
        with ZipFile(path) as archive:
            if index and any(name.endswith('.dex') or name.startswith((
                    'assets/public/', 'assets/capacitor.', 'assets/native-bridge.js')) for name in archive.namelist()):
                raise ValueError('Unexpected app payload in a configuration APK.')
            libraries = native_library_inventory(archive)
            if actual.keys() & libraries.keys() or any(archive.getinfo(name).compress_type != ZIP_STORED
                                                       for name in libraries):
                raise ValueError('Duplicate or compressed native library.')
            actual.update(libraries)
    if actual != expected:
        raise ValueError('Installed native libraries differ from the reviewed Play bundle.')
    return len(actual)


def inspect_configurations(device, paths, installed, args, report):
    tools = args.sdk / 'build-tools/36.0.0'
    signer = tools / ('apksigner.bat' if os.name == 'nt' else 'apksigner')
    aapt = tools / ('aapt2.exe' if os.name == 'nt' else 'aapt2')
    align = tools / ('zipalign.exe' if os.name == 'nt' else 'zipalign')
    abi = read(*device, 'shell', 'getprop', 'ro.product.cpu.abi').strip()
    apks, hashes = [installed], {}
    for path in paths:
        split = installed.with_name(path.rsplit('/', 1)[1])
        read(*device, 'pull', path, split)
        info = read(signer, 'verify', '--verbose', '--print-certs', split)
        if distribution_signer(info) != report['installedCertificate']:
            raise ValueError('Play configuration APK signer differs from the base.')
        manifest = aapt_manifest(read(aapt, 'dump', 'xmltree', split, '--file', 'AndroidManifest.xml'))
        check_configuration(manifest, split.name, report['versionCode'])
        apks.append(split)
        hashes[split.name] = sha256(split.read_bytes()).hexdigest()
    for apk in apks:
        read(align, '-c', '-P', '16', '4', apk)
    count = check_libraries(args.candidate, apks, abi)
    if sha256(args.candidate.read_bytes()).hexdigest() != CURRENT_PLAY_SIGNED_AAB:
        raise ValueError('Signed Play build changed during split inspection.')
    return dict(abi=abi, nativeLibrariesMatched=count, configurationApksSha256=hashes)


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
    if kind in SIDE_BY_SIDE:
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
    dex = 'base/dex/' if bundle else ''
    hashes = android_web_assets(archive, bundle)
    for entry in archive.infolist():
        if entry.is_dir() or not entry.filename.startswith(dex):
            continue
        key = entry.filename[len(dex):]
        if not re.fullmatch(r'classes\d*\.dex', key):
            continue
        if key in hashes:
            raise ValueError('Duplicate packaged entry: ' + key)
        hashes[key] = sha256(archive.read(entry)).digest()
    return hashes


def distribution_signer(info, require_stamp=False):
    certificates = re.findall(r'^Signer #\d+ certificate SHA-256 digest: ([a-fA-F0-9]{64})\s*$', info, re.M)
    if len(certificates) != 1:
        raise ValueError('Expected one valid signer.')
    if require_stamp:
        stamps = re.findall(r'^Source Stamp Signer certificate SHA-256 digest: ([a-fA-F0-9]{64})\s*$', info, re.M)
        verified = re.findall(r'^Verified for SourceStamp: (\S+)\s*$', info, re.M)
        if verified != ['true'] or [value.lower() for value in stamps] != [PLAY_STAMP]:
            raise ValueError('Expected one verified Play source stamp with the reviewed certificate.')
    return certificates[0].lower()


def protected_manifest(manifest, variant):
    # Validate the extra Play declarations first. Check the original application
    # permission set on a separate view, never change the input or the package.
    license_name = 'com.android.vending.CHECK_LICENSE'
    extra = [node for node in manifest['children'] if node['attrs'].get('android:name') == license_name]
    if extra != [{'tag': 'uses-permission', 'attrs': {'android:name': license_name}, 'children': []}]:
        raise ValueError('Unexpected Play license permission.')
    apps = [node for node in manifest['children'] if node['tag'] == 'application']
    if len(apps) != 1 or apps[0]['attrs'].get('android:name') != 'com.pairip.application.Application':
        raise ValueError('Missing reviewed Play protection application.')
    app = apps[0]
    if app['attrs'].get('android:debuggable', False) is not False or app['attrs'].get('android:allowBackup') is not False:
        raise ValueError('Play package permits debugging or backups.')
    expected = {
        'com.pairip.licensecheck.LicenseActivity': ('activity', {'android:exported': False}),
        'com.android.stamp.source': ('meta-data', {'android:value': 'https://play.google.com/store'}),
        'com.android.stamp.type': ('meta-data', {'android:value': 'STAMP_TYPE_' + variant + '_APK'}),
    }
    for name, (tag, attrs) in expected.items():
        found = [node for node in app['children'] if node['attrs'].get('android:name') == name]
        if found != [{'tag': tag, 'attrs': {'android:name': name, **attrs}, 'children': []}]:
            raise ValueError('Unexpected Google Play protection declaration: ' + name)
    return {**manifest, 'children': [node for node in manifest['children'] if node is not extra[0]]}


def compare_identity(reference, manifest):
    for key in ('package', 'android:versionCode', 'android:versionName'):
        if reference['attrs'][key] != manifest['attrs'][key]:
            raise ValueError('Installed identity differs from the selected build: ' + key)


def compare_upload_payload(original, installed):
    """Report the protected DEX difference. This alone cannot verify the delivered code."""
    changed = {name for name in original.keys() | installed.keys() if original.get(name) != installed.get(name)}
    if changed != {'classes.dex'} or not original.get('classes.dex') or not installed.get('classes.dex'):
        raise ValueError('Unexpected difference between signed AAB and Play delivery.')
    return dict(matchingBundleEntries=len(original) - 1, playTransformedEntry='classes.dex',
                originalDexSha256=original['classes.dex'].hex(), deliveredDexSha256=installed['classes.dex'].hex())


def compare_play_payloads(original, universal, installed):
    if universal != installed:
        raise ValueError('Installed code or assets differ from Google Play’s signed reference.')
    return dict(verifiedPayloadEntries=len(installed), **compare_upload_payload(original, installed))


def verify_upload(bundle, certificate):
    java = shutil.which('java')
    if not java:
        raise ValueError('Java 21 is required to verify the signed upload bundle.')
    return read(java, HERE / 'android/VerifyBundleSignature.java', bundle, certificate).strip()


def verify_current_play(kind, baseline, bundle):
    """Bind one reviewed unsigned build to its signed return, including non-DEX resources."""
    if kind != 'play' or bundle.suffix != '.aab' or baseline.suffix != '.aab':
        raise ValueError('Current Play verification requires the original unsigned AAB and its signed AAB.')
    for path in (baseline, bundle):
        if path.is_symlink() or not path.is_file() or not 0 < path.stat().st_size < 32 * 1024 * 1024:
            raise ValueError('Expected a regular, non-empty Play bundle under 32 MiB.')
    original_bytes = baseline.read_bytes()
    if sha256(original_bytes).hexdigest() != CURRENT_PLAY_AAB:
        raise ValueError('Unsigned AAB is not the current reviewed Play build.')
    digest = sha256(bundle.read_bytes()).hexdigest()
    with ZipFile(BytesIO(original_bytes)) as original, ZipFile(bundle) as signed:
        names = set(signed.namelist())
        expected = set(original.namelist())
        if len(names) != len(signed.infolist()) or not expected <= names:
            raise ValueError('Duplicate or missing Play bundle entries.')
        extra = names - expected
        sf = [name for name in extra if re.fullmatch(r'META-INF/[A-Z0-9_-]{1,8}\.SF', name)]
        if len(sf) != 1 or extra != {'META-INF/MANIFEST.MF', sf[0], sf[0][:-3] + '.RSA'}:
            raise ValueError('Only the original upload signature files may be added.')
        if any(not 0 < signed.getinfo(name).file_size <= 1024 * 1024 for name in extra):
            raise ValueError('Invalid Play signature file size.')
        for entry in original.infolist():
            if (entry.file_size != signed.getinfo(entry.filename).file_size
                    or original.read(entry) != signed.read(entry.filename)):
                raise ValueError('Signed Play build differs from the approved candidate.')
    if digest != CURRENT_PLAY_SIGNED_AAB:
        raise ValueError('Signed AAB is not the reviewed Mac upload.')
    if verify_upload(bundle, CURRENT_UPLOAD_CERT) != f'Verified signed bundle entries: {len(expected)}':
        raise ValueError('The upload signature does not cover the full Play build.')
    if sha256(bundle.read_bytes()).hexdigest() != digest:
        raise ValueError('Signed Play build changed during verification.')
    return dict(unsignedAabSha256=CURRENT_PLAY_AAB, signedAabSha256=digest, signedEntries=len(expected),
                uploadCertificate=CURRENT_UPLOAD_CERT)


def verify_return_resolution(output):
    # Query the OS without specifying a package. Forcing -p would also match
    # an activity when Android actually hands the link to a browser.
    targets = [line.strip() for line in output.splitlines() if '/' in line]
    if targets != [PACKAGE + '/app.elysium.figma.dev.MainActivity']:
        raise ValueError('Android does not resolve the sign-in return to the Play application.')
    return 'RESOLVED_TO_PLAY_APP'


def delivery_upload(bundle, reviewed):
    """Reuse a verified current build only while its exact signed bytes still match."""
    digest = sha256(bundle.read_bytes()).hexdigest()
    certificate = CURRENT_UPLOAD_CERT if digest == CURRENT_PLAY_SIGNED_AAB else LEGACY_UPLOAD_CERT
    if reviewed is None:
        # Historical diagnostics do not establish acceptance for the current build.
        verify_upload(bundle, certificate)
    elif (digest != CURRENT_PLAY_SIGNED_AAB or digest != reviewed['signedAabSha256']
          or certificate != reviewed['uploadCertificate']):
        raise ValueError('Signed Play build changed before delivery comparison.')
    return dict(uploadCertificate=certificate, bundleSha256=digest)


def inspect_protected_device(installed, bundle, manifest, info, reviewed):
    """Collect evidence on-device without declaring a match to a universal APK."""
    if not reviewed:
        raise ValueError('A reviewed current Play baseline is required for device-only evidence.')
    upload = delivery_upload(bundle, reviewed)
    actual = distribution_signer(info, True)
    verify_auth_manifest(protected_manifest(manifest, 'DISTRIBUTION'), PACKAGE, play=True, push=True)
    with ZipFile(bundle) as source, ZipFile(installed) as apk:
        original = protobuf_manifest(source.read('base/manifest/AndroidManifest.xml'))
        compare_identity(original, manifest)
        verify_auth_manifest(original, PACKAGE, play=True, push=True)
        difference = compare_upload_payload(payload(source, bundle=True), payload(apk))
    return dict(**difference, **upload, distributionCertificate=actual, sourceStampCertificate=PLAY_STAMP,
                independentDexComparison='PENDING')


def verify_play_delivery(installed, bundle, universal, manifest, info, signer, aapt, reviewed=None):
    if bundle.suffix != '.aab' or universal.suffix != '.apk':
        raise ValueError('Provide the signed upload AAB and the signed Play universal APK.')
    upload = delivery_upload(bundle, reviewed)
    reference_info = read(signer, 'verify', '--verbose', '--print-certs', universal)
    actual = distribution_signer(info, True)
    if distribution_signer(reference_info, True) != actual:
        raise ValueError('The two Play APKs have different distribution signers.')
    reference_manifest = aapt_manifest(read(aapt, 'dump', 'xmltree', universal, '--file', 'AndroidManifest.xml'))
    compare_identity(reference_manifest, manifest)
    verify_auth_manifest(protected_manifest(reference_manifest, 'STANDALONE'), PACKAGE, play=True, push=True)
    verify_auth_manifest(protected_manifest(manifest, 'DISTRIBUTION'), PACKAGE, play=True, push=True)
    with ZipFile(bundle) as source, ZipFile(universal) as reference, ZipFile(installed) as apk:
        original = protobuf_manifest(source.read('base/manifest/AndroidManifest.xml'))
        compare_identity(original, manifest)
        verify_auth_manifest(original, PACKAGE, play=True, push=True)
        payload_report = compare_play_payloads(payload(source, bundle=True), payload(reference), payload(apk))
    if sha256(bundle.read_bytes()).hexdigest() != upload['bundleSha256']:
        raise ValueError('Signed Play build changed during delivery comparison.')
    return dict(**payload_report, **upload, distributionCertificate=actual, sourceStampCertificate=PLAY_STAMP,
                universalSha256=sha256(universal.read_bytes()).hexdigest())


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
        compare_identity(reference, manifest)
        if payload(source, bundle=True) != payload(apk):
            raise ValueError('Installed DEX or frontend differs from the AAB. Review the delivered split packages.')


def inspect(installed, args, installer):
    sdk = args.sdk
    tools = sdk / 'build-tools/36.0.0'
    signer = tools / ('apksigner.bat' if os.name == 'nt' else 'apksigner')
    aapt = tools / ('aapt2.exe' if os.name == 'nt' else 'aapt2')
    universal = getattr(args, 'play_universal', None)
    baseline = getattr(args, 'play_baseline', None)
    device_only = getattr(args, 'play_device_only', False)
    if device_only and (args.kind != 'play' or baseline is None or universal is not None):
        raise ValueError('Device-only inspection requires a Play baseline and no universal APK.')
    if universal is not None and args.kind != 'play':
        raise ValueError('Only a Play installation can have a Play universal reference.')
    info = read(signer, 'verify', '--verbose', '--print-certs', installed)
    certificates = [distribution_signer(info)]
    package = TARGETS[args.kind]
    version = json.loads((HERE / 'android/internal-version.json').read_text(encoding='utf8'))
    play = args.kind == 'play'
    if play:
        verify_play_source(installer, certificates)
    elif args.kind == 'internal':
        require_signer(version, certificates)
    manifest = aapt_manifest(read(aapt, 'dump', 'xmltree', installed, '--file', 'AndroidManifest.xml'))
    current = None
    if baseline is not None:
        current = verify_current_play(args.kind, baseline, args.candidate)
    delivery = None
    if device_only:
        delivery = inspect_protected_device(installed, args.candidate, manifest, info, current)
    elif universal is None:
        compare_candidate(installed, args.candidate, manifest, args.kind)
    else:
        delivery = verify_play_delivery(installed, args.candidate, universal, manifest, info, signer, aapt, current)
    push = any(item['attrs'].get('android:name') == 'android.permission.POST_NOTIFICATIONS'
               for item in manifest['children'] if item['tag'] == 'uses-permission')
    if (play and not push) or (args.kind in SIDE_BY_SIDE and push):
        raise ValueError('Wrong notification configuration for this target.')
    with ZipFile(installed) as apk:
        origin = verify_service_config(json.loads(apk.read('assets/capacitor.config.json')), args.kind)
        if delivery is None:
            verify_auth_manifest(manifest, package, play=play, push=push)
        app = next(x for x in manifest['children'] if x['tag'] == 'application')
        return_profile = verify_return_profile(app, args.kind)
        if app['attrs'].get('android:debuggable') or app['attrs'].get('android:allowBackup', True):
            raise ValueError('A non-debuggable service build with backups disabled is required.')
        assets = android_web_assets(apk)
        files = {k[7:]: v for k, v in assets.items() if k.startswith('public/')}
        entry = verify_entry(apk.read('assets/public/index.html'), 'service', 'global', files)
        count = verify_staged_web(args.web_root, files)
        verify_service_client(b'\n'.join(apk.read('assets/public/' + k) for k in files
                                         if k.startswith('assets/') and k.endswith('.js')))
        audience = version['googleWebClientId']
        dex = verify_auth_dex(apk, sdk, application_id=package, play=play, push=push, google_audience=audience)
    if current and sha256(args.candidate.read_bytes()).hexdigest() != current['signedAabSha256']:
        raise ValueError('Signed Play build changed during device comparison.')
    return dict(result='PARTIAL' if device_only else 'PASS',
                verificationScope='installed Android base APK only', kind=args.kind,
                buildScope='DEVICE_ONLY' if device_only else 'CURRENT_PLAY' if current else 'DIAGNOSTIC_ONLY',
                **({'playCandidate': current} if current else {}),
                package=package, serviceOrigin=origin, versionCode=manifest['attrs']['android:versionCode'],
                versionName=manifest['attrs']['android:versionName'], entryProfile=entry,
                baseSha256=sha256(installed.read_bytes()).hexdigest(), stagedAssetCount=count,
                installedCertificate=certificates[0], nativeBridgeSha256=assets['native-bridge.js'].hex(),
                evidence='Device identity and assets checked. Independent Play DEX comparison pending.' if device_only else
                'Signed upload and matching Play-protected universal code and assets' if delivery else
                'Play installer, signer, AAB identity, DEX and web assets' if play else 'identical signed APK',
                **({'playDevice': delivery} if device_only else {'playDelivery': delivery} if delivery else {}),
                startupPluginRegistrations=dex['startupPluginRegistrations'], pushConfigured=push,
                billingIncluded=play, androidReturn=return_profile, deviceLoginVerified='NOT_RUN', paymentVerified='NOT_RUN')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--transport-id', type=int, required=True, help='Transport from adb devices -l')
    parser.add_argument('--kind', choices=TARGETS, required=True, help='Global service builds only')
    parser.add_argument('--candidate', type=Path, required=True, help='Play AAB or exact signed local APK')
    parser.add_argument('--play-baseline', type=Path,
                        help='Verify this Play build, installed configuration APKs and the default sign-in return handler')
    reference = parser.add_mutually_exclusive_group()
    reference.add_argument('--play-universal', type=Path,
                           help='For protected Play builds, the signed universal APK from Play Console for this version')
    reference.add_argument('--play-device-only', action='store_true',
                           help='Partial evidence for a protected Play install. Requires --play-baseline. Exits 3.')
    parser.add_argument('--web-root', type=Path, required=True, help='Original Vite output for this build')
    parser.add_argument('--sdk', type=Path, default=os.environ.get('ANDROID_HOME') or os.environ.get('ANDROID_SDK_ROOT'))
    args = parser.parse_args()
    if not __debug__ or args.transport_id <= 0 or not args.sdk:
        parser.error('Use an explicit device transport, Android SDK and Python with assertions enabled.')
    if args.play_device_only and not args.play_baseline:
        parser.error('--play-device-only requires --play-baseline.')
    if args.play_baseline and args.kind != 'play':
        parser.error('Current Play verification cannot use a local or internal package.')
    adb = shutil.which('adb') or args.sdk / 'platform-tools' / ('adb.exe' if os.name == 'nt' else 'adb')
    device = [adb, '-t', args.transport_id]
    package = TARGETS[args.kind]
    with TemporaryDirectory(prefix='elynear-installed-') as folder:
        installed = Path(folder) / 'base.apk'
        paths = read(*device, 'shell', 'pm', 'path', '--user', '0', package)
        path = installed_path(paths, package)
        read(*device, 'pull', path, installed)
        installer = read(*device, 'shell', 'pm', 'list', 'packages', '-i', '--user', '0', package)
        report = inspect(installed, args, installer)
        if args.play_baseline:
            splits = configuration_paths(paths, path)
            report['playSplits'] = inspect_configurations(device, splits, installed, args, report)
            report['verificationScope'] = 'installed Android base and configuration APKs'
            report['androidReturnResolution'] = verify_return_resolution(read(*device, 'shell', *RETURN_QUERY))
        after = read(*device, 'shell', 'pm', 'path', '--user', '0', package)
        if installed_path(after, package) != path or (args.play_baseline and configuration_paths(after, path) != splits):
            raise ValueError('Package changed during inspection.')
        print(json.dumps(report, indent=2))
        if args.play_device_only:
            raise SystemExit(3)


if __name__ == '__main__':
    main()
