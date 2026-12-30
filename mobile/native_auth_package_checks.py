"""Read packaged Android manifests and native capability code, without device access."""
from pathlib import Path
import hashlib
import json
import os
import re
import struct
import subprocess
import tempfile
import zipfile

ANDROID = 'http://schemas.android.com/apk/res/android'


def android_web_assets(archive, bundle=False):
    """Hash the WebView files and the Capacitor runtime injected outside public/."""
    prefix = 'base/assets/' if bundle else 'assets/'
    files = {}
    for item in archive.infolist():
        if item.is_dir() or not item.filename.startswith(prefix):
            continue
        name = item.filename[len(prefix):]
        if name != 'native-bridge.js' and not name.startswith(('public/', 'capacitor.')):
            continue
        if name in files:
            raise ValueError('Duplicate host asset: ' + name)
        files[name] = hashlib.sha256(archive.read(item)).digest()
    if files.get('native-bridge.js') in (None, hashlib.sha256(b'').digest()):
        raise ValueError('Missing or empty Capacitor native bridge.')
    return files


def verify_app_labels(badging, market='global'):
    """Check aapt2's packaged names, including the launcher and both Chinese scripts."""
    default = {'global': 'Elynear', 'mainland': '西界'}[market]
    labels = dict(re.findall(r"^application-label([-\w]*):'([^'\r\n]*)'\r?$", badging, re.M))
    missing = {'', '-en', '-zh', '-zh-Hant'} - labels.keys()
    assert not missing, f'Missing app name variants: {sorted(missing)}'
    for qualifier, label in labels.items():
        language = qualifier.removeprefix('-').partition('-')[0]
        expected = {'zh': '西界', 'en': 'Elynear'}.get(language, default)
        assert label == expected, f'Unexpected app name for {qualifier or "default"}'
    launchers = re.findall(r"^launchable-activity: .*?\blabel='([^']*)'", badging, re.M)
    assert launchers == [default], 'Launcher and application names differ'
    return default


def aapt_manifest(text):
    """Keep element/attribute ownership; a string elsewhere cannot satisfy exported/permissions."""
    roots, stack = [], []
    for line in text.splitlines():
        element = re.match(r'^(\s*)E: (\S+)', line)
        if element:
            indent, tag = len(element[1]), element[2]
            while stack and stack[-1][0] >= indent:
                stack.pop()
            node = {'tag': tag, 'attrs': {}, 'children': []}
            (stack[-1][1]['children'] if stack else roots).append(node)
            stack.append((indent, node))
            continue
        attr = re.match(r'^\s*A: ([^\s(=]+)(?:\([^)]*\))?=(.*)$', line)
        if attr and stack:
            key, raw = attr[1].replace(ANDROID + ':', 'android:'), attr[2]
            if raw.startswith('"'):
                value = json.JSONDecoder().raw_decode(raw)[0]
            elif raw in ('true', 'false'):
                value = raw == 'true'
            elif re.fullmatch(r'0x[0-9a-fA-F]+|[0-9]+', raw):
                value = int(raw, 16 if raw.startswith('0x') else 10)
            else:
                value = raw
            assert key not in stack[-1][1]['attrs'], 'Duplicate manifest attribute.'
            stack[-1][1]['attrs'][key] = value
    assert len(roots) == 1 and roots[0]['tag'] == 'manifest', 'Missing actual manifest root.'
    return roots[0]


def _varint(data, offset):
    value = 0
    for shift in range(0, 70, 7):
        assert offset < len(data), 'Truncated protobuf varint.'
        byte = data[offset]; offset += 1; value |= (byte & 127) << shift
        if byte < 128:
            return value, offset
    raise AssertionError('Invalid protobuf varint.')


def _fields(data):
    offset, count = 0, 0
    while offset < len(data):
        tag, offset = _varint(data, offset); number, wire = tag >> 3, tag & 7
        assert number and count < 10000, 'Invalid or excessive protobuf fields.'
        count += 1
        if wire == 0:
            value, offset = _varint(data, offset)
        elif wire == 2:
            size, offset = _varint(data, offset)
            assert size <= len(data) - offset, 'Truncated protobuf field.'
            value = data[offset:offset + size]; offset += size
        elif wire in (1, 5):
            size = 8 if wire == 1 else 4
            assert size <= len(data) - offset, 'Truncated fixed protobuf field.'
            value = data[offset:offset + size]; offset += size
        else:
            raise AssertionError('Unsupported protobuf field type.')
        yield number, wire, value


def native_library_inventory(archive, bundle=False):
    """Check ELF load alignment independently of zipalign's archive offsets."""
    inventory = {}
    for item in archive.infolist():
        name = item.filename
        if bundle:
            # Play builds here have one base module. Do not silently skip a
            # new module or ABI when comparing the APK to its bundle.
            if not re.fullmatch(r'[^/]+/lib/[^/]+/[^/]+\.so', name):
                continue
            assert name.startswith('base/'), 'Unexpected module with native libraries: ' + name
            name = name[5:]
        if not re.fullmatch(r'lib/[^/]+/[^/]+\.so', name):
            continue
        assert name not in inventory, 'Duplicate library: ' + name
        data = archive.read(item)
        assert len(data) >= 52 and data[:4] == b'\x7fELF' and data[5] == 1, 'Invalid Android ELF: ' + name
        abi = name.split('/')[1]
        is64 = data[4] == 2
        assert data[4] in (1, 2) and (('64' in abi) == is64), 'Unexpected ELF class: ' + name
        inventory[name] = hashlib.sha256(data).hexdigest()
        if not is64:
            continue
        assert len(data) >= 64, 'Truncated ELF header: ' + name
        offset = struct.unpack_from('<Q', data, 32)[0]  # Elf64_Ehdr.e_phoff
        size, count = struct.unpack_from('<HH', data, 54)
        assert size >= 56 and offset + size * count <= len(data), 'Invalid ELF program table: ' + name
        loads = 0
        for index in range(count):
            kind, _, start, address, _, file_bytes, _, alignment = struct.unpack_from('<IIQQQQQQ', data, offset + index * size)
            if kind != 1:  # PT_LOAD
                continue
            loads += 1
            assert start + file_bytes <= len(data), 'Truncated ELF segment: ' + name
            assert (alignment >= 16384 and alignment & (alignment - 1) == 0 and
                    (start - address) % alignment == 0), 'Unsupported 16 KB ELF alignment: ' + name
        assert loads, 'No loadable ELF segments: ' + name
    return inventory


def bundle_page_size(data):
    """bundletool config.proto, BundleConfig.optimizations.uncompress_native_libraries."""
    def one(message, field, encoding):
        values = [(wire, value) for tag, wire, value in _fields(message) if tag == field]
        assert len(values) == 1 and values[0][0] == encoding, 'Missing or ambiguous AAB page alignment.'
        return values[0][1]

    libraries = one(one(data, 2, 2), 2, 2)
    assert one(libraries, 1, 0) == 1, 'Expected Play to deliver uncompressed native libraries.'
    page = {2: 16384, 3: 65536}.get(one(libraries, 2, 0))
    assert page, 'AAB does not request 16 KB compatible alignment.'
    return page


def protobuf_manifest(data):
    """AAB XmlNode/XmlElement/XmlAttribute fields follow AOSP aapt2/Resources.proto.

    https://android.googlesource.com/platform/frameworks/base/+/refs/heads/main/tools/aapt2/Resources.proto
    Only the XML tree and literal/compiled bool/int/string attribute values are needed.
    """
    assert len(data) <= 4 * 1024 * 1024, 'Manifest is unexpectedly large.'

    def attribute(raw):
        values = {n: v for n, _, v in _fields(raw)}
        name = values.get(2, b'').decode('utf-8'); uri = values.get(1, b'').decode('utf-8')
        assert name, 'Unnamed manifest attribute.'
        key = ('android:' if uri == ANDROID else uri + ':' if uri else '') + name
        value = values.get(3, b'').decode('utf-8')
        if 6 in values:
            for number, wire, item in _fields(values[6]):
                if number in (2, 3) and wire == 2:
                    strings = {n: v for n, _, v in _fields(item)}
                    value = strings.get(1, b'').decode('utf-8')
                if number == 7 and wire == 2:
                    for kind, primitive_wire, primitive in _fields(item):
                        if primitive_wire == 0 and kind in (6, 7, 8):
                            value = bool(primitive) if kind == 8 else primitive
        return key, value

    def node(raw, depth=0):
        assert depth < 48, 'Manifest nesting exceeds expected bounds.'
        elements = [v for n, w, v in _fields(raw) if n == 1 and w == 2]
        assert len(elements) <= 1, 'Duplicate XML element.'
        if not elements:
            return None  # Text node.
        result = {'tag': '', 'attrs': {}, 'children': []}
        for number, wire, value in _fields(elements[0]):
            if wire != 2:
                continue
            if number == 3:
                result['tag'] = value.decode('utf-8')
            elif number == 4:
                key, attr = attribute(value)
                assert key not in result['attrs'], 'Duplicate manifest attribute.'
                result['attrs'][key] = attr
            elif number == 5:
                child = node(value, depth + 1)
                if child:
                    result['children'].append(child)
        assert result['tag'], 'Missing XML element name.'
        return result

    result = node(data)
    assert result and result['tag'] == 'manifest', 'Missing actual AAB manifest root.'
    return result


def verify_auth_manifest(manifest, application_id, play=False, push=False):
    assert manifest['attrs'].get('package') == application_id, 'Wrong actual manifest package.'
    private_permission = application_id + '.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION'
    expected = {'android.permission.INTERNET', 'android.permission.ACCESS_NETWORK_STATE', 'android.permission.RECORD_AUDIO',
                'android.permission.MODIFY_AUDIO_SETTINGS', private_permission}
    if push:
        expected.update({'android.permission.POST_NOTIFICATIONS', 'android.permission.WAKE_LOCK',
                         'com.google.android.c2dm.permission.RECEIVE'})
    if play:
        assert application_id == 'app.elysium.xijie', 'Play requires the release application ID.'
        expected.add('com.android.vending.BILLING')
    permissions = [c for c in manifest['children'] if c['tag'].startswith('uses-permission')]
    names = [c['attrs'].get('android:name') for c in permissions]
    assert len(names) == len(expected) and set(names) == expected, 'Packaged permission set changed: ' + repr(names)
    assert all('android:maxSdkVersion' not in c['attrs'] for c in permissions), 'Required permissions must not expire by SDK.'
    declared = [c for c in manifest['children'] if c['tag'].startswith('permission')]
    assert len(declared) == 1 and declared[0]['attrs'].get('android:name') == private_permission, 'Unexpected custom permission.'
    assert declared[0]['attrs'].get('android:protectionLevel') in (2, 'signature'), 'Receiver permission must remain signature-only.'
    queries = [c for c in manifest['children'] if c['tag'] == 'queries']
    assert len(queries) == 1 and any(c['tag'] == 'package' and c['attrs'].get('android:name') == 'com.tencent.mm' for c in queries[0]['children']), 'Missing scoped WeChat package query.'
    applications = [c for c in manifest['children'] if c['tag'] == 'application']
    assert len(applications) == 1, 'One application is required.'
    components = applications[0]['children']
    def named(tag, name):
        return [item for item in components if item['tag'] == tag and item['attrs'].get('android:name') == name]
    receivers = named('receiver', 'com.google.firebase.iid.FirebaseInstanceIdReceiver')
    services = named('service', 'app.elysium.figma.dev.ChatPushService')
    def actions(component):
        return [action['attrs'].get('android:name') for child in component['children']
                if child['tag'] == 'intent-filter' for action in child['children'] if action['tag'] == 'action']
    for action, expected_handlers in [('com.google.android.c2dm.intent.RECEIVE', receivers),
                                      ('com.google.firebase.MESSAGING_EVENT', services)]:
        handlers = [item for item in components if action in actions(item)]
        assert handlers == expected_handlers and all(actions(item) == [action] for item in handlers), 'Unexpected push intent handler.'
    assert not named('provider', 'com.google.firebase.provider.FirebaseInitProvider'), 'Push must be opt-in.'
    assert not named('service', 'com.google.firebase.messaging.FirebaseMessagingService'), 'Unexpected SDK fallback service.'
    if push:
        assert len(receivers) == 1 and receivers[0]['attrs'].get('android:exported') is True
        assert receivers[0]['attrs'].get('android:permission') == 'com.google.android.c2dm.permission.SEND'
        assert len(services) == 1 and services[0]['attrs'].get('android:exported') is False
        assert all(item['attrs'].get('android:enabled', True) is True for item in receivers + services), 'Push handler disabled.'
        for setting, value in [('firebase_messaging_auto_init_enabled', False),
                               ('firebase_messaging_notification_delegation_enabled', False),
                               ('firebase_data_collection_default_enabled', False),
                               ('firebase_analytics_collection_deactivated', True)]:
            fields = named('meta-data', setting)
            assert len(fields) == 1 and fields[0]['attrs'].get('android:value') is value, setting
    else:
        assert not receivers and not services, 'Unexpected push components in unconfigured build.'
    store = [c for c in applications[0]['children'] if c['tag'] == 'meta-data'
             and c['attrs'].get('android:name') == 'com.google.android.play.billingclient.version']
    billing = [c for c in applications[0]['children'] if c['tag'] in ('activity', 'activity-alias')
               and str(c['attrs'].get('android:name', '')).startswith('com.android.billingclient.')]
    if play:
        assert len(store) == 1 and store[0]['attrs'].get('android:value') == '9.1.0', 'Unexpected Play Billing version.'
        assert len(billing) == 2 and all(c['attrs'].get('android:exported') is False for c in billing), 'Billing activities must be private.'
    else:
        assert not store and not billing, 'Play components in a non-Play build.'
    callbacks = [c for c in applications[0]['children'] if c['tag'] in ('activity', 'activity-alias') and str(c['attrs'].get('android:name', '')).endswith('.wxapi.WXEntryActivity')]
    expected_callback = application_id + '.wxapi.WXEntryActivity'
    assert len(callbacks) == 1 and callbacks[0]['tag'] == 'activity' and callbacks[0]['attrs'].get('android:name') == expected_callback, 'Only this variant may declare its WeChat callback.'
    callback = callbacks[0]
    assert callback['attrs'].get('android:exported') is True, 'Official WeChat must be able to return to the exact callback.'
    assert not any(c['tag'] == 'intent-filter' for c in callback['children']), 'WeChat callback must not expose a general URI filter.'
    assert 'android:permission' not in callback['attrs'], 'Callback cannot depend on an unrelated caller permission.'
    return {'permissions': sorted(expected), 'wechatCallback': expected_callback,
            'wechatCallbackExported': True, 'otherVariantWechatCallbackDeclared': False,
            'pushNotificationsConfigured': push}


def reject_preview_models(names, defined):
    """Keep offline prototypes out of service builds, including AAB modules."""
    forbidden = (b'Lapp/elysium/figma/dev/LocalVoicePlugin;', b'Lapp/elysium/figma/dev/LocalSpeechPlugin;',
                 b'Lapp/elysium/figma/dev/LocalChatPlugin;', b'Ldev/ffmpegkit/llama/', b'Lcom/k2fsa/sherpa/')
    if any(name.startswith(forbidden) for name in defined):
        raise ValueError('Offline preview bridge or runtime found in this build.')
    if any('/assets/offline/' in '/' + name or name.endswith(('.onnx', '.gguf', '/libonnxruntime.so',
            '/libsherpa-onnx-jni.so', '/libllama.so', '/libllama_jni.so')) for name in names):
        raise ValueError('Offline preview asset or native library found in this build.')


FREE_RELEASE = 'ElynearRelease/free-v1'
BILLING_RELEASE = 'ElynearRelease/play-v1'


def verify_release_push(play, signed, push):
    assert not (play and signed and not push), 'Signed Play releases require FCM. Verify with --push or XIJIE_FIREBASE_CONFIG.'


def verify_release_market(market, play):
    assert market in ('global', 'mainland'), 'Unknown release market.'
    assert not play or market == 'global', 'Google Play Billing requires the global market.'


def release_google_audience(config, market, play, audience):
    """Both global releases use the Play return path. A bare market belongs to the internal build."""
    verify_release_market(market, play)
    expected = 'ElynearMarket/' + market
    if market == 'global':
        expected += ' ' + (BILLING_RELEASE if play else FREE_RELEASE)
    assert config['android'].get('appendUserAgent') == expected, 'Wrong release market or Play distribution marker.'
    if market == 'mainland':
        return ''
    assert isinstance(audience, str) and re.fullmatch(r'[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com', audience), 'Invalid main site Google Web Client ID.'
    return audience


def verify_release_web_profile(bundled, market, play):
    """The shared frontend must keep recognizing existing free clients when Billing ships."""
    verify_release_market(market, play)
    if market == 'global':
        js = bundled.replace(rb'\/', b'/')
        for marker in ([FREE_RELEASE, BILLING_RELEASE] if play else [FREE_RELEASE]):
            pattern = rb'(?<![\w.-])' + re.escape(marker.encode('ascii')) + rb'(?![\w.-])'
            assert re.search(pattern, js), 'The release frontend is missing ' + marker


def verify_google_picker(plugin, picker, audience):
    """Inspect the actual caller and account picker, not an unrelated string in a dependency."""
    assert 'GooglePicker;->available(' in plugin and 'GooglePicker;->show(' in plugin, 'Missing Google picker dispatch.'
    assert 'GetSignInWithGoogleOption$Builder;-><init>' in picker and '->setNonce(' in picker, 'Missing credential request.'
    pattern = r'const-string(?:/jumbo)?\s+[^\n]*"([0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com)"'
    for code in (plugin, picker):
        assert set(re.findall(pattern, code)) == ({audience} if audience else set()), 'Wrong native Google OAuth audience.'


def verify_no_advertising_id(data):
    """Fail the package audit if a dependency introduces a known ad ID client or permission."""
    for marker in (b'com.google.android.gms.permission.AD_ID',
                   b'android.permission.ACCESS_ADSERVICES_AD_ID',
                   b'com.google.android.gms.ads.identifier.AdvertisingIdClient',
                   b'com/google/android/gms/ads/identifier/AdvertisingIdClient',
                   b'androidx/ads/identifier/AdvertisingIdClient',
                   b'android/adservices/adid/AdIdManager',
                   b'androidx/privacysandbox/ads/adservices/adid/AdIdManager'):
        assert marker not in data, 'Advertising ID reference detected. Review the Play declaration before distribution.'


def verify_plugin_registration(activity, store, *, play, push, call_audio=True):
    """Inspect the packaged startup instructions, not just the set of defined classes."""
    def body(code, signature):
        methods = re.findall(r'^\.method [^\n]* ' + re.escape(signature) + r'\s*$(.*?)^\.end method',
                             code, re.MULTILINE | re.DOTALL)
        assert len(methods) == 1, 'Missing or duplicate DEX method: ' + signature
        return methods[0]

    def registrations(code):
        # Match the class and the register passed to registerPlugin in the same instruction pair.
        instructions = [line.strip() for line in code.splitlines() if line.strip() and not line.strip().startswith('.')]
        pairs = re.findall(
            r'^const-class ([vp]\d+), Lapp/elysium/figma/dev/(\w+Plugin);\n'
            r'invoke-virtual \{p0, \1\}, L(?:app/elysium/figma/dev/MainActivity|com/getcapacitor/BridgeActivity);'
            r'->registerPlugin\(Ljava/lang/Class;\)V$', '\n'.join(instructions), re.MULTILINE)
        return [plugin for _, plugin in pairs]

    startup = body(activity, 'onCreate(Landroid/os/Bundle;)V')
    before, call, _ = startup.partition('invoke-super {p0, p1}, Lcom/getcapacitor/BridgeActivity;->onCreate(Landroid/os/Bundle;)V')
    assert call, 'Missing Capacitor activity startup.'
    plugins = registrations(before)
    for name in ('WindowSurfacePlugin', 'NativeAuthPlugin', 'DataExportPlugin', 'ChatCapturePlugin',
                 'OfflineHomePlugin', 'OfflineCachePlugin'):
        assert plugins.count(name) == 1, 'Missing or duplicate startup registration: ' + name
    assert plugins.count('CallAudioPlugin') == int(call_audio), 'Audio bridge registration mismatch.'
    assert plugins.count('ChatPushPlugin') == int(push), 'Push bridge registration mismatch.'
    register = 'register(Lapp/elysium/figma/dev/MainActivity;)V'
    assert before.count('invoke-static {p0}, Lapp/elysium/figma/dev/StorePlugins;->' + register) == 1, 'Missing store registration call.'
    store_plugins = registrations(body(store, register))
    assert 'PlayCatalogPlugin' not in plugins and store_plugins == (['PlayCatalogPlugin'] if play else []), 'Play bridge registration mismatch.'
    return sorted(plugins + store_plugins)


def verify_auth_preparation(code):
    """The bridge must advertise and prepare handoffs under the same package rule."""
    methods = re.findall(r'^\.method [^\n]*\n.*?^\.end method', code, re.M | re.S)
    def select(name):
        matches = [method for method in methods if name in method.split('\n', 1)[0]]
        assert len(matches) == 1, 'Missing or duplicate native auth method: ' + name
        return matches[0]

    target = select(' hasReturnTarget()Z')
    names = re.findall(r'const-string(?:/jumbo)?\s+[vp]\d+,\s*"([^"\n]+)"', target)
    assert '->getPackageName()' in target and set(names) == {
        'app.elysium.figma.dev', 'app.elysium.xijie'}, 'Unexpected Android return destinations.'
    for operation in ('getCapabilities', 'prepare'):
        wrapper = select(' ' + operation + '(Lcom/getcapacitor/PluginCall;)V')
        # An unconditional early rejection can leave the entire implementation
        # in the APK and still prevent the first real sign-in from starting.
        before, call, _ = wrapper.partition('NativeAuthPlugin;->run(')
        assert call and '->reject(' not in before and 'return-void' not in before, 'Blocked native ' + operation
        handler = select(' lambda$' + operation + '$')
        assert '->hasReturnTarget()Z' in handler, 'Missing package check in ' + operation
        if operation == 'getCapabilities':
            assert '"hasReturnTarget"' in handler, 'Missing return capability.'
        else:
            assert 'NativeAuthState;->save(' in handler, 'Missing persistent authorization preparation.'


def verify_auth_dex(package, sdk, prefix='', application_id='app.elysium.figma.dev', play=False, offline_preview=False, push=False, google_audience=None, call_audio=True):
    assert not (push and offline_preview), 'Offline previews cannot register for push.'
    assert not any(name.lower().endswith('google-services.json') or 'firebase-adminsdk-' in name.lower()
                   for name in package.namelist()), 'Do not package source Firebase configuration or Admin credentials.'
    names = sorted(n for n in package.namelist() if n.startswith(prefix) and re.fullmatch(r'classes(?:(?:[2-9]|[1-9][0-9]+))?\.dex', n[len(prefix):]))
    assert names, 'Missing packaged DEX.'
    descriptors = [b'Lcom/tencent/mm/opensdk/openapi/WXAPIFactory;', b'Lcom/tencent/mm/opensdk/modelmsg/SendAuth$Req;',
                   b'Lcom/tencent/mm/opensdk/modelmsg/SendAuth$Resp;', b'Lapp/elysium/figma/dev/NativeAuthState;',
                   b'Lapp/elysium/figma/dev/WechatAuthActivity;', ('L' + application_id.replace('.', '/') + '/wxapi/WXEntryActivity;').encode()]
    descriptors.extend([b'Lapp/elysium/figma/dev/GooglePicker;', b'Landroidx/credentials/CredentialManager;',
                        b'Lcom/google/android/libraries/identity/googleid/GetSignInWithGoogleOption;'])
    descriptors.extend(('Lapp/elysium/figma/dev/' + name + ';').encode()
                       for name in ('OfflineHomeScope', 'OfflineCacheScope', 'OfflineCacheStore'))
    defined = set()
    for name in names:
        data = package.read(name)
        if application_id == 'app.elysium.xijie':
            verify_no_advertising_id(data)
        assert b'BEGIN PRIVATE KEY' not in data and b'BEGIN RSA PRIVATE KEY' not in data, 'Private key material in DEX.'
        assert len(data) >= 112 and data[:4] == b'dex\n', 'Invalid packaged DEX header.'
        strings, strings_offset = struct.unpack_from('<II', data, 0x38)
        types, types_offset = struct.unpack_from('<II', data, 0x40)
        classes, classes_offset = struct.unpack_from('<II', data, 0x60)
        assert strings_offset + 4 * strings <= len(data) and types_offset + 4 * types <= len(data) and classes_offset + 32 * classes <= len(data), 'Truncated DEX class tables.'
        for index in range(classes):
            type_index = struct.unpack_from('<I', data, classes_offset + 32 * index)[0]
            assert type_index < types, 'Invalid DEX class index.'
            string_index = struct.unpack_from('<I', data, types_offset + 4 * type_index)[0]
            assert string_index < strings, 'Invalid DEX type index.'
            offset = struct.unpack_from('<I', data, strings_offset + 4 * string_index)[0]
            _, start = _varint(data, offset)
            end = data.find(b'\0', start)
            assert end >= start, 'Truncated DEX descriptor.'
            defined.add(data[start:end])
    if not offline_preview:
        reject_preview_models(package.namelist(), defined)
    assert all(value in defined for value in descriptors), 'Official SDK/native private callback classes are not defined in DEX.'
    for cls in (b'Lapp/elysium/figma/dev/PlayCatalogPlugin;', b'Lapp/elysium/figma/dev/PlayLaunchPermit;',
                b'Lcom/android/billingclient/api/BillingClient;'):
        assert (cls in defined) == play, 'Play catalog SDK and native bridge must match the selected distribution.'
    # Other Google libraries can contain Firebase encoders even without messaging.
    for cls in (b'Lapp/elysium/figma/dev/ChatPushService;', b'Lapp/elysium/figma/dev/ChatPushState;',
                b'Lapp/elysium/figma/dev/ChatPushStore;', b'Lcom/google/firebase/messaging/FirebaseMessaging;',
                b'Lcom/google/firebase/messaging/FirebaseMessagingService;', b'Lcom/google/firebase/iid/FirebaseInstanceIdReceiver;'):
        assert (cls in defined) == push, 'FCM SDK and native receiver must match the selected distribution.'
    analyzer = Path(sdk) / 'cmdline-tools/latest/bin' / ('apkanalyzer.bat' if os.name == 'nt' else 'apkanalyzer')
    assert analyzer.is_file(), 'The installed Android SDK apkanalyzer is required for native capability verification.'
    with tempfile.TemporaryDirectory(prefix='xijie-native-dex-') as temp:
        # AAB DEX has a base/dex prefix; the official tool accepts a DEX-only APK container.
        target = Path(temp) / 'native-dex.apk'
        with zipfile.ZipFile(target, 'w') as archive:
            for name in names:
                archive.writestr(name[len(prefix):], package.read(name))
        def disassemble(name):
            result = subprocess.run([str(analyzer), 'dex', 'code', '--class', 'app.elysium.figma.dev.' + name,
                                     str(target)], capture_output=True)
            assert result.returncode == 0, 'Official apkanalyzer could not read ' + name
            return result.stdout.decode('utf-8', errors='strict').replace('\r\n', '\n')

        plugins = verify_plugin_registration(disassemble('MainActivity'), disassemble('StorePlugins'), play=play, push=push, call_audio=call_audio)
        for name in plugins:
            assert ('Lapp/elysium/figma/dev/' + name + ';').encode() in defined, 'Missing packaged plugin class: ' + name
        code = disassemble('NativeAuthPlugin')
        verify_auth_preparation(code)
        if google_audience is not None:
            verify_google_picker(code, disassemble('GooglePicker'), google_audience)
        if push:
            bridge = disassemble('ChatPushPlugin')
            for method in ('status', 'enable', 'bind', 'disable', 'clear', 'consume'):
                assert re.search(r'^\.method public ' + method + r'\(Lcom/getcapacitor/PluginCall;\)V$', bridge, re.M), 'Missing push bridge method: ' + method
            for marker in ('xijie:push-changed', 'installationId', 'tokenChanged', 'FirebaseMessaging;->getToken'):
                assert marker in bridge, 'Push bridge missing ' + marker
        if play:
            bridge = disassemble('PlayCatalogPlugin')
            for method in ('lookup', 'prepare', 'buy', 'owned'):
                assert re.search(r'^\.method public ' + method + r'\(Lcom/getcapacitor/PluginCall;\)V$', bridge, re.M), 'Missing Play bridge method: ' + method
            for marker in ('launchBillingFlow', 'setObfuscatedAccountId', 'queryPurchasesAsync', 'enablePendingPurchases', 'enableAutoServiceReconnection'):
                assert marker in bridge, 'Play bridge missing ' + marker
            assert 'consumeAsync' not in bridge and 'acknowledgePurchase' not in bridge, 'Only the server may acknowledge purchases.'
    assert re.search(r'^\.method public getCapabilities\(Lcom/getcapacitor/PluginCall;\)V$', code, re.M), 'Native capability method is missing.'
    methods = re.findall(r'^\.method[^\n]*getCapabilities[^\n]*\n.*?^\.end method', code, re.M | re.S)
    assert any(all(re.search(r'const-string(?:/jumbo)?\s+[^\n]*"' + value + '"', method) for value in ('apple', 'google', 'wechat', 'browserProviders', 'wechatNative', 'googleLink')) for method in methods), 'Native capability implementation must expose the browser providers and Google linking.'
    assert any('googleNative' in method for method in methods), 'Missing Android Google picker capability.'
    assert 'google_sdk' in code and '/v1/auth/native-google/' in code, 'Missing native Google sign-in transport.'
    for method in ('prepare', 'launch', 'getPending', 'resume', 'clear'):
        assert re.search(r'^\.method public ' + method + r'\(Lcom/getcapacitor/PluginCall;\)V$', code, re.M), 'Native auth method missing: ' + method
    return {'nativeAuthBridgeCompiled': True, 'startupPluginRegistrations': plugins, 'officialWechatSdkClassesCompiled': True,
            'advertisingIdMarkerScanDexCount': len(names) if application_id == 'app.elysium.xijie' else 'NOT_RUN',
            'nativeGoogleCapabilityCodeVerified': True, 'nativeWechatPrivateRecoveryCompiled': True,
            'realProviderAuthorization': 'NOT_RUN'}
