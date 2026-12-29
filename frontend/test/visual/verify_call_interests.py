"""Profile controls, call reminders, conflict recovery and microphone boundaries."""
import argparse
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright
from service_person_fixture import respond_as_person
from verify_world import StaticApp


def verify(browser, origin, locale, output):
    zh = locale == 'zh-CN'
    page = browser.new_page(locale=locale,has_touch=True,is_mobile=True,reduced_motion='reduce',
                            viewport={'width':390,'height':844} if zh else {'width':320,'height':568})
    page.set_default_timeout(6000)
    page.add_init_script("""window.captureAttempts=0
        if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia=async()=>{
           window.captureAttempts++; throw Error('No microphone in reminder settings')
        }
        localStorage.setItem('elysium.v1', JSON.stringify({theme:navigator.language==='zh-CN'?'day':'night',large:true}))
    """)
    account, session, world, person, conversation = [str(uuid4()) for _ in range(5)]
    profile = dict(id=person,worldId=world,displayName='阿澄' if zh else 'Alexandra Meriwether',
                   relationship='朋友' if zh else 'Friend',story='一起散步' if zh else 'We walked together.',
                   version=1,createdAt='2024-12-12T02:00:00.000Z')
    interests = dict(voice=None,video=None,version=1)
    state = dict(voice='unavailable', step='normal')
    sent, errors = [], []
    page.on('pageerror',lambda error:errors.append(str(error)))

    def handle(route):
        req = route.request
        path = urlsplit(req.url).path
        if not req.url.startswith(origin + '/'):
            return route.abort()
        if not path.startswith('/v1/'):
            return route.continue_()
        if respond_as_person(route,path,account,session,world,profile,conversation,zh):
            return
        if path == '/v1/accounts/me/call-interests':
            assert req.headers['x-xijie-expected-session'] == session
            if req.method == 'PATCH':
                body = req.post_data_json
                assert set(body)=={'kind','registered','version'}
                kind, enabled = body['kind'],body['registered']
                sent.append((kind,enabled,body['version']))
                if state['step']=='conflict':
                    interests['version']+=2
                    return route.fulfill(status=412,json={'error':{'code':'VERSION_CONFLICT'}})
                assert body['version']==interests['version'] and kind in ('voice','video')
                assert bool(interests[kind]) != enabled
                if state['step']=='stale':
                    return route.fulfill(json={'data':interests})
                interests['version']+=1
                interests[kind]='2026-12-12T12:30:00Z' if enabled else None
                if state['step']=='lost':
                    return route.abort()
            return route.fulfill(json={'data':interests})
        if path=='/v1/call-sessions/capabilities':
            assert req.method=='GET' and req.headers['x-xijie-expected-session']==session
            return route.fulfill(json={'data':dict(voice=state['voice'],video='unavailable',maxSeconds=90)})
        if '/call-sessions' in path and req.method!='GET':
            errors.append(path)
        return route.fulfill(json={'data':[],'meta':{'nextCursor':None}})

    def snap(name):
        if output:
            page.evaluate('document.fonts.ready')
            page.screenshot(path=output/f'{locale}-{name}.png',scale='css',animations='disabled')

    def open_profile():
        page.goto(origin)
        page.locator('.meet-conversation').first.tap()
        page.locator('.chat-profile-link').first.tap()
        actions = page.locator('.profile-actions')
        expect(actions).to_be_visible()
        heading = page.locator('.person-profile h1')
        expect(heading).to_have_text(profile['displayName'])
        page.evaluate('document.fonts.ready')
        assert heading.evaluate("""el=>{
            const range=document.createRange()
            range.selectNodeContents(el)
            const lines=Array.from(range.getClientRects())
            return lines.length<=2 && lines.every(line=>line.left>=0 && line.right<=innerWidth) &&
               el.scrollWidth<=el.clientWidth+1 && getComputedStyle(el).textOverflow!=='ellipsis'
        }""")
        assert heading.bounding_box()['y'] + heading.bounding_box()['height'] < actions.bounding_box()['y']
        buttons = actions.get_by_role('button')
        assert len(set(buttons.all_inner_texts()))==3
        assert actions.evaluate('e=>e.scrollWidth<=e.clientWidth+1 && [...e.children].every(b=>b.clientHeight>=44 && b.scrollWidth<=b.clientWidth+1)')
        return actions

    page.route('**/*',handle)
    try:
        actions = open_profile()
        snap('profile-calls')
        voice = actions.get_by_role('button', name='语音提醒' if zh else 'Voice alert')
        expect(voice).to_have_count(1)
        expect(voice).to_contain_text('暂未开放' if zh else 'Not available yet')
        assert sent == [] and page.evaluate('window.captureAttempts===0')
        voice.tap()
        dialog = page.get_by_role('dialog')
        button = lambda name: dialog.get_by_role('button',name=name,exact=True)
        register = button('登记开通提醒' if zh else 'Request a reminder')
        cancel = button('取消开通提醒' if zh else 'Cancel reminder')
        recheck = button('重新读取状态' if zh else 'Check status again')
        expect(dialog).to_contain_text('整个账号' if zh else 'apply to your account')
        state['step']='lost'
        register.evaluate('b=>{b.click();b.click()}')
        expect(recheck).to_be_enabled()
        assert sent==[('voice',True,1)] and interests['video'] is None
        state['step']='normal'
        recheck.tap()
        expect(cancel).to_be_enabled()
        expect(dialog).to_contain_text('本账号已登记语音提醒' if zh else 'voice reminder is on')
        snap('voice-reminder')
        button('视频通话' if zh else 'Video').tap()
        expect(dialog).to_contain_text('实时视频暂未开放' if zh else 'Live video is not available')
        state['step']='conflict'
        register.tap()
        expect(dialog).to_contain_text('提醒设置已有变化' if zh else 'Settings changed')
        expect(register).to_be_enabled()
        assert sent[-1]==('video',True,2) and len(sent)==2
        snap('reminder-conflict')
        state['step']='stale'
        register.tap()
        expect(recheck).to_be_enabled()
        state['step']='normal'
        recheck.tap()
        register.tap()
        expect(cancel).to_be_enabled()
        assert interests['voice'] and interests['video']
        cancel.tap()
        expect(dialog).to_contain_text('已取消本账号的视频提醒' if zh else 'video reminder is off')
        assert interests['voice'] and not interests['video']
        snap('video-off')
        button('关闭' if zh else 'Close').tap()
        expect(dialog).to_have_count(0)
        assert page.evaluate('window.captureAttempts===0')
        state['voice']='ready'
        actions=open_profile()
        expect(actions.get_by_role('button',name='语音选项' if zh else 'Voice options')).to_contain_text(
            '语音可用' if zh else 'Voice available')
        actions.get_by_role('button',name='视频提醒' if zh else 'Video alert').tap()
        expect(dialog).to_contain_text('实时视频暂未开放' if zh else 'Live video is not available')
        expect(register).to_be_enabled()
        button('语音通话' if zh else 'Voice').tap()
        expect(cancel).to_be_enabled()
        expect(button('准备语音通话' if zh else 'Continue to voice call')).to_be_visible()
        expect(dialog).to_contain_text('90')
        snap('voice-ready')
        cancel.tap()
        expect(dialog).to_contain_text('已取消本账号的语音提醒' if zh else 'voice reminder is off')
        assert interests['video'] is None and interests['voice'] is None
        assert len(sent)==6 and not errors,errors
        assert page.evaluate('window.captureAttempts===0')
        print('PASS',locale,'profile, no capture, independent reminders, conflict, lost and stale responses, ready and cancel')
    except Exception:
        snap('failure')
        raise
    finally:
        page.close()
if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('build',type=Path)
    parser.add_argument('--screenshots',type=Path)
    args=parser.parse_args()
    if args.screenshots:
        args.screenshots.mkdir(parents=True, exist_ok=True)
    assert (args.build/'index.html').is_file()
    with ThreadingHTTPServer(('127.0.0.1',0),partial(StaticApp,directory=str(args.build.resolve()))) as server,sync_playwright() as pw:
        Thread(target=server.serve_forever,daemon=True).start()
        browser=pw.chromium.launch()
        try:
            for locale in ['zh-CN','en-US']:
                verify(browser,f'http://127.0.0.1:{server.server_port}',locale,args.screenshots)
        finally:
            browser.close()
            server.shutdown()
