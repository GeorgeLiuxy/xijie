"""Local browser regression. Run from the repository with Playwright and Node installed."""
import json
from pathlib import Path
from subprocess import Popen, PIPE
from tempfile import TemporaryDirectory
from playwright.sync_api import sync_playwright, expect

# Use a temporary staff database, production request handler, local identity fixture.
FIXTURE = """
import { randomUUID } from 'node:crypto'
import { openAdminStore } from './admin-store.mjs'
import { startAdmin } from './admin-server.mjs'
const file=process.argv[1], pass=randomUUID(), store=openAdminStore(file)
await store.bootstrap('manager',pass)
await store.provision('observer','viewer',pass)
const all=['android','ios','web']
const marketPriorities={global:{android:['google','email','apple','account'],ios:['apple','email','google','account'],web:['email','google','apple']},mainland:{android:['sms','wechat','account'],ios:['sms','wechat','apple','account'],web:['sms','wechat']}}
const availability={account:all,email:[],sms:all,password:all,apple:['ios','web'],google:all,wechat:[],guest:all,reset:all}
const channels=['sms','password','google','apple','wechat','account','email','guest'].map(id=>({id,enabled:!!availability[id].length,platforms:availability[id]}))
const snapshots=[{policy:{channels,registration:'open',preferred:'auto',resetEnabled:true,maintenance:false},actor:'system'}]
const server=await startAdmin({file,loginPolicyToken:'c'.repeat(64),loginPolicyFetch:async(url,init)=>{
  if(init.method==='POST'){
    const change=JSON.parse(init.body)
    if(change.expectedRevision!==snapshots.length-1)return Response.json({error:{message:'登录策略已更新，请刷新后重新确认。'}},{status:409})
    snapshots.push({policy:change.policy || snapshots[change.rollbackRevision].policy,actor:change.actor})
  }
  const history=snapshots.length===1 ? [] : snapshots.map(({actor},revision)=>({actor,revision,createdAt:new Date().toISOString()})).reverse()
  return Response.json({data:{revision:snapshots.length-1,policy:snapshots.at(-1).policy,history,availability,marketPriorities,passwordlessEmail:true,referralsEnabled:false}})
}})
console.log(JSON.stringify({url:server.url,pass}))
process.stdin.resume()
process.stdin.on('end',async()=>{await server.close();store.close()})
"""


def run(browser, url, password):
    errors = []

    def client(name):
        page = browser.new_page(viewport={'width': 1440, 'height': 1000})
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(url)
        page.fill('#username', name)
        page.fill('#password', password)
        page.click('#connect')
        page.get_by_role('link', name='登录与注册').click()
        expect(page.locator('#settings')).to_be_visible()
        return page

    owner = client('manager')
    viewer = client('observer')
    expect(viewer.locator('#publish')).to_be_hidden()
    expect(viewer.locator('#registration')).to_be_disabled()
    expect(viewer.locator('#channels input').first).to_be_disabled()
    expect(viewer.locator('#saveDraft')).to_be_hidden()
    expect(owner.locator('[data-id=wechat] .switch')).to_be_enabled()
    owner.check('[aria-label="微信 · Android"]')
    owner.check('[data-id=wechat] .switch')
    expect(owner.locator('#options')).to_contain_text('微信')
    expect(owner.locator('#publish')).to_be_disabled()
    expect(owner.locator('#validation')).to_contain_text('微信')
    owner.click('#online')
    expect(owner.locator('#options')).not_to_contain_text('微信')
    owner.click('#planned')
    owner.click('#saveDraft')
    expect(owner.locator('#draftInfo')).to_contain_text('manager')
    owner.reload()
    expect(owner.locator('[data-id=wechat] .switch')).to_be_checked()
    expect(owner.locator('[aria-label="微信 · iOS"]')).not_to_be_checked()
    viewer.click('#refresh')
    expect(viewer.locator('[data-id=wechat] .switch')).not_to_be_checked()
    owner.check('[data-id=email] .switch')
    expect(owner.locator('#options')).to_contain_text('账号登录')
    expect(owner.locator('#options')).not_to_contain_text('邮箱密码')
    owner.click('#securityTab')
    owner.select_option('#preferred','market')
    expect(owner.locator('#options .lead')).to_contain_text('Google')
    expect(owner.locator('#options .alternatives')).to_contain_text('账号登录')
    owner.click('[data-platform=ios]')
    expect(owner.locator('#options .lead')).to_contain_text('Apple')
    expect(owner.locator('#options .alternatives')).to_contain_text('账号登录')
    owner.click('[data-platform=android]')
    owner.select_option('#market','mainland')
    expect(owner.locator('#options .lead')).to_contain_text('短信')
    expect(owner.locator('#options .alternatives')).to_contain_text('账号登录')
    owner.select_option('#preferred','email')
    expect(owner.locator('#options .lead')).to_have_text('使用邮箱继续')
    expect(owner.locator('#options .alternatives')).to_contain_text('账号登录')
    owner.select_option('#registration','closed')
    expect(owner.locator('#options .lead')).to_have_text('使用邮箱继续')
    owner.click('#showServices')
    expect(owner.locator('#serviceList')).to_contain_text('邮件投递')
    owner.click('#checkServices')
    expect(owner.locator('#status')).to_contain_text('已保留')
    owner.click('#channelsTab')
    expect(owner.locator('[data-id=email] .switch')).to_be_checked()
    for width in [1440, 1130, 1024, 900, 768, 560, 390, 320]:
        owner.set_viewport_size({'width':width, 'height':950})
        expect(owner.locator('#opsNavDrawer #panels')).to_have_count(int(width <= 960))
        assert owner.evaluate("document.documentElement.scrollWidth<=innerWidth"), width
        assert owner.evaluate("""Array.from(document.querySelectorAll('.channel,header,.bar,#panels'))
          .every(el=>el.scrollWidth<=el.clientWidth+1)"""), width
        for tab in ['servicesTab','securityTab','channelsTab']:
            owner.click('#'+tab)
            assert owner.evaluate("document.documentElement.scrollWidth<=innerWidth"), (width,tab)
    owner.set_viewport_size({'width':1440, 'height':1000})
    owner.click('#discardDraft')
    owner.click('#confirm')
    expect(owner.locator('#draftBar')).to_be_hidden()
    expect(owner.locator('[data-id=wechat] .switch')).not_to_be_checked()
    owner.locator('[data-id=google] .up').click()
    owner.locator('[data-id=google] .reorder span').drag_to(owner.locator('[data-id=sms]'))
    expect(owner.locator('#options .lead')).to_have_text('Google登录')
    owner.click('#securityTab')
    owner.select_option('#registration','invite')
    expect(owner.locator('#publish')).to_be_disabled()
    owner.select_option('#registration','open')
    owner.select_option('#preferred','apple')
    owner.click('[data-platform=ios]')
    expect(owner.locator('#options .lead')).to_have_text('Apple登录')
    owner.click('#channelsTab')
    owner.locator('[aria-label="Apple · iOS"]').uncheck()
    expect(owner.locator('#options .lead')).to_have_text('Google登录')
    owner.click('#securityTab')
    owner.check('#maintenance')
    expect(owner.locator('#options')).to_contain_text('看看彼岸')
    owner.check('#afterMaintenance')
    expect(owner.locator('#options .lead')).to_have_text('Google登录')
    owner.uncheck('#afterMaintenance')
    owner.click('#channelsTab')
    owner.uncheck('[data-id=guest] .switch')
    expect(owner.locator('#publish')).to_be_disabled()
    owner.check('[data-id=guest] .switch')
    owner.click('#securityTab')
    owner.select_option('#registration','closed')
    owner.click('#saveDraft')
    expect(owner.locator('#draftBar')).to_be_visible()
    owner.click('#publish')
    owner.click('#confirm')
    expect(owner.locator('#revision')).to_have_text('版本 1')
    expect(owner.locator('#draftBar')).to_be_hidden()
    viewer.click('#refresh')
    expect(viewer.locator('#revision')).to_contain_text('版本 1')
    expect(viewer.locator('#maintenance')).to_be_checked()
    owner.click('#history')
    owner.get_by_role('button', name='回退到此版').click()
    owner.click('#confirm')
    expect(owner.locator('#revision')).to_have_text('版本 2')
    expect(owner.locator('#maintenance')).not_to_be_checked()
    expect(owner.locator('#registration')).to_have_value('open')
    owner.reload()
    expect(owner.locator('#revision')).to_have_text('版本 2')
    assert not errors, errors
    print('PASS owner/viewer isolation, drafts, service checks, simulated previews, 8 sizes, sort, release and rollback.')


if __name__ == '__main__':
    with TemporaryDirectory() as root, sync_playwright() as pw:
        node = Popen(['node','--input-type=module','-e',FIXTURE,str(Path(root,'staff.sqlite'))],
                     cwd=Path(__file__).resolve().parent,stdin=PIPE,stdout=PIPE)
        try:
            info = json.loads(node.stdout.readline())
            browser = pw.chromium.launch()
            try:
                run(browser,info['url'],info['pass'])
            finally:
                browser.close()
        finally:
            node.stdin.close()
            node.wait(timeout=10)
