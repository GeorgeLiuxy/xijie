"""Build local Play previews. Run from the repository root after the service web build.
No external destinations, device, credentials, user profile, model request or uploads.
Python drives Playwright's screenshot and PNG browser export APIs only.
"""
import argparse
import base64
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
LOCALES = ("en-US", "zh-CN")


class Static(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        if self.path == "/world-themes/current.json":
            self.path = "/world-themes/builtin.json"
        super().do_GET()


# The live UI is shown at its original aspect ratio, with a short title above.
SHOTS = {
    "chat": "01-chat.png",
    "world": "02-world.png",
    "bookmark": "03-memory.png",
    "letter": "04-letter.png",
    "moments": "05-moments.png",
    "dates": "06-dates.png",
    "discover": "07-discover.png",
}


def render(browser, out, raw):
    page = browser.new_page(viewport=dict(width=1080, height=1920), device_scale_factor=1)
    page.route("http*/**", lambda route: route.abort())
    page.goto((HERE / "feature.html").as_uri())
    page.evaluate("document.fonts.ready")
    # Local file URLs cannot be used as separate CSS masks in Chromium.
    mask = (REPO / 'frontend/src/auth/auth-launch-mask.svg').read_bytes()
    source = 'data:image/svg+xml;base64,' + base64.b64encode(mask).decode()
    page.add_style_tag(content='.wing{mask-image:url("' + source + '")}')
    icon = page.locator('.tile').screenshot()
    rgba = page.evaluate("""async data => {
        const picture = new Image();
        picture.src = data;
        await picture.decode();
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 512;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(picture, 0, 0);
        if (ctx.getImageData(180,215,1,1).data[0] < 150 ||
            ctx.getImageData(375,175,1,1).data[2] < 170) throw Error('Missing wing');
        return canvas.toDataURL('image/png').split(',')[1];
    }""", 'data:image/png;base64,' + base64.b64encode(icon).decode())
    (out / 'icon.png').write_bytes(base64.b64decode(rgba))
    for locale in LOCALES:
        page.locator(f'article[lang="{locale}"]').screenshot(path=out / locale / "feature.png")
        for key, filename in SHOTS.items():
            source = (raw / locale / (key + '.png')).as_uri()
            page.evaluate('args => window.frameShot(...args)', [locale, key, source])
            page.locator('#poster').screenshot(path=out / locale / filename, animations="disabled")
    page.close()


def capture(browser, origin, locale, out, inspect):
    zh = locale == "zh-CN"
    name = "阿澄" if zh else "Kai"
    options = dict(locale=locale, timezone_id="Asia/Singapore", is_mobile=True,
                            has_touch=True, reduced_motion="reduce", service_workers="block",
                            user_agent="Mozilla/5.0 (Linux; Android 16; wv) AppleWebKit/537.36 "
                                       "Chrome/143.0.0.0 Mobile Safari/537.36 ElynearMarket/global ElynearRelease/free-v1")
    errors = []

    def initialize(page):
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.set_default_timeout(8000)
        page.clock.set_fixed_time("2026-12-12T20:08:00+08:00")
        page.add_init_script("""{
            localStorage.setItem('elysium.v1', JSON.stringify({theme:'night'}))
            window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android',
                                  isPluginAvailable: () => false, Plugins: {} }
        }""")

    page = browser.new_page(**options, viewport=dict(width=360, height=640), device_scale_factor=3)
    initialize(page)
    account, session, world, pid, chat = [str(uuid4()) for _ in range(5)]
    stamp = "2026-12-12T12:08:00.000Z"
    person = dict(id=pid, worldId=world, displayName=name, relationship="朋友" if zh else "Friend",
                  story="我们常去河边散步。" if zh else "We often walked by the river.", version=1, createdAt="2024-12-19T12:08:00.000Z", birthMonthDay="12-26")
    # Fictional bilingual memories for the ferry story. No model or real chat.
    items = [("夹在歌谱里的船票", "翻开歌谱，才发现那张船票还在。背面是阿澄写的歌名。"),
             ("夜航", "最后一班渡船上，我唱歌给阿澄听。快靠岸时，汽笛盖住了最后一句。")] if zh else [
             ("A ticket in my music", "I found the ferry ticket in my sheet music. Kai wrote the song title on the back."),
             ("The last ferry", "I sang to Kai on the last ferry. Just before we docked, the horn drowned out the last line.")]
    memories = [dict(id=str(uuid4()), personId=pid, title=title, body=body, origin="manual",
                     version=1, confirmedAt=stamp) for title, body in items]
    memories[1]["confirmedAt"] = "2026-12-11T12:08:00.000Z"
    turns = (
        ("我进合唱团啦！", "那我能点歌了吗？"),
        ("想听哪首？", "渡船上那首。上次你刚唱到最后一句，汽笛就响了。")
    ) if zh else (
        ("I got into the choir!", "Can I put in a request?"),
        ("Which song?", "The one you sang on the ferry. The horn got the last line."))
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
    feed = []
    media = {}
    for cn,en,file,at in [
        ("又赶上了那班渡船。今天坐在老位子，试着把那首歌唱完了。","Same ferry, same seat. This time I sang all the way to the last line.","tide-sunset","2026-12-12T10:08:00.000Z"),
        ("明天合唱团就贴名单了。试了三次，还是紧张。","The choir list goes up tomorrow. Three auditions in, and I still have butterflies.","","2026-12-11T03:12:00.000Z"),
    ]:
        pics = []
        if file:
            data=(WEB / "world-themes/builtin" / (file + ".webp")).read_bytes()
            photoId=str(uuid4())
            media[photoId]=data
            pics=[dict(id=photoId, width=1774, height=887, mimeType="image/webp", byteSize=len(data), version=1)]
        feed.append(dict(id=str(uuid4()), kind="user", author=dict(kind="self"), body=cn if zh else en,
                    mediaIds=[p["id"] for p in pics], media=pics, reactionCount=0, commentCount=0,
                    reactedByMe=False, reactionPreview=[], commentPreview=[], createdAt=at, version=1))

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
        elif path == "/v1/feed":
            data = feed
        elif path.startswith("/v1/media/"):
            uid=path.split("/")[3]
            assert uid in media
            if path.endswith("/read-url"):
                data = dict(mode="authorized_stream", url=f"/v1/media/{uid}/content", expiresAt="2099-01-01T00:00:00Z",
                            authorizationVersion=1, readProof="synthetic." + "a"*43)
            elif path.endswith("/content"):
                return route.fulfill(content_type="image/webp", body=media[uid])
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
        snap("chat")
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
        snap("memory", True)
        page.get_by_role("dialog", name="回忆原文" if zh else "Original memory",
                         exact=True).locator("[data-context-close]").tap()
        expect(entries).to_have_count(2)
        snap("bookmark")
        session_state = page.context.storage_state()
        page.close()
        page = browser.new_page(**options, viewport={"width": 432, "height": 768},
                                device_scale_factor=2.5, storage_state=session_state)
        initialize(page)
        page.route("**/*", route_fixture)
        page.goto(origin)
        expect(page.locator(".today-choice")).to_contain_text("上次的书签" if zh else "Latest bookmark")
        snap("return", True)
        page.locator(".app-bottom-nav button").nth(2).tap()
        expect(page.locator(".atlas-root")).to_have_attribute("data-world", "tide")
        snap("discover")
        page.locator('.atlas-planet-target[tabindex="0"]').tap(position={"x": 85, "y": 55})
        expect(page.locator(".world-place")).to_have_attribute("data-panorama", "true", timeout=15000)
        page.get_by_role("button", name="黄昏" if zh else "Dusk", exact=True).tap()
        expect(page.locator(".visit-clock time")).to_have_text("18:00")
        page.wait_for_timeout(2600)
        snap("world")
        page.reload()
        expect(page.locator(".app-bottom-nav button").last).to_be_visible()
        page.locator(".app-bottom-nav button").nth(1).tap()
        expect(page.locator("article.moments-post")).to_have_count(2)
        expect(page.locator("article .moments-post-photo img")).to_be_visible()
        page.wait_for_function("document.querySelector('article .moments-post-photo img').naturalWidth > 0")
        snap("moments")
        page.locator(".app-bottom-nav button").last.tap()
        page.locator(".me-days").tap()
        dateRows=page.locator(".date-row")
        expect(dateRows).to_have_count(2)
        page.locator(".dates-header button").last.tap()
        label = "第一次一起看海" if zh else "Our first trip to the sea"
        page.locator(".day-fields input").fill(label)
        fields = page.locator(".day-fields select")
        fields.nth(1).select_option("12")
        fields.nth(2).select_option("12")
        page.locator(".day-fields .btn-dark").tap()
        expect(dateRows).to_have_count(3)
        expect(page.locator(".dates-cover")).to_contain_text(label)
        page.locator(".dates-preference [role=switch]").tap()
        expect(page.locator(".dates-preference [role=switch]")).to_have_attribute("aria-checked", "true")
        dateRows.filter(has_text=label).tap()
        expect(page.locator(".dates-cover")).to_contain_text(label)
        expect(page.locator(".dates-caption[role=status]")).to_have_count(0)
        snap("dates")
        page.locator(".dates-actions button").first.tap()
        letter = page.get_by_placeholder("写下想说的话…" if zh else "Write what you want to say…")
        expect(letter).to_be_visible()
        letter.fill("阿澄，这次我从最后一句唱起。\n\n那晚汽笛一响，我就笑得唱不下去了。你还跟着学了一声，吓得我差点把船票掉进海里。\n\n你猜怎么着？那张票还夹在我的歌谱里。" if zh else "Kai, this time I'll start with the last line.\n\nRemember how you copied the ferry horn? I laughed so hard I nearly dropped my ticket overboard.\n\nGuess what I found tucked inside my sheet music today.")
        letter.blur()
        reply = page.get_by_role("switch").filter(visible=True)
        expect(reply).to_have_count(1)
        if reply.get_attribute("aria-checked") == "true":
            reply.tap()
        expect(reply).to_have_attribute("aria-checked", "false")
        expect(page.locator(".letter-seal")).to_contain_text("只保存到信匣" if zh else "Save to letterbox only")
        assert letter.evaluate("e=>e.scrollHeight <= e.clientHeight + 1"), letter.evaluate("e=>[e.scrollHeight,e.clientHeight]")
        snap("letter")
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
    parser.add_argument("--compose", action="store_true", help="Reuse existing local UI captures")
    args = parser.parse_args()
    out = TEMP / "preview" if args.inspect else HERE
    raw = TEMP / "screens"
    TEMP.mkdir(parents=True, exist_ok=True)
    assert (WEB / "index.html").is_file(), "See README for the isolated service build command"
    for locale in LOCALES:
        (out / locale).mkdir(parents=True, exist_ok=True)
        (raw / locale).mkdir(parents=True, exist_ok=True)
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(Static, directory=str(WEB))) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch()
        try:
            if not args.compose:
                for locale in LOCALES:
                    capture(browser, f"http://127.0.0.1:{server.server_port}", locale, raw, args.inspect)
            render(browser, out, raw)
        finally:
            browser.close()
            server.shutdown()


if __name__ == "__main__":
    main()
