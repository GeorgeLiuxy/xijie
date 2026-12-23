"""Run the generated app entry in WebKit with a simulated iOS bridge. No network access."""

import json
import time
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


generated = Path(__file__).resolve().parents[1] / "App/Generated"
entry = (generated / "AppEntry.html").read_bytes()
origin = json.loads((generated / "capacitor.config.json").read_text())["server"]["url"]


def verify(browser, case):
    page = browser.new_page(viewport=dict(width=393, height=852), is_mobile=True,
                            has_touch=True, locale="zh-CN", reduced_motion="reduce")
    errors, requests = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    now = int(time.time() * 1000)
    saved = dict(version=1, savedAt=now - 60000, expiresAt=now + (-1 if case == "expired" else 600000),
                 accountId="457e9a5d-7f1a-41a1-934f-b7993b1d7924", sessionId="07d17c20-a1e2-43da-95ae-b337be068244",
                 rows=[dict(name="离线会话", preview="上次收到的消息", world="tide", group=False, at=now - 60000)])
    # An expired snapshot and an absent session are different launch states.
    read = {} if case == "unknown" else {"sessionPresent": case in ("cached", "expired", "retry")}
    if case in ("cached", "expired"):
        read["snapshot"] = json.dumps(saved)
    page.add_init_script("""
      Object.defineProperty(navigator, 'onLine', {value: %s})
      window.Capacitor = {
        isNativePlatform: () => true, getPlatform: () => 'ios',
        nativePromise: async (plugin, method) => {
          if (plugin === 'OfflineHome' && method === 'read') return %s
          if (plugin === 'NativeAuth' && method === 'getCapabilities') {
            return {version:1, browserProviders:['apple'], wechatNative:{configured:false, installed:false}}
          }
          return {}
        }
      }
    """ % (json.dumps(case in ("online", "disconnected", "retry")), json.dumps(read)))

    recovered = False

    def serve(route):
        path = route.request.url.removeprefix(origin)
        requests.append((route.request.method, path))
        if path == "/":
            return route.fulfill(body=entry, content_type="text/html; charset=utf-8")
        if case == "online" or recovered:
            if path == "/v1/sessions/current":
                return route.fulfill(status=401, json={"error": {"code": "UNAUTHENTICATED"}})
            if path == "/v1/auth/providers":
                return route.fulfill(json={"data": [dict(id="apple", enabled=True, nativeHandoffEnabled=True)],
                                           "meta": {"loginPolicy": dict(revision=1, channels=["apple", "guest"], preferred="apple",
                                                                        registration="open", maintenance=False, resetEnabled=False)}})
            if path == "/v1/auth/password-policy":
                return route.fulfill(json={"data": dict(enabled=False, smsEnabled=False, resetEnabled=False)})
            if path.startswith("/legal/terms"):
                return route.fulfill(body="terms", content_type="text/plain")
        route.abort("internetdisconnected")

    page.route("**/*", serve)
    page.goto(origin + "/", wait_until="domcontentloaded")
    body = page.locator("body")
    if case == "cached":
        expect(body).to_contain_text("离线会话")
        expect(body).to_contain_text("上次收到的消息")
        expect(body).to_contain_text("网络不可用")
        expect(page.locator(".auth-root")).to_have_count(0)
    elif case in ("expired", "retry"):
        page.locator(".meet-home-list").wait_for()
        expect(page.locator(".auth-root")).to_have_count(0)
        expect(body).not_to_contain_text("离线会话")
        expect(body).not_to_contain_text("上次收到的消息")
        if case == "retry":
            retry = page.get_by_role("button", name="重试", exact=True)
            expect(retry).to_be_visible()
            recovered = True
            retry.click()
            # The service has now explicitly returned 401.
            expect(page.locator(".auth-root")).to_be_visible()
            expect(body).to_contain_text("Apple")
        else:
            expect(body).to_contain_text("网络已断开")
    elif case == "unknown":
        expect(page.locator(".session-recovery")).to_be_visible()
        expect(page.locator(".auth-root")).to_have_count(0)
    else:
        page.locator(".auth-root").wait_for()
        assert page.evaluate('getComputedStyle(document.querySelector(".auth-root"), "::before").backgroundImage.includes("data:image/")')
        expect(body).not_to_contain_text("离线会话")
        if case == "online":
            expect(body).to_contain_text("Apple")
        else:
            login = page.get_by_role("button", name="登录", exact=True)
            expect(login).to_be_visible()
            expect(body).not_to_contain_text("网络")
            expect(body).not_to_contain_text("无法读取")
            login.click()
            expect(body).to_contain_text("网络")
    assert all(method == "GET" for method, _ in requests), requests
    assert not errors, errors
    assert page.evaluate("location.origin") == origin
    assert not any(path.startswith("/assets/") for _, path in requests)
    page.close()
    print("OK", case)


if __name__ == "__main__":
    with sync_playwright() as playwright:
        webkit = playwright.webkit.launch()
        for scenario in ("offline", "disconnected", "cached", "expired", "unknown", "retry", "online"):
            verify(webkit, scenario)
        webkit.close()
