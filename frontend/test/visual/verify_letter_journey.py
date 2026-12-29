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
        if cases.get('offline') and path == '/v1/policies/current':
            return route.fulfill(status=503, json={'error': {'code': 'UNAVAILABLE'}})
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
                if cases['step'] in ('storage','withdrawn'):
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
        recover = '查看以前的信' if zh else 'Access earlier letters'
        empty = inbox()
        expect(empty).to_contain_text('可以先写信' if zh else 'Write a letter')
        expect(empty.get_by_role('button',name=recover)).to_have_count(0)
        assert not consent.grants and not writes
        snap('unused-letterbox')
        page.reload()
        page.locator('.app-bottom-nav button').last.tap()
        page.locator('.me-days').tap()
        page.locator('.dates-actions button').first.tap()
        compose = page.locator('.letter-layout')
        text = compose.locator('textarea')
        reply_option = compose.get_by_role('radio', name='请求 AI 回信' if zh else 'Ask for an AI reply')
        save_option = compose.get_by_role('radio', name='仅保存原信' if zh else 'Save letter only')
        seal = compose.locator('.letter-seal')
        expect(compose).to_contain_text('私密保存在你的账号里' if zh else 'keeps letters and read status private')
        expect(reply_option).to_be_enabled()
        expect(reply_option).not_to_be_checked()
        expect(save_option).to_be_checked()
        one = '今天是你的生日。想把这句话悄悄留下。' if zh else 'It’s your birthday. I just wanted to write that down.'
        text.fill(one)
        expect(seal).to_be_enabled()
        expect(seal).to_contain_text('只保存到信匣' if zh else 'Save to letterbox only')
        assert not writes and not consent.grants
        assert not [path for path, _ in consent.calls if '/policies/' in path]
        # A save is already the user's deliberate choice. No sheet between
        # this control and saving a first private letter. No optional AI purpose.
        assert compose.evaluate('el=>el.scrollWidth<=el.clientWidth+1')
        seal.scroll_into_view_if_needed()
        expect(seal).to_be_in_viewport(ratio=0.98)
        snap('letter-only')
        dialog = page.get_by_role('dialog', name='把信留在信匣' if zh else 'Keep this letter', exact=True)
        cases['offline'] = True
        seal.tap()
        expect(page.get_by_text('暂时无法保存' if zh else 'Unable to save right now',exact=False)).to_be_visible()
        expect(text).to_have_value(one)
        expect(text).to_be_editable()
        expect(dialog).to_have_count(0)
        assert not writes and not consent.grants
        cases['offline'] = False
        seal.tap()
        expect(text).to_have_count(0)
        expect(dialog).to_have_count(0)
        assert consent.grants == ['private_letter_storage'], consent.grants
        assert len(writes)==1 and writes[0]['replyMode']=='none'
        expect(page.locator('.dates-actions button').first).to_be_visible()
        expect(page.locator('.chat-header')).to_have_count(0)
        cases['step']='ask'
        page.reload()
        box = inbox()
        expect(box).to_contain_text(one)
        write = box.get_by_role('button',name='写一封信' if zh else 'Write a letter',exact=True)
        write.tap()
        expect(reply_option).to_be_enabled()
        expect(reply_option).not_to_be_checked()
        expect(save_option).to_be_checked()
        reply_option.check()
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
        save_option.check()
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
        expect(reply_option).to_be_enabled()
        expect(text).to_have_value(three)
        reply_option.check()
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
        # A prior withdrawal has its own recovery route. A save alone can
        # neither renew it nor accidentally send the new draft.
        cases['step'] = 'withdrawn'
        consent.versions['private_letter_storage'] += 1
        consent.decisions['private_letter_storage'] = 'revoke'
        page.reload()
        box = inbox()
        expect(box.get_by_role('button',name=recover)).to_be_visible()
        expect(box).not_to_contain_text(three)
        box.get_by_role('button',name='写一封信' if zh else 'Write a letter',exact=True).tap()
        text = page.locator('.letter-layout textarea')
        reply_option = page.locator('.letter-layout input[value="reply"]')
        save_option = page.locator('.letter-layout input[value="save"]')
        expect(save_option).to_be_checked()
        expect(reply_option).not_to_be_checked()
        draft = '先想一想。' if zh else 'Let me think.'
        text.fill(draft)
        page.locator('.letter-seal').tap()
        review = page.get_by_role('dialog', name='把信留在信匣' if zh else 'Keep this letter', exact=True)
        expect(review.locator('.me-primary')).to_be_enabled()
        snap('restore-letter-storage')
        review.get_by_role('button',name='暂不开启，返回' if zh else 'Not now',exact=True).tap()
        expect(review).to_have_count(0)
        expect(text).to_have_value(draft)
        assert consent.decisions['private_letter_storage'] == 'revoke'
        assert len(writes) == 5 and len(records) == 3 and len(consent.grants) == 3 and not errors
        print('PASS',locale,'unused inbox, direct save, AI choice, refusal, lost response, travel, withdrawn storage, retained draft')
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
