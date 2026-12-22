"""Exercise the four editorial drafts on an isolated copy with a service-mode build."""
import argparse
import json
import os
import shutil
import subprocess
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from urllib.parse import urlsplit
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[3]


def prepare(temp):
    public = temp / 'public' / 'world-themes'
    public.mkdir(parents=True)
    builtin = ROOT / 'frontend/public/world-themes'
    (public / 'builtin').mkdir()
    for image in (builtin / 'builtin').glob('*.webp'):
        shutil.copyfile(image, public / 'builtin' / image.name)
    shutil.copyfile(builtin / 'builtin.json', public / 'builtin.json')
    env = {**os.environ, 'WORLD_THEMES_DIR': str(public), 'WORLD_THEMES_PRIVATE_DIR': str(temp / 'drafts')}
    subprocess.run(['node', 'docs/elynear-stories-vol1/prepare-draft.mjs', 'rain', 'wash', 'ferry', 'kitchen'],
                   cwd=ROOT, env=env, check=True)
    assert not (public / 'current.json').exists()
    subprocess.run(['node', '--input-type=module', '-e', """
        import {themeStore} from './deploy/world-themes/themes.mjs'
        const store = await themeStore(process.env.WORLD_THEMES_DIR, process.env.WORLD_THEMES_PRIVATE_DIR)
        const {history} = await store.state()
        await store.activate(history[0].id, 'builtin')
    """], cwd=ROOT, env=env, check=True)
    return public


class Local(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        if self.path.startswith('/world-themes/'):
            self.directory = str(library.parent)
        super().do_GET()


def clock_targets(page):
    assert page.locator('.scenic-view .visit-times button').evaluate_all("""buttons=>{
        const slider=document.querySelector('.scenic-view .visit-track input').getBoundingClientRect()
        return buttons.length===5 && buttons.every(b=>{
            const r=b.getBoundingClientRect(), x=r.left+r.width/2
            return r.width>=44 && r.height>=44 && r.top>=slider.bottom && r.bottom<=innerHeight &&
                [r.top+2, r.bottom-2].every(y=>b.contains(document.elementFromPoint(x,y)))
        })
    }""")


def hit(page, selector):
    result = page.locator(selector).evaluate_all("""buttons => buttons.map(b=>{
        const r=b.getBoundingClientRect(), x=r.left+r.width/2, y=r.top+r.height/2
        const at=document.elementFromPoint(x,y)
        return [b.getAttribute('aria-label')||b.textContent.trim(),Math.round(x),Math.round(y),
          (r.width>=35 && r.height>=35 && r.y>=-1 && r.x>=-1 && r.bottom<=innerHeight+1 && r.right<=innerWidth+1
           && b.contains(at)) ? 'ok' : at?.outerHTML?.slice(0,78)||'miss']
    })""")
    assert result and all(row[-1] == 'ok' for row in result), result
    return result


def test(browser, origin, locale, large=False, loss=False, offline=False, native=False, low_gpu=False):
    zh = locale == 'zh-CN'
    account, session, world, person = [str(uuid4()) for _ in range(4)]
    label = locale + ('-large' if large else '') + ('-loss' if loss else '') + ('-offline' if offline else '') + ('-still' if low_gpu else '')
    errors, requests, blocked = [], [], []
    page = browser.new_page(locale=locale, timezone_id='Asia/Singapore', is_mobile=True, has_touch=True,
                            reduced_motion='reduce', viewport=dict(width=390, height=844))
    page.set_default_timeout(8500)
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.clock.set_fixed_time('2026-12-19T10:00:00+08:00')
    page.add_init_script("localStorage.setItem('elysium.v1'," + json.dumps(json.dumps({'large': large, 'theme': 'day'})) + ")")
    if low_gpu:
        page.add_init_script("""const acquire=HTMLCanvasElement.prototype.getContext;
            HTMLCanvasElement.prototype.getContext=function(name, ...rest){
                return name.startsWith('webgl') ? null : acquire.call(this,name,...rest)
            }""")
    if native:
        page.add_init_script("""window.Capacitor={isNativePlatform:()=>true,getPlatform:()=>'android',
            isPluginAvailable:()=>false,Plugins:{}}""")

    def snapshot(name):
        if args.screenshots:
            args.screenshots.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=str(args.screenshots / (label + '-' + name + '.png')), animations='disabled')

    fail_panorama, fail_audio = loss, loss

    def route_fixture(route):
        req = route.request
        path = urlsplit(req.url).path
        if not req.url.startswith(origin + '/'):
            return route.abort()
        if path.startswith('/world-themes/'):
            requests.append(path)
            if offline and path.endswith('current.json'):
                return route.abort('connectionreset')
            if '/w-' in path and ((fail_panorama and path.endswith('.webp')) or (fail_audio and path.endswith('.mp3'))):
                blocked.append(path)
                return route.abort('connectionreset')
        if not path.startswith('/v1/'):
            return route.continue_()
        data = []
        if path == '/v1/sessions/current':
            data = dict(id=session, accountId=account, expiresAt='2099-12-10T12:00:00Z')
        elif path == '/v1/accounts/me':
            data = dict(id=account, displayName='Ari', capabilities=dict(privateStoryDrafts=True))
        elif path == '/v1/operations/resolve':
            return route.fulfill(json={'campaign': None})
        elif path == '/v1/persons':
            data = [dict(id=person, worldId=world, displayName='小岚' if zh else 'Kai', relationship='Friend',
                         version=1, createdAt='2026-12-18T02:00:00.000Z')]
        elif path == '/v1/worlds':
            data = [dict(id=world, code='tide', enabled=True)]
        elif path == '/v1/worlds/' + world:
            data = dict(id=world, code='tide', enabled=True)
        elif path == '/v1/wallet':
            data = dict(version=1, asOf='2026-12-18T02:00:00.000Z', balances=[])
        elif req.method != 'GET' and path.startswith(('/v1/persons/', '/v1/conversations', '/v1/gift', '/v1/play')):
            errors.append('unexpected write ' + path)
        return route.fulfill(json=dict(data=data, meta={'nextCursor': None}))

    page.route('**/*', route_fixture)
    get = page.locator
    try:
        page.goto(origin)
        if offline:
            with page.expect_response('**/world-themes/builtin.json') as fallback:
                get('.app-bottom-nav button').nth(2).tap()
            assert fallback.value.ok
        else:
            get('.app-bottom-nav button').nth(2).tap()
        expect(get('.atlas-root')).to_have_attribute('data-world', 'tide')
        if offline:
            assert '/world-themes/current.json' in requests
            expect(get('.scenic-trigger')).to_have_count(0)
            get('.atlas-planet-target[tabindex="0"]').tap(position={'x': 85, 'y': 55})
            expect(get('.world-place')).to_have_attribute('data-panorama', 'true', timeout=18000)
            snapshot('builtin')
            assert not errors
            print('PASS', label, 'built-in world')
            return
        get('.scenic-trigger').tap()
        cards = get('.scenic-card')
        expect(cards).to_have_count(4)
        snapshot('catalog')
        for index, scene in enumerate(pack['worlds'][:1] if large or loss else pack['worlds']):
            title = scene['title'][0 if zh else 1]
            card = cards.nth(index)
            expect(card).to_contain_text(title)
            card.tap()
            if low_gpu:
                poster = get('.scenic-poster')
                expect(get('.scenic-loading')).to_have_attribute('data-poster', 'true')
                assert poster.evaluate('img=>img.naturalWidth>=1536')
                expect(poster).to_be_visible()
                hit(page, '.scenic-read, .scenic-music, .scenic-view .scenic-back, .scenic-loading button')
                get('.scenic-music').tap()
                expect(get('.scenic-music')).to_have_attribute('aria-pressed','true')
                snapshot('rain')
                get('.scenic-read').tap()
                expect(get('.scenic-note p')).to_have_text(scene['description'][0 if zh else 1])
                get('.scenic-note button').tap()
                get('.scenic-view .scenic-back').tap()
                expect(card).to_be_focused()
                assert not errors, errors
                print('PASS', label, 'static view, audio and note')
                return
            if loss:
                expect(get('.scenic-loading button')).to_be_visible(timeout=15000)
                hit(page, '.scenic-read, .scenic-view .scenic-back, .scenic-loading button')
                get('.scenic-read').tap()
                expect(get('.scenic-note p')).to_be_visible()
                get('.scenic-note button').tap()
                snapshot('interrupted')
                fail_panorama = False
                get('.scenic-loading button').tap()
            reset = get('.scenic-view .visit-center')
            expect(reset).to_be_visible(timeout=20000)
            page.wait_for_timeout(510)
            expect(get('.scenic-view .visit-arrival h2')).to_have_text(title)
            sizes = [(320,568), (360,640), (432,768), (690,360), (390,844)] if not index and not loss else [(390,844)]
            for width,height in sizes:
                page.set_viewport_size(dict(width=width,height=height))
                page.wait_for_timeout(390)
                snapshot(f'scene{index+1}-{width}')
                controls = hit(page, '.scenic-view .visit-header button, .scenic-view .visit-center')
                clock_targets(page)
                print(label, title, width, controls[-1])
                reset.tap(timeout=2200)
            music = get('.scenic-music')
            expect(music).to_have_attribute('aria-pressed','false')
            if loss:
                music.tap()
                expect(get('.scenic-view .visit-clock-notice')).to_be_visible()
                snapshot('audio-offline')
                fail_audio = False
            music.tap()
            expect(music).to_have_attribute('aria-pressed','true')
            page.wait_for_function("document.querySelector('.scenic-view audio').currentTime>0")
            music.tap()
            expect(music).to_have_attribute('aria-pressed','false')
            get('.scenic-read').tap()
            expect(get('.scenic-note p')).to_have_text(scene['description'][0 if zh else 1])
            expect(get('.scenic-note button')).to_be_focused()
            snapshot(f'note{index+1}')
            page.keyboard.press('Escape')
            expect(get('.scenic-note')).to_have_count(0)
            expect(get('.scenic-read')).to_be_focused()
            quiet = get('.scenic-view .visit-header button').last
            quiet.tap()
            expect(get('.scenic-view')).to_have_attribute('data-quiet','true')
            expect(get('.scenic-view .world-panorama')).to_be_focused()
            if large:
                page.keyboard.press('Enter')
            else:
                page.touchscreen.tap(170,280)
            expect(get('.scenic-view')).to_have_attribute('data-quiet','false')
            # A direct tap focuses the canvas for panning. Keyboard activation
            # returns to the button that hid the controls.
            expect(quiet if large else get('.scenic-view .world-panorama')).to_be_focused()
            # Check each draft independently. A different image crop can make
            # controls illegible even when a previous scene worked at night.
            for preset, clock, suffix in [(3,'18:00','dusk'), (0,'00:00','midnight')]:
                get('.scenic-view .visit-times button').nth(preset).tap(position={'x':22,'y':41})
                expect(get('.scenic-view time')).to_have_text(clock)
                expect(get('.scenic-view input[type=range]')).to_have_attribute(
                    'aria-valuetext', clock+' '+(('黄昏' if zh else 'Dusk') if preset else ('深夜' if zh else 'Late night')))
                page.wait_for_timeout(500)
                hit(page, '.scenic-view .visit-header button, .scenic-view .visit-center, .scenic-view .visit-times button')
                snapshot(suffix if not index else f'{suffix}{index+1}')
            if not index:
                music.tap()
                expect(music).to_have_attribute('aria-pressed','true')
                track = get('.scenic-view audio').element_handle()
            get('.scenic-view .scenic-back').tap()
            expect(card).to_be_focused()
            expect(get('.scenic-view audio')).to_have_count(0)
            if not index:
                page.wait_for_function('(audio)=>audio.paused',arg=track)
                card.tap()
                expect(get('.scenic-view time')).to_have_text('00:00',timeout=16000)
                expect(get('.scenic-music')).to_have_attribute('aria-pressed','false')
                get('.scenic-view .scenic-back').tap()
        get('.scenic-directory .scenic-back').tap()
        expect(get('.scenic-trigger')).to_be_focused()
        if loss:
            assert any(p.endswith('.webp') for p in blocked) and any(p.endswith('.mp3') for p in blocked)
        assert not errors, errors
        print('PASS', label)
    except BaseException:
        print(label, errors, requests[-5:], get('body').inner_text()[-224:])
        snapshot('error')
        raise
    finally:
        page.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('build', type=Path)
    parser.add_argument('--screenshots', type=Path)
    args = parser.parse_args()
    with TemporaryDirectory(prefix='scenic-experience-') as folder:
        library = prepare(Path(folder))
        pack = json.loads((library / 'current.json').read_text())
        with ThreadingHTTPServer(('127.0.0.1', 0), partial(Local, directory=str(args.build.resolve()))) as server, sync_playwright() as pw:
            Thread(target=server.serve_forever, daemon=True).start()
            browser = pw.chromium.launch()
            origin = f'http://127.0.0.1:{server.server_port}'
            try:
                test(browser, origin, 'en-US', low_gpu=True)
                test(browser, origin, 'zh-CN', native=True)
                test(browser, origin, 'en-US')
                test(browser, origin, 'en-US', large=True)
                test(browser, origin, 'zh-CN', large=True)
                test(browser, origin, 'zh-CN', loss=True)
                test(browser, origin, 'en-US', offline=True)
            finally:
                browser.close()
                server.shutdown()
