"""Repeatable UI walk-through. Start the local Vite demo before running this file."""
from pathlib import Path
from time import perf_counter
from io import BytesIO
import json
import re
import sys
import os
from PIL import Image
from playwright.sync_api import sync_playwright, expect

out = Path(__file__).resolve().parent
base = os.environ.get("AUDIT_URL", "http://127.0.0.1:5437")
prefix = os.environ.get("AUDIT_PREFIX", "wk")
results = {"date": "2026-11-30", "url": base, "mode": "local demo, no real SMS or model", "phases": [], "errors": []}
def save():
    (out / (prefix + "-results.json")).write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
def capture(name):
    page.screenshot(path=out / (prefix + "-" + name + ".png"), animations="disabled", scale="css")
def seen(label):
    return page.get_by_text(label, exact=True).last
def b(label):
    return page.get_by_role("button", name=label, exact=True).last
def hit(label):
    b(label).click()
def after(name):
    results["phases"].append({"finished": name, "screen": page.locator("body").inner_text()[:1400]})
    save()

with sync_playwright() as pw:
    browser = pw.webkit.launch()
    ctx = browser.new_context(**pw.devices["iPhone 13"], locale="zh-CN")
    page = ctx.new_page()
    page.set_default_timeout(6500)
    results.update(engine=browser.version, device="desktop WebKit, iPhone 13 viewport", viewport=page.viewport_size)
    page.on("pageerror", lambda error: results["errors"].append(str(error)))
    try:
        start = perf_counter()
        page.goto(base, wait_until="domcontentloaded")
        p = page.get_by_role("textbox", name="手机号")
        expect(p).to_be_visible()
        results["nav_to_phone_ms"] = round((perf_counter() - start) * 1000)
        capture("entry")
        page.get_by_role("button", name=re.compile("国家与地区")).click()
        expect(b("CN 中国大陆 +86")).to_be_visible()
        expect(b("CA 加拿大 +1")).to_be_visible()
        capture("regions")
        hit("CN 中国大陆 +86")
        p.fill("1390000123")
        page.locator("button.auth-agreement").click()
        hit("获取验证码")
        expect(page.get_by_text(re.compile("中国大陆手机号应为 11 位"))).to_be_visible()
        capture("bad-number")
        p.fill("+86 139 0000 1234")
        expect(p).to_have_value("13900001234")
        hit("获取验证码")
        page.locator("input").first.fill("123456")
        hit("寻找 TA")
        hit("称呼")
        page.get_by_role("textbox").first.fill("阿禾")
        hit("完成")
        hit("故事")
        page.get_by_role("textbox").fill("每周都会去花市")
        hit("完成")
        hit("开始寻找")
        hit("跳过动画")
        hit("很像 TA")
        hit("挚友")
        address = page.get_by_role("textbox", name="TA 对你的称呼")
        address.fill("小番茄")
        hit("外婆")
        expect(address).to_have_value("小番茄")
        page.go_back()
        expect(b("很像 TA")).to_be_visible()
        hit("很像 TA")
        expect(address).to_have_value("小番茄")
        capture("relation")
        after("地区、号码、演示登录、关系和返回")
        hit("加入联系人")
        note = page.locator(".chat-system-note").first
        expect(note).to_be_visible()
        results["note"] = note.evaluate("e=>({text:e.innerText,font:getComputedStyle(e).fontSize,color:getComputedStyle(e).color,background:getComputedStyle(e).backgroundColor,width:e.getBoundingClientRect().width})")
        incoming = page.locator('button[data-direction="incoming"]')
        expect(incoming.first).to_be_visible()
        before = incoming.count()
        message = "周末去花市看看"
        page.get_by_role("textbox", name="说点什么").fill(message)
        hit("发送")
        hit("返回")
        page.wait_for_timeout(2600)
        page.get_by_role("button", name=re.compile("阿禾")).last.click()
        expect(incoming).to_have_count(before + 1)
        expect(page.locator('button[data-direction="outgoing"]')).to_have_count(1)
        capture("chat")
        after("离开并重开聊天")
        page.locator('button[data-direction="outgoing"]').click()
        results["chat_actions"] = page.locator("body").inner_text()[-900:]
        if b("珍藏原话").count():
            page.get_by_role("button",name=re.compile("珍藏.*原话|原话.*珍藏")).last.click()
            hit("查看这篇")
            article = page.locator(".memory-reader-content")
            expect(article).to_contain_text(message)
            results["reader"] = article.inner_text()
            capture("reader")
            hit("关闭")
            hit("返回")
            hit("星图")
            hit("全部世界")
            page.get_by_role("searchbox").last.fill(message)
            page.get_by_role("button",name=re.compile("读原文")).last.click()
            expect(article).to_contain_text(message)
            hit("关闭")
            expect(page.get_by_role("searchbox").last).to_have_value(message)
            capture("search")
            after("珍藏、搜回原文与返回")
            hit("关闭")
        else:
            capture("own-menu")
            after("候选版自己的短句菜单仅有复制和删除")
            hit("返回")
            if not b("空间").is_visible(): hit("返回")
        hit("空间")
        hit("发动态")
        page.locator("textarea").fill("这周末的花市")
        page.go_back()
        hit("继续编辑动态")
        expect(page.locator("textarea")).to_have_value("这周末的花市")
        buf = BytesIO()
        Image.new("RGB",(48,48),(120,160,90)).save(buf,format="PNG")
        payload = [{"name":str(i)+".png","mimeType":"image/png","buffer":buf.getvalue()} for i in range(1,11)]
        page.locator("input[type=file]").last.set_input_files(payload)
        expect(page.get_by_text(re.compile("最后选择的 1 张照片超出上限"))).to_be_visible()
        expect(seen("照片 9 / 9 张")).to_be_visible()
        capture("limit")
        hit("发表到私人空间")
        expect(seen("这周末的花市")).to_be_visible()
        post = seen("这周末的花市").locator("xpath=ancestor::*[.//button[@aria-label='动态操作']][1]")
        post.get_by_role("button",name="动态操作").click()
        hit("删除")
        expect(seen("删除这条动态？")).to_be_visible()
        capture("delete")
        hit("保留")
        expect(seen("这周末的花市")).to_be_visible()
        post.get_by_role("button",name="动态操作").click()
        hit("删除")
        hit("删除")
        expect(seen("这周末的花市")).to_have_count(0)
        after("动态返回、超限、发表、保留、删除")
    except Exception as exc:
        capture("stop")
        results["stop"] = str(exc)
        results["body_at_stop"] = page.locator("body").inner_text()[-1900:]
        results["buttons_at_stop"] = page.get_by_role("button").all_text_contents()[-50:]
    finally:
        save()
        browser.close()
if "stop" in results: sys.exit(1)
