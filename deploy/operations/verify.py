"""Run against a temporary SQLite database and the original Vite Home in test mode."""
import json
import os
from pathlib import Path
from subprocess import Popen, PIPE
from tempfile import TemporaryDirectory
from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parents[2]
server = """
import {start} from './deploy/operations/server.mjs'
import {createServer} from 'vite'
import {createServer as http} from 'node:http'
import {randomUUID,randomBytes} from 'node:crypto'
const accountId=randomUUID(), identityCookie='xijie_dev_session'
const sessions=Array.from({length:2},()=>({id:randomUUID(),accountId,proof:randomBytes(32).toString('base64url')}))
let identityUrl
if(process.env.VITE_XIJIE_AUTH_MODE==='service') {
  const identity=http((req,res)=>{
    const session=sessions.find(x=>req.headers.cookie===identityCookie+'='+x.proof)
    res.setHeader('Content-Type','application/json')
    let data
    if(req.url==='/v1/auth/providers') data=[]
    else if(!session) res.statusCode=401
    else if(req.url==='/v1/sessions/current') data={id:session.id,accountId,client:'web',
      authenticatedAt:new Date().toISOString(),expiresAt:new Date(Date.now()+3600000).toISOString()}
    else if(req.url==='/v1/accounts/me') data={id:accountId,displayName:'联调'}
    else res.statusCode=404
    res.end(JSON.stringify({data}))
  })
  await new Promise(resolve=>identity.listen(0,'127.0.0.1',resolve))
  identityUrl=process.env.XIJIE_IDENTITY_URL='http://127.0.0.1:'+identity.address().port
}
const ops=await start({dir:process.argv[1],adminPort:0,identityUrl,identityCookie})
const vite=await createServer({mode:'test',logLevel:'error',server:{host:'127.0.0.1',port:0,strictPort:true}})
await vite.listen()
console.log(JSON.stringify({url:'http://127.0.0.1:'+vite.httpServer.address().port,admin:ops.adminUrl,token:ops.token,sessions}))
process.stdin.resume()
process.stdin.on('end',async()=>{await vite.close();await ops.close();process.exit(0)})
"""

def verify(data):
    with sync_playwright() as w:
        b = w.chromium.launch()
        admin=b.new_page(viewport={'width':1340,'height':1000})
        errors=[]
        admin.on('pageerror',lambda e:errors.append(str(e)))
        admin.goto(data['admin'])
        admin.fill('#token',data['token'])
        admin.click('#connect')
        expect(admin.locator('#revision')).to_have_text('修订 0')
        def confirm(action,revision):
            admin.click('#'+action)
            admin.click('#confirm')
            expect(admin.locator('#revision')).to_have_text(f'修订 {revision}')
        def draft(title,revision):
            admin.fill('#title',title)
            admin.fill('#message','坐一会儿，听一听潮水的声音。')
            admin.click('#save')
            expect(admin.locator('#revision')).to_have_text(f'修订 {revision}')
        draft('潮汐回廊的傍晚',1)
        confirm('publish',2)
        received=[]
        def client(platform=None,locale='zh-CN',privacy=False):
            p=b.new_page(viewport={'width':390,'height':844},locale=locale,reduced_motion='reduce')
            p.on('pageerror',lambda e:errors.append(str(e)))
            p.on('request',lambda r:received.append(r) if r.url.endswith('/operations/activity') else None)
            p.route('https://**/*',lambda route:route.abort())
            p.add_init_script("localStorage.setItem('elysium.user.v1',JSON.stringify({nick:'联调',phone:'00000000000',dial:'+86'}))")
            # This fixture has already opted in. Service mode below starts from
            # no preference and exercises the actual privacy control.
            p.add_init_script("localStorage.setItem('elynear.activity.consent.v1.guest','yes')")
            if privacy:
                p.add_init_script("Object.defineProperty(navigator,'globalPrivacyControl',{value:true})")
            if platform:
                info={'appVersion':'1.2.3','build':'121','channel':'testflight' if platform=='ios' else 'google-play'}
                p.add_init_script("window.Capacitor={getPlatform:()=>"+json.dumps(platform)+",isNativePlatform:()=>true," +
                    "nativePromise:async(p,m)=>{if(p==='WindowSurface'&&m==='getClientInfo')return "+json.dumps(info)+";return {}}}")
            p.set_default_timeout(15000)
            with p.expect_response('**/v1/operations/resolve') as response:
                p.goto(data['url'])
            expect(p.locator('.meet-home-list')).to_be_visible(timeout=15000)
            return p,response.value
        p,response=client()
        assert response.status==200
        card=p.locator('.home-campaign')
        expect(card).to_be_visible(timeout=12000)
        expect(card).to_contain_text('潮汐回廊的傍晚')
        card.locator('button').click()
        expect(card.locator('[data-campaign-message]')).to_be_visible()
        out=root/'.tmp/operations-qa'
        out.mkdir(exist_ok=True,parents=True)
        p.screenshot(path=str(out/'home.png'))
        admin.click('#refresh')
        expect(admin.locator('#metrics tr').last.locator('td').last).to_have_text('1')
        admin.screenshot(path=str(out/'editor.png'),full_page=True)
        admin.set_viewport_size({'width':390,'height':844})
        assert admin.evaluate('document.documentElement.scrollWidth<=innerWidth+1')
        admin.set_viewport_size({'width':1340,'height':1000})
        other,r=client('ios')
        assert r.json()=={'campaign':None}
        expect(other.locator('.home-campaign')).to_have_count(0)
        admin.uncheck('input[value=web]')
        admin.check('input[value=ios]')
        draft('给远方的你',3)
        def refresh(page):
            with page.expect_response('**/v1/operations/resolve') as value:
                page.evaluate("window.dispatchEvent(new Event('online'))")
            return value.value.json()['campaign']
        assert refresh(p)['revision']==2
        confirm('publish',4)
        assert refresh(p) is None
        expect(card).to_have_count(0)
        assert refresh(other)['revision']==4
        expect(other.locator('.home-campaign')).to_contain_text('给远方的你')
        confirm('rollback',5)
        assert refresh(p)['revision']==5
        expect(card).to_contain_text('潮汐回廊的傍晚')
        assert refresh(other) is None
        p.context.set_offline(True)
        expect(card).to_have_count(0)
        p.context.set_offline(False)
        expect(card).to_be_visible()
        confirm('stop',6)
        assert refresh(p) is None
        expect(card).to_have_count(0)
        admin.uncheck('input[value=web]')
        admin.check('input[value=android]')
        admin.select_option('#locale','en')
        draft('An evening by the sea',7)
        confirm('publish',8)
        android,r=client('android','en-US')
        assert r.json()['campaign']['revision']==8
        expect(android.locator('.home-campaign')).to_be_visible()
        assert refresh(other) is None
        assert refresh(p) is None
        android.route('**/v1/operations/resolve',lambda route:route.fulfill(status=200,content_type='application/json',body='{"campaign":{"title":"broken"}}'))
        refresh(android)
        expect(android.locator('.home-campaign')).to_have_count(0)
        expect(android.locator('.meet-home-list')).to_be_visible()
        assert not errors,errors
        print('PASS editor -> Vite Home -> receipt; draft isolation, simulated iOS/Android, locale, rollback, offline recovery, stop and malformed content')
        # Drop the first acknowledgement after SQLite commits. The client must
        # retry the same event on reconnection without doubling the issue.
        attempts=[]
        def lost_reply(route):
            attempts.append(route.request.post_data_json)
            assert route.fetch().status==200
            route.abort()
        p.route('**/v1/operations/activity',lost_reply,times=1)
        with p.expect_event('requestfailed',predicate=lambda r:r.url.endswith('/operations/activity')):
            p.evaluate("window.dispatchEvent(new ErrorEvent('error',{message:'must-never-upload'}))")
        p.context.set_offline(True)
        with p.expect_response('**/v1/operations/activity') as retry:
            p.context.set_offline(False)
        assert retry.value.status==200 and retry.value.request.post_data_json==attempts[0]
        assert attempts[0]['issue']=='runtime'
        with p.expect_response('**/v1/operations/activity') as reload_event:
            p.reload()
        assert reload_event.value.request.post_data_json['instance']==attempts[0]['instance']
        n=len(received)
        private,_=client(privacy=True)
        assert not private.evaluate("localStorage.getItem('elynear.activity.day')")
        assert len(received)==n
        private.close()
        assert all('must-never-upload' not in r.post_data and '00000000000' not in r.post_data
                   and 'x-xijie-expected-session' not in r.headers for r in received)
        admin.fill('#title','保留未保存的输入')
        admin.click('#tabStats')
        def metric(key):
            return admin.locator('#statsCards [data-metric='+key+'] strong')
        expect(metric('instances')).to_have_text('3')
        expect(metric('users')).to_have_text('—')
        expect(metric('logins')).to_have_text('—')
        expect(metric('errors')).to_have_text('2')
        expect(admin.locator('#statsIssues')).to_contain_text('推荐请求')
        expect(admin.locator('#statsIssues')).to_contain_text('运行时错误')
        assert int(metric('displayed').inner_text())>0 and int(metric('delivered').inner_text())>=int(metric('displayed').inner_text())
        for value in ('Google Play','TestFlight','浏览器','qa-1','1.2.3','121'):
            expect(admin.locator('#statsVersions')).to_contain_text(value)
        expect(admin.locator('#statsDaily tr')).to_have_count(7)
        admin.screenshot(path=str(out/'analytics.png'),full_page=True)
        admin.select_option('#statsDays','30')
        expect(admin.locator('#statsDaily tr')).to_have_count(30)
        admin.set_viewport_size({'width':390,'height':844})
        assert admin.evaluate('document.documentElement.scrollWidth<=innerWidth+1')
        admin.screenshot(path=str(out/'analytics-narrow.png'),full_page=True)
        admin.click('#tabEditor')
        expect(admin.locator('#title')).to_have_value('保留未保存的输入')
        assert not errors,errors
        print('PASS analytics -> 3 instances, versions, privacy, offline replay, receipt counts, 7/30 days, unsaved draft')
        b.close()

def verify_sessions(data):
    with sync_playwright() as w:
        b=w.chromium.launch()
        admin=b.new_page()
        admin.goto(data['admin'])
        admin.fill('#token',data['token'])
        admin.click('#connect')
        admin.fill('#title','登录后可见的首页消息')
        admin.fill('#message','先在这里看一看。')
        admin.click('#save')
        expect(admin.locator('#revision')).to_have_text('修订 1')
        admin.click('#publish')
        admin.click('#confirm')
        expect(admin.locator('#revision')).to_have_text('修订 2')
        for index,session in enumerate(data['sessions']):
            p=b.new_page(locale='zh-CN')
            p.set_default_timeout(12000)
            activity=[]
            p.on('request',lambda r:activity.append(r) if r.url.endswith('/operations/activity') else None)
            p.route('https://**/*',lambda route:route.abort())
            p.context.add_cookies([dict(name='xijie_dev_session',value=session['proof'],url=data['url'],httpOnly=True)])
            if index:
                # Legacy shell with no version API must stay under iOS.
                p.add_init_script("window.Capacitor={getPlatform:()=>'ios',isNativePlatform:()=>true}")
            with p.expect_response('**/v1/operations/resolve',timeout=15000) as delivery:
                p.goto(data['url'])
            assert delivery.value.status==200
            assert 'cookie' not in delivery.value.request.all_headers()
            if not index:
                expect(p.locator('.home-campaign')).to_contain_text('登录后可见的首页消息')
            p.locator('.app-bottom-nav button').last.click()
            p.locator('.me-setting-row').filter(has_text='隐私与 AI').click()
            choice=p.locator('[data-activity-choice] [role=switch]')
            expect(choice).to_have_attribute('aria-checked','false')
            assert not activity and not p.evaluate("localStorage.getItem('elynear.activity.day.signed-in')")
            with p.expect_response('**/v1/operations/activity',timeout=15000) as result:
                choice.click()
            r=result.value
            assert r.status==200 and r.request.headers['x-xijie-expected-session']==session['id']
            assert not any(v in r.request.post_data for v in session.values())
            if index:
                event=r.request.post_data_json
                assert event['platform']=='ios' and event['channel']=='unknown' and event['build'] is None
                choice.click()
                expect(choice).to_have_attribute('aria-checked','false')
                assert not p.evaluate("localStorage.getItem('elynear.activity.day.signed-in')")
                p.evaluate("async ()=>(await import('/src/operations/activity.ts')).reportIssue('theme_fetch')")
                assert len(activity)==1
            else:
                # A pending issue from the old account must not follow a logout.
                p.context.set_offline(True)
                p.evaluate("async ()=>(await import('/src/operations/activity.ts')).reportIssue('theme_fetch')")
                p.context.clear_cookies()
                p.evaluate("id=>window.dispatchEvent(new CustomEvent('xijie:private-drafts-erased',{detail:{accountId:id}}))",session['accountId'])
                expect(p.locator('.me-page')).to_have_count(0)
                p.context.set_offline(False)
                p.locator('[data-document=privacy]').first.click()
                expect(choice).to_have_attribute('aria-checked','false')
                assert len(activity)==1
                with p.expect_response('**/v1/operations/activity') as anon:
                    choice.click()
                request=anon.value.request
                assert anon.value.status==200 and 'cookie' not in request.all_headers() and 'x-xijie-expected-session' not in request.headers
                assert request.post_data_json['issue'] is None and request.post_data_json['instance'] != r.request.post_data_json['instance']
                choice.click()
                expect(choice).to_have_attribute('aria-checked','false')
                assert not p.evaluate("localStorage.getItem('elynear.activity.day')")
            p.close()
        admin.click('#tabStats')
        for key,num in [('instances',3),('users',1),('logins',2),('errors',0)]:
            expect(admin.locator('#statsCards [data-metric='+key+'] strong')).to_have_text(str(num))
        print('PASS service-mode browser with isolated identity stub -> two verified sessions, one account, logout queue isolation, legacy iOS')
        b.close()

def run(tmp,mode,check):
    env={k:v for k,v in os.environ.items() if not k.startswith(('XIJIE_','VITE_XIJIE_'))}
    env.update(VITE_XIJIE_CAMPAIGNS='1',VITE_XIJIE_OPERATIONS_STATS='1',VITE_XIJIE_WEB_REVISION='qa-1',VITE_XIJIE_AUTH_MODE=mode)
    proc=Popen(['node','--input-type=module','-e',server,tmp],cwd=root,env=env,stdin=PIPE,stdout=PIPE,text=True,encoding='utf8')
    try:
        for line in proc.stdout:
            if line.startswith('{"url":'):
                check(json.loads(line))
                break
        else:
            raise RuntimeError('Integration service failed to start')
    finally:
        proc.stdin.close()
        proc.wait(timeout=15)

if __name__=='__main__':
    with TemporaryDirectory() as tmp:
        run(tmp,'preview',verify)
    with TemporaryDirectory() as tmp:
        run(tmp,'service',verify_sessions)
