"""Offline checks for the reviewed Play kit. No build, install, launch or account access."""
import argparse
from datetime import datetime, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import sys
from zipfile import BadZipFile

from verify_installed_service import (
    CURRENT_PLAY_AAB, CURRENT_UPLOAD_CERT, HERE, PACKAGE, PLAY_STAMP, RETURN_QUERY, TARGETS,
    distribution_signer, read, verify_current_play, verify_return_resolution,
)

CODE, VERSION = 20261230, '1.0.6'
APK_SHA256 = 'a1b682e51c08d6deea1e2c15de9350120ea4431c602153be395e3f93b44023e4'
# Play Console's signed universal APK for 20261230, distinct from the unsigned build above.
UNIVERSAL_SHA256 = None  # Reject all downloads until the Play reference has been verified.
DISTRIBUTION_CERT = 'c36af3d1600d68195779de486802badbfd228163f694dca071a7379a981a37ac'
BRIDGE_SHA256 = '44ae55c944c91d5ebeb1ca2374e831d7920d1af6464faef8f0001a96252109bc'
ORIGIN = 'https://app.reunion.chat'
# Effective time in Google's reset acknowledgement, independent of the
# self-signed X.509 certificate's local notBefore timestamp.
UPLOAD_VALID_FROM = datetime(2026, 12, 27, 3, 55, tzinfo=timezone.utc)


def upload_key_status(now, play_upload_der=None):
    """No clock or certificate file by itself proves Play has accepted a release."""
    status = 'WAIT_FOR_ACTIVATION' if now < UPLOAD_VALID_FROM else 'CHECK_PLAY_CONSOLE'
    if play_upload_der is not None:
        if now < UPLOAD_VALID_FROM:
            raise ValueError('Google Play blocks new uploads until the upload key reset takes effect.')
        if (play_upload_der.is_symlink() or not play_upload_der.is_file()
                or not 0 < play_upload_der.stat().st_size <= 64 * 1024
                or sha256(play_upload_der.read_bytes()).hexdigest() != CURRENT_UPLOAD_CERT):
            raise ValueError('Download the matching upload certificate in DER format from Play Console.')
        status = 'CERTIFICATE_FILE_MATCHES'
    return dict(uploadKeyValidFrom=UPLOAD_VALID_FROM.isoformat(), uploadKeyCheck=status)


def candidate_files(candidates):
    name = f'Elynear-Play-{VERSION}-{CODE}-{CURRENT_PLAY_AAB[:8]}'
    mobile = candidates / str(CODE) / name / 'mobile'
    base = mobile / 'artifacts' / f'xijie-{CODE}-play-unsigned'
    apk, aab = base.with_suffix('.apk'), base.with_suffix('.aab')
    for path, digest in [(aab, CURRENT_PLAY_AAB), (apk, APK_SHA256)]:
        if not path.is_file() or path.is_symlink() or path.stat().st_size > 32 * 1024 * 1024:
            raise ValueError(f'Missing or invalid reviewed file: {path.name}')
        if sha256(path.read_bytes()).hexdigest() != digest:
            raise ValueError(f'File differs from the reviewed Play kit: {path.name}')
    return apk, aab, mobile / '.tmp/release-web'


def check_play_reference(path):
    """Authenticate the reviewed download independently of the device and upload-key checks."""
    if UNIVERSAL_SHA256 is None:
        raise ValueError(f'No reviewed Google Play universal APK digest for {CODE}. Independent comparison pending.')
    if (path.is_symlink() or not path.is_file() or path.suffix.lower() != '.apk'
            or not 0 < path.stat().st_size <= 32 * 1024 * 1024
            or sha256(path.read_bytes()).hexdigest() != UNIVERSAL_SHA256):
        raise ValueError(f'Expected the reviewed Google Play universal APK for {CODE}.')
    sdk = os.environ.get('ANDROID_HOME') or os.environ.get('ANDROID_SDK_ROOT')
    if not sdk and os.environ.get('LOCALAPPDATA'):
        sdk = Path(os.environ['LOCALAPPDATA']) / 'Android/Sdk'
    if not sdk:
        raise ValueError('Set ANDROID_HOME to verify the Google Play universal APK.')
    signer = Path(sdk) / 'build-tools/36.0.0' / ('apksigner.bat' if os.name == 'nt' else 'apksigner')
    info = read(signer, 'verify', '--verbose', '--print-certs', path)
    cert = distribution_signer(info, require_stamp=True)
    if cert != DISTRIBUTION_CERT or sha256(path.read_bytes()).hexdigest() != UNIVERSAL_SHA256:
        raise ValueError('Unexpected Play distribution signer or change to the universal APK.')
    return dict(status='VERIFIED_REFERENCE_ONLY', sha256=UNIVERSAL_SHA256,
                distributionCertificate=cert, sourceStampCertificate=PLAY_STAMP)


def check_candidate(candidates, signed=None, play_upload_der=None):
    apk, aab, web = candidate_files(candidates)
    result = subprocess.check_output([
        sys.executable, '-EB', str(HERE / 'verify-release.py'), str(apk),
        '--aab', str(aab), '--web-root', str(web), '--origin', ORIGIN,
        '--market', 'global', '--play', '--push', '--version-code', str(CODE),
        '--version-name', VERSION,
    ], timeout=240)
    report = json.loads(result)
    required = dict(result='PASS', package=PACKAGE, versionCode=CODE, versionName=VERSION,
                    origin=ORIGIN, market='global', aabSha256=CURRENT_PLAY_AAB,
                    stagedAssetCount=121, nativeBridgeSha256=BRIDGE_SHA256,
                    googleAudienceChecked=True, nativeGoogleCapabilityCodeVerified=True,
                    pushNotificationsConfigured=True, billingEnabled=True)
    if any(report.get(k) != v for k, v in required.items()):
        raise ValueError('Unexpected Play release verification result.')
    summary = {k: report[k] for k in required if k != 'result'}
    summary.update(unsignedKit='VERIFIED',
                   uploadSignature='NOT_CHECKED', installedPayload='NOT_CHECKED',
                   deviceLogin='NOT_RUN', payment='NOT_RUN')
    if signed is not None:
        summary.update(verify_current_play('play', aab, signed), uploadSignature='VERIFIED')
        summary.update(upload_key_status(datetime.now(timezone.utc), play_upload_der))
    return summary


def device_inventory(output):
    """Only show this project's packages. Matching metadata never proves the payload."""
    apps = {}
    for line in output.splitlines():
        fields = line.split()
        if not fields or not fields[0].startswith('package:'):
            continue
        name = fields[0][len('package:'):]
        if name not in TARGETS.values():
            continue
        installers = [s.removeprefix('installer=') for s in fields[1:] if s.startswith('installer=')]
        codes = [s.removeprefix('versionCode:') for s in fields[1:] if s.startswith('versionCode:')]
        if (name in apps or len(codes) != 1 or not codes[0].isdecimal()
                or len(installers) != 1 or not installers[0]):
            raise ValueError('Incomplete or ambiguous Android package metadata.')
        apps[name] = dict(versionCode=int(codes[0]), fromPlay=installers[0] == 'com.android.vending')
    official = apps.get(PACKAGE)
    if not official:
        state = 'PLAY_APP_MISSING'
    elif not official['fromPlay']:
        state = 'INSTALLER_MISMATCH'
    elif official['versionCode'] != CODE:
        state = 'VERSION_MISMATCH'
    else:
        state = 'METADATA_MATCH_ONLY'
    return dict(packages=apps, installation=state)


def device_status(transport):
    if transport <= 0:
        raise ValueError('Choose a positive transport ID from adb devices -l.')
    shell = ['adb', '-t', str(transport), 'shell']
    result = device_inventory(read(*shell, 'pm', 'list', 'packages', '--user', '0',
                                   '--show-versioncode', '-i', 'app.elysium'))
    output = read(*shell, *RETURN_QUERY)
    try:
        result['returnTarget'] = verify_return_resolution(output)
    except ValueError:
        result['returnTarget'] = 'NOT_RESOLVED_TO_PLAY_APP'
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--candidates', type=Path, required=True, help='Directory containing the numbered kits')
    parser.add_argument('--signed', type=Path, help='Check the exact reviewed Mac-signed AAB and its contents')
    parser.add_argument('--play-upload-der', type=Path,
                        help='After activation, compare a fresh Play upload certificate with the signed build')
    parser.add_argument('--play-universal', type=Path,
                        help='Check the reviewed Play Console signed universal APK offline, without installing')
    parser.add_argument('--transport-id', type=int, help='Read package metadata for Android user 0 on this transport')
    args = parser.parse_args()
    if args.play_upload_der is not None and args.signed is None:
        parser.error('--play-upload-der requires --signed.')
    if args.play_universal is not None and args.signed is None:
        parser.error('--play-universal requires --signed.')
    try:
        result = check_candidate(args.candidates, args.signed, args.play_upload_der)
        if args.play_universal is not None:
            result['playReference'] = check_play_reference(args.play_universal)
    except (OSError, ValueError, BadZipFile, subprocess.SubprocessError) as error:
        parser.exit(1, f'Play preflight failed: {error}\n')
    if args.transport_id is not None:
        try:
            result['device'] = device_status(args.transport_id)
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            # Keep the independent kit result when the USB connection disappears.
            result['device'] = dict(installation='DEVICE_CHECK_FAILED')
            print(f'Device inspection failed: {error}', file=sys.stderr)
    print(json.dumps(result, indent=2))
    device = result.get('device')
    if device and (device['installation'] != 'METADATA_MATCH_ONLY'
                   or device['returnTarget'] != 'RESOLVED_TO_PLAY_APP'):
        return 2
    return 0


if __name__ == '__main__':
    sys.exit(main())
