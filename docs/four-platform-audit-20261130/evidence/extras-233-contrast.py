from pathlib import Path
from playwright.sync_api import sync_playwright, expect
import re,json
E=Path(__file__).parent
with sync_playwright() as pw:
 browser=pw.webkit.launch();ctx=browser.new_context(**pw.devices["iPhone 13"],locale="zh-CN")
 p=ctx.new_page();p.set_default_timeout(9000);p.goto("http://127.0.0.1:5437")
 b=lambda t:p.get_by_role("button",name=t,exact=True).last
 hit=lambda t:b(t).click()
 p.get_by_role("textbox",name="手机号").fill("13900001234");p.locator("button.auth-agreement").click();hit("获取验证码");p.locator("input").first.fill("123456")
 hit("寻找 TA");hit("称呼");p.get_by_role("textbox").first.fill("阿禾");hit("完成");hit("故事");p.get_by_role("textbox").fill("每周都会去花市");hit("完成");hit("开始寻找");hit("跳过动画");hit("很像 TA");hit("挚友");hit("加入联系人")
 rows=[]
 def measure(theme):
  note=p.locator(".chat-system-note").first;expect(note).to_be_visible();p.wait_for_timeout(600)
  v=note.evaluate(r"""e=>{const c=getComputedStyle(e),r=document.createRange();r.selectNodeContents(e);const b=e.getBoundingClientRect();return {text:e.innerText,fg:c.color,bg:c.backgroundColor,font:c.fontSize,noteBox:b.toJSON(),lines:Array.from(r.getClientRects(),x=>x.toJSON()),context:document.body.innerText.match(/.{0,9}ELY.\d{2}/)?.[0]}}""")
  def lum(color):
   vals=[float(x)/255 for x in re.findall(r"[.\d]+",color)]
   assert len(vals)==3
   return sum(w*(v/12.92 if v<=0.04045 else ((v+0.055)/1.055)**2.4) for w,v in zip((.2126,.7152,.0722),vals))
  l=sorted((lum(v["fg"]),lum(v["bg"])));v["contrast"]=round((l[1]+.05)/(l[0]+.05),2)
  bx=v["noteBox"];v["in_note_and_viewport"]=all(max(bx["left"],0)-1<=r["left"] and r["right"]<=min(bx["right"],p.viewport_size["width"])+1 and bx["top"]-1<=r["top"] and r["bottom"]<=min(bx["bottom"],p.viewport_size["height"])+1 for r in v["lines"])
  assert v["contrast"]>=4.5 and v["in_note_and_viewport"] and "不代表本人" in v["text"]
  v["setting"]=theme;rows.append(v);p.screenshot(path=E/("extras-233-"+theme+".png"),animations="disabled",scale="css")
 for label,mode in [("白天","day"),("夜晚","night-large")]:
  hit("返回");hit("我");p.get_by_role("button",name=re.compile("^外观")).click();hit(label)
  if p.get_by_role("dialog").count():hit("关闭")
  if mode=="night-large":
   hit("易用性与声音");sw=p.get_by_role("switch",name=re.compile("大字号"));sw.click();expect(sw).to_have_attribute("aria-checked","true");hit("关闭")
  hit("相见");p.get_by_role("button",name=re.compile("阿禾")).last.click();measure(mode)
 (E/"extras-233-contrast.json").write_text(json.dumps({"commit":"f4c95f1","date":"2026-11-30","scope":"WebKit mobile viewport 390x664, one synthetic contact, CSS text/background plus DOM line geometry only","engine":browser.version,"rows":rows},ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
 browser.close()
