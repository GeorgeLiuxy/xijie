"""Inspect a locally built production package without installation or network access."""
from pathlib import Path
import argparse,hashlib,json,os,re,subprocess,zipfile
from urllib.parse import urlsplit
from service_entry import verify_entry, verify_service_client, verify_staged_web
from release_artifacts import save_verified_pair
from native_auth_package_checks import (aapt_manifest, protobuf_manifest, release_google_audience, verify_app_labels,
                                       android_web_assets, native_library_inventory, bundle_page_size,
                                       verify_auth_manifest, verify_auth_dex, verify_release_market, verify_release_push, verify_release_web_profile)

parser=argparse.ArgumentParser()
parser.add_argument('apk',type=Path)
parser.add_argument('--origin',required=True)
parser.add_argument('--signed',action='store_true')
parser.add_argument('--upload-cert-sha256',help='Compare the local signer to the expected upload certificate, not the Play distribution certificate.')
parser.add_argument('--market',choices=['global','mainland'],default='global')
parser.add_argument('--play',action='store_true',help='Expect the Play billing release variant.')
parser.add_argument('--push',action='store_true',help='Require Firebase Messaging (also selected by XIJIE_FIREBASE_CONFIG).')
parser.add_argument('--version-code',type=int)
parser.add_argument('--version-name')
parser.add_argument('--aab',type=Path)
parser.add_argument('--web-root', type=Path, help='Compare the staged Vite output with the packaged frontend.')
parser.add_argument('--save-artifacts', action='store_true', help='Copy the pair to mobile/artifacts only after verification.')
args=parser.parse_args()
if args.save_artifacts and not (args.aab and args.web_root and args.version_code and args.version_name):
 parser.error('--save-artifacts requires --aab, --web-root and an explicit version code and name.')
push=args.push or bool(os.environ.get('XIJIE_FIREBASE_CONFIG', '').strip())
if not __debug__:
 parser.error('Release verification must run with Python assertions enabled.')
try:
 verify_release_market(args.market,args.play)
 verify_release_push(args.play,args.signed,push)
except AssertionError as error:
 parser.error(str(error))
origin=urlsplit(args.origin)
if (origin.scheme!='https' or not origin.hostname or origin.username is not None
    or origin.path not in ('','/') or origin.query or origin.fragment):
 parser.error('Expected a first-party HTTPS origin without a path or credentials.')
base=Path(__file__).resolve().parent
expected_signer=args.upload_cert_sha256.replace(':','').lower() if args.upload_cert_sha256 is not None else None
if expected_signer is not None and (not args.signed or not re.fullmatch(r'[0-9a-f]{64}',expected_signer)):
 parser.error('An expected upload certificate requires --signed and a SHA-256 fingerprint.')
if args.signed:
 check=subprocess.run(['node',str(base.parent/'deploy/production/android-links.mjs'),'origin',args.origin],capture_output=True,text=True)
 if check.returncode or check.stdout.strip()!=args.origin.rstrip('/'):
  parser.error('Signed releases require the canonical public HTTPS origin used for App Links.')
sdk=Path(os.environ.get('ANDROID_HOME') or os.environ.get('ANDROID_SDK_ROOT') or Path(os.environ['LOCALAPPDATA'])/'Android'/'Sdk')
def tool(name, suffix='.exe'):
 return name+suffix if os.name=='nt' else name
aapt=sdk/'build-tools/36.0.0'/tool('aapt2')
def run(*cmd):
 p=subprocess.run([str(x) for x in cmd],capture_output=True);text=p.stdout.decode('utf-8',errors='replace')+p.stderr.decode('utf-8',errors='replace')
 if p.returncode:raise RuntimeError(text)
 return text.replace('\r\n','\n')
def verify_release_manifest(tree):
 attrs=tree['attrs']
 version_code=attrs.get('android:versionCode')
 version_name=attrs.get('android:versionName')
 assert isinstance(version_code,int) and version_code>0, 'Invalid versionCode.'
 assert isinstance(version_name,str) and version_name.strip(), 'Missing versionName.'
 if args.version_code is not None:assert version_code==args.version_code, 'Wrong versionCode.'
 if args.version_name is not None:assert version_name==args.version_name, 'Wrong versionName.'
 sdk_nodes=[node['attrs'] for node in tree['children'] if node['tag']=='uses-sdk']
 assert len(sdk_nodes)==1, 'Expected one uses-sdk declaration.'
 sdk_info=sdk_nodes[0]
 assert sdk_info.get('android:minSdkVersion')==24 and sdk_info.get('android:targetSdkVersion')==36, 'SDK contract changed.'
 application=next(node for node in tree['children'] if node['tag']=='application')
 assert application['attrs'].get('android:debuggable',False) is False, 'Release must disable debugging.'
 assert application['attrs'].get('android:allowBackup') is False, 'Release must disable application backup.'
 main=[node for node in application['children'] if node['tag']=='activity' and node['attrs'].get('android:name')=='app.elysium.figma.dev.MainActivity']
 assert len(main)==1 and main[0]['attrs'].get('android:exported') is True, 'Missing exported main activity.'
 filters=[node for node in main[0]['children'] if node['tag']=='intent-filter' and node['attrs'].get('android:autoVerify') is True]
 assert len(filters)==1, 'Missing or ambiguous verified-link intent filter.'
 intent=filters[0]['children']
 assert [node['attrs'] for node in intent if node['tag']=='data']==[{
    'android:scheme':'https','android:host':origin.hostname,'android:path':'/native-auth/complete'
 }], 'Native sign-in return URL must match the release service.'
 assert any(node['tag']=='action' and node['attrs'].get('android:name')=='android.intent.action.VIEW' for node in intent)
 assert {node['attrs'].get('android:name') for node in intent if node['tag']=='category'}=={
    'android.intent.category.DEFAULT','android.intent.category.BROWSABLE'
 }, 'Sign-in link must be reachable from the browser.'
 return {'versionCode':version_code,'versionName':version_name,'minSdk':24,'targetSdk':36,'nativeAppLinkHost':origin.hostname}
def verify_launcher_icons(resources,tree):
 # AAPT optimizes resource paths in release packages. Resolve the actual IDs
 # from the installed application rather than guessing a res/ filename.
 app=next(node['attrs'] for node in tree['children'] if node['tag']=='application')
 mono=re.search(r'resource (0x\w+) drawable/elynear_mono\b',resources)
 assert mono, 'Missing monochrome launcher artwork.'
 for attr,name in [('icon','ic_launcher'),('roundIcon','ic_launcher_round')]:
  item=re.search(r'resource (0x\w+) mipmap/'+name+r'\n((?:[ \t]+\([^\n]+\n)+)',resources)
  assert item and app.get('android:'+attr)=='@'+item[1], 'Missing launcher reference for '+attr
  assert all('('+density+') (file)' in item[2] for density in ('mdpi','hdpi','xhdpi','xxhdpi','xxxhdpi'))
  assert '(anydpi-v26) (file)' in item[2], 'Missing adaptive launcher icon.'
  themed=re.search(r'\(anydpi-v33\) \(file\) (\S+) type=XML',item[2])
  assert themed, 'Missing themed launcher icon.'
  xml=run(aapt,'dump','xmltree',args.apk,'--file',themed[1])
  assert re.search(r'E: monochrome [^\n]+\n\s*A: [^\n]+=@'+mono[1]+r'\b',xml), 'Wrong themed launcher reference.'
def camera_query_declared(xmltree):
 elements=[]
 for line in xmltree.splitlines():
  element=re.match(r'^(\s*)E: (\S+)',line)
  if element:
   indent,name=len(element.group(1)),element.group(2)
   while elements and elements[-1][0]>=indent:elements.pop()
   elements.append((indent,name))
  elif 'android.media.action.IMAGE_CAPTURE' in line:
   if [name for _,name in elements][-3:]==['queries','intent','action']:return True
 return False
run(aapt.with_name(tool('zipalign')),'-c','-P','16','4',args.apk)
badging=run(aapt,'dump','badging',args.apk)
assert "package: name='app.elysium.xijie'" in badging
assert 'application-debuggable' not in badging
app_label=verify_app_labels(badging,args.market)
manifest=run(aapt,'dump','xmltree',args.apk,'--file','AndroidManifest.xml')
apk_tree=aapt_manifest(manifest)
auth_manifest=verify_auth_manifest(apk_tree,'app.elysium.xijie',play=args.play,push=push)
release_info=verify_release_manifest(apk_tree)
assert 'android.permission.ACCESS_NETWORK_STATE' in manifest, 'WebView offline recovery needs network state.'
assert 'android.permission.RECORD_AUDIO' in manifest
assert 'android.permission.MODIFY_AUDIO_SETTINGS' in manifest, 'Capacitor audio capture also requires MODIFY_AUDIO_SETTINGS.'
assert camera_query_declared(manifest), 'The external camera intent must be visible inside manifest queries.'
assert 'android.permission.CAMERA' not in manifest, 'External capture must not add direct camera permission.'
assert 'android.permission.QUERY_ALL_PACKAGES' not in manifest, 'Camera discovery must use a scoped intent query.'
resources=run(aapt,'dump','resources',args.apk)
verify_launcher_icons(resources,apk_tree)
network_file=re.search(r'xml/network_security_config\s+\(\) \(file\) (\S+) type=XML',resources)
assert network_file, 'Actual network resource must be present after release resource optimization'
network=run(aapt,'dump','xmltree',args.apk,'--file',network_file.group(1))
assert '127.0.0.1' not in network and 'cleartextTrafficPermitted' in network and 'false' in network
with zipfile.ZipFile(args.apk) as apk:
 libraries=native_library_inventory(apk)
 config=json.loads(apk.read('assets/capacitor.config.json').decode('utf-8-sig'))
 assert config['appId']=='app.elysium.xijie' and config['server']['url']==args.origin.rstrip('/')
 assert config['appName']==app_label
 audience=release_google_audience(config,args.market,args.play,json.loads((base/'android/internal-version.json').read_text(encoding='utf-8-sig'))['googleWebClientId'])
 assert config['android']['webContentsDebuggingEnabled'] is False and config['android']['allowMixedContent'] is False
 assert config['server']['errorPath']=='release-offline.html'
 assert 'assets/public/release-offline.html' in apk.namelist()
 offline=apk.read('assets/public/release-offline.html').decode('utf-8-sig')
 assert f'href="{args.origin.rstrip("/")}/"' in offline and '{{APP_HOME}}' not in offline, 'Offline retry must return to the release service.'
 web_assets=android_web_assets(apk)
 public={key.removeprefix('public/'):value for key,value in web_assets.items() if key.startswith('public/')}
 profile=verify_entry(apk.read('assets/public/index.html'),'service',args.market,public)
 if args.web_root:
  checked_assets=verify_staged_web(args.web_root,public)
 assert len([name for name in apk.namelist() if name.startswith('assets/public/assets/') and name.endswith('.js')])>0
 assert b'USB' not in apk.read('assets/public/index.html')
 if not args.signed:
  assert not any(re.fullmatch(r'META-INF/[^/]+\.(?:RSA|DSA|EC)',name,re.I) for name in apk.namelist()), 'Unexpected APK JAR signature.'
  # APK v2+ signers are stored immediately before the ZIP central directory.
  apk.fp.seek(apk.start_dir-16)
  assert apk.fp.read(16)!=b'APK Sig Block 42', 'Unexpected APK signing block.'
 bundled=b''.join(apk.read(name) for name in apk.namelist() if name.startswith('assets/public/assets/') and name.endswith('.js'))
 assert b'BEGIN PRIVATE KEY' not in bundled and b'BEGIN RSA PRIVATE KEY' not in bundled, 'Private key material in web assets.'
 verify_release_web_profile(bundled,args.market,args.play)
 if audience:
  assert all(marker in bundled for marker in (b'google_sdk',b'nativeSdkEnabled',b'googleNative')), 'Missing native Google sign-in client.'
 if push:
  assert b'ChatPush' in bundled and b'/v1/conversations/push' in bundled, 'Missing push client.'
 verify_service_client(bundled)
 assert b'OfflineCache' in bundled and b'data-offline-thread' in bundled, 'Missing Android offline conversation client.'
 if args.play:
  assert all(marker in bundled for marker in [b'/v1/play/products', b'PlayCatalog', b'preparePurchase', b'launchId', b'elynearPlayChanged', b'obfuscatedAccountId', b'purchaseToken', b'GOOGLE_PLAY_ACCOUNT_MISMATCH']), 'Play checkout or recovery client is missing.'
 assert b'xijie.voice.v1' in bundled and b'xijie-voice-capture' in bundled
 assert b'xijie.album.review.' in bundled and b'REVIEW_RESULT_UNKNOWN' in bundled
 assert any(b'NativeAuthPlugin' in apk.read(name) and b'AndroidKeyStore' in apk.read(name) for name in apk.namelist() if name.endswith('.dex'))
 native_capture=b''.join(apk.read(name) for name in apk.namelist() if name.endswith('.dex'))
 assert all(value in native_capture for value in [b'Lapp/elysium/figma/dev/ChatCapturePlugin;',b'reconcileOwner',b'CAPTURE_VERSION_CONFLICT',b'xijie-chat-capture']), 'APK is missing native camera recovery.'
 assert b'xijie.chat-capture.v1' in bundled and b'ChatCapture' in bundled, 'APK is missing the camera recovery client.'
 # Preserve checks of existing Play deliveries through 1.0.6.
 archived_107=(release_info['versionCode']==20261231 and hashlib.sha256(args.apk.read_bytes()).hexdigest()
              == '091b527e11cb785b97e51c5c1e0f47b5a526a296acf6c3fc097cf4a5294bbffa')
 call_audio=not (args.play and (release_info['versionCode'] <= 20261230 or archived_107) and b'CallAudio' not in bundled)
 if call_audio:
  assert b'CallAudio' in bundled and b'xijie:call-audio' in bundled, 'Missing call routing client.'
  assert b'openPermissionSettings' in bundled and b'openPermissionSettings' in native_capture, 'Missing app settings handoff.'
 auth_dex=verify_auth_dex(apk,sdk,application_id='app.elysium.xijie',play=args.play,push=push,google_audience=audience,call_audio=call_audio)
gradle=(Path(__file__).resolve().parent/'android/app/build.gradle').read_text(encoding='utf-8')
assert "implementation 'com.tencent.mm.opensdk:wechat-sdk-android:6.8.40'" in gradle,'The official SDK dependency must remain pinned.'
if args.signed:
 signature=run(aapt.with_name(tool('apksigner','.bat')),'verify','--verbose','--print-certs',args.apk)
 assert 'Verifies' in signature
 assert not re.search(r'^Signer #\d+ certificate DN: .*CN=Android Debug\b',signature,re.M|re.I), 'Debug certificates cannot sign an upload.'
 certs=re.findall(r'^Signer #\d+ certificate SHA-256 digest: ([\da-fA-F]{64})\s*$',signature,re.M)
 assert len(certs)==1, 'Expected a single APK signing identity.'
 if expected_signer is not None:assert certs[0].lower()==expected_signer, 'Unexpected upload signer.'
report={'result':'PASS','apk':str(args.apk.resolve()),'sha256':hashlib.sha256(args.apk.read_bytes()).hexdigest(),'package':'app.elysium.xijie','debuggable':False,'origin':args.origin,'bundledFrontend':'service build','nativeAuthBridgeCompiled':True,'nativeAppLinkDeclared':True,'nativeAppLinkVerified':False,'microphonePermissionDeclared':True,'audioSettingsPermissionDeclared':True,'cameraCaptureQueryDeclared':True,'directCameraPermissionDeclared':False,'realtimeWebAudioClientBundled':True,'sharedGoalReviewClientBundled':True,'microphoneDeviceVerified':False,'signatureVerified':args.signed,'deviceUserPaths':'NOT_RUN','realServiceReachability':'NOT_RUN','paymentAndSms':'NOT_RUN'}
report['nativeChatCaptureBridgeCompiled']=True
report['entryProfile']=profile
report['authMode']='service'
report['stagedAssetCount']=checked_assets if args.web_root else 'NOT_RUN'
report['playBuildMissingCapabilities']=['FCM'] if args.play and not push else []
report['deviceLoginVerified']='NOT_RUN'
report['nativeChatCaptureClientBundled']=True
report.update(auth_manifest);report.update(auth_dex)
report.update(release_info)
report.update({'market':args.market,'label':app_label,'userAgentSuffix':config['android']['appendUserAgent'],
               'googleWebClientIdConfigured':bool(audience),'googleAudienceChecked':True,
               'apkZipAlignmentChecked':True,'native16KbDeviceTest':'NOT_RUN',
               'nativeLibraries':sorted(libraries),
               'elf16KbChecked64Bit':[name for name in sorted(libraries) if '64' in name.split('/')[1]],
               'billingEnabled':args.play,
               'expectedUploadCertificateMatched':True if expected_signer is not None else 'NOT_RUN'})
report.update({'playVariant':args.play,'offlineRetryDeclared':True,'adaptiveAndMonochromeIcons':True})
if args.signed:report['signingCertificateSha256']=certs[0]
report['wechatSdkDeclaredVersion']='6.8.40'
report['networkStatePermissionDeclared']=True
report['variantPermissionsVerified']=True
if args.aab:
 with zipfile.ZipFile(args.aab) as bundle:
  assert native_library_inventory(bundle,bundle=True)==libraries, 'Native libraries differ between bundle and APK.'
  report['apkAabNativeLibrariesMatched']=True
  if libraries:report['bundlePageAlignmentBytes']=bundle_page_size(bundle.read('BundleConfig.pb'))
  names=bundle.namelist();config=json.loads(bundle.read('base/assets/capacitor.config.json').decode('utf-8-sig'))
  assert config['appName']==app_label
  assert config['appId']=='app.elysium.xijie' and config['server']['url']==args.origin.rstrip('/')
  assert config['android']['webContentsDebuggingEnabled'] is False and config['android']['allowMixedContent'] is False
  assert android_web_assets(bundle,bundle=True)==web_assets, 'AAB and APK contain different frontend or host assets.'
  bundled=b''.join(bundle.read(name) for name in names if name.startswith('base/assets/public/assets/') and name.endswith('.js'))
  assert all(value in bundled for value in [b'xijie.voice.v1',b'xijie-voice-capture',b'xijie.album.review.',b'REVIEW_RESULT_UNKNOWN'])
  assert any(b'NativeAuthPlugin' in bundle.read(name) and b'AndroidKeyStore' in bundle.read(name) for name in names if name.endswith('.dex'))
  native_capture=b''.join(bundle.read(name) for name in names if name.endswith('.dex'))
  assert all(value in native_capture for value in [b'Lapp/elysium/figma/dev/ChatCapturePlugin;',b'reconcileOwner',b'CAPTURE_VERSION_CONFLICT',b'xijie-chat-capture']), 'AAB is missing native camera recovery.'
  assert b'xijie.chat-capture.v1' in bundled and b'ChatCapture' in bundled, 'AAB is missing the camera recovery client.'
  manifest=bundle.read('base/manifest/AndroidManifest.xml');assert b'android.permission.RECORD_AUDIO' in manifest and b'/native-auth/complete' in manifest
  if call_audio:
   assert all(token in bundled for token in [b'CallAudio',b'xijie:call-audio',b'openPermissionSettings']) and b'openPermissionSettings' in native_capture, 'AAB settings or audio bridge missing.'
  bundle_tree=protobuf_manifest(manifest)
  bundle_auth_manifest=verify_auth_manifest(bundle_tree,'app.elysium.xijie',play=args.play,push=push)
  assert verify_release_manifest(bundle_tree)==release_info, 'APK/AAB release identities differ.'
  bundle_auth_dex=verify_auth_dex(bundle,sdk,prefix='base/dex/',application_id='app.elysium.xijie',play=args.play,push=push,google_audience=audience,call_audio=call_audio)
  assert bundle_auth_manifest==auth_manifest,'APK and AAB authentication manifest policy must agree.'
  assert b'android.permission.MODIFY_AUDIO_SETTINGS' in manifest, 'AAB must also declare Capacitor audio settings permission.'
  assert b'android.permission.ACCESS_NETWORK_STATE' in manifest, 'AAB must support WebView offline recovery.'
  assert b'queries' in manifest and b'android.media.action.IMAGE_CAPTURE' in manifest, 'AAB must retain the external camera visibility query.'
  assert b'android.permission.CAMERA' not in manifest
  assert b'android.permission.QUERY_ALL_PACKAGES' not in manifest
  signing_certificates=any(name.upper().startswith('META-INF/') and name.lower().endswith(('.rsa','.dsa','.ec')) for name in names)
  assert args.signed==signing_certificates, 'AAB signing state does not match the requested build.'
 if args.signed:
  java=Path(os.environ['JAVA_HOME'])/'bin'/tool('java') if os.environ.get('JAVA_HOME') else 'java'
  run(java,base/'android/VerifyBundleSignature.java',args.aab,certs[0])
 report.update({'aabSignatureVerified':args.signed,'apkAabWebAssetsMatched':True})
 report.update({'aab':str(args.aab.resolve()),'aabSha256':hashlib.sha256(args.aab.read_bytes()).hexdigest(),'aabBundledFrontend':'service build with voice and shared goal reviews','aabJarSigningCertificatesPresent':signing_certificates})
 report['aabNativeAuth']=dict(bundle_auth_manifest,**bundle_auth_dex)
report['webIndexSha256']=web_assets['public/index.html'].hex()
report['nativeBridgeSha256']=web_assets['native-bridge.js'].hex()
report['stagedFrontendMatched']=True if args.web_root else 'NOT_RUN'
report['verificationScope']='local package inspection only'
target=base/'artifacts'/('release-play-verification.json' if args.play else 'release-verification.json')
target.parent.mkdir(exist_ok=True)
if args.save_artifacts:
 report=save_verified_pair(report,target)
else:
 target.write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps(report,ensure_ascii=False,indent=2))
