"""Touch checks with local fixtures on a service build. No live accounts or models.

python frontend/test/visual/verify_important_days.py path/to/build [--screenshots path/to/output]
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


def verify(browser, origin, locale, screenshots, compact, sync=False):
    zh = locale == 'zh-CN'
    page = browser.new_page(locale=locale, is_mobile=True, has_touch=True, reduced_motion='reduce',
                            timezone_id='Asia/Shanghai', viewport={'width': 320, 'height': 568} if compact else
                            {'width': 390 if zh else 320, 'height': 844 if zh else 640})
    page.set_default_timeout(6000)
    page.clock.set_fixed_time('2026-12-12T10:08:00+08:00')
    theme = 'day' if zh else 'night'
    page.add_init_script(f"localStorage.setItem('elysium.v1', JSON.stringify({{theme:'{theme}',large:{str(compact).lower()}}}))")
    account, session, world, pid, conversation = [str(uuid4()) for _ in range(5)]
    key = 'xijie.days.v1.' + account + '.settings'
    name = '阿澄' if zh else 'Alexandra Meriwether' if compact else 'Kai'
    person = dict(id=pid, worldId=world, displayName=name, relationship='朋友' if zh else 'Friend',
                  story='我们常去河边散步。' if zh else 'We often walked by the river.', version=1, birthMonthDay='12-13', createdAt='2024-12-12T02:00:00.000Z')
    reads, writes, errors = [], [], []
    saved = dict(version=1, canSave=True, custom=[], bookmarks=[])
    marks = 'xijie.memory.bookmark.v1.' + account + '.items'
    transfer = '/v1/person-reminders/keepsakes'
    page.on('pageerror', lambda error: errors.append(str(error)))

    def handle(route):
        req = route.request
        path = urlsplit(req.url).path
        if not req.url.startswith(origin + '/'):
            return route.abort()
        if not path.startswith('/v1/'):
            return route.continue_()
        data, meta = [], dict(nextCursor=None)
        reads.append(path)
        if req.method != 'GET':
            writes.append((req.method, path))
        if path == transfer:
            assert sync and req.headers.get('x-xijie-expected-session') == session
            if req.method == 'PUT':
                assert req.headers.get('idempotency-key')
                assert set(req.post_data_json) == {'custom','bookmarks'}
                if req.headers.get('if-match') != '"v' + str(saved['version']) + '"':
                    return route.fulfill(status=409, json={})
                saved.update(**req.post_data_json, version=saved['version']+1)
            return route.fulfill(json={'data': saved})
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
        return route.fulfill(json={'data': data, 'meta': meta})

    def snap(label):
        if screenshots:
            page.evaluate('document.fonts.ready')
            page.screenshot(path=screenshots / f'{locale}-{label}.png', scale='css', animations='disabled')

    def stored():
        return page.evaluate('key => localStorage.getItem(key)', key)

    page.route('**/*', handle)
    try:
        page.goto(origin)
        choice = page.locator('.today-choice')
        rotate = page.locator('.today-suggestion > button').nth(1)
        day_title = '重要日子' if zh else 'Important dates'
        visit_title = '坐坐' if zh else 'Visit'
        letter_title = '写封信' if zh else 'Write to'

        def rotate_back_to_day():
            expect(choice).to_be_visible()
            expect(choice).not_to_contain_text(day_title)
            if visit_title in choice.inner_text():
                rotate.tap()
            expect(choice).to_contain_text(letter_title)
            rotate.tap()
            expect(choice).to_contain_text(day_title)

        expect(choice).to_contain_text(visit_title)
        assert page.locator('.meet-title h1').evaluate('e => e.clientHeight <= parseFloat(getComputedStyle(e).lineHeight) + 1')
        if zh:
            assert choice.locator('strong').evaluate('e => e.scrollWidth <= e.clientWidth && e.scrollHeight <= e.clientHeight + 1')
        snap('suggestion')
        rotate.tap()
        expect(choice).to_contain_text(letter_title)
        page.locator('.app-bottom-nav button').last.tap()
        snap('me-dates')
        page.locator('.me-days').tap()
        header = page.locator('.dates-header button')
        toggle = page.locator('.dates-preference [role=switch]')
        rows = page.locator('.date-row')
        expect(rows).to_have_count(2)
        expect(rows.first).to_contain_text('相见 2 周年' if zh else '2 years together')
        expect(rows.last).to_contain_text('明天' if zh else 'Tomorrow')
        expect(toggle).to_have_attribute('aria-checked', 'false')
        baseline = writes.copy()
        snap('dates')
        header.last.tap()
        save = page.locator('.day-fields .btn-dark')
        name_field = page.locator('.day-fields input')
        fields = page.locator('.day-fields select')
        label = '第一次一起看海' if zh else 'Our first trip to the sea'
        expect(save).to_be_disabled()
        name_field.fill(label)
        fields.nth(1).select_option('02')
        fields.nth(2).select_option('30')
        expect(save).to_be_disabled()
        fields.nth(1).select_option('12')
        fields.nth(2).select_option('12')
        expect(save).to_be_enabled()
        snap('dates-add')
        page.evaluate("""() => {
          window.originalSet = Storage.prototype.setItem
          Storage.prototype.setItem = function(k, v) {
            if (k.startsWith('xijie.days.')) throw new Error('storage blocked')
            window.originalSet.call(this, k, v)
          }
        }""")
        save.tap()
        expect(page.locator('.day-fields [role=alert]')).to_be_visible()
        expect(name_field).to_have_value(label)
        page.evaluate('() => { Storage.prototype.setItem = window.originalSet }')
        save.tap()
        expect(rows).to_have_count(3)
        expect(page.locator('.dates-cover')).to_contain_text(label)
        toggle.tap()
        expect(toggle).to_have_attribute('aria-checked', 'true')
        assert json.loads(stored())['custom'][0]['person'] == pid
        assert writes == baseline and not any('/memories' in path for path in reads)
        snap('dates-saved')
        assert transfer not in reads
        if sync:
            bookmark = [[pid, str(uuid4())]]
            page.evaluate('([k,m]) => localStorage.setItem(k, JSON.stringify(m))', [marks, bookmark])
            panel = page.get_by_role('dialog')
            page.locator('.dates-sync button').tap()
            expect(panel).to_be_visible()
            save_copy = panel.get_by_role('button', name='保存本机副本到账号' if zh else 'Save device copy to account')
            save_copy.tap()
            expect(panel.get_by_text('已保存到账号' if zh else 'Saved to your account', exact=False)).to_be_visible()
            assert saved['bookmarks'] == bookmark and saved['custom'] == json.loads(stored())['custom']
            snap('backup')
            saved['version'] += 1
            save_copy.tap()
            panel.get_by_role('button', name='确认覆盖' if zh else 'Confirm replacement').tap()
            expect(panel.get_by_role('alert')).to_be_visible()
            assert saved['version'] == 3
            panel.locator('[data-context-close]').tap()
            # Emulate another installation with a different device preference.
            page.evaluate('([k,m]) => {localStorage.removeItem(k);localStorage.removeItem(m)}', [key, marks])
            page.reload()
            expect(choice).to_contain_text('坐坐' if zh else 'Visit')
            page.locator('.app-bottom-nav button').last.tap()
            page.locator('.me-days').tap()
            expect(rows).to_have_count(2)
            page.locator('.dates-sync button').tap()
            panel.get_by_role('button', name='导入到本机' if zh else 'Import to device').tap()
            expect(panel.get_by_text('本机已新增 2' if zh else 'Added to this device · 2', exact=False)).to_be_visible()
            assert json.loads(page.evaluate('k => localStorage.getItem(k)', marks)) == bookmark
            assert not json.loads(stored())['showToday']
            assert 'dailyIdeas' not in json.loads(stored()) and 'ideas' not in json.loads(stored())
            panel.get_by_role('button', name='删除账号副本' if zh else 'Delete account copy').tap()
            assert saved['custom']
            panel.get_by_role('button', name='确认删除' if zh else 'Confirm deletion').tap()
            expect(panel.get_by_text('账号副本已删除' if zh else 'Account copy deleted', exact=False)).to_be_visible()
            assert not saved['custom'] and not saved['bookmarks']
            panel.locator('[data-context-close]').tap()
            expect(rows).to_have_count(3)
            toggle.tap()
            page.evaluate('k => localStorage.removeItem(k)', marks)
            print('PASS', locale, 'manual transfer, stale write, import and copy removal')
        page.reload()
        expect(choice).to_contain_text('重要日子' if zh else 'Important dates')
        expect(choice).not_to_contain_text(label)
        snap('dates-home')
        # Rotating past a reminder must survive a fresh mount. The user
        # can still get back to it by cycling the original choices.
        rotate.tap()
        expect(choice).to_contain_text(visit_title)
        page.reload()
        rotate_back_to_day()
        choice.tap()
        rows.filter(has_text=label).tap()
        edit = page.locator('.dates-detail button')
        edit.tap()
        name_field.fill(label + ' 2')
        save.tap()
        expect(rows.filter(has_text=label + ' 2')).to_have_count(1)
        edit.tap()
        remove = page.locator('.day-fields .text-coral')
        remove.tap()
        expect(rows).to_have_count(3)
        remove.tap()
        expect(rows).to_have_count(2)
        assert not json.loads(stored())['custom']
        header.first.tap()
        expect(choice).to_be_visible()
        expect(choice).not_to_contain_text(day_title)
        before_hide = json.loads(stored())
        page.locator('.today-suggestion > button').last.tap()
        expect(choice).to_have_count(0)
        page.reload()
        expect(page.locator('.meet-conversation')).to_have_count(1)
        expect(choice).to_have_count(0)
        assert json.loads(stored()) == {**before_hide, 'hiddenOn':'2026-12-12'}
        page.clock.set_fixed_time('2026-12-13T00:01:00+08:00')
        page.evaluate("window.dispatchEvent(new Event('focus'))")
        expect(choice).to_contain_text('重要日子' if zh else 'Important dates')
        choice.tap()
        expect(page.locator('.dates-cover')).to_contain_text('生日' if zh else 'Birthday')
        edit.tap()
        expect(page.get_by_role('dialog', name='时光' if zh else 'Time', exact=True)).to_contain_text('12-13')
        page.reload()
        # The new day's reminder was shown once and opened. Returning must
        # not put the same reminder back above untouched choices.
        rotate_back_to_day()
        choice.tap()
        page.locator('.dates-actions button').first.tap()
        letter = page.get_by_placeholder('写下想说的话…' if zh else 'Write what you want to say…')
        expect(letter).to_be_visible()
        expect(letter).to_have_value('')
        assert letter.bounding_box()['height'] >= 102
        letter.fill('今天想起那趟渡船。' if zh else 'I thought of our ferry today.')
        snap('dates-letter')
        seal = page.locator('.letter-seal')
        expect(seal).to_be_in_viewport(ratio=0.99)
        seal.scroll_into_view_if_needed()
        expect(seal).to_be_in_viewport(ratio=0.99)  # allow subpixel scroll rounding
        seal.tap(trial=True)
        expect(letter).not_to_have_value('')
        assert not any('/letters' in path for _, path in writes)
        # A clean preference slate isolates an ordinary open from the calendar
        # case. Entering a character may read memories, the home view must not.
        page.evaluate('k => localStorage.removeItem(k)', key)
        page.reload()
        expect(choice).to_contain_text(visit_title)
        rotate.tap()
        expect(choice).to_contain_text(letter_title)
        choice.tap()
        expect(seal).to_be_visible()
        page.reload()
        expect(choice).to_contain_text(visit_title)
        assert json.loads(stored())['dailyIdeas'] == {'date':'2026-12-13', 'types':['letter']}
        assert not any('/letters' in path for _, path in writes)
        assert not errors, errors
        print('PASS', locale, 'large' if compact else 'regular', 'calendar, opt-in, storage, CRUD, private suggestion, dismiss')
    except Exception:
        snap('failure-days')
        raise
    finally:
        page.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('build', type=Path)
    parser.add_argument('--screenshots', type=Path)
    parser.add_argument('--compact', action='store_true', help='320x568 viewport with large type')
    parser.add_argument('--sync', action='store_true', help='Build with VITE_XIJIE_KEEPSAKE_SYNC_ENABLED=true')
    args = parser.parse_args()
    if args.screenshots:
        args.screenshots.mkdir(parents=True, exist_ok=True)
    assert (args.build / 'index.html').is_file()
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(StaticApp, directory=str(args.build.resolve()))) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch()
        try:
            for locale in ('zh-CN', 'en-US'):
                verify(browser, f'http://127.0.0.1:{server.server_port}', locale, args.screenshots, args.compact, args.sync)
        finally:
            browser.close()
            server.shutdown()
