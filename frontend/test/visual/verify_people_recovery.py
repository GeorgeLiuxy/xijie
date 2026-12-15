"""Exercise service capability loss and retry on the built app, without a live account."""
import sys
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright
from verify_world import StaticApp


def verify(browser, origin):
    page = browser.new_page(locale="en-US", viewport={"width": 390, "height": 844})
    account, session = str(uuid4()), str(uuid4())
    available = False
    calls, failures = [], []
    page.on("pageerror", lambda error: failures.append(str(error)))

    def handle(route):
        req = route.request
        path = urlsplit(req.url).path
        if not req.url.startswith(origin + "/") or req.method != "GET":
            return route.abort()
        if not path.startswith("/v1/"):
            return route.continue_()
        calls.append(path)
        if path == "/v1/sessions/current":
            data = {"id": session, "accountId": account, "expiresAt": "2099-12-10T12:00:00Z"}
        elif path == "/v1/accounts/me":
            data = {"id": account, "displayName": "Ari", "capabilities": {"privateStoryDrafts": available}}
        elif path in ("/v1/worlds", "/v1/persons"):
            assert available and req.headers["x-xijie-expected-session"] == session
            data = []
        else:
            return route.fulfill(status=503, json={"error": {"code": "UNAVAILABLE"}})
        route.fulfill(json={"data": data})

    page.route("**/*", handle)
    page.goto(origin)
    empty = page.locator(".meet-empty")
    expect(empty).to_contain_text("Contacts could not be loaded")
    expect(empty).not_to_contain_text("No contacts yet")
    page.locator(".meet-add").click()
    page.locator("#meet-actions").get_by_text("Find them").click()
    expect(page.locator("#meet-actions")).to_have_count(0)
    expect(page.get_by_text("This feature is unavailable right now.", exact=False)).to_be_visible()
    assert "/v1/persons" not in calls
    available = True
    empty.get_by_text("Try again").click()
    expect(empty).to_contain_text("No contacts yet")
    assert calls.count("/v1/accounts/me") >= 2 and calls.count("/v1/persons") == 1
    assert not failures, failures
    page.close()


if __name__ == "__main__":
    root = Path(sys.argv[1]).resolve()
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(StaticApp, directory=str(root))) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch()
        try:
            verify(browser, f"http://127.0.0.1:{server.server_port}")
            print("Unavailable contacts, seek feedback and session retry passed.")
        finally:
            browser.close()
            server.shutdown()
