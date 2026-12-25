"""Offline checks for the reviewed Play kit. No build, install, launch or account access."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import sys
from zipfile import BadZipFile

from verify_installed_service import (
    CURRENT_PLAY_AAB, HERE, PACKAGE, RETURN_URL, TARGETS, read, verify_current_play,
    verify_return_resolution,
)

CODE, VERSION = 20261223, '1.0.4'
APK_SHA256 = '9b3da76feca1ca3879a412a3a30a9dcf8dd21bf9002c27010261f03c4c7dc313'
ORIGIN = 'https://app.reunion.chat'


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


def check_candidate(candidates, signed=None):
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
                    googleAudienceChecked=True, nativeGoogleCapabilityCodeVerified=True,
                    pushNotificationsConfigured=True, billingEnabled=True)
    if any(report.get(k) != v for k, v in required.items()):
        raise ValueError('Unexpected Play release verification result.')
    summary = {k: report[k] for k in required if k != 'result'}
    summary.update(stagedAssetCount=report['stagedAssetCount'], unsignedKit='VERIFIED',
                   uploadSignature='NOT_CHECKED', installedPayload='NOT_CHECKED',
                   deviceLogin='NOT_RUN', payment='NOT_RUN')
    if signed is not None:
        summary.update(verify_current_play('play', aab, signed), uploadSignature='VERIFIED')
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
    output = read(*shell, 'cmd', 'package', 'resolve-activity', '--brief', '--user', '0',
                  '-a', 'android.intent.action.VIEW', '-c', 'android.intent.category.BROWSABLE',
                  '-d', RETURN_URL)
    try:
        result['returnTarget'] = verify_return_resolution(output)
    except ValueError:
        result['returnTarget'] = 'NOT_RESOLVED_TO_PLAY_APP'
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--candidates', type=Path, required=True, help='Directory containing the numbered kits')
    parser.add_argument('--signed', type=Path, help='Check the signed return against this exact kit')
    parser.add_argument('--transport-id', type=int, help='Read package metadata for Android user 0 on this transport')
    args = parser.parse_args()
    try:
        result = check_candidate(args.candidates, args.signed)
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
