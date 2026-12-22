"""Save a checked APK/AAB pair locally, without replacing artifacts on verification failure."""
from hashlib import sha256
from pathlib import Path
from shutil import copyfile
from tempfile import TemporaryDirectory
import json


def save_verified_pair(report, target):
    if report['result'] != 'PASS' or report['stagedFrontendMatched'] is not True or report['apkAabWebAssetsMatched'] is not True:
        raise ValueError('A verified APK, AAB and staged frontend are required.')
    code = int(report['versionCode'])
    variant = 'play-' if report['billingEnabled'] else 'mainland-' if report['market'] == 'mainland' else ''
    name = f"xijie-{code}-{variant}" + ('signed' if report['signatureVerified'] else 'unsigned')
    saved = dict(report)
    with TemporaryDirectory(dir=target.parent, prefix='.verify-') as temp:
        pending = []
        for kind, digest in (('apk', 'sha256'), ('aab', 'aabSha256')):
            filename = name + '.' + kind
            staged = Path(temp) / filename
            copyfile(report[kind], staged)
            if sha256(staged.read_bytes()).hexdigest() != report[digest]:
                raise ValueError('Build output changed during verification: ' + kind)
            destination = target.parent / filename
            saved[kind] = str(destination)
            pending.append((staged, destination))
        receipt = Path(temp) / target.name
        receipt.write_text(json.dumps(saved, ensure_ascii=False, indent=2), encoding='utf-8')
        for staged, destination in pending:
            staged.replace(destination)
        receipt.replace(target)
    return saved
