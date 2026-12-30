"""Use a built service frontend. The native bridge and APIs here are isolated fixtures."""
from datetime import datetime, timedelta, timezone
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
import sys
from threading import Thread
from urllib.parse import urlsplit
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright
from verify_world import StaticApp


def verify(browser, origin, out):
    account, session, person, world, conversation, message = [str(uuid4()) for _ in range(6)]
    person, other = sorted([person, str(uuid4())])
    expiry = datetime.now(timezone.utc) + timedelta(hours=1)
    stamp = datetime.now(timezone.utc).isoformat()
    state = dict(mode='offline', snapshot=None, local_session=False, thread=None, preview='明天去海边',
                 writes=[], errors=[], history_reads=0)
    reply = '还记得上次潮水漫过栈桥吗？'

    def cache(_source, method, data):
        assert data['accountId'] == account and data['sessionId'] == session
        if data.get('kind') != 'thread':
            return {}
        assert data['key'] == person
        if method == 'read':
            return {'value': state['thread'], 'token': 'read-test'}
        if method == 'write':
            assert data['token'] == 'read-test'
            state['thread'] = data['value']
        if method == 'remove':
            state['thread'] = None
        return {}

    def bridge(_source, method, data):
        if method == 'read':
            return {'snapshot': state['snapshot'], 'sessionPresent': state['local_session']}
        if method == 'clear':
            state['snapshot'] = None
            state['thread'] = None
        if method == 'bind':
            assert data['accountId'] == account and data['sessionId'] == session
            return {'binding': 'test-only'}
        if method == 'write':
            assert data['binding'] == 'test-only'
            state['snapshot'] = data['snapshot']
        return {}

    def serve(route):
        request = route.request
        path = urlsplit(request.url).path
        if not request.url.startswith(origin + '/'):
            return route.abort()
        if not path.startswith(('/v1/', '/legal/', '/api/')):
            return route.continue_()
        if request.method != 'GET':
            state['writes'].append(path)
        if state['mode'] == 'offline':
            return route.abort('internetdisconnected')
        if state['mode'] == 'gateway':
            return route.fulfill(status=503, json={'error': {'code': 'UNAVAILABLE'}})
        if path.startswith('/legal/'):
            return route.continue_()
        if path == '/v1/sessions/current':
            if state['mode'] in ('anonymous', 'slow'):
                return route.fulfill(status=401, json={'error': {'code': 'UNAUTHENTICATED'}})
            return route.fulfill(json={'data': dict(id=session, accountId=account, expiresAt=expiry.isoformat())})
        if path == '/v1/accounts/me':
            return route.fulfill(json={'data': dict(id=account, displayName='本机测试', capabilities={'privateStoryDrafts': True})})
        if path == '/v1/auth/providers':
            return route.fulfill(json={'data': []})
        if path == '/v1/auth/password-policy':
            return route.fulfill(json={'data': dict(enabled=False, smsEnabled=True, resetEnabled=False,
                policy=dict(minimumLength=8, maximumLength=256, minimumCharacterTypes=1, asciiOnly=True,
                            rejectsPwned=True, rejectsRepetition=True, rejectsUserInfo=True))})
        if path == '/v1/accounts/me/consents':
            return route.fulfill(json={'data': [], 'meta': {'directChatModelAvailable': True}})
        if path == '/v1/conversations' and request.method == 'POST':
            if state['mode'] == 'ordering':
                state['selected'] = request.post_data_json['personId']
            assert request.post_data_json['personId'] == person
            if state['mode'] == 'waiting':
                state['opening'] = route
                return
            return route.fulfill(json={'data': dict(id=conversation, kind='direct', personId=person, canSend=True)})
        if path == '/v1/conversations/' + conversation + '/messages':
            state['history_reads'] += 1
            assert request.headers['x-xijie-expected-session'] == session
            common = dict(kind='text', version=1, createdAt=stamp, conversationId=conversation)
            return route.fulfill(json={'data': [
                dict(**common, id=str(uuid4()), sequence='1', text=reply,
                     author=dict(kind='persona', personId=person, displayName='阿岚', aiGenerated=True)),
                dict(**common, id=message, sequence='2', text=state['preview'], author=dict(kind='self'))]})
        if path in ['/v1/worlds', '/v1/persons', '/v1/conversations']:
            assert request.headers['x-xijie-expected-session'] == session
            rows = {'/v1/worlds': [dict(id=world, code='tide', enabled=True)],
                    '/v1/persons': [dict(id=person, displayName='阿岚', relationship='朋友', worldId=world, createdAt=stamp,
                                         status='active', version=1, story='不可写入离线缓存的故事')],
                    '/v1/conversations': [dict(kind='direct', conversationId=conversation, personId=person, title='阿岚',
                        worldId=None, lastActivityAt=stamp, lastMessage=dict(id=message, kind='text', preview=state['preview'],
                        createdAt=stamp, author={'kind': 'self'}))]}
            if state['mode'] == 'ordering':
                rows['/v1/persons'].append(dict(rows['/v1/persons'][0], id=other, displayName='新联系人'))
                rows['/v1/conversations'][0].update(personId=other, title='新联系人', conversationId=str(uuid4()))
            return route.fulfill(json={'data': rows[path]})
        return route.fulfill(status=503, json={'error': {'code': 'UNAVAILABLE'}})

    context = browser.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True,
                                  locale='zh-CN', reduced_motion='reduce', service_workers='block')
    page = context.new_page()
    page.on('pageerror', lambda e: state['errors'].append(str(e)))
    page.set_default_timeout(5000)
    page.expose_binding('offlineBridge', bridge)
    page.expose_binding('cacheBridge', cache)
    page.add_init_script("""window.Capacitor = {isNativePlatform:()=>true, getPlatform:()=>'android',
      isPluginAvailable:p=>p==='OfflineHome'||p==='OfflineCache',
      nativePromise: async (p,m,d) => p==='OfflineHome'?window.offlineBridge(m,d):p==='OfflineCache'?window.cacheBridge(m,d):{}};
      window.changeNetwork = value => {Object.defineProperty(navigator, 'onLine', {get:()=>value, configurable:true});
        window.dispatchEvent(new Event(value?'online':'offline'))};
      // Detect even a single frame of sign-in controls before the correct screen settles.
      window.sawEntry = false;
      new MutationObserver(records => {
        for (const record of records) for (const node of record.addedNodes) {
          if (node.matches?.('.auth-root') || node.querySelector?.('.auth-root')) window.sawEntry = true
        }
      }).observe(document, {childList:true, subtree:true});
      if (location.search.includes('slow')) {
        const original = window.fetch;
        const stall = location.search.includes('inbox') ? '/v1/conversations'
          : location.search.includes('profile') ? '/v1/accounts/me' : '/v1/sessions/current';
        window.fetch = (path, options) => {
          if (new URL(path, location.href).pathname === stall && !window.stalled) {
            window.stalled = true;
            return new Promise((resolve, reject) => {
              window.finishRead = () => resolve(original(path, options));
              options.signal.addEventListener('abort', () => {
                window.cancelled = true;
                reject(options.signal.reason);
              });
            });
          }
          return original(path, options);
        };
      }
      window.changeNetwork(!location.search.includes('offline'));""")
    page.route('**/*', serve)
    def capture(name):
        if out:
            page.screenshot(path=str(out / (name + '.png')))
        print(name, page.locator('body').inner_text()[:200].replace('\n',' '))
    try:
        page.goto(origin + '/?offline')
        expect(page.locator('.auth-root')).to_be_visible()
        capture('login')
        login = page.get_by_role('button', name='登录', exact=True)
        expect(login).to_be_visible()
        expect(page.locator('.auth-form')).not_to_contain_text('网络')
        expect(page.locator('.auth-form')).not_to_contain_text('重试')
        login.tap()
        expect(page.locator('.auth-form')).to_contain_text('请联网后再登录')
        capture('login-action')
        state['mode'] = 'anonymous'
        page.evaluate('changeNetwork(true)')
        phone = page.locator('input[type=tel]')
        expect(phone).to_be_visible()
        phone.fill('13800138000')
        page.get_by_role('checkbox').first.click()
        state['mode'] = 'offline'
        page.evaluate('changeNetwork(false)')
        page.locator('.auth-sms .auth-primary').tap()
        expect(phone).to_have_value('13800138000')
        expect(page.locator('.auth-form')).to_contain_text('请联网后再登录')
        capture('form-kept')
        assert not state['writes']
        state['mode'] = 'slow'
        page.goto(origin + '/?slow')
        expect(login).to_be_visible(timeout=3000)
        expect(page.locator('.auth-form')).not_to_contain_text('网络')
        assert page.evaluate('window.stalled')
        page.evaluate('changeNetwork(false)')
        page.evaluate('changeNetwork(true)')
        expect(phone).to_be_visible()
        assert page.evaluate('window.cancelled')
        assert not state['writes']
        # A returning user can have a session but no stored home, e.g. right
        # after sign-in. Delay each of the two identity reads independently.
        state['local_session'] = True
        for stage in ('slow', 'slow-profile'):
            state.update(mode='online', snapshot=None)
            page.goto(origin + '/?' + stage)
            page.wait_for_function('window.stalled')
            expect(page.locator('.meet-title [role=status]')).to_contain_text('正在连接')
            expect(page.locator('.auth-root, .session-recovery, .meet-arrival')).to_have_count(0)
            assert not page.evaluate('window.sawEntry'), 'sign-in rendered during ' + stage
            expect(page.locator('.meet-conversation')).to_have_count(0)
            capture(stage)
            if stage == 'slow':
                page.evaluate('changeNetwork(false)')
                page.evaluate('changeNetwork(true)')
            # No tap. A missing online event or a stalled profile must recover on its own.
            expect(page.locator('.meet-conversation')).to_contain_text(state['preview'], timeout=18000)
            assert page.evaluate('window.cancelled && !window.sawEntry')
        for mode in ('gateway', 'offline'):
            state.update(mode=mode, snapshot=None)
            page.goto(origin + '/?' + mode)
            expect(page.locator('.meet-connection')).to_be_visible()
            expect(page.locator('.auth-root, .session-recovery, .meet-arrival, .meet-conversation')).to_have_count(0)
            assert not page.evaluate('window.sawEntry')
            capture('restore-' + mode)
            state['mode'] = 'online'
            if mode == 'offline':
                page.evaluate('changeNetwork(true)')
            # No tap. A missing online event or a stalled profile must recover on its own.
            expect(page.locator('.meet-conversation')).to_contain_text(state['preview'], timeout=18000)
            assert not page.evaluate('window.sawEntry')
        state.update(mode='anonymous', snapshot=None)
        page.goto(origin)
        expect(phone).to_be_visible()
        expect(page.locator('.session-recovery')).to_have_count(0)
        expect(page.locator('.meet-conversation')).to_have_count(0)
        state['mode'] = 'online'
        page.goto(origin)
        expect(page.locator('.meet-conversation')).to_contain_text(state['preview'])
        for _ in range(50):
            if state['snapshot'] and state['preview'] in state['snapshot']:
                break
            page.wait_for_timeout(50)
        assert state['preview'] in state['snapshot'] and '故事' not in state['snapshot']
        capture('live')
        page.locator('.meet-conversation').tap()
        expect(page.locator('.chat-history')).to_contain_text(reply)
        for _ in range(50):
            if state['thread']:
                break
            page.wait_for_timeout(50)
        assert state['thread'] and reply in state['thread'] and reply not in state['snapshot']
        assert '故事' not in state['thread']
        assert not page.evaluate("s=>[localStorage,sessionStorage].some(o=>JSON.stringify(o).includes(s))", reply)
        assert state['history_reads'] == 1
        # Both cold reads are deliberately held. Enter a real local row before
        # either response can complete, and never open online after pressing Back.
        for stage in ('slow', 'slow-profile'):
            state['writes'].clear()
            page.goto(origin + '/?' + stage)
            page.wait_for_function('window.stalled')
            expect(page.locator('.meet-title [role=status]')).to_contain_text('正在连接')
            expect(page.locator('.meet-conversation')).to_contain_text(state['preview'])
            expect(page.locator('.auth-root, .session-recovery, .meet-connection')).to_have_count(0)
            # A cached chat stays under the user's finger when the read finishes.
            page.set_viewport_size({'width': 320 if stage == 'slow' else 390, 'height': 844})
            expect(page.locator('.meet-heading')).to_have_count(1)
            assert page.locator('.meet-heading').evaluate(
                'e => e.offsetHeight <= e.querySelector(".meet-tools").offsetHeight')
            top = page.locator('.meet-conversation').bounding_box()['y']
            capture('connecting-' + stage)
            page.locator('.meet-conversation').tap()
            expect(page.locator('[data-offline-thread]')).to_contain_text(reply)
            assert not state['writes']
            if stage == 'slow-profile':
                page.locator('.meet-back').tap()
            page.evaluate('window.finishRead()')
            if stage == 'slow':
                expect(page.locator('.chat-history')).to_contain_text(state['preview'])
            else:
                expect(page.locator('.meet-title [role=status]')).to_have_count(0)
                expect(page.locator('.meet-conversation')).to_contain_text(state['preview'])
                expect(page.locator('.chat-history')).to_have_count(0)
                assert abs(page.locator('.meet-conversation').bounding_box()['y'] - top) < 1
                assert not state['writes']
            page.set_viewport_size({'width': 390, 'height': 844})
            assert not page.evaluate('window.sawEntry')
        state['mode'] = 'offline'
        state['writes'].clear()
        page.goto(origin + '/?offline')
        expect(page.locator('.meet-connection')).to_contain_text('本机内容')
        expect(page.locator('.meet-conversation')).to_contain_text(state['preview'])
        capture('cached')
        page.locator('.meet-conversation').tap()
        expect(page.locator('.meet-picker')).to_contain_text('完整对话')
        expect(page.locator('[data-offline-thread]')).to_contain_text(reply)
        expect(page.locator('[data-offline-thread]')).to_contain_text(state['preview'])
        expect(page.locator('.meet-picker textarea,.meet-picker [contenteditable=true]')).to_have_count(0)
        assert page.locator('[data-offline-thread]').bounding_box()['height'] > 200
        capture('detail')
        page.locator('.meet-back').tap()
        page.get_by_role('button', name='隐藏消息摘要').tap()
        expect(page.locator('body')).not_to_contain_text(state['preview'])
        page.locator('.meet-conversation').tap()
        expect(page.locator('.meet-picker')).to_contain_text('完整对话')
        expect(page.locator('body')).not_to_contain_text(reply)
        page.locator('.meet-back').tap()
        page.get_by_role('button', name='显示消息摘要').tap()
        assert not state['writes']
        state['preview'] = '已经重新联网'
        state['mode'] = 'online'
        page.evaluate('changeNetwork(true)')
        expect(page.locator('.meet-conversation')).to_contain_text(state['preview'])
        expect(page.locator('.meet-connection')).to_have_count(0)
        capture('reconnected')
        # A new online process can show the signed-in user's own previous text
        # while the server is still resolving the authoritative conversation.
        state['mode'] = 'waiting'
        page.goto(origin)
        expect(page.locator('.meet-conversation')).to_contain_text(state['preview'])
        page.locator('.meet-conversation').tap()
        expect(page.locator('[data-offline-thread]')).to_contain_text(reply)
        state['opening'].fulfill(json={'data': dict(id=conversation, kind='direct', personId=person, canSend=True)})
        expect(page.locator('.chat-history')).to_contain_text(state['preview'])
        expect(page.locator('[data-offline-thread]')).to_have_count(0)
        state['mode'] = 'gateway'
        page.goto(origin)
        expect(page.locator('.meet-connection')).to_contain_text('正在重新连接')
        expect(page.locator('.meet-conversation')).to_contain_text(state['preview'])
        state['mode'] = 'anonymous'
        expect(phone).to_be_visible(timeout=15000)
        assert not state['snapshot'] and not state['thread']
        state['local_session'] = False
        state['mode'] = 'gateway'
        page.goto(origin)
        expect(login).to_be_visible()
        expect(page.locator('.auth-form')).not_to_contain_text('网络')
        login.click()
        expect(page.locator('.auth-form')).to_contain_text('检查网络')
        state['mode'] = 'offline'
        page.goto(origin + '/?offline')
        expect(login).to_be_visible()
        expect(page.locator('body')).not_to_contain_text('阿岚')
        # The address book can arrive first. Let newer summaries reverse the
        # sort between a physical touch down and up, including a cancelled tap.
        state['mode'] = 'ordering'
        client = context.new_cdp_session(page)
        first = page.locator('.meet-conversation').first
        for finish in ('touchCancel', 'touchEnd'):
            state.update(snapshot=None, thread=None, selected=None)
            page.goto(origin + '/?slow-inbox')
            page.wait_for_function('window.stalled')
            expect(first).to_contain_text('阿岚')
            box = first.bounding_box()
            point = dict(x=box['x'] + box['width']/2, y=box['y'] + box['height']/2, id=1)
            client.send('Input.dispatchTouchEvent', dict(type='touchStart', touchPoints=[point]))
            page.evaluate('window.finishRead()')
            expect(page.locator('.meet-title [role=status]')).to_have_count(0)
            expect(page.locator('.meet-conversation').last).to_contain_text(state['preview'])
            expect(first).to_contain_text('阿岚')
            client.send('Input.dispatchTouchEvent', dict(type=finish, touchPoints=[]))
            if finish == 'touchCancel':
                expect(first).to_contain_text('新联系人')
                assert state['selected'] is None
            else:
                expect(page.locator('.chat-history')).to_contain_text(state['preview'])
                assert state['selected'] == person
        client.detach()
        print('PASS chat identity during reorder and touch cancellation')
        assert not state['errors'], state['errors']
        print('PASS offline startup, reconnect, private projection, visibility, denial and purge')
    except Exception:
        print('Failure', state['errors'], page.locator('body').inner_text()[:500])
        raise
    finally:
        context.close()


if __name__ == '__main__':
    root = Path(sys.argv[1]).resolve()
    out = Path(sys.argv[2]).resolve() if len(sys.argv) > 2 else None
    assert (root / 'index.html').exists()
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(StaticApp, directory=str(root))) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch()
        try:
            verify(browser, f'http://127.0.0.1:{server.server_port}', out)
        finally:
            browser.close()
            server.shutdown()
