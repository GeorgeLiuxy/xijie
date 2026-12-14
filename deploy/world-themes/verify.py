"""Local end-to-end publishing test. Requires Node, Chromium/Playwright and ffmpeg."""
from pathlib import Path
from tempfile import TemporaryDirectory
import json, os, subprocess, re
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parents[2]
out = root/'.tmp'/'world-publish-qa'
out.mkdir(parents=True,exist_ok=True)
# Isolated public and private directories. No writes to the project's actual publication.
setup = """
import {start} from './deploy/world-themes/server.mjs'
import {createServer} from 'vite'
import {join} from 'node:path'
import {cp, mkdir} from 'node:fs/promises'
const tmp=process.argv[1],publicDir=join(tmp,'public'),dir=join(publicDir,'world-themes')
await cp('frontend/public',publicDir,{recursive:true,filter:name=>!name.replaceAll('\\\\','/').match(/world-themes\\/(?!builtin(?:\\.json|$|\\/))/)})
const ops=await start({dir,privateDir:join(tmp,'vault'),port:0})
async function client(mode){
  process.env.VITE_XIJIE_AUTH_MODE=mode
  const app=await createServer({mode:'test',logLevel:'error',publicDir,cacheDir:join(tmp,mode),
    server:{host:'127.0.0.1',port:0,strictPort:false,fs:{allow:[publicDir]}}})
  await app.listen()
  return app
}
const user=await client('preview'),guest=await client('service')
const origin=app=>'http://127.0.0.1:'+app.httpServer.address().port
console.log(JSON.stringify({admin:ops.url,token:ops.token,user:origin(user),guest:origin(guest)}))
process.stdin.resume()
process.stdin.on('end',async()=>{ops.server.closeAllConnections();ops.server.close();await Promise.all([user.close(),guest.close()]);process.exit(0)})
"""

def guest_routes(route):
    path=urlsplit(route.request.url).path
    if path=='/v1/sessions/current':
        return route.fulfill(status=401,json={'error':{'code':'UNAUTHENTICATED'}})
    if path=='/v1/auth/providers':
        return route.fulfill(json={'data':[]})
    if path=='/v1/auth/password-policy':
        return route.fulfill(json={'data':{'enabled':True,'smsEnabled':False,'resetEnabled':False,'policy':{
            'minimumLength':8,'maximumLength':256,'minimumCharacterTypes':1,'asciiOnly':True,
            'rejectsPwned':True,'rejectsRepetition':True,'rejectsUserInfo':True}}})
    return route.fulfill(status=503,json={'error':{'code':'UNAVAILABLE'}})

def verify(connection,track):
    with sync_playwright() as w:
        b=w.chromium.launch(args=['--enable-unsafe-swiftshader'])
        errors=[]
        def page(width,height):
            p=b.new_page(viewport={'width':width,'height':height},locale='zh-CN',has_touch=True)
            p.set_default_timeout(10000)
            p.on('pageerror',lambda e:errors.append(str(e)))
            p.route('https://**/*',lambda r:r.abort())
            return p
        a=page(1420,1000)
        a.goto(connection['admin'])
        a.fill('#token',connection['token'])
        a.click('#login button')
        a.click('#scenes button[value=tide]')
        a.set_input_files('#musicUpload',track)
        a.click('#addWorld')
        name='潮汐之外'
        for field,text in [('name','雾屿 · 初夏'),('zh',name),('en','Beyond the tide'),
                           ('noteZh','海风翻起船上的旧书，阳光停在你读过的那一页。'),
                           ('noteEn','A sea breeze opens the book at the page you once read.')]:
            a.fill('#'+field,text)
        for phase in ['day','sunset','night']:
            a.click('#times button[value='+phase+']')
            a.set_input_files('#upload',root/'frontend/public/world-themes/builtin'/('cabin-'+phase+'.webp'))
            a.wait_for_selector('#times button[value='+phase+']:not(.missing)')
            a.wait_for_selector('#loading',state='hidden')
        a.click('#frame')
        a.fill('#pitch','-8')
        a.set_input_files('#musicUpload',track)
        expect(a.locator('#musicPlayer')).to_be_visible()
        a.locator('#musicPlayer').evaluate('async audio=>{await audio.play(); audio.pause()}')
        a.click('#times button[value=day]')
        a.wait_for_selector('#loading',state='hidden')
        a.screenshot(path=str(out/'editor.png'),full_page=True)
        a.set_viewport_size({'width':390,'height':844})
        assert a.evaluate('document.documentElement.scrollWidth<=innerWidth+1')
        a.set_viewport_size({'width':1420,'height':1000})
        with a.expect_response('**/api/save') as result:a.click('#save')
        assert result.value.ok,result.value.text()
        manifest=result.value.json()['manifest']
        world=manifest['worlds'][0]
        assert world['hotspot'][1]==-8
        rev=manifest['revision']
        public=connection['user']+'/world-themes/'
        assert a.request.get(public+'current.json').json()['revision']=='builtin'
        assert a.request.get(public+world['images']['day']).status==404
        def activate(revision):
            expect(a.locator('#history')).to_have_value(revision)
            a.click('#publish')
            with a.expect_response('**/api/activate') as active:a.click('#accept')
            assert active.value.ok,active.value.text()
            assert a.request.get(public+'current.json').json()['revision']==revision
        activate(rev)
        assert a.request.get(public+world['music']).headers['content-type']=='audio/mpeg'
        print('PASS admin, MP3 preview, three uploads, draft isolation and activation',flush=True)
        p=page(390,844)
        person=dict(id=1,name='阿澄',world='tide',avatar='',relation='朋友',accent='sky',memories=[],
                    stories=[],letters=[],life=[],unknowns=[],personality=[])
        seed={'elysium.user.v1':dict(nick='小禾',dial='',phone='',localLoginId='world-visual'),
              'elysium.account.v1.login.world-visual':dict(people=[person])}
        p.add_init_script('for(const [k,v] of Object.entries('+json.dumps(seed)+'))localStorage.setItem(k,JSON.stringify(v))')
        def atlas():
            p.goto(connection['user'])
            p.locator('.app-bottom-nav button').filter(has_text='星图').first.click(timeout=24000)
            p.wait_for_selector('.atlas-root')
        atlas()
        p.wait_for_selector('.scenic-trigger')
        p.screenshot(path=str(out/'atlas.png'))
        p.click('.scenic-trigger')
        expect(p.locator('.scenic-card')).to_contain_text(name)
        p.click('.scenic-card')
        p.wait_for_selector('.scenic-view .visit-clock',timeout=16000)
        expect(p.locator('.scenic-view')).to_have_attribute('data-scene',world['id'])
        p.wait_for_timeout(800)
        daytime=p.screenshot(path=str(out/'day.png'))
        p.click('.scenic-view .visit-pin[data-visible=true]')
        expect(p.locator('.scenic-note')).to_contain_text(world['description'][0])
        p.locator('.scenic-note > div').evaluate('el=>Promise.all(el.getAnimations().map(a=>a.finished))')
        p.screenshot(path=str(out/'note.png'))
        p.click('.scenic-note button')
        p.click('.scenic-music')
        p.wait_for_function("!document.querySelector('.scenic-view audio').paused")
        p.evaluate("window.testTrack=document.querySelector('.scenic-view audio')")
        p.locator('.scenic-view .visit-times button').first.click()
        expect(p.locator('.scenic-view time')).to_have_text('00:00')
        p.wait_for_timeout(500)
        night=p.screenshot(path=str(out/'night.png'))
        assert daytime!=night
        p.click('.scenic-view .scenic-back')
        p.wait_for_function('window.testTrack.paused')
        p.click('.scenic-directory .scenic-back')
        p.locator('.atlas-planet-target[tabindex="0"]').tap(position={'x':85,'y':55})
        p.wait_for_selector('.world-place[data-panorama=true]',timeout=15000)
        p.click('.visit-sound[aria-label="播放背景音乐"]')
        p.wait_for_function("!document.querySelector('.world-place audio').paused")
        p.click('.visit-pin[data-visible=true]')
        expect(p.locator('.world-place')).to_have_attribute('data-scene','cabin')
        print('PASS signed-in Atlas, scenic panorama, note, midnight, playback and original cabin',flush=True)
        g=page(390,844)
        g.route('**/v1/**',guest_routes)
        g.goto(connection['guest'])
        g.click('.auth-guest-top',timeout=24000)
        g.locator('.auth-guest-options').get_by_role('button',name=re.compile('彼岸')).click()
        g.click('.guest-worlds .scenic-trigger')
        g.locator('.scenic-card img').evaluate('img=>img.decode()')
        expect(g.locator('.scenic-card img')).to_be_visible()
        g.screenshot(path=str(out/'guest-directory.png'))
        g.click('.scenic-card')
        g.wait_for_selector('.scenic-view .visit-clock',timeout=15000)
        g.keyboard.press('Escape')
        expect(g.locator('.scenic-card')).to_be_visible()
        g.keyboard.press('Escape')
        expect(g.locator('.guest-atlas-head')).to_be_visible()
        a.select_option('#history','builtin')
        activate('builtin')
        atlas()
        p.wait_for_timeout(600)
        expect(p.locator('.scenic-trigger')).to_have_count(0)
        assert not errors,errors
        print('PASS guest exploration, return steps and rollback to original Atlas')
        b.close()

with TemporaryDirectory() as tmp:
    track=Path(tmp)/'sound.mp3'
    subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i','sine=frequency=261:duration=2','-codec:a','libmp3lame',str(track)],check=True)
    env={k:v for k,v in os.environ.items() if not k.startswith(('XIJIE_','VITE_XIJIE_'))}
    proc=subprocess.Popen(['node','--input-type=module','-e',setup,tmp],cwd=root,env=env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True,encoding='utf8')
    try:
        for line in proc.stdout:
            if line.startswith('{"admin":'):
                verify(json.loads(line),track)
                break
        else:raise RuntimeError('Unable to start integration services')
    finally:
        proc.stdin.close()
        proc.wait(timeout=20)
