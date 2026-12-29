"""Exercise a paused search and a lost save receipt on a local service build."""
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit
from uuid import uuid4
import sys

from playwright.sync_api import expect, sync_playwright
from verify_world import StaticApp
from consent_fixture import ConsentFixture


def verify(browser, origin, zh):
    page = browser.new_page(locale='zh-CN' if zh else 'en-US', is_mobile=True, has_touch=True,
                            viewport={'width': 390 if zh else 320, 'height': 844 if zh else 568})
    page.set_default_timeout(5500)
    account, session, draft = [str(uuid4()) for _ in range(3)]
    errors, writes, external_images = [], [], []
    authority = 'ready'
    policies = ConsentFixture(session)
    page.on('pageerror', lambda error: errors.append(str(error)))

    def handle(route):
        req = route.request
        path = urlsplit(req.url).path
        if not req.url.startswith(origin+'/'):
            if req.resource_type == 'image':
                external_images.append(req.url)
            return route.abort()
        if not path.startswith('/v1/'):
            return route.continue_()
        if path == '/v1/operations/resolve':
            assert req.method == 'POST'
            return route.fulfill(json={'campaign': None})
        meta, data = {'nextCursor': None}, []
        if path.startswith('/v1/policies/'):
            assert req.method == 'GET'
            return policies.handle(route)
        if req.method != 'GET':
            assert authority == 'ready'
            assert req.method == 'POST' and path == '/v1/person-drafts'
            assert req.headers.get('x-xijie-expected-session') == session
            writes.append((req.headers['idempotency-key'], req.post_data_json))
            if len(writes) == 1:
                return route.abort('connectionreset')
            data = dict(**req.post_data_json, id=draft, status='draft', version=1, media=[],
                        updatedAt='2026-12-10T02:00:00.000Z')
        elif path == '/v1/accounts/me/consents':
            meta = policies.meta()
            if authority == 'legacy':
                meta['storyStorage']['privateFeedAllowed'] = False
            if authority == 'restricted':
                meta['storyStorage']['allowed'] = False
            if authority == 'off':
                meta['currentDecisions']['private_story_storage'] = 'revoke'
                meta['storyStorage'].update(allowed=False, privateFeedAllowed=False)
        elif path == '/v1/sessions/current':
            data = dict(id=session, accountId=account, expiresAt='2099-12-10T12:00:00.000Z')
        elif path == '/v1/accounts/me':
            data = dict(id=account, displayName='Ari', capabilities=dict(privateStoryDrafts=True))
        route.fulfill(json={'data': data, 'meta': meta})

    def button(cn, en):
        return page.get_by_role('button', name=cn if zh else en, exact=True)

    def enter():
        page.locator('.meet-add').tap()
        page.locator('#meet-actions').get_by_text('寻找 TA' if zh else 'Find them', exact=True).tap()
        expect(page.locator('.seek-console-start')).to_be_visible()

    page.route('**/*', handle)
    page.goto(origin)
    enter()
    external_images.clear()
    button('面容', 'Face').tap()
    expect(page.get_by_text('支持 JPEG、PNG 和 WebP，每张不超过 10 MiB。' if zh else 'JPEG, PNG or WebP, up to 10 MiB each.', exact=True)).to_be_visible()
    expect(page.locator('img[src*="images.unsplash.com"]')).to_have_count(0)
    button('完成', 'Done').tap()
    assert not external_images, external_images
    button('称呼', 'Name').tap()
    name = page.get_by_role('textbox', name='你对 TA 的称呼' if zh else 'What you call them', exact=True)
    name.fill('Kai')
    button('完成', 'Done').tap()
    button('故事', 'Stories').tap()
    story = page.get_by_role('textbox', name='故事' if zh else 'Stories', exact=True)
    story.fill('The blue umbrella')
    page.evaluate("""() => {
      Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'})
      document.dispatchEvent(new Event('visibilitychange'))
      delete document.visibilityState
      document.dispatchEvent(new Event('visibilitychange'))
    }""")
    expect(story).to_have_value('The blue umbrella')
    button('完成', 'Done').tap()
    button('关闭', 'Close').tap()
    button('本次使用期间暂存', 'Keep for this session').tap()
    enter()
    button('故事', 'Stories').tap()
    expect(story).to_have_value('The blue umbrella')
    button('完成', 'Done').tap()
    assert not writes
    button('账号草稿', 'Account drafts').tap()
    for authority in ('ready', 'restricted', 'off', 'legacy'):
        button('资料授权', 'Data permissions').tap()
        sheet = page.get_by_role('dialog').last
        label = {'ready': ('当前已授权保存文字草稿', 'Permission to save is on'),
                 'off': ('当前未授权保存文字草稿', 'Permission to save text drafts is off')}.get(
                     authority, ('原有选择尚未覆盖本次保存范围', 'Your previous choice doesn’t cover the current scope'))
        expect(sheet).to_contain_text(label[0 if zh else 1])
        withdraw = button('收回保存授权', 'Withdraw permission to save')
        expect(withdraw).to_have_count(0 if authority == 'off' else 1)
        links = sheet.get_by_role('link')
        expect(links).to_have_count(2)
        if authority == 'legacy':
            assert links.evaluate_all('links=>links.every(a=>a.getBoundingClientRect().height>=47.5)')
            assert sheet.evaluate('s=>s.scrollWidth<=s.clientWidth+1')
        sheet.get_by_role('button', name='关闭' if zh else 'Close', exact=True).tap()
        expect(button('保存草稿', 'Save draft')).to_be_enabled()
    page.get_by_role('dialog').last.get_by_role('button', name='关闭' if zh else 'Close', exact=True).tap()
    button('保存资料并预览', 'Save and preview').tap()
    review = page.get_by_role('dialog').last
    expect(review).to_contain_text('保存人物资料' if zh else 'Save character details')
    review.locator('summary').filter(has_text='查看详细条款' if zh else 'Read the detailed terms').tap()
    expect(review).to_contain_text('Fixture terms for private_story_storage')
    button('稍后决定，返回编辑', 'Not now, back to editing').tap()
    button('故事', 'Stories').tap()
    expect(story).to_have_value('The blue umbrella')
    button('完成', 'Done').tap()
    assert not writes and not policies.grants
    authority = 'ready'
    button('账号草稿', 'Account drafts').tap()
    button('保存草稿', 'Save draft').tap()
    retry = button('重试', 'Retry')
    expect(retry).to_be_visible()
    page.evaluate("window.dispatchEvent(new Event('online'))")
    assert len(writes) == 1
    retry.tap()
    expect(page.get_by_text('草稿已存入当前账号。' if zh else 'Draft saved to your account.', exact=True)).to_be_visible()
    assert len(writes) == 2 and writes[0] == writes[1]
    assert writes[0][1] == {'displayName': 'Kai', 'story': 'The blue umbrella'}
    assert not errors, errors
    page.close()
    print('PASS', 'zh-CN' if zh else 'en-US', 'pause, remount, visibility and lost save receipt')


if __name__ == '__main__':
    root = Path(sys.argv[1]).resolve()
    assert (root / 'index.html').is_file()
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(StaticApp, directory=str(root))) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch()
        try:
            for zh in (True, False):
                verify(browser, f'http://127.0.0.1:{server.server_port}', zh)
        finally:
            browser.close()
            server.shutdown()
