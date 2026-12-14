"""Run against a preview build with python frontend/test/visual/verify_atlas.py dist."""
import json
import sys
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright

from verify_world import StaticApp


def check(browser, origin, night, large, names):
    page = browser.new_page(viewport={"width": 320, "height": 568}, is_mobile=True,
                            has_touch=True, locale="en-US" if night else "zh-CN")
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.route("**/*", lambda r: r.continue_() if r.request.url.startswith(origin + "/")
               and r.request.method == "GET" else r.abort())
    tone = "night" if night else "day"
    seed = {
        "elysium.v1": dict(theme=tone, large=large),
        "elysium.user.v1": dict(nick="小禾", dial="", phone="", localLoginId="atlas-test"),
        "elysium.account.v1.login.atlas-test": dict(people=[
            dict(id=i, name=name, world="tide", avatar="", relation="朋友", accent="sky",
                 memories=[], stories=[], letters=[], life=[], unknowns=[], personality=[])
            for i, name in enumerate(names, 1)
        ]),
    }
    page.add_init_script("for(const [k,v] of Object.entries(" + json.dumps(seed)
                         + ")) localStorage.setItem(k,JSON.stringify(v))")
    page.goto(origin)
    get = page.locator
    labels = ["Chats", "Moments", "Discover", "Me"] if night else ["相见", "空间", "星图", "我"]
    nav = get(".app-bottom-nav")
    expect(nav.locator("button")).to_have_text(labels)
    for index in (0, 1, 3, 2):
        name = labels[index]
        nav.get_by_role("button", name=name, exact=True).tap()
        expect(nav.locator('[aria-current="page"]')).to_have_text(name)
        if index == 3:
            expect(get(".me-page")).to_have_attribute("aria-label", name)
        else:
            expect(get([".meet-title h1", ".moments-feed-header h1", ".atlas-head h1"][index])).to_have_text(name)
        assert nav.evaluate("""nav => Array.from(nav.querySelectorAll('button')).every(button => {
          const text = button.querySelector('span').getBoundingClientRect()
          const slot = button.getBoundingClientRect()
          return text.left >= slot.left && text.right <= slot.right && slot.height >= 44
        })""")
    expect(get(".atlas-root")).to_have_attribute("data-tone", tone)
    expect(get(".atlas-root")).to_have_attribute("data-world", "tide")
    expect(get(".atlas-resident-link")).to_have_count(3 if len(names) == 3 else 2)
    planet = get("[data-atlas-globe] img")
    expect(planet).to_have_js_property("complete", True)
    source = planet.evaluate("el => { if (!el.naturalWidth) throw Error('missing art'); return el.src }")
    assert get(".atlas-layout").evaluate("el => el.scrollHeight <= el.clientHeight + 1")
    for control in get(".atlas-residents button, .atlas-world-actions button").all():
        assert control.evaluate("""el => {
          const r = el.getBoundingClientRect()
          return r.height >= 43 && r.width >= 43 &&
            r.bottom <= document.querySelector('.app-bottom-nav').getBoundingClientRect().top &&
            el.contains(document.elementFromPoint(r.x+r.width/2, r.y+r.height/2))
        }"""), control.inner_text()
    if len(names) > 3:
        get(".atlas-more").tap()
        expect(page.get_by_role("dialog").get_by_role("button", name=names[-1], exact=True)).to_be_visible()
        page.keyboard.press("Escape")
        expect(page.get_by_role("dialog")).to_have_count(0)
    get(".atlas-pages button").nth(2).tap()
    expect(get(".atlas-root")).to_have_attribute("data-world", "isles")
    expect(get(".atlas-resident-link")).to_have_count(0)
    get(".atlas-step").first.tap()
    expect(get(".atlas-root")).to_have_attribute("data-world", "tide")
    get(".atlas-resident-link").first.tap()
    expect(page.get_by_role("heading", name=names[0], exact=True)).to_be_visible()
    expect(get(".world-place")).to_have_count(0)
    assert not errors, errors
    page.close()
    return source


if __name__ == "__main__":
    root = Path(sys.argv[1] if len(sys.argv) > 1 else "dist").resolve()
    assert (root / "index.html").exists()
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(StaticApp, directory=str(root))) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch()
        origin = f"http://127.0.0.1:{server.server_port}"
        try:
            day = check(browser, origin, False, False, ["阿澄和海边的朋友们", "小舟", "向晚"])
            night = check(browser, origin, True, True, ["Eleanor River Montgomery", "Ari", "Mira", "Yue"])
            assert day != night
            print("Atlas: contact and world targets, large text, day/night art OK")
        finally:
            browser.close()
            server.shutdown()
