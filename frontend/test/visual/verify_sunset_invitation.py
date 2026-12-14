"""Open a public invitation, see the water, and leave without joining. Service build only."""
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit
import sys

from playwright.sync_api import expect, sync_playwright
from verify_world import StaticApp


def verify(browser, origin, root, lang, width, height, output):
    zh = lang == 'zh-CN'
    page = browser.new_page(locale=lang, viewport={'width': width, 'height': height},
                            is_mobile=True, has_touch=True, reduced_motion='reduce')
    page.set_default_timeout(9000)
    token = 'a' * 43
    endpoint = '/v1/public/referrals/' + token
    requests, errors = [], []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.add_init_script("localStorage.setItem('elysium.v1',JSON.stringify({theme:'day'}))")

    def handle(route):
        request = route.request
        path = urlsplit(request.url).path
        if not request.url.startswith(origin + '/'):
            return route.abort()
        if path == '/invite/' + token:
            return route.fulfill(path=root / 'index.html')
        if not path.startswith('/v1/'):
            return route.continue_()
        requests.append((request.method, path))
        if path == endpoint and request.method == 'GET':
            return route.fulfill(json={'data': {'campaign': 'first-memory-v1', 'publicName': 'Kai'}})
        # Only the explicit join control may get this far. Do not accept it.
        if path == '/v1/sessions/current':
            return route.fulfill(status=401, json={'error': {'code': 'UNAUTHENTICATED'}})
        return route.fulfill(status=503, json={'error': {'code': 'UNAVAILABLE'}})

    page.route('**/*', handle)
    try:
        page.goto(origin + '/invite/' + token)
        ticket = page.locator('.gi-sunset')
        expect(ticket).to_be_visible()
        if output:
            page.screenshot(path=output / (lang + '-ticket.png'))
        ticket.tap()
        scene = page.locator('.guest-worlds .world-place')
        expect(scene).to_have_attribute('data-panorama', 'true', timeout=15000)
        expect(scene).to_contain_text('18:00')
        expect(page.locator('.gi-public')).to_be_hidden()
        expect(page.locator('.visit-resident')).to_have_count(0)
        if output:
            page.screenshot(path=output / (lang + '-sunset.png'))
        page.locator('.visit-header button').first.tap()
        expect(ticket).to_be_focused()
        assert requests and set(requests) == {('GET', endpoint)}, requests
        page.locator('.gi-link').tap()
        expect(page.locator('.gi-public .gg-error')).to_be_visible()
        assert requests[-2:] == [('GET', '/v1/sessions/current'), ('POST', endpoint + '/join')], requests
        expect(ticket).to_be_enabled()
        assert not errors, errors
        print('PASS', lang, 'public scenery, explicit join and failure recovery')
    finally:
        page.close()


if __name__ == '__main__':
    root = Path(sys.argv[1]).resolve()
    output = Path(sys.argv[2]).resolve() if len(sys.argv) > 2 else None
    if output:
        output.mkdir(parents=True, exist_ok=True)
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(StaticApp, directory=str(root))) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch(args=['--enable-unsafe-swiftshader'])
        try:
            for lang, w, h in [('zh-CN', 390, 844), ('en-US', 320, 640)]:
                verify(browser, f'http://127.0.0.1:{server.server_port}', root, lang, w, h, output)
        finally:
            browser.close()
            server.shutdown()
