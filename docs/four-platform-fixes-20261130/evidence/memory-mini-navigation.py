"""Mobile WebKit against the actual /mini/records UI with isolated synthetic sessions."""
from pathlib import Path
from uuid import uuid4
import json, re, sys
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright, expect, Error as PlaywrightError
target = "http://127.0.0.1:5459"
out = Path(__file__).resolve().parent
run = ("-" + sys.argv[1]) if len(sys.argv)>1 else ""
result = {"scope":"Candidate mobile WebKit. Identity/feed are synthetic isolated browser responses; no business accounts or changes.", "checks":{}}
with sync_playwright() as pw:
    b = pw.webkit.launch()
    c = b.new_context(**pw.devices["iPhone 13"],locale="zh-CN")
    page = c.new_page()
    current = [str(uuid4()),str(uuid4()),"合成账号一"]
    offline = False
    def api(route):
        path = urlparse(route.request.url).path
        if offline:
            return route.fulfill(status=503,json={"error":{"code":"UNAVAILABLE"}})
        if path.endswith("/sessions/current"): data={"id":current[1],"accountId":current[0],"expiresAt":"2030-01-01T00:00:00Z"}
        elif path.endswith("/accounts/me"): data={"id":current[0],"displayName":current[2]}
        elif path == "/v1/feed": return route.fulfill(json={"data":[],"meta":{"nextCursor":None}})
        else: return route.fulfill(status=503,json={"error":{"code":"UNAVAILABLE"}})
        route.fulfill(json={"data":data})
    c.route(re.compile("/v1/"),api)
    c.route("**/synthetic-launcher",lambda r:r.fulfill(content_type="text/html; charset=utf-8",body="<meta charset='utf-8'><a href='/mini/records'>打开账号手记</a>"))
    page.goto(target+"/synthetic-launcher")
    page.get_by_role("link").click()
    field=page.get_by_role("textbox",name="写一条记录")
    words="仅写在当前页的合成原话。"
    field.tap()
    field.fill(words)
    # Resume under a transient identity outage: original account should recover its own unsaved words.
    offline=True
    page.evaluate("window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))")
    expect(page.get_by_role("alert").filter(has_text="暂时无法连接")).to_be_visible()
    expect(field).to_have_count(0)
    offline=False
    page.get_by_role("button",name="重新连接").click()
    expect(field).to_have_value(words)
    result["checks"]["failed_revalidation_hides_text_and_recovers_same_session"]=True
    current[:] = [str(uuid4()),str(uuid4()),"合成账号二"]
    page.evaluate("window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))")
    expect(page.get_by_text("合成账号二",exact=True)).to_be_visible()
    expect(field).to_have_value("")
    result["checks"]["new_verified_session_sees_none_of_previous_draft"]=True
    field.tap()
    field.fill(words)
    page.screenshot(path=out/("memory-mini-before-leave"+run+".png"),scale="css",animations="disabled")
    dialogs=[]
    def dismiss(dialog):
        dialogs.append(dialog.type)
        dialog.dismiss()
    page.on("dialog",dismiss)
    try:
        page.go_back(timeout=3500,wait_until="commit")
    except PlaywrightError as error:
        if not dialogs: raise
    result["checks"]["back_destination"]=urlparse(page.url).path
    result["checks"]["dialogs_on_back"]=dialogs
    if page.get_by_role("link").is_visible():
        page.get_by_role("link").click()
    expect(field).to_be_visible()
    result["checks"]["text_after_back_then_reopen"]=field.input_value()
    page.screenshot(path=out/("memory-mini-after-leave"+run+".png"),scale="css",animations="disabled")
    if run:
        page.remove_listener("dialog",dismiss)
        (out/("memory-mini-navigation"+run+".json")).write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding="utf8")
        # Start from a fresh tab so canceling WebKit's beforeunload on the first tab
        # cannot keep its navigation pending while we exercise the keep/discard flows.
        page = c.new_page()
        page.set_default_timeout(7500)
        page.goto(target+"/synthetic-launcher")
        page.get_by_role("link").click()
        field=page.get_by_role("textbox",name="写一条记录")
        # The user explicitly chooses to retain the draft in this account session.
        field.fill(words)
        keep = page.get_by_role("button",name="在此窗口保留草稿")
        discard = page.get_by_role("button",name="放弃草稿")
        stored = lambda: page.evaluate("sessionStorage.getItem('xijie.mini.private-record.window-draft.v1')")
        assert stored() is None
        keep.click()
        expect(page.get_by_text("草稿已保留在此窗口，刷新后仍可继续。")).to_be_visible()
        assert words in stored()
        page.screenshot(path=out/("memory-mini-explicit-draft"+run+".png"),scale="css",animations="disabled")
        page.go_back()
        expect(page.get_by_role("link")).to_be_visible()
        page.get_by_role("link").click()
        expect(field).to_have_value(words)
        result["checks"]["explicit_retain_back_and_reopen"]=True
        page.reload()
        expect(field).to_have_value(words)
        result["checks"]["explicit_retain_reload"]=True
        page.once("dialog",lambda d:d.dismiss())
        discard.click()
        expect(field).to_have_value(words)
        assert words in stored()
        page.once("dialog",lambda d:d.accept())
        discard.click()
        expect(field).to_have_value("")
        assert stored() is None
        page.reload()
        expect(field).to_have_value("")
        result["checks"]["discard_cancel_confirm_refresh"]=True
        field.fill(words)
        keep.click()
        expect(page.get_by_text("草稿已保留在此窗口，刷新后仍可继续。")).to_be_visible()
        current[:] = [str(uuid4()),str(uuid4()),"合成账号三"]
        page.evaluate("window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))")
        expect(page.get_by_text("合成账号三",exact=True)).to_be_visible()
        expect(field).to_have_value("")
        assert stored() is None
        result["checks"]["retained_draft_removed_and_invisible_after_identity_change"]=True
    result["engine"]=b.version
    (out/("memory-mini-navigation"+run+".json")).write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding="utf8")
    b.close()
