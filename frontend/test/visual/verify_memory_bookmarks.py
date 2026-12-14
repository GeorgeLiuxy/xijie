"""Touch checks with local fixtures on a service build. No live accounts or models.

python frontend/test/visual/verify_memory_bookmarks.py path/to/build [--screenshots path/to/output]
"""
import argparse
import json
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright
from verify_world import StaticApp


def verify(browser, origin, locale, screenshots, compact):
    zh = locale == 'zh-CN'
    page = browser.new_page(locale=locale, is_mobile=True, has_touch=True, reduced_motion='reduce',
                            timezone_id='Asia/Shanghai', viewport={'width': 320, 'height': 568} if compact else
                            {'width': 390 if zh else 320, 'height': 844 if zh else 640})
    page.set_default_timeout(6000)
    page.clock.set_fixed_time('2026-12-12T10:08:00+08:00')
    theme = 'day' if zh else 'night'
    page.add_init_script(f"localStorage.setItem('elysium.v1', JSON.stringify({{theme:'{theme}',large:{str(compact).lower()}}}))")
    account, session, world, pid, conversation = [str(uuid4()) for _ in range(5)]
    key = 'xijie.memory.bookmark.v1.' + account + '.items'
    now = '2026-12-12T02:00:00.000Z'
    name = '阿澄' if zh else 'Alexandra Meriwether' if compact else 'Kai'
    person = dict(id=pid, worldId=world, displayName=name, relationship='朋友' if zh else 'Friend',
                  story='我们常去河边散步。' if zh else 'We often walked by the river.', version=1, createdAt=now)
    items = [('夏天的第一勺', '每到夏天，你就把西瓜最中间那一勺挖给我。还会把小银勺提前放进冰箱。'),
             ('夜航', '我们坐了最后一班渡船。靠岸时刚好能看见月亮。')] if zh else [
             ('The first bite of summer', 'Each summer you saved me the sweetest bite. You chilled the little silver spoon first.'),
             ('The last ferry', 'We took the last ferry. As we reached the shore, we could see the moon.')]
    records = [dict(id=str(uuid4()), personId=pid, title=title, body=body, origin='manual',
                    version=1, confirmedAt=now) for title, body in items]
    records[1]['confirmedAt'] = '2026-12-11T02:00:00.000Z'
    if compact:
        records[1]['source'] = dict(kind='message', messageId=str(uuid4()), authorKind='self', createdAt=now)
    root = f'/v1/persons/{pid}/memories'
    reads, writes, errors = [], [], []
    denied = False
    page.on('pageerror', lambda error: errors.append(str(error)))

    def handle(route):
        req = route.request
        path = urlsplit(req.url).path
        if not req.url.startswith(origin + '/'):
            return route.abort()
        if not path.startswith('/v1/'):
            return route.continue_()
        data, meta = [], dict(nextCursor=None)
        if req.method != 'GET':
            writes.append((req.method, path))
        if path == '/v1/sessions/current':
            data = dict(id=session, accountId=account, expiresAt='2099-12-10T12:00:00Z')
        elif path == '/v1/accounts/me':
            data = dict(id=account, displayName='小禾' if zh else 'Ari', capabilities=dict(privateStoryDrafts=True))
        elif path == '/v1/accounts/me/consents':
            meta.update(directChatModelAvailable=True, aiTextProcessing=dict(allowed=False, authorizationVersion=1),
                        currentAuthorizationVersions=dict(ai_text_processing=1), currentDecisions={},
                        storyStorage=dict(allowed=True))
        elif path == '/v1/operations/resolve':
            return route.fulfill(json={'campaign': None})
        elif path == '/v1/persons':
            data = [person]
        elif path == '/v1/worlds':
            data = [dict(id=world, code='tide', enabled=True)]
        elif path == '/v1/notifications':
            meta.update(totalCount=0, unreadCount=0)
        elif path == '/v1/conversations' and req.method == 'POST':
            data = dict(id=conversation, personId=pid, kind='direct', canSend=True)
        elif path.startswith(root):
            assert req.headers.get('x-xijie-expected-session') == session
            reads.append(path)
            if path == root:
                data = records
            elif denied:
                return route.fulfill(status=403, json={'error': {'code': 'NOT_ALLOWED'}})
            else:
                data = next(item for item in records if path == root + '/' + item['id'])
        return route.fulfill(json={'data': data, 'meta': meta})

    def snap(label):
        if screenshots:
            page.evaluate('document.fonts.ready')
            page.screenshot(path=screenshots / f'{locale}-{label}.png', scale='css', animations='disabled')

    def stored():
        return page.evaluate('key => localStorage.getItem(key)', key)

    def open_profile():
        page.locator('.meet-conversation').first.tap()
        page.locator('.chat-profile-link').first.tap()
        page.get_by_role('button', name='记忆 2' if zh else 'Memories 2', exact=True).tap()

    page.route('**/*', handle)
    try:
        page.goto(origin)
        open_profile()
        directory = page.get_by_role('dialog', name='记忆' if zh else 'Memories', exact=True)
        rows = directory.locator('.memory-directory-entry')
        only = directory.locator('.memory-filters button').last
        reader = page.get_by_role('dialog', name='回忆原文' if zh else 'Original memory', exact=True)
        toggle = reader.locator('.memory-bookmark-action button')
        close = reader.locator('[data-context-close]')
        expect(rows).to_have_count(2)
        only.tap()
        expect(rows).to_have_count(0)
        expect(directory).to_contain_text('这里还没有书签' if zh else 'No bookmarks yet')
        directory.locator('.memory-filters button').first.tap()
        baseline = writes.copy()
        rows.filter(has_text=items[1][0]).tap()
        expect(toggle).to_have_attribute('aria-pressed', 'false')
        expect(reader.get_by_role('button', name='记忆操作' if zh else 'Memory actions')).to_be_visible()
        expect(reader.get_by_role('button', name='用这段回忆写信' if zh else 'Write from this memory')).to_be_visible()
        assert stored() is None
        toggle.tap()
        expect(toggle).to_have_attribute('aria-pressed', 'true')
        assert json.loads(stored()) == [[pid, records[1]['id']]]
        assert reader.evaluate('el => el.scrollWidth <= el.clientWidth')
        assert toggle.evaluate('el => el.getBoundingClientRect().right <= innerWidth')
        snap('bookmark-reader')
        page.evaluate('history.back()')
        expect(rows).to_have_count(2)
        expect(only).to_be_in_viewport()
        snap('bookmark-all')
        only.tap()
        expect(rows).to_have_count(1)
        expect(rows).to_contain_text(items[1][0])
        snap('bookmarks')
        assert writes == baseline
        reads.clear()
        page.reload()
        expect(page.locator('.meet-conversation').first).to_be_visible()
        shortcut = page.locator('.today-choice')
        expect(shortcut).to_contain_text('上次的书签' if zh else 'Latest bookmark')
        expect(shortcut).not_to_contain_text(items[1][0])
        expect(shortcut).not_to_contain_text(items[1][1])
        assert not reads, 'Home loaded private memories just to locate bookmarks'
        snap('bookmark-home')
        page.get_by_role('button', name='隐藏消息摘要' if zh else 'Hide message previews').tap()
        expect(shortcut).to_have_count(0)
        page.get_by_role('button', name='显示消息摘要' if zh else 'Show message previews').tap()
        expect(shortcut).to_be_visible()
        page.get_by_role('button', name='搜索人物或消息' if zh else 'Search people or messages').tap()
        expect(shortcut).to_have_count(0)
        page.locator('.meet-search-cancel').tap()
        expect(shortcut).to_be_visible()
        assert not reads
        shortcut.tap()
        expect(only).to_have_attribute('aria-pressed', 'true')
        expect(rows).to_have_count(1)
        rows.first.tap()
        expect(toggle).to_have_attribute('aria-pressed', 'true')
        toggle.tap()
        expect(toggle).to_have_attribute('aria-pressed', 'false')
        assert stored() is None
        close.tap()
        expect(rows).to_have_count(0)
        expect(only).to_be_focused()
        directory.locator('.memory-filters button').first.tap()
        expect(rows).to_have_count(2)
        directory.get_by_role('button', name='关闭' if zh else 'Close', exact=True).tap()
        page.locator('.person-profile').get_by_role('button', name='返回' if zh else 'Back', exact=True).tap()
        expect(shortcut).to_be_visible()
        expect(shortcut).not_to_contain_text('上次的书签' if zh else 'Latest bookmark')
        open_profile()
        rows.filter(has_text=items[0][0]).tap()
        toggle.tap()
        close.tap()
        only.tap()
        denied = True
        rows.first.tap()
        expect(reader).to_have_count(0)
        expect(rows).to_have_count(0)
        assert stored() is None and not errors, errors
        print('PASS', locale, 'large text' if compact else 'regular', 'bookmark, device IDs, back, reload, unmark, access loss')
    except Exception:
        snap('failure-bookmarks')
        raise
    finally:
        page.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('build', type=Path)
    parser.add_argument('--screenshots', type=Path)
    parser.add_argument('--compact', action='store_true', help='320x568 viewport with large type')
    args = parser.parse_args()
    if args.screenshots:
        args.screenshots.mkdir(parents=True, exist_ok=True)
    assert (args.build / 'index.html').is_file()
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(StaticApp, directory=str(args.build.resolve()))) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch()
        try:
            for locale in ('zh-CN', 'en-US'):
                verify(browser, f'http://127.0.0.1:{server.server_port}', locale, args.screenshots, args.compact)
        finally:
            browser.close()
            server.shutdown()
