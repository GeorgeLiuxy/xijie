"""Exercise the real payment sheet with a local fake bridge and intercepted HTTP.

Run from the repository root: python -B frontend/test/visual/verify_play_checkout.py
No production session, SDK, store or remote server is contacted.
"""
import json
import os
import subprocess
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from urllib.parse import urlsplit
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright
from verify_world import StaticApp


BUILD = r"""
import { build } from 'vite'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'
await build({ root: process.argv[1], configFile: false, envFile: false, publicDir: false,
  plugins: [react(), tailwind()], logLevel: 'error', define: {'import.meta.env.VITE_XIJIE_AUTH_MODE': '"service"'} })
"""

ENTRY = """
import { createRoot } from 'react-dom/client'
import { useState } from 'react'
import { PlayBilling } from '../src/commerce/PlayBilling'
import { PurchaseEntry } from '../src/commerce/PurchaseEntry'
import { ServiceCheckout } from '../src/commerce/ServiceCheckoutSheet'
import { LangProvider } from '../src/i18n'
import './test.css'
import '../src/commerce/checkout-preview.css'
function App() {
  const [open, set] = useState(location.search ? 'orders' : 'purchase')
  return <PlayBilling context={window.ctx} onChanged={() => window.credits++}>
    {open ? <ServiceCheckout context={window.ctx} onClose={() => set('')} initialView={open}/>
      : <><PurchaseEntry onOpen={() => set('purchase')}>Reopen</PurchaseEntry>
        <button onClick={() => set('orders')}>Orders</button></>}
  </PlayBilling>
}
createRoot(document.getElementById('root')).render(<LangProvider><App /></LangProvider>)
"""


def verify(browser, origin):
    page = browser.new_page(user_agent="Android ElynearMarket/global ElynearRelease/play-v1", locale="zh-CN", viewport={"width": 360, "height": 720}, has_touch=True,
                            is_mobile=True, reduced_motion="reduce")
    errors, posts, checks = [], [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    account, session, intent, receipt, order, refund = [str(uuid4()) for _ in range(6)]
    ctx = {"accountId": account, "sessionId": session}
    page.add_init_script("window.ctx=" + json.dumps(ctx) + ";" + """
      window.credits = 0
      window.launches = 0
      window.quotes = 0
      window.Capacitor = {
        getPlatform: () => 'android', isNativePlatform: () => true, isPluginAvailable: p => p === 'PlayCatalog',
        nativePromise: async (plugin, method, data) => {
          if (plugin !== 'PlayCatalog' || data.productId !== 'postage_40') throw Error('invalid product')
          if (method === 'owned') return {purchases: [], preparePurchase: true}
          if (method === 'lookup') return {...data, currency: 'SGD', priceMicros: '3900000', formattedPrice: 'S$3.90'}
          if (data.priceMicros !== '3900000' || data.obfuscatedAccountId !== 'a'.repeat(43))
            throw Error('invalid billing flow')
          if (method === 'prepare') {
            window.quote = crypto.randomUUID()
            if (++window.quotes === 1) await new Promise(resolve => { window.releaseQuote = resolve })
            return {launchId: window.quote}
          }
          if (method !== 'buy' || data.launchId !== window.quote) throw Error('missing prepared quote')
          window.launches++
          return {purchases: [{purchaseToken: 'fixture-receipt', pending: true}]}
        }
      }
    """)
    sku = {"id": "postage-40", "productId": "postage_40", "units": 40, "version": 1,
           "purchasable": True, "amount": 390, "currency": "SGD"}
    progress = {"purchaseId": receipt, "intentId": intent, "status": "pending"}
    price = {"amount": 390, "currency": "SGD"}
    item = dict(id=sku["id"], version=1, units=40, name="40 邮资", assetType="postage", assetId="postage",
                price=price, channel="google-play")
    row = dict(orderId=order, version=1, createdAt="2026-01-01T00:00:00Z", updatedAt="2026-01-01T00:00:00Z",
               productSnapshot=item, pricingSource="server_quote", price=price, paidAmount=price, channel="google-play",
               status="fulfilled", paymentState="paid", fulfillmentStatus="fulfilled", attemptSummary=None,
               refundStatus="none", refund=None, playStatus="ready")

    offline = False
    contacts, attempts = [], []
    ticket, case = 'ELY-123456789012', {}
    support_path = '/v1/play/purchases/' + receipt + '/support'
    order_path = '/v1/orders/' + order + '/support'
    opened = '2026-01-01T01:00:00Z'
    policy = str(uuid4())
    page.add_init_script("""window.copied = []
        Object.defineProperty(navigator,'clipboard',{value:{writeText:async id=>window.copied.push(id)}})""")
    def snapshot(name):
        if os.getenv('ELYNEAR_CHECKOUT_SCREENSHOTS'):
            folder = Path(os.environ['ELYNEAR_CHECKOUT_SCREENSHOTS'])
            folder.mkdir(exist_ok=True, parents=True)
            page.screenshot(path=str(folder / (name+'.png')))

    def intercept(route):
        req = route.request
        path = urlsplit(req.url).path
        if not req.url.startswith(origin + "/"):
            return route.abort()
        if not path.startswith("/v1/"):
            return route.continue_()
        if path == "/v1/policies/current":
            assert req.method == "GET" and "x-xijie-expected-session" not in req.headers
            assert req.url == origin + path + "?locale=zh-CN"
            contacts.append(path)
            if len(contacts) == 1:
                return route.fulfill(status=503)
            return route.fulfill(json={"data":[dict(id=policy,kind="privacy_notice",version=9,
                documentUrl=f"/v1/policies/{policy}/9?locale=zh-CN",publicContact="https://help.example.edu/contact")]})
        assert req.headers["x-xijie-expected-session"] == session
        if offline and path in ("/v1/orders", "/v1/play/products"):
            return route.fulfill(status=503, json={"error": {"code": "UNAVAILABLE"}})
        if req.method == "POST":
            posts.append(path)
            assert req.headers["idempotency-key"]
        if path == '/v1/play/purchases/support/history':
            data = dict(enabled=True, next=None, items=[dict(case, purchaseId=receipt, orderId=order)] if case else [])
        elif path in (support_path, order_path):
            if req.method == 'POST':
                key = req.headers['idempotency-key']
                attempts.append(key)
                if path == support_path:
                    assert req.post_data_json == dict(issue='missing', version=0)
                    case.update(ticket=ticket, issue='missing', status='received', version=1,
                                openedAt=opened, updatedAt=opened, deliveryId=None, outcome=None)
                    if len(attempts) == 1:
                        return route.abort()
                    assert len(attempts) == 2 and key == attempts[0]
                elif req.post_data_json['issue'] == 'delivery':
                    assert req.post_data_json['version'] == 4
                    return route.fulfill(status=422, json={'error': {'code': 'DELIVERY_NOT_LINKED'}})
                else:
                    assert req.post_data_json == dict(issue='refund', version=4)
                    assert key not in attempts[:-1]
                    case.update(issue='refund', status='received', version=5, outcome=None)
            data = dict(enabled=case.get("version",0)<8, reference=order if path == order_path else receipt, item=case or None)
        elif path == "/v1/play/products":
            data = [sku]
        elif path in ("/v1/play/intents", "/v1/play/intents/" + intent):
            if path.endswith("/" + intent):
                assert req.method == "GET" and not req.post_data
                checks.append(path)
            else:
                assert req.post_data_json == dict(skuId=sku["id"], version=1)
            data = dict(status="created", intentId=intent, productId="postage_40", amount=390, currency="SGD",
                        obfuscatedAccountId="a" * 43)
        elif path == "/v1/play/purchases":
            assert req.post_data_json == dict(purchaseToken="fixture-receipt", intentId=intent)
            data = progress
        elif path == "/v1/play/purchases/" + receipt:
            data = progress
        elif path == "/v1/orders":
            return route.fulfill(json={"data": [row], "meta": {"nextCursor": None}})
        elif path == "/v1/orders/" + order:
            data = row
        elif path == "/v1/orders/" + order + "/refunds":
            assert req.post_data_json == {}
            row.update(refundStatus="requested", refund=dict(status="review", refundId=refund, failureCode=None))
            data = row
        else:
            errors.append(path)
            return route.abort()
        return route.fulfill(json={"data": data})

    page.route("**/*", intercept)
    page.goto(origin)
    page.set_default_timeout(5000)
    button = lambda label: page.get_by_role("button", name=label, exact=True)
    expect(page.locator(".checkout-product")).to_contain_text("S$3.90")
    button("通过 Google Play 购买").tap()
    page.wait_for_function("typeof window.releaseQuote === 'function'")
    button("关闭").tap()
    page.evaluate("window.releaseQuote()")
    button("Reopen").tap()
    expect(button("通过 Google Play 购买")).to_be_enabled()
    assert page.evaluate("window.launches === 0")
    assert checks == []
    button("通过 Google Play 购买").tap()
    expect(page.locator(".play-checkout")).to_contain_text("正在等待付款")
    assert page.evaluate("window.credits === 0 && window.launches === 1")
    assert checks == ["/v1/play/intents/" + intent]
    assert contacts == []
    page.locator('.record-help > summary').tap()
    number = page.locator('.record-help details')
    expect(number.locator('summary')).to_contain_text(receipt[-8:])
    expect(number.locator('bdi.select-all')).to_be_hidden()
    number.locator('summary').tap()
    expect(number.locator('bdi.select-all')).to_have_text(receipt)
    button('复制编号').tap()
    expect(page.locator('.record-help')).to_contain_text('已复制编号')
    assert page.evaluate('window.copied') == [receipt]
    button('重新查找联系方式').tap()
    expect(page.locator('.record-help a')).to_have_attribute('href','https://help.example.edu/contact')
    expect(page.locator('.record-help')).not_to_contain_text('fixture-receipt')
    snapshot('pending-help')
    button('请客服核对').tap()
    expect(button('提交核对申请')).to_be_disabled()
    expect(page.locator('.payment-support select')).to_have_count(0)
    expect(page.locator('.payment-support input[type=radio]')).to_have_count(3)
    expect(page.locator('.payment-support textarea')).to_have_count(0)
    page.locator('.payment-support input[value=missing]').check()
    expect(button('提交核对申请')).to_be_in_viewport(ratio=0.95)
    snapshot('check-form')
    button('提交核对申请').evaluate('el=>{el.click();el.click()}')
    expect(page.locator('.payment-support')).to_contain_text('尚未确认')
    assert len(attempts) == 1
    expect(page.locator('.payment-support input[value=missing]')).to_be_disabled()
    button('重试这次申请').tap()
    expect(page.locator('.payment-support')).to_contain_text(ticket)
    expect(button('请客服核对')).to_have_count(0)
    expect(button('查询售后进度')).to_be_visible()
    snapshot('support-received')
    case.update(version=3, status='finance')
    button("关闭").tap()
    progress.update(status="consumed", orderId=order)
    page.evaluate("window.dispatchEvent(new Event('elynearPlayChanged'))")
    page.wait_for_function("window.credits === 1")
    expect(button("Reopen")).to_have_count(0)
    button("查看到账记录").tap()
    expect(page.locator(".play-checkout")).to_contain_text("+40 邮资")
    expect(button("完成")).to_be_visible()
    expect(button("通过 Google Play 购买")).to_have_count(0)
    snapshot('credited')
    expect(page.locator('.record-help')).to_have_count(0)
    button("查看订单").tap()
    page.locator('.record-help > summary').tap()
    expect(page.locator('.record-help details summary')).to_contain_text(order[-8:])
    expect(page.locator('.record-help details bdi.select-all')).to_have_text(order)
    expect(page.locator('.payment-support')).to_contain_text('已交财务核对')
    expect(page.locator('.payment-support')).to_contain_text(ticket)
    button('复制编号').tap()
    expect(page.locator('.record-help')).to_contain_text('已复制编号')
    assert page.evaluate('window.copied') == [receipt, order]
    expect(button('已复制编号')).to_be_in_viewport(ratio=1)
    expect(page.locator('.record-help p[role=status]')).to_have_count(0)
    expect(button('已复制编号')).to_have_css('min-height','44px')
    snapshot('order-help')
    expect(page.locator(".checkout-receipt")).to_contain_text("Google Play")
    button("申请退款").tap()
    expect(page.locator(".checkout-header")).to_contain_text("确认退款申请")
    expect(page.locator(".checkout-receipt")).to_contain_text("3.90")
    expect(page.locator(".checkout-receipt")).to_contain_text("Google Play")
    expect(page.locator(".checkout-status")).to_contain_text("40 邮资")
    button("返回订单").tap()
    expect(button("申请退款")).to_be_visible()
    assert not any(path.endswith("/refunds") for path in posts)
    button("申请退款").tap()
    page.keyboard.press("Escape")
    expect(button("申请退款")).to_be_visible()
    assert not any(path.endswith("/refunds") for path in posts)
    button("申请退款").tap()
    button("确认申请退款").evaluate("(button) => { button.click(); button.click() }")
    expect(page.locator(".checkout-status")).to_contain_text("退款审核中")
    expect(page.locator(".checkout-status")).to_have_attribute("data-status", "pending")
    row.update(refundStatus="failed", refund=dict(status="failed", refundId=refund, failureCode="DECLINED"))
    button("查询退款进度").tap()
    expect(page.locator(".checkout-status")).to_have_attribute("data-status", "failed")
    row.update(status="refunded", refundStatus="refunded", refund=dict(status="refunded", refundId=refund, failureCode=None))
    button("查询退款进度").tap()
    expect(page.locator(".checkout-status")).to_have_attribute("data-status", "refunded")
    sku.update(purchasable=False)
    button("关闭").tap()
    page.wait_for_function("window.launches === 1")
    expect(button("查看到账记录")).to_have_count(0)
    expect(button("Reopen")).to_have_count(0)
    button("Orders").tap()
    expect(page.locator(".checkout-order-list button")).to_be_visible()
    expect(button("购买")).to_have_count(0)
    expect(button("购买")).to_have_count(0)
    page.set_viewport_size({"width": 320, "height": 640})
    page.locator('.support-history > details > summary').tap()
    page.locator('.support-history li summary').tap()
    expect(page.locator('.payment-support')).to_contain_text('已交财务核对')
    case.update(version=4, status='resolved', outcome='refunded')
    button('查询售后进度').tap()
    expect(page.locator('.payment-support')).to_contain_text('已核实商店退款记录')
    expect(page.locator('.checkout-scroll')).not_to_contain_text('邮资已到账')
    snapshot('support-history')
    button('仍有疑问，重新核对').tap()
    expect(page.locator('.payment-support input[type=radio]')).to_have_count(4)
    page.locator('.payment-support input[value=delivery]').check()
    delivery = str(uuid4())
    page.locator('.payment-support textarea').fill(delivery)
    button('提交核对申请').tap()
    expect(page.locator('.payment-support')).to_contain_text('未能与这笔购买对应')
    expect(page.locator('.payment-support textarea')).to_have_value(delivery)
    assert page.locator('.checkout-scroll').evaluate('el=>el.scrollWidth<=el.clientWidth+1')
    page.locator('.payment-support input[value=refund]').check()
    expect(page.locator('.payment-support textarea')).to_have_count(0)
    button('提交核对申请').tap()
    expect(page.locator('.payment-support')).to_contain_text('等待客服接手')
    expect(page.locator('.support-history li summary')).to_contain_text(ticket)
    assert page.evaluate("!JSON.stringify([localStorage,sessionStorage]).includes('ELY-123456789012')")
    page.set_viewport_size({"width": 360, "height": 720})
    page.locator(".checkout-order-list button").tap()
    expect(page.locator(".checkout-status")).to_have_attribute("data-status", "refunded")
    page.keyboard.press("Escape")
    expect(page.locator(".checkout-order-list button")).to_be_visible()
    offline = True
    page.keyboard.press("Escape")
    expect(button("重新查询邮资商品")).to_be_visible()
    button("Orders").tap()
    expect(page.locator(".checkout-error")).to_be_visible()
    expect(button("重试")).to_be_visible()
    expect(button("重新查询邮资商品")).to_have_count(0)
    offline = False
    button("重试").tap()
    expect(page.locator(".checkout-order-list button")).to_be_visible()
    expect(page.locator(".checkout-order-list button")).to_be_visible()
    expect(button("购买")).to_have_count(0)
    assert page.evaluate("window.launches === 1 && !JSON.stringify([localStorage,sessionStorage]).includes('fixture-receipt')")
    assert posts == ["/v1/play/intents", "/v1/play/intents", "/v1/play/purchases", support_path, support_path,
                     "/v1/orders/" + order + "/refunds", order_path, order_path]
    # A different language and no live billing state. Existing checks must
    # remain readable after support intake and store purchases both close.
    count = len(posts)
    page.set_viewport_size({'width': 320, 'height': 640})
    case.update(status='resolved', version=8, outcome='refunded')
    page.add_init_script("localStorage.setItem('elysium.lang.v1','en')")
    page.goto(origin + '?history')
    page.locator('.support-history > details > summary').tap()
    page.locator('.support-history li summary').tap()
    expect(page.locator('.payment-support')).to_contain_text('The store refund was verified')
    expect(button('Reopen this request')).to_have_count(0)
    expect(button('Check support progress')).to_be_visible()
    expect(page.locator('.checkout-order-list')).not_to_contain_text('邮资')
    expect(page.locator('.checkout-scroll')).not_to_contain_text('Postage added')
    assert page.locator('.checkout-scroll').evaluate('el=>el.scrollWidth<=el.clientWidth+1')
    assert len(posts) == count and page.evaluate('window.launches === 0')
    snapshot('support-en')
    assert not errors, errors
    page.close()


if __name__ == "__main__":
    root = Path(__file__).resolve().parents[2]
    with TemporaryDirectory(prefix="play-ui-", dir=root) as directory:
        folder = Path(directory)
        (folder / "index.html").write_text('<meta name="viewport" content="width=device-width, initial-scale=1">'
                                           '<div id="root"></div><script type="module" src="/test.tsx"></script>', encoding="utf8")
        (folder / "test.tsx").write_text(ENTRY, encoding="utf8")
        (folder / "test.css").write_text("@import '../src/index.css';\n@source '../src/';", encoding="utf8")
        subprocess.run(["node", "--input-type=module", "-e", BUILD, str(folder)], cwd=root.parent, check=True)
        handler = partial(StaticApp, directory=str(folder / "dist"))
        with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, sync_playwright() as pw:
            Thread(target=server.serve_forever, daemon=True).start()
            browser = pw.chromium.launch()
            try:
                verify(browser, f"http://127.0.0.1:{server.server_port}")
                print("Play payment sheet, pending, recovery, support retry/history/reopen, order and refund request passed.")
            finally:
                browser.close()
                server.shutdown()
