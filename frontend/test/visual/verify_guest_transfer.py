"""Check guest ownership in real IndexedDB and the login handoff in a service build.

Run python frontend/test/visual/verify_guest_transfer.py dist. No remote access.
"""
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from subprocess import check_output
from threading import Thread
from urllib.parse import urlsplit
from uuid import uuid4
import sys

from playwright.sync_api import expect, sync_playwright
from verify_world import StaticApp


def verify(browser, origin):
    page = browser.new_page(locale="zh-CN", viewport={"width": 390, "height": 844}, reduced_motion="reduce")
    page.set_default_timeout(6500)
    source = Path(__file__).resolve().parents[2] / "src/guestJournal.ts"
    module = check_output(["node", "-e",
        "process.stdout.write(require('node:module').stripTypeScriptTypes(require('node:fs').readFileSync(process.argv[1],'utf8')))",
        str(source)])
    account, session = str(uuid4()), str(uuid4())
    login, available = False, False
    writes, errors = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))

    def route_handler(route):
        nonlocal login
        req = route.request
        path = urlsplit(req.url).path
        if not req.url.startswith(origin + "/"):
            return route.abort()
        if path == "/journal.js":
            return route.fulfill(content_type="text/javascript", body=module)
        if not path.startswith("/v1/"):
            return route.continue_()
        if path == "/v1/operations/resolve":
            # Production builds resolve the home slot via an anonymous POST.
            # The request must not contain any draft, session, or account data.
            assert req.method == "POST"
            assert req.post_data_json == {"platform": "web", "locale": "zh", "slot": "home.recommendation", "webRevision": "home-1"}
            assert "cookie" not in req.all_headers()
            return route.fulfill(json={"campaign": None})
        if req.method != "GET":
            writes.append(path)
        if path == "/v1/auth/providers":
            return route.fulfill(json={"data": [], "meta": {"loginPolicy": {
                "revision": 1, "channels": ["account", "guest"], "preferred": "account",
                "registration": "open", "maintenance": False, "resetEnabled": False}}})
        if path == "/v1/auth/password-policy":
            data = {"enabled": False, "smsEnabled": False, "resetEnabled": False, "policy": {
                "minimumLength": 8, "maximumLength": 256, "minimumCharacterTypes": 1, "asciiOnly": True,
                "rejectsPwned": True, "rejectsRepetition": True, "rejectsUserInfo": True}}
        elif path == "/v1/auth/account/login":
            login = True
            data = {"status": "verified"}
        elif path == "/v1/sessions/current":
            if not login:
                return route.fulfill(status=401, json={"error": {"code": "UNAUTHENTICATED"}})
            data = {"accountId": account, "id": session, "expiresAt": "2099-12-10T12:00:00Z"}
        elif path == "/v1/accounts/me":
            data = {"id": account, "displayName": "Ari", "capabilities": {"privateStoryDrafts": available}}
        elif path in ("/v1/persons", "/v1/worlds"):
            data = []
        else:
            return route.fulfill(status=503, json={"error": {"code": "UNAVAILABLE"}})
        route.fulfill(json={"data": data})

    page.route("**/*", route_handler)
    page.goto(origin)
    get = page.locator
    text = lambda label: page.get_by_text(label, exact=True)
    get(".auth-guest-links button").click()
    get(".auth-guest-options button").last.click()
    name = get(".auth-guest input").first
    expect(name).to_be_visible()
    top = name.bounding_box()["y"]
    name.fill("云")
    assert abs(name.bounding_box()["y"] - top) < 1, "First keystroke moved the guest form"
    get(".auth-guest textarea").first.fill("留在本机的故事")
    get(".auth-guest header button").click()
    text("返回编辑").click()
    expect(get(".auth-guest textarea").first).to_have_value("留在本机的故事")
    get(".auth-guest form button[type=submit]").first.click()
    text("登录后选择带入").click()
    get(".auth-account-start").click()
    get(".auth-account-form [name=identifier]").fill("user_demo")
    get(".auth-account-form [autocomplete=current-password]").fill("correct-test-only")
    get(".auth-account-form .auth-agreement").click()
    get(".auth-account-form [type=submit]").click()
    expect(text("要带入本机草稿吗？")).to_be_visible()
    expect(text("留在本机的故事")).to_have_count(0)
    text("暂时留在本机").click()
    text("找回访客时写的回忆").click()
    expect(text("留在本机的故事")).to_be_visible()
    expect(text("带入「寻找 TA」")).to_be_disabled()
    assert writes == ["/v1/auth/account/login"], writes
    available = True
    page.reload()
    text("找回访客时写的回忆").click()
    expect(text("带入「寻找 TA」")).to_be_enabled()
    # An unsignalled write from another context must never be claimed on the
    # strength of a stale preview. Exercise two concurrent claims as well.
    page.evaluate("""async () => {
      const j=await import('/journal.js')
      const g=await j.readGuestJournal()
      if(g.owner || g.story!=='留在本机的故事') throw Error('dismissal changed draft')
      const db=await j.openDeviceJournal()
      const tx=db.transaction('journal','readwrite')
      tx.objectStore('journal').put({...g,original:{id:crypto.randomUUID(),title:'更新',body:'原文'}},'current')
      await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=reject})
      db.close()
    }""")
    text("带入「寻找 TA」").click()
    expect(page.get_by_text("本机草稿已变化",exact=False)).to_be_visible()
    page.evaluate("""async () => {
      const j=await import('/journal.js'), id=()=>crypto.randomUUID()
      const g=await j.readGuestJournal(), a=id(), b=id(), p=id(), ok=()=>true
      const assert=(v,key)=>{if(!v) throw Error(key)}
      const fails=async work=>{try{await work()}catch{return}throw Error('accepted invalid transition')}
      assert(!g.owner,'stale claim')
      await fails(()=>j.beginGuestTransfer(g,a,p,()=>false))
      await fails(()=>j.acceptGuestPerson(g,a,()=>false))
      const race=await Promise.allSettled([a,b].map(x=>j.beginGuestTransfer(g,x,p,ok)))
      assert(race.filter(r=>r.status==='fulfilled').length===1,'double claim')
      const claimed=await j.readGuestJournal(), owner=claimed.owner
      const other=owner===a?b:a
      assert(claimed.original.body==='原文' && claimed.transfer.personId===p,'lost original')
      await fails(()=>j.completeGuestTransfer(g.guestId,other,p,id()))
      await fails(()=>j.completeGuestTransfer(g.guestId,owner,id(),id()))
      await fails(()=>j.beginGuestTransfer(claimed,owner,id(),ok))
      const retry=await j.beginGuestTransfer(claimed,owner,p,ok)
      assert(retry.original.id===g.original.id,'retry changed key')
      const receipt=id()
      await j.completeGuestTransfer(g.guestId,owner,p,receipt)
      const done=await j.readGuestJournal()
      assert(!done.original && done.transfer.memoryId===receipt && done.story===g.story,'invalid receipt')
      const person=await j.prepareGuestPersonDraft(g.guestId,owner,{story:g.story}), draft=id()
      await j.recordGuestPersonDraft(g.guestId,owner,person.personDraft.key,draft)
      await j.completeGuestPerson(g.guestId,owner,id())
      assert(!!await j.readGuestJournal(),'unverified person removed')
      await j.completeGuestPerson(g.guestId,owner,draft)
      assert(!await j.readGuestJournal(),'completed slot blocked')
      await j.saveGuestPerson('新草稿','新故事')
      assert((await j.readGuestJournal()).story==='新故事','new draft failed')
    }""")
    assert not errors, errors
    page.close()


if __name__ == "__main__":
    root = Path(sys.argv[1]).resolve()
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(StaticApp, directory=str(root))) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch()
        try:
            verify(browser, f"http://127.0.0.1:{server.server_port}")
            print("PASS unsaved edits, login prompt, decline, permission, concurrent claims, recovery and receipt checks")
        finally:
            browser.close()
            server.shutdown()
