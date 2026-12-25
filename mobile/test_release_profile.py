"""Exercise the Play release boundary without a keystore, phone or network."""
from io import BytesIO
import struct
from unittest import TestCase, main
from zipfile import ZipFile

from native_auth_package_checks import (android_web_assets, bundle_page_size, native_library_inventory, release_google_audience,
                                       verify_google_picker, verify_release_web_profile, verify_release_push, verify_no_advertising_id)


CLIENT = '1000-public_client.apps.googleusercontent.com'
OTHER = '2000-other.apps.googleusercontent.com'
FREE = 'ElynearMarket/global ElynearRelease/free-v1'
PAID = 'ElynearMarket/global ElynearRelease/play-v1'
INTERNAL = 'ElynearMarket/global'
MAINLAND = 'ElynearMarket/mainland'


class AndroidWebAssets(TestCase):
    def assets(self, scripts, bundle):
        prefix = 'base/assets/' if bundle else 'assets/'
        with ZipFile(BytesIO(), 'w') as archive:
            archive.writestr(prefix + 'public/index.html', b'web')
            archive.writestr(prefix + 'dexopt/baseline.prof', b'profile')
            for script in scripts:
                archive.writestr(prefix + 'native-bridge.js', script)
            return android_web_assets(archive, bundle)

    def test_bridge_is_compared_separately_from_web_assets_and_android_profiles(self):
        apk = self.assets([b'bridge'], False)
        self.assertEqual(set(apk), {'native-bridge.js', 'public/index.html'})
        self.assertEqual(apk, self.assets([b'bridge'], True))
        self.assertNotEqual(apk, self.assets([b'other bridge'], True))

    def test_bridge_must_exist_once_and_be_nonempty_in_both_formats(self):
        for bundle in (False, True):
            for scripts in ([], [b'']):
                with self.subTest(bundle=bundle, scripts=scripts), self.assertRaisesRegex(ValueError, 'bridge'):
                    self.assets(scripts, bundle)
            with self.assertWarns(UserWarning), self.assertRaisesRegex(ValueError, 'Duplicate'):
                self.assets([b'first', b'second'], bundle)


def audience(agent, market='global', billing=False, client=CLIENT):
    return release_google_audience({'android': {'appendUserAgent': agent}}, market, billing, client)


def caller(client):
    return f'GooglePicker;->available(\nGooglePicker;->show(\nconst-string v2, "{client}"'


def picker(client):
    return f'const-string/jumbo v1, "{client}"\nGetSignInWithGoogleOption$Builder;-><init>\n->setNonce('


class ReleaseProfile(TestCase):
    def test_play_upload_requires_verified_push_even_when_billing_is_present(self):
        with self.assertRaisesRegex(AssertionError, 'require FCM'):
            verify_release_push(play=True, signed=True, push=False)
        verify_release_push(play=True, signed=True, push=True)
        verify_release_push(play=True, signed=False, push=False)
        verify_release_push(play=False, signed=True, push=False)

    def test_play_alignment_is_read_from_the_native_libraries_setting(self):
        def config(page):
            # BundleConfig -> Optimizations -> UncompressNativeLibraries
            return b'\x12\x06\x12\x04\x08\x01\x10' + bytes([page])

        assert bundle_page_size(config(2)) == 16384
        assert bundle_page_size(config(3)) == 65536
        for invalid in (config(0), config(1), config(2)[:-1], config(1) + config(2),
                        config(2).replace(b'\x12\x04', b'\x1a\x04')):
            with self.assertRaises(AssertionError):
                bundle_page_size(invalid)

    def test_every_64_bit_load_segment_must_be_aligned_even_with_a_valid_zip(self):
        def elf(alignment, address=16384):
            header = bytearray(64)
            header[:6] = b'\x7fELF\x02\x01'
            struct.pack_into('<Q', header, 32, 64)
            struct.pack_into('<HH', header, 54, 56, 2)
            for base, align in [(0, 16384), (address, alignment)]:
                header.extend(struct.pack('<IIQQQQQQ', 1, 5, 0, base, base, 64, 64, align))
            return header

        def inventory(data, bundle=False):
            with ZipFile(BytesIO(), 'w') as z:
                z.writestr(('base/' if bundle else '') + 'lib/arm64-v8a/libcounter.so', data)
                return native_library_inventory(z, bundle)

        self.assertEqual(inventory(elf(16384)), inventory(elf(16384), True))
        self.assertNotEqual(inventory(elf(16384)), inventory(elf(65536, 65536)))
        for invalid in (b'not ELF', elf(4096), elf(16384, 4096), elf(16384)[:-1], elf(24576, 24576)):
            with self.assertRaises(AssertionError):
                inventory(invalid)

    def test_advertising_identifiers_are_detected_without_blocking_messaging(self):
        verify_no_advertising_id(b'Lcom/google/firebase/messaging/FirebaseMessaging;')
        for marker in (b'com.google.android.gms.permission.AD_ID', b'android.permission.ACCESS_ADSERVICES_AD_ID',
                       b'Lcom/google/android/gms/ads/identifier/AdvertisingIdClient$Info;',
                       b'com.google.android.gms.ads.identifier.AdvertisingIdClient', b'Landroid/adservices/adid/AdIdManager;'):
            with self.subTest(marker=marker), self.assertRaisesRegex(AssertionError, 'Advertising ID'):
                verify_no_advertising_id(b'dex\0' + marker + b'\0')

    def test_free_and_billing_global_releases_use_one_public_audience(self):
        self.assertEqual(audience(FREE), CLIENT)
        self.assertEqual(audience(PAID, billing=True), CLIENT)
        self.assertEqual(audience(MAINLAND, market='mainland'), '')
        for agent, market, billing in [(FREE, 'global', True), (PAID, 'global', False),
                                       (FREE, 'mainland', False), (MAINLAND, 'global', False),
                                       (FREE + ' trailing', 'global', False)]:
            with self.subTest(agent=agent, market=market, billing=billing), self.assertRaises(AssertionError):
                audience(agent, market, billing)

    def test_global_release_never_uses_internal_or_ambiguous_routing(self):
        for billing in (True, False):
            for agent in (INTERNAL, None, '', PAID + '0', PAID + ' ElynearRelease/free-v1',
                          FREE + ' ElynearRelease/play-v1', 'ElynearMarket/mainland ElynearRelease/play-v1'):
                with self.subTest(agent=agent, billing=billing), self.assertRaises(AssertionError):
                    audience(agent, billing=billing)

    def test_billing_cannot_be_attached_to_a_mainland_release(self):
        for agent in (MAINLAND, PAID, MAINLAND + ' ElynearRelease/play-v1'):
            with self.subTest(agent=agent), self.assertRaisesRegex(AssertionError, 'Billing requires the global market'):
                audience(agent, market='mainland', billing=True)
        with self.assertRaisesRegex(AssertionError, 'Billing requires the global market'):
            verify_release_web_profile(b'"ElynearRelease/free-v1" "ElynearRelease/play-v1"', 'mainland', True)

    def test_billing_web_bundle_preserves_free_clients_and_identifies_paid_clients(self):
        free = rb'/ElynearRelease\/free-v1/'
        paid = b'"ElynearRelease/play-v1"'
        verify_release_web_profile(free, 'global', False)
        verify_release_web_profile(free + paid, 'global', True)
        verify_release_web_profile(b'', 'mainland', False)
        for web, billing in [(paid, False), (paid, True), (free, True),
                             (free + paid.replace(b'v1', b'v10'), True),
                             (free + b'"otherElynearRelease/play-v1"', True)]:
            with self.subTest(web=web, billing=billing), self.assertRaises(AssertionError):
                verify_release_web_profile(web, 'global', billing)

    def test_global_release_requires_a_well_formed_client_id(self):
        for client in (None, '', '1000-public.apps.googleusercontent.com.evil', 'invalid', CLIENT + '\n'):
            for agent, billing in [(FREE, False), (PAID, True)]:
                with self.subTest(agent=agent, client=client), self.assertRaises(AssertionError):
                    audience(agent, billing=billing, client=client)

    def test_both_dispatch_and_credential_request_must_match(self):
        verify_google_picker(caller(CLIENT), picker(CLIENT), CLIENT)
        verify_google_picker(caller(''), picker(''), '')
        for dispatch, request, expected in [(CLIENT, CLIENT, ''), ('', CLIENT, CLIENT),
                                            (CLIENT, '', CLIENT), (CLIENT, OTHER, CLIENT), (OTHER, CLIENT, CLIENT)]:
            with self.assertRaises(AssertionError):
                verify_google_picker(caller(dispatch), picker(request), expected)
        with self.assertRaises(AssertionError):
            verify_google_picker(caller(CLIENT), picker(CLIENT).replace('setNonce', 'other'), CLIENT)


if __name__ == '__main__':
    main()
