"""Distinguish overlapping measures, retry an appeal and review its outcome."""
import argparse
from datetime import datetime, timedelta, timezone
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
    page.add_init_script("""
        localStorage.setItem('elysium.v1', JSON.stringify({theme:navigator.language==='zh-CN'?'day':'night',large:true}))
    """)
    account, session, world, person, conversation = [str(uuid4()) for _ in range(5)]
    profile = dict(id=person,worldId=world,displayName='阿澄' if zh else 'Alexandra Meriwether',
                   relationship='朋友' if zh else 'Friend',story='一起散步' if zh else 'We walked together.',
                   version=1,createdAt='2024-12-12T02:00:00.000Z')
    case_id, earlier_id = str(uuid4()), str(uuid4())
    ref = '#' + case_id[-8:].upper()
    old_ref = '#' + earlier_id[-8:].upper()
    note = '请重新核对图片中的文字。' if zh else 'Please check the text in the image again.'
    reason = '图片可能包含他人的联系信息。' if zh else 'The image may contain someone else’s contact information.'
    started = datetime.now(timezone.utc) - timedelta(days=2)
    def when(days):
        return (started + timedelta(days=days)).isoformat().replace('+00:00','Z')
    record = dict(id=case_id, version=1, action='restrict', sourceType='image', status='active',
                  reason=reason, createdAt=when(0), expiresAt=when(7), appealNote=None,
                  appealDecision=None, resolutionReason=None, canAppeal=True)
    earlier = dict(record, id=earlier_id, status='appealed', expiresAt=when(1),
                   appealNote='已有说明' if zh else 'Earlier appeal', canAppeal=False, expiredWhilePending=True)
    sent, errors = [], []
    page.on('pageerror', lambda error:errors.append(str(error)))

    def handle(route):
        req = route.request
        path = urlsplit(req.url).path
        if not req.url.startswith(origin + '/'):
            return route.abort()
        if not path.startswith('/v1/'):
            return route.continue_()
        if respond_as_person(route,path,account,session,world,profile,conversation,zh):
            return
        base = '/v1/accounts/me/governance'
        if path.startswith(base):
            assert req.headers['x-xijie-expected-session'] == session
            if req.method == 'GET':
                assert path == base
                return route.fulfill(json=dict(data=[record,earlier],page=dict(nextCursor=None),
                    enforcement=dict(suspended=False,publishingRestricted=record['status']!='overturned')))
            assert req.method == 'POST' and path == base + '/' + case_id + '/appeal'
            assert req.post_data_json == dict(note=note)
            sent.append(req.headers['idempotency-key'])
            if len(sent)==1:
                return route.abort()
            assert len(sent)==2 and sent[0]==sent[1]
            record.update(status='appealed',appealNote=note,canAppeal=False,version=2)
            return route.fulfill(status=201,json={'data':record})
        return route.fulfill(json={'data':[],'meta':{'nextCursor':None}})

    def snap(which):
        if output:
            page.screenshot(path=output / f'{locale}-{which}.png')

    def label(cn,en):
        return cn if zh else en

    def button(cn,en):
        return page.get_by_role('button',name=label(cn,en),exact=True)

    page.route('**/*',handle)
    try:
        page.goto(origin+'/')
        page.locator('.app-bottom-nav button').last.tap()
        page.get_by_text(label('账号状态与申诉','Account status and appeals'),exact=True).last.tap()
        dialog = page.get_by_role('dialog').last
        rows = dialog.locator('article')
        expect(rows).to_have_count(2)
        expect(rows.first).to_contain_text(ref)
        expect(rows.last).to_contain_text(old_ref)
        restriction=label('限制期间无法','You cannot post')
        expect(rows.first).to_contain_text(restriction)
        expect(rows.last).not_to_contain_text(restriction)
        expect(rows.last).to_contain_text(label('这项限制已到期','This restriction has ended'))
        assert dialog.evaluate('e=>e.scrollWidth<=e.clientWidth+1')
        snap('appeal-list')
        button('提出申诉','Appeal this decision').tap()
        expect(dialog).to_contain_text(ref)
        expect(dialog).not_to_contain_text(old_ref)
        text = dialog.get_by_role('textbox')
        submit = button('提交申诉','Submit appeal')
        expect(submit).to_be_disabled()
        text.fill(note)
        submit.tap()
        expect(dialog).to_contain_text(label('尚未确认提交成功','Submission is unconfirmed'))
        expect(text).to_have_value(note)
        assert not page.evaluate('note=>JSON.stringify([localStorage,sessionStorage]).includes(note)', note)
        snap('appeal-retry')
        submit.tap()
        expect(dialog).to_contain_text(label('申诉已提交','Appeal submitted'))
        expect(button('提出申诉','Appeal this decision')).to_have_count(0)
        expect(rows.first).to_contain_text(label('申诉审核中','Appeal pending'))
        result = label('复核后已撤销这项限制。','The restriction has been removed after review.')
        record.update(status='overturned',version=3,appealDecision='accept',resolutionReason=result)
        button('刷新状态','Refresh status').tap()
        expect(rows.first).to_contain_text(result)
        expect(rows.first).to_contain_text(label('申诉通过','Appeal accepted'))
        expect(dialog).to_contain_text(label('账号目前没有生效中的功能限制','No account features are currently restricted'))
        rows.first.locator('summary').tap()
        expect(rows.first.get_by_text(note,exact=True)).to_be_visible()
        rows.first.scroll_into_view_if_needed()
        assert dialog.evaluate('e=>e.scrollWidth<=e.clientWidth+1')
        snap('appeal-outcome')
        assert not errors and len(sent)==2
        print('PASS',locale,'simultaneous cases, expiry, private draft, same-key retry and reviewed account')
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
