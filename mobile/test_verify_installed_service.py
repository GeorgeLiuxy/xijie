"""Offline tests for matching an installed package to a build. No device required."""
import io
import json
from copy import deepcopy
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import Mock, patch
from zipfile import ZIP_DEFLATED, ZipFile

from internal_signing import check_original_key, internal_home, require_signer
from verify_installed_service import (
    CURRENT_UPLOAD_CERT, LEGACY_UPLOAD_CERT, PACKAGE, PLAY_STAMP, compare_candidate, compare_play_payloads,
    check_configuration, check_libraries, configuration_paths, delivery_upload, distribution_signer,
    compare_upload_payload, inspect_configurations, inspect_protected_device, installed_path, main, payload,
    protected_manifest, verify_current_play, verify_play_source, verify_return_profile, verify_return_resolution,
    verify_service_config,
)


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


class CurrentPlayBuild(TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.baseline = Path(tmp.name) / 'unsigned.aab'
        self.bundle = self.baseline.with_name('signed.aab')
        self.files = {'base/dex/classes.dex': b'code', 'base/assets/public/index.html': b'entry',
                      'base/resources.pb': b'label', 'base/manifest/AndroidManifest.xml': b'identity'}
        self.signature = {'META-INF/MANIFEST.MF': b'list', 'META-INF/PLAY.SF': b'cert', 'META-INF/PLAY.RSA': b'sig'}
        self.write(self.baseline, self.files)
        self.write(self.bundle, {**self.signature, **self.files})
        self.pin = sha256(self.baseline.read_bytes()).hexdigest()
        self.signed_pin = sha256(self.bundle.read_bytes()).hexdigest()
        self.enterContext(patch('verify_installed_service.CURRENT_PLAY_AAB', self.pin))
        self.enterContext(patch('verify_installed_service.CURRENT_PLAY_SIGNED_AAB', self.signed_pin))
        self.signature_check = self.enterContext(patch('verify_installed_service.verify_upload',
                                                       return_value='Verified signed bundle entries: 4'))

    @staticmethod
    def write(path, files):
        with ZipFile(path, 'w') as archive:
            for name, content in files.items():
                archive.writestr(name, content)

    def test_matching_payload_also_requires_complete_signature(self):
        result = verify_current_play('play', self.baseline, self.bundle)
        self.assertEqual(result, {'unsignedAabSha256': self.pin, 'signedEntries': 4,
                                  'signedAabSha256': self.signed_pin, 'uploadCertificate': CURRENT_UPLOAD_CERT})
        self.signature_check.assert_called_once_with(self.bundle, CURRENT_UPLOAD_CERT)
        self.signature_check.return_value = 'Verified signed bundle entries: 3'
        with self.assertRaisesRegex(ValueError, 'full Play build'):
            verify_current_play('play', self.baseline, self.bundle)

    def test_different_target_unsigned_or_rebuilt_baseline_is_rejected(self):
        for target in ('internal', 'sessionqa', 'localtest'):
            with self.subTest(kind=target), self.assertRaises(ValueError):
                verify_current_play(target, self.baseline, self.bundle)
        with self.assertRaisesRegex(ValueError, 'signature files'):
            verify_current_play('play', self.baseline, self.baseline)
        self.write(self.baseline, {**self.files, 'base/resources.pb': b'other'})
        with self.assertRaisesRegex(ValueError, 'reviewed Play build'):
            verify_current_play('play', self.baseline, self.bundle)
        self.signature_check.assert_not_called()

    def test_changed_file_before_signature_check_completes_is_rejected(self):
        def replace_file(path, certificate):
            self.write(path, {**self.signature, **self.files, 'base/resources.pb': b'other'})
            return 'Verified signed bundle entries: 4'
        self.signature_check.side_effect = replace_file
        with self.assertRaisesRegex(ValueError, 'changed during verification'):
            verify_current_play('play', self.baseline, self.bundle)

    def test_same_identity_cannot_hide_mixed_resources_code_or_extra_files(self):
        for name, content in self.files.items():
            self.write(self.bundle, {**self.signature, **self.files, name: b'x' * len(content)})
            with self.subTest(entry=name), self.assertRaisesRegex(ValueError, 'differs'):
                verify_current_play('play', self.baseline, self.bundle)
        for changes in [{'base/extra': b'data'}, {'META-INF/OTHER.SF': b'file'}, {'META-INF/PLAY.RSA': b''}]:
            self.write(self.bundle, {**self.signature, **self.files, **changes})
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                verify_current_play('play', self.baseline, self.bundle)
        self.write(self.bundle, {**self.signature, 'base/dex/classes.dex': b'code'})
        with self.assertRaisesRegex(ValueError, 'missing'):
            verify_current_play('play', self.baseline, self.bundle)
        self.signature_check.assert_not_called()

    def test_duplicate_entries_and_mismatched_signature_are_rejected(self):
        exact = self.bundle.read_bytes()
        with self.assertWarns(UserWarning), ZipFile(self.bundle, 'a') as archive:
            archive.writestr('base/dex/classes.dex', b'code')
        with self.assertRaisesRegex(ValueError, 'Duplicate'):
            verify_current_play('play', self.baseline, self.bundle)
        self.bundle.write_bytes(exact)
        self.signature_check.side_effect = ValueError('Wrong signer')
        with self.assertRaisesRegex(ValueError, 'Wrong signer'):
            verify_current_play('play', self.baseline, self.bundle)

    def test_different_signature_files_cannot_replace_the_signed_release(self):
        self.write(self.bundle, {**self.signature, **self.files, 'META-INF/PLAY.RSA': b'another'})
        with self.assertRaisesRegex(ValueError, 'reviewed Mac upload'):
            verify_current_play('play', self.baseline, self.bundle)
        self.signature_check.assert_not_called()

    def test_linked_or_missing_upload_files_are_not_accepted(self):
        missing = self.bundle.with_name('missing.aab')
        with self.assertRaisesRegex(ValueError, 'regular'):
            verify_current_play('play', self.baseline, missing)
        link = self.bundle.with_name('alias.aab')
        try:
            link.symlink_to(self.bundle)
        except OSError:
            # Creating symbolic links can require administrator rights on Windows.
            return
        with self.assertRaisesRegex(ValueError, 'regular'):
            verify_current_play('play', self.baseline, link)
        self.signature_check.assert_not_called()

    def test_only_the_exact_current_bundle_uses_the_new_upload_certificate(self):
        self.assertNotEqual(CURRENT_UPLOAD_CERT, LEGACY_UPLOAD_CERT)
        current = verify_current_play('play', self.baseline, self.bundle)
        self.assertEqual(delivery_upload(self.bundle, current),
                         {'uploadCertificate': CURRENT_UPLOAD_CERT, 'bundleSha256': self.signed_pin})
        self.signature_check.assert_called_once_with(self.bundle, CURRENT_UPLOAD_CERT)
        self.signature_check.reset_mock()
        delivery_upload(self.bundle, None)
        self.signature_check.assert_called_once_with(self.bundle, CURRENT_UPLOAD_CERT)
        self.signature_check.reset_mock()
        self.bundle.write_bytes(b'historical')
        with self.assertRaisesRegex(ValueError, 'changed before delivery'):
            delivery_upload(self.bundle, current)
        self.signature_check.assert_not_called()
        self.assertEqual(delivery_upload(self.bundle, None)['uploadCertificate'], LEGACY_UPLOAD_CERT)
        self.signature_check.assert_called_once_with(self.bundle, LEGACY_UPLOAD_CERT)

    def test_real_default_handler_must_be_the_play_app(self):
        target = PACKAGE + '/app.elysium.figma.dev.MainActivity'
        self.assertEqual(verify_return_resolution('priority=0 isDefault=true\r\n' + target + '\r\n'),
                         'RESOLVED_TO_PLAY_APP')
        for output in ('', 'No activity found', 'com.android.chrome/.IntentDispatcher', target + '\n' + target,
                       target.replace(PACKAGE, PACKAGE + '.sessionqa'), target + 'Other'):
            with self.subTest(output=output), self.assertRaises(ValueError):
                verify_return_resolution(output)


class InstalledPackage(TestCase):
    def test_handset_service_requires_the_main_site_even_with_the_right_package(self):
        config = {'appId': PACKAGE + '.sessionqa', 'server': {'url': 'https://app.reunion.chat'},
                  'android': {'appendUserAgent': 'ElynearMarket/global', 'allowMixedContent': False,
                              'webContentsDebuggingEnabled': False}}
        self.assertEqual(verify_service_config(config, 'sessionqa'), 'https://app.reunion.chat')
        for kind in ('internal', 'localtest', 'play'):
            with self.subTest(kind=kind), self.assertRaises(ValueError):
                verify_service_config(config, kind)
        for url in ('http://127.0.0.1:5174', 'http://app.reunion.chat', 'https://app.reunion.chat.invalid', None):
            with self.subTest(url=url), self.assertRaisesRegex(ValueError, 'HTTPS main site'):
                verify_service_config({**config, 'server': {'url': url}}, 'sessionqa')
        for key, value in [('allowMixedContent', True), ('webContentsDebuggingEnabled', True),
                           ('appendUserAgent', 'ElynearMarket/global ElynearRelease/play-v1')]:
            with self.subTest(key=key), self.assertRaises(ValueError):
                verify_service_config({**config, 'android': {**config['android'], key: value}}, 'sessionqa')

    def test_unsupported_package_cannot_claim_a_main_site_return(self):
        def node(tag, **attrs):
            return {'tag': tag, 'attrs': {'android:' + k: v for k, v in attrs.items()}, 'children': []}
        item = node('activity', name='app.elysium.figma.dev.MainActivity', exported=True)
        app = {'children': [item]}
        for kind in ('localtest', 'sessionqa'):
            self.assertEqual(verify_return_profile(app, kind), 'NO_GOOGLE_RETURN')
        link = node('intent-filter', autoVerify=True)
        link['children'] = [node('data', scheme='https', host='app.reunion.chat', path='/native-auth/complete'),
                            node('action', name='android.intent.action.VIEW'),
                            node('category', name='android.intent.category.DEFAULT'),
                            node('category', name='android.intent.category.BROWSABLE')]
        item['children'].append(link)
        for kind in ('localtest', 'sessionqa'):
            with self.assertRaises(ValueError):
                verify_return_profile(app, kind)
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
            for kind in ('internal', 'localtest', 'sessionqa'):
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
                   'assets/native-bridge.js': b'bridge', 'classes.dex': b'code', 'classes2.dex': b'more'}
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

class PlayConfigurationPackages(TestCase):
    def test_device_only_cannot_be_used_as_current_play_proof(self):
        options = ['verify_installed_service.py', '--kind', 'play', '--transport-id', '7', '--sdk', 'sdk',
                   '--web-root', 'web', '--candidate', 'upload.aab', '--play-device-only']
        for more in ([], ['--play-baseline', 'original.aab', '--play-universal', 'reference.apk'],
                     ['--play-baseline', 'original.aab', '--kind', 'internal']):
            with patch('sys.argv', options + more), patch('sys.stderr', new=io.StringIO()), \
                    patch('verify_installed_service.read') as read, self.assertRaises(SystemExit) as exit_code:
                main()
            self.assertEqual(exit_code.exception.code, 2)
            read.assert_not_called()
        parent = '/data/app/~~salt/' + PACKAGE + '-abcd==/'
        paths = f'package:{parent}base.apk\npackage:{parent}split_config.en.apk'
        outputs = [paths, '', '', PACKAGE + '/app.elysium.figma.dev.MainActivity', paths]
        with patch('sys.argv', options + ['--play-baseline', 'original.aab']), \
                patch('verify_installed_service.read', side_effect=outputs), \
                patch('verify_installed_service.inspect', return_value={'result': 'PARTIAL'}) as inspect, \
                patch('verify_installed_service.inspect_configurations', return_value={'abi': 'arm64-v8a'}), \
                patch('builtins.print') as output, self.assertRaises(SystemExit) as exit_code:
            main()
        self.assertTrue(inspect.call_args.args[1].play_device_only)
        self.assertEqual(exit_code.exception.code, 3)
        result = json.loads(output.call_args.args[0])
        self.assertEqual(result['playSplits']['abi'], 'arm64-v8a')
        self.assertEqual(result['androidReturnResolution'], 'RESOLVED_TO_PLAY_APP')

    def test_split_change_during_pull_never_reports_success(self):
        parent = '/data/app/~~salt/' + PACKAGE + '-abcd==/'
        before = f'package:{parent}base.apk\npackage:{parent}split_config.en.apk'
        args = ['verify_installed_service.py', '--kind', 'play', '--transport-id', '7', '--sdk', 'sdk',
                '--web-root', 'web', '--play-baseline', 'original.aab', '--candidate', 'upload.aab']
        outputs = [before, '', '', PACKAGE + '/app.elysium.figma.dev.MainActivity', before.replace('.en.', '.zh.')]
        with patch('sys.argv', args), patch('verify_installed_service.read', side_effect=outputs), \
                patch('verify_installed_service.inspect', return_value={}), \
                patch('verify_installed_service.inspect_configurations') as inspect, patch('builtins.print') as output:
            with self.assertRaisesRegex(ValueError, 'changed during inspection'):
                main()
            self.assertEqual(inspect.call_args.args[1], [parent + 'split_config.en.apk'])
            output.assert_not_called()

    def test_split_paths_stay_with_one_installation_and_are_order_independent(self):
        parent = '/data/app/~~salt/' + PACKAGE + '-abcd==/'
        base = parent + 'base.apk'
        locale = parent + 'split_config.en.apk'
        native = parent + 'split_config.arm64_v8a.apk'
        output = f'package:{locale}\r\npackage:{base}\r\npackage:{native}\r\n'
        self.assertEqual(configuration_paths(output, base), [native, locale])
        self.assertEqual(configuration_paths('package:' + base, base), [])
        for bad in [locale, locale.replace('.en.', '.EN.'), locale.replace('salt', 'other'),
                    parent + '../split_config.zh.apk', parent + 'split_feature.apk', parent + 'base2.apk']:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                configuration_paths(output + 'package:' + bad, base)

    def test_configuration_identity_must_match_filename_version_and_package(self):
        data = dict(attrs={'package': PACKAGE, 'android:versionCode': 42, 'split': 'config.zh'},
                    children=[dict(tag='application', attrs={'android:hasCode': False})])
        name = 'split_config.zh.apk'
        check_configuration(data, name, 42)
        for field in data['attrs']:
            bad = deepcopy(data)
            bad['attrs'][field] = 'other'
            with self.subTest(field=field), self.assertRaisesRegex(ValueError, 'identity'):
                check_configuration(bad, name, 42)
        for attrs in [{}, {'android:hasCode': True}]:
            bad = deepcopy(data)
            bad['children'][0]['attrs'] = attrs
            with self.assertRaisesRegex(ValueError, 'DEX'):
                check_configuration(bad, name, 42)

    def test_split_signed_by_another_key_stops_before_processing_its_content(self):
        with TemporaryDirectory() as folder:
            args = Mock(sdk=Path(folder))
            path = '/data/app/dir/split_config.zh.apk'
            wrong = 'Signer #1 certificate SHA-256 digest: ' + 'a' * 64
            with patch('verify_installed_service.read', side_effect=['arm64-v8a', '', wrong]) as read:
                with self.assertRaisesRegex(ValueError, 'signer differs'):
                    inspect_configurations(['adb', '-t', '7'], [path], Path(folder) / 'base.apk',
                                           args, {'installedCertificate': 'b' * 64})
                self.assertEqual(read.call_args_list[1].args[:5], ('adb', '-t', '7', 'pull', path))
                self.assertEqual(read.call_count, 3)

    def test_all_native_files_must_match_and_configuration_apks_cannot_override_code(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            bundle, base, split = root / 'app.aab', root / 'base.apk', root / 'split_config.x86.apk'
            lib = 'lib/x86/libcounter.so'
            elf = b'\x7fELF\x01\x01' + bytes(52)
            with ZipFile(bundle, 'w') as source:
                source.writestr('base/' + lib, elf)
                source.writestr('base/lib/armeabi-v7a/libcounter.so', elf)
            with ZipFile(base, 'w') as apk:
                apk.writestr('classes.dex', b'base')
            with ZipFile(split, 'w') as apk:
                apk.writestr(lib, elf)
            self.assertEqual(check_libraries(bundle, [base, split], 'x86'), 1)
            for inputs, abi in [([base], 'x86'), ([base, split, split], 'x86'), ([base, split], 'arm64-v8a'),
                                ([base, split], 'armeabi-v7a')]:
                with self.subTest(abi=abi, count=len(inputs)), self.assertRaises(ValueError):
                    check_libraries(bundle, inputs, abi)
            for extra in ['classes2.dex', 'assets/public/index.html', 'assets/native-bridge.js', 'assets/capacitor.config.json']:
                with ZipFile(split, 'w') as apk:
                    apk.writestr(lib, elf)
                    apk.writestr(extra, b'overridden')
                with self.subTest(extra=extra), self.assertRaisesRegex(ValueError, 'payload'):
                    check_libraries(bundle, [base, split], 'x86')
            for content, compression in [(elf + b'changed', 0), (elf, ZIP_DEFLATED)]:
                with ZipFile(split, 'w', compression=compression) as apk:
                    apk.writestr(lib, content)
                with self.assertRaises(ValueError):
                    check_libraries(bundle, [base, split], 'x86')


class PlayProtection(TestCase):
    def test_device_only_is_not_an_independent_dex_match(self):
        original = {'classes.dex': b'a', 'classes2.dex': b'b', 'public/index.html': b'c'}
        delivered = {**original, 'classes.dex': b'd'}
        difference = compare_upload_payload(original, delivered)
        self.assertEqual(difference['matchingBundleEntries'], 2)
        self.assertNotIn('verifiedPayloadEntries', difference)
        for wrong in [original, {**delivered, 'other.dex': b'extra'}, {**delivered, 'classes.dex': b''},
                      {**delivered, 'classes2.dex': b'diff'}, {**delivered, 'public/index.html': b'wrong'}]:
            with self.assertRaises(ValueError):
                compare_upload_payload(original, wrong)
        with self.assertRaisesRegex(ValueError, 'baseline'):
            inspect_protected_device(None, None, None, None, None)

    def test_only_an_exact_play_reference_can_explain_the_one_changed_dex(self):
        original = {'classes.dex': b'a', 'classes2.dex': b'b', 'public/index.html': b'c', 'capacitor.config.json': b'd'}
        delivered = {**original, 'classes.dex': b'e'}
        result = compare_play_payloads(original, delivered, delivered.copy())
        self.assertEqual((result['verifiedPayloadEntries'], result['matchingBundleEntries']), (4, 3))
        for key in delivered:
            with self.subTest(key=key):
                with self.assertRaises(ValueError):
                    compare_play_payloads(original, delivered, {**delivered, key: b'changed'})
                with self.assertRaises(ValueError):
                    compare_play_payloads(original, {**delivered, key: b'changed'}, delivered)
        for diff in [original, {**delivered, 'classes2.dex': b'bad'}, {**delivered, 'classes3.dex': b'new'},
                     {**delivered, 'public/index.html': b'bad'}, {**delivered, 'capacitor.config.json': b'bad'},
                     {k: v for k, v in delivered.items() if k != 'classes.dex'}]:
            with self.assertRaises(ValueError):
                compare_play_payloads(original, diff, diff)

    def test_both_verified_stamp_and_one_signer_are_mandatory(self):
        cert = 'ad' * 32
        line = 'Signer #1 certificate SHA-256 digest: ' + cert + '\n'
        stamp = 'Source Stamp Signer certificate SHA-256 digest: ' + PLAY_STAMP + '\n'
        proof = 'Verified for SourceStamp: true\n' + line + stamp
        self.assertEqual(distribution_signer(proof, True), cert)
        self.assertEqual(distribution_signer(line), cert)
        for problem in (line, proof.replace('true', 'false'), proof.replace(PLAY_STAMP, cert),
                        proof + stamp, proof + line.replace('#1', '#2'), stamp, proof.replace(stamp, '')):
            with self.assertRaises(ValueError):
                distribution_signer(problem, True)

    def test_protection_requires_the_expected_license_component_and_distribution_type(self):
        def member(tag, name, attrs=None):
            return dict(tag=tag, attrs={'android:name': name, **(attrs or {})}, children=[])
        app = member('application', 'com.pairip.application.Application', {'android:allowBackup': False})
        app['children'] = [
            member('activity', 'com.pairip.licensecheck.LicenseActivity', {'android:exported': False}),
            member('meta-data', 'com.android.stamp.source', {'android:value': 'https://play.google.com/store'}),
            member('meta-data', 'com.android.stamp.type', {'android:value': 'STAMP_TYPE_DISTRIBUTION_APK'}),
        ]
        license_node = member('uses-permission', 'com.android.vending.CHECK_LICENSE')
        original = {'children': [app, license_node, member('uses-permission', 'com.android.vending.BILLING')]}
        plain = protected_manifest(original, 'DISTRIBUTION')
        self.assertEqual(plain['children'], [app, original['children'][2]])
        self.assertEqual(len(original['children']), 3)
        with self.assertRaises(ValueError):
            protected_manifest(original, 'STANDALONE')
        for change in ('duplicate', 'missing', 'maxSdk', 'application', 'exported', 'filter', 'stamp', 'backup', 'debug'):
            changed = deepcopy(original)
            target = changed['children'][0]
            if change == 'duplicate':
                changed['children'].append(license_node)
            elif change == 'missing':
                changed['children'].pop(1)
            elif change == 'maxSdk':
                changed['children'][1]['attrs']['android:maxSdkVersion'] = 22
            elif change == 'application':
                target['attrs'].pop('android:name')
            elif change == 'exported':
                target['children'][0]['attrs']['android:exported'] = True
            elif change == 'filter':
                target['children'][0]['children'].append(member('intent-filter', 'extra'))
            elif change == 'stamp':
                target['children'][1]['attrs']['android:value'] = 'other'
            elif change == 'backup':
                target['attrs']['android:allowBackup'] = True
            else:
                target['attrs']['android:debuggable'] = True
            with self.subTest(change=change), self.assertRaises(ValueError):
                protected_manifest(changed, 'DISTRIBUTION')
