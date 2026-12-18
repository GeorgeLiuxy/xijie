"""Run against the service-mode UI with its identity proxy deliberately unreachable."""
from pathlib import Path
import json
from playwright.sync_api import sync_playwright, expect

d = Path(__file__).resolve().parent
with sync_playwright() as pw:
    browser = pw.webkit.launch()
    ctx = browser.new_context(**pw.devices["iPhone 13"], locale="zh-CN")
    p = ctx.new_page()
    p.set_default_timeout(6000)
    responses = []
    p.on("response", lambda r: responses.append([r.url.split("?")[0], r.status]) if "/v1/" in r.url else None)
    def click(s): p.get_by_role("button", name=s, exact=True).last.click()
    def shot(name): p.screenshot(path=d / ("guest-" + name + ".png"), scale="css", animations="disabled")
    def run():
        p.goto("http://127.0.0.1:5442")
        expect(p.get_by_text("账号服务暂时不可用，请稍后重试。")).to_be_visible()
        click("重试")
        click("本机体验")
        name = p.get_by_role("textbox",name="称呼")
        story = p.get_by_role("textbox",name="一段故事")
        name.fill("阿禾")
        story.fill("每周一起去花市")
        shot("unsaved")
        click("返回登录")
        click("本机体验")
        result["values_after_back"] = [name.input_value(),story.input_value()]
        shot("back")
        name.fill("阿禾")
        story.fill("每周一起去花市")
        click("在本机保存人物")
        expect(p.get_by_text("每周一起去花市",exact=True)).to_be_visible()
        result["accessible_fields"] = p.get_by_role("textbox").evaluate_all("es=>es.map(e=>e.getAttribute('aria-label')||e.placeholder)")
        p.get_by_role("textbox",name="回忆标题").fill("花市")
        p.get_by_role("textbox",name="回忆原文").fill("买了两盆薄荷")
        click("在本机珍藏")
        expect(p.get_by_text("买了两盆薄荷",exact=True)).to_be_visible()
        p.reload()
        click("本机体验")
        expect(p.get_by_text("买了两盆薄荷",exact=True)).to_be_visible()
        expect(p.get_by_text("每周一起去花市",exact=True)).to_be_visible()
        shot("saved-reload")
        result["saved_person_and_original_after_reload"] = True
    result = {"engine":browser.version,"date":"2026-11-30","http":responses}
    try: run()
    except Exception as error:
        result["stop"] = str(error)
        result["screen"] = p.locator("body").inner_text()
        shot("stop")
    (d/"guest-results.json").write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding="utf-8")
    browser.close()
    if "stop" in result: raise SystemExit(1)
