#!/usr/bin/env python3
"""Mac-only paired regression. Creates its own simulators and never selects a physical device."""
import argparse
import contextlib
import io
import json
import os
import platform
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
IOS = ROOT / 'mobile/ios'
PUBLIC = IOS / 'App/Generated/public'
ORIGIN = 'https://parity.elynear.invalid'
ANDROID = ROOT / 'mobile/android'
PACKAGE = 'app.elysium.figma.dev'


def output(*command, timeout=40, **kwargs):
    return subprocess.check_output(command, timeout=timeout, text=True, **kwargs).strip()


def check(label, *command, timeout=900, expect=(), **kwargs):
    print('Running', label, flush=True)
    path = report / (label + '.log')
    with path.open('w') as log:
        subprocess.run(command, timeout=timeout, check=True, stdout=log, stderr=subprocess.STDOUT,
                       text=True, **kwargs)
    if expect:
        text = path.read_text(errors='replace')
        for marker in expect:
            if marker not in text:
                raise RuntimeError(f'Missing check in {path.name}: {marker}')
    print('PASS', label, flush=True)


def host_checks(temp):
    check('shared', 'mobile/mac-play', 'test', expect=('# fail 0', '# skipped 0'))
    for suite, sources in {
        'NativeAuth': ['Auth/NativeAuthJournal', 'Auth/NativeAuthURLs'],
        'OfflineHomeIdentity': ['Capture/CaptureRecord', 'Platform/OfflineHomeIdentity'],
        'OfflineCache': ['Capture/CaptureRecord', 'Platform/OfflineHomeIdentity', 'Platform/OfflineCacheStore'],
        'ChatPushBinding': ['Capture/CaptureRecord', 'Push/ChatPushJournal'],
        'PostageReceipt': ['Capture/CaptureRecord', 'Store/PostageReceipt'],
    }.items():
        check(suite+'-compile', 'swiftc', *('App/App/'+name+'.swift' for name in sources),
              'tests/'+suite+'Tests.swift', '-o', temp/suite, cwd=IOS)
        check(suite, temp/suite)
    sources = sorted((ANDROID/'app/src').glob('*/java/app/elysium/figma/dev/Offline*Scope*.java'))
    check('Android-compile', 'javac', '--release', '17', '-d', temp, *sources)
    for test in ('OfflineCacheScopeTest', 'OfflineHomeScopeTest'):
        check(test, 'java', '-ea', '-cp', temp, PACKAGE+'.'+test)


def iphone_checks(sample):
    check('ios-debug', 'bash', 'mobile/ios/build.sh', 'simulator', ORIGIN)
    runtimes = json.loads(output('xcrun','simctl','list','runtimes','-j'))['runtimes']
    ios = [r for r in runtimes if r.get('isAvailable') and r['identifier'].startswith('com.apple.CoreSimulator.SimRuntime.iOS-')
           and int(r['version'].split('.')[0]) >= 17]
    runtime = max(ios, key=lambda r: tuple(map(int, r['version'].split('.'))))
    phones = [d for d in runtime['supportedDeviceTypes'] if d.get('productFamily') == 'iPhone']
    phone = next((d for d in phones if d['name'] in ('iPhone 17e', 'iPhone 16e', 'iPhone 15')), phones[0])
    device = output('xcrun','simctl','create','Elynear-check-'+uuid.uuid4().hex[:8],phone['identifier'],runtime['identifier'])
    uuid.UUID(device)
    try:
        check('ios-start', 'xcrun', 'simctl', 'bootstatus', device, '-b', timeout=300)
        app = IOS/'DerivedData/Build/Products/Debug-iphonesimulator/App.app'
        check('ios-install', 'xcrun', 'simctl', 'install', device, app, timeout=180)
        # Only the throwaway Simulator's container receives this read-only
        # directory. No real cookie, device token, or payment goes into it.
        container = Path(output('xcrun', 'simctl', 'get_app_container', device, 'app.elysium.xijie', 'data'))
        if device not in container.parts or not container.is_dir():
            raise RuntimeError('Not this run’s disposable Simulator')
        with (container/'Documents/paired-reads.json').open('xb') as fixture:
            fixture.write(sample)
        check('ios-tests','xcodebuild','-jobs','2','-project','App/App.xcodeproj','-scheme','App',
              '-derivedDataPath',IOS/'DerivedData','-configuration','Debug','-destination','platform=iOS Simulator,id='+device,
              '-disableAutomaticPackageResolution','-skipPackageUpdates','-parallel-testing-enabled','NO',
              'CODE_SIGNING_ALLOWED=YES','CODE_SIGN_IDENTITY=-','test',cwd=IOS,
              expect=('testPairedLoginAfterReload]\' passed', 'testStoreKitUnfinishedPurchaseDeliveryAndRefund]\' passed',
                      'Chat + Moments + Privacy + Wallet', 'Checked bundled media',
                      'Checked native export cancellation and session loss',
                      "testVisibleDocumentWithDelayedAsset]' passed",
                      'testWebKitDecodesImagesCanvasAndVideoWithoutNetwork]\' passed','** TEST SUCCEEDED **'))
        container = Path(output('xcrun', 'simctl', 'get_app_container', device, 'app.elysium.xijie', 'data'))
        if device not in container.parts:
            raise RuntimeError('Unexpected simulator container')
        shutil.copyfile(container/'Documents/paired-call.png', report/'ios-call-ready.png')
    finally:
        try:
            subprocess.run(['xcrun','simctl','shutdown',device],timeout=90,check=False)
        finally:
            subprocess.run(['xcrun','simctl','delete',device],timeout=90,check=True)


@contextlib.contextmanager
def login_server(sample):
    # Only serve this build's public assets. The test script never enters a shipping app.
    script = (IOS/'App/SimulatorTests/PairedEntry.js').read_bytes()
    returning = threading.Event()
    template = (PUBLIC/'index.html').read_bytes()
    def entry(prelude):
        return template.replace(b'<head>', b'<head><script>'+prelude+script+b'</script>', 1)
    login = entry(b'')
    inbox = entry(b'window.__pairedReads='+sample+b';')

    class Handler(SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=PUBLIC, **kwargs)

        def log_message(self, *args):
            pass

        def send_head(self):
            if self.headers.get('Host') != '127.0.0.1:'+str(self.server.server_port):
                self.send_error(403)
                return None
            if self.command == 'GET' and self.path == '/':
                html = inbox if returning.is_set() else login
                self.send_response(200)
                self.send_header('Cache-Control', 'no-store')
                self.send_header('Content-Type','text/html; charset=utf-8')
                self.send_header('Content-Length',str(len(html)))
                self.end_headers()
                self.wfile.write(html)
                return None
            file = Path(self.translate_path(urlsplit(self.path).path)).resolve()
            if not file.is_relative_to(PUBLIC) or not file.is_file():
                self.send_error(404)
                return None
            return super().send_head()
    with ThreadingHTTPServer(('127.0.0.1',0),Handler) as server:
        thread = threading.Thread(target=server.serve_forever,daemon=True)
        thread.start()
        try:
            yield str(server.server_port), returning
        finally:
            server.shutdown()
            thread.join()


def free_port_pair():
    for port in range(5680, 5553, -2):
        with socket.socket() as a, socket.socket() as b:
            try:
                a.bind(('127.0.0.1',port))
                b.bind(('127.0.0.1',port+1))
                return str(port)
            except OSError:
                continue
    raise RuntimeError('No available emulator port')

def capture_call(adb):
    # A slow software compositor can still show the previous screen after
    # the DOM has settled. Require both flanks of the blue Connect control
    # at the measured location before saving any device evidence.
    from PIL import Image
    log = (report/'avd-returning.log').read_text()
    bounds = next(line.removeprefix('Connect bounds ') for line in log.splitlines()
                  if line.startswith('Connect bounds '))
    left, right, mid = json.loads(bounds)
    if not 0 < left < right < 1 or not 0 < mid < 1:
        raise RuntimeError('Invalid confirmation button bounds')
    previous = False
    deadline = time.monotonic() + 28
    while time.monotonic() < deadline:
        png = subprocess.check_output([*adb, 'exec-out', 'screencap', '-p'], timeout=15)
        with Image.open(io.BytesIO(png)) as frame:
            def blue(fraction, y):
                x = left + fraction * (right - left)
                r, g, b = frame.getpixel((int(x * frame.width), int(y * frame.height)))[:3]
                return b > 140 and b - max(r, g) > 48
            # Allow a small difference in how system insets map to the display.
            visible = any(0 < y < 1 and all(blue(x, y) for x in (.13, .2, .8, .87))
                          for y in (mid, mid-.01, mid+.01, mid-.02, mid+.02))
            if visible and previous:
                (report/'and-call-ready.png').write_bytes(png)
                return
            previous = visible
        time.sleep(.45)
    raise RuntimeError('Emulator did not display the confirmation view')


def android_checks(temp, sdk, web_port, returning):
    build_home = temp/'android-home'
    avds, assets = temp/'avds', temp/'assets'
    for folder in (build_home, avds, assets/'public'):
        folder.mkdir(parents=True)
    (assets/'capacitor.config.json').write_text(json.dumps({
        'appId':PACKAGE, 'appName':'Elynear', 'webDir':'public', 'loggingBehavior':'none',
        'server':{'url':'http://127.0.0.1:'+web_port, 'cleartext':True},
        'android':{'allowMixedContent':False, 'webContentsDebuggingEnabled':True,
                   'appendUserAgent':'ElynearMarket/global'}, 'includePlugins':[]}))
    (assets/'public/index.html').write_text('<!doctype html><title>Elynear</title>')
    shutil.copy(ANDROID/'app/src/main/assets/capacitor.plugins.json', assets)
    env = dict(os.environ, ANDROID_USER_HOME=str(build_home), ANDROID_AVD_HOME=str(avds))
    check('android-debug',ANDROID/'gradlew','-p',ANDROID,'--no-daemon','--offline','--max-workers=2',
          '-PxijieDebugAssetsDir='+str(assets),':app:assembleDebug',env=env)
    env.update(ANDROID_HOME=str(sdk), ANDROID_SDK_ROOT=str(sdk))
    name = 'pair'+uuid.uuid4().hex[:10]
    abi = 'arm64-v8a' if platform.machine() == 'arm64' else 'x86_64'
    image = 'system-images;android-35;default;'+abi
    # Pass the SDK path as one JVM argument. The stock shell launcher splits paths
    # containing spaces, including the standard macOS Application Support folder.
    tools = sdk/'cmdline-tools/latest'
    check('avd','java','-Dcom.android.sdkmanager.toolsdir='+str(tools),'-classpath',
          tools/'lib/avdmanager-classpath.jar','com.android.sdklib.tool.AvdManagerCli',
          'create','avd','-n',name,'-k',image,
          '-d','pixel_6',input='no\n',env=env,timeout=120)
    port = free_port_pair()
    adb = [str(Path(os.environ['ANDROID_HOME'])/'platform-tools/adb'),'-s','emulator-'+port]
    with (report/'emulator.log').open('w') as log:
        process = subprocess.Popen([sdk/'emulator/emulator','-avd',name,'-port',port,
            '-no-window','-no-audio','-no-boot-anim','-no-snapshot','-no-metrics','-gpu','swiftshader',
            '-cores','2','-memory','2048','-camera-back','none','-camera-front','none'],
            env=env,stdout=log,stderr=subprocess.STDOUT)
        owned = False
        try:
            check('avd-ready',*adb,'wait-for-device',timeout=180)
            if (process.poll() is not None or output(*adb,'emu','avd','name').splitlines()[0] != name or
                    output(*adb,'shell','getprop','ro.kernel.qemu') != '1'):
                raise RuntimeError('Could not identify this run’s disposable AVD')
            owned = True
            deadline = time.monotonic()+210
            while output(*adb,'shell','getprop','sys.boot_completed') != '1':
                if process.poll() is not None or time.monotonic() >= deadline:
                    raise RuntimeError('Emulator failed to boot')
                time.sleep(1)
            apk = ANDROID/'app/build/outputs/apk/debug/app-debug.apk'
            check('avd-install',*adb,'install',apk,expect=('Success',))
            check('avd-loopback',*adb,'reverse','tcp:'+web_port,'tcp:'+web_port)
            for mode, expected in [('entry', 'Google + Apple'), ('returning', 'Call preview')]:
                if mode == 'returning':
                    check('avd-stop',*adb,'shell','am','force-stop',PACKAGE)
                    returning.set()
                check('avd-launch-'+mode,*adb,'shell','am','start','-W','-n',PACKAGE+'/.MainActivity',expect=('Status: ok',))
                pid = str(int(output(*adb,'shell','pidof',PACKAGE)))
                debug_port = str(int(output(*adb,'forward','tcp:0','localabstract:webview_devtools_remote_'+pid)))
                try:
                    check('avd-'+mode,'node','mobile/tests/check-android-entry.mjs',debug_port,web_port,mode,
                          timeout=120,expect=(expected,))
                    if mode == 'returning':
                        capture_call(adb)
                        check('avd-finish','node','mobile/tests/check-android-entry.mjs',debug_port,web_port,'finish',
                              timeout=120,expect=('Chat + Moments + Privacy + Wallet',))
                finally:
                    check('avd-remove-forward-'+mode,*adb,'forward','--remove','tcp:'+debug_port)
            check('avd-remove-reverse',*adb,'reverse','--remove','tcp:'+web_port)
        finally:
            if process.poll() is None:
                if owned:
                    try:
                        subprocess.run([*adb,'emu','kill'],timeout=30,stdout=log,stderr=log)
                    except subprocess.TimeoutExpired:
                        process.terminate()
                else:
                    process.terminate()
                try:
                    process.wait(timeout=50)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=20)


def web_checks(extended):
    visual = ROOT/'frontend/test/visual'
    for name, script, args in (
        ('offline',IOS/'tests/verify_offline_entry.py',[]),
        ('login',visual/'verify_login_channels.py',[PUBLIC]),
        ('account',visual/'verify_account_access.py',[PUBLIC]),
        ('chat',visual/'verify_chat_recovery.py',[PUBLIC]),
        ('moments',visual/'verify_moments_preview.py',[PUBLIC]),
        ('calls',visual/'verify_call_interests.py',[PUBLIC]),
        ('push-android',visual/'verify_chat_push.py',[PUBLIC]),
        ('push-ios',visual/'verify_chat_push.py',[PUBLIC,'--ios']),
        ('purchase-ios',visual/'verify_app_store.py',[]),
        ('purchase-android',visual/'verify_play_checkout.py',[]),
    ):
        check(name,sys.executable,'-B',script,*args,timeout=400)
    if extended:
        # Separate directories and accounts for each group. All run on the
        # generated service UI, independently of physical devices and stores.
        check('launch-motion', sys.executable, '-B', visual/'verify_launch_motion.py', PUBLIC, PUBLIC, timeout=400)
        for name in (
            'account_deletion', 'content_reports', 'people_recovery', 'google_account',
            'login_policy', 'guest_transfer', 'governance', 'session_drafts',
            'person_photo_preview', 'gift_inbox', 'letter_journey', 'important_days',
            'echo_source', 'gift_journey', 'memory_bookmarks', 'post_upload_recovery',
            'reply_rhythm', 'seek_recovery', 'entry_recovery', 'first_signin',
            'connection_recovery', 'session_recovery', 'offline_startup', 'auth',
            'auth_brand', 'play_entry', 'scenic', 'shared_wings',
            'sunset_invitation',
        ):
            check(name, sys.executable, '-B', visual/('verify_'+name+'.py'), PUBLIC, timeout=600)


if __name__ == '__main__':
    os.chdir(ROOT)
    os.umask(0o077)
    home = Path.home()/'Library/Application Support/Elynear'
    private_sdk = home/'Toolchains/AndroidEmulator'
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--emulator-sdk', type=Path, default=private_sdk if private_sdk.is_dir() else os.environ.get('ANDROID_HOME'))
    parser.add_argument('--extended', action='store_true', help='Include longer service-mode UI regressions')
    args = parser.parse_args()
    if sys.platform != 'darwin' or not args.emulator_sdk or not os.environ.get('ANDROID_HOME'):
        parser.error('Run on macOS via mobile/mac-play run python3 -B mobile/verify_pair.py')
    if not __debug__:
        parser.error('Python assertions must be enabled')
    for key in list(os.environ):
        if key.startswith(('XIJIE_', 'APNS_', 'FCM_', 'GIFTS_')) or key in ('ANDROID_SERIAL','PYTHONOPTIMIZE'):
            del os.environ[key]
    browsers = home/'Toolchains/PairBrowsers'
    if browsers.is_dir():
        os.environ.setdefault('PLAYWRIGHT_BROWSERS_PATH', str(browsers))
    xcode = Path('/Applications/Xcode.app/Contents/Developer')
    if xcode.is_dir() and 'DEVELOPER_DIR' not in os.environ and output('xcode-select', '-p').endswith('/CommandLineTools'):
        os.environ['DEVELOPER_DIR'] = str(xcode)
    root = home/'Verification'
    root.mkdir(parents=True,exist_ok=True)
    report = Path(tempfile.mkdtemp(prefix='pair-', dir=root))
    print('Local logs at', report, flush=True)
    with tempfile.TemporaryDirectory(prefix='elynear-') as directory:
        temp = Path(directory)
        host_checks(temp)
        sys.path.insert(0, str(ROOT/'frontend/test/visual'))
        from paired_sample import paired_sample
        sample = json.dumps(paired_sample(), ensure_ascii=True).replace('<', r'\u003c').encode()
        iphone_checks(sample)
        with login_server(sample) as (port, returning):
            android_checks(temp,args.emulator_sdk.resolve(),port,returning)
        web_checks(args.extended)
    print('PASS paired local checks. Release, devices and live services remain untested.')
