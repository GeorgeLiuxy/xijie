"""Local ZIP fixtures only. No Android SDK, build, network or device required."""
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase, main
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED, ZIP_STORED

from internal_version import build_lock, check_contents, check_version, content_sha256


def archive(path, files, year=2025, compression=ZIP_STORED):
    with ZipFile(path, 'w') as output:
        for name, value in files:
            output.writestr(ZipInfo(name, (year, 1, 1, 0, 0, 0)), value, compress_type=compression)
    return path


class InternalVersions(TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.codes = {}
        self.files = [('manifest', b'1.0.0'), ('assets/网页.js', b'global')]
        self.candidate = archive(self.root/'candidate.apk', self.files)
        self.released = dict(versionName='1.0.0', versionCode=2, market='global',
                             contentSha256=content_sha256(self.candidate))
        self.version = dict(versionName='1.0.0', versionCode=2, published=self.released)

    def check(self, market='global'):
        return check_contents(self.version, market, self.candidate, self.root, self.codes.__getitem__)

    def test_rebuild_ignores_timestamps_order_and_compression_but_not_names_or_bytes(self):
        archive(self.candidate, reversed(self.files), 2026, ZIP_DEFLATED)
        self.assertEqual(self.check(), self.released)
        for change in [[('new', b'x')], [('manifest', b'1.0.0'), ('renamed', b'global')],
                       [('manifest', b'1.0.0'), ('assets/网页.js', b'changed')], self.files[:1]]:
            archive(self.candidate, change)
            with self.assertRaisesRegex(ValueError, 'Published APK content'):
                self.check()
        with self.assertWarns(UserWarning):
            archive(self.candidate, self.files + self.files[:1])
        with self.assertRaisesRegex(ValueError, 'Ambiguous'):
            self.check()

    def test_baseline_survives_clean_checkout_and_market_or_major_change(self):
        with self.assertRaisesRegex(ValueError, 'market'):
            self.check('mainland')
        self.version['versionName'] = '2.0.0'
        with self.assertRaisesRegex(ValueError, 'versionName'):
            self.check()
        self.version['versionCode'] = 3
        archive(self.candidate, [('manifest', b'2.0.0'), ('assets/网页.js', b'mainland')])
        record = self.check('mainland')
        self.assertEqual(record['versionCode'], 3)
        self.assertEqual(self.released['versionCode'], 2)
        self.version.update(published=record, versionCode=2)
        with self.assertRaisesRegex(ValueError, 'below'):
            self.check('mainland')
        for invalid in [None, {}, dict(self.released, contentSha256='bad'), dict(self.released, versionCode=True)]:
            with self.assertRaises(ValueError):
                check_version(dict(self.version, published=invalid), 'global')

    def test_local_conflicts_across_outputs_before_release_record_is_updated(self):
        for name in ['elynear-flight-20261213-internal.apk', 'elynear-ops-3-internal.apk']:
            self.codes[archive(self.root/name, [('manifest', name)])] = 1
        self.codes[archive(self.root/'elynear-other-internal.apk', [('manifest', b'other app')])] = None
        self.assertEqual(self.check(), self.released)
        self.version['versionCode'] = 3
        self.codes[archive(self.root/'elynear-v1-mainland-internal.apk', self.files)] = 3
        with self.assertRaisesRegex(ValueError, 'already uses'):
            self.check()
        self.version['versionCode'] = 4
        self.codes[archive(self.root/'elynear-v2-internal.apk', [('manifest', b'2.0.0')])] = 5
        with self.assertRaisesRegex(ValueError, 'below'):
            self.check()
        self.version['versionCode'] = 5
        with self.assertRaisesRegex(ValueError, 'already uses'):
            self.check()
        self.version['versionCode'] = 6
        self.assertEqual(self.check()['versionCode'], 6)
        current = self.root/'elynear-v1-internal.apk'
        self.codes[archive(current, self.files, 2026)] = 6
        self.assertEqual(self.check()['versionCode'], 6)
        archive(current, [('manifest', b'another build')])
        with self.assertRaisesRegex(ValueError, 'already uses'):
            self.check()

    def test_concurrent_publications_cannot_skip_the_same_guard(self):
        path = self.root/'build.lock'
        with build_lock(path):
            with self.assertRaises(RuntimeError), build_lock(path):
                self.fail('Competing build acquired the lock')
        with build_lock(path):
            self.assertTrue(path.exists())


if __name__ == '__main__':
    main()
