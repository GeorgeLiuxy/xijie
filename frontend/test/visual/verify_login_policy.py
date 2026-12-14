"""Exercise dynamic login policies on a local service build. No real sign-in requests."""
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit
from uuid import uuid4
from datetime import datetime, timedelta, timezone
import sys

from playwright.sync_api import expect, sync_playwright

from verify_auth import StaticApp, close_sheet


def verify(browser, origin, locale, width, height, screenshots=None):
    zh = locale == "zh-CN"
    page = browser.new_page(viewport={"width": width, "height": height}, locale=locale,
                            is_mobile=True, has_touch=True, reduced_motion="reduce", service_workers="block")
    page.set_default_timeout(6000)
    get = page.locator
    writes, errors = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    policy = {"revision": 1, "channels": ["guest"], "preferred": "auto",
              "maintenance": False, "registration": "open", "resetEnabled": False}
    challenge = str(uuid4())
    legacy, failed = True, False

    def intercept(route):
        request = route.request
        path = urlsplit(request.url).path
        if not request.url.startswith(origin + "/"):
            return route.abort()
        if not path.startswith("/v1/"):
            return route.continue_()
        if path.startswith('/v1/auth/'):
            assert request.headers.get('x-xijie-platform') == 'web'
        if path == "/v1/sessions/current":
            return route.fulfill(status=401, json={"error": {"code": "UNAUTHENTICATED"}})
        methods = policy["channels"]
        if path == "/v1/auth/providers" and not failed:
            result = {"data": [{"id": p, "enabled": p in methods} for p in ("apple", "google", "wechat")]}
            if not legacy:
                result["meta"] = {"loginPolicy": policy}
            return route.fulfill(json=result)
        if path == "/v1/auth/password-policy":
            return route.fulfill(json={"data": {"enabled": "password" in methods, "smsEnabled": "sms" in methods,
                "resetEnabled": "password" in methods, "policy": {"minimumLength": 8, "maximumLength": 256,
                "minimumCharacterTypes": 1, "asciiOnly": True, "rejectsPwned": True,
                "rejectsRepetition": True, "rejectsUserInfo": True}}})
        if request.method == "POST":
            writes.append(path)
            if path == "/v1/auth/password-attempts":
                return route.fulfill(status=401, json={"error": {"code": "AUTH_INVALID_CREDENTIALS"}})
            if path == "/v1/auth/sms-challenges":
                now = datetime.now(timezone.utc)
                return route.fulfill(status=201, json={"data": {"id": challenge,
                    "expiresAt": (now + timedelta(minutes=5)).isoformat(),
                    "resendAt": (now + timedelta(seconds=60)).isoformat()}})
            if path == f"/v1/auth/sms-challenges/{challenge}/verify":
                return route.fulfill(status=403, json={"error": {"code": "AUTH_REGISTRATION_CLOSED"}})
        return route.fulfill(status=503, json={"error": {"code": "UNAVAILABLE"}})

    def capture(name):
        assert get(".auth-form").evaluate("el => el.scrollWidth <= el.clientWidth+1")
        if screenshots:
            page.screenshot(path=screenshots / f"{locale}-{name}.png")

    page.route("**/*", intercept)
    page.goto(origin)
    expect(get(".auth-guest-welcome button")).to_have_count(2)
    expect(get(".auth-form .auth-method-link,.auth-agreement")).to_have_count(0)
    expect(get(".auth-document-link")).to_have_count(3)
    capture("guest")
    legacy = False
    policy.update(maintenance=True)
    page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
    expect(get(".auth-form")).to_contain_text("维护" if zh else "maintenance")
    expect(get(".auth-guest-welcome button")).to_have_count(2)
    # Exercise the real landing layout with service-filtered market choices.
    policy.update(maintenance=False, preferred="auto", channels=["google","apple","sms","wechat","password"],
                  promotedChannels=["google","apple"])
    page.reload()
    expect(get(".auth-only-methods > .auth-primary")).to_contain_text("Google")
    expect(get(".auth-alternatives button[data-channel=apple]")).to_be_visible()
    expect(get(".auth-more-methods button[data-channel=wechat]")).to_be_hidden()
    get(".auth-more-methods summary").tap()
    expect(get(".auth-more-methods button[data-channel=wechat]")).to_be_visible()
    policy.update(channels=["sms","wechat","apple","password","google"], promotedChannels=["sms","wechat","apple"])
    page.reload()
    expect(get(".auth-sms .auth-phone")).to_be_visible()
    for provider in ("wechat","apple"):
        expect(get(f".auth-alternatives button[data-channel={provider}]")).to_be_visible()
    expect(get(".auth-more-methods button[data-channel=google]")).to_be_hidden()
    get(".auth-more-methods summary").tap()
    expect(get(".auth-more-methods button[data-channel=google]")).to_be_visible()
    del policy["promotedChannels"]
    policy.update(revision=2, maintenance=False, channels=["password", "wechat", "sms", "apple", "google"],
                  preferred="google", registration="invite")
    page.reload()
    expect(get(".auth-only-methods > .auth-primary")).to_contain_text("Google")
    expect(get(".auth-form")).to_contain_text("邀请" if zh else "invitation")
    expect(get(".auth-guest-top,.auth-guest-links")).to_have_count(0)
    expect(get(".auth-alternatives button")).to_have_count(4)
    assert get(".auth-alternatives button").evaluate_all("nodes=>nodes.map(x=>x.dataset.channel)") == [
        "password", "wechat", "sms", "apple"]
    capture("social")
    get(".auth-only-methods > .auth-primary").tap()
    expect(get(".auth-provider-confirm")).to_have_attribute("data-channel", "google")
    close_sheet(page)
    assert not writes
    policy.update(revision=3, preferred="password", registration="closed")
    page.reload()
    expect(get("[autocomplete=current-password]")).to_be_visible()
    expect(get(".auth-form")).to_contain_text("停止" if zh else "paused")
    expect(get(".auth-recover,.auth-guest-top,.auth-guest-links")).to_have_count(0)
    capture("password")
    get("[autocomplete=username]").fill("13800138000" if zh else "2025550118")
    password = get("[autocomplete=current-password]")
    password.fill("test-only-invalid")
    get(".auth-agreement").tap()
    get(".auth-password-form button[type=submit]").tap()
    expect(password).to_have_attribute("aria-invalid", "true")
    assert writes == ["/v1/auth/password-attempts"]
    writes.clear()
    get(".auth-password-help button").tap()
    get(".auth-sms .auth-phone").fill("13800138000" if zh else "2025550118")
    expect(get(".auth-agreement")).to_have_attribute("aria-checked", "true")
    get(".auth-sms .auth-primary").tap()
    get("[autocomplete=one-time-code]").fill("456123")
    expect(get(".auth-form [role=alert]")).to_contain_text("停止" if zh else "paused")
    assert writes == ["/v1/auth/sms-challenges", f"/v1/auth/sms-challenges/{challenge}/verify"]
    failed = True
    policy.update(channels=["guest"], preferred="auto", registration="open")
    page.reload()
    retry = get(".auth-only-methods .auth-method-link")
    expect(retry).to_be_visible()
    expect(get(".auth-guest-top,.auth-guest-links,.auth-guest-welcome")).to_have_count(0)
    failed = False
    retry.tap()
    expect(get(".auth-guest-welcome button")).to_have_count(2)
    expect(retry).to_have_count(0)
    assert not errors, errors
    page.close()


if __name__ == "__main__":
    root = Path(sys.argv[1]).resolve()
    output = Path(sys.argv[2]).resolve() if len(sys.argv) > 2 else None
    assert (root / "index.html").is_file()
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(StaticApp, directory=str(root))) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch()
        try:
            origin = f"http://127.0.0.1:{server.server_port}"
            verify(browser, origin, "zh-CN", 390, 844, output)
            verify(browser, origin, "en-US", 320, 568, output)
            print("Login policy UX passed in zh-CN and en-US.")
        finally:
            browser.close()
            server.shutdown()
