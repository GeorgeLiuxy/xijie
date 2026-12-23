"""Service build touch tests. Synthetic, session-bound routes, no external API requests."""
import argparse
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright
from verify_world import StaticApp
from service_person_fixture import respond_as_person
from consent_fixture import ConsentFixture


def verify(browser, origin, locale, output):
    zh = locale == 'zh-CN'
    account, session, world, person, conversation = [str(uuid4()) for _ in range(5)]
    profile = dict(id=person, worldId=world, displayName='阿澄' if zh else 'Kai',
                   relationship='朋友' if zh else 'Friend', story='一起散步' if zh else 'We walked together.',
                   version=1, birthMonthDay='12-13', createdAt='2024-12-12T02:00:00.000Z')
    root = '/v1/persons/' + person + '/letters'
    records, writes, errors = [], [], []
    policy = dict(replyAvailable=False, replyPermissionRequired=True)
    cases = dict(step='storage')
    consent = ConsentFixture(session)
    stamp = '2026-12-12T16:01:00Z'

    def handle(route):
        req = route.request
        path = urlsplit(req.url).path
        if not req.url.startswith(origin + '/'):
            return route.abort()
        if not path.startswith('/v1/'):
            return route.continue_()
        data, meta = [], dict(nextCursor=None)
        if consent.handle(route):
            if cases['step'] == 'storage' and 'private_letter_storage' in consent.grants:
                cases['step'] = 'save'
            if cases['step'] == 'ask' and 'production_model_execution' in consent.grants:
                policy.update(replyAvailable=True, replyPermissionRequired=False)
                cases['step'] = 'refuse'
            return
        if respond_as_person(route,path,account,session,world,profile,conversation,zh):
            return
        if path == root:
            assert req.headers['x-xijie-expected-session'] == session
            if req.method == 'GET':
                if cases['step']=='storage':
                    return route.fulfill(status=403,json={'error':{'code':'LETTER_STORAGE_PERMISSION_REQUIRED'}})
                meta.update(policy)
                data = records
            else:
                assert req.method == 'POST'
                command = req.post_data_json
                assert command['clientLetterId'] == req.headers['idempotency-key']
                assert 'private_letter_storage' in consent.grants
                if command['replyMode'] != 'none':
                    assert 'person_letter_replies' in consent.grants and 'production_model_execution' in consent.grants
                writes.append(command)
                if cases['step'] == 'refuse':
                    policy.update(replyAvailable=False, replyPermissionRequired=True)
                    return route.fulfill(status=403, headers={'X-Xijie-Rejected-Letter': command['clientLetterId']},
                                         json={'error': {'code':'LETTER_REPLY_PERMISSION_REQUIRED'}})
                old = next((r for r in records if r['clientLetterId'] == command['clientLetterId']), None)
                if old:
                    assert writes[-2] == command
                    data = old
                else:
                    data = dict(**command, id=str(uuid4()), version=1, unread=False, personId=person, createdAt=stamp)
                    if command['replyMode'] == 'next_morning':
                        assert command['timeZone'] == 'Asia/Shanghai'
                        data.update(replyAt='2026-12-13T00:00:00Z', replyJobId=str(uuid4()), replyJobState='queued')
                    else:
                        assert command['replyMode'] == 'none' and 'timeZone' not in command
                    records.insert(0, data)
                    if cases['step']=='lost':
                        return route.abort()
        elif path.startswith(root + '/') and req.method != 'GET':
            raise AssertionError(path)
        return route.fulfill(json={'data': data, 'meta': meta})

    def start(zone):
        page = browser.new_page(locale=locale, is_mobile=True, has_touch=True, reduced_motion='reduce',
                                timezone_id=zone, viewport={'width':390,'height':844} if zh else {'width':320,'height':568})
        page.set_default_timeout(6500)
        page.clock.set_fixed_time(stamp)
        page.add_init_script("localStorage.setItem('elysium.v1',JSON.stringify(" +
                             ("{theme:'day'}" if zh else "{theme:'night',large:true}") + "))")
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.route('**/*', handle)
        page.goto(origin)
        return page

    def snap(name):
        if output:
            page.evaluate('document.fonts.ready')
            page.screenshot(path=output / f'{locale}-{name}.png', animations='disabled', scale='css')

    def inbox():
        page.locator('.meet-conversation').first.tap()
        page.locator('.chat-profile-link').first.tap()
        page.locator('.person-profile').get_by_role('button', name='信匣' if zh else 'Letterbox').first.tap()
        return page.get_by_role('dialog', name='信匣' if zh else 'Letterbox', exact=True)

    page = start('Asia/Shanghai')
    try:
        page.locator('.app-bottom-nav button').last.tap()
        page.locator('.me-days').tap()
        page.locator('.dates-actions button').first.tap()
        compose = page.locator('.letter-layout')
        text = compose.locator('textarea')
        switch = compose.get_by_role('switch')
        seal = compose.locator('.letter-seal')
        expect(compose).to_contain_text('保存时再确认' if zh else 'Keep writing')
        expect(switch).to_be_enabled()
        expect(switch).to_have_attribute('aria-checked','false')
        one = '今天是你的生日。想把这句话悄悄留下。' if zh else 'It’s your birthday. I just wanted to write that down.'
        text.fill(one)
        expect(seal).to_be_enabled()
        expect(seal).to_contain_text('只保存到信匣' if zh else 'Save to letterbox only')
        assert not writes and not consent.grants
        assert not [path for path, _ in consent.calls if '/policies/' in path]
        seal.tap()
        dialog = page.get_by_role('dialog', name='把信留在信匣' if zh else 'Keep this letter', exact=True)
        primary = dialog.locator('.me-primary')
        expect(primary).to_be_enabled()
        expect(primary).to_have_text('同意并保存原信' if zh else 'Allow and save letter')
        expect(dialog).not_to_contain_text('OpenAI')
        expect(primary).to_be_in_viewport(ratio=0.99)
        assert not writes and not consent.grants
        assert dialog.evaluate('el=>el.scrollWidth<=el.clientWidth+1')
        snap('storage-choice')
        dialog.locator('summary').click()
        expect(dialog.locator('.me-privacy-document-part')).to_have_count(2)
        expect(dialog).to_contain_text('Fixture terms for private_letter_storage')
        expect(primary).to_be_in_viewport(ratio=0.99)
        dialog.locator('summary').click()
        dialog.get_by_role('button',name='暂不开启，返回' if zh else 'Not now',exact=True).tap()
        expect(dialog).to_have_count(0)
        expect(text).to_have_value(one)
        assert not writes and not consent.grants
        assert compose.evaluate('el=>el.scrollWidth<=el.clientWidth+1')
        seal.scroll_into_view_if_needed()
        snap('letter-only')
        seal.tap()
        primary.tap()
        expect(text).to_have_count(0)
        assert consent.grants == ['private_letter_storage'], consent.grants
        assert len(writes)==1 and writes[0]['replyMode']=='none'
        cases['step']='ask'
        page.reload()
        box = inbox()
        expect(box).to_contain_text(one)
        write = box.get_by_role('button',name='写一封信' if zh else 'Write a letter',exact=True)
        write.tap()
        expect(switch).to_be_enabled()
        expect(switch).to_have_attribute('aria-checked','false')
        switch.tap()
        two = '又坐了一次渡船。' if zh else 'I took the ferry again.'
        text.fill(two)
        expect(compose).to_contain_text('寄出前会请你确认' if zh else 'Review AI replies')
        seal.tap()
        reply = page.get_by_role('dialog', name='请 TA 回一封信' if zh else 'Ask for a reply', exact=True)
        expect(reply.locator('.me-primary')).to_be_enabled()
        expect(reply).to_contain_text('OpenAI')
        expect(reply.locator('.me-primary')).to_be_in_viewport(ratio=0.99)
        expect(reply.locator('summary')).to_be_in_viewport(ratio=0.95)
        assert reply.evaluate('el=>el.scrollWidth<=el.clientWidth+1')
        assert len(writes)==1 and consent.grants == ['private_letter_storage']
        snap('reply-choice')
        reply.locator('.me-primary').tap()
        expect(reply).to_have_count(0)
        expect(text).to_be_editable()
        expect(text).to_have_value(two)
        expect(seal).to_be_enabled()
        assert consent.grants == ['private_letter_storage','person_letter_replies','production_model_execution']
        expect(compose).to_contain_text('寄出前会请你确认' if zh else 'Review AI replies')
        assert len(records)==1
        switch.tap()
        cases['step']='save'
        seal.tap()
        expect(box).to_contain_text(two)
        expect(text).to_have_count(0)
        assert len(records)==2 and writes[1]['clientLetterId']!=writes[2]['clientLetterId']
        policy.update(replyAvailable=False,replyPermissionRequired=False)
        page.evaluate("window.dispatchEvent(new Event('focus'))")
        write.tap()
        retry = compose.get_by_role('button',name='重新查询回信是否可用' if zh else 'Check reply availability again')
        expect(retry).to_be_visible()
        three = '等明早再写吧。' if zh else 'Tomorrow morning is fine.'
        text.fill(three)
        policy.update(replyAvailable=True)
        retry.tap()
        expect(switch).to_be_enabled()
        expect(text).to_have_value(three)
        switch.tap()
        cases['step']='lost'
        seal.evaluate('el=>{el.click();el.click()}')
        expect(seal).to_contain_text('按原选择重试' if zh else 'Retry this letter')
        expect(text).not_to_be_editable()
        assert len(records)==3 and len(writes)==4
        compose.get_by_role('button',name='关闭' if zh else 'Close',exact=True).tap()
        write.tap()
        expect(text).to_have_value(three)
        seal.scroll_into_view_if_needed()
        assert compose.evaluate('el=>el.scrollWidth<=el.clientWidth+1')
        expect(compose).to_contain_text('原时区' if zh else 'original time zone')
        expect(text).to_be_in_viewport()
        expect(seal).to_be_in_viewport(ratio=0.99)
        assert seal.evaluate('el=>el.scrollWidth<=el.clientWidth+1')
        snap('letter-retry')
        seal.tap()
        expect(text).to_have_count(0)
        expect(box).to_contain_text(three)
        assert len(records)==3 and len(writes)==5 and writes[-2]==writes[-1]
        page.close()
        page = start('America/Los_Angeles')
        box = inbox()
        expect(box).to_contain_text('你这里是' if zh else 'Your time is')
        expect(box).to_contain_text('8:00')
        expect(box).to_contain_text('16:00' if zh else '4:00')
        snap('letter-travel')
        records[0].update(replyJobState='blocked',failure=dict(code='AUTHORIZATION_CHANGED',retryable=False))
        page.evaluate("window.dispatchEvent(new Event('focus'))")
        expect(box).to_contain_text('本次回信已停止' if zh else 'This reply has stopped')
        expect(box).to_contain_text(three)
        assert len(writes)==5 and not errors, errors
        assert consent.grants == ['private_letter_storage','person_letter_replies','production_model_execution']
        print('PASS',locale,'date to letterbox, refusal, save, resume, lost response, travel, withdrawal')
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
