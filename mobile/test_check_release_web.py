"""Inert ZIP fixtures for the separate Play/web consistency check."""
from hashlib import sha256
import json
from pathlib import Path
from struct import pack_into
from subprocess import run
import sys
from tempfile import TemporaryDirectory
from unittest import TestCase
from warnings import catch_warnings, simplefilter
from zipfile import ZipFile

from check_release_web import PREFIX, check


def dex(text):
    # Only the DEX fields parsed by the offline marker check. No executable code.
    data = bytearray(116)
    data[:8] = b'dex\n037\0'
    data.extend(bytes([len(text)]) + text + b'\0')
    pack_into('<III', data, 32, len(data), 112, 0x12345678)
    pack_into('<II', data, 56, 1, 112)
    pack_into('<I', data, 112, 116)
    return data


class PackagedWebTests(TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        base = Path(temp.name)
        self.root = base / 'web'
        self.path = base / 'bundle.aab'
        (self.root / 'assets').mkdir(parents=True)
        self.web = {'index.html': b'<script src="/assets/client.js"></script>', 'assets/client.js': b'export {}'}
        with ZipFile(self.path, 'w') as bundle:
            for name, data in self.web.items():
                bundle.writestr(PREFIX+name, data)
                (self.root/name).write_bytes(data)
            bundle.writestr(PREFIX+'release-offline.html', 'local')
        self.expected = sha256(self.path.read_bytes()).hexdigest()

    def fingerprint(self):
        result = sha256(b'elynear-web-v1\n')
        for name, data in sorted(self.web.items()):
            value = json.dumps([name, len(data), sha256(data).hexdigest()], separators=(',', ':'))
            result.update((value+'\n').encode())
        return result.hexdigest()

    def test_shared_files_and_optional_web_only_references(self):
        (self.root/'.well-known').mkdir()
        self.web['.well-known/assetlinks.json'] = b'[]'
        (self.root/'.well-known/assetlinks.json').write_bytes(b'[]')
        result = check(self.path, self.root, self.expected, self.fingerprint())
        self.assertTrue(result['ok'])
        self.assertEqual(result['same'], 2)
        self.assertEqual(result['webFiles'], 2)
        self.assertEqual(result['packagedFiles'], 2)
        (self.root/'.well-known/assetlinks.json').write_bytes(b'[{}]')
        self.assertEqual(check(self.path, self.root, self.expected, self.fingerprint())['blockers'],
                         ['MOBILE_WEB_DIGEST'])

    def test_mismatched_web_is_blocked_and_cli_only_reports_aggregates(self):
        (self.root/'index.html').write_bytes(b'synthetic replacement')
        (self.root/'assets/client.js').rename(self.root/'assets/other.js')
        command = [sys.executable, '-IB', str(Path(__file__).with_name('check_release_web.py')),
                   '--signed-aab', str(self.path), '--web-root', str(self.root), '--sha256', self.expected]
        result = run(command, capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 2)
        self.assertEqual(result.stderr, '')
        self.assertEqual(json.loads(result.stdout), {
            'ok': False, 'blockers': ['MOBILE_WEB_MISMATCH'], 'aabSha256': self.expected, 'packagedFiles': 2,
            'webFiles': 2, 'same': 0, 'changed': 1, 'onlyInBundle': 1, 'onlyInWeb': 1,
        })

    def test_rejects_a_changed_bundle_before_zip_processing(self):
        self.path.write_bytes(b'not a zip')
        self.assertEqual(check(self.path, self.root, self.expected)['blockers'], ['MOBILE_AAB_DIGEST'])
        self.assertEqual(check(self.path, self.root, sha256(self.path.read_bytes()).hexdigest())['blockers'],
                         ['MOBILE_READ_FAILED'])

    def test_duplicate_names_and_out_of_scope_web_files_never_match(self):
        for name in ['index.html', 'assets/../entry.js', '.env', 'assets/dump.txt']:
            with self.subTest(name=name):
                with catch_warnings(), ZipFile(self.path, 'w') as bundle:
                    simplefilter('ignore', UserWarning)
                    for key, data in self.web.items():
                        bundle.writestr(PREFIX+key, data)
                    bundle.writestr(PREFIX+name, b'not for release')
                result = check(self.path, self.root, sha256(self.path.read_bytes()).hexdigest())
                self.assertEqual(result['blockers'], ['MOBILE_INPUT_INVALID'])

    def test_disallow_links_in_each_tree(self):
        alias = self.path.with_name('alias.aab')
        alias.symlink_to(self.path)
        self.assertFalse(check(alias, self.root, self.expected)['ok'])
        (self.root/'assets/code.js').symlink_to('client.js')
        self.assertFalse(check(self.path, self.root, self.expected)['ok'])

    def native(self, *entries):
        with ZipFile(self.path, 'w') as bundle:
            for name, data in self.web.items():
                bundle.writestr(PREFIX+name, data)
            for i, entry in enumerate(entries, start=1):
                name = 'classes' if i == 1 else 'classes'+str(i)
                bundle.writestr('base/dex/'+name+'.dex', entry)
        return check(self.path, self.root, sha256(self.path.read_bytes()).hexdigest(), export_header=True)

    def test_header_must_be_indexed_and_the_legacy_query_absent_across_all_dex_files(self):
        header = dex(b'X-Xijie-Export-Grant')
        legacy = dex(b'/content?grant=')
        self.assertTrue(self.native(header)['ok'])
        self.assertTrue(self.native(dex(b'other'), header)['ok'])
        for entries in [(), (legacy,), (legacy, header), (header, legacy), (dex(b'unrelated'),),
                        (dex(b'unrelated\x14X-Xijie-Export-Grant'),), (b'X-Xijie-Export-Grant',)]:
            with self.subTest(dex_count=len(entries)):
                self.assertEqual(self.native(*entries)['blockers'], ['MOBILE_EXPORT_HEADER'])

    def test_incompatible_web_has_priority_over_missing_native_header(self):
        (self.root/'index.html').write_bytes(b'different')
        self.assertEqual(self.native()['blockers'], ['MOBILE_WEB_MISMATCH'])
