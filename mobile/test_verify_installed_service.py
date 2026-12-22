"""Offline tests for matching an installed package to a build. No device required."""
import json
from copy import deepcopy
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import Mock, patch
from zipfile import ZipFile

from internal_signing import check_original_key, internal_home, require_signer
from verify_installed_service import PACKAGE, compare_candidate, installed_path, payload, verify_play_source, verify_return_profile


class InternalSigning(TestCase):
    def test_original_project_or_one_shared_user_directory(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            mobile = root / 'project/mobile'
            shared = internal_home(mobile, root, None)
            self.assertFalse(shared.is_relative_to(mobile))
            self.assertFalse(shared.exists())
            old = mobile / '.android-user-home'
            old.mkdir(parents=True)
            (old / 'debug.keystore').touch()
            self.assertEqual(internal_home(mobile, root), old)
            shared.mkdir(parents=True)
            (shared / 'debug.keystore').touch()
            self.assertEqual(internal_home(mobile, root), shared)
            self.assertEqual(internal_home(mobile, root, str(old)), old)
            with self.assertRaises(ValueError):
                internal_home(mobile, root, 'relative')

    def test_missing_or_mismatched_signer_stops_before_gradle(self):
        expected = sha256(b'original certificate').hexdigest()
        profile = {'internalSignerSha256': expected}
        for bad in ([], ['0' * 64], [expected, expected]):
            with self.assertRaises(ValueError):
                require_signer(profile, bad)
        with TemporaryDirectory() as folder, patch('internal_signing.subprocess.run') as read:
            home = Path(folder)
            with self.assertRaises(ValueError):
                check_original_key(home, home, profile)
            read.assert_not_called()
            (home / 'debug.keystore').touch()
            read.return_value = Mock(returncode=0, stdout=b'different certificate')
            with self.assertRaises(ValueError):
                check_original_key(home, home, profile)
            read.return_value = Mock(returncode=0, stdout=b'original certificate')
            check_original_key(home, home, profile)
            self.assertIn('-exportcert', read.call_args.args[0])
            self.assertNotIn('-genkeypair', read.call_args.args[0])


class InstalledPackage(TestCase):
    def test_unsupported_package_cannot_claim_a_main_site_return(self):
        def node(tag, **attrs):
            return {'tag': tag, 'attrs': {'android:' + k: v for k, v in attrs.items()}, 'children': []}
        item = node('activity', name='app.elysium.figma.dev.MainActivity', exported=True)
        app = {'children': [item]}
        self.assertEqual(verify_return_profile(app, 'localtest'), 'NO_GOOGLE_RETURN')
        link = node('intent-filter', autoVerify=True)
        link['children'] = [node('data', scheme='https', host='app.reunion.chat', path='/native-auth/complete'),
                            node('action', name='android.intent.action.VIEW'),
                            node('category', name='android.intent.category.DEFAULT'),
                            node('category', name='android.intent.category.BROWSABLE')]
        item['children'].append(link)
        with self.assertRaises(ValueError):
            verify_return_profile(app, 'localtest')
        for kind in ('internal', 'play'):
            self.assertEqual(verify_return_profile(app, kind), 'DECLARED_ONLY')
            for name, bad in [('host', 'other.invalid'), ('path', '/native-auth/complete-internal'), ('scheme', 'http')]:
                wrong = deepcopy(app)
                wrong['children'][0]['children'][0]['children'][0]['attrs']['android:' + name] = bad
                with self.assertRaises(ValueError):
                    verify_return_profile(wrong, kind)

    def test_selects_a_single_base_from_the_requested_package(self):
        base = f'/data/app/~~salt/{PACKAGE}-abcd==/base.apk'
        lines = f'package:{base}\r\npackage:{base.replace("base.apk", "split_config.arm64_v8a.apk")}\r\n'
        self.assertEqual(installed_path(lines, PACKAGE), base)
        for bad in ('', lines * 2, lines.replace(PACKAGE, PACKAGE + '.localtest'),
                    lines.replace('~~salt', '..'), lines.replace('/data/app/', '/sdcard/')):
            with self.subTest(output=bad), self.assertRaises(ValueError):
                installed_path(bad, PACKAGE)

    def test_play_requires_both_the_store_and_a_published_distribution_signer(self):
        links = Path(__file__).resolve().parents[1] / 'deploy/production/play-v1/assetlinks.json'
        target = next(item['target'] for item in json.loads(links.read_text(encoding='utf8'))
                      if item['target'].get('package_name') == PACKAGE)
        certificate = target['sha256_cert_fingerprints'][0].replace(':', '')
        play = f'package:{PACKAGE} installer=com.android.vending'
        verify_play_source(play + '\n' + play.replace(PACKAGE, PACKAGE + '.localtest'), [certificate])
        verify_play_source(f'package:{PACKAGE}  installer=com.android.vending\r\n', [certificate])
        verify_play_source(f'package:{PACKAGE}\tinstaller=com.android.vending', [certificate])
        for source, signers in [(play.replace(PACKAGE, PACKAGE + '.localtest'), [certificate]),
                                (play + '\n' + play.replace('com.android.vending', 'null'), [certificate]),
                                (play + '.other', [certificate]), (play, []), (play, ['0' * 64]),
                                (play, [certificate, certificate])]:
            with self.assertRaises(ValueError):
                verify_play_source(source, signers)

    def test_repacked_local_apk_does_not_count_as_the_same_build(self):
        with TemporaryDirectory() as folder:
            candidate = Path(folder) / 'local.apk'
            installed = Path(folder) / 'base.apk'
            candidate.write_bytes(b'build')
            installed.write_bytes(candidate.read_bytes())
            for kind in ('internal', 'localtest'):
                compare_candidate(installed, candidate, {}, kind)
                installed.write_bytes(b'other build')
                with self.assertRaises(ValueError):
                    compare_candidate(installed, candidate, {}, kind)
                installed.write_bytes(candidate.read_bytes())
            with self.assertRaises(ValueError):
                compare_candidate(installed, candidate, {}, 'play')

    def test_play_matches_identity_code_and_bundled_files_after_splitting(self):
        entries = {'assets/public/index.html': b'entry', 'assets/public/assets/video.mp4': b'video',
                   'assets/capacitor.config.json': b'config', 'assets/capacitor.plugins.json': b'plugins',
                   'classes.dex': b'code', 'classes2.dex': b'more'}
        manifest = {'attrs': {'package': PACKAGE, 'android:versionCode': 30, 'android:versionName': '1.0.3'}}
        with TemporaryDirectory() as folder, patch('verify_installed_service.protobuf_manifest', return_value=manifest):
            bundle = Path(folder) / 'release.aab'
            installed = Path(folder) / 'base.apk'
            with ZipFile(bundle, 'w') as archive:
                archive.writestr('base/manifest/AndroidManifest.xml', b'manifest')
                for name, data in entries.items():
                    prefix = 'base/dex/' if name.endswith('.dex') else 'base/'
                    archive.writestr(prefix + name, data)
                archive.writestr('base/lib/arm64-v8a/example.so', b'native split')
            with ZipFile(installed, 'w') as archive:
                for name, data in entries.items():
                    archive.writestr(name, data)
            compare_candidate(installed, bundle, manifest, 'play')
            for field in manifest['attrs']:
                changed = {'attrs': {**manifest['attrs'], field: 'unexpected'}}
                with self.subTest(field=field), self.assertRaises(ValueError):
                    compare_candidate(installed, bundle, changed, 'play')
            for field in entries:
                with ZipFile(installed, 'w') as archive:
                    for name, data in entries.items():
                        archive.writestr(name, b'stale' if name == field else data)
                with self.subTest(field=field), self.assertRaises(ValueError):
                    compare_candidate(installed, bundle, manifest, 'play')

    def test_repeated_assets_cannot_hide_an_old_module(self):
        with TemporaryDirectory() as folder, ZipFile(Path(folder) / 'base.apk', 'w') as archive:
            archive.writestr('assets/public/main.js', b'stale')
            with self.assertWarns(UserWarning):
                archive.writestr('assets/public/main.js', b'updated')
            with self.assertRaises(ValueError):
                payload(archive)
