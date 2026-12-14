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
    expiry = datetime.now(timezone.utc) + timedelta(hours=1)
    stamp = datetime.now(timezone.utc).isoformat()
    state = dict(mode='offline', snapshot=None, preview='明天去海边', writes=[], errors=[])

    def bridge(_source, method, data):
        if method == 'read':
            return {'snapshot': state['snapshot']}
        if method == 'clear':
            state['snapshot'] = None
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
        if path in ['/v1/worlds', '/v1/persons', '/v1/conversations']:
            assert request.headers['x-xijie-expected-session'] == session
            rows = {'/v1/worlds': [dict(id=world, code='tide', enabled=True)],
                    '/v1/persons': [dict(id=person, displayName='阿岚', relationship='朋友', worldId=world, createdAt=stamp,
                                         status='active', version=1, story='不可写入离线缓存的故事')],
                    '/v1/conversations': [dict(kind='direct', conversationId=conversation, personId=person, title='阿岚',
                        worldId=None, lastActivityAt=stamp, lastMessage=dict(id=message, kind='text', preview=state['preview'],
                        createdAt=stamp, author={'kind': 'self'}))]}
            return route.fulfill(json={'data': rows[path]})
        return route.fulfill(status=503, json={'error': {'code': 'UNAVAILABLE'}})

    context = browser.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True,
                                  locale='zh-CN', reduced_motion='reduce', service_workers='block')
    page = context.new_page()
    page.on('pageerror', lambda e: state['errors'].append(str(e)))
    page.set_default_timeout(5000)
    page.expose_binding('offlineBridge', bridge)
    page.add_init_script("""window.Capacitor = {isNativePlatform:()=>true, getPlatform:()=>'android', isPluginAvailable:p=>p==='OfflineHome',
      nativePromise: async (p,m,d) => p==='OfflineHome'?window.offlineBridge(m,d):{}};
      window.changeNetwork = value => {Object.defineProperty(navigator, 'onLine', {get:()=>value, configurable:true});
        window.dispatchEvent(new Event(value?'online':'offline'))};
      if (location.search.includes('slow')) {
        const original = window.fetch;
        window.fetch = (path, options) => {
          if (path === '/v1/sessions/current' && !window.stalled) {
            window.stalled = true;
            return new Promise((_, reject) => options.signal.addEventListener('abort', () => {
              window.cancelled = true;
              reject(options.signal.reason);
            }));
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
        state['mode'] = 'online'
        page.goto(origin)
        expect(page.locator('.meet-conversation')).to_contain_text(state['preview'])
        for _ in range(50):
            if state['snapshot'] and state['preview'] in state['snapshot']:
                break
            page.wait_for_timeout(50)
        assert state['preview'] in state['snapshot'] and '故事' not in state['snapshot']
        capture('live')
        state['mode'] = 'offline'
        state['writes'].clear()
        page.goto(origin + '/?offline')
        expect(page.locator('.meet-connection')).to_contain_text('本机内容')
        expect(page.locator('.meet-conversation')).to_contain_text(state['preview'])
        capture('cached')
        page.locator('.meet-conversation').tap()
        expect(page.locator('.meet-picker')).to_contain_text('完整对话')
        capture('detail')
        page.locator('.meet-back').tap()
        page.get_by_role('button', name='隐藏消息摘要').tap()
        expect(page.locator('body')).not_to_contain_text(state['preview'])
        page.get_by_role('button', name='显示消息摘要').tap()
        assert not state['writes']
        state['preview'] = '已经重新联网'
        state['mode'] = 'online'
        page.evaluate('changeNetwork(true)')
        expect(page.locator('.meet-conversation')).to_contain_text(state['preview'])
        expect(page.locator('.meet-connection')).to_have_count(0)
        capture('reconnected')
        state['mode'] = 'gateway'
        page.goto(origin)
        expect(page.locator('.meet-connection')).to_contain_text('暂时连不上')
        expect(page.locator('.meet-conversation')).to_contain_text(state['preview'])
        state['mode'] = 'anonymous'
        page.get_by_role('button', name='重试', exact=True).tap()
        expect(phone).to_be_visible()
        assert not state['snapshot']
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
