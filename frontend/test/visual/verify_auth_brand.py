"""Compare rendered sign-in branding in a service build. All account requests stay local."""
import sys
from datetime import datetime, timedelta, timezone
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright

from verify_auth import StaticApp, alternative, back_from_password, close_sheet


def verify(browser, origin, locale, width, height):
    zh = locale == "zh-CN"
    page = browser.new_page(viewport={"width": width, "height": height}, locale=locale,
                            reduced_motion="reduce", is_mobile=True, has_touch=True, service_workers="block")
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    reset_id = str(uuid4())
    reset_path = "/v1/auth/password-challenges"
    sms_path = "/v1/auth/sms-challenges"
    providers = {"apple": "Apple", "wechat": "微信" if zh else "WeChat", "google": "Google"}

    def intercept(route):
        request = route.request
        path = urlsplit(request.url).path
        if not request.url.startswith(origin + "/"):
            return route.abort()
        if request.method == "GET":
            if path == "/v1/sessions/current":
                return route.fulfill(status=401, json={"error": {"code": "UNAUTHENTICATED"}})
            if path == "/v1/auth/providers":
                return route.fulfill(json={"data": [{"id": p, "enabled": True} for p in providers]})
            if path == "/v1/auth/password-policy":
                return route.fulfill(json={"data": {"enabled": True, "smsEnabled": True, "resetEnabled": True,
                    "policy": {"minimumLength": 8, "maximumLength": 256, "minimumCharacterTypes": 1,
                               "asciiOnly": True, "rejectsPwned": True, "rejectsRepetition": True, "rejectsUserInfo": True}}})
            if not path.startswith("/v1/"):
                return route.continue_()
        if request.method == "POST" and path in (sms_path, reset_path):
            now = datetime.now(timezone.utc)
            data = {"expiresAt": (now + timedelta(minutes=5)).isoformat(),
                    "resendAt": (now + timedelta(seconds=60)).isoformat(), "id": str(uuid4())}
            if path == reset_path:
                data.update(id=reset_id, purpose="reset")
            return route.fulfill(json={"data": data})
        if request.method == "POST" and path == f"{reset_path}/{reset_id}/verify":
            return route.fulfill(json={"data": {"status": "verified"}})
        if request.method == "DELETE" and path == f"{reset_path}/{reset_id}":
            return route.fulfill(status=204)
        errors.append((request.method, path))
        return route.abort()

    def measure(stage, baseline=None):
        # Wait for the selected locale's font and the browser's next layout, including focus/scroll.
        page.evaluate("async () => { await document.fonts.ready; await new Promise(requestAnimationFrame) }")
        result = page.locator(".auth-root").evaluate("""root => {
            const el = s => root.querySelector(s)
            const logo = el('.auth-identity .auth-butterfly')
            const name = el('.auth-identity .auth-wordmark')
            const rect = node => {
                if (!node || !node.checkVisibility({opacityProperty:true, visibilityProperty:true})) return null
                const {x,y,width,height} = node.getBoundingClientRect()
                return [x,y,width,height]
            }
            return {
                boxes: [rect(logo), rect(name)],
                words: name && [...name.querySelectorAll('[lang]')].map(span => span.textContent.trim()),
                look: [getComputedStyle(root, '::before').backgroundImage, getComputedStyle(logo).backgroundImage,
                       name && getComputedStyle(name).font, name && getComputedStyle(name).color],
                overflow: [...root.querySelectorAll('.auth-body,.auth-form,.auth-form form,[role=dialog]')]
                    .some(node => node.scrollWidth > node.clientWidth + 1)
            }
        }""")
        detail = (locale, stage, result["boxes"], baseline and baseline["boxes"])
        assert not result["overflow"], ("horizontal overflow", detail)
        assert result["words"] == ["Elynear", "西界"], ("missing bilingual wordmark", detail)
        assert "none" not in result["look"][:2], ("missing background or logo", detail)
        for box in result["boxes"]:
            assert box and box[2] > 0 and box[3] > 0 and -1 <= box[1] <= height - box[3] + 1, detail
            if width == 390:
                assert abs(box[0] + box[2] / 2 - width / 2) <= 2, ("off-centre stacked branding", detail)
        # Compact screens centre a horizontal lockup instead of stacking the mark and name.
        left = min(box[0] for box in result["boxes"])
        right = max(box[0] + box[2] for box in result["boxes"])
        assert abs((left + right) / 2 - width / 2) <= 2, ("off-centre branding", detail)
        if baseline:
            assert result["look"] == baseline["look"], ("brand styling changed", detail)
            for box, reference in zip(result["boxes"], baseline["boxes"]):
                assert all(abs(a - b) <= 2 for a, b in zip(box, reference)), ("brand shifted", detail)
        return result

    page.route("**/*", intercept)
    # Hold the scripts in flight. Aborting them would exercise the independent
    # reload screen instead of the moment before the first module arrives.
    held = []
    def block_scripts(route):
        if route.request.resource_type == "script" and route.request.url.startswith(origin + '/assets/index-'):
            held.append(route)
            return
        return route.fallback()

    page.route("**/*", block_scripts)
    try:
        # Read the actual CSS image response. Resource Timing entries can be
        # deferred until the navigation completes, which the held module blocks.
        with page.expect_response(lambda r: r.request.resource_type == 'image'
                                  and r.url.startswith(origin + '/assets/'), timeout=10000) as image:
            page.goto(origin, wait_until="commit")
            launch = page.locator("#root > .app-launch")
            expect(launch).to_be_visible()
            expect(launch).to_have_css("display", "grid")
            expect(launch).to_have_text("ELYNEAR")
            logo = launch.evaluate("el => getComputedStyle(el, '::before').backgroundImage")
        assert image.value.ok and logo == f'url("{image.value.url}")', (logo, image.value.url)
        logo_bytes = len(image.value.body())
        assert 0 < logo_bytes <= 100 * 1024, ("unexpected launch image size", logo_bytes)
    finally:
        page.unroute("**/*", block_scripts)
        for script in held:
            script.continue_()
    assert held
    page.wait_for_load_state("domcontentloaded")
    get = page.locator
    back = get(".auth-root").get_by_role("button", name="返回" if zh else "Back", exact=True).first
    backgrounds = set()
    for tone in ("day", "night"):
        expect(get(".auth-sms")).to_be_visible()
        if get(".auth-root").get_attribute("data-tone") != tone:
            get(".auth-theme").tap()
        expect(get(".auth-root")).to_have_attribute("data-tone", tone)
        expect(get(".auth-agreement")).to_be_enabled()
        base = measure(tone)
        assert base["look"][1] == logo, "Login and launch must reuse the same logo asset"
        backgrounds.add(base["look"][0])
        for provider, label in providers.items():
            alternative(page, label).tap()
            expect(get(".auth-provider-confirm")).to_have_attribute("data-channel", provider)
            measure(provider, base)
            close_sheet(page)
        phone = "13800138000" if zh else "2025550118"
        get(".auth-sms .auth-phone").fill(phone)
        get(".auth-agreement").tap()
        alternative(page, "密码" if zh else "password").tap()
        expect(get(".auth-password")).to_be_visible()
        measure("password", base)
        get(".auth-recover").tap()
        expect(get('.auth-form input[autocomplete="tel-national"]')).to_have_value(phone)
        measure("reset phone", base)
        get(".auth-form button[type=submit]").tap()
        code = get('.auth-form input[autocomplete="one-time-code"]')
        expect(code).to_be_visible()
        measure("reset code", base)
        code.fill("123456")
        get(".auth-form button[type=submit]").tap()
        expect(get('input[autocomplete="new-password"]').first).to_be_visible()
        measure("new password", base)
        back.tap()
        expect(get(".auth-password")).to_be_visible()
        back_from_password(page)
        get(".auth-sms .auth-primary").tap()
        expect(code).to_be_visible()
        measure("SMS code", base)
        page.set_viewport_size({"width": width, "height": 350})
        code.fill("12")
        expect(code).to_be_in_viewport()
        page.set_viewport_size({"width": width, "height": height})
        back.tap()
        expect(get(".auth-sms .auth-phone")).to_have_value(phone)
        measure("returned home", base)
        if tone == "day":
            page.reload()
    assert len(backgrounds) == 2 and not errors, (backgrounds, errors)
    page.close()


if __name__ == "__main__":
    root = Path(sys.argv[1]).resolve()
    assert (root / "index.html").is_file()
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(StaticApp, directory=str(root))) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch()
        try:
            origin = f"http://127.0.0.1:{server.server_port}"
            verify(browser, origin, "zh-CN", 390, 844)
            verify(browser, origin, "en-US", 320, 568)
            print("Day/night login, password recovery, SMS and provider brand geometry passed.")
        finally:
            browser.close()
            server.shutdown()
