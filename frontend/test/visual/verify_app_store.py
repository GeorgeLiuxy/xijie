"""WebKit checkout with a test-only StoreKit adapter. No Apple ID, server or real transaction."""
from verify_play_checkout import BUILD, ENTRY, StaticApp
import json
import os
from pathlib import Path
from functools import partial
from tempfile import TemporaryDirectory
from threading import Thread
from http.server import ThreadingHTTPServer
from urllib.parse import urlsplit
from uuid import uuid4
import subprocess
from playwright.sync_api import expect, sync_playwright


def verify(browser, origin):
    p = browser.new_page(viewport={"width": 320, "height": 680}, locale="en-US",
                         reduced_motion="reduce", has_touch=True, is_mobile=True)
    errors, requests = [], []
    p.on("pageerror", lambda e: errors.append(str(e)))
    ctx = {"accountId": str(uuid4()), "sessionId": str(uuid4())}
    order = str(uuid4())
    money = {"amount": 299, "currency": "SGD"}
    product = dict(id="postage-40", version=1, units=40, name="40 邮资", assetType="postage",
                   assetId="postage", price=money, channel="app-store")
    row = dict(orderId=order, version=1, createdAt="2026-01-01T00:00:00Z", updatedAt="2026-01-01T00:00:00Z",
               productSnapshot=product, pricingSource="server_quote", price=money, paidAmount=money, channel="app-store",
               status="fulfilled", paymentState="paid", fulfillmentStatus="fulfilled",
               attemptSummary=dict(attemptId=str(uuid4()), status="succeeded"),
               refundStatus="none", refund=None, appStoreStatus="ready")
    p.add_init_script("window.ctx=" + json.dumps(ctx) + ";window.order=" + json.dumps(order) + ";" + """
      localStorage.setItem('elysium.lang.v1','en')
      window.credits=0;window.bought=0;window.recover=false;window.refunds=0
      window.mode='cancelled'
      window.Capacitor={
        getPlatform:()=> 'ios',isNativePlatform:()=>true,isPluginAvailable:n=>n==='PostageStore',
        nativePromise:async(name,method,args)=>{
          if(name!=='PostageStore'||args.sessionId!==ctx.sessionId||args.accountId!==ctx.accountId) throw Error('wrong session')
          if(method==='offer')return {status:'ready',price:'S$2.99',amount:299}
          if(method==='buy'&&args.amount===299&&args.launchId){bought++;return {status:mode}}
          if(method==='sync') {
            if(recover){recover=false;return {status:'credited',orderId:window.order}}
            return {status:'idle'}
          }
          if(method==='refund'&&args.orderId===window.order){refunds++;return {status:'requested'}}
          throw Error('unexpected '+method)
        }
      }
    """)

    def respond(route):
        r = route.request
        if not r.url.startswith(origin + "/"):
            return route.abort()
        path = urlsplit(r.url).path
        if not path.startswith("/v1/"):
            return route.continue_()
        requests.append(path)
        if r.method != "GET" or r.headers.get("x-xijie-expected-session") != ctx["sessionId"]:
            errors.append("Unexpected write or owner")
            return route.abort()
        if path == "/v1/orders/" + order:
            return route.fulfill(json={"data": row})
        if path == "/v1/orders":
            return route.fulfill(json={"data": [row], "meta": {"nextCursor": None}})
        if path == "/v1/play/purchases/support/history":
            return route.fulfill(json={"data": {"items": [], "next": None}})
        errors.append(path)
        return route.abort()

    def snap(name):
        p.evaluate("document.activeElement.blur()")
        assert p.locator("body").evaluate("e=>e.scrollWidth<=innerWidth+1")
        assert "Google Play" not in p.locator("body").inner_text()
        if os.environ.get("XIJIE_APP_STORE_SHOTS"):
            p.screenshot(path=str(Path(os.environ["XIJIE_APP_STORE_SHOTS"]) / (name + ".png")))
    p.route("**/*", respond)
    p.set_default_timeout(7500)
    p.goto(origin)
    button = lambda label: p.get_by_role("button", name=label, exact=True)
    buy = button("Buy on the App Store")
    expect(buy).to_be_enabled()
    expect(p.locator(".checkout-product")).to_contain_text("S$2.99")
    snap("apple-offer")
    buy.tap()
    expect(buy).to_be_enabled()
    p.evaluate("mode='priceChanged'")
    buy.tap()
    expect(p.locator(".play-checkout")).to_contain_text("price changed")
    button("Refresh").tap()
    expect(buy).to_be_enabled()
    p.evaluate("mode='pending'")
    buy.tap()
    expect(p.locator(".play-checkout")).to_contain_text("Waiting for Apple")
    expect(buy).to_have_count(0)
    snap("apple-pending")
    p.evaluate("recover=true;dispatchEvent(new Event('xijie:store-changed'))")
    expect(p.locator(".play-checkout")).to_contain_text("+40 postage")
    assert p.evaluate("bought===3&&credits===1")
    snap("apple-credit")
    button("View order").tap()
    expect(p.locator(".checkout-receipt")).to_contain_text("40 postage units")
    expect(p.locator(".checkout-receipt")).to_contain_text("App Store")
    button("Request a refund from Apple").tap()
    expect(p.locator("body")).to_contain_text("sent to Apple for review")
    assert p.evaluate("refunds===1")
    expect(p.locator(".checkout-status h3")).to_have_text("Refund requested")
    snap("apple-refund")
    row.update(appStoreStatus="refunded", status="refunded", refundStatus="refunded",
               refund=dict(status="refunded", refundId=str(uuid4()), failureCode=None))
    button("Check refund status").tap()
    expect(p.locator("body")).to_contain_text("Refund confirmed")
    expect(button("Request a refund from Apple")).to_have_count(0)
    assert not errors, errors
    assert len(requests) >= 2
    p.close()


if __name__ == "__main__":
    root = Path(__file__).resolve().parents[2]
    with TemporaryDirectory(prefix="apple-ui-", dir=root) as directory:
        folder = Path(directory)
        (folder / "index.html").write_text('<meta name="viewport" content="width=device-width, initial-scale=1">'
                                           '<div id="root"></div><script type="module" src="/test.tsx"></script>', encoding="utf8")
        (folder / "test.tsx").write_text(ENTRY, encoding="utf8")
        (folder / "test.css").write_text("@import '../src/index.css';\n@source '../src/';", encoding="utf8")
        subprocess.run(["node", "--input-type=module", "-e", BUILD, str(folder)], cwd=root.parent, check=True)
        with ThreadingHTTPServer(("127.0.0.1", 0), partial(StaticApp, directory=str(folder / "dist"))) as server, sync_playwright() as pw:
            Thread(target=server.serve_forever, daemon=True).start()
            browser = pw.webkit.launch()
            try:
                verify(browser, f"http://127.0.0.1:{server.server_port}")
                print("PASS WebKit narrow screen, offer, cancel, price change, pending, recovery, receipt, refund")
            finally:
                browser.close()
                server.shutdown()
