"""Exercise the Play release boundary without a keystore, phone or network."""
from unittest import TestCase, main

from native_auth_package_checks import release_google_audience, verify_google_picker


CLIENT = '1000-public_client.apps.googleusercontent.com'
OTHER = '2000-other.apps.googleusercontent.com'
FREE = 'ElynearMarket/global ElynearRelease/free-v1'
PAID = 'ElynearMarket/global'
MAINLAND = 'ElynearMarket/mainland'


def audience(agent, market='global', billing=False, client=CLIENT):
    return release_google_audience({'android': {'appendUserAgent': agent}}, market, billing, client)


def caller(client):
    return f'GooglePicker;->available(\nGooglePicker;->show(\nconst-string v2, "{client}"'


def picker(client):
    return f'const-string/jumbo v1, "{client}"\nGetSignInWithGoogleOption$Builder;-><init>\n->setNonce('


class ReleaseProfile(TestCase):
    def test_free_and_billing_global_releases_use_one_public_audience(self):
        self.assertEqual(audience(FREE), CLIENT)
        self.assertEqual(audience(PAID, billing=True), CLIENT)
        self.assertEqual(audience(MAINLAND, market='mainland'), '')
        for agent, market, billing in [(FREE, 'global', True), (PAID, 'global', False),
                                       (FREE, 'mainland', False), (MAINLAND, 'global', False),
                                       (FREE + ' trailing', 'global', False)]:
            with self.subTest(agent=agent, market=market, billing=billing), self.assertRaises(AssertionError):
                audience(agent, market, billing)

    def test_global_release_requires_a_well_formed_client_id(self):
        for client in (None, '', '1000-public.apps.googleusercontent.com.evil', 'invalid', CLIENT + '\n'):
            with self.assertRaises(AssertionError):
                audience(FREE, client=client)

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
