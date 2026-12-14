"""Use Chromium, the staff server and an isolated control socket. No external requests."""
import json
from pathlib import Path
from secrets import token_hex
from subprocess import PIPE, Popen
from tempfile import TemporaryDirectory
from uuid import uuid4
import sys
import time

from playwright.sync_api import expect, sync_playwright

FIXTURE = r"""
import { randomBytes, randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openAdminStore } from './admin-store.mjs'
import { startAdmin } from './admin-server.mjs'
import { serveMemoryControl, memoryControl } from '../../backend/runtime/memory-control.mjs'
const dir=process.argv[1], file=join(dir,'staff.sqlite'), pass=randomUUID(), store=openAdminStore(file)
await store.bootstrap('manager',pass)
await store.provision('observer','viewer',pass)
store.close()
const socket=process.platform==='win32'?'\\\\.\\pipe\\elynear-test-'+randomUUID():join(dir,'control.sock')
const masterFile=join(dir,'master')
writeFileSync(masterFile,randomBytes(32),{mode:0o600})
process.env.ELYNEAR_MEMORY_POLICY_FILE=join(dir,'policy')
process.env.ELYNEAR_MEMORY_OBSERVATION_FILE=join(dir,'observation')
const controller=memoryControl({vault:join(dir,'vault'),masterFile})
const controlServer=await serveMemoryControl(controller,socket)
const admin=await startAdmin({file,memorySocket:socket,query:async()=>({rows:[]})})
console.log(JSON.stringify({url:admin.url,pass}))
process.stdin.resume()
process.stdin.on('end',async()=>{
  controller.close()
  controlServer.close()
  controlServer.closeAllConnections()
  await admin.close()
})
"""

def verify(browser, url, password, width, shots, root):
    errors = []
    def login(name):
        page = browser.new_page(viewport={'width': width, 'height': 880}, service_workers='block',
                                is_mobile=width < 600, has_touch=width < 600, locale='zh-CN')
        page.set_default_timeout(6000)
        page.on('pageerror', lambda err: errors.append(type(err).__name__))
        page.route('**/*', lambda route: route.continue_() if route.request.url.startswith(url + '/') else route.abort())
        page.goto(url)
        page.fill('#username', name)
        page.fill('#password', password)
        page.click('#connect')
        expect(page.locator('#workspace')).to_be_visible()
        if page.locator('#opsMenuToggle').is_visible():
            page.locator('#opsMenuToggle').click()
        expect(page.locator('#tabUsers')).to_be_visible()
        return page

    viewer = login('observer')
    expect(viewer.locator('#tabText')).to_be_hidden()
    viewer.goto(url + '/memory-settings')
    expect(viewer.locator('#workspace')).to_be_visible()
    expect(viewer.locator('#key')).to_have_count(0)
    viewer.close()
    p = login('manager')
    item = p.locator
    p.click('#tabText')
    p.get_by_role('navigation',name='AI 配置').get_by_role('link',name='自动长期记忆').click()
    expect(item('#configuration')).to_be_visible()
    expect(item('#panels [aria-current=page]')).to_have_count(1)
    expect(item('#tabMemory')).to_have_attribute('aria-current','page')
    expect(item('#switch')).to_be_disabled()
    expect(item('#observation')).to_be_hidden()
    expect(item('#key')).to_have_attribute('type','password')
    expect(item('#scopeMode')).to_have_value('selected')
    key = 'sk-' + token_hex(32)
    account = str(uuid4())
    def check(stage):
        expect(item('main')).not_to_have_attribute('aria-busy','true')
        assert p.evaluate('document.documentElement.scrollWidth <= innerWidth'), (width,stage)
        if shots:
            shots.mkdir(parents=True, exist_ok=True)
            p.screenshot(path=shots/f'memory-{width}-{stage}.png',full_page=True)
    check('paused')
    p.fill('#key',key)
    p.select_option('#modelChoice','gpt-4.1-nano')
    p.fill('#accounts','*')
    p.click('#save')
    expect(item('#feedbackText')).to_contain_text('完整')
    p.fill('#accounts',account)
    p.fill('#daily','3')
    p.fill('#total','12')
    p.click('#save')
    expect(item('#switch')).to_be_enabled()
    expect(item('#key')).to_have_value('')
    p.reload()
    expect(item('#accounts')).to_have_value(account)
    expect(item('#modelChoice')).to_have_value('gpt-4.1-nano')
    expect(item('#switch')).to_have_attribute('aria-checked','false')
    p.click('#switch')
    expect(item('#confirmTitle')).to_contain_text('指定账号')
    expect(item('#detail')).to_contain_text('每天共 12 次')
    p.click('dialog [value=cancel]')
    expect(item('#state')).to_have_text('已暂停')
    p.click('#switch')
    p.click('#approve')
    expect(item('#state')).to_have_text('已开启')
    expect(item('#observationInfo')).to_have_text('等待本期回访数据。')
    policy = json.loads((root/'policy').read_text(encoding='utf8'))
    (root/'observation').write_text(json.dumps({'revision':policy['revision'], 'generatedAt':int(time.time()*1000),
        'participants':1,'returnedDay':1,'returnedWeek':0,'recalledDay':1,'recalledWeek':0}))
    p.click('#refresh')
    expect(item('#observationRows')).to_be_visible()
    expect(item('#returnedDay')).to_have_text('1')
    expect(item('#recalledWeek')).to_have_text('0')
    check('enabled')
    p.fill('#total','13')
    p.select_option('#scopeMode','all_authorized')
    expect(item('#accountList')).to_be_hidden()
    expect(item('#accounts')).to_be_disabled()
    expect(item('#liveSummary')).to_contain_text('当前生效')
    expect(item('#liveSummary')).to_contain_text('指定账号')
    p.click('#save')
    expect(item('#confirmTitle')).to_contain_text('暂停')
    p.click('dialog [value=cancel]')
    expect(item('#state')).to_have_text('已开启')
    assert json.loads((root/'policy').read_text(encoding='utf8')) == policy
    p.select_option('#scopeMode','selected')
    expect(item('#accounts')).to_have_value(account)
    p.select_option('#scopeMode','all_authorized')
    p.click('#save')
    p.click('#approve')
    expect(item('#state')).to_have_text('已暂停')
    expect(item('#liveSummary')).to_contain_text('下次开启')
    assert not (root/'policy').exists()
    p.reload()
    expect(item('#scopeMode')).to_have_value('all_authorized')
    expect(item('#accounts')).to_be_hidden()
    expect(item('#total')).to_have_value('13')
    p.click('#switch')
    expect(item('#confirmTitle')).to_contain_text('所有已授权用户')
    expect(item('#detail')).to_contain_text('每天共 13 次')
    p.click('dialog [value=cancel]')
    expect(item('#state')).to_have_text('已暂停')
    p.click('#switch')
    p.click('#approve')
    expect(item('#state')).to_have_text('已开启')
    expect(item('#liveSummary')).to_contain_text('当前生效')
    expect(item('#liveSummary')).to_contain_text('所有已授权用户')
    policy = json.loads((root/'policy').read_text(encoding='utf8'))
    assert policy['scopeMode'] == 'all_authorized' and policy['accounts'] == []
    (root/'observation').write_text(json.dumps({'revision':policy['revision'], 'generatedAt':int(time.time()*1000),
        'participants':64,'returnedDay':6,'returnedWeek':3,'recalledDay':2,'recalledWeek':1}))
    p.click('#refresh')
    expect(item('#observationInfo')).to_contain_text('64 人')
    check('all-authorized')
    p.select_option('#scopeMode','selected')
    expect(item('#accounts')).to_have_value(account)
    expect(item('#state')).to_have_text('已开启')
    p.click('#save')
    p.click('#approve')
    expect(item('#state')).to_have_text('已暂停')
    p.click('#switch')
    expect(item('#confirmTitle')).to_contain_text('指定账号')
    p.click('#approve')
    expect(item('#state')).to_have_text('已开启')
    policy = json.loads((root/'policy').read_text(encoding='utf8'))
    assert policy['scopeMode'] == 'selected' and policy['accounts'] == [account]
    p.click('#switch')
    p.click('#approve')
    expect(item('#state')).to_have_text('已暂停')
    p.click('#remove')
    p.click('#approve')
    expect(item('#remove')).to_be_hidden()
    p.reload()
    expect(item('#switch')).to_be_disabled()
    expect(item('#accounts')).to_have_value('')
    expect(item('#scopeMode')).to_have_value('selected')
    assert key not in p.content()
    p.click('#exit')
    expect(item('#username')).to_be_visible()
    assert not errors, errors
    p.close()
    print('PASS', width, 'role, configure, confirm, enable, pause, revise, remove, reload, logout')


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        try:
            for width in (1440, 390, 320):
                with TemporaryDirectory() as root:
                    node = Popen(['node', '--input-type=module', '-e', FIXTURE, root],
                                 cwd=Path(__file__).resolve().parent, stdin=PIPE, stdout=PIPE)
                    try:
                        info = json.loads(node.stdout.readline())
                        verify(browser, info['url'], info['pass'], width, Path(sys.argv[1]) if len(sys.argv) > 1 else None,Path(root))
                    finally:
                        node.stdin.close()
                        node.wait(timeout=10)
        finally:
            browser.close()
