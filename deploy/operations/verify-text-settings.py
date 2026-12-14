"""Use Chromium, the staff server and an isolated control socket. No external requests."""
import json
from pathlib import Path
from secrets import token_hex
from subprocess import PIPE, Popen
from tempfile import TemporaryDirectory
from uuid import uuid4
import sys

from playwright.sync_api import expect, sync_playwright

FIXTURE = r"""
import { randomBytes, randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openAdminStore } from './admin-store.mjs'
import { startAdmin } from './admin-server.mjs'
import { serveTextControl, textControl } from '../../backend/runtime/text-control.mjs'
const dir=process.argv[1], file=join(dir,'staff.sqlite'), pass=randomUUID(), store=openAdminStore(file)
await store.bootstrap('manager',pass)
await store.provision('observer','viewer',pass)
store.close()
const socket=process.platform==='win32'?'\\\\.\\pipe\\elynear-test-'+randomUUID():join(dir,'control.sock')
const masterFile=join(dir,'master')
writeFileSync(masterFile,randomBytes(32),{mode:0o600})
process.env.ELYNEAR_TEXT_POLICY_FILE=join(dir,'policy')
const controller=textControl({vault:join(dir,'vault'),masterFile,fetcher: async (url,options)=>{
  const data = JSON.parse(options.body)
  if (url!=='https://api.openai.com/v1/chat/completions' || data.store!==false ||
      data.messages.length!==1 || data.messages[0].content!=='Reply only with OK.') throw Error('Unexpected probe')
  return Response.json({choices:[{finish_reason:'stop',message:{content:'OK'}}]})
}})
const controlServer=await serveTextControl(controller,socket)
const admin=await startAdmin({file,textSocket:socket,query:async()=>({rows:[]})})
console.log(JSON.stringify({url:admin.url,pass}))
process.stdin.resume()
process.stdin.on('end',async()=>{
  controller.close()
  controlServer.close()
  controlServer.closeAllConnections()
  await admin.close()
})
"""

def verify(browser, url, password, width, shots):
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
    viewer.goto(url + '/text-settings')
    expect(viewer.locator('#workspace')).to_be_visible()
    expect(viewer.locator('#key')).to_have_count(0)
    viewer.close()
    p = login('manager')
    item = p.locator
    p.click('#tabText')
    expect(item('#configuration')).to_be_visible()
    expect(item('#tabText')).to_have_attribute('aria-current', 'page')

    def check(stage):
        expect(item('main')).not_to_have_attribute('aria-busy', 'true')
        p.evaluate('scrollTo(0, 0)')
        if shots:
            shots.mkdir(parents=True, exist_ok=True)
            p.screenshot(path=shots / f'{width}-{stage}.png', full_page=True)
        assert p.evaluate('document.documentElement.scrollWidth <= innerWidth'), (width, stage, 'overflow')
        expect(item('#state')).to_be_visible()

    if width == 1440:
        for w in (320, 390, 440, 650, 651, 661, 700, 701, 768, 1024, 1160, 1161, width):
            p.set_viewport_size({'width': w, 'height': 880})
            expect(item('#opsNavDrawer #panels')).to_have_count(int(w <= 960))
            assert p.evaluate('''() => {
              const nav = document.querySelector('#panels')
              return document.documentElement.scrollWidth <= innerWidth && nav.scrollWidth <= nav.clientWidth
                && [...nav.children].every(link => link.hidden || link.scrollWidth <= link.clientWidth)
            }'''), (w, 'navigation overflow')
    check('locked')
    expect(item('#publish')).to_be_disabled()
    expect(item('#test')).to_be_hidden()
    expect(item('#key')).to_have_attribute('type', 'password')
    key = 'sk-' + token_hex(32)
    p.fill('#key', key)
    p.click('#save')
    expect(item('#test')).to_be_visible()
    expect(item('#key')).to_have_value('')
    expect(item('#publish')).to_be_disabled()
    p.reload()
    expect(item('#test')).to_be_visible()
    expect(item('#key')).to_have_value('')
    assert key not in p.content()
    p.click('#test')
    expect(item('#publish')).to_be_enabled()
    expect(item('#testState')).to_have_text('连接正常')
    check('verified')
    p.select_option('#audience', 'all')
    expect(item('#all')).not_to_be_checked()
    p.click('#publish')
    expect(item('dialog[aria-labelledby=confirmTitle]')).to_be_hidden()
    p.check('#all')
    p.click('#publish')
    expect(item('dialog[aria-labelledby=confirmTitle]')).to_be_visible()
    p.click('dialog [value=cancel]')
    expect(item('#state')).to_have_text('未开放')
    p.select_option('#audience', 'trial')
    p.fill('#accounts', str(uuid4()))
    p.fill('#daily', '15')
    p.fill('#total', '75')
    p.click('#publish')
    expect(item('#detail')).to_contain_text('1 个指定账号')
    p.click('#approve')
    expect(item('#state')).to_have_text('已开放')
    expect(item('#liveSummary')).to_contain_text('每人每天 15 次')
    expect(item('#liveSummary')).to_contain_text('全站每天 75 次')
    check('published')
    p.click('#prepare')
    expect(item('#test')).to_be_visible()
    expect(item('#publish')).to_be_disabled()
    p.click('#discard')
    p.click('#approve')
    expect(item('#prepare')).to_be_visible()
    p.click('#pause')
    p.click('#approve')
    expect(item('#state')).to_have_text('未开放')
    expect(item('#test')).to_be_visible()
    expect(item('#publish')).to_be_disabled()
    p.click('#remove')
    p.click('#approve')
    expect(item('#remove')).to_be_hidden()
    p.reload()
    expect(item('#configuration')).to_be_visible()
    expect(item('#test')).to_be_hidden()
    expect(item('#remove')).to_be_hidden()
    expect(item('#publish')).to_be_disabled()
    p.click('#exit')
    expect(item('#username')).to_be_visible()
    assert not errors, errors
    p.close()
    print('PASS', width, 'role checks, save, test, opt-in, publish, prepare, discard, pause, remove, logout')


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
                        verify(browser, info['url'], info['pass'], width, Path(sys.argv[1]) if len(sys.argv) > 1 else None)
                    finally:
                        node.stdin.close()
                        node.wait(timeout=10)
        finally:
            browser.close()
