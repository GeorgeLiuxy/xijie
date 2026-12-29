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
    inbox_ready = False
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
        elif path == '/v1/conversations' and inbox_ready:
            assert available and req.headers['x-xijie-expected-session'] == session
            return route.fulfill(json={'data':[], 'meta':{'nextCursor':None}})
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
    empty.get_by_text("Refresh contacts").click()
    # A confirmed zero-row directory is not an empty inbox until the second
    # read has succeeded. Recovery does not need a second press.
    expect(page.locator('.meet-connection')).to_contain_text('Retrying automatically')
    expect(page.locator('.meet-arrival')).to_have_count(0)
    inbox_ready = True
    expect(empty).to_contain_text("No contacts yet", timeout=12000)
    assert calls.count("/v1/accounts/me") >= 2 and calls.count("/v1/persons") == 1
    assert not failures, failures
    page.close()


def partial_directory(browser, origin, locale):
    """A verified resident stays reachable while another's retired world is down."""
    zh = locale == "zh-CN"
    page = browser.new_page(locale=locale, is_mobile=True, has_touch=True, reduced_motion="reduce",
                            viewport={"width": 390 if zh else 320, "height": 640})
    account, session, live, old, a, b, chat = [str(uuid4()) for _ in range(7)]
    now = "2026-12-10T02:00:00.000Z"
    people = [dict(id=uid, worldId=world, displayName=name, relationship="Friend", version=1, createdAt=now)
              for uid, world, name in [(a, live, "Kai"), (b, old, "Jo")]]
    recovered, errors, writes, opened = False, [], [], []
    page.on("pageerror", lambda e: errors.append(str(e)))

    def handle(route):
        req = route.request
        path = urlsplit(req.url).path
        if not req.url.startswith(origin + "/"):
            return route.abort()
        if not path.startswith("/v1/"):
            return route.continue_()
        if path == "/v1/conversations" and req.method == "POST":
            assert req.headers["x-xijie-expected-session"] == session
            assert req.post_data_json == dict(kind="direct", personId=a)
            opened.append(a)
            return route.fulfill(json={"data": dict(id=chat, personId=a, kind="direct", canSend=True)})
        if req.method != "GET":
            writes.append(path)
            return route.abort()
        if path == "/v1/sessions/current":
            data = dict(id=session, accountId=account, expiresAt="2099-12-10T12:00:00Z")
        elif path == "/v1/accounts/me":
            data = dict(id=account, displayName="Ari", capabilities=dict(privateStoryDrafts=True))
        elif path == "/v1/persons":
            assert req.headers["x-xijie-expected-session"] == session
            data = people
        elif path == "/v1/worlds":
            data = [dict(id=live, code="tide", enabled=True)]
        elif path == "/v1/worlds/" + old:
            assert req.headers["x-xijie-expected-session"] == session
            if not recovered:
                return route.fulfill(status=503, json={"error": {"code": "UNAVAILABLE"}})
            data = dict(id=old, code="isles", enabled=False)
        elif path == "/v1/conversations":
            data = [dict(kind="direct", personId=a, conversationId=chat, title="Kai",
                         lastActivityAt=now, lastMessage=None)]
        else:
            data = []
        return route.fulfill(json={"data": data, "meta": {"nextCursor": None}})

    try:
        page.route("**/*", handle)
        page.goto(origin)
        contacts = page.locator(".meet-conversation")
        warning = page.locator(".meet-empty")
        expect(contacts).to_have_count(1)
        expect(contacts.first).to_contain_text("Kai")
        expect(warning).to_contain_text("有些联系人暂时无法显示" if zh else "Some contacts are temporarily unavailable")
        expect(page.locator(".meet-arrival")).to_have_count(0)
        contacts.first.tap()
        expect(page.locator(".chat-entry-input")).to_be_visible()
        page.wait_for_load_state("networkidle")
        assert opened == [a], opened
        page.locator(".chat-topbar button").first.tap()
        recovered = True
        # An incomplete directory is retried on its own. The first chat stays available.
        expect(contacts).to_have_count(2, timeout=15000)
        for name in ("Kai", "Jo"):
            expect(contacts.filter(has_text=name)).to_have_count(1)
        expect(warning).to_have_count(0)
        assert not errors and not writes, (errors, writes)
        print("PASS", locale, "partial contacts, chat, recovery without duplicates")
    finally:
        page.close()


if __name__ == "__main__":
    root = Path(sys.argv[1]).resolve()
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(StaticApp, directory=str(root))) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch()
        try:
            verify(browser, f"http://127.0.0.1:{server.server_port}")
            for locale in ("zh-CN", "en-US"):
                partial_directory(browser, f"http://127.0.0.1:{server.server_port}", locale)
            print("Unavailable contacts, seek feedback and session retry passed.")
        finally:
            browser.close()
            server.shutdown()
