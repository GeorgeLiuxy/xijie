"""Run after a local preview-mode build: python frontend/test/visual/verify_world.py dist
Requires Playwright (Chromium) and Pillow. No account, API or running server required.
"""
import io
import json
import sys
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from PIL import Image, ImageChops, ImageStat
from playwright.sync_api import expect, sync_playwright


class StaticApp(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def copyfile(self, source, outputfile):
        # A navigation or closing the page can cancel an in-flight static asset.
        # Keep missing files, API failures and every other server error visible.
        try:
            super().copyfile(source, outputfile)
        except (ConnectionResetError, BrokenPipeError):
            self.close_connection = True

    def do_GET(self):
        # Pin the approved built-in art even if the developer has a published theme.
        if self.path == "/world-themes/current.json":
            self.path = "/world-themes/builtin.json"
        super().do_GET()


def verify(page, origin):
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.route("**/*", lambda r: r.continue_() if r.request.url.startswith(origin + "/") else r.abort())
    person = dict(id=1, name="阿澄", world="tide", avatar="", relation="朋友", accent="sky",
                  memories=[dict(id=2, title="一封手写信", body="我们沿着海边走到灯塔下面。")],
                  stories=[], letters=[], life=[], unknowns=[], personality=[])
    seed = {
        "elysium.user.v1": dict(nick="小禾", dial="", phone="", localLoginId="world-visual"),
        "elysium.account.v1.login.world-visual": dict(people=[person]),
    }
    page.add_init_script("for (const [k,v] of Object.entries(" + json.dumps(seed) +
                         ")) localStorage.setItem(k,JSON.stringify(v))")
    page.goto(origin)
    get = page.locator
    get(".app-bottom-nav button").filter(has_text="星图").first.tap()
    expect(get(".atlas-root")).to_have_attribute("data-world", "tide")
    get('.atlas-planet-target[tabindex="0"]').tap(position={"x": 85, "y": 55})
    room = get(".world-place")
    expect(room).to_have_attribute("data-panorama", "true", timeout=15000)
    pin = get('.visit-pin[data-visible="true"]')
    expect(pin).to_have_text("走进船舱")
    pin.tap()
    expect(room).to_have_attribute("data-scene", "cabin")
    expect(pin).to_have_text("看看手记")
    expect(get(".visit-arrival h2")).to_have_text("灯下 · 船舱")
    expect(get(".visit-arrival-line")).to_have_text("听一会儿，水轻轻拍在船边。")
    expect(get(".visit-clock time")).to_have_text("10:08")
    clock_toggle = get(".visit-clock-info")
    expect(clock_toggle).to_have_attribute("aria-expanded", "false")
    expect(get(".visit-times button")).to_have_count(0)
    clock_toggle.tap()
    expect(clock_toggle).to_have_attribute("aria-expanded", "true")
    expect(clock_toggle).to_be_focused()
    expect(get(".visit-times button")).to_have_count(5)
    track = get(".visit-track input").bounding_box()
    for stop in get(".visit-times button").all():
        rect = stop.bounding_box()
        assert rect["width"] >= 48 and rect["height"] >= 48 and rect["y"] >= track["y"] + track["height"]
    expect(get(".visit-near-actions")).to_have_count(0)
    # Wait for the arrival transition, then check geometry independently of the
    # image tolerances used for moving lamp light, water and text rasterization.
    page.wait_for_timeout(1250)
    for selector, expected in {
        ".visit-header": (22, 24, 346, 48),
        # The two shortcuts already in 1afd3a8 reserve the strip below the pin.
        ".visit-pin": (232.5, 468.25, 123, 48),
        ".visit-center": (320, 598, 48, 48),
        ".visit-clock": (18, 675, 354, 146),
    }.items():
        rect = get(selector).bounding_box()
        actual = [rect[k] for k in ("x", "y", "width", "height")]
        assert max(abs(a-b) for a,b in zip(actual, expected)) <= 3, (selector, actual)
    shortcuts = get(".visit-shortcuts")
    expect(shortcuts.locator("button")).to_have_count(2)
    assert pin.bounding_box()["y"] + pin.bounding_box()["height"] + 8 <= shortcuts.bounding_box()["y"]
    image = Image.open(io.BytesIO(page.screenshot())).convert("RGB")
    reference = Image.open(Path(__file__).with_name("cabin-v2.png")).convert("RGB")
    assert image.size == reference.size
    diff = ImageChops.difference(image, reference)
    # Keep the original references. Three 48px touch rows move each clock
    # element by a different amount. Align their artwork independently. For
    # white foregrounds, ignore the panorama now showing behind the lettering.
    with_shortcuts = Image.open(Path(__file__).with_name("cabin-shortcuts.png")).convert("RGB")
    def aligned(box, dx, dy, foreground=False):
        x, y, right, bottom = box
        old = with_shortcuts.crop(box)
        new = image.crop((x + dx, y + dy, right + dx, bottom + dy))
        if foreground:
            def ink(tile):
                return tile.convert("L").point(lambda p: max(0, (p - 180) * 3))
            old, new = ink(old), ink(new)
        return ImageChops.difference(new, old)
    for label, region, limit in [
        ("camera", diff.crop((0, 85, 390, 465)), 6),
        ("caption", aligned((20, 614, 324, 688), 0, -31, True), 8),
        ("play", aligned((40, 724, 75, 756), 0, -40, True), 5),
        ("time", aligned((78, 720, 150, 765), 6, -39), 5),
        ("track", aligned((41, 763, 350, 790), 0, -28), 5),
        ("stops", aligned((24, 790, 365, 818), -2, -6, True), 5),
    ]:
        error = max(ImageStat.Stat(region).mean)
        print(f"{label} maximum channel MAE {error:.2f} / 255")
        assert error < limit, (label, error)
    get(".visit-header .visit-icon").last.tap()
    expect(room).to_have_attribute("data-quiet", "true")
    page.touchscreen.tap(190, 360)
    expect(room).to_have_attribute("data-quiet", "false")
    pin.tap()
    expect(room).to_have_attribute("data-near", "true")
    expect(get(".visit-memory-body")).to_have_text(person["memories"][0]["body"])
    for attr, value in [("data-reading", "false"), ("data-near", "false"), ("data-scene", "tide")]:
        get(".visit-header button").first.tap()
        expect(room).to_have_attribute(attr, value)
    page.clock.set_fixed_time("2026-12-10T15:17:00+08:00")
    get(".visit-now").tap()
    expect(get(".visit-now")).to_have_attribute("aria-pressed", "true")
    expect(get(".visit-clock time")).to_have_text("15:17")
    get(".visit-heading").tap()
    page.get_by_role("button", name="返回星图", exact=True).tap()
    expect(get(".atlas-root")).to_have_attribute("data-world", "tide")
    page.clock.set_fixed_time("2026-12-10T15:23:00+08:00")
    get('.atlas-planet-target[tabindex="0"]').tap(position={"x": 85, "y": 55})
    expect(room).to_have_attribute("data-panorama", "true", timeout=15000)
    expect(get(".visit-guide")).to_have_count(0)
    expect(get(".visit-now")).to_have_attribute("aria-pressed", "true")
    expect(get(".visit-clock time")).to_have_text("15:23")
    get(".visit-heading").tap()
    page.get_by_role("button", name="折光星屿", exact=True).tap()
    expect(room).to_have_attribute("data-scene", "isles")
    expect(get(".visit-clock time")).to_have_text("10:08")
    get(".visit-times button").nth(3).tap()
    expect(get(".visit-clock time")).to_have_text("18:00")
    for name in ["潮汐回廊", "折光星屿"]:
        get(".visit-heading").tap()
        page.get_by_role("button", name=name, exact=True).tap()
        expect(get(".visit-now")).to_have_attribute("aria-pressed", "true" if name == "潮汐回廊" else "false")
    expect(get(".visit-clock time")).to_have_text("18:00")
    # Adjacent night stops must not sweep through a whole day in either direction.
    get(".visit-times button").first.tap()
    expect(get(".visit-clock time")).to_have_text("00:00")
    get(".visit-clock time").evaluate("""el => {
        window.clockFrames = []
        new MutationObserver(() => window.clockFrames.push(el.textContent))
            .observe(el, {subtree: true, characterData: true, childList: true})
    }""")
    get(".visit-times button").last.tap()
    expect(get(".visit-clock time")).to_have_text("23:59")
    get(".visit-times button").first.tap()
    expect(get(".visit-clock time")).to_have_text("00:00")
    frames = page.evaluate("window.clockFrames")
    assert set(frames) == {"23:59", "00:00"}, frames
    assert not errors, errors


def empty_journal(browser, origin, resident, large_en=False):
    page = browser.new_page(viewport={"width": 320, "height": 568}, is_mobile=True, has_touch=True,
                            locale="en-US" if large_en else "zh-CN")
    page.route("**/*", lambda r: r.continue_() if r.request.url.startswith(origin + "/") else r.abort())
    person = dict(id=1, name="小舟", world="tide", avatar="", relation="朋友", accent="sky",
                  memories=[], stories=[], letters=[], life=[], unknowns=[], personality=[])
    seed = {
        "elysium.v1": dict(large=large_en),
        "elysium.user.v1": dict(nick="小禾", dial="", phone="", localLoginId="empty-journal"),
        "elysium.account.v1.login.empty-journal": dict(people=[person] if resident else []),
    }
    page.add_init_script("for (const [k,v] of Object.entries(" + json.dumps(seed) +
                         ")) localStorage.setItem(k,JSON.stringify(v))")
    page.goto(origin)
    get = page.locator
    get(".app-bottom-nav button").nth(2).tap()
    get(".atlas-pages button").nth(1).tap()
    expect(get(".atlas-root")).to_have_attribute("data-world", "tide")
    get(".atlas-world-actions button").first.tap()
    pin = get('.visit-pin[data-visible="true"]')
    if large_en:
        expect(pin).to_have_text("Step aboard", timeout=15000)
        page.emulate_media(reduced_motion="reduce")
        get(".visit-clock-info").tap()
        clock = get(".visit-clock")
        switch = get(".visit-season-switch")
        assert clock.evaluate("e => e.scrollWidth <= e.clientWidth")
        assert clock.evaluate("""e => [...e.querySelectorAll('.visit-clock-head button')].every(b =>
            b.getBoundingClientRect().left >= e.getBoundingClientRect().left &&
            b.getBoundingClientRect().right <= e.getBoundingClientRect().right)""")
        switch.tap()
        choices = get(".visit-seasons button")
        expect(choices).to_have_count(5)
        assert choices.evaluate_all("buttons => buttons.every(b => b.offsetWidth >= 48 && b.offsetHeight >= 48)")
        def daylight():
            page.evaluate("() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))")
            return Image.open(io.BytesIO(page.screenshot())).convert("RGB").crop((20, 80, 300, 195))
        original = daylight()
        for choice in ["Spring", "Summer", "Autumn", "Winter", "Original"]:
            button = choices.filter(has_text=choice)
            button.tap()
            expect(button).to_have_attribute("aria-pressed", "true")
            expect(get(".visit-clock time")).to_have_text("10:08")
            delta = max(ImageStat.Stat(ImageChops.difference(original, daylight())).mean)
            if choice == "Original":
                assert delta < 1, (choice, delta)
            else:
                assert delta > 3, (choice, delta)
        choices.filter(has_text="Winter").tap()
        switch.tap()
        expect(get(".visit-track input")).to_be_visible()
        for invitation in ("Step aboard", "See the journal"):
            expect(pin).to_have_text(invitation, timeout=15000)
            expect(clock).to_have_attribute("data-season", "winter")
            title = get(".visit-arrival h2 button")
            assert title.evaluate("el => el.scrollWidth <= el.clientWidth"), title.inner_text()
            pin.tap()
        expect(get(".visit-memory-index")).to_be_visible()
        page.close()
        return
    expect(pin).to_have_text("走进船舱", timeout=15000)
    pin.tap()
    expect(pin).to_have_text("看看手记")
    pin.tap()
    if resident:
        expect(get(".visit-memory-index")).to_contain_text("想留住今天的一件小事吗？")
        expect(get(".journal-story-link")).to_have_count(0)
        expect(get(".journal-actions button").first).to_have_text("写一段手记")
        get(".journal-actions button").filter(has_text="去说说话").tap()
    else:
        expect(get(".visit-memory-index")).to_contain_text("先找到 TA")
        get(".visit-memory-index button").tap()
    expect(get(".world-place")).to_have_count(0)
    if resident:
        expect(get(".chat-profile-link")).to_contain_text("小舟")
    else:
        expect(get(".seek-console-start")).to_have_text("怎么称呼 TA？")
    page.close()


def personal_journal(browser, origin):
    """The first resident already has entries. The chosen resident has only a profile story."""
    page = browser.new_page(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True, locale="zh-CN")
    page.route("**/*", lambda r: r.continue_() if r.request.url.startswith(origin + "/") else r.abort())
    person = dict(id=1, name="小舟", world="tide", avatar="", relation="朋友", accent="sky", memories=[],
                  sourceStory="那天在老街买了一把蓝伞。", stories=[], letters=[], life=[], unknowns=[], personality=[])
    peer = dict(person, id=2, name="小雨", sourceStory="另一篇故事",
                memories=[dict(id=100 + n, title=f"回忆{n}", body="另一篇手记") for n in range(30)])
    seed = {
        "elysium.user.v1": dict(nick="小禾", dial="", phone="", localLoginId="personal-journal"),
        "elysium.account.v1.login.personal-journal": dict(people=[peer, person]),
    }
    page.add_init_script("for (const [k,v] of Object.entries(" + json.dumps(seed) +
                         ")) localStorage.setItem(k,JSON.stringify(v))")
    page.goto(origin)
    get = page.locator
    get(".app-bottom-nav button").nth(2).tap()
    get(".atlas-pages button").nth(1).tap()
    get(".atlas-world-actions button").first.tap()
    pin = get('.visit-pin[data-visible="true"]')
    expect(pin).to_have_text("走进船舱", timeout=15000)
    pin.tap()
    expect(pin).to_have_text("看看手记")
    get(".visit-clock-info").tap()
    get(".visit-times button").nth(3).tap()
    expect(get(".visit-clock time")).to_have_text("18:00")
    pin.tap()
    residents = get(".visit-memory-index .visit-resident-select")
    expect(residents).to_have_count(2)
    expect(get(".visit-memory-row")).to_have_count(0)
    residents.filter(has_text=person["name"]).tap()
    expect(get(".visit-memory-index")).not_to_contain_text(person["sourceStory"])
    get(".journal-story-link").tap()
    expect(get(".journal-page section p")).to_have_text(person["sourceStory"])
    get(".journal-page [data-context-close]").tap()
    expect(get(".world-place")).to_have_attribute("data-scene", "cabin")
    expect(get(".visit-clock time")).to_have_text("18:00")
    pin.tap()
    residents.filter(has_text=person["name"]).tap()
    write = get(".journal-actions button").filter(has_text="写一段手记")
    write.tap()
    writer = page.get_by_role("dialog").last
    writer.locator("textarea").fill("今天修好了那把伞。")
    page.keyboard.press("Escape")
    write.tap()
    expect(writer.locator("textarea")).to_have_value("今天修好了那把伞。")
    writer.get_by_role("button", name="珍藏", exact=True).tap()
    expect(get(".visit-memory-row")).to_have_count(1)
    expect(write).to_have_count(1)
    expect(write).to_be_focused()
    write.tap()
    expect(writer.locator("textarea")).to_have_value("")
    writer.locator("textarea").fill("路边的绣球开花了。")
    writer.get_by_role("button", name="珍藏", exact=True).tap()
    expect(get(".visit-memory-row")).to_have_count(2)
    get(".visit-memory-row").filter(has_text="今天修好了那把伞。").tap()
    expect(get(".visit-memory-body")).to_have_text("今天修好了那把伞。")
    page.close()


def courtyard_media(browser, origin, fallback=False, reduced=False):
    page = browser.new_page(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True,
                            locale="en-US", reduced_motion="reduce" if reduced else "no-preference")
    requests = []
    def route(r):
        url = r.request.url
        if not url.startswith(origin + "/") or (fallback and url.endswith("/courtyard-day.webp")):
            return r.abort()
        if url.endswith("/courtyard-v2.mp4"):
            requests.append(url)
        r.continue_()
    page.route("**/*", route)
    seed = {
        "elysium.user.v1": dict(nick="Kai", dial="", phone="", localLoginId="courtyard-media"),
        "elysium.account.v1.login.courtyard-media": dict(people=[]),
    }
    page.add_init_script("for (const [k,v] of Object.entries(" + json.dumps(seed) +
                         ")) localStorage.setItem(k,JSON.stringify(v))")
    page.goto(origin)
    get = page.locator
    get(".app-bottom-nav button").nth(2).tap()
    get(".atlas-pages button").first.tap()
    expect(get(".atlas-root")).to_have_attribute("data-world", "courtyard")
    get(".atlas-world-actions button").first.tap()
    film = get("video.visit-film")
    if not fallback:
        expect(get(".world-place")).to_have_attribute("data-panorama", "true", timeout=15000)
        expect(film).to_have_js_property("paused", True)
        assert not requests, "The unused fallback film downloaded during panorama startup"
        get('[aria-label="Play courtyard film"]').tap()
    elif reduced:
        expect(get('[aria-label="Play scenery"]')).to_be_visible()
        assert not requests
        get('[aria-label="Play scenery"]').tap()
    expect(film).to_have_js_property("paused", False)
    page.wait_for_function("document.querySelector('video.visit-film').currentTime > 0")
    assert requests
    if not fallback:
        get('[aria-label="Return to panorama"]').tap()
        expect(get(".world-place")).to_have_attribute("data-panorama", "true")
        expect(film).to_have_js_property("paused", True)
    page.close()


def main():
    root = Path(sys.argv[1] if len(sys.argv) > 1 else "dist").resolve()
    assert (root / "index.html").is_file() and (root / "world-themes/builtin.json").is_file()
    handler = partial(StaticApp, directory=str(root))
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, sync_playwright() as playwright:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = playwright.chromium.launch(args=["--enable-unsafe-swiftshader"])
        try:
            page = browser.new_page(viewport={"width": 390, "height": 844}, device_scale_factor=1,
                                    has_touch=True, is_mobile=True, locale="zh-CN", timezone_id="Asia/Shanghai")
            origin = f"http://127.0.0.1:{server.server_port}"
            verify(page, origin)
            page.close()
            for resident in (False, True):
                empty_journal(browser, origin, resident)
            empty_journal(browser, origin, True, large_en=True)
            personal_journal(browser, origin)
            courtyard_media(browser, origin)
            courtyard_media(browser, origin, fallback=True)
            courtyard_media(browser, origin, fallback=True, reduced=True)
        finally:
            browser.close()
            server.shutdown()


if __name__ == "__main__":
    main()
