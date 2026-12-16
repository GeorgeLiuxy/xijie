"""Check both Play welcome paths against local release assets with isolated accounts."""
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit
import sys
from playwright.sync_api import expect, sync_playwright
from verify_auth import StaticApp


def verify(browser, origin, zh, release):
    play = bool(release)
    locale = 'zh-CN' if zh else 'en-US'
    context = browser.new_context(viewport={'width': 360 if zh else 320, 'height': 680},
        is_mobile=True, has_touch=True, reduced_motion='reduce', locale=locale, service_workers='block',
        user_agent='Mozilla/5.0 (Linux; Android 16) ElynearMarket/global' + (f' ElynearRelease/{release}' if play else ''))
    writes, errors = [], []
    channels = ['guest', 'account', 'google']

    def respond(route):
        req = route.request
        if not req.url.startswith(origin + '/'):
            return route.abort()
        path = urlsplit(req.url).path
        if not path.startswith('/v1/'):
            return route.continue_()
        if req.method != 'GET':
            writes.append(path)
        if path == '/v1/auth/providers':
            return route.fulfill(json={'data':[{'id': 'google','enabled': 'google' in channels}],
                'meta':{'loginPolicy':{'revision':3, 'channels':channels,'preferred':'account' if 'account' in channels else 'auto',
                                      'maintenance':False, 'registration':'open', 'resetEnabled':False}}})
        return route.fulfill(status=401,json={'error':{'code':'UNAUTHENTICATED'}})

    context.route('**/*', respond)
    page = context.new_page()
    page.set_default_timeout(7000)
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(origin + '/')
    page.locator('.auth-account-start').tap()
    age = '18 岁' if zh else '18+'
    agreement = page.locator('.auth-agreement:visible').first
    expect(agreement).to_be_enabled()
    assert (age in agreement.inner_text()) == play
    expect(agreement).to_have_attribute('aria-checked', 'false')
    page.locator('[data-document=terms]:visible').first.tap()
    doc = page.get_by_role('region',name='文件正文' if zh else 'Document text')
    expect(doc).to_contain_text('服务条款' if zh else 'Terms of Service')
    assert ('Google Play' in doc.inner_text()) == play
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    channels[:] = ['guest']
    page.reload()
    actions = page.locator('.auth-guest-welcome .auth-guest-options button')
    expect(actions).to_have_count(2)
    if play:
        expect(actions.first).to_be_disabled()
        expect(actions.last).to_be_disabled()
        age_box = page.locator('.auth-guest-welcome input[type=checkbox]')
        expect(age_box).not_to_be_checked()
        age_box.check()
    expect(actions.first).to_be_enabled()
    expect(actions.last).to_be_enabled()
    if play:
        age_box.uncheck()
        expect(actions.last).to_be_disabled()
    assert not errors and not writes, (errors,writes)
    context.close()
    print('PASS',locale,release or 'standard','terms, guest choices, no account write')


if __name__ == '__main__':
    root = Path(sys.argv[1]).resolve()
    assert (root / 'index.html').is_file()
    with ThreadingHTTPServer(('127.0.0.1',0), partial(StaticApp,directory=str(root))) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch()
        try:
            for release in ('free-v1', 'play-v1', None):
                for zh in (True, False):
                    verify(browser, f'http://127.0.0.1:{server.server_port}', zh, release)
        finally:
            browser.close()
            server.shutdown()
