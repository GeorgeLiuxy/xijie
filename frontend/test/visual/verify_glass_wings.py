"""Exercise the real MP4 in isolated service and preview builds using Playwright."""
import argparse
import json
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

from verify_world import StaticApp


def verify(browser, root, case, captures):
    preview = case == "me"
    compact = case == "compact"
    size = dict(width=320, height=568) if compact else dict(width=390, height=844)
    page = browser.new_page(viewport=size, has_touch=True, is_mobile=True,
                            locale="en-US" if compact else "zh-CN",
                            reduced_motion="reduce" if compact else "no-preference")
    errors, media, writes = [], [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    seed = {"elysium.v1": dict(theme="night" if compact else "day")}
    if preview:
        seed["elysium.user.v1"] = dict(nick="小禾", dial="", phone="", localLoginId="wings-visual")
    if case == "android":
        page.add_init_script("""
          Object.defineProperty(navigator, 'onLine', {value: false})
          window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android',
            nativePromise: async plugin => plugin === 'OfflineHome' ? {snapshot:null} : {} }
          document.addEventListener('DOMContentLoaded', () => {
            document.documentElement.style.setProperty('--safe-area-inset-top', '47px')
            document.documentElement.style.setProperty('--safe-area-inset-bottom', '34px')
          })
        """)
    page.add_init_script("for (const [k,v] of Object.entries(" + json.dumps(seed) +
                         ")) localStorage.setItem(k,JSON.stringify(v))")

    def capture(name):
        if captures:
            page.screenshot(path=captures / (name + ".png"))

    def intercept(route):
        request = route.request
        path = urlsplit(request.url).path
        if not request.url.startswith(origin + "/"):
            return route.abort()
        if request.method != "GET":
            writes.append(path)
            return route.abort()
        if case == "android" and path != "/" and not path.startswith("/assets/"):
            return route.abort("internetdisconnected")
        if path.endswith(".mp4"):
            media.append(path)
            if case == "retry" and len(media) == 1:
                return route.abort()
        if path == "/v1/sessions/current":
            return route.fulfill(status=401, json={"error": {"code": "UNAUTHENTICATED"}})
        if path == "/v1/auth/providers":
            return route.fulfill(json={"data": []})
        if path == "/v1/auth/password-policy":
            return route.fulfill(json={"data": {"enabled": True, "smsEnabled": True,
                "resetEnabled": False, "policy": {"minimumLength": 8, "maximumLength": 256,
                "minimumCharacterTypes": 1, "asciiOnly": True, "rejectsPwned": True,
                "rejectsRepetition": True, "rejectsUserInfo": True}}})
        if path.startswith("/v1/"):
            return route.fulfill(status=503, json={"error": {"code": "UNAVAILABLE"}})
        return route.continue_()

    with ThreadingHTTPServer(("127.0.0.1", 0), partial(StaticApp, directory=str(root))) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        origin = "http://127.0.0.1:" + str(server.server_port)
        page.route("**/*", intercept)
        page.goto(origin + ("/?action=delete-account" if case == "delete" else "/"))
        if preview:
            page.locator(".app-bottom-nav button").last.tap()
            trigger = page.locator(".wings-cover")
            trigger.scroll_into_view_if_needed()
            page.wait_for_function("document.querySelector('.wings-cover img').naturalWidth > 0")
        else:
            expect(page.locator('.auth-root[data-playing=false]')).to_be_visible()
            trigger = page.locator(".wings-logo")
        expect(page.locator("video")).to_have_count(0)
        assert not media
        if case == "delete":
            expect(trigger).to_have_count(0)
        else:
            if case == "login":
                page.locator(".auth-phone").fill("138")
            capture(case)
            trigger.tap()
            dialog = page.get_by_role("dialog")
            video = dialog.locator("video")
            if case == "retry":
                expect(dialog.get_by_role("status")).to_contain_text("暂时无法播放")
                dialog.get_by_role("button", name="重试").tap()
            page.wait_for_function("document.querySelector('video')?.currentTime > 0.15", timeout=6000)
            assert media and video.evaluate("v => v.muted && v.playsInline && v.videoWidth === 720")
            if case == "login":
                dialog.get_by_role("button", name="开启声音").tap()
                assert video.evaluate("v => !v.muted")
                dialog.get_by_role("button", name="暂停").tap()
                assert video.evaluate("v => v.paused")
                dialog.get_by_role("button", name="播放").tap()
                page.wait_for_function("document.querySelector('video').currentTime >= 4.77")
                capture("flight")
                page.wait_for_function("document.querySelector('video').ended")
                expect(dialog.locator(".wings-caption")).to_have_text("为想念的人，留一个世界。")
                capture("final")
                dialog.get_by_role("button", name="再看一次").tap()
                page.wait_for_function("document.querySelector('video').currentTime < 1")
                expect(dialog.locator(".wings-caption")).to_have_count(0)
                page.evaluate("window.dispatchEvent(new Event('pagehide'))")
                assert video.evaluate("v => v.paused")
                page.keyboard.press("Escape")
            elif case == "android":
                assert dialog.locator("[data-context-close]").bounding_box()["y"] >= 47
                assert page.evaluate("window.__xijieNativeBack()")
            elif compact:
                video.evaluate("v => { v.playbackRate = 4 }")
                expect(dialog.locator(".wings-caption")).to_have_text("A world for the people you miss.")
                capture("english")
                page.go_back()
            else:
                dialog.locator("[data-context-close]").tap()
            expect(page.locator("video")).to_have_count(0)
            expect(trigger).to_be_focused()
            if case == "login":
                expect(page.locator(".auth-phone")).to_have_value("138")
        assert not (errors or writes), (errors, writes)
        page.close()
        server.shutdown()
    print("PASS", case)


if __name__ == "__main__":
    args = argparse.ArgumentParser()
    args.add_argument("service", type=Path)
    args.add_argument("--preview", type=Path)
    args.add_argument("--captures", type=Path)
    options = args.parse_args()
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        for case in ("android", "compact", "retry", "delete", "login"):
            verify(browser, options.service, case, options.captures)
        if options.preview:
            verify(browser, options.preview, "me", options.captures)
        browser.close()
