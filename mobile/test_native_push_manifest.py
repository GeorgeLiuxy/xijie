"""Exercise the notification permission boundary without credentials or a connected device."""
from unittest import TestCase, main

from native_auth_package_checks import verify_auth_manifest


def node(tag, name=None, *children, **attrs):
    if name:
        attrs['name'] = name
    return dict(tag=tag, attrs={'android:' + k: v for k, v in attrs.items()}, children=list(children))


def fixture(push, play=False):
    package = 'app.elysium.xijie' if play else 'app.elysium.figma.dev'
    private = package + '.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION'
    permissions = [private, 'android.permission.INTERNET', 'android.permission.ACCESS_NETWORK_STATE',
                   'android.permission.RECORD_AUDIO', 'android.permission.MODIFY_AUDIO_SETTINGS']
    components = [node('activity', package + '.wxapi.WXEntryActivity', exported=True)]
    if play:
        permissions.append('com.android.vending.BILLING')
        components.extend([node('meta-data', 'com.google.android.play.billingclient.version', value='9.1.0'),
                           node('activity', 'com.android.billingclient.A', exported=False),
                           node('activity', 'com.android.billingclient.B', exported=False)])
    if push:
        permissions.extend(['android.permission.POST_NOTIFICATIONS', 'android.permission.WAKE_LOCK',
                            'com.google.android.c2dm.permission.RECEIVE'])
        components.extend([
            node('receiver', 'com.google.firebase.iid.FirebaseInstanceIdReceiver',
                 node('intent-filter', None, node('action', 'com.google.android.c2dm.intent.RECEIVE')),
                 exported=True, permission='com.google.android.c2dm.permission.SEND'),
            node('service', 'app.elysium.figma.dev.ChatPushService',
                 node('intent-filter', None, node('action', 'com.google.firebase.MESSAGING_EVENT')), exported=False),
            node('meta-data', 'firebase_messaging_auto_init_enabled', value=False),
            node('meta-data', 'firebase_messaging_notification_delegation_enabled', value=False),
            node('meta-data', 'firebase_data_collection_default_enabled', value=False),
            node('meta-data', 'firebase_analytics_collection_deactivated', value=True)])
    tree = node('manifest', None, node('permission', private, protectionLevel='signature'),
                node('queries', None, node('package', 'com.tencent.mm')),
                *(node('uses-permission', name) for name in permissions),
                node('application', None, *components))
    tree['attrs']['package'] = package
    return tree, package


class PushManifest(TestCase):
    def test_push_and_play_must_be_selected_independently(self):
        for play in (True, False):
            for push in (True, False):
                tree, package = fixture(push, play)
                verify_auth_manifest(tree, package, play=play, push=push)
                with self.assertRaises(AssertionError):
                    verify_auth_manifest(tree, package, play=play, push=not push)
                with self.assertRaises(AssertionError):
                    verify_auth_manifest(tree, package, play=not play, push=push)

    def test_refuse_exposed_receivers_auto_init_and_wrong_callbacks(self):
        for name, key, value in [
            ('com.google.firebase.iid.FirebaseInstanceIdReceiver', 'permission', ''),
            ('app.elysium.figma.dev.ChatPushService', 'exported', True),
            ('firebase_messaging_auto_init_enabled', 'value', True),
            ('firebase_messaging_notification_delegation_enabled', 'value', True),
            ('app.elysium.figma.dev.wxapi.WXEntryActivity', 'exported', False),
        ]:
            tree, package = fixture(True)
            components = tree['children'][-1]['children']
            target = next(item for item in components if item['attrs']['android:name'] == name)
            target['attrs']['android:' + key] = value
            with self.assertRaises(AssertionError, msg=name):
                verify_auth_manifest(tree, package, push=True)

    def test_no_extra_dispatcher_or_auto_init_provider(self):
        for push in (False, True):
            for extra in [node('provider', 'com.google.firebase.provider.FirebaseInitProvider'),
                          node('service', 'extra', node('intent-filter', None,
                               node('action', 'com.google.firebase.MESSAGING_EVENT')))]:
                tree, package = fixture(push)
                tree['children'][-1]['children'].append(extra)
                with self.assertRaises(AssertionError):
                    verify_auth_manifest(tree, package, push=push)


if __name__ == '__main__':
    main()
