"""Pack one isolated deployable release from built sources and the matching native web build."""
import argparse
import hashlib
import io
import json
from pathlib import Path
import tarfile

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
SERVICE = REPO/'backend/services/identity'
TEST_PACKAGE = 'app.elysium.xijie.googletrial'
TEST_CERT = '1C:49:EC:EA:44:0D:16:14:92:56:F9:68:77:F7:FC:B9:F3:A0:04:05:80:DB:4D:F2:4E:A4:8B:9F:1A:B1:27:6F'
ASSET_LINKS = [{'relation':['delegate_permission/common.handle_all_urls'],'target':{
    'namespace':'android_app','package_name':TEST_PACKAGE,'sha256_cert_fingerprints':[TEST_CERT]}}]

def package(web, output):
    if not (web/'index.html').is_file() or not (web/'assets').is_dir():
        raise ValueError('Expected the APK-matched, service-mode web bundle')
    if not (SERVICE/'dist/main.js').is_file() or not any(
        b'XIJIE_GOOGLE_TRIAL_ALLOWED_EMAILS' in f.read_bytes() for f in (SERVICE/'dist').glob('*.js')):
        raise ValueError('Build Identity with the server-side Google trial admission guard first')
    files = []
    def folder(root, archive, allowed):
        for file in sorted(root.rglob('*')):
            if file.is_symlink():
                raise ValueError('Symlink in deployment sources')
            if file.is_file() and allowed(file):
                files.append((file, archive+'/'+file.relative_to(root).as_posix()))
    for sub, extensions in [('dist',{'.js'}),('db',{'.sql'}),('shared',{'.mjs'})]:
        folder(SERVICE/sub, 'backend/services/identity/'+sub, lambda f: f.suffix in extensions)
    for name in ('package.json','pnpm-lock.yaml'):
        files.append((SERVICE/name,'backend/services/identity/'+name))
    runtime = REPO/'backend/runtime'
    for file in sorted(runtime.glob('*.mjs')):
        if not file.name.endswith('.test.mjs'):
            files.append((file,'backend/runtime/'+file.name))
    for name in ('index.html','elynear.png','apple-touch-icon.png','robots.txt'):
        files.append((web/name,'web/'+name))
    files.append((HERE/'native-return.html','web/native-return.html'))
    for locale in ('zh-CN','en'):
        terms = web/'legal'/('terms.'+locale+'.txt')
        if not terms.is_file() or not terms.read_text(encoding='utf8').strip():
            raise ValueError('Missing service terms: '+locale)
        files.append((terms,'web/legal/'+terms.name))
    for name in ('assets','experience','world-themes'):
        folder(web/name,'web/'+name,lambda f:f.suffix in {'.js','.css','.webp','.png','.jpg','.jpeg','.avif','.svg','.woff','.woff2','.ttf','.ico','.html','.json','.mp4','.mp3'})
    for name in ('provision.py','configure-logto.cjs','Caddyfile.trial','elynear-google-trial-identity.service','verify.py','policy.cjs'):
        files.append((HERE/name,'deploy/'+name))
    with tarfile.open(output,'x:gz') as archive:
        for src, dest in files:
            if not src.is_file() or src.is_symlink():
                raise ValueError('Missing or linked release input: '+str(src))
            info=tarfile.TarInfo(dest)
            info.size=src.stat().st_size
            info.mode=0o644
            with src.open('rb') as stream: archive.addfile(info,stream)
        data=json.dumps(ASSET_LINKS).encode()
        info=tarfile.TarInfo('web/.well-known/assetlinks.json')
        info.size=len(data)
        archive.addfile(info,io.BytesIO(data))
    print(output, output.stat().st_size, 'bytes, SHA-256',hashlib.sha256(output.read_bytes()).hexdigest())

if __name__ == '__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--web',required=True,type=Path)
    parser.add_argument('--output',required=True,type=Path)
    args=parser.parse_args()
    package(args.web.resolve(strict=True),args.output)
