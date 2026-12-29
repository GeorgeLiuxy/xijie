from datetime import datetime, timedelta
from hashlib import sha256
import io
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import play_preflight as preflight


class PlayPreflightTests(unittest.TestCase):
    def test_unreviewed_reference_stays_pending(self):
        with patch.object(preflight, 'UNIVERSAL_SHA256', None), patch.object(preflight, 'read') as read:
            with self.assertRaisesRegex(ValueError, 'Independent comparison pending'):
                preflight.check_play_reference(Path('anything.apk'))
            read.assert_not_called()

    def test_universal_reference_checks_bytes_signer_and_source_stamp(self):
        proof = (f'Signer #1 certificate SHA-256 digest: {preflight.DISTRIBUTION_CERT}\n'
                 f'Source Stamp Signer certificate SHA-256 digest: {preflight.PLAY_STAMP}\n'
                 'Verified for SourceStamp: true\n')
        with TemporaryDirectory() as tmp, patch.dict('os.environ', ANDROID_HOME=tmp), \
                patch.object(preflight, 'UNIVERSAL_SHA256', sha256(b'play').hexdigest()), \
                patch.object(preflight, 'read', return_value=proof) as verify:
            apk = Path(tmp) / 'download with spaces.apk'
            apk.write_bytes(b'play')
            report = preflight.check_play_reference(apk)
            self.assertEqual(report['status'], 'VERIFIED_REFERENCE_ONLY')
            self.assertEqual(report['distributionCertificate'], preflight.DISTRIBUTION_CERT)
            self.assertEqual(report['sourceStampCertificate'], preflight.PLAY_STAMP)
            self.assertEqual(verify.call_args.args[1:], ('verify', '--verbose', '--print-certs', apk))
            for invalid in (proof.replace(preflight.DISTRIBUTION_CERT, preflight.CURRENT_UPLOAD_CERT),
                            proof.replace(preflight.PLAY_STAMP, '0' * 64), proof.replace('true', 'false')):
                verify.return_value = invalid
                with self.assertRaises(ValueError):
                    preflight.check_play_reference(apk)

            def replace_while_verifying(*args):
                apk.write_bytes(b'swap')
                return proof

            verify.side_effect = replace_while_verifying
            with self.assertRaisesRegex(ValueError, 'change'):
                preflight.check_play_reference(apk)
            verify.reset_mock()
            for path in (apk, Path(tmp) / 'absent.apk', Path(tmp)):
                with self.assertRaisesRegex(ValueError, 'reviewed'):
                    preflight.check_play_reference(path)
            verify.assert_not_called()

    def test_reference_cannot_be_checked_as_a_standalone_upload(self):
        with patch('sys.argv', ['play_preflight.py', '--candidates', '.', '--play-universal', 'play.apk']), \
                patch('sys.stderr', new_callable=io.StringIO) as err, patch.object(preflight, 'check_candidate') as check:
            with self.assertRaises(SystemExit) as exit_status:
                preflight.main()
            self.assertEqual(exit_status.exception.code, 2)
            self.assertIn('--play-universal requires --signed', err.getvalue())
            check.assert_not_called()

    def test_verified_download_is_not_device_installation_or_login(self):
        opts = ['play_preflight.py', '--candidates', '.', '--signed', 'play.aab', '--play-universal', 'play.apk']
        reference = dict(status='VERIFIED_REFERENCE_ONLY')
        offline = dict(uploadSignature='VERIFIED', installedPayload='NOT_CHECKED', deviceLogin='NOT_RUN', payment='NOT_RUN')
        for transport in ([], ['--transport-id', '5']):
            with patch('sys.argv', opts + transport), patch('sys.stdout', new_callable=io.StringIO) as out, \
                    patch('sys.stderr', new_callable=io.StringIO), \
                    patch.object(preflight, 'check_candidate', return_value=offline.copy()), \
                    patch.object(preflight, 'check_play_reference', return_value=reference) as ref, \
                    patch.object(preflight, 'device_status', side_effect=ValueError('disconnected')) as phone:
                self.assertEqual(preflight.main(), 2 if transport else 0)
                report = json.loads(out.getvalue())
                ref.assert_called_once_with(Path('play.apk'))
                self.assertEqual(report['playReference'], reference)
                self.assertEqual({key: report[key] for key in offline}, offline)
                if transport:
                    self.assertEqual(report['device']['installation'], 'DEVICE_CHECK_FAILED')
                else:
                    phone.assert_not_called()
                    self.assertNotIn('device', report)

    def test_reset_time_is_utc_and_never_assumes_play_is_ready(self):
        local_time = datetime.fromisoformat('2026-12-27T11:55:00+08:00')
        before = local_time - timedelta(microseconds=1)
        self.assertEqual(preflight.upload_key_status(before), {
            'uploadKeyValidFrom': '2026-12-27T03:55:00+00:00', 'uploadKeyCheck': 'WAIT_FOR_ACTIVATION'})
        self.assertEqual(preflight.upload_key_status(local_time)['uploadKeyCheck'], 'CHECK_PLAY_CONSOLE')
        self.assertEqual(preflight.upload_key_status(local_time + timedelta(days=1))['uploadKeyCheck'],
                         'CHECK_PLAY_CONSOLE')

    def test_der_comparison_requires_time_and_current_certificate(self):
        with TemporaryDirectory() as tmp, patch.object(preflight, 'CURRENT_UPLOAD_CERT', sha256(b'new').hexdigest()):
            current = Path(tmp) / 'upload_cert.der'
            start = preflight.UPLOAD_VALID_FROM
            current.write_bytes(b'new')
            with self.assertRaisesRegex(ValueError, 'blocks new uploads'):
                preflight.upload_key_status(start - timedelta(seconds=1), current)
            self.assertEqual(preflight.upload_key_status(start, current)['uploadKeyCheck'], 'CERTIFICATE_FILE_MATCHES')
            for data in (b'legacy', b'application signer', b'', b'x' * 65537):
                current.write_bytes(data)
                with self.assertRaisesRegex(ValueError, 'DER format'):
                    preflight.upload_key_status(start, current)

    def test_upload_certificate_never_substitutes_for_the_signed_bundle(self):
        args = ['play_preflight.py', '--candidates', '.', '--play-upload-der', 'upload_cert.der']
        with patch('sys.argv', args), patch('sys.stderr', new_callable=io.StringIO) as err, \
                patch.object(preflight, 'check_candidate') as check:
            with self.assertRaises(SystemExit):
                preflight.main()
            self.assertIn('requires --signed', err.getvalue())
            check.assert_not_called()

    def test_newer_looking_companion_is_not_a_play_install(self):
        metadata = preflight.device_inventory(
            'package:app.elysium.xijie.sessionqa versionCode:20261224  installer=null\n'
            'package:app.elysium.xijie.unrelated versionCode:20261223 installer=com.android.vending')
        self.assertEqual(metadata['installation'], 'PLAY_APP_MISSING')
        self.assertEqual(list(metadata['packages']), ['app.elysium.xijie.sessionqa'])

    def test_pixel_8_update_checks_the_store_install_independently_of_the_side_app(self):
        # Both installations display the same launcher label. Package identity
        # and store metadata determine which one is eligible for this check.
        side = 'package:app.elysium.xijie.sessionqa versionCode:20261224 installer=null'
        store = 'package:app.elysium.xijie versionCode:{} installer=com.android.vending'
        for previous in (20261223, 20261229):
            old = preflight.device_inventory(side + '\n' + store.format(previous))
            self.assertEqual(old['installation'], 'VERSION_MISMATCH')
        current = store.format(preflight.CODE)
        for listing in (current, current + '\n' + side, side + '\n' + current):
            report = preflight.device_inventory(listing)
            self.assertEqual(report['installation'], 'METADATA_MATCH_ONLY')
            self.assertEqual(report['packages'][preflight.PACKAGE],
                             {'fromPlay': True, 'versionCode': preflight.CODE})

    def test_requires_package_version_and_store_and_still_only_reports_metadata(self):
        line = f'package:{preflight.PACKAGE} versionCode:{preflight.CODE}  installer=com.android.vending'
        for candidate, state in [
            (line.replace(str(preflight.CODE), '20261221'), 'VERSION_MISMATCH'),
            (line.replace('com.android.vending', 'com.android.shell'), 'INSTALLER_MISMATCH'),
            (line, 'METADATA_MATCH_ONLY'),
        ]:
            self.assertEqual(preflight.device_inventory(candidate)['installation'], state)
        for invalid in [line + '\n' + line, line + ' installer=null', line + ' versionCode:2',
                        line.replace('versionCode:', ''), line.split('installer=')[0]]:
            with self.assertRaises(ValueError):
                preflight.device_inventory(invalid)

    def test_does_not_force_the_sign_in_handler_or_launch_an_app(self):
        with patch.object(preflight, 'read', side_effect=['', 'browser/.Tab']) as read:
            self.assertEqual(preflight.device_status(3)['returnTarget'], 'NOT_RESOLVED_TO_PLAY_APP')
            self.assertEqual(read.call_count, 2)
            pm, handler = [call.args for call in read.call_args_list]
            self.assertEqual(pm[:7], ('adb', '-t', '3', 'shell', 'pm', 'list', 'packages'))
            self.assertEqual(handler[:7], ('adb', '-t', '3', 'shell', 'cmd', 'package', 'resolve-activity'))
            self.assertEqual(handler[7:], (
                '--brief', '--query-flags', '65536', '--user', '0', '-a', 'android.intent.action.VIEW',
                '-c', 'android.intent.category.BROWSABLE', '-d', 'https://app.reunion.chat/native-auth/complete'))
            with self.assertRaises(ValueError):
                preflight.device_status(0)
            self.assertEqual(read.call_count, 2)

    def test_default_resolution_requires_the_exact_play_activity(self):
        target = preflight.PACKAGE + '/app.elysium.figma.dev.MainActivity'
        for result, expected in [
            ('priority=0 isDefault=true\n' + target, 'RESOLVED_TO_PLAY_APP'),
            ('android/com.android.internal.app.ResolverActivity', 'NOT_RESOLVED_TO_PLAY_APP'),
            ('No activity found', 'NOT_RESOLVED_TO_PLAY_APP'),
        ]:
            with self.subTest(result=result), patch.object(preflight, 'read', side_effect=['', result]):
                self.assertEqual(preflight.device_status(3)['returnTarget'], expected)

    def test_pins_both_artifacts_before_invoking_verifier(self):
        with TemporaryDirectory() as tmp, patch.object(preflight, 'CURRENT_PLAY_AAB', sha256(b'AAB').hexdigest()), \
                patch.object(preflight, 'APK_SHA256', sha256(b'APK').hexdigest()):
            root = Path(tmp) / 'folder with spaces'
            folder = root / str(preflight.CODE) / (
                f'Elynear-Play-{preflight.VERSION}-{preflight.CODE}-{preflight.CURRENT_PLAY_AAB[:8]}') / 'mobile'
            (folder / 'artifacts').mkdir(parents=True)
            aab = folder / 'artifacts' / f'xijie-{preflight.CODE}-play-unsigned.aab'
            apk = aab.with_suffix('.apk')
            aab.write_bytes(b'AAB')
            apk.write_bytes(b'APK')
            self.assertEqual(preflight.candidate_files(root), (apk, aab, folder / '.tmp/release-web'))
            for path in [aab, apk]:
                data = path.read_bytes()
                path.write_bytes(data + b'changed')
                with self.assertRaisesRegex(ValueError, 'differs'):
                    preflight.candidate_files(root)
                path.write_bytes(data)
            apk.unlink()
            with self.assertRaisesRegex(ValueError, 'Missing'):
                preflight.candidate_files(root)

    def test_preflight_requires_the_reviewed_bridge_and_full_web_build(self):
        report = dict(result='PASS', package=preflight.PACKAGE, versionCode=preflight.CODE,
                      versionName=preflight.VERSION, origin=preflight.ORIGIN, market='global',
                      aabSha256=preflight.CURRENT_PLAY_AAB, stagedAssetCount=121,
                      nativeBridgeSha256=preflight.BRIDGE_SHA256, googleAudienceChecked=True,
                      nativeGoogleCapabilityCodeVerified=True, pushNotificationsConfigured=True,
                      billingEnabled=True)
        with patch.object(preflight, 'candidate_files', return_value=('app.apk', 'app.aab', 'web')), \
                patch.object(preflight.subprocess, 'check_output', return_value=json.dumps(report)) as release:
            self.assertEqual(preflight.check_candidate('.')['nativeBridgeSha256'], preflight.BRIDGE_SHA256)
            for change in [dict(stagedAssetCount=119), dict(nativeBridgeSha256='0' * 64)]:
                release.return_value = json.dumps({**report, **change})
                with self.subTest(change=change), self.assertRaisesRegex(ValueError, 'release verification'):
                    preflight.check_candidate('.')

    def test_a_disconnected_phone_does_not_erase_the_offline_result(self):
        args = ['play_preflight.py', '--candidates', '.', '--transport-id', '1']
        result = dict(unsignedKit='VERIFIED', installedPayload='NOT_CHECKED')
        with patch('sys.argv', args), patch('sys.stdout', new_callable=io.StringIO) as out, \
                patch('sys.stderr', new_callable=io.StringIO), \
                patch.object(preflight, 'check_candidate', return_value=result), \
                patch.object(preflight, 'device_status', side_effect=ValueError('disconnected')):
            self.assertEqual(preflight.main(), 2)
            report = json.loads(out.getvalue())
            self.assertEqual(report['unsignedKit'], 'VERIFIED')
            self.assertEqual(report['installedPayload'], 'NOT_CHECKED')
            self.assertEqual(report['device']['installation'], 'DEVICE_CHECK_FAILED')
