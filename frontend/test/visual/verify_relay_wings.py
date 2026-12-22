"""Isolated test-mode build. Exercise four people sharing light, never a real invitation."""
import argparse
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright
from verify_world import StaticApp


def verify(browser, origin, root, output, zh):
    locale, size = ('zh-CN', (390, 844)) if zh else ('en-US', (320, 568))
    page = browser.new_page(locale=locale, viewport=dict(zip(('width', 'height'), size)),
                            has_touch=True, is_mobile=True, reduced_motion='reduce')
    page.set_default_timeout(5000)
    errors, writes = [], []
    page.on('pageerror', lambda e: errors.append(str(e)))
    ticket = dict(id=str(uuid4()), world='courtyard', gift='cloth', message='A little light',
                  count=3, capacity=4, seat=None, wishes=[None, 'light', 'stars'], returnParcel=None)

    def handle(route):
        request = route.request
        path = urlsplit(request.url).path
        if not request.url.startswith(origin + '/'):
            return route.abort()
        if path.startswith('/relay'):
            return route.fulfill(path=root / 'index.html')
        if path == '/api/relay/home':
            return route.fulfill(json=dict(flight=None, ticket=None))
        if path == '/api/relay/' + ticket['id'] + '/fuel' and request.method == 'POST':
            writes.append(request.post_data_json)
            ticket.update(seat=3, count=4, wishes=[None, 'light', 'stars', writes[-1]['wish']])
            return route.fulfill(json=ticket)
        if path == '/api/relay/' + ticket['id'] and request.method == 'GET':
            return route.fulfill(json=ticket)
        if request.method != 'GET' or path.startswith('/api/relay/'):
            errors.append(path)
            return route.abort()
        return route.continue_()

    def snapshot(phase):
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth+1')
        assert not errors, errors
        if output:
            output.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=output / f'{locale}-relay-{phase}.png', animations='disabled', full_page=True)

    page.route('**/*', handle)
    page.add_init_script("Object.defineProperty(navigator, 'share', {value:undefined})")
    get = page.locator
    try:
        page.goto(origin + '/relay')
        expect(get('.rw-wing-start')).to_be_visible()
        get('.rw-choices select').select_option('courtyard')
        get('.rw-choices button').last.tap()
        expect(get('.rw-choices button').last).to_have_attribute('aria-pressed', 'true')
        snapshot('invite')
        page.goto(origin + '/relay/' + ticket['id'])
        expect(get('.rw-mission')).to_contain_text('还差 1 位' if zh else '1 more person')
        expect(get('.rw-port .wing-mark')).to_have_count(0)
        get('.rw-wish select').select_option('warmth')
        snapshot('contribute')
        get('.rw-core').tap()
        expect(get('.rw-wing')).to_be_visible()
        expect(get('.rw-signal-hit')).to_have_count(4)
        expect(get('.rw-radio')).to_contain_text('添衣' if zh else 'Keep warm')
        get('.rw-signal-hit').nth(2).click()
        expect(get('.rw-radio')).to_contain_text('星星' if zh else 'stars')
        expect(get('.rw-line span')).to_have_text('04 / 04')
        snapshot('together')
        get('.rw-tear').click()
        expect(get('.rw-booking')).to_be_visible()
        get('.rw-booking .rw-minor').tap()
        expect(get('.rw-tear')).to_be_visible()
        get('.rw-primary').tap()
        expect(get('.cinema-hint')).to_be_visible(timeout=15000)
        for phase in range(3):
            expect(get('.cinema-canvas')).to_have_attribute('data-phase', str(phase))
            if phase == 1:
                snapshot('wings')
            get('.cinema .pp-row button').first.tap()
        expect(get('.rw-receipt')).to_be_visible()
        expect(get('.rw-letters li')).to_have_count(3)
        snapshot('keepsake')
        assert writes == [dict(wish='warmth')]
        print('PASS', locale, 'invite, wish, 4 beacons, return stamp, replay and receipt')
    except BaseException:
        print(get('body').inner_text()[:300], errors)
        snapshot('unexpected')
        raise
    finally:
        page.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('build', type=Path)
    parser.add_argument('--screenshots', type=Path)
    args = parser.parse_args()
    root = args.build.resolve()
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(StaticApp, directory=str(root))) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch()
        try:
            for zh in (True, False):
                verify(browser, f'http://127.0.0.1:{server.server_port}', root, args.screenshots, zh)
        finally:
            browser.close()
            server.shutdown()
