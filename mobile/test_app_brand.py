"""Check localized Android package names without an SDK or a connected phone."""
from unittest import TestCase

from native_auth_package_checks import verify_app_labels


def badging(default='Elynear'):
    return f"""application-label:'{default}'
application-label-en:'Elynear'
application-label-fr:'{default}'
application-label-zh:'西界'
application-label-zh-Hant:'西界'
application-label-zh-HK:'西界'
launchable-activity: name='MainActivity'  label='{default}' icon=''
"""


class AppNameTests(TestCase):
    def test_global_including_windows_output(self):
        self.assertEqual(verify_app_labels(badging().replace('\n', '\r\n')), 'Elynear')

    def test_mainland_preserves_english_translation(self):
        self.assertEqual(verify_app_labels(badging('西界'), 'mainland'), '西界')
        with self.assertRaises(AssertionError):
            verify_app_labels(badging('西界'), 'global')

    def test_reject_untranslated_or_test_names(self):
        for original, wrong in [
            ("-fr:'Elynear'", "-fr:'西界'"),
            ("-zh:'西界'", "-zh:'西界·体验验证'"),
            ("-zh-HK:'西界'", "-zh-HK:'Elynear'"),
            ("label='Elynear'", "label='Elynear QA'"),
        ]:
            with self.subTest(original=original), self.assertRaises(AssertionError):
                verify_app_labels(badging().replace(original, wrong))

    def test_reject_missing_localizations_and_launcher(self):
        for line in ('application-label:', 'application-label-en:', 'application-label-zh:',
                     'application-label-zh-Hant:', 'launchable-activity:'):
            incomplete = '\n'.join(row for row in badging().splitlines() if not row.startswith(line))
            with self.subTest(line=line), self.assertRaises(AssertionError):
                verify_app_labels(incomplete)
