"""Exercise the service bundle's native handoff without a network or a real account."""
import json
import sys
import time
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright

origin = 'https://launch.invalid/'


def verify(browser, root, case, platform, padded=False):
    recovery = case in ('recovery', 'recovery-calm')
    compact = case == 'compact' or recovery or padded
    theme = 'night' if case in ('compact', 'cached', 'calm') else 'day'
    reduced = case in ('calm', 'system', 'recovery-calm')
    page = browser.new_page(viewport=dict(width=320, height=568) if compact else dict(width=390, height=844),
                            is_mobile=True, has_touch=True, locale='zh-CN', service_workers='block',
                            color_scheme='light' if theme == 'night' else 'dark',
                            reduced_motion='reduce' if case in ('system', 'recovery-calm') else 'no-preference')
    errors, writes, missing, media = [], [], [], []
    page.on('pageerror', lambda e: errors.append(str(e)))
    now = int(time.time() * 1000)
    snapshot = dict(version=1, accountId=str(uuid4()), sessionId=str(uuid4()), expiresAt=now + 60000,
                    savedAt=now - 6000, rows=[dict(name='阿岚', world='tide', group=False, preview='明天见')])
    settings = dict(platform=platform, insets=case == 'login', padded=padded, prefs=dict(theme=theme, calm=case == 'calm'),
                    snapshot=json.dumps(snapshot) if case == 'cached' else None, sessionPresent=recovery or case == 'cached')
    page.add_init_script('const setup = ' + json.dumps(settings) + """
        if (setup.padded) {
          // Android can move the WebView into a smaller, asymmetric content
          // rectangle. The icon must retain the centre of the original window.
          const prepare = new MutationObserver(() => {
            if (!document.documentElement) return
            prepare.disconnect()
            const s = document.documentElement.style
            s.setProperty('--launch-left', '3px')
            s.setProperty('--launch-top', '-12.375px')
            s.setProperty('--launch-size', '172px')
          })
          prepare.observe(document, {childList:true})
        }
        localStorage.setItem('elysium.v1', JSON.stringify(setup.prefs))
        Object.defineProperty(navigator, 'onLine', {value: false})
        window.Capacitor = { isNativePlatform: () => true, getPlatform: () => setup.platform,
          nativePromise: async (p,m) => {
            if (p === 'OfflineHome' && m === 'read') {
              const layer = document.querySelector('.native-launch')
              const animations = layer.getAnimations({subtree:true})
              const emblem = layer.querySelector('.launch-emblem')
              const bounds = emblem.getBoundingClientRect()
              window.opening = {night: layer.classList.contains('night'), animations: animations.length,
                visibleTrails: !!layer.querySelector('.launch-trails')?.getClientRects().length,
                markAnimations: emblem.getAnimations({subtree:true}).length,
                pose: [bounds.x, bounds.y, bounds.width, bounds.height]}
              return {snapshot: setup.snapshot, sessionPresent: setup.sessionPresent}
            }
            return {}
          }
        }
        // Observe the first real touch before the page's capture listener can
        // dismiss the launch layer. A second touch must never be necessary.
        window.addEventListener('pointerdown', event => {
          window.firstTap = {during: !!document.querySelector('.native-launch[data-into]'),
            hitForm: !!event.target.closest('.auth-form button')}
        }, {capture:true, once:true})
        // Seek the mark and the SVG together. Measure the leading end of each
        // painted dash in screen space, not just the number of paths in the DOM.
        function measureTrails(layer, mark, landing, logo, duration) {
          const svg = layer.querySelector('.launch-trails')
          const paths = [...svg.querySelectorAll('.launch-comet')]
          const motions = [landing, ...svg.getAnimations({subtree:true})]
          const times = motions.map(a => a.currentTime)
          const center = el => {
            const r = el.getBoundingClientRect()
            return {x:r.left + r.width / 2, y:r.top + r.height / 2}
          }
          const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y)
          const point = (p, f) => p.getPointAtLength(f * p.getTotalLength()).matrixTransform(p.getScreenCTM())
          const seek = f => motions.forEach(a => { a.currentTime = f * duration })
          const sample = f => {
            seek(f)
            const body = center(mark)
            const tips = paths.map(p => {
              const style = getComputedStyle(p)
              const length = p.pathLength.baseVal || p.getTotalLength()
              return point(p, (parseFloat(style.strokeDasharray) - parseFloat(style.strokeDashoffset)) / length)
            })
            return {gap:Math.max(...tips.map(p => distance(p, body))), spread:distance(...tips),
              opacity:Math.min(...paths.map(p => getComputedStyle(p).opacity * getComputedStyle(svg).opacity)),
              remaining:tips.map(p => distance(p, center(logo)))}
          }
          try {
            const start = sample(.26), middle = sample(.46)
            const endGap = Math.max(...paths.map(p => distance(point(p, 1), center(logo))))
            const colors = new Set(paths.map(p => getComputedStyle(p).stroke)).size
            seek(.94)
            return {start, middle, endGap, colors, faded:Number(getComputedStyle(svg).opacity)}
          } finally {
            motions.forEach((a,i) => { a.currentTime = times[i] })
          }
        }
        window.handoffs = []
        new MutationObserver(records => {
          for (const {target} of records) {
            const mark = target.querySelector('.launch-emblem')
            const logo = document.querySelector(':is(.auth-root, .session-recovery) .auth-butterfly')
            const home = target.dataset.into === 'home'
            const exit = home ? target : mark
            const animation = exit.getAnimations().find(a => a.effect.target === exit && !a.effect.pseudoElement)
            if (!animation) throw Error('Missing handoff animation')
            const duration = animation.effect.getTiming().duration
            // Only an actual flight to the login mark may fold the wings.
            const folds = home ? [] : [...mark.querySelectorAll('.brand-wing')].map(wing => {
              const beat = wing.getAnimations().find(a => a.animationName === 'launchBeat')
              const start = beat.currentTime
              beat.currentTime = beat.effect.getTiming().duration * .29
              const matrix = new DOMMatrix(getComputedStyle(wing).transform)
              beat.currentTime = start
              return matrix.m13
            })
            // Inspect the actual final transform, then resume at the original time.
            const t = animation.currentTime
            const samples = home ? [0, .1, .29, .5, .63, .8, .99].map(at => {
              animation.currentTime = at * duration
              const r = mark.getBoundingClientRect()
              const drift = Math.max(...[r.x, r.y, r.width, r.height].map((v,i) => Math.abs(v - opening.pose[i])))
              return {drift, opacity:Number(getComputedStyle(target).opacity),
                moving:mark.getAnimations({subtree:true}).length,
                split:!!mark.querySelector('.brand-wing').getClientRects().length}
            }) : []
            animation.currentTime = duration - 1
            const a = mark.getBoundingClientRect(), b = logo?.getBoundingClientRect()
            animation.currentTime = t
            const drift = b ? Math.max(...['x','y','width','height'].map(k => Math.abs(a[k] - b[k]))) : 0
            exit.dispatchEvent(new AnimationEvent('animationend', {pseudoElement:'::before'}))
            window.handoffs.push({into:target.dataset.into, drift, duration, folds, samples,
              trails:logo ? measureTrails(target, mark, animation, logo, duration) : null,
              hiddenTrails:!target.querySelector('.launch-trails').getClientRects().length,
              retained:target.isConnected,
              transparent:getComputedStyle(target).pointerEvents === 'none' && target.getAttribute('aria-hidden') === 'true',
              sweeps:target.querySelectorAll('.launch-comet').length,
              ready:!!document.querySelector('.auth-form button, .meet-conversation, .meet-connection [role=status], .meet-title [role=status], .session-recovery [role=status]')})
            if (setup.insets) {
              // Late platform insets move the mark after the first measurement.
              window.landingMark = mark
              document.documentElement.style.setProperty('--safe-area-inset-top', '47px')
              document.documentElement.style.setProperty('--safe-area-inset-bottom', '34px')
            }
          }
        }).observe(document, {subtree:true, attributes:true, attributeFilter:['data-into']})
    """)

    def serve(route):
        if route.request.method != 'GET':
            writes.append(route.request.url)
        url = route.request.url
        if route.request.resource_type == 'media' or urlsplit(url).path.lower().endswith(('.mp4', '.webm', '.mov')):
            media.append(url)
        if url == origin:
            return route.fulfill(path=root if root.is_file() else root / 'index.html')
        if url.startswith(origin + 'assets/'):
            asset = root / url[len(origin):]
            if asset.is_file():
                return route.fulfill(path=asset)
            missing.append(url)
        route.abort('internetdisconnected')

    page.route('**/*', serve)
    page.goto(origin, wait_until='domcontentloaded')
    if recovery:
        expect(page.locator('.meet-connection [role=status]')).to_contain_text('联网后会自动更新')
        expect(page.locator('.auth-root, .meet-conversation, .session-recovery, .meet-arrival')).to_have_count(0)
        expect(page.locator('.meet-connection [role=status]')).to_be_in_viewport()
    elif case == 'cached':
        expect(page.locator('.meet-conversation')).to_contain_text('明天见')
        expect(page.locator('.auth-root')).to_have_count(0)
        page.locator('.meet-conversation').tap()
        expect(page.locator('.meet-picker')).to_contain_text('完整对话')
    else:
        expect(page.locator('.auth-root')).to_have_attribute('data-playing', 'false')
        expect(page.locator('.auth-form')).not_to_contain_text('网络')
        login = page.get_by_role('button', name='登录', exact=True)
        y = login.bounding_box()['y']
        height = page.viewport_size['height']
        assert .44 * height < y < .62 * height, (case, y)
        legal = page.locator('.auth-legal').bounding_box()
        bottom = height - legal['y'] - legal['height']
        assert (34 if case == 'login' else 10) <= bottom < .14 * height, (case, bottom)
        assert page.locator('.auth-body').evaluate('el => el.scrollHeight <= el.clientHeight + 1')
        if case == 'tap':
            login.tap()
            assert page.evaluate('firstTap.during && firstTap.hitForm'), page.evaluate('firstTap')
            expect(page.locator('.auth-form')).to_contain_text('请联网后再登录')
            assert abs(login.bounding_box()['y'] - y) < 1
        expect(page.locator('.auth-root .auth-butterfly')).to_be_visible()
    expect(page.locator('.native-launch')).to_have_count(0)
    expect(page.locator('video, .auth-identity :is(button, a[href], [role=button])')).to_have_count(0)
    if case == 'login':
        assert page.evaluate("""() => {
          const rect = document.querySelector('.auth-butterfly').getBoundingClientRect()
          const endY = innerHeight / 2 + parseFloat(landingMark.style.getPropertyValue('--land-y'))
          return Math.abs(rect.top + rect.height / 2 - endY) < 1
        }""")
        # The butterfly is the resting brand mark, not a hit target.
        before = page.evaluate('history.length')
        box = page.locator('.auth-butterfly').bounding_box()
        page.touchscreen.tap(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2)
        expect(page.locator('video, [role=dialog]')).to_have_count(0)
        assert page.evaluate('history.length') == before and page.url == origin
    page.evaluate("window.dispatchEvent(new Event('pageshow'))")
    opening, results = page.evaluate('[window.opening, window.handoffs]')
    assert not (errors or writes or missing or media), (case, errors, writes, missing, media)
    assert opening['night'] == (theme == 'night') and (opening['animations'] == 0) == reduced, (case, opening)
    assert opening['markAnimations'] == 0, (case, opening)
    if padded:
        x, y, w, h = opening['pose']
        assert w == h == 172 and abs(x + w / 2 - 163) < .5 and abs(y + h / 2 - 271.625) < .5, opening
    if reduced:
        assert not opening['visibleTrails'], (case, opening)
        assert not results, results
    else:
        assert len(results) == 1, results
        handoff = results[0]
        if case == 'cached' or recovery:
            samples = handoff['samples']
            assert len(samples) == 7 and handoff['duration'] <= 240, handoff
            assert all(s['drift'] < .5 and not s['moving'] and not s['split'] for s in samples), samples
            opacity = [s['opacity'] for s in samples]
            assert opacity[0] == 1 and opacity[-1] < .01 and opacity == sorted(opacity, reverse=True), opacity
        else:
            left, right = handoff['folds']
            assert left * right < -.5, (case, handoff)
        assert handoff['into'] == ('home' if case == 'cached' or recovery else 'login'), results
        assert handoff['retained'] and handoff['ready'] and handoff['transparent'] and handoff['sweeps'] == 2, results
        assert 0 < handoff['duration'] < 650 and handoff['drift'] < 1, results
        assert handoff['hiddenTrails'] == (case == 'cached' or recovery), results
        if case != 'cached' and not recovery:
            trace = handoff['trails']
            assert trace['colors'] == 2 and trace['endGap'] < 16 and trace['faded'] < .05, trace
            for sample in (trace['start'], trace['middle']):
                assert sample['gap'] < 32 and sample['spread'] > 2 and sample['opacity'] > .1, trace
            # Both strokes follow the butterfly toward one target.
            assert all(a > b + 5 for a, b in zip(trace['start']['remaining'], trace['middle']['remaining'])), trace
    print(platform, case + ('-padded' if padded else ''), opening, results)
    page.close()


if __name__ == '__main__':
    with sync_playwright() as pw:
        for index, path in enumerate(sys.argv[1:]):
            browser = (pw.chromium if index == 0 else pw.webkit).launch()
            for case in ('login', 'compact', 'tap', 'cached', 'recovery', 'recovery-calm', 'system', 'calm'):
                verify(browser, Path(path).resolve(), case, 'android' if index == 0 else 'ios')
            if index == 0:
                for case in ('compact', 'cached'):
                    verify(browser, Path(path).resolve(), case, 'android', padded=True)
            browser.close()
