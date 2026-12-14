"""One Android versionCode sequence for every main-site internal APK."""
from contextlib import contextmanager
from hashlib import sha256
import json
import os
import re
from zipfile import ZipFile


def content_sha256(apk):
    """Digest uncompressed files by name, excluding ZIP framing and timestamps."""
    files = {}
    with ZipFile(apk) as archive:
        for entry in archive.infolist():
            if entry.is_dir():
                continue
            if entry.filename in files or entry.orig_filename != entry.filename:
                raise ValueError('Ambiguous APK file name: ' + entry.filename)
            files[entry.filename] = sha256(archive.read(entry)).hexdigest()
    if not files:
        raise ValueError('Empty APK')
    manifest = json.dumps(files, ensure_ascii=False, sort_keys=True, separators=(',', ':'))
    return sha256(manifest.encode('utf-8')).hexdigest()


def check_version(version, market):
    published = version.get('published')
    if (not isinstance(published, dict) or not isinstance(published.get('contentSha256'), str) or
            not re.fullmatch('[a-f0-9]{64}', published['contentSha256'])):
        raise ValueError('Missing or invalid published APK baseline in android/internal-version.json')
    for record in (version, published):
        code = record.get('versionCode')
        if (type(code) is not int or not 2 <= code <= 2100000000 or
                not re.fullmatch(r'[1-9][0-9]*[.][0-9]+[.][0-9]+', str(record.get('versionName')))):
            raise ValueError('Invalid versionCode or versionName in android/internal-version.json')
    if any(m not in ('global', 'mainland') for m in (market, published.get('market'))):
        raise ValueError('Invalid internal market')
    if version['versionCode'] < published['versionCode']:
        raise ValueError('versionCode is below the last published build')
    if version['versionCode'] == published['versionCode'] and (
            version['versionName'] != published['versionName'] or market != published['market']):
        raise ValueError('Increase versionCode before changing versionName or market')


def artifact_name(version, market):
    major = version['versionName'].split('.')[0]
    suffix = '-mainland' if market == 'mainland' else ''
    return f'elynear-v{major}{suffix}-internal.apk'


def check_contents(version, market, apk, output, read_code):
    check_version(version, market)
    code = version['versionCode']
    digest = content_sha256(apk)
    published = version['published']
    if code == published['versionCode'] and digest != published['contentSha256']:
        raise ValueError('Published APK content changed. Increase versionCode.')
    # Include older feature-named builds too. Their repeated code 1 predates V1.
    for previous in sorted(output.glob('elynear-*-internal.apk')):
        old = read_code(previous)
        if old is None:  # A different application ID has its own sequence.
            continue
        if old > code:
            raise ValueError(f'versionCode is below {previous.name} ({old})')
        if old == code:
            other_target = (re.fullmatch(r'elynear-v[1-9][0-9]*(?:-mainland)?-internal[.]apk', previous.name)
                            and previous.name != artifact_name(version, market))
            if other_target or content_sha256(previous) != digest:
                raise ValueError(f'{previous.name} already uses versionCode {code}. Increase versionCode.')
    return dict(versionName=version['versionName'], versionCode=code, market=market, contentSha256=digest)


@contextmanager
def build_lock(path):
    """Guard shared Vite/Gradle output and the final cross-market check and replace."""
    with path.open('a+b') as lock:
        try:
            if os.name == 'nt':
                import msvcrt
                lock.seek(0)
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            raise RuntimeError('Cannot lock internal build. Check for another build in progress.') from error
        yield  # The OS releases the lock on close, including after a failed build.


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser(description='Recompute the internal APK content SHA-256 without building.')
    parser.add_argument('apk')
    print(content_sha256(parser.parse_args().apk))
