"""Build local Play previews. Run from the repository root after the service web build.
No external destinations, device, credentials, user profile, model request or uploads.
Python drives Playwright's screenshot and PNG browser export APIs only.
"""
import argparse
import base64
import sys
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
TEMP = REPO / ".tmp/play-listing"
WEB = TEMP / "web"
sys.path.insert(0, str(REPO / "frontend/test/visual"))
from verify_reply_rhythm import CHOIR

LOCALES = ("en-US", "zh-CN")


class Static(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        if self.path == "/world-themes/current.json":
            self.path = "/world-themes/builtin.json"
        super().do_GET()


def brand(browser, out):
    page = browser.new_page(viewport=dict(width=1024, height=1000), device_scale_factor=1)
    page.route("http*/**", lambda route: route.abort())
    page.goto((HERE / "feature.html").as_uri())
    for locale in LOCALES:
        article = page.locator(f'article[lang="{locale}"]')
        article.screenshot(path=out / locale / "feature.png")
    # Render the repository's existing, unmasked icon once at the Play export density.
    original = (REPO / 'docs/brand/encounter/app-glass-1024.png').read_bytes()
    data = page.evaluate("""async source => {
        const picture = new Image();
        picture.src = source;
        await picture.decode();
        if (picture.naturalWidth !== 1024 || picture.naturalHeight !== 1024) throw Error('unexpected master');
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 512;
        const context = canvas.getContext('2d', {alpha:true});
        context.imageSmoothingQuality = 'high';
        context.drawImage(picture, 0, 0, 512, 512);
        return canvas.toDataURL('image/png').split(',')[1];
    }""", 'data:image/png;base64,' + base64.b64encode(original).decode())
    (out / 'icon.png').write_bytes(base64.b64decode(data))
    page.close()


def capture(browser, origin, locale, out, inspect):
    zh = locale == "zh-CN"
    name = "阿澄" if zh else "Kai"
    page = browser.new_page(locale=locale, timezone_id="Asia/Singapore", is_mobile=True,
                            has_touch=True, reduced_motion="reduce", service_workers="block",
                            viewport=dict(width=432, height=768), device_scale_factor=2.5,
                            user_agent="Mozilla/5.0 (Linux; Android 16; wv) AppleWebKit/537.36 "
                                       "Chrome/143.0.0.0 Mobile Safari/537.36 ElynearMarket/global ElynearRelease/free-v1")
    page.set_default_timeout(8000)
    page.clock.set_fixed_time("2026-12-12T20:08:00+08:00")
    page.add_init_script("""{
        localStorage.setItem('elysium.v1', JSON.stringify({theme:'night'}))
        window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android',
                              isPluginAvailable: () => false, Plugins: {} }
    }""")
    account, session, world, pid, chat = [str(uuid4()) for _ in range(5)]
    stamp = "2026-12-12T12:08:00.000Z"
    person = dict(id=pid, worldId=world, displayName=name, relationship="朋友" if zh else "Friend",
                  story="我们常去河边散步。" if zh else "We often walked by the river.", version=1, createdAt=stamp)
    # Existing fictional memory-bookmark regression fixtures, in the same order in both locales.
    items = [("夏天的第一勺", "每到夏天，你就把西瓜最中间那一勺挖给我。还会把小银勺提前放进冰箱。"),
             ("夜航", "我们坐了最后一班渡船。靠岸时刚好能看见月亮。")] if zh else [
             ("The first bite of summer", "Each summer you saved me the sweetest bite. You chilled the little silver spoon first."),
             ("The last ferry", "We took the last ferry. As we reached the shore, we could see the moon.")]
    memories = [dict(id=str(uuid4()), personId=pid, title=title, body=body, origin="manual",
                     version=1, confirmedAt=stamp) for title, body in items]
    memories[1]["confirmedAt"] = "2026-12-11T12:08:00.000Z"
    # Recorded fictional CHOIR exchange. English copy translates the fixture for this preview.
    turns = CHOIR if zh else (
        ("Remember the choir? I tried three times. I didn't get in the first two times.",
         "I'm hazy on the details. You went back a third time… How did it go?"),
        ("The list just went up. I got in!!",
         "You got in!! Your name's on the list!\n\nThree tries and you did it. I'm cheering too!"))
    rows = []
    for question, reply in turns:
        job = str(uuid4())
        for text, author in ((question, dict(kind="self")), (reply, dict(kind="persona", personId=pid,
                                                                           displayName=name, aiGenerated=True))):
            rows.append(dict(id=str(uuid4()), conversationId=chat, sequence=str(len(rows)+1), version=1,
                             createdAt=stamp, kind="text", text=text, author=author, generationJobId=job))
    summary = dict(kind="direct", personId=pid, conversationId=chat, title=name, lastActivityAt=stamp,
                   lastMessage=dict(rows[-1], preview=rows[-1]["text"]))
    root = f"/v1/persons/{pid}/memories"
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))

    def route_fixture(route):
        req = route.request
        if not req.url.startswith(origin + "/"):
            return route.abort()
        path = urlsplit(req.url).path
        if not path.startswith("/v1/"):
            return route.continue_()
        data, meta = [], dict(nextCursor=None)
        if path == "/v1/sessions/current":
            data = dict(id=session, accountId=account, expiresAt="2099-12-10T12:00:00Z")
        elif path == "/v1/accounts/me":
            data = dict(id=account, displayName="小禾" if zh else "Ari", capabilities=dict(privateStoryDrafts=True))
        elif path == "/v1/accounts/me/consents":
            meta.update(directChatModelAvailable=True, directTextProcessing=dict(allowed=True),
                        aiTextProcessing=dict(allowed=True, authorizationVersion=1),
                        currentAuthorizationVersions=dict(ai_text_processing=1), currentDecisions={},
                        storyStorage=dict(allowed=True))
        elif path == "/v1/operations/resolve":
            return route.fulfill(json={"campaign": None})
        elif path == "/v1/persons":
            data = [person]
        elif path == "/v1/worlds":
            data = [dict(id=world, code="tide", enabled=True)]
        elif path == "/v1/notifications":
            meta.update(totalCount=0, unreadCount=0)
        elif path == "/v1/conversations":
            data = [summary] if req.method == "GET" else dict(id=chat, personId=pid, kind="direct", canSend=True)
        elif path == f"/v1/conversations/{chat}/messages":
            data = rows
        elif path == root:
            data = memories
        elif path.startswith(root + "/"):
            data = next(m for m in memories if path == root + "/" + m["id"])
        elif inspect:
            print(locale, req.method, path)
        return route.fulfill(json=dict(data=data, meta=meta))

    def snap(key, optional=False):
        if optional and not inspect:
            return
        page.evaluate("document.fonts.ready")
        page.wait_for_timeout(500)
        assert page.evaluate("document.documentElement.classList.contains('native-app')")
        assert not errors, errors
        if inspect:
            print(locale, key, page.locator("body").inner_text()[:560].replace("\n"," "))
            page.screenshot(path=TEMP / f"{locale}-{key}.png", scale="css", animations="disabled")
        if not optional:
            page.screenshot(path=out / locale / f"{key}.png", animations="disabled")

    page.route("**/*", route_fixture)
    try:
        page.goto(origin)
        item = page.locator(".meet-conversation").first
        expect(item).to_be_visible()
        snap("home", True)
        item.tap()
        expect(page.get_by_text(turns[1][0], exact=True)).to_be_visible()
        snap("01-chat")
        page.locator(".chat-profile-link").first.tap()
        memories_button = page.get_by_role("button", name="记忆 2" if zh else "Memories 2", exact=True)
        expect(memories_button).to_be_visible()
        snap("profile", True)
        memories_button.tap()
        entries = page.locator(".memory-directory-entry")
        expect(entries).to_have_count(2)
        entries.filter(has_text=items[1][0]).tap()
        toggle = page.locator(".memory-bookmark-action button")
        toggle.tap()
        expect(toggle).to_have_attribute("aria-pressed", "true")
        snap("02-memory")
        page.get_by_role("dialog", name="回忆原文" if zh else "Original memory",
                         exact=True).locator("[data-context-close]").tap()
        expect(entries).to_have_count(2)
        snap("bookmark", True)
        page.reload()
        expect(page.locator(".today-choice")).to_contain_text("上次的书签" if zh else "Latest bookmark")
        snap("return", True)
        page.locator(".app-bottom-nav button").nth(2).tap()
        expect(page.locator(".atlas-root")).to_have_attribute("data-world", "tide")
        snap("03-discover")
        page.locator('.atlas-planet-target[tabindex="0"]').tap(position={"x": 85, "y": 55})
        expect(page.locator(".world-place")).to_have_attribute("data-panorama", "true", timeout=15000)
        page.get_by_role("button", name="黄昏" if zh else "Dusk", exact=True).tap()
        expect(page.locator(".visit-clock time")).to_have_text("18:00")
        page.wait_for_timeout(2600)
        snap("04-world")
    except Exception:
        if inspect:
            print("page errors", errors, page.locator("body").inner_text()[:360])
            page.screenshot(path=TEMP / "failure.png", scale="css", animations="disabled")
        raise
    finally:
        page.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--inspect", action="store_true", help="Save diagnostic previews under .tmp only")
    args = parser.parse_args()
    out = TEMP / "preview" if args.inspect else HERE
    assert (WEB / "index.html").is_file(), "See README for the isolated service build command"
    for locale in LOCALES:
        (out / locale).mkdir(parents=True, exist_ok=True)
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(Static, directory=str(WEB))) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch()
        try:
            brand(browser, out)
            for locale in LOCALES:
                capture(browser, f"http://127.0.0.1:{server.server_port}", locale, out, args.inspect)
        finally:
            browser.close()
            server.shutdown()


if __name__ == "__main__":
    main()
