"""Compare a pinned Play bundle's public UI to an offline, inspected web release.

No extraction, app execution, SDK, network or credentials. The caller must also
verify signing identity and full JAR coverage with the release verifier.
"""
import argparse
from contextlib import contextmanager
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import stat
from struct import iter_unpack, unpack_from
import sys
from zipfile import ZipFile

PREFIX = 'base/assets/public/'
HOST_ONLY = {'.well-known/apple-app-site-association', '.well-known/assetlinks.json'}
FOLDERS = {'assets', 'experience', 'legal', 'world-themes', 'world-themes/builtin', '.well-known'}
MEDIA = re.compile(r'assets/[A-Za-z0-9_-][\w.-]*\.(?:js|css|mp3|mp4|webp|png|jpe?g|woff2?)', re.ASCII)
PUBLIC = re.compile(r'(?:index\.html|robots\.txt|(?:elynear|apple-touch-icon)\.png|legal/terms\.(?:en|zh-CN)\.txt'
                    r'|experience/courtyard-v2\.(?:jpg|html|mp4)|world-themes/builtin(?:\.json|/[a-z0-9-]+\.webp))')
MIB = 1024 * 1024


class Invalid(Exception):
    pass


def require(condition, code='MOBILE_INPUT_INVALID'):
    if not condition:
        raise Invalid(code)


def snapshot(info):
    return (info.st_dev, info.st_ino, info.st_nlink, info.st_size, info.st_ctime_ns, info.st_mtime_ns)


@contextmanager
def regular(path, limit):
    before = path.lstat()
    require(stat.S_ISREG(before.st_mode) and before.st_nlink == 1 and 0 < before.st_size <= limit)
    flags = os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_NONBLOCK', 0)
    with os.fdopen(os.open(path, flags), 'rb') as fp:
        require(snapshot(os.fstat(fp.fileno())) == snapshot(before))
        yield fp, before.st_size
        require(snapshot(os.fstat(fp.fileno())) == snapshot(before) == snapshot(path.lstat()),
                'MOBILE_ARTIFACT_CHANGED')


def digest(fp, size):
    result = sha256()
    remaining = size
    while remaining:
        chunk = fp.read(min(remaining, MIB))
        require(chunk)
        remaining -= len(chunk)
        result.update(chunk)
    require(not fp.read(1))
    return result.hexdigest()


def web_files(root, expected):
    # Keep the digest format identical to deploy/production/web-release.mjs.
    files = {}
    total = count = 0

    def visit(folder):
        nonlocal total, count
        before = folder.lstat()
        require(stat.S_ISDIR(before.st_mode))
        for path in folder.iterdir():
            count += 1
            require(count <= 1024)
            name = path.relative_to(root).as_posix()
            if name in FOLDERS:
                visit(path)
                continue
            require(name in HOST_ONLY or PUBLIC.fullmatch(name) or MEDIA.fullmatch(name))
            with regular(path, 64 * MIB) as (fp, size):
                total += size
                require(total <= 128 * MIB)
                files[name] = (size, digest(fp, size))
        require(snapshot(before) == snapshot(folder.lstat()), 'MOBILE_ARTIFACT_CHANGED')

    visit(root)
    if expected is not None:
        fingerprint = sha256(b'elynear-web-v1\n')
        for name, (size, value) in sorted(files.items()):
            line = json.dumps([name, size, value], separators=(',', ':'))
            fingerprint.update((line + '\n').encode('ascii'))
        require(fingerprint.hexdigest() == expected, 'MOBILE_WEB_DIGEST')
    return {name: value for name, value in files.items() if name not in HOST_ONLY}


def require_export_header(bundle):
    # The current minSdk 24 build emits conventional DEX string tables.
    # Require an indexed, exact ASCII string, not an arbitrary ZIP comment,
    # an unreferenced byte sequence or a JavaScript-only header.
    found = False
    names = set()
    total = 0
    marker = b'X-Xijie-Export-Grant'
    literal = bytes([len(marker)]) + marker + b'\0'
    code = 'MOBILE_EXPORT_HEADER'
    for item in bundle.infolist():
        name = item.filename
        if not name.startswith('base/dex/') or item.is_dir():
            continue
        require(re.fullmatch(r'base/dex/classes(?:[2-9]|[1-9][0-9]+)?\.dex', name)
                and name not in names and not stat.S_ISLNK(item.external_attr >> 16), code)
        names.add(name)
        total += item.file_size
        require(112 <= item.file_size <= 64 * MIB and total <= 256 * MIB, code)
        data = bundle.read(item)
        require(re.fullmatch(rb'dex\n0(?:35|37|38|39|40)\0', data[:8]) and
                unpack_from('<III', data, 32) == (len(data), 112, 0x12345678), code)
        count, start = unpack_from('<II', data, 56)
        end = start + 4 * count
        require(0 < count <= 1_000_000 and 112 <= start < end <= len(data) and start % 4 == 0, code)
        require(b'/content?grant=' not in data, code)
        for (offset,) in iter_unpack('<I', memoryview(data)[start:end]):
            require(end <= offset < len(data), code)
            if data.startswith(literal, offset):
                found = True
    require('base/dex/classes.dex' in names and found, code)


@contextmanager
def packaged_files(path, expected):
    result = {}
    total = 0
    with regular(path, 1024 * MIB) as (fp, size):
        require(digest(fp, size) == expected, 'MOBILE_AAB_DIGEST')
        with ZipFile(fp) as bundle:
            require(len(bundle.filelist) <= 65536)
            for item in bundle.infolist():
                if not item.filename.startswith(PREFIX) or item.is_dir():
                    continue
                name = item.filename[len(PREFIX):]
                require(item.orig_filename == item.filename and not stat.S_ISLNK(item.external_attr >> 16))
                require(name not in result and len(result) < 1024)
                require(name == 'release-offline.html' or PUBLIC.fullmatch(name) or MEDIA.fullmatch(name))
                total += item.file_size
                require(0 < item.file_size <= 64 * MIB and total <= 128 * MIB)
                with bundle.open(item) as stream:
                    result[name] = (item.file_size, digest(stream, item.file_size))
            result.pop('release-offline.html', None)
            require('index.html' in result and any(name.endswith('.js') for name in result), 'MOBILE_AAB_INVALID')
            yield result, bundle


def check(signed_aab, web_root, expected, web_sha256=None, *, export_header=False):
    report = dict(ok=False, blockers=[], aabSha256=None, packagedFiles=0, webFiles=0,
                  same=0, changed=0, onlyInBundle=0, onlyInWeb=0)
    try:
        require(signed_aab.is_absolute() and signed_aab.suffix == '.aab' and web_root.is_absolute())
        require(re.fullmatch('[0-9a-f]{64}', expected))
        with packaged_files(signed_aab, expected) as (packaged, bundle):
            report.update(aabSha256=expected, packagedFiles=len(packaged))
            web = web_files(web_root, web_sha256)
            common = web.keys() & packaged.keys()
            same = sum(web[name] == packaged[name] for name in common)
            report.update(webFiles=len(web), same=same, changed=len(common)-same,
                          onlyInBundle=len(packaged)-len(common), onlyInWeb=len(web)-len(common))
            require(web == packaged, 'MOBILE_WEB_MISMATCH')
            if export_header:
                require_export_header(bundle)
        report['ok'] = True
    except Invalid as error:
        report['blockers'] = [str(error)]
    except Exception:
        report['blockers'] = ['MOBILE_READ_FAILED']
    return report


class Parser(argparse.ArgumentParser):
    def error(self, message):
        raise Invalid('MOBILE_INPUT_INVALID')


def main():
    parser = Parser(description=__doc__, allow_abbrev=False)
    parser.add_argument('--signed-aab', required=True, type=Path)
    parser.add_argument('--web-root', required=True, type=Path)
    parser.add_argument('--sha256', required=True)
    parser.add_argument('--web-sha256')
    parser.add_argument('--require-export-header', action='store_true')
    try:
        options = parser.parse_args()
        result = check(options.signed_aab, options.web_root, options.sha256, options.web_sha256,
                       export_header=options.require_export_header)
    except Invalid:
        result = dict(ok=False, blockers=['MOBILE_INPUT_INVALID'])
    print(json.dumps(result, separators=(',', ':')))
    if result['ok']:
        return 0
    return 2 if result['blockers'][0] in ('MOBILE_WEB_MISMATCH', 'MOBILE_EXPORT_HEADER') else 1


if __name__ == '__main__':
    sys.exit(main())
