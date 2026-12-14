"""Exercise the service bundle's native handoff without a network or a real account."""
import json
import sys
import time
from pathlib import Path
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright

origin = 'https://launch.invalid/'


def verify(browser, root, case, platform):
    compact = case == 'compact'
    theme = 'night' if case in ('compact', 'cached', 'calm') else 'day'
    reduced = case in ('calm', 'system')
    page = browser.new_page(viewport=dict(width=320, height=568) if compact else dict(width=390, height=844),
                            is_mobile=True, has_touch=True, locale='zh-CN', service_workers='block',
                            color_scheme='light' if theme == 'night' else 'dark',
                            reduced_motion='reduce' if case == 'system' else 'no-preference')
    errors, writes, missing = [], [], []
    page.on('pageerror', lambda e: errors.append(str(e)))
    now = int(time.time() * 1000)
    snapshot = dict(version=1, accountId=str(uuid4()), sessionId=str(uuid4()), expiresAt=now + 60000,
                    savedAt=now - 6000, rows=[dict(name='阿岚', world='tide', group=False, preview='明天见')])
    settings = dict(platform=platform, insets=case == 'login', prefs=dict(theme=theme, calm=case == 'calm'),
                    snapshot=json.dumps(snapshot) if case == 'cached' else None)
    page.add_init_script('const setup = ' + json.dumps(settings) + """
        localStorage.setItem('elysium.v1', JSON.stringify(setup.prefs))
        Object.defineProperty(navigator, 'onLine', {value: false})
        window.Capacitor = { isNativePlatform: () => true, getPlatform: () => setup.platform,
          nativePromise: async (p,m) => {
            if (p === 'OfflineHome' && m === 'read') {
              const layer = document.querySelector('.native-launch')
              const animations = layer.getAnimations({subtree:true})
              window.opening = {night: layer.classList.contains('night'), animations: animations.length,
                hovering: animations.filter(a => a.animationName === 'launchHover').length}
              return {snapshot: setup.snapshot}
            }
            return {}
          }
        }
        window.handoffs = []
        new MutationObserver(records => {
          for (const {target} of records) {
            const mark = target.querySelector('.launch-emblem')
            const logo = document.querySelector('.auth-root .auth-butterfly')
            const animation = mark.getAnimations()[0]
            if (!animation) throw Error('Missing handoff animation')
            const duration = animation.effect.getTiming().duration
            // The glass wings need to fold in opposite directions, even on a
            // fast cached launch where the initial hover might never paint.
            const folds = [...mark.querySelectorAll('.brand-wing')].map(wing => {
              const beat = wing.getAnimations().find(a => a.animationName === 'launchBeat')
              const start = beat.currentTime
              beat.currentTime = beat.effect.getTiming().duration * .29
              const matrix = new DOMMatrix(getComputedStyle(wing).transform)
              beat.currentTime = start
              return matrix.m13
            })
            // Inspect the actual final transform, then resume at the original time.
            const t = animation.currentTime
            animation.currentTime = duration - 1
            const a = mark.getBoundingClientRect(), b = logo?.getBoundingClientRect()
            animation.currentTime = t
            const drift = b ? Math.max(...['x','y','width','height'].map(k => Math.abs(a[k] - b[k]))) : 0
            mark.dispatchEvent(new AnimationEvent('animationend', {pseudoElement:'::before'}))
            window.handoffs.push({into:target.dataset.into, drift, duration, folds,
              retained:target.isConnected,
              transparent:getComputedStyle(target).pointerEvents === 'none' && target.getAttribute('aria-hidden') === 'true',
              sweeps:target.querySelectorAll('.launch-comet').length,
              ready:!!document.querySelector('.auth-form button, .meet-conversation')})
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
    if case == 'cached':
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
            expect(page.locator('.auth-form')).to_contain_text('请联网后再登录')
            assert abs(login.bounding_box()['y'] - y) < 1
        expect(page.locator('.auth-root .auth-butterfly')).to_be_visible()
    expect(page.locator('.native-launch')).to_have_count(0)
    if case == 'login':
        assert page.evaluate("""() => {
          const rect = document.querySelector('.auth-butterfly').getBoundingClientRect()
          const endY = innerHeight / 2 + parseFloat(landingMark.style.getPropertyValue('--land-y'))
          return Math.abs(rect.top + rect.height / 2 - endY) < 1
        }""")
    page.evaluate("window.dispatchEvent(new Event('pageshow'))")
    opening, results = page.evaluate('[window.opening, window.handoffs]')
    assert not (errors or writes or missing), (case, errors, writes, missing)
    assert opening['night'] == (theme == 'night') and (opening['animations'] == 0) == reduced, (case, opening)
    assert opening['hovering'] == (0 if reduced else 2), (case, opening)
    if reduced:
        assert not results, results
    else:
        assert len(results) == 1, results
        handoff = results[0]
        left, right = handoff['folds']
        assert left * right < -.5, (case, handoff)
        assert handoff['into'] == ('home' if case == 'cached' else 'login'), results
        assert handoff['retained'] and handoff['ready'] and handoff['transparent'] and handoff['sweeps'] == 2, results
        assert 0 < handoff['duration'] < 650 and handoff['drift'] < 1, results
    print(platform, case, opening, results)
    page.close()


if __name__ == '__main__':
    with sync_playwright() as pw:
        for index, path in enumerate(sys.argv[1:]):
            browser = (pw.chromium if index == 0 else pw.webkit).launch()
            for case in ('login', 'compact', 'tap', 'cached', 'system', 'calm'):
                verify(browser, Path(path).resolve(), case, 'android' if index == 0 else 'ios')
            browser.close()
