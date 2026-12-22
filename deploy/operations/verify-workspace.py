"""Chromium integration test using isolated staff, campaign and theme stores."""
from pathlib import Path
from tempfile import TemporaryDirectory
import json
from subprocess import PIPE, Popen
from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parents[2]
out = root / '.tmp/operations-qa'
out.mkdir(parents=True, exist_ok=True)
setup = """
import {serveTextControl} from './backend/runtime/text-control.mjs'
import {queueFixture} from './deploy/operations/queue-fixture.mjs'
import {startAdmin} from './deploy/operations/admin-server.mjs'
import {prepareGiftMaterials} from './tools/prepare-gift-materials.mjs'
import {openAdminStore} from './deploy/operations/admin-store.mjs'
import {start} from './deploy/world-themes/server.mjs'
import {start as startEditor} from './deploy/operations/server.mjs'
import {join} from 'node:path'
import {cp} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
const tmp=process.argv[1],file=join(tmp,'staff.sqlite'),operationsFile=join(tmp,'ops.sqlite'),dir=join(tmp,'public')
for(const name of ['builtin','builtin.json'])await cp('frontend/public/world-themes/'+name,join(dir,name),{recursive:true})
const publisher=await start({dir,privateDir:join(tmp,'archive'),port:0})
const local=await startEditor({dir:join(tmp,'local'),adminPort:0,publicPort:0})
const staff=openAdminStore(file), password=randomUUID()
for(const role of ['owner','viewer'])await staff.provision(role,role,password)
staff.close()
const user={id:randomUUID(),status:'active',createdAt:'2026-04-20T03:00:00Z'}
const order={id:randomUUID(),accountId:user.id,status:'paid',fulfillment:'fulfilled',
  createdAt:user.createdAt,amountMinor:1200,currency:'CNY'}
const materialReference=await prepareGiftMaterials()
let reads=0
const catalogQuery=async()=>{
  if (++reads===2) throw Error('Local fixture disconnected')
  return materialReference.seeds.filter(g=>g.id!=='beacon').map(g=>({id:g.id,version:g.version,
    snapshot:g.id==='star-lamp'?{...g,cost:74,en:'A prior name'}:g}))
}
let progressReads=0
const textSocket=process.platform==='win32'?'//./pipe/ely-'+randomUUID():join(tmp,'q.sock')
const socket=await serveTextControl({async command(input) {
  if(input.action!=='queues'||++progressReads===2) return {error:'unavailable'}
  return queueFixture()
}},textSocket)
const app=await startAdmin({file,operationsFile,materialReference,textSocket,catalogQuery,themePort:publisher.server.address().port,themeToken:publisher.token,
  query:async(kind,id)=>({rows:[kind==='users'?user:order].filter(row=>!id||row.id===id)})})
console.log(JSON.stringify({url:app.url,password,userId:user.id,orderId:order.id,
  editor:local.adminUrl,token:local.token,studio:publisher.url,theme:publisher.token}))
process.stdin.resume()
process.stdin.on('end',async()=>{await app.close();socket.close();await local.close();publisher.server.closeAllConnections();publisher.server.close()})
"""

def verify(data, tmp):
    with sync_playwright() as w:
        b = w.chromium.launch()
        p = b.new_page(viewport={'width':1280,'height':920},locale='zh-CN')
        p.set_default_timeout(8000)
        errors=[]
        p.on('pageerror',lambda e:errors.append(str(e)))
        p.on('request',lambda r:errors.append('unexpected bearer') if r.url.startswith(data['url']+'/') and 'authorization' in r.headers else None)
        def width(label):
            for n in [1280,1121,1000,851,750,590,390,320]:
                p.set_viewport_size({'width':n,'height':920})
                assert p.evaluate('document.documentElement.scrollWidth<=innerWidth+1'),(label,n)
                nav = p.locator('#panels')
                if n > 960:
                    expect(nav).to_be_visible()
                    nav_box = nav.bounding_box()
                    body_box = p.locator('main:visible').bounding_box()
                    assert nav_box['x']+nav_box['width'] <= body_box['x']+1,(label,n,'sidebar overlaps content')
                else:
                    expect(nav).to_be_hidden()
                    expect(p.locator('#opsMenuToggle')).to_be_visible()
                if n in (1280,390):
                    p.screenshot(path=str(out/f'workspace-{label}-{n}.png'),full_page=True)
            p.set_viewport_size({'width':1280,'height':920})
        documents = []
        p.on('request',lambda r:documents.append(r.url) if r.resource_type == 'document' else None)
        def remember_shell():
            p.evaluate("window.testShell = [document, document.querySelector('header'), document.getElementById('panels')]")
            documents.clear()
        def same_shell():
            assert not documents, ('unexpected document navigation', documents)
            assert p.evaluate("""window.testShell?.every((el,i)=>
                el === [document,document.querySelector('header'),document.getElementById('panels')][i])""")
        def login(name):
            p.fill('#username',name)
            p.fill('#password',data['password'])
            p.click('#connect')
            expect(p.locator('#panels')).to_be_visible()
        def campaign_action(action, revision):
            p.click('#'+action)
            p.click('#confirm')
            expect(p.locator('#revision')).to_have_text(f'修订 {revision}')
        def theme_publish():
            p.click('#publish')
            with p.expect_response('**/admin/themes/activate') as response:
                p.click('#accept')
            assert response.value.status==200
            expect(p.locator('#publish')).to_be_disabled()
        p.goto(data['url']+'/themes')
        expect(p.locator('#username')).to_be_visible()
        login('owner')
        expect(p.locator('#studio')).to_be_visible()
        expect(p).to_have_url(data['url']+'/themes')
        p.reload()
        expect(p.locator('#studio')).to_be_visible()
        expect(p.locator('#tabThemes')).to_have_attribute('aria-current','page')
        remember_shell()
        p.click('#tabMaterials')
        expect(p.locator('.material-entry')).to_have_count(50)
        expect(p.locator('#materialState')).to_contain_text('实际库有 2 款需核对')
        expect(p.locator('#materialTotals strong')).to_have_text(['50','21','3','7'])
        p.wait_for_function("document.querySelectorAll('.material-entry img').length===50 && [...document.querySelectorAll('.material-entry img')].every(i=>i.naturalWidth)")
        p.screenshot(path=str(out/'workspace-gifts-1280.png'))
        p.click('#reviewDiff')
        expect(p.locator('.material-entry')).to_have_count(2)
        p.click('#clearMaterials')
        p.select_option('#materialUse','free')
        expect(p.locator('.material-entry')).to_have_count(3)
        width('free-gifts')
        p.click('#clearMaterials')
        p.select_option('#materialUse','direct')
        expect(p.locator('.material-entry')).to_have_count(21)
        expect(p.locator('.material-entry .material-image[data-type=symbol]')).to_have_count(0)
        p.select_option('#materialArt','illustration')
        expect(p.locator('.material-entry')).to_have_count(13)
        p.wait_for_function("[...document.querySelectorAll('.material-entry img')].every(i=>i.naturalWidth)")
        width('gift-illustrations')
        p.click('[data-gift=film-roll]')
        expect(p.locator('#materialRecord')).to_contain_text('GiftIllustration.tsx')
        expect(p.locator('#materialRecord')).to_contain_text('存入记录')
        p.keyboard.press('Escape')
        expect(p.locator('[data-gift=film-roll]')).to_be_focused()
        p.click('#clearMaterials')
        p.select_option('#materialArt','symbol')
        expect(p.locator('.material-entry')).to_have_count(28)
        p.select_option('#materialArt','light')
        expect(p.locator('.material-entry')).to_have_count(4)
        p.select_option('#materialCheck','live')
        expect(p.locator('.material-entry')).to_have_count(2)
        p.fill('#materialQuery','prior name')
        expect(p.locator('.material-entry')).to_have_count(1)
        p.click('[data-gift=star-lamp]')
        expect(p.locator('#materialComparison .changed')).to_have_text(['74','A prior name'])
        for n in [1280,390,320]:
            p.set_viewport_size({'width':n,'height':800})
            expect(p.locator('#materialComparison .changed').first).to_be_in_viewport()
            assert p.locator('#materialRecord').evaluate('d=>d.scrollWidth<=d.clientWidth+1')
            p.screenshot(path=str(out/f'workspace-gift-diff-{n}.png'))
        p.keyboard.press('Escape')
        expect(p.locator('[data-gift=star-lamp]')).to_be_focused()
        p.set_viewport_size({'width':1280,'height':920})
        p.click('#clearMaterials')
        p.fill('#materialQuery','航标')
        expect(p.locator('[data-gift=beacon]')).to_contain_text('实际库缺项')
        p.select_option('#materialCheck','missing')
        p.click('#refresh')
        expect(p.locator('#materialState')).to_contain_text('实际库未连接')
        expect(p.locator('#materialCheck')).to_have_value('all')
        expect(p.locator('[data-gift=beacon]')).to_contain_text('实际库未核对')
        p.screenshot(path=str(out/'workspace-gifts-offline.png'))
        p.click('#tabQueues')
        expect(p.locator('#queueTotals strong')).to_have_text(['3 项','3 项','1 项'])
        expect(p.locator('#queueList details')).to_have_count(8)
        expect(p.locator('[data-queue=letter_reply] summary')).to_contain_text('稍后处理7')
        p.click('[data-queue=text_reply] summary')
        expect(p.locator('[data-queue=text_reply] .queue-info')).to_contain_text('避免让用户重复发送')
        width('queues')
        for n in (390,320):
            p.set_viewport_size({'width':n,'height':844})
            p.evaluate('scrollTo(0,0)')
            expect(p.locator('[data-queue=text_reply] .queue-info p')).to_be_in_viewport(ratio=1)
            p.screenshot(path=str(out/f'workspace-progress-{n}.png'))
            p.click('[data-queue=chat_push] summary')
            tip=p.locator('[data-queue=chat_push] .queue-info p')
            tip.scroll_into_view_if_needed()
            expect(tip).to_be_in_viewport(ratio=1)
            p.screenshot(path=str(out/f'workspace-push-{n}.png'))
            p.click('[data-queue=chat_push] summary')
        p.set_viewport_size({'width':1280,'height':920})
        p.check('#attention')
        expect(p.locator('#queueList details:visible')).to_have_count(3)
        expect(p.locator('[data-queue=letter_reply]')).to_be_hidden()
        expect(p.locator('[data-queue=gather_reply] summary')).to_contain_text('最久已等 6 分钟')
        p.click('#refresh')
        expect(p.locator('#queueState')).to_contain_text('暂时无法核对')
        expect(p.locator('#queueList details')).to_have_count(0)
        p.click('#refresh')
        expect(p.locator('#queueList details:visible')).to_have_count(3)
        p.uncheck('#attention')
        expect(p.locator('[data-queue=chat_push] summary')).to_contain_text('心跳过期')
        same_shell()
        p.click('#tabUsers')
        expect(p.locator('#rows')).to_contain_text(data['userId'])
        same_shell()
        width('users')
        p.fill('#recordId','incorrect')
        p.click('#search')
        expect(p.locator('#recordId')).to_have_attribute('aria-invalid','true')
        expect(p.locator('#rows')).to_contain_text(data['userId'])
        p.fill('#recordId','00000000-0000-4000-8000-000000000000')
        p.click('#search')
        expect(p.locator('#feedback')).to_contain_text('没有匹配')
        p.click('#recent')
        expect(p.locator('#rows')).to_contain_text(data['userId'])
        p.set_viewport_size({'width':390,'height':844})
        drawer = p.locator('#opsNavDrawer')
        toggle = p.locator('#opsMenuToggle')
        expect(p.locator('#tabOrders')).to_be_hidden()
        toggle.click()
        expect(drawer).to_be_visible()
        expect(toggle).to_have_attribute('aria-expanded','true')
        expect(drawer.locator('#tabOrders')).to_be_in_viewport(ratio=1)
        p.screenshot(path=str(out/'workspace-menu-390.png'),animations='disabled')
        p.keyboard.press('Escape')
        expect(drawer).to_be_hidden()
        expect(toggle).to_be_focused()
        toggle.click()
        p.click('#tabOrders')
        expect(drawer).to_be_hidden()
        expect(p.locator('#rows')).to_contain_text(data['orderId'])
        p.fill('#recordId',data['orderId'])
        p.click('#search')
        expect(p.locator('#recent')).to_be_visible()
        p.locator('#rows .userLink').click()
        expect(p.locator('#recordId')).to_have_value(data['userId'])
        expect(p.locator('#rows')).to_contain_text(data['userId'])
        p.go_back()
        expect(p.locator('#rows')).to_contain_text(data['orderId'])
        expect(p.locator('#recordId')).to_have_value(data['orderId'])
        p.go_forward()
        expect(p.locator('#recordId')).to_have_value(data['userId'])
        expect(p.locator('#rows')).to_contain_text(data['userId'])
        p.go_back()
        expect(p.locator('#recordId')).to_have_value(data['orderId'])
        toggle.click()
        expect(drawer.locator('[aria-current=page]')).to_have_count(1)
        expect(p.locator('#tabOrders')).to_have_attribute('aria-current','page')
        # A failed initial template request can be retried without replacing the document.
        p.route(data['url']+'/analytics',lambda route:route.fulfill(status=503,body='unavailable'),times=1)
        p.click('#tabStats')
        expect(p.locator('#retryRoute')).to_be_visible()
        same_shell()
        p.click('#retryRoute')
        expect(p.locator('#statsReport')).to_be_visible()
        expect(p.locator('#opsNavDrawer')).to_be_hidden()
        p.set_viewport_size({'width':1280,'height':920})
        expect(p.locator('#tabStats')).to_have_attribute('aria-current','page')
        same_shell()
        p.go_back()
        expect(p.locator('#recordId')).to_have_value(data['orderId'])
        p.go_forward()
        expect(p.locator('#statsReport')).to_be_visible()
        same_shell()
        p.select_option('#statsDays','30')
        expect(p.locator('#statsDaily tr')).to_have_count(30)
        width('analytics')
        p.click('#tabEditor')
        expect(p.locator('#revision')).to_have_text('修订 0')
        p.fill('#title','听一段潮声')
        p.fill('#message','看看灯下船舱，今晚的月色很美。')
        p.check('input[value=android]')
        p.check('input[value=ios]')
        p.fill('#minAndroid','32')
        p.fill('#minIos','3')
        p.fill('#minAndroid','2147483648')
        p.click('#save')
        expect(p.locator('#status')).to_contain_text('2147483647')
        p.fill('#minAndroid','32')
        # Cancelling both a menu click and browser Back keeps the exact draft and history entry.
        for leave in (lambda:p.click('#tabOrders'),lambda:p.evaluate('history.back()')):
            with p.expect_event('dialog') as prompted:
                p.once('dialog',lambda d:d.dismiss())
                leave()
            assert prompted.value.type=='confirm'
            expect(p).to_have_url(data['url']+'/campaigns')
            expect(p.locator('#title')).to_have_value('听一段潮声')
            expect(p.locator('#tabEditor')).to_have_attribute('aria-current','page')
            same_shell()
        p.click('#exit')
        expect(p.locator('#approval')).to_be_visible()
        p.click('#cancel')
        expect(p.locator('#title')).to_have_value('听一段潮声')
        with p.expect_response('**/admin/save') as saved:
            p.click('#save')
        assert saved.value.json()['draft']['minBuilds']=={'android':32,'ios':3}
        expect(p.locator('#revision')).to_have_text('修订 1')
        campaign_action('publish',2)
        expect(p.locator('#liveInfo')).to_contain_text('构建号 ≥ 32')
        width('campaigns')
        campaign_action('stop',3)
        campaign_action('rollback',4)
        p.click('#tabThemes')
        expect(p.locator('#studio')).to_be_visible()
        expect(p.locator('#loading')).to_be_hidden()
        assert p.locator('#picture').evaluate('e=>e.naturalWidth>1000')
        width('themes')
        p.set_input_files('#upload',root/'frontend/public/world-themes/builtin/cabin-day.webp')
        expect(p.locator('#undo')).to_be_visible()
        p.fill('#zh','新日光庭院')
        p.fill('#name','联调版本')
        with p.expect_response('**/admin/themes/save') as saved:
            p.click('#save')
        assert saved.value.status==200, saved.value.status
        rev=saved.value.json()['manifest']['revision']
        expect(p.locator('#history')).to_have_value(rev)
        theme_publish()
        manifest=Path(tmp)/'public'/'current.json'
        published=json.loads(manifest.read_text(encoding='utf8'))
        assert published['revision']==rev
        image=published['scenes']['courtyard']['images']['day']
        assert image.startswith(rev+'/') and (manifest.parent/image).read_bytes()==(root/'frontend/public/world-themes/builtin/cabin-day.webp').read_bytes()
        p.select_option('#history','builtin')
        expect(p.locator('#history')).to_have_value('builtin')
        theme_publish()
        assert json.loads(manifest.read_text(encoding='utf8'))['revision']=='builtin'
        p.click('#tabAudit')
        expect(p.locator('#rows')).to_contain_text('发布推荐')
        expect(p.locator('#rows')).to_contain_text('切换生效主题')
        same_shell()
        # Hold the first response until after a different menu item becomes active.
        held = []
        p.route(data['url']+'/reports',lambda route:held.append(route),times=1)
        with p.expect_request(data['url']+'/reports'):
            p.click('#tabReports')
        p.click('#tabOrders')
        expect(p.locator('#rows')).to_contain_text(data['orderId'])
        assert len(held)==1
        held[0].continue_()
        expect(p.locator('#tabOrders')).to_have_attribute('aria-current','page')
        expect(p.locator('#desk')).to_have_count(0)
        same_shell()
        p.click('#exit')
        login('viewer')
        p.click('#tabMaterials')
        expect(p.locator('.material-entry')).to_have_count(50)
        expect(p.locator('#materialState')).to_contain_text('实际库有 2 款需核对')
        p.fill('#materialQuery','paper-crane')
        p.click('[data-gift=paper-crane]')
        expect(p.locator('#materialTitle')).to_have_text('纸鹤留言')
        expect(p.locator('#materialRecord button')).to_have_count(1)
        p.click('#closeMaterial')
        p.click('#tabQueues')
        expect(p.locator('#queueList details')).to_have_count(8)
        expect(p.locator('#queues button')).to_have_count(1)
        expect(p.locator('#tabText')).to_be_hidden()
        p.click('#tabStats')
        expect(p.locator('#statsReport')).to_be_visible()
        for forbidden in ('#tabThemes','#tabAudit','#tabEditor'):
            expect(p.locator(forbidden)).to_be_hidden()
        for path in ('/admin/state','/admin/themes/state'):
            status=p.evaluate('async path=>(await fetch(path)).status',path)
            assert status==403,(path,status)
        p.click('#exit')
        expect(p.locator('#username')).to_be_visible()
        login('owner')
        p.click('#tabEditor')
        expect(p.locator('#revision')).to_have_text('修订 4')
        p.context.clear_cookies()
        p.click('#refresh')
        expect(p.locator('#username')).to_be_visible()
        p.goto(data['editor'])
        p.fill('#token',data['token'])
        p.click('#connect')
        expect(p.locator('#revision')).to_have_text('修订 0')
        p.click('#tabStats')
        expect(p.locator('#statsReport')).to_be_visible()
        p.goto(data['studio'])
        p.fill('#token',data['theme'])
        p.click('#login button')
        expect(p.locator('#studio')).to_be_visible()
        expect(p.locator('#loading')).to_be_hidden()
        assert not errors, errors
        b.close()
        print('PASS owner login, queue snapshot and recovery, analytics, segmented recommendations, save/publish/revert theme, audit, viewer restrictions, logout and narrow layouts')

with TemporaryDirectory() as tmp:
    proc=Popen(['node','--input-type=module','-e',setup,tmp],cwd=root,stdin=PIPE,stdout=PIPE,text=True,encoding='utf8')
    try:
        verify(json.loads(proc.stdout.readline()),tmp)
    finally:
        proc.stdin.close()
        proc.wait(timeout=15)
