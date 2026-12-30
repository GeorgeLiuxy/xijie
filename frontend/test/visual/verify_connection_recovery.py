"""Exercise offline, resuming and stuck reads on a local service build with synthetic accounts."""
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit
from uuid import uuid4
import sys
from playwright.sync_api import expect, sync_playwright
from verify_world import StaticApp


def cold_start(browser, origin, locale):
    page = browser.new_page(locale=locale, viewport=dict(width=320, height=568))
    template = Path(__file__).resolve().parents[3]/'mobile/release-offline.html'
    received = []
    def serve(route):
        assert route.request.url == origin+'/'
        received.append(route.request.method)
        route.fulfill(content_type='text/html', body='<main>Reconnected</main>')
    page.route('**/*', serve)
    page.set_content(template.read_text('utf8').replace('{{APP_HOME}}', origin+'/'))
    # A service outage with a working connection must not cause a reload loop.
    page.evaluate("window.dispatchEvent(new Event('online'))")
    expect(page.get_by_role('link')).to_have_text('重新连接' if locale == 'zh-CN' else 'Reconnect')
    assert received == []
    page.context.set_offline(True)
    expect(page.get_by_role('status')).to_contain_text('断开' if locale == 'zh-CN' else 'offline')
    page.context.set_offline(False)
    expect(page.locator('main')).to_have_text('Reconnected')
    assert received == ['GET']
    page.close()
    print('PASS', locale, 'cold start reconnect', flush=True)


def service_recovery(browser, origin, locale, recover):
    # The local WebView origin is distinct from the configured HTTPS service.
    page = browser.new_page(locale=locale, viewport=dict(width=320, height=568))
    template = Path(__file__).resolve().parents[3]/'mobile/release-offline.html'
    local = origin.replace('127.0.0.1', 'localhost') + '/release-offline.html'
    visits, checks, errors = [], [], []
    page.on('pageerror', lambda err: errors.append(str(err)))
    page.context.add_cookies([dict(url=origin+'/', name='neverSend', value='test')])
    def serve(route):
        request = route.request
        if request.url == local:
            return route.fulfill(content_type='text/html', body=template.read_text('utf8').replace('{{APP_HOME}}', origin+'/'))
        if request.url == origin+'/world-themes/current.json':
            headers = request.all_headers()
            checks.append((request.method, headers.get('cookie'), headers.get('referer')))
            # A captive portal can return a successful HTML response.
            return route.fulfill(status=503 if len(checks) == 1 or not recover else 200,
                                 headers={'Access-Control-Allow-Origin': '*'},
                                 content_type='text/html' if len(checks) == 2 else 'application/json')
        if request.url == origin+'/':
            visits.append(request.method)
            return route.fulfill(content_type='text/html', body='<main>Reconnected</main>')
        return route.abort()
    page.route('**/*', serve)
    page.add_init_script("""
      // Shorten only the scheduled waits. Keep the request, abort and navigation logic intact.
      const delay = window.setTimeout.bind(window)
      window.setTimeout = (fn,ms,...args) => delay(fn,ms >= 1500 && ms !== 5000 ? 70 : ms,...args)
      Object.defineProperty(document,'hidden',{configurable:true,value:true})
      window.reveal = () => {
        Object.defineProperty(document,'hidden',{configurable:true,value:false})
        document.dispatchEvent(new Event('visibilitychange'))
        for (let i=0; i<4; i++) window.dispatchEvent(new Event('online'))
      }
    """)
    page.goto(local)
    page.wait_for_timeout(200)
    assert checks == visits == []
    page.evaluate('reveal()')
    if recover:
        expect(page.locator('main')).to_have_text('Reconnected')
        assert checks == [('HEAD',None,None)]*3 and visits == ['GET'], (checks, visits)
        # Simulate a failed main document returning to the fallback. No second auto-return.
        page.goto(local)
        page.evaluate('reveal()')
        page.wait_for_timeout(350)
        assert len(checks) == 3 and visits == ['GET']
    else:
        expect(page.get_by_role('status')).to_contain_text('稍后' if locale == 'zh-CN' else 'later')
        page.evaluate('reveal()')
        page.wait_for_timeout(250)
        assert checks == [('HEAD',None,None)]*5 and not visits, (checks, visits)
    page.get_by_role('link').click()
    expect(page.locator('main')).to_have_text('Reconnected')
    assert visits == ['GET']*(2 if recover else 1) and not errors, (visits, errors)
    page.close()
    print('PASS', locale, 'online service recovery' if recover else 'bounded service outage', flush=True)


def run(browser, origin, lang, fault):
    zh = lang == 'zh-CN'
    page = browser.new_page(locale=lang, is_mobile=True, has_touch=True, reduced_motion='reduce',
                            viewport=dict(width=360, height=780))
    page.set_default_timeout(5000)
    errors, writes, reads, held = [], [], [], []
    page.on('pageerror', lambda e: errors.append(str(e)))
    session, account, world, person, cid, mid = [str(uuid4()) for _ in range(6)]
    now = '2026-12-10T02:00:00Z'
    preview = 'Old preview'
    failed = True
    disconnected = False

    def handle(route):
        req = route.request
        path = urlsplit(req.url).path
        if not req.url.startswith(origin+'/'):
            return route.abort()
        if not path.startswith('/v1/'):
            return route.continue_()
        if path == '/v1/operations/resolve':
            return route.fulfill(json={'campaign':None})
        if req.method != 'GET':
            writes.append(path)
        reads.append(path)
        # Playwright route.fulfill would otherwise fabricate a working service
        # during a real outage, as distinct from a stale WebView offline hint.
        if disconnected:
            return route.abort('internetdisconnected')
        if path in ('/v1/persons', '/v1/worlds', '/v1/conversations', '/v1/accounts/me'):
            assert req.headers['x-xijie-expected-session'] == session
        if failed and path == fault:
            return route.fulfill(status=503, json={'error':{'code':'DEPENDENCY_UNAVAILABLE'}})
        if failed and fault == 'hang' and path == '/v1/conversations':
            held.append(route)
            return
        if path == '/v1/auth/providers':
            return route.fulfill(json={'data':[], 'meta':{'loginPolicy':dict(revision=1, channels=['account'],
                preferred='account', registration='open', resetEnabled=False, maintenance=False)}})
        if path == '/v1/sessions/current':
            data = dict(id=session,accountId=account,expiresAt='2099-01-01T00:00:00Z')
        elif path == '/v1/accounts/me':
            data = dict(id=account,displayName='Ari',capabilities=dict(privateStoryDrafts=True))
        elif path == '/v1/persons':
            data = [dict(id=person,worldId=world,displayName='Kai',relationship='Friend',version=1,createdAt=now)]
        elif path == '/v1/worlds':
            data = [dict(id=world,code='tide',enabled=True)]
        elif path == '/v1/conversations':
            data = [dict(kind='direct',personId=person,conversationId=cid,title='Kai',lastActivityAt=now,
                         lastMessage=dict(id=mid,kind='text',preview=preview,author=dict(kind='self'),createdAt=now))]
        else:
            data = []
        route.fulfill(json={'data':data,'meta':{'nextCursor':None}})

    page.route('**/*', handle)
    page.goto(origin)
    row = page.locator('.meet-conversation').first
    if fault == '/v1/persons':
        expect(page.locator('.meet-empty')).to_contain_text('暂时无法加载联系人' if zh else 'Contacts could not be loaded')
    elif fault == '/v1/sessions/current':
        expect(page.get_by_role('button', name='重试' if zh else 'Try again').first).to_be_visible()
    elif fault == 'hang':
        expect(row).to_be_visible()
        expect(page.locator('.meet-connection button')).to_be_visible(timeout=15500)
        assert len(held) == 1
        held[0].abort()
        failed = False
        expect(row).to_contain_text(preview, timeout=6500)
    if fault != 'hang':
        page.context.set_offline(True)
        page.wait_for_function('!navigator.onLine')
        failed = False
        page.context.set_offline(False)
        expect(row).to_contain_text(preview, timeout=3500)
        assert reads.count(fault) == 2, reads
    before = reads.count('/v1/conversations')
    disconnected = True
    page.context.set_offline(True)
    expect(page.locator('.meet-connection')).to_have_count(1)
    expect(row).to_contain_text(preview)
    if fault == '/v1/persons':
        page.wait_for_timeout(5200)
        assert reads.count('/v1/conversations') == before
    preview = 'Fresh preview'
    disconnected = False
    page.context.set_offline(False)
    expect(row).to_contain_text(preview, timeout=3000)
    expect(page.locator('.meet-connection')).to_have_count(0)
    assert reads.count('/v1/conversations') == before + 1
    assert not errors and not writes, (errors, writes)
    page.close()
    print('PASS', lang, fault, flush=True)


if __name__ == '__main__':
    root = Path(sys.argv[1]).resolve()
    with ThreadingHTTPServer(('127.0.0.1',0),partial(StaticApp,directory=str(root))) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever,daemon=True).start()
        browser = pw.chromium.launch()
        try:
            for locale in ['zh-CN', 'en-US']:
                origin = 'http://127.0.0.1:'+str(server.server_port)
                cold_start(browser, origin, locale)
                for recover in [True, False]:
                    service_recovery(browser, origin, locale, recover)
            for case in [('zh-CN','/v1/persons'), ('en-US','/v1/sessions/current'), ('zh-CN','hang')]:
                run(browser, 'http://127.0.0.1:'+str(server.server_port), *case)
        finally:
            browser.close()
            server.shutdown()
