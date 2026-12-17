"""Run against a service build: python frontend/test/visual/verify_first_signin.py dist [screenshots].

Use real Chromium and the account login screen. All API calls stay in this fixture.
"""
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit
from uuid import UUID, uuid4
import sys

from playwright.sync_api import expect, sync_playwright
from verify_world import StaticApp


PURPOSES = ["privacy_notice", "private_story_storage", "ai_text_processing", "production_model_execution"]
CONSENTS = "/v1/accounts/me/consents"


def verify(browser, origin, choice, shots, fault=None):
    english = choice == "storage"
    animated = choice == "skip" or fault == "account-mismatch"
    page = browser.new_page(locale="en-US" if english else "zh-CN", is_mobile=True, has_touch=True,
                            viewport={"width": 320, "height": 568} if english else {"width": 390, "height": 844},
                            reduced_motion="no-preference" if animated else "reduce")
    page.set_default_timeout(7000)
    account, session = str(uuid4()), str(uuid4())
    policies = {p: str(uuid4()) for p in PURPOSES}
    writes, errors, lookups, keys = [], [], [], set()
    decisions = {p: "acknowledge" if p == PURPOSES[0] else "grant" for p in PURPOSES} if choice == "returning" else {}
    logged_in = False
    proofs, account_reads, waiting = [], [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    # Pause just the opening iris. This lets real touch input hit the overlay
    # deterministically, even on a machine slower than the animation itself.
    page.add_init_script("""{
      const animate = Element.prototype.animate;
      Element.prototype.animate = function(frames, options) {
        const effect = animate.call(this, frames, options);
        if (frames[0]?.clipPath?.startsWith('circle(0px at 50% 44%)')) {
          window.iris = effect;
          effect.pause();
        }
        return effect;
      };
    }""")

    def metadata():
        versions = {p: int(p in decisions) for p in PURPOSES}

        def authority(p):
            return {"allowed": decisions.get(p) == "grant", "authorizationVersion": versions[p]}

        return {"currentAuthorizationVersions": versions, "currentDecisions": decisions,
                "storyStorage": {**authority(PURPOSES[1]), "privateFeedAllowed": PURPOSES[1] in decisions},
                "aiTextProcessing": {**authority(PURPOSES[2]), "allowed": False},
                "directTextProcessing": authority(PURPOSES[2]), "directChatModelAvailable": choice != "unavailable",
                "requiresProductionModelConsent": True, "productionModelExecution": authority(PURPOSES[3])}

    def handle(route):
        nonlocal logged_in
        req, path = route.request, urlsplit(route.request.url).path
        if not req.url.startswith(origin + "/"):
            return route.abort()
        if not path.startswith("/v1/"):
            return route.continue_()
        if path == "/v1/auth/providers":
            return route.fulfill(json={"data": [], "meta": {"loginPolicy": {
                "revision": 1, "channels": ["account", "guest"], "preferred": "account",
                "registration": "open", "maintenance": False, "resetEnabled": False}}})
        if path == "/v1/auth/account/login":
            proofs.append(req.headers["idempotency-key"])
            logged_in = True
            data = {"status": "verified"}
        elif path == "/v1/sessions/current":
            if not logged_in:
                return route.fulfill(status=401, json={"error": {"code": "UNAUTHENTICATED"}})
            data = {"accountId": account, "id": session, "expiresAt": "2099-12-10T12:00:00Z"}
        elif path == "/v1/accounts/me":
            assert req.headers.get("x-xijie-expected-session") == session
            account_reads.append(req.url)
            if fault and len(account_reads) == 1:
                waiting.append(route)
                return
            data = {"id": account, "displayName": "Ari", "capabilities": {"privateStoryDrafts": True}}
        elif path in ("/v1/persons", "/v1/worlds", "/v1/conversations"):
            data = []
        elif path == CONSENTS:
            assert logged_in and req.headers.get("x-xijie-expected-session") == session
            if req.method == "GET":
                lookups.append(req.url)
                return route.fulfill(json={"data": [{"id": str(uuid4())}] if decisions else [], "meta": metadata()})
            assert req.method == "POST"
            key = UUID(req.headers["idempotency-key"])
            assert key not in keys
            keys.add(key)
            body = req.post_data_json
            purpose = body["purpose"]
            assert purpose not in decisions and body["expectedAuthorizationVersion"] == 0
            assert body["policyId"] == policies[purpose] and body["version"] == 1
            assert body["decision"] == ("acknowledge" if purpose == PURPOSES[0] else "grant")
            assert body.get("grantScope") == ("direct_chat" if purpose == PURPOSES[2] else None)
            decisions[purpose] = body["decision"]
            writes.append(purpose)
            data = {**body, "id": str(uuid4()), "authorizationVersion": 1}
        elif path == "/v1/policies/current":
            locale = "en" if english else "zh-CN"
            data = [{"kind": p, "id": uid, "version": 1, "documentUrl": f"/v1/policies/{uid}/1?locale={locale}"}
                    for p, uid in policies.items()]
        elif path.startswith("/v1/policies/"):
            purpose = next(p for p, uid in policies.items() if path == f"/v1/policies/{uid}/1")
            return route.fulfill(content_type="text/plain", body=f"Fixture terms for {purpose}")
        elif path == "/v1/operations/resolve":
            return route.fulfill(json={"campaign": None})
        else:
            return route.fulfill(status=503, json={"error": {"code": "UNAVAILABLE"}})
        route.fulfill(json={"data": data})

    page.route("**/*", handle)
    page.goto(origin)
    get = page.locator
    get(".auth-account-start").click()
    get(".auth-account-form [name=identifier]").fill("user_demo")
    get(".auth-account-form [autocomplete=current-password]").fill("correct-test-only")
    get(".auth-account-form .auth-agreement").click()
    submit = get(".auth-account-form [type=submit]")
    confirm = submit
    if fault:
        with page.expect_request(origin + "/v1/accounts/me"):
            submit.tap()
        expect(get("[inert] .auth-account-form")).to_have_count(1)
        assert not lookups
        expect(get(".meet-cta, .app-bottom-nav")).to_have_count(0)
        page.evaluate("history.back()")
        page.keyboard.press("Enter")
        box = submit.bounding_box()
        page.touchscreen.tap(box["x"] + 8, box["y"] + 8)
        assert len(proofs) == len(waiting) == 1
        expect(get("[inert] .auth-account-form")).to_have_count(1)
        if fault == "account-mismatch":
            waiting[0].fulfill(json={"data": {"id": str(uuid4()), "displayName": "Wrong owner"}})
        elif fault == "outage":
            waiting[0].fulfill(status=503, json={"error": {"code": "UNAVAILABLE"}})
        else:
            waiting[0].fulfill(status=401, json={"error": {"code": "UNAUTHENTICATED"}})
        if fault != "expired":
            expect(get(".auth-feedback").first).to_contain_text("无法确认登录状态")
            confirm = page.get_by_role("button", name="重试", exact=True)
            expect(confirm).to_be_enabled()
        else:
            expect(get(".auth-feedback").first).to_contain_text("登录已失效")
        expect(get(".meet-cta, .app-bottom-nav")).to_have_count(0)
        assert not lookups and not writes
        if fault == "expired":
            expect(get(".auth-account-form [name=identifier]")).to_have_value("user_demo")
            expect(get(".auth-account-form [autocomplete=current-password]")).to_have_value("")
            page.evaluate("history.back()")
            expect(get(".auth-account-start")).to_be_visible()
            get(".auth-account-start").tap()
            get(".auth-account-form [name=identifier]").fill("user_demo")
            get(".auth-account-form [autocomplete=current-password]").fill("correct-test-only")
    with page.expect_response(lambda r: r.url == origin + CONSENTS + "?limit=1"):
        confirm.tap()
    assert len(proofs) == len(set(proofs)) == (2 if fault == "expired" else 1)
    if animated:
        page.wait_for_function("!!window.iris")
        expect(get("[inert] .meet-cta").first).to_be_attached()
        expect(get(".app-bottom-nav")).to_have_count(0)
        assert page.evaluate("iris.effect.getComputedTiming().endTime") <= 300
        page.touchscreen.tap(190, 440)
        page.keyboard.press("Enter")
        expect(get(".seek-console-start")).to_have_count(0)
        page.evaluate("iris.play()")
    else:
        assert not page.evaluate("!!window.iris")
    welcome = get(".me-privacy-statement")
    if choice == "returning":
        expect(get(".meet-cta").first).to_be_visible()
        page.wait_for_load_state("networkidle")
        expect(welcome).to_have_count(0)
    else:
        primary = welcome.locator(".me-primary")
        expect(primary).to_be_enabled()
        expect(primary).to_have_text("同意保存文字" if choice == "unavailable" else
                                     "Save text and enable AI replies" if english else "同意保存文字并开启 AI 回复")
        expect(welcome.locator(".me-secondary")).to_have_count(0 if choice == "unavailable" else 1)
        if choice == "unavailable":
            expect(welcome).to_contain_text("保存文字不会开启 AI 回复")
        expect(page.get_by_text("Explore first" if english else "先逛逛", exact=True)).to_be_visible()
        assert not welcome.evaluate("(el) => el.scrollWidth > el.clientWidth + 1")
        if shots:
            shots.mkdir(exist_ok=True, parents=True)
            page.screenshot(path=str(shots / f"first-signin-{choice}.png"))
        details = welcome.locator("summary")
        details.click()
        terms = welcome.locator(".me-privacy-document-part")
        expected = PURPOSES[:2] if choice == "unavailable" else PURPOSES
        expect(terms).to_have_count(len(expected))
        for index, purpose in enumerate(expected):
            expect(terms.nth(index)).to_contain_text(f"Fixture terms for {purpose}")
        details.click()
        assert not writes, writes
        if choice == "skip":
            page.get_by_role("button", name="先逛逛", exact=True).click()
        elif choice == "storage":
            welcome.get_by_role("button", name="Save text only", exact=True).click()
        else:
            primary.click()
        expect(welcome).to_have_count(0)
        expect(get(".meet-cta").first).to_be_visible()
    # Both input orders stay local until the user decides to preview.
    if choice in ("chat", "storage"):
        get(".meet-cta").first.tap()
        start = get(".seek-console-start")
        expect(start).to_have_text("What do you call them?" if english else "怎么称呼 TA？")
        done = page.get_by_role("button", name="Done" if english else "完成", exact=True)
        if english:
            page.get_by_role("button", name="Stories", exact=True).tap()
            get("[role=dialog] textarea").fill("We planted a tree.")
            done.tap()
            expect(start).to_have_text("What do you call them?")
        start.tap()
        get("[role=dialog] input").first.fill("Ari" if english else "小雨")
        done.tap()
        if not english:
            expect(start).to_have_text("写一句回忆")
            start.tap()
            get("[role=dialog] textarea").fill("还记得窗台那盆花。")
            done.tap()
        expect(start).to_have_text("Meet them" if english else "去见 TA")
        assert start.evaluate("el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight")
    expected = PURPOSES if choice == "chat" else PURPOSES[:2] if choice in ("storage", "unavailable") else []
    assert writes == expected, (choice, writes)
    assert lookups and not errors, (lookups, errors)
    if fault == "account-mismatch":
        page.reload()
        page.wait_for_function("!!window.iris")
        assert page.evaluate("iris.effect.getComputedTiming().endTime") <= 350
        expect(get(".app-bottom-nav")).to_have_count(0)
        page.evaluate("iris.cancel()")
        expect(get(".app-bottom-nav")).to_be_visible()
        assert len(proofs) == 1 and not errors, (proofs, errors)
    page.close()
    print("PASS", choice, fault or "", writes)


if __name__ == "__main__":
    root = Path(sys.argv[1]).resolve()
    shots = Path(sys.argv[2]).resolve() if len(sys.argv) > 2 else None
    assert (root / "index.html").is_file()
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(StaticApp, directory=str(root))) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch()
        try:
            for scenario in ("chat", "storage", "unavailable", "skip", "returning"):
                verify(browser, f"http://127.0.0.1:{server.server_port}", scenario, shots)
            for fault in ("expired", "account-mismatch", "outage"):
                verify(browser, f"http://127.0.0.1:{server.server_port}", "returning", None, fault)
        finally:
            browser.close()
            server.shutdown()
