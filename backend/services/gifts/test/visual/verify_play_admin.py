"""Exercise the compiled local finance UI with an isolated, synthetic PostgreSQL schema.
Run from any directory after compiling gifts. Requires XIJIE_TEST_DATABASE_URL and Python Playwright.
"""
import json
import os
from pathlib import Path
import subprocess
import sys
from playwright.sync_api import sync_playwright, expect

service = Path(__file__).resolve().parents[2]
fixture = """
import {randomUUID,randomBytes} from 'node:crypto'
import {readFile,readdir} from 'node:fs/promises'
import {once} from 'node:events'
import pg from 'pg'
import {seededPurchase,deliveryScenario} from './test/play-admin-fixture.mjs'
import {PlayAdminStore} from './dist/play-admin-store.js'
import {requestSupport} from './dist/play-support.js'
import {startPlayAdmin} from './dist/play-admin-server.js'
const connectionString=process.env.XIJIE_TEST_DATABASE_URL
if(!connectionString)throw Error('XIJIE_TEST_DATABASE_URL is required')
const schema='admin_view_'+randomUUID().replaceAll('-','')
const db=new pg.Pool({connectionString})
const pool=new pg.Pool({connectionString,options:'-c search_path='+schema})
await db.query('CREATE SCHEMA '+schema)
let app
try{
 for(const name of (await readdir('db')).filter(n=>n.endsWith('.sql')).sort())await pool.query(await readFile('db/'+name,'utf8'))
 const paid=await seededPurchase(pool)
 const store=paid.play
 const gifts=await deliveryScenario(paid)
 const parcel=await gifts.send('star-lamp')
 await gifts.settle(parcel,false,40)
 const newer=await gifts.send('path-lamp')
 await gifts.settle(newer)
 const follow=await requestSupport(pool,{supportEnabled:true},paid.account,'order',paid.paid.orderId,randomUUID(),
   {version:0,issue:'delivery',deliveryId:parcel.id})
 const desk={reviewer:'support-02',role:'support'}
 for(const [index,event] of ['claim','handoff'].entries())
   await paid.store.respond({id:randomUUID(),purchaseId:paid.id,version:index+1,event},desk)
 const id=randomUUID()
 const insert="INSERT INTO play_purchases(id,mode,package_name,fingerprint,encrypted_token,product_id,status,last_error,shortfall_units,store_order_id) VALUES($1,'test','app.elysium.xijie',$2,'private-value','postage_40',$3,$4,$5,$6)"
 await pool.query(insert,[id,randomBytes(32).toString('hex'),'review','REFUND_SHORTFALL',9,'GPA.1234-5678-9000-11111'])
 await pool.query(insert,[randomUUID(),randomBytes(32).toString('hex'),'pending',null,0,null])
 const checkId=randomUUID()
 await pool.query(insert,[checkId,randomBytes(32).toString('hex'),'review','REFUND_CHECK_REQUIRED',0,'GPA.1234-5678-9000-22222'])
 await pool.query("UPDATE play_purchases SET refund_sent_at=now(),refund_approved_at=now(),refund_requested_at=now() WHERE id=$1",[checkId])
 await pool.query("INSERT INTO play_actions(id,purchase_id,action,reviewer,reason_code) VALUES($1,$2,'refund','prior-approver','customer_request.FIN-1400')",[randomUUID(),checkId])
 app=await startPlayAdmin(new PlayAdminStore(store),{role:'finance',reviewer:'finance-test'},0,()=>{})
 console.log(JSON.stringify({origin:app.origin,code:app.loginCode,id,checkId,delivery:parcel.id,paid:paid.id,ticket:follow.item.ticket}))
 process.stdin.resume()
 await once(process.stdin,'end')
}finally{
 await app?.close()
 await pool.end()
 await db.query('DROP SCHEMA '+schema+' CASCADE')
 await db.end()
}
"""

def verify(target):
    assert os.environ.get("XIJIE_TEST_DATABASE_URL")
    proc = subprocess.Popen(["node", "--input-type=module", "-e", fixture], cwd=service,
                            stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    try:
        info = json.loads(proc.stdout.readline())
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            page = browser.new_page(viewport={"width": 1330, "height": 860}, locale="zh-CN")
            page.set_default_timeout(5000)
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.route("**/*", lambda route: route.continue_() if route.request.url.startswith(info["origin"]+"/") else route.abort())
            page.goto(info["origin"])
            get = page.locator
            get("#code").fill(info["code"])
            get("#login-form button").click()
            expect(get("#rows tr")).to_have_count(4)
            get("#trace summary").click()
            get("#deliveryId").fill(info["delivery"])
            get("#findDelivery").click()
            expect(get("#traceStatus")).to_contain_text("同一位置后来有其他礼物抵达")
            expect(get("#traceBody article")).to_have_count(3)
            expect(get("#traceBody")).not_to_contain_text("private-")
            expect(get("#traceBody")).to_contain_text("试用邮资")
            expect(get("#traceBody")).to_contain_text("购买邮资")
            if target:
                page.screenshot(path=str(target / "delivery-trace.png"))
            get("#traceBody button").click()
            expect(get("#facts")).to_contain_text(info["paid"])
            expect(get("#facts")).to_contain_text("剩余 31")
            get("#close").click()
            get("#deliveryId").fill(info["id"])
            expect(get("#traceBody article")).to_have_count(0)
            get("#findDelivery").click()
            expect(get("#traceStatus")).to_contain_text("查不到这笔寄件")
            get("#trace summary").click()
            get("#supportDesk > summary").click()
            expect(get("#caseList button")).to_have_count(1)
            expect(get("#caseList")).to_contain_text(info["ticket"])
            get("#caseList button").click()
            action = lambda name: get("#caseDetail").get_by_role("button", name=name, exact=True)
            expect(get("#caseDetail")).to_contain_text(info["delivery"])
            expect(get("#caseDetail")).not_to_contain_text("private-")
            expect(action("结案 · 礼物已抵达")).to_have_count(0)
            action("接手").evaluate("el=>{el.click();el.click()}")
            expect(get("#caseDetail")).to_contain_text("财务 · finance-test")
            get("#caseDetail summary").click()
            expect(get("#caseDetail ol li")).to_have_count(4)
            expect(get("#caseDetail ol")).to_contain_text("support-02")
            get("#supportDesk").evaluate("el=>el.scrollIntoView({block:'start'})")
            if target:
                page.screenshot(path=str(target / "follow-up.png"))
            action("打开关联交易").click()
            expect(get("#facts")).to_contain_text(info["paid"])
            get("#operations button").filter(has_text="重新核查").click()
            expect(get("#ticket")).to_have_value(info["ticket"])
            expect(get("#confirmation")).to_have_value("")
            get("#close").click()
            action("核对这份寄件").click()
            expect(get("#traceStatus")).to_contain_text("同一位置后来有其他礼物抵达")
            expect(get("#deliveryId")).to_have_value(info["delivery"])
            get("#trace summary").click()
            page.set_viewport_size({"width": 320, "height": 700})
            action("结案 · 礼物已抵达").click()
            expect(get(".confirmCase")).to_contain_text("用户将看到这项处理结果")
            assert page.evaluate("document.documentElement.scrollWidth<=innerWidth+1")
            action("取消").click()
            expect(action("确认结案")).to_have_count(0)
            action("结案 · 礼物已抵达").click()
            action("确认结案").click()
            expect(get("#caseDetail")).to_contain_text("已结案 · 礼物已抵达")
            expect(get("#caseList button")).to_have_count(0)
            get("#caseTicket").fill(info["ticket"].lower())
            get("#caseSearch button").click()
            get("#caseList button").click()
            expect(get("#caseDetail")).to_contain_text("已结案")
            expect(action("接手")).to_have_count(0)
            if target:
                get("#caseDetail").evaluate("el=>el.scrollIntoView({block:'center'})")
                page.screenshot(path=str(target / "follow-up-mobile.png"))
            get("#supportDesk > summary").click()
            expect(get("#caseDetail")).to_be_empty()
            page.set_viewport_size({"width": 1330, "height": 860})
            get("#queue").select_option("review")
            expect(get("#rows tr")).to_have_count(2)
            expect(get("#rows")).not_to_contain_text("GPA.1234")
            if target:
                page.screenshot(path=str(target / "play-admin-queue.png"))
            get("#rows tr").filter(has_text="REFUND_SHORTFALL").locator("button").click()
            expect(get("#facts")).to_contain_text(info["id"])
            expect(get("#facts")).not_to_contain_text("private-value")
            get("#operations button").filter(has_text="登记差额处理").click()
            get("#reason").select_option("shortfall_reconciled")
            get("#ticket").fill("FIN-7842")
            get("#confirmation").fill(info["id"][-8:])
            if target:
                page.screenshot(path=str(target / "play-admin-confirmation.png"))
            get("#confirm").click()
            expect(get("#result")).to_contain_text("已受理")
            expect(get("#history")).to_contain_text("shortfall_reconciled.FIN-7842")
            expect(get("#operations button")).to_have_count(0)
            get("#close").click()
            expect(get("#rows tr")).to_have_count(1)
            get("#rows button").click()
            expect(get("#facts")).to_contain_text("prior-approver")
            get("#operations button").filter(has_text="确认未退款并复查").click()
            expect(get("#warning")).to_contain_text("第二位财务")
            get("#reason").select_option("platform_declined")
            get("#ticket").fill("FIN-7843")
            get("#confirmation").fill(info["checkId"][-8:])
            assert not get("#command").evaluate("form=>form.checkValidity()")
            get("#verified").check()
            if target:
                get("#command").evaluate("el=>el.scrollIntoView({block:'center'})")
                page.screenshot(path=str(target / "play-admin-second-review.png"))
            get("#confirm").click()
            expect(get("#facts")).to_contain_text("等待平台复查")
            expect(get("#history")).to_contain_text("platform_declined.FIN-7843")
            get("#close").click()
            get("#queue").select_option("rechecking")
            expect(get("#rows")).to_contain_text("等待平台复查")
            page.reload()
            expect(get("#rows tr")).to_have_count(4)
            page.set_viewport_size({"width": 320, "height": 720})
            get("#trace summary").click()
            get("#deliveryId").fill(info["delivery"])
            get("#findDelivery").click()
            expect(get("#traceBody article")).to_have_count(3)
            assert page.evaluate("document.documentElement.scrollWidth<=innerWidth+1")
            assert get("#deliveryId").evaluate("e=>e.scrollHeight<=e.clientHeight+1 && e.scrollWidth<=e.clientWidth+1")
            get("#trace").evaluate("e=>e.scrollIntoView()")
            if target:
                page.screenshot(path=str(target / "delivery-mobile.png"))
            get("#trace summary").click()
            page.set_viewport_size({"width": 375, "height": 720})
            get("#search").fill(info["id"])
            get("#filters button").click()
            expect(get("#rows tr")).to_have_count(1)
            get("#rows button").click()
            expect(get("#facts")).to_contain_text("差额已处理")
            assert get("#inspector").evaluate("e=>e.scrollWidth<=e.clientWidth+1")
            get("#close").click()
            get("#logout").click()
            expect(get("#login")).to_be_visible()
            expect(get("body")).not_to_contain_text(info["ticket"])
            assert not errors, errors
            browser.close()
    finally:
        proc.stdin.close()
        assert proc.wait(timeout=15) == 0


if __name__ == "__main__":
    verify(Path(sys.argv[1]) if len(sys.argv)>1 else None)
    print("Play operator UI: sign in, claim, trace, follow-up, queue, no-secret detail, resolution audit, reload, mobile and logout passed.")
