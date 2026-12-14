"""Check a service-mode build with python frontend/test/visual/verify_auth.py dist.

The local fixture always rejects sign-in. No text messages or live account calls.
"""
import re
import sys
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

from verify_world import StaticApp


def alternative(page, channel):
    return page.locator(".auth-alternatives").get_by_role("button", name=re.compile(channel, re.I))


def close_sheet(page):
    dialog = page.get_by_role("dialog").last
    dialog.get_by_role("button", name=re.compile("^(关闭|Close)$")).click()
    expect(page.get_by_role("dialog")).to_have_count(0)


def back_from_password(page):
    page.locator(".auth-root").get_by_role("button", name=re.compile("^(返回|Back)")).first.click()
    expect(page.locator(".auth-sms")).to_be_visible()
    expect(page.locator('.auth-form input[type="password"]')).to_have_count(0)


def verify(browser, origin, locale, width, height, sms_disabled=False):
    page = browser.new_page(viewport={"width": width, "height": height}, is_mobile=True,
                            has_touch=True, locale=locale, reduced_motion="reduce")
    errors, attempts, unexpected_writes = [], [], []
    page.on("pageerror", lambda error: errors.append(str(error)))

    def intercept(route):
        request = route.request
        path = urlsplit(request.url).path
        if not request.url.startswith(origin + "/"):
            return route.abort()
        if path == "/v1/sessions/current":
            return route.fulfill(status=401, json={"error": {"code": "UNAUTHENTICATED"}})
        if path == "/v1/auth/providers":
            return route.fulfill(json={"data": []})
        if path == "/v1/auth/password-policy":
            return route.fulfill(json={"data": {"enabled": True, "smsEnabled": not sms_disabled,
                                                "resetEnabled": not sms_disabled, "policy": {
                "minimumLength": 8, "maximumLength": 256, "minimumCharacterTypes": 1,
                "asciiOnly": True, "rejectsPwned": True, "rejectsRepetition": True, "rejectsUserInfo": True}}})
        if path == "/v1/auth/sms-challenges":
            attempts.append(request.post_data_json)
        elif request.method != "GET":
            unexpected_writes.append(path)
        if path.startswith("/v1/") or request.method != "GET":
            return route.fulfill(status=503, json={"error": {"code": "UNAVAILABLE"}})
        return route.continue_()

    page.route("**/*", intercept)
    page.goto(origin)
    get = page.locator
    zh = locale == "zh-CN"
    expect(get(".auth-password" if sms_disabled else ".auth-sms")).to_be_visible()
    expect(get(".auth-preview-mark, .auth-horizon")).to_have_count(0)
    expect(get(".auth-butterfly")).to_be_visible()
    assert get(".auth-root").bounding_box()["height"] > 0
    expect(get(".auth-alternatives button")).to_have_count(0 if sms_disabled else 1)
    expect(get(".auth-form")).not_to_contain_text(re.compile("先写一段回忆|Write a memory", re.I))
    guest = get(".auth-guest-top" if sms_disabled else ".auth-guest-links button")
    expect(guest).to_be_visible()
    password = alternative(page, "密码" if zh else "password")
    phone = get('input[autocomplete="username"]' if sms_disabled else ".auth-sms .auth-phone")
    send = get(".auth-sms .auth-primary")
    if not sms_disabled:
        expect(password).to_be_visible()
        expect(password).to_have_attribute("data-status", "ready")
        expect(send).to_be_enabled()
        send.tap()
        expect(phone).to_have_value("")
        assert not attempts
    else:
        expect(get(".auth-sms, .auth-back, .auth-form .auth-guest-links, .auth-alternatives")).to_have_count(0)
        expect(get('input[autocomplete="current-password"]')).to_be_visible()
        assert guest.evaluate("""el => {
            const [lang, guest, theme] = ['.auth-lang','.auth-guest-top','.auth-theme'].map(s => document.querySelector(s).getBoundingClientRect())
            return lang.right <= guest.left && guest.right <= theme.left && guest.bottom <= document.querySelector('.auth-body').getBoundingClientRect().top
        }"""), "Guest, language and theme buttons overlap"
    value = "13800138000" if zh else "2025550118"
    phone.fill(value)
    tone = get(".auth-root").get_attribute("data-tone")
    get(".auth-theme").tap()
    expect(get(".auth-root")).not_to_have_attribute("data-tone", tone)
    expect(phone).to_have_value(value)
    def open_guest(target):
        guest.tap()
        expect(get(".auth-guest-options button")).to_have_count(2)
        get(".auth-guest-options").get_by_role("button", name=re.compile(target, re.I)).tap()
        expect(get(".auth-guest-options")).to_have_count(0)
    expect(get(".auth-agreement")).to_have_attribute("aria-checked", "false")
    for channel in ("Apple", "微信", "WeChat", "Google"):
        expect(alternative(page, channel)).to_have_count(0)
    if zh:
        open_guest("彼岸")
        expect(get(".guest-worlds .guest-atlas-head")).to_be_visible()
        expect(get(".guest-worlds .atlas-world-actions button")).to_be_enabled()
        if sms_disabled:
            get(".guest-worlds .atlas-world-actions button").tap()
            room = get(".guest-worlds .world-place")
            expect(room).to_have_attribute("data-panorama", "true", timeout=15000)
            get('.visit-pin[data-visible="true"]').tap()
            expect(room).to_have_attribute("data-scene", "cabin")
            expect(get(".visit-arrival h2")).to_have_text("灯下 · 船舱")
            expect(get(".visit-clock")).to_be_visible()
            assert room.evaluate("""el => {
                const rect = s => el.querySelector(s).getBoundingClientRect()
                return rect('.visit-arrival').bottom < rect('.visit-clock').top &&
                    rect('.visit-center').bottom < rect('.visit-clock').top &&
                    rect('.visit-header').top >= 44
            }"""), "Panorama controls overlap the clock or status bar"
            get('.visit-pin[data-visible="true"]').tap()
            expect(get(".visit-memory-index")).to_contain_text("登录后，可以翻阅你珍藏的回忆")
            expect(get(".visit-memory-body")).not_to_be_visible()
            get(".visit-memory-index").get_by_role("button", name="登录后继续").tap()
        else:
            get(".guest-atlas-head .atlas-step").tap()
        expect(get(".guest-worlds")).to_have_count(0)
        expect(phone).to_have_value(value)
        expect(get(".auth-agreement")).to_have_attribute("aria-checked", "false")
        assert not attempts and not unexpected_writes
    if sms_disabled:
        open_guest("写回忆" if zh else "memory")
        expect(get(".auth-guest")).to_be_visible()
        get(".auth-guest header button").tap()
        expect(get(".auth-guest")).to_have_count(0)
        expect(get('.auth-root[data-stage="password"] input[type=password]')).to_be_visible()
        expect(get('.auth-root input[autocomplete="username"]')).to_have_value(value)
        for label in ("忘记密码", "使用验证码登录", "Forgot password", "Use a verification code"):
            expect(page.get_by_role("button", name=label, exact=True)).to_have_count(0)
        expect(get(".auth-root button[type=submit]")).to_be_enabled()
        expect(get(".auth-agreement")).to_have_attribute("aria-checked", "false")
        assert not attempts and not unexpected_writes and not errors, (attempts, unexpected_writes, errors)
        page.close()
        return
    if zh:
        open_guest("写回忆" if zh else "memory")
        get(".auth-guest input").first.fill("阿澄")
        get(".auth-guest textarea").first.fill("下雨那天，我们一起走过海边的车站。")
        get(".auth-guest form button[type=submit]").first.tap()
        expect(get(".auth-guest")).to_contain_text("编辑人物")
        get(".auth-guest header button").tap()
        expect(phone).to_have_value(value)
        # A fresh presentation must read the saved journal rather than input state.
        page.reload()
        open_guest("写回忆" if zh else "memory")
        expect(get(".auth-guest")).to_contain_text("下雨那天，我们一起走过海边的车站。")
        get(".auth-guest header button").tap()
        phone.fill(value)
    send.tap()
    expect(get(".auth-agreement")).to_have_attribute("aria-checked", "false")
    expect(get(".auth-inline-error")).to_be_visible()
    assert not attempts
    get(".auth-agreement").tap()
    send.tap()
    expect(get(".auth-feedback[role=alert]")).to_be_visible()
    expect(phone).to_have_value(value)
    assert len(attempts) == 1 and attempts[0]["phone"] == value and attempts[0]["acceptedTerms"]
    expect(get(".auth-code, .meet-hero")).to_have_count(0)
    page.get_by_role("button", name="重试" if locale == "zh-CN" else "Try again", exact=True).tap()
    expect(get(".auth-feedback[role=alert]")).to_have_count(0)
    expect(phone).to_have_value(value)
    expect(get(".auth-agreement")).to_have_attribute("aria-checked", "true")
    assert len(attempts) == 1  # Retrying a session check must never silently re-send.
    page.evaluate("document.documentElement.style.fontSize = '21px'")
    assert get(".auth-body").evaluate("el => el.scrollWidth <= el.clientWidth + 1")
    assert not errors and not unexpected_writes, (errors, unexpected_writes)
    page.close()


def verify_runtime_channels(browser, origin):
    page = browser.new_page(viewport={"width": 375, "height": 760}, locale="zh-CN", reduced_motion="reduce")
    errors, writes = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    channels = {"smsEnabled": False, "enabled": False, "resetEnabled": False}
    providers, fail_social, fail_phone = [], True, True

    def intercept(route):
        request = route.request
        path = urlsplit(request.url).path
        if not request.url.startswith(origin + "/"):
            return route.abort()
        if request.method != "GET":
            writes.append(path)
            return route.fulfill(status=503, json={"error": {"code": "UNAVAILABLE"}})
        if path == "/v1/sessions/current":
            return route.fulfill(status=401, json={"error": {"code": "UNAUTHENTICATED"}})
        if path == "/v1/auth/providers" and not fail_social:
            return route.fulfill(json={"data": providers})
        if path == "/v1/auth/password-policy" and not fail_phone:
            return route.fulfill(json={"data": {**channels, "policy": {
                "minimumLength": 8, "maximumLength": 256, "minimumCharacterTypes": 1, "asciiOnly": True,
                "rejectsPwned": True, "rejectsRepetition": True, "rejectsUserInfo": True}}})
        if path.startswith("/v1/"):
            return route.fulfill(status=503, json={"error": {"code": "UNAVAILABLE"}})
        return route.continue_()

    page.route("**/*", intercept)
    page.goto(origin)
    button = lambda text: page.get_by_role("button", name=text, exact=True)
    expect(button("重试")).to_be_visible()
    expect(page.locator(".auth-guest-links")).to_contain_text("免登录体验")
    expect(page.locator(".auth-form input")).to_have_count(0)
    expect(page.locator(".auth-alternatives, button[data-channel]")).to_have_count(0)
    expect(page.locator(".auth-agreement")).to_be_enabled()
    page.locator(".auth-agreement").click()
    fail_social = False
    providers.append({"id": "google", "enabled": True})
    button("重试").click()
    google = page.locator('.auth-only-methods button[data-channel="google"]')
    expect(google).to_be_visible()
    expect(google).to_have_attribute("data-status", "ready")
    expect(page.locator(".auth-agreement")).to_have_attribute("aria-checked", "true")
    expect(page.locator(".auth-form input")).to_have_count(0)
    expect(page.locator(".auth-alternatives, .auth-password")).to_have_count(0)
    google.click()
    expect(page.locator(".auth-provider-confirm")).to_contain_text("Google")
    expect(page.locator(".auth-provider-confirm .auth-agreement")).to_have_attribute("aria-checked", "true")
    close_sheet(page)
    # One network failure must not block the channel that is working.
    expect(button("重试")).to_be_visible()
    fail_phone = False
    channels["enabled"] = True
    button("重试").click()
    expect(page.locator(".auth-password")).to_be_visible()
    expect(alternative(page, "Google")).to_have_count(1)
    expect(page.locator(".auth-agreement")).to_have_attribute("aria-checked", "true")
    fail_social = True
    page.reload()
    phone = page.locator('input[autocomplete="username"]')
    secret = page.locator('input[autocomplete="current-password"]')
    phone.fill("13800138000")
    secret.fill("fixture-only")
    expect(page.locator(".auth-alternatives")).to_have_count(0)
    retry = button("其他登录方式加载失败，点此重试")
    expect(retry).to_be_visible()
    fail_social = False
    retry.click()
    expect(alternative(page, "Google")).to_be_visible()
    expect(phone).to_have_value("13800138000")
    expect(secret).to_have_value("fixture-only")
    expect(retry).to_have_count(0)
    channels["enabled"] = False
    providers.clear()
    page.reload()
    # A successful empty channel list now offers immediate local guest access.
    expect(page.locator(".auth-guest-welcome button")).to_have_count(2)
    expect(button("重试")).to_have_count(0)
    expect(page.locator(".auth-form input")).to_have_count(0)
    channels["smsEnabled"] = True
    page.reload()
    expect(page.locator(".auth-sms")).to_be_visible()
    password = alternative(page, "密码")
    expect(password).to_have_count(0)
    expect(page.locator(".auth-alternatives")).to_have_count(0)
    expect(page.locator('input[type="password"]')).to_have_count(0)
    channels["enabled"] = True
    del channels["smsEnabled"]  # A legacy response still supports sign-in by SMS.
    page.reload()
    expect(page.locator(".auth-sms")).to_be_visible()
    page.locator(".auth-sms .auth-phone").fill("13800138000")
    password.click()
    expect(page.locator('input[type="password"]')).to_be_visible()
    expect(button("忘记密码")).to_have_count(0)
    back_from_password(page)
    expect(page.locator(".auth-sms .auth-phone")).to_have_value("13800138000")
    providers.extend({"id": name, "enabled": True} for name in ("apple", "wechat", "google"))
    page.reload()
    for name in ("Apple", "微信", "Google"):
        channel = alternative(page, name)
        expect(channel).to_be_visible()
        expect(channel).to_have_attribute("data-status", "ready")
        channel.click()
        expect(page.locator(".auth-provider-confirm")).to_contain_text(name)
        expect(page.locator(".auth-provider-confirm .auth-agreement")).to_have_attribute("aria-checked", "false")
        close_sheet(page)
    assert not writes and not errors, (writes, errors)
    page.close()


if __name__ == "__main__":
    root = Path(sys.argv[1]).resolve()
    assert (root / "index.html").exists()
    for chunk in (root / "assets").glob("*.js"):
        source = chunk.read_text(encoding="utf-8")
        for marker in ("elysium.auth.preview.", "登录演示", "使用本机账号", "Login preview ·", "购买演示", "购买邮资（演示）", "本机演示",
                       "演示登录", "本机体验", "示例人物与礼物", "demo postage", "local demo login"):
            assert marker not in source, f"Development login in {chunk.name}: {marker}"
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(StaticApp, directory=str(root))) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch(args=["--enable-unsafe-swiftshader"])
        try:
            origin = f"http://127.0.0.1:{server.server_port}"
            for disabled in (False, True):
                verify(browser, origin, "zh-CN", 390, 844, disabled)
                verify(browser, origin, "en-US", 320, 568, disabled)
            verify_runtime_channels(browser, origin)
            print("Login options, guest atlas, password navigation, retry, drafts, consent, failed SMS and compact layout passed.")
        finally:
            browser.close()
            server.shutdown()
