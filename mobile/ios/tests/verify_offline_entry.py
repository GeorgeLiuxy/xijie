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
    cached = case in ("cached", "reconnect", "revoked")
    read = {} if case == "unknown" else {"sessionPresent": cached or case in ("expired", "retry", "auto")}
    if cached or case == "expired":
        read["snapshot"] = json.dumps(saved)
    page.add_init_script("""
      window.connected = %s
      Object.defineProperty(navigator, 'onLine', {get: () => window.connected})
      window.showedLogin = false
      new MutationObserver(() => {
        if (document.querySelector('.auth-root')) window.showedLogin = true
      }).observe(document, { childList: true, subtree: true })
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
    """ % (json.dumps(case in ("online", "disconnected", "retry", "auto")), json.dumps(read)))

    recovered = False

    def serve(route):
        path = route.request.url.removeprefix(origin)
        requests.append((route.request.method, path))
        if path == "/":
            return route.fulfill(body=entry, content_type="text/html; charset=utf-8")
        if case == "reconnect" and recovered:
            person, world = "441699ef-743b-4261-95dc-915166af9b99", "438df1b7-91da-4f9e-8aaf-cf1ea2b111ae"
            when = "2026-12-30T01:00:00Z"
            rows = {
                "/v1/sessions/current": dict(id=saved["sessionId"], accountId=saved["accountId"], expiresAt="2099-01-01T00:00:00Z"),
                "/v1/accounts/me": dict(id=saved["accountId"], displayName="Ari", capabilities=dict(privateStoryDrafts=True)),
                "/v1/persons": [dict(id=person, worldId=world, displayName="Kai", relationship="朋友", version=1, createdAt=when)],
                "/v1/worlds": [dict(id=world, code="tide", enabled=True)],
                "/v1/conversations": [dict(kind="direct", personId=person, conversationId="bd238e5d-3b81-46a5-8082-f96c942b775d",
                    title="Kai", lastActivityAt=when, lastMessage=dict(id="89c5da93-c5fe-4ef4-8c60-072118c7a85b", kind="text",
                        preview="刚同步的消息", author=dict(kind="self"), createdAt=when))],
            }
            path = path.partition("?")[0]
            if path in rows:
                if path != "/v1/sessions/current":
                    assert route.request.headers["x-xijie-expected-session"] == saved["sessionId"]
                return route.fulfill(json={"data": rows[path], "meta": {"nextCursor": None}})
            if path == "/v1/operations/resolve":
                return route.fulfill(json={"campaign": None})
            if path.startswith("/v1/") and not path.startswith("/v1/auth/"):
                return route.fulfill(json={"data": [], "meta": {"nextCursor": None}})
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
    if cached:
        expect(body).to_contain_text("离线会话")
        expect(body).to_contain_text("上次收到的消息")
        expect(page.locator(".meet-connection")).to_contain_text("联网后自动更新")
        expect(page.locator(".auth-root")).to_have_count(0)
        assert not page.evaluate("window.showedLogin")
        if case in ("reconnect", "revoked"):
            recovered = True
            page.evaluate("window.connected = true; window.dispatchEvent(new Event('online'))")
            if case == "reconnect":
                expect(page.locator(".meet-conversation").first).to_contain_text("刚同步的消息", timeout=8500)
                assert not page.evaluate("window.showedLogin")
            else:
                expect(page.locator(".auth-root")).to_be_visible()
                expect(body).to_contain_text("Apple")
            expect(body).not_to_contain_text("上次收到的消息")
    elif case in ("expired", "retry", "auto"):
        page.locator(".meet-home-list").wait_for()
        expect(page.locator(".auth-root")).to_have_count(0)
        expect(body).not_to_contain_text("离线会话")
        expect(body).not_to_contain_text("上次收到的消息")
        if case in ("retry", "auto"):
            retry = page.get_by_role("button", name="立即同步", exact=True)
            expect(retry).to_be_visible()
            assert not page.evaluate("window.showedLogin")
            recovered = True
            if case == "retry":
                retry.click()
            # The service has now explicitly returned 401.
            expect(page.locator(".auth-root")).to_be_visible()
            expect(body).to_contain_text("Apple")
        else:
            expect(page.locator(".meet-connection")).to_contain_text("联网后会自动同步")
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
        for scenario in ("offline", "disconnected", "cached", "expired", "unknown", "retry", "auto", "online", "revoked", "reconnect"):
            verify(webkit, scenario)
        webkit.close()
