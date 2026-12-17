"""Exercise the Play release boundary without a keystore, phone or network."""
from unittest import TestCase, main

from native_auth_package_checks import release_google_audience, verify_google_picker, verify_release_web_profile, verify_no_advertising_id


CLIENT = '1000-public_client.apps.googleusercontent.com'
OTHER = '2000-other.apps.googleusercontent.com'
FREE = 'ElynearMarket/global ElynearRelease/free-v1'
PAID = 'ElynearMarket/global ElynearRelease/play-v1'
INTERNAL = 'ElynearMarket/global'
MAINLAND = 'ElynearMarket/mainland'


def audience(agent, market='global', billing=False, client=CLIENT):
    return release_google_audience({'android': {'appendUserAgent': agent}}, market, billing, client)


def caller(client):
    return f'GooglePicker;->available(\nGooglePicker;->show(\nconst-string v2, "{client}"'


def picker(client):
    return f'const-string/jumbo v1, "{client}"\nGetSignInWithGoogleOption$Builder;-><init>\n->setNonce('


class ReleaseProfile(TestCase):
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
