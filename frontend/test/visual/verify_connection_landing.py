"""Check the actual last lens and first chat frame in an isolated preview build."""
import json
import sys
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright

from verify_world import StaticApp


def verify(browser, origin, *, compact=False, native=False, large=False, calm=False, settled=False):
    size = dict(width=320, height=568) if compact else dict(width=390, height=844)
    page = browser.new_page(viewport=size, has_touch=True, is_mobile=True, locale="zh-CN",
                            reduced_motion="reduce" if calm else "no-preference")
    errors, films = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("request", lambda req: films.append(req.url) if req.resource_type == "media" else None)
    page.context.route("**/*", lambda r: r.continue_() if r.request.method == "GET" and
                       r.request.url.startswith(origin + "/") else r.abort())
    seed = {
        "elysium.user.v1": dict(nick="小禾", dial="", phone="", localLoginId="landing-preview"),
        "elysium.v1": dict(theme="night" if compact else "day", large=large),
    }
    page.add_init_script("for (const [k,v] of Object.entries(" + json.dumps(seed) +
                         ")) localStorage.setItem(k, JSON.stringify(v))")
    if native:
        page.add_init_script("""
          window.Capacitor = {isNativePlatform:()=>true, getPlatform:()=>'android', nativePromise:async()=>({})}
          document.addEventListener('DOMContentLoaded', () => {
            document.documentElement.style.setProperty('--safe-area-inset-top', '27px')
          })
        """)

    def tap(name):
        page.get_by_role("button", name=name, exact=True).tap()

    page.goto(origin)
    nav = page.locator(".app-bottom-nav button")
    nav.last.tap()
    expect(page.locator(".me-page")).to_be_visible()
    expect(page.locator(".me-page")).not_to_contain_text("玻璃之翼")
    expect(page.locator(".wings-cover, video")).to_have_count(0)
    nav.first.tap()
    page.locator(".meet-add").tap()
    page.locator("#meet-actions").get_by_text("寻找 TA", exact=True).tap()
    tap("称呼")
    page.get_by_placeholder("如：外婆、阿远").fill("外婆")
    tap("完成")
    tap("故事")
    page.locator("textarea").fill("夏天她常在院子里给我切西瓜。")
    tap("完成")
    page.locator(".seek-console-start").tap()
    if not calm:
        tap("跳过动画")
    tap("很像 TA")
    expect(page.locator(".seek-bond")).to_be_visible()
    if page.get_by_role("button", name="加入联系人", exact=True).is_disabled():
        page.locator(".seek-bond .seek-chip").first.tap()
    # Normally tap immediately, while the relationship form is still settling.
    if settled:
        page.locator(".seek-result-heading + div .focus-in").evaluate(
            "el => Promise.allSettled([...el.getAnimations(), ...el.parentElement.getAnimations()].map(a => a.finished))")
    page.evaluate("""() => {
      const box = el => {
        const r = el.getBoundingClientRect()
        return [r.x + r.width / 2, r.y + r.height / 2, r.width]
      }
      window.landing = {}
      function sample() {
        const lens = document.querySelector('.seek-connect-lens')
        if (lens) {
          landing.from = box(lens)
          landing.initial = lens.querySelector('.lens-compact')?.textContent
          landing.glint = Number(getComputedStyle(lens, '::after').opacity)
        }
        const avatar = document.querySelector('.chat-profile-link > span')
        if (avatar) {
          landing.to = box(avatar)
          landing.final = avatar.textContent
          landing.visible = avatar.checkVisibility({opacityProperty: true, visibilityProperty: true})
          return
        }
        requestAnimationFrame(sample)
      }
      sample()
    }""")
    tap("加入联系人")
    page.wait_for_function("window.landing.to")
    # The header must stay in place as the scene and the conversation appear.
    page.locator(".chat-profile-link > span").first.evaluate("""async avatar => {
      const scene = avatar.closest('.person-space')
      await Promise.allSettled(scene.getAnimations({subtree:true})
        .filter(a => a.effect.getComputedTiming().endTime <= 700).map(a => a.finished))
      const r = avatar.getBoundingClientRect()
      landing.rest = [r.x + r.width / 2, r.y + r.height / 2, r.width]
    }""")
    result = page.evaluate("window.landing")
    assert result["visible"] and not films and not errors, (result, films, errors)
    assert max(abs(a-b) for a, b in zip(result["to"], result["rest"])) < 1, result
    if calm:
        assert "from" not in result, result
    else:
        assert max(abs(a-b) for a, b in zip(result["from"], result["to"])) < 1, result
        assert result["initial"] == result["final"] == "外" and result["glint"] < .01, result
    print(size, native, large, calm, settled, result)
    page.close()


if __name__ == "__main__":
    root = Path(sys.argv[1]).resolve()
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(StaticApp, directory=str(root))) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        url = "http://127.0.0.1:" + str(server.server_port)
        for engine in (pw.chromium, pw.webkit):
            browser = engine.launch()
            print(engine.name)
            for options in ({}, dict(settled=True), dict(compact=True), dict(native=True),
                            dict(native=True, large=True), dict(calm=True)):
                verify(browser, url, **options)
            browser.close()
        server.shutdown()
