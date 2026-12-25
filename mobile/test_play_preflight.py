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
            self.assertEqual(handler[-1], preflight.RETURN_URL)
            self.assertNotIn('-p', handler)
            with self.assertRaises(ValueError):
                preflight.device_status(0)
            self.assertEqual(read.call_count, 2)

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
                      aabSha256=preflight.CURRENT_PLAY_AAB, stagedAssetCount=120,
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
