"""Synthetic mobile WebKit flows. The guest URL must serve Vite in service auth mode."""
from pathlib import Path
import json
import re
import sys
from playwright.sync_api import sync_playwright, expect

folder = Path(__file__).resolve().parent
name, mode, url = sys.argv[1:4]
output = folder / ("memory-" + name)
def save(label):
    page.screenshot(path=str(output) + "-" + label + ".png", animations="disabled", scale="css")
def button(label):
    return page.get_by_role("button", name=label, exact=True).last
def click(label):
    button(label).click()
def find(label):
    return page.get_by_role("textbox", name=label, exact=True)
def isolated():
    ctx = browser.new_context(**pw.devices["iPhone 13"], locale="zh-CN")
    if mode == "guest-fixture":
        # Exercise the working tree's actual service auth entry in the local preview.
        # Identity remains unavailable; all /v1/ traffic is satisfied inside this context.
        def service_mode(route):
            response = route.fetch()
            code, count = re.subn(r'("VITE_XIJIE_AUTH_MODE"\s*:\s*)"preview"',r'\1"service"',response.text())
            assert count == 1
            route.fulfill(response=response,body=code)
        ctx.route(re.compile(r'/src/(?:main|App)\.tsx(?:\?.*)?$'),service_mode)
        ctx.route(re.compile(r'/v1/'),lambda route: route.fulfill(status=503,json={"error":{"code":"DEPENDENCY_UNAVAILABLE"}}))
    return ctx
def run_chat():
    find("手机号").fill("13900001234")
    page.locator("button.auth-agreement").click()
    click("获取验证码")
    page.locator("input").first.fill("123456")
    click("寻找 TA")
    click("称呼")
    page.get_by_role("textbox").first.fill("阿禾")
    click("完成")
    click("故事")
    page.get_by_role("textbox").fill("每周去花市")
    click("完成")
    click("开始寻找")
    click("跳过动画")
    click("很像 TA")
    click("挚友")
    click("加入联系人")
    words = "窗台的薄荷长出新叶了。"
    find("说点什么").fill(words)
    click("发送")
    mine = page.locator('button[data-direction="outgoing"]').filter(has_text=words)
    mine.click()
    expect(button("珍藏原话")).to_be_visible()
    save("menu")
    click("珍藏原话")
    click("查看这篇")
    article = page.locator(".memory-reader-content")
    def check_article():
        expect(article.locator(".memory-reader-original")).to_have_text(words)
        expect(article).to_contain_text("阿禾 · 我发的消息")
        assert article.inner_text().count(words) == 1
        assert re.search(r'\d{4}', article.inner_text()), article.inner_text()
        return article.inner_text()
    log["from_message"] = check_article()
    save("reader")
    click("关闭")
    mine.click()
    click("珍藏原话")
    click("查看这篇")
    assert check_article() == log["from_message"]
    click("关闭")
    click("返回")
    click("星图")
    click("全部世界")
    search = page.get_by_role("searchbox").last
    search.fill(words)
    read = page.get_by_role("button", name=re.compile("读原文"))
    expect(read).to_have_count(1)
    log["found_after_repeat"] = read.count()
    read.click()
    log["from_atlas"] = check_article()
    click("关闭")
    expect(search).to_have_value(words)
    save("search")

def open_guest(target):
    target.get_by_role("button",name=re.compile(r"^(本机体验|先在本机写一段回忆)$")).click()

def run_guest():
    open_guest(page)
    first = find("称呼")
    story = find("一段故事")
    first.fill("阿禾")
    story.fill("每周一起去花市")
    save("draft")
    page.get_by_role("dialog",name="本机体验").get_by_role("button",name="返回登录").first.click()
    open_guest(page)
    assert (first.input_value(), story.input_value()) == ("阿禾", "每周一起去花市")
    log["reopened"] = [first.input_value(), story.input_value()]
    page.go_back()
    expect(page.get_by_role("dialog",name="本机体验")).to_have_count(0)
    open_guest(page)
    assert (first.input_value(), story.input_value()) == ("阿禾", "每周一起去花市")
    save("return")
    log["browser_back"] = [first.input_value(), story.input_value()]
    page.reload()
    open_guest(page)
    expect(first).to_have_value("")
    expect(story).to_have_value("")
    log["explicitly_unsaved_reload"] = [first.input_value(), story.input_value()]
    first.fill("阿禾")
    story.fill("每周一起去花市")
    click("在本机保存人物")
    expect(page.locator("article").get_by_text("每周一起去花市", exact=True)).to_be_visible()
    title, body = find("回忆标题"), find("回忆原文")
    title.fill("小薄荷")
    body.fill("冷天也长出了新叶。")
    page.get_by_role("dialog",name="本机体验").get_by_role("button",name="返回登录").first.click()
    open_guest(page)
    expect(title).to_have_value("小薄荷")
    expect(body).to_have_value("冷天也长出了新叶。")
    click("在本机珍藏")
    expect(page.locator("article").get_by_text("冷天也长出了新叶。", exact=True)).to_be_visible()
    page.reload()
    open_guest(page)
    expect(page.locator("article").get_by_text("冷天也长出了新叶。", exact=True)).to_be_visible()
    expect(page.locator("article").get_by_text("每周一起去花市", exact=True)).to_be_visible()
    log["explicit_save_reload"] = True
    save("saved")
    # Simulate unavailable IndexedDB in another isolated guest session.
    restricted = isolated()
    restricted.add_init_script("Object.defineProperty(window,'indexedDB',{get(){throw new DOMException('Unavailable','SecurityError')}})")
    denied = restricted.new_page()
    denied.goto(url)
    open_guest(denied)
    error = denied.get_by_role("dialog",name="本机体验").get_by_role("alert")
    expect(error).to_have_text("暂时无法读取本机内容。")
    assert denied.get_by_role("button",name="在本机保存人物",exact=True).count() == 0
    log["storage_unavailable"] = error.inner_text()
    restricted.close()
    quota = isolated()
    quota.add_init_script("""window.__testQuotaFull = true;
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function(...args) {
          if (window.__testQuotaFull && this.transaction.db.name === 'xijie-device-guest-journey')
            throw new DOMException('Storage full', 'QuotaExceededError');
          return put.apply(this,args);
        }""")
    retry = quota.new_page()
    retry.goto(url)
    open_guest(retry)
    dialog = retry.get_by_role("dialog",name="本机体验")
    dialog.get_by_role("textbox",name="称呼",exact=True).fill("阿禾")
    draft = dialog.get_by_role("textbox",name="一段故事")
    draft.fill("这段故事要留在这里")
    persist = dialog.get_by_role("button",name="在本机保存人物")
    persist.click()
    expect(dialog.get_by_role("status")).to_have_text("没能保存，请保留页面并重试。")
    expect(draft).to_have_value("这段故事要留在这里")
    retry.screenshot(path=str(output) + "-failed-write.png",scale="css",animations="disabled")
    retry.evaluate("window.__testQuotaFull = false")
    persist.click()
    expect(dialog.locator("article").get_by_text("这段故事要留在这里",exact=True)).to_be_visible()
    log["same_form_retry_after_quota_failure"] = True
    quota.close()

log = {"date": "2026-11-30", "tree": name, "mode": mode, "url": url, "errors": []}
with sync_playwright() as pw:
    browser = pw.webkit.launch()
    context = isolated()
    page = context.new_page()
    page.set_default_timeout(12000)
    page.on("pageerror", lambda error: log["errors"].append(str(error)))
    try:
        log.update(engine=browser.version, viewport=page.viewport_size)
        page.goto(url)
        (run_chat if mode == "chat" else run_guest)()
        log["passed"] = True
    except Exception as error:
        log.update(passed=False, failure=str(error), screen=page.locator("body").inner_text())
        raise
    finally:
        Path(str(output) + ".json").write_text(json.dumps(log,ensure_ascii=False,indent=2),encoding="utf-8")
        browser.close()
