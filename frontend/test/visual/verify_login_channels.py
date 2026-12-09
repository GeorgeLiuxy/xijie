"""Run against a service build with python frontend/test/visual/verify_login_channels.py dist.

No external sign-in or SMS. Only the browser client runs, with rejected sign-in responses.
"""
import re
import sys
from datetime import datetime, timedelta, timezone
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit
from uuid import UUID, uuid4

from playwright.sync_api import expect, sync_playwright

from verify_auth import StaticApp, alternative, back_from_password


def verify(browser, origin, locale, width, height):
    zh = locale == "zh-CN"
    phone, dial = ("13800138000", "+86") if zh else ("2025550118", "+1")
    providers = {"apple": "Apple", "wechat": "微信" if zh else "WeChat", "google": "Google"}
    page = browser.new_page(viewport={"width": width, "height": height}, locale=locale, is_mobile=True,
                            has_touch=True, reduced_motion="reduce", service_workers="block")
    errors, writes = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    challenge = str(uuid4())
    sms_enabled = True
    attempts = "/v1/auth/attempts"
    sms = "/v1/auth/sms-challenges"
    verify_sms = f"{sms}/{challenge}/verify"
    passwords = "/v1/auth/password-attempts"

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
                return route.fulfill(json={"data": {"enabled": True, "smsEnabled": sms_enabled,
                    "resetEnabled": sms_enabled, "policy": {"minimumLength": 8, "maximumLength": 256,
                    "minimumCharacterTypes": 1, "asciiOnly": True, "rejectsPwned": True,
                    "rejectsRepetition": True, "rejectsUserInfo": True}}})
            if not path.startswith("/v1/"):
                return route.continue_()
        elif request.method == "POST" and path in {attempts, sms, verify_sms, passwords}:
            writes.append((path, request.post_data_json, request.headers.get("idempotency-key")))
            if path == sms:
                now = datetime.now(timezone.utc)
                return route.fulfill(json={"data": {"id": challenge,
                    "expiresAt": (now + timedelta(minutes=5)).isoformat(),
                    "resendAt": (now + timedelta(seconds=60)).isoformat()}})
            if path == verify_sms:
                return route.fulfill(json={"data": {"status": "incorrect"}})
            if path == passwords:
                return route.fulfill(status=401, json={"error": {"code": "AUTH_INVALID_CREDENTIALS"}})
            return route.fulfill(status=503, json={"error": {"code": "AUTH_PROVIDER_UNAVAILABLE"}})
        else:
            errors.append(f"Unexpected write {request.method} {path}")
        return route.fulfill(status=503, json={"error": {"code": "UNAVAILABLE"}})

    page.route("**/*", intercept)
    page.goto(origin)
    get = page.locator
    number = get(".auth-sms .auth-phone")
    number.fill(phone)
    terms = None
    for provider, label in providers.items():
        entry = alternative(page, label)
        expect(entry).to_have_attribute("data-status", "ready")
        entry.tap()
        panel = get(".auth-provider-confirm")
        agree = panel.locator(".auth-agreement")
        submit = panel.locator(".auth-primary")
        expect(panel).to_have_attribute("data-channel", provider)
        expect(get(f'.auth-channel-title[data-channel="{provider}"] svg')).to_be_visible()
        expect(submit).to_contain_text(label)
        assert panel.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
        expect(agree).to_be_enabled()
        expect(agree).to_have_attribute("aria-checked", "false")
        submit.tap()
        expect(panel.locator(".auth-inline-error")).to_be_visible()
        assert not writes
        agree.tap()
        for _ in range(2):
            with page.expect_response(origin + attempts):
                submit.tap()
            expect(panel.get_by_role("alert")).to_be_visible()
            expect(submit).to_be_enabled()
        assert len(writes) == 2 and writes[0] == writes[1]
        path, body, key = writes[0]
        assert path == attempts and UUID(key)
        assert body["provider"] == provider and body["purpose"] == "sign_in" and body["client"] == "web"
        terms = terms or body["acceptedTerms"]
        assert re.fullmatch("[a-f0-9]{64}", terms) and body["acceptedTerms"] == terms
        panel.get_by_role("button", name="取消" if zh else "Cancel", exact=True).tap()
        expect(get(".auth-provider-confirm")).to_have_count(0)
        expect(number).to_have_value(phone)
        expect(get(".auth-agreement")).to_have_attribute("aria-checked", "true")
        get(".auth-agreement").tap()
        assert len(writes) == 2
        writes.clear()

    get(".auth-agreement").tap()
    get(".auth-sms .auth-primary").tap()
    code = get('input[autocomplete="one-time-code"]')
    expect(code).to_be_visible()
    assert len(writes) == 1 and writes[0][0] == sms and UUID(writes[0][2])
    assert writes[0][1] == {"purpose": "sign_in", "phone": phone, "dial": dial, "acceptedTerms": terms}
    code.fill("456123")
    expect(code).to_have_attribute("aria-invalid", "true")
    expect(get(".auth-form").get_by_role("alert")).to_contain_text("验证码有误" if zh else "Check the code")
    assert len(writes) == 2 and writes[1][:2] == (verify_sms, {"code": "456123"}) and UUID(writes[1][2])
    page.get_by_role("button", name="返回" if zh else "Back", exact=True).tap()
    expect(number).to_have_value(phone)
    assert len(writes) == 2
    writes.clear()

    for sms_enabled in (True, False):
        page.reload()
        if sms_enabled:
            number.fill(phone)
            alternative(page, "密码" if zh else "password").tap()
            expect(get(".auth-guest-top, .auth-guest-links, .auth-alternatives")).to_have_count(0)
        else:
            get('input[autocomplete="username"]').fill(phone)
            expect(get(".auth-guest-top")).to_be_visible()
            expect(get(".auth-alternatives button")).to_have_count(3)
            expect(get(".auth-sms, .auth-back, .auth-form .auth-guest-links")).to_have_count(0)
        secret = get('input[autocomplete="current-password"]')
        expect(secret).to_be_visible()
        expect(get(".auth-form")).not_to_contain_text(re.compile("先写一段回忆|Write a memory|免登录|Explore as guest", re.I))
        expect(get('input[autocomplete="username"]')).to_have_value(phone)
        switch = page.get_by_role("button", name="使用验证码登录" if zh else "Use a verification code", exact=True)
        expect(switch).to_have_count(1 if sms_enabled else 0)
        secret.fill("invalid-fixture-only")
        get(".auth-form button[type=submit]").tap()
        expect(get(".auth-inline-error")).to_be_visible()
        assert not writes
        get(".auth-agreement").tap()
        get(".auth-form button[type=submit]").tap()
        expect(secret).to_have_attribute("aria-invalid", "true")
        expect(get(".auth-form").get_by_role("alert")).to_contain_text("手机号或密码不正确" if zh else "incorrect")
        assert len(writes) == 1 and writes[0][0] == passwords and UUID(writes[0][2])
        assert writes[0][1] == {"dial": dial, "phone": phone, "purpose": "sign_in",
                                "password": "invalid-fixture-only", "acceptedTerms": terms}
        expect(get('input[autocomplete="username"]')).to_have_value(phone)
        if sms_enabled:
            back_from_password(page)
            expect(number).to_have_value(phone)
            alternative(page, "密码" if zh else "password").tap()
            expect(secret).to_have_value("")
            expect(get(".auth-agreement")).to_have_attribute("aria-checked", "true")
            back_from_password(page)
        else:
            alternative(page, "Google").tap()
            expect(get(".auth-provider-confirm .auth-agreement")).to_have_attribute("aria-checked", "true")
            get(".auth-provider-confirm").get_by_role("button", name="取消" if zh else "Cancel", exact=True).tap()
            expect(get('input[autocomplete="username"]')).to_have_value(phone)
        assert len(writes) == 1
        writes.clear()
    assert not errors, errors
    page.close()


def verify_native_resume(browser, origin):
    """Simulate an interrupted Android handoff. An existing attempt must remain cancellable."""
    page = browser.new_page(viewport={"width": 390, "height": 844}, locale="zh-CN", reduced_motion="reduce")
    attempt = str(uuid4())
    writes, errors = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.add_init_script("""
      window.Capacitor = {
        isNativePlatform: () => true,
        nativePromise: async (plugin, method, args) => {
          if (plugin !== 'NativeAuth') return {}
          if (method === 'getCapabilities') return {version:1, browserProviders:['google'],
            wechatNative:{configured:false,installed:false}}
          if (method === 'prepare') return {provider:args.provider, purpose:args.purpose,
            verifierChallenge:'v'.repeat(43), launchProof:'p'.repeat(43), startKey:crypto.randomUUID()}
          if (method === 'launch') {
            sessionStorage.setItem('qa-handoff', JSON.stringify({...args, pending:true,
              provider:'google', purpose:'sign_in', stage:'waiting_provider'}))
            return {}
          }
          if (method === 'getPending') return JSON.parse(sessionStorage.getItem('qa-handoff')) || {pending:false}
          if (method === 'clear') {sessionStorage.removeItem('qa-handoff'); return {}}
          throw Error(method)
        }
      }
    """)

    def intercept(route):
        request = route.request
        path = urlsplit(request.url).path
        if not request.url.startswith(origin + "/"):
            return route.abort()
        if request.method == "GET":
            if path == "/v1/sessions/current":
                return route.fulfill(status=401, json={"error": {"code": "UNAUTHENTICATED"}})
            if path == "/v1/auth/providers":
                return route.fulfill(json={"data": [{"id": "google", "enabled": True, "nativeHandoffEnabled": True}]})
            if path == "/v1/auth/password-policy":
                return route.fulfill(json={"data": {"enabled": True, "smsEnabled": False,
                    "resetEnabled": False, "policy": {"minimumLength": 8, "maximumLength": 256,
                    "minimumCharacterTypes": 1, "asciiOnly": True, "rejectsPwned": True,
                    "rejectsRepetition": True, "rejectsUserInfo": True}}})
            if not path.startswith("/v1/"):
                return route.continue_()
        if request.method == "POST" and path == "/v1/auth/native-attempts":
            writes.append(request.post_data_json["provider"])
            return route.fulfill(status=201, json={"data": {"attemptId": attempt, "launchUrl": origin + "/fixture",
                "expiresAt": (datetime.now(timezone.utc) + timedelta(minutes=4)).isoformat()}})
        if request.method == "DELETE" and path == "/v1/auth/attempts/" + attempt:
            writes.append("cancel")
            return route.fulfill(status=204)
        errors.append((request.method, path))
        return route.fulfill(status=503, json={"error": {"code": "UNAVAILABLE"}})

    page.route("**/*", intercept)
    page.goto(origin)
    google = alternative(page, "Google")
    expect(google).to_have_attribute("data-status", "ready")
    google.click()
    sheet = page.locator(".auth-provider-confirm")
    sheet.locator(".auth-agreement").click()
    sheet.locator(".auth-primary").click()
    expect(sheet.locator(".auth-primary")).to_be_disabled()
    expect(sheet).to_contain_text("等待授权结果")
    page.reload()
    expect(page.locator(".auth-resume")).to_be_visible()
    expect(google).to_be_disabled()
    expect(page.locator(".auth-password")).to_have_count(1)
    assert page.locator(".auth-password").evaluate("el => !!el.closest('[inert]')")
    page.get_by_role("button", name="取消授权").click()
    expect(page.locator(".auth-resume")).to_have_count(0)
    expect(google).to_be_enabled()
    assert writes == ["google", "cancel"] and not errors, (writes, errors)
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
            verify_native_resume(browser, origin)
            print("Apple, WeChat, Google, SMS, password consent, retries and Android handoff recovery passed.")
        finally:
            browser.close()
            server.shutdown()
