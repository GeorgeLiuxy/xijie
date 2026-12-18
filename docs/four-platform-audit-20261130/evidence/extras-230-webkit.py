"""Additional release-candidate evidence. Mobile viewport on desktop WebKit; local demo only."""
from pathlib import Path
from io import BytesIO
import base64, json, re
from PIL import Image, ImageDraw
from playwright.sync_api import sync_playwright, expect

E=Path(__file__).resolve().parent
url="http://127.0.0.1:5437"; data={"commit":"f4c95f13b05f03dded47f96d557a2c721252f9fe","date":"2026-11-30","mode":"local demo; synthetic data","url":url}
colors=[(i*20,240-i*18,40+i*13) for i in range(1,11)]
def payload(i):
 im=Image.new("RGB",(128,96),colors[i-1]); ImageDraw.Draw(im).text((45,30),str(i),fill="black",font_size=26)
 f=BytesIO();im.save(f,format="PNG")
 return {"name":f"sample-{i:02}.png","mimeType":"image/png","buffer":f.getvalue()}
def photo_ids(locator):
 ids=[]
 for src in locator.evaluate_all("(xs)=>xs.map(e=>e.getAttribute('src'))"):
  im=Image.open(BytesIO(base64.b64decode(src.split(",",1)[1]))).convert("RGB")
  px=im.getpixel((4,4))
  ids.append(1+min(range(len(colors)),key=lambda j:sum((v-w)**2 for v,w in zip(px,colors[j]))))
 return ids
with sync_playwright() as pw:
 browser=pw.webkit.launch();ctx=browser.new_context(**pw.devices["iPhone 13"],locale="zh-CN")
 page=ctx.new_page();page.set_default_timeout(9000);page_errors=[]
 page.on("pageerror", lambda e: page_errors.append(str(e)))
 B=lambda t:page.get_by_role("button",name=t,exact=True).last
 def shot(k):
  page.wait_for_timeout(450);page.screenshot(path=E/("extras-"+k+".png"),animations="disabled",scale="css")
 try:
  page.goto(url);num=page.get_by_role("textbox",name="手机号")
  expect(num).to_be_visible()
  page.get_by_role("button",name=re.compile("国家与地区")).click()
  dlg=page.get_by_role("dialog"); data["region_buttons"]=dlg.get_by_role("button").all_text_contents()
  B("CN 中国大陆 +86").click();page.locator("button.auth-agreement").click()
  data["phone_cases"]=[]
  for input_text,feedback in [("1390000123","当前输入了 10 位"),("139000012345","当前输入了 12 位"),("+1 415 555 0183","请核对所选区号")]:
   num.fill(input_text);B("获取验证码").click()
   alert=page.get_by_text(re.compile(feedback)).last;expect(alert).to_be_visible()
   data["phone_cases"].append({"supplied":input_text,"displayed":num.input_value(),"response":alert.inner_text()})
  num.fill("＋８６　１３９－００００－１２３４");expect(num).to_have_value("13900001234");B("获取验证码").click()
  expect(page.get_by_text(re.compile("演示验证码 123456"))).to_be_visible()
  data["phone_cases"].append({"supplied":"＋８６　１３９－００００－１２３４","displayed":"13900001234","response":"演示验证码 123456"})
  page.locator("input").first.fill("123456");B("寻找 TA").click();B("称呼").click();page.get_by_role("textbox").first.fill("阿禾")
  B("完成").click();B("故事").click();page.get_by_role("textbox").fill("每周都会去花市");B("完成").click();B("开始寻找").click();B("跳过动画").click();B("很像 TA").click()
  addr=page.get_by_role("textbox",name="TA 对你的称呼")
  data["relationship"]=[]
  def checkrel(rel,expected):
   B(rel).click();expect(B(rel)).to_have_attribute("aria-pressed","true");expect(addr).to_have_value(expected)
   data["relationship"].append({"clicked":rel,"selected":B(rel).get_attribute("aria-pressed"),"value":addr.input_value()})
  checkrel("外婆","乖孙");checkrel("母亲","孩子");addr.fill("小番茄");checkrel("母亲","小番茄");checkrel("母亲","小番茄");checkrel("外婆","小番茄")
  shot("231-reselect");addr.fill("");checkrel("母亲","");page.go_back();B("很像 TA").click();expect(addr).to_have_value("")
  data["empty_manual_value_after_browser_back_and_reenter"]=addr.input_value()
  addr.fill("小番茄");B("加入联系人").click();B("返回").click();B("空间").click();B("发动态").click()
  dlg=page.get_by_role("dialog",name="发动态")
  dlg.get_by_role("textbox").fill("九张照片排列核查");file_input=dlg.locator("input[type=file]")
  file_input.set_input_files([payload(i) for i in range(1,11)])
  expect(dlg.get_by_text(re.compile("最后选择的 1 张照片超出上限"))).to_be_visible()
  expect(dlg.locator("img")).to_have_count(9)
  initial=photo_ids(dlg.locator("img"));assert initial==list(range(1,10))
  B("移除第 2 张照片").click()
  file_input.set_input_files([payload(10)]);expect(dlg.locator("img")).to_have_count(9)
  changed=photo_ids(dlg.locator("img"));assert changed==[1,3,4,5,6,7,8,9,10]
  data["photo_order"]={"submitted":list(range(1,11)),"after_limit":initial,"after_removing_second_and_adding_last":changed}
  shot("232-reordered");B("发表到私人空间").click()
  post=page.locator("article").filter(has_text="九张照片排列核查")
  expect(post).to_be_visible();assert photo_ids(post.locator("button[aria-label^=查看第] img"))==changed
  data["photo_order"]["published"]=changed
  post.get_by_role("button",name="动态操作").click();B("删除").click();B("保留").click();expect(post).to_be_visible()
  data["delete_cancelled"]=True
  B("我的空间").click();personal=page.get_by_role("dialog",name="我的空间")
  personal.locator("article").filter(has_text="九张照片排列核查").get_by_role("button",name="动态操作").click()
  personal.get_by_role("button",name="删除",exact=True).click();B("删除").click()
  expect(personal.locator("article").filter(has_text="九张照片排列核查")).to_have_count(0)
  personal.get_by_role("button",name="返回").click();expect(post).to_have_count(0);page.reload();B("空间").click();expect(post).to_have_count(0)
  data["delete_confirmed"]={"my_space_absent":True,"feed_absent":True,"feed_absent_after_reload":True}
  data["passed"]=True
 except Exception as ex:
  data["stop"]=str(ex);data["body_at_stop"]=page.locator("body").inner_text()[-800:];raise
 finally:
  data["errors"]=page_errors;data["engine"]=browser.version;data["viewport_css"]=page.viewport_size
  (E/"extras-230-webkit.json").write_text(json.dumps(data,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
  browser.close()
