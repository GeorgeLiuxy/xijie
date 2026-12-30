"""Measure WebGL command submission, not physical display latency, in mobile Chromium.
python frontend/test/visual/measure_panorama.py PREVIEW_FOLDER [other-preview-folder ...]
"""
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
import sys, json, statistics, time
from playwright.sync_api import sync_playwright
from verify_world import StaticApp

class Timed(StaticApp):
    delay = 0
    def do_GET(self):
        if self.path.endswith(('tide-night.webp','tide-sunset.webp')):
            time.sleep(self.delay)
        super().do_GET()

def check(browser, origin):
    page = browser.new_page(viewport={'width':390, 'height':844},has_touch=True,is_mobile=True,
        device_scale_factor=1, locale='zh-CN', reduced_motion='reduce')
    page.route('**/*',lambda r:r.continue_() if r.request.url.startswith(origin+'/') else r.abort())
    person = dict(id=1,name="阿澄",world="tide",avatar="",relation="朋友",accent="sky",
        memories=[],stories=[],letters=[],life=[],unknowns=[],personality=[])
    seed = {"elysium.user.v1":dict(nick="小禾",dial="",phone="",localLoginId="perf"),
        "elysium.account.v1.login.perf":dict(people=[person])}
    page.add_init_script('for(const [k,v] of Object.entries('+json.dumps(seed)+'))localStorage.setItem(k,JSON.stringify(v));'+"""
    window.m={draws:[],uploads:[],tasks:[]}
    new PerformanceObserver(l=>m.tasks.push(...l.getEntries().map(e=>[e.startTime,e.duration]))).observe({type:'longtask'})
    const proto=WebGL2RenderingContext.prototype;
    const draw=proto.drawArrays;
    proto.drawArrays=function(...args){if(this.canvas.classList.contains('world-panorama'))m.draws.push(performance.now());return draw.apply(this,args)}
    const upload=proto.texImage2D;
    proto.texImage2D=function(...args){if(args.length==6&&this.canvas.classList.contains('world-panorama'))m.uploads.push([performance.now(),args[5].naturalWidth||args[5].width]);return upload.apply(this,args)}
    document.addEventListener('click',e=>{if(e.target.closest('.atlas-planet-target'))m.clicked=performance.now()},true)
    document.addEventListener('click',e=>{if(e.target.closest('.visit-header button'))m.exit=performance.now()},true)
    new MutationObserver(()=>{
      if(!m.clicked)return;
      if(m.exit&&!m.returned&&document.querySelector('.atlas-root'))m.returned=performance.now();
      if(!m.room&&document.querySelector('.world-place')) m.room=performance.now()
      if(!m.ready&&document.querySelector('.world-place[data-panorama=true]'))m.ready=performance.now()
    }).observe(document,{childList:true,subtree:true,attributes:true,attributeFilter:['data-panorama']})
    """)
    page.goto(origin)
    page.locator('.app-bottom-nav button').nth(2).tap()
    page.locator('.atlas-planet-target[tabindex="0"]').tap(position={'x':85,'y':55})
    page.wait_for_function('m.ready&&m.draws.length', timeout=12000)
    page.wait_for_function('m.uploads.length>=3', timeout=12000)
    page.wait_for_timeout(170)
    metric=page.evaluate("""() => {
      const ms=t=>Math.round(t-m.clicked), before=m.uploads.filter(a=>a[0]<=m.draws[0]);
      return {route:ms(m.room), first:ms(m.draws[0]), ready:ms(m.ready), uploads:before.length,
        longest:Math.max(0,...m.tasks.filter(e=>e[0]>=m.clicked-10&&e[0]<=m.ready).map(e=>e[1]))}
    }""")
    page.locator('.visit-clock-info').tap()
    page.locator('.visit-times button').first.tap()
    page.wait_for_function("document.querySelector('.visit-clock time')?.textContent==='00:00'")
    page.locator('.visit-header button').first.tap()
    page.locator('.atlas-root').wait_for()
    metric["back"]=page.evaluate("Math.round(m.returned-m.exit)")
    page.close()
    return metric

with sync_playwright() as pw:
    browser=pw.chromium.launch(args=['--enable-unsafe-swiftshader'])
    for root in sys.argv[1:]:
        with ThreadingHTTPServer(('127.0.0.1',0),partial(Timed,directory=str(Path(root).resolve()))) as http:
            Thread(target=http.serve_forever,daemon=True).start()
            for delay in [0,.7]:
                Timed.delay=delay
                results=[]
                for i in range(3):
                    result=check(browser,'http://127.0.0.1:'+str(http.server_port))
                    results.append(result)
                    print(root,delay,result,flush=True)
                print('median',root,delay,{k:statistics.median(v[k] for v in results) for k in results[0]},flush=True)
            http.shutdown()
    browser.close()
