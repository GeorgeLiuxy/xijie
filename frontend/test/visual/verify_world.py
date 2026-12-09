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
    expect(get(".visit-times button")).to_have_count(5)
    expect(get(".visit-near-actions")).to_have_count(0)
    # Wait for the arrival transition, then check geometry independently of the
    # image tolerances used for moving lamp light, water and text rasterization.
    page.wait_for_timeout(1250)
    for selector, expected in {
        ".visit-header": (22, 24, 346, 44),
        ".visit-pin": (232.5, 539.8, 123, 44),
        ".visit-center": (328, 636, 40, 40),
        ".visit-clock": (18, 709, 354, 112),
    }.items():
        rect = get(selector).bounding_box()
        actual = [rect[k] for k in ("x", "y", "width", "height")]
        assert max(abs(a-b) for a,b in zip(actual, expected)) <= 3, (selector, actual)
    image = Image.open(io.BytesIO(page.screenshot())).convert("RGB")
    reference = Image.open(Path(__file__).with_name("cabin-v2.png")).convert("RGB")
    assert image.size == reference.size
    diff = ImageChops.difference(image, reference)
    for label, box, limit in [
        ("camera", (0, 85, 390, 530), 6),
        ("caption", (0, 530, 390, 709), 8),
        ("clock", (0, 709, 390, 844), 5),
    ]:
        error = max(ImageStat.Stat(diff.crop(box)).mean)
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
    get(".visit-heading").tap()
    expect(get(".atlas-root")).to_have_attribute("data-world", "tide")
    assert not errors, errors


def main():
    root = Path(sys.argv[1] if len(sys.argv) > 1 else "dist").resolve()
    assert (root / "index.html").is_file() and (root / "world-themes/builtin.json").is_file()
    handler = partial(StaticApp, directory=str(root))
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, sync_playwright() as playwright:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = playwright.chromium.launch(args=["--enable-unsafe-swiftshader"])
        try:
            page = browser.new_page(viewport={"width": 390, "height": 844}, device_scale_factor=1,
                                    has_touch=True, is_mobile=True, locale="zh-CN")
            verify(page, f"http://127.0.0.1:{server.server_port}")
        finally:
            browser.close()
            server.shutdown()


if __name__ == "__main__":
    main()
