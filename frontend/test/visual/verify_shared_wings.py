"""Public shared wishes. Isolated service fixtures only, no messages or rewards sent."""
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


def verify(browser, origin, root, output, locale, fallback=False, history=False):
    zh = locale == 'zh-CN'
    width = 390 if zh else 320
    page = browser.new_page(locale=locale, viewport={'width': width, 'height': 844 if zh else 620},
                            is_mobile=True, has_touch=True, reduced_motion='reduce' if zh or fallback else 'no-preference')
    page.set_default_timeout(8500)
    page.add_init_script("localStorage.setItem('elysium.v1', " + json.dumps(json.dumps(dict(
        theme='night' if zh else 'day', large=not zh))) + ")")
    if history:
        page.add_init_script('''Object.defineProperty(navigator,'userAgent',{
          value:navigator.userAgent+' ElynearMarket/global ElynearRelease/play-v1'})''')
    if fallback:
        page.add_init_script("""const acquire=HTMLCanvasElement.prototype.getContext;
          HTMLCanvasElement.prototype.getContext=function(name,...args){
            return name.startsWith('webgl') ? null : acquire.call(this,name,...args)
          }""")
    token = 's' * 43
    public = '/gifts/' + token
    endpoint = '/v1/public/shared-albums/' + token
    wish = '一起在这里点亮一盏灯。' if zh else 'A little light for you.'
    before = 18 if not fallback else 4
    item = dict(kind='flight', rulesVersion=2, capacity=8, title='安安' if zh else 'A friend with a very long name',
                message='风一直在吹，树影也在。' if zh else 'The shadows on the wall still dance.',
                status='active', current=before, target=20, contribution=None,
                viewerScope=dict(kind='anonymous', id='e'*64))
    entry = dict(id=str(uuid4()), text=wish, version=1, seat=None, status='pending')
    errors, writes = [], []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('console', lambda m: errors.append(m.text[:160]) if 'WebGLProgram: Shader Error' in m.text else None)

    def handle(route):
        req = route.request
        path = urlsplit(req.url).path
        if not req.url.startswith(origin + '/'):
            return route.abort()
        if path == public:
            return route.fulfill(path=root / 'index.html')
        if not path.startswith('/v1/'):
            return route.continue_()
        if path == '/v1/sessions/current' and req.method == 'GET':
            return route.fulfill(status=401, json={'error': {'code': 'UNAUTHENTICATED'}})
        if path == endpoint and req.method == 'GET':
            return route.fulfill(json=dict(data=item))
        if not history and path == endpoint + '/contributions' and req.method == 'POST':
            assert req.headers['x-xijie-album-viewer'] == item['viewerScope']['id']
            assert req.post_data_json == dict(text=wish, allowAdoption=True)
            writes.append(req.headers['idempotency-key'])
            if len(writes) == 1:
                return route.abort()
            item['contribution'] = entry
            return route.fulfill(json=dict(data=entry))
        if writes and path == endpoint + '/submission-commands/' + writes[-1] and req.method == 'GET':
            return route.fulfill(json=dict(data=dict(state='accepted', contribution=entry)))
        if not history and path == endpoint + '/contributions/' + entry['id'] + '/withdraw' and req.method == 'POST':
            assert req.headers['x-xijie-album-viewer'] == item['viewerScope']['id']
            writes.append(req.headers['idempotency-key'])
            entry.update(status='withdrawn', text='', version=3, seat=None)
            item.update(status='active', current=before)
            return route.fulfill(json=dict(data=entry))
        errors.append((req.method, path))
        return route.abort()

    get = page.locator

    def snapshot(name):
        assert not errors, errors
        assert get('.gg-scroll').evaluate('el=>el.scrollWidth<=el.clientWidth+1')
        if output:
            output.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=output / f'{locale}-wish-{name}.png', animations='disabled')

    def lights(n):
        bar = get('.gg-goal [role=progressbar]')
        expect(bar).to_have_attribute('aria-valuenow', str(n))
        expect(bar.locator('i[data-done=true]')).to_have_count(n)
        expect(get('[data-goal-scene=flight] canvas')).to_have_attribute('aria-label',
               ('已点亮 %d/20 盏灯，%s' % (n, '双翼已合拢' if n == 20 else '等待同行者')) if zh else f'{n} of 20 lights lit')
        expect(get('.gg-count span')).to_have_text(f'{n} / 20')

    page.route('**/*', handle)
    try:
        page.goto(origin + public)
        lights(before)
        if fallback:
            expect(get('[data-goal-scene=flight] [role=status]')).to_be_visible()
        else:
            canvas = get('[data-goal-scene=flight] canvas')
            expect(canvas).to_have_css('opacity','1')
            canvas.focus()
            page.keyboard.press('ArrowRight')
            page.keyboard.press('Home')
            canvas.blur()
        page.wait_for_timeout(900)
        snapshot('history' if history else 'still' if fallback else 'open')
        if history:
            expect(get('.gg-help')).to_have_count(0)
            expect(get('.gg-content button')).to_have_count(0)
            assert not writes
            print('PASS',locale,'Play history only')
            return
        get('.gg-help textarea').fill(wish)
        get('.gg-help button').tap()
        expect(get('.gg-notice')).to_contain_text('再提交' if zh else 'Submit again')
        expect(get('.gg-help textarea')).to_have_value(wish)
        lights(before)
        get('.gg-help button').tap()
        expect(get('.gg-contributions small')).to_contain_text('等待审核' if zh else 'Awaiting review')
        expect(get('.gg-postage')).to_have_count(0)
        expect(get('.gg-contributions em')).to_have_count(0)
        lights(before)
        snapshot('pending-offline' if fallback else 'pending')
        assert len(writes) == 2 and len(set(writes)) == 1
        entry.update(status='approved',version=2,seat=8 if before==18 else 1)
        item.update(status='complete' if before==18 else 'active', current=before+2)
        page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        lights(before+2)
        expect(get('.gg-contributions em')).to_contain_text('+2')
        expect(get('.gg-postage')).to_be_visible()
        expect(get('.gg-hero-caption small')).to_have_text('共同心愿' if zh else 'Shared wish')
        expect(get('.gg-notice')).to_contain_text('通过审核' if zh else 'approved')
        get('.gg-scroll').evaluate('el=>el.scrollTop=0')
        page.wait_for_timeout(1100)
        snapshot('approved-still' if fallback else 'approved')
        assert len(writes) == 2
        get('.gg-content > button').filter(has_text='撤回我的投稿' if zh else 'Withdraw my contribution').tap()
        expect(get('.gg-notice')).to_contain_text('已撤回' if zh else 'withdrawn')
        lights(before)
        expect(get('.gg-postage')).to_have_count(0)
        expect(get('.gg-contributions article')).to_have_count(0)
        assert wish not in get('body').inner_text()
        assert len(writes) == 3 and len(set(writes)) == 2
        snapshot('withdrawn-still' if fallback else 'withdrawn')
        print('PASS', locale, 'no WebGL' if fallback else '3D', 'retry, pending, approved, withdrawn and exact lights')
    except BaseException:
        print(get('body').inner_text()[-340:], errors)
        if output:
            output.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=output / f'{locale}-unexpected.png')
        raise
    finally:
        page.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('build', type=Path)
    parser.add_argument('--screenshots', type=Path)
    parser.add_argument('--play', action='store_true')
    args = parser.parse_args()
    root = args.build.resolve()
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(StaticApp, directory=str(root))) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch()
        try:
            for locale in ['zh-CN', 'en-US']:
                for fallback in ([False] if args.play else [True, False]):
                    verify(browser, f'http://127.0.0.1:{server.server_port}', root, args.screenshots,
                           locale, fallback=fallback, history=args.play)
        finally:
            browser.close()
            server.shutdown()
