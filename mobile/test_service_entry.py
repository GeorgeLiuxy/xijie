"""Regression tests for the actual mobile entry, plugin dispatch and saved artifacts."""
from hashlib import sha256
import json
from pathlib import Path
import plistlib
import struct
from tempfile import TemporaryDirectory
from unittest import TestCase
from xml.etree import ElementTree

from native_auth_package_checks import verify_auth_preparation, verify_plugin_registration
from release_artifacts import save_verified_pair
from service_entry import verify_entry, verify_service_client, verify_staged_web, web_hashes


META = b'<meta name="elynear-entry" content="service/global">'
SRC = b'<script type="module" crossorigin src="/assets/main.js"></script>'
FILES = {'index.html': META + SRC, 'assets/main.js': b'bootstrap()', 'experience/a.mp4': b'video',
         'world-themes/builtin/day.webp': b'day', 'legal/terms.en.txt': b'terms'}


class ServiceEntry(TestCase):
    def test_android_system_mark_is_stationary_and_matches_the_webview(self):
        mobile = Path(__file__).resolve().parent
        res = mobile / 'android/app/src/main/res'
        theme = ElementTree.parse(res / 'values-v31/launch.xml')
        items = {i.get('name'): i.text for i in theme.findall('.//item')}
        self.assertNotIn('windowSplashScreenAnimationDuration', items)
        icon = items['windowSplashScreenAnimatedIcon'].removeprefix('@drawable/')
        vector = ElementTree.parse(res / 'drawable-v31' / (icon + '.xml')).getroot()
        self.assertEqual(vector.tag, 'vector')
        # The full-window cover must use the very same asset and the WebView
        # must be told its projected size even on compact Android windows.
        host = (res.parent / 'java/app/elysium/figma/dev/MainActivity.java').read_text()
        self.assertIn(f'setImageResource(R.drawable.{icon})', host)
        android = '{http://schemas.android.com/apk/res/android}'
        frame = vector.find('group')
        for axis, dimension in [('X', 'Width'), ('Y', 'Height')]:
            size = float(vector.get(android + dimension.lower()).removesuffix('dp'))
            unit = size / float(vector.get(android + 'viewport' + dimension))
            edge = float(frame.get(android + 'translate' + axis)) * unit
            width = 1024 * float(frame.get(android + 'scale' + axis)) * unit
            self.assertAlmostEqual(width, 172)
            self.assertIn(f"'--launch-size','{width:g}px'", host)
            self.assertAlmostEqual(2 * edge + width, size)
        # An unclipped glow can make the resting mark look like it moved
        # when WebView takes over, even with identical dimensions and centres.
        self.assertEqual(len(frame), 2)
        for wing in frame:
            with self.subTest(wing=wing.get(android + 'name')):
                self.assertEqual(wing.tag, 'group')
                self.assertTrue(wing.findall('path'))
                self.assertEqual(wing[0].tag, 'clip-path')
        # Both clip paths split the same contour at the hands. The second
        # starts a single artwork unit inside the join to prevent a seam.
        wings = [n.get(android + 'pathData').replace(',', ' ') for n in vector.iter('clip-path')]
        self.assertEqual(len(wings), 2)
        mask = ElementTree.parse(mobile.parent / 'frontend/src/auth/auth-launch-mask.svg')
        self.assertEqual(wings[0].removesuffix(' Z') + wings[1].removeprefix('M550 580'),
                         mask.find('.//{*}path').get('d'))

    def test_ios_launch_uses_the_same_emblem_at_all_three_scales(self):
        mobile = Path(__file__).resolve().parent
        ios = mobile / 'ios'
        source = ElementTree.parse(mobile.parent / 'frontend/src/auth/auth-launch-mask.svg')
        native = ElementTree.parse(ios / 'LaunchEmblem.svg')
        self.assertEqual(native.find('.//{*}path').get('d'), source.find('.//{*}path').get('d'))
        info = plistlib.loads((ios / 'App/Config/Info.plist').read_bytes())
        story = ElementTree.parse(ios / 'App/App' / (info['UILaunchStoryboardName'] + '.storyboard'))
        self.assertEqual(story.find('.//imageView').get('image'), 'LaunchEmblem')
        for scale in (1, 2, 3):
            suffix = '' if scale == 1 else f'@{scale}x'
            image = (ios / 'App/App' / f'LaunchEmblem{suffix}.png').read_bytes()
            self.assertEqual(image[12:16], b'IHDR')
            self.assertEqual(struct.unpack_from('>II', image, 16), (172 * scale, 172 * scale))

    def test_rejects_old_or_preview_entries_even_with_a_packaged_module(self):
        self.assertEqual(verify_entry(META + SRC, 'service', 'global', FILES), 'service/global')
        preview = META.replace(b'service', b'preview') + SRC
        self.assertEqual(verify_entry(preview, 'preview', 'global', FILES), 'preview/global')
        for document in (preview, SRC, META.replace(b'global', b'mainland') + SRC, META + META + SRC,
                         META, META + SRC + SRC, META + SRC.replace(b'main', b'missing'),
                         META + SRC.replace(b'/assets/', b'/assets/../assets/'),
                         META + SRC.replace(b'crossorigin', b'src="/invalid.js"')):
            with self.subTest(entry=document), self.assertRaises(ValueError):
                verify_entry(document, 'service', 'global', FILES)

    def test_ios_requires_one_nonempty_inline_module(self):
        script = b'<script type="module">bootstrap()</script>'
        verify_entry(META + script, 'service', 'global')
        for tag in (SRC, script * 2, script.replace(b'bootstrap()', b' '),
                    script.replace(b'module"', b'module" src=""'), script.replace(b'</script>', b'')):
            with self.subTest(tag=tag), self.assertRaises(ValueError):
                verify_entry(META + tag, 'service', 'global')

    def test_service_tokens_do_not_make_a_demo_valid(self):
        client = (b'/v1/auth/providers X-Xijie-Login-Version X-Xijie-Platform X-Xijie-Market '
                  b'/v1/sessions/current /v1/policies/current getCapabilities auth-account-start '
                  b'auth-guest-links NativeAuth OfflineHome')
        verify_service_client(client)
        for data in (client.replace(b'getCapabilities', b''), client + b'Login preview',
                     client + b'elysium.auth.preview.', client + '购买邮资（演示）'.encode()):
            with self.assertRaises(ValueError):
                verify_service_client(data)

    def test_bidirectional_hashes_include_bundled_media_and_exclude_only_host_or_published_data(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            for name, content in FILES.items():
                path = root / name
                path.parent.mkdir(exist_ok=True, parents=True)
                path.write_bytes(content)
            hashes = web_hashes(root)
            self.assertEqual(verify_staged_web(root, {**hashes, 'release-offline.html': b'retry',
                                                    'world-themes/published.json': b'live'}), len(FILES))
            for key in FILES:
                for changed in ({**hashes, key: b'old'}, {k: v for k, v in hashes.items() if k != key}):
                    with self.subTest(name=key), self.assertRaises(ValueError):
                        verify_staged_web(root, changed)
            with self.assertRaises(ValueError):
                verify_staged_web(root, {**hashes, 'assets/preview.js': b'stale'})


HOST = 'Lapp/elysium/figma/dev/'
REGISTER = 'invoke-virtual {p0, v1}, ' + HOST + 'MainActivity;->registerPlugin(Ljava/lang/Class;)V'
STORE = 'register(' + HOST + 'MainActivity;)V'
CREATE = 'invoke-super {p0, p1}, Lcom/getcapacitor/BridgeActivity;->onCreate(Landroid/os/Bundle;)V'


def plugin(name):
    return 'const-class v1, ' + HOST + name + 'Plugin;\n.line 10\n' + REGISTER + '\n'


def startup(push=False, play=False):
    activity = '.method protected onCreate(Landroid/os/Bundle;)V\n'
    activity += ''.join(plugin(name) for name in ('WindowSurface', 'NativeAuth', 'DataExport', 'ChatCapture',
                                                  'OfflineHome', 'OfflineCache', 'CallAudio'))
    if push:
        activity += plugin('ChatPush')
    activity += 'invoke-static {p0}, ' + HOST + 'StorePlugins;->' + STORE + '\n' + CREATE + '\n.end method'
    store = '.method static ' + STORE + '\n' + (plugin('PlayCatalog') if play else '') + 'return-void\n.end method'
    return activity, store


class PackagedPlugins(TestCase):
    def test_an_early_rejection_cannot_pass_as_a_usable_google_bridge(self):
        code = """.method private hasReturnTarget()Z
    invoke-virtual {p0}, Landroid/content/Context;->getPackageName()Ljava/lang/String;
    const-string v1, "app.elysium.figma.dev"
    const-string v2, "app.elysium.xijie"
.end method
"""
        for name in ('getCapabilities', 'prepare'):
            capability = 'const-string v2, "hasReturnTarget"' if name == 'getCapabilities' else 'NativeAuthState;->save('
            code += f""".method public {name}(Lcom/getcapacitor/PluginCall;)V
    invoke-direct {{p0, p1, v0}}, {HOST}NativeAuthPlugin;->run(...
    return-void
.end method
.method private synthetic lambda${name}$1(Lcom/getcapacitor/PluginCall;)V
    invoke-direct {{p0}}, {HOST}NativeAuthPlugin;->hasReturnTarget()Z
    {capability}
.end method
"""
        verify_auth_preparation(code)
        for invalid in (code.replace('app.elysium.figma.dev', 'app.elysium.xijie.localtest'),
                        code.replace('    invoke-direct {p0, p1, v0}', '    return-void\n    invoke-direct {p0, p1, v0}'),
                        code.replace('->save(', '->skip('), code.replace('->hasReturnTarget()', '->other()')):
            with self.assertRaises(AssertionError):
                verify_auth_preparation(invalid)

    def test_compiled_class_without_registration_before_capacitor_startup_is_not_enough(self):
        activity, store = startup()
        self.assertIn('NativeAuthPlugin', verify_plugin_registration(activity, store, play=False, push=False))
        old = activity.replace(plugin('CallAudio'), '')
        verify_plugin_registration(old, store, play=False, push=False, call_audio=False)
        for bad in (old, activity.replace(plugin('NativeAuth'), ''), activity.replace('p0, v1', 'p0, v3', 1),
                    activity.replace(plugin('OfflineCache'), '').replace(CREATE, CREATE + '\n' + plugin('OfflineCache')),
                    activity.replace('StorePlugins;->', 'Uncalled;->'), activity.replace('onCreate', 'otherMethod')):
            with self.assertRaises(AssertionError):
                verify_plugin_registration(bad, store, play=False, push=False)

    def test_registrations_must_match_the_push_and_billing_variants(self):
        for push in (True, False):
            for play in (True, False):
                pair = startup(push, play)
                verify_plugin_registration(*pair, play=play, push=push)
                for invalid in ((not play, push), (play, not push)):
                    with self.assertRaises(AssertionError):
                        verify_plugin_registration(*pair, play=invalid[0], push=invalid[1])


class SavedArtifacts(TestCase):
    def test_bad_second_file_leaves_the_last_pair_and_report_untouched(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            target = root / 'release-play-verification.json'
            report = dict(result='PASS', versionCode=12, market='global', billingEnabled=True,
                          stagedFrontendMatched=True, apkAabWebAssetsMatched=True, signatureVerified=False)
            for kind, digest in (('apk', 'sha256'), ('aab', 'aabSha256')):
                path = root / ('app.' + kind)
                path.write_bytes(kind.encode())
                report[kind] = str(path)
                report[digest] = sha256(path.read_bytes()).hexdigest()
            saved = save_verified_pair(report, target)
            self.assertEqual(json.loads(target.read_text()), saved)
            self.assertEqual(Path(saved['aab']).name, 'xijie-12-play-unsigned.aab')
            Path(report['apk']).write_bytes(b'new')
            report['sha256'] = sha256(b'new').hexdigest()
            Path(report['aab']).write_bytes(b'changed during check')
            with self.assertRaises(ValueError):
                save_verified_pair(report, target)
            self.assertEqual(json.loads(target.read_text()), saved)
            self.assertEqual(Path(saved['apk']).read_bytes(), b'apk')
            self.assertEqual(Path(saved['aab']).read_bytes(), b'aab')
