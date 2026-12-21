"""Exercise a broken entry download and a fresh retry in a Chromium service build."""
import re
import sys
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright

ORIGIN = 'http://127.0.0.1:12473'


def verify(browser, build, chunk, native):
    page = browser.new_page(locale='en-US', viewport={'width': 320, 'height': 568},
                            is_mobile=True, has_touch=True, reduced_motion='reduce')
    page.set_default_timeout(5000)
    writes, blocked, errors = [], [], []
    outage = True
    if native:
        page.add_init_script("""{
          localStorage.setItem('elysium.lang.v1', 'zh-CN')
          window.Capacitor = {isNativePlatform:()=>true, getPlatform:()=>'android',
            isPluginAvailable:()=>false, nativePromise:async()=>({})}
        }""")
    page.on('pageerror', lambda error: errors.append(str(error)))

    def handle(route):
        req = route.request
        path = urlsplit(req.url).path
        if not req.url.startswith(ORIGIN + '/'):
            return route.abort()
        if req.method != 'GET':
            writes.append(path)
        if path.startswith('/v1/'):
            if path == '/v1/sessions/current':
                return route.fulfill(status=401, json={'error': {'code': 'UNAUTHENTICATED'}})
            if path == '/v1/auth/providers':
                return route.fulfill(json={'data': [], 'meta': {'loginPolicy': dict(
                    revision=1, channels=['account','guest'], preferred='account',
                    registration='open', maintenance=False, resetEnabled=False)}})
            return route.fulfill(json={'data': []})
        file = (build / (path.lstrip('/') or 'index.html')).resolve()
        if not file.is_relative_to(build) or not file.is_file():
            return route.fulfill(status=404)
        # Chromium can retry a failed modulepreload when import() runs.
        # Keep the asset unavailable until the user can actually retry.
        if outage and re.fullmatch(r'/assets/' + chunk + r'-[\w-]{8}\.js', path):
            blocked.append(path)
            return route.abort('connectionreset')
        mime = {'.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css'}
        return route.fulfill(path=file, content_type=mime.get(file.suffix))

    try:
        page.route('**/*', handle)
        page.goto(ORIGIN, wait_until='domcontentloaded')
        retry = page.get_by_role('button', name='重新打开' if native else 'Reload', exact=True)
        expect(retry).to_be_visible(timeout=4000)
        assert blocked and not writes
        assert page.locator('.native-launch').count() == 0
        assert retry.bounding_box()['height'] >= 44
        outage = False
        with page.expect_navigation():
            retry.tap()
        expect(page.locator('.auth-account-start')).to_be_visible()
        expect(retry).to_have_count(0)
        assert not writes and not errors, (writes, errors)
        print('PASS',chunk, 'native zh' if native else 'web en', 'manual retry')
    finally:
        page.close()


if __name__ == '__main__':
    build = Path(sys.argv[1]).resolve()
    assert (build/'index.html').is_file()
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        for chunk in ('index', 'entry', 'App'):
            for native in (False, True):
                verify(browser, build, chunk, native)
        browser.close()
