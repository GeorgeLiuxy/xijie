"""Run against a local mobile service web build. Synthetic sessions, push bridge and API only."""
import json
from pathlib import Path
import re
import sys
from urllib.parse import unquote, urlsplit
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright


def verify(browser, root, mode, ios=False):
    origin = 'https://localhost'
    page = browser.new_page(locale='zh-CN', is_mobile=True, has_touch=True, reduced_motion='reduce',
                            service_workers='block', viewport={'width': 393, 'height': 852})
    page.set_default_timeout(6000)
    account, session, world, installation, binding, delivery = [str(uuid4()) for _ in range(6)]
    people, chats, history, summaries = [], {}, {}, []
    now = '2026-12-11T12:00:00.000Z'
    for name in ('阿川', '知夏'):
        person, chat = str(uuid4()), str(uuid4())
        people.append(dict(id=person, worldId=world, displayName=name, relationship='朋友', version=1, createdAt=now))
        chats[person] = chat
        author = dict(kind='persona', personId=person, displayName=name, aiGenerated=True)
        history[chat] = [dict(id=str(uuid4()), conversationId=chat, author=author, sequence=str(i),
                              version=1, createdAt=now, kind='text', text=f'{name}的排练笔记 {i}') for i in range(1, 40)]
        last = history[chat][-1]
        summaries.append(dict(kind='direct', personId=person, conversationId=chat, title=name,
                              lastActivityAt=now, lastMessage=dict(last, preview=last['text'])))
    # The tap points into the middle of a long thread, not the normally visible tail.
    target = people[1]['id']
    conversation = chats[target]
    message = history[conversation][13]['id']
    if mode == 'cold':
        history[conversation][13]['unreadReply'] = True
    errors, resolves, contexts, receipts, writes = [], [], [], [], []
    page.on('pageerror', lambda error: errors.append(str(error)))
    device = dict(ios=ios, account=account, session=session, installation=installation, binding=binding,
                  delivery=delivery, bound=mode != 'settings', cold=mode == 'cold')
    page.add_init_script('window.device = ' + json.dumps(device) + """; {
      const d = window.device
      d.permission = d.bound ? 'granted' : 'prompt'
      d.calls = []
      d.tap = (stale = false) => {
        d.pending = {bindingId: stale ? crypto.randomUUID() : d.binding, deliveryId: d.delivery}
        window.dispatchEvent(new Event('xijie:push-changed'))
        document.dispatchEvent(new Event('visibilitychange'))
      }
      if (d.cold) d.tap()
      window.Capacitor = {
        isNativePlatform: () => true, getPlatform: () => d.ios ? 'ios' : 'android', isPluginAvailable: n => n === 'ChatPush',
        async nativePromise(name, method, args) {
          if (name !== 'ChatPush') return {}
          if (args.sessionId !== d.session || args.accountId !== d.account) d.badScope = true
          d.calls.push(method)
          if (method === 'settings') { d.opened = true; return {} }
          if (method === 'consume') { const tap = d.pending; delete d.pending; return tap || {} }
          if (method === 'disable') { d.bound = false; return {} }
          if (method === 'bind') { d.bound = true; d.binding = args.bindingId; return {} }
          if (method === 'enable' && d.deny) { d.permission = 'denied'; throw Error('Permission denied') }
          if (method === 'enable') d.permission = 'granted'
          return {available: true, environment: d.ios ? 'sandbox' : undefined, permission: d.permission, bindingId: d.bound ? d.binding : undefined,
            ...(d.bound || method === 'enable' ? {installationId: d.installation, token: 'synthetic'} : {})}
        }
      }
    }""")

    def handle(route):
        req = route.request
        path = urlsplit(req.url).path
        if not req.url.startswith(origin + '/'):
            return route.abort()
        if not path.startswith('/v1/'):
            # Serve the local bundle in-process. No request leaves Playwright.
            asset = (root / (unquote(path).lstrip('/') or 'index.html')).resolve()
            if root not in asset.parents or not asset.is_file():
                return route.fulfill(status=404)
            return route.fulfill(path=asset)
        if path == '/v1/sessions/current':
            data = dict(id=session, accountId=account, expiresAt='2099-12-10T12:00:00Z')
        elif path == '/v1/accounts/me':
            data = dict(id=account, displayName='小夏', capabilities=dict(privateStoryDrafts=True))
        elif path == '/v1/accounts/me/consents':
            return route.fulfill(json=dict(data=[], meta=dict(directChatModelAvailable=True,
                                      aiTextProcessing=dict(allowed=False), directTextProcessing=dict(allowed=True))))
        elif path == '/v1/operations/resolve':
            return route.fulfill(json={'campaign': None})
        elif path == '/v1/persons':
            data = people
        elif path == '/v1/worlds':
            data = [dict(id=world, code='tide', enabled=True)]
        elif path == '/v1/conversations':
            data = summaries
            if req.method == 'POST':
                pid = req.post_data_json['personId']
                data = dict(id=chats[pid], personId=pid, kind='direct', canSend=True)
        elif path.startswith('/v1/conversations/push/'):
            assert req.headers.get('x-xijie-expected-session') == session
            assert path.startswith('/v1/conversations/push/apns/sandbox/') == ios
            if path.endswith('/resolve'):
                resolves.append(req.post_data_json)
                if mode == 'expired':
                    return route.fulfill(status=404, json={'error': {'code': 'NOT_FOUND'}})
                data = dict(personId=target, conversationId=conversation, messageId=message)
            elif path.endswith('/availability'):
                data = dict(available=True)
            else:
                assert path.endswith('/devices/' + installation)
                writes.append(req.method)
                data = dict(available=True, configured=False)
                if req.method == 'PUT':
                    body = req.post_data_json
                    assert body['mutedPersonIds'] == [target]
                    assert body['quietHours'] == (dict(start='23:20', end='08:00') if len(writes) == 1 else None)
                    data.update(configured=True, enabled=True, bindingId=binding, mutedPersonIds=[target],
                                quietHours=body['quietHours'])
        elif path.endswith('/messages'):
            data = history[path.split('/')[3]]
        elif path == f'/v1/conversations/{conversation}/messages/{message}/context':
            contexts.append(message)
            data = dict(anchorMessageId=message, items=history[conversation], beforeCursor=None, afterCursor=None)
        elif path.endswith('/read-replies'):
            receipts.extend(req.post_data_json['messageIds'])
            history[conversation][13].pop('unreadReply', None)
            data = dict(read=True)
        else:
            data = []
        route.fulfill(json={'data': data, 'meta': {'nextCursor': None}})

    page.route('**/*', handle)
    get = page.locator
    row = get(f'[data-server-message-id="{message}"]')
    entry = get('.chat-entry-input')
    try:
        if mode == 'cold':
            with page.expect_response('**/read-replies'):
                page.goto(origin)
            assert receipts == [message], receipts
        else:
            page.goto(origin)
            expect(get('.meet-conversation')).to_have_count(2)
            page.wait_for_function('device.calls.includes("status")')
            if mode in ('same', 'other', 'draft', 'blur'):
                get('.meet-conversation').filter(has_text='知夏' if mode == 'same' else '阿川').tap()
                expect(get('[data-server-message-id]')).to_have_count(39)
                expect(get('[data-server-message-id]').last).to_be_in_viewport()
                if mode == 'same':
                    expect(row).not_to_be_in_viewport()
                if mode == 'other':
                    get('.chat-history').evaluate("el => { el.scrollTop = 600; el.dispatchEvent(new Event('scroll')) }")
                if mode in ('draft', 'blur'):
                    entry.fill('等我写完')
                    if mode == 'blur':
                        entry.blur()
            elif mode in ('moments', 'atlas', 'me', 'settings'):
                get('.app-bottom-nav button').nth({'moments': 1, 'atlas': 2, 'me': 3, 'settings': 3}[mode]).tap()
            if mode == 'settings':
                check_settings(page, writes, ios)
            else:
                # Two serialized wakeups provide a completion barrier even for rejected taps.
                page.evaluate("stale => { device.calls = []; device.tap(stale) }", mode == 'stale')
                page.wait_for_function("device.calls.filter(c => c === 'consume').length >= 2")
                page.evaluate('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))')
        if mode in ('draft', 'blur'):
            expect(entry).to_have_value('等我写完')
            expect(get('.chat-topbar')).to_contain_text('阿川')
        elif mode in ('expired', 'stale'):
            expect(get('.meet-conversation')).to_have_count(2)
        elif mode != 'settings':
            expect(row).to_be_in_viewport(ratio=1)
            expect(row).to_have_css('outline-style', 'solid')
            offset = row.evaluate("""el => {
              const r = el.getBoundingClientRect(), list = el.closest('.chat-history').getBoundingClientRect()
              return Math.abs((r.top + r.bottom - list.top - list.bottom) / 2)
            }""")
            assert offset < 2, (mode, offset)
            get('.chat-topbar button').first.tap()
            if mode == 'other':
                expect(get('.chat-topbar')).to_contain_text('阿川')
                page.wait_for_function("Math.abs(document.querySelector('.chat-history')?.scrollTop - 600) < 2")
            else:
                index = {'moments': 1, 'atlas': 2, 'me': 3}.get(mode, 0)
                expect(get('.app-bottom-nav button').nth(index)).to_have_attribute('aria-current', 'page')
        assert resolves == ([] if mode in ('settings', 'stale') else [dict(bindingId=binding, deliveryId=delivery)])
        assert contexts == ([] if mode in ('settings', 'expired', 'stale', 'draft', 'blur') else [message])
        assert not page.evaluate('device.badScope') and not errors, errors
        print('PASS', mode)
    except Exception:
        print(mode, get('body').inner_text()[:250], errors)
        raise
    finally:
        page.close()


def check_settings(page, writes, ios):
    def button(name):
        return page.get_by_role('button', name=name, exact=True)

    button('消息通知').tap()
    expect(page.locator('.app-bottom-nav')).to_be_hidden()
    panel = page.locator('.me-push')
    expect(panel).to_contain_text('Apple' if ios else 'Google Firebase')
    if ios:
        expect(panel).not_to_contain_text('Firebase')
    expect(panel).to_contain_text('锁屏不显示正文')
    start = panel.locator('input[type=time]').first
    expect(start).to_have_value('22:00')
    expect(panel.locator('input[type=time]').last).to_have_value('08:00')
    start.fill('23:20')
    panel.locator('summary').tap()
    page.get_by_role('switch', name=re.compile('知夏')).tap()
    assert not page.evaluate('device.calls.includes("enable")')
    page.evaluate('device.deny = true')
    button('开启消息通知').tap()
    denied = '系统通知已关闭' if ios else 'Android 已阻止通知'
    expect(panel).to_contain_text(denied)
    if ios:
        expect(panel).not_to_contain_text('Android')
    button('打开通知设置').tap()
    page.wait_for_function('device.opened')
    assert writes == []
    page.evaluate('device.deny = false; device.permission = "granted"')
    expect(panel).to_contain_text(denied)
    page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
    expect(panel).not_to_contain_text(denied)
    assert writes == []
    expect(start).to_have_value('23:20')
    button('开启消息通知').tap()
    page.get_by_role('switch', name=re.compile('免打扰')).tap()
    button('保存更改').tap()
    button('关闭通知').tap()
    expect(button('开启消息通知')).to_be_enabled()
    assert writes == ['PUT', 'PUT', 'DELETE']
    page.locator('.me-settings-sheet button[aria-label="关闭"]').first.tap()
    expect(page.locator('.app-bottom-nav')).to_be_visible()


if __name__ == '__main__':
    root = Path(sys.argv[1]).resolve()
    with sync_playwright() as pw:
        ios = '--ios' in sys.argv[2:]
        browser = (pw.webkit if ios else pw.chromium).launch()
        try:
            for scenario in ('cold', 'same', 'other', 'draft', 'blur', 'settings', 'expired', 'stale', 'home', 'moments', 'atlas', 'me'):
                verify(browser, root, scenario, ios)
        finally:
            browser.close()
