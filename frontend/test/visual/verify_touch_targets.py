"""Check actual hit areas in an isolated test-mode build using synthetic local accounts.

Run with python frontend/test/visual/verify_touch_targets.py dist. These checks
exercise UI layout and events. They cannot verify Android or TalkBack itself.
"""
import json
import os
import sys
from uuid import uuid4
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from playwright.sync_api import expect, sync_playwright
from verify_world import StaticApp


def local_page(browser, origin, width, height, language, large=False, resident=True):
    page = browser.new_page(viewport={"width": width, "height": height}, device_scale_factor=1,
                            is_mobile=True, has_touch=True, locale=language, timezone_id="Asia/Shanghai",
                            reduced_motion="reduce", service_workers="block")
    page.set_default_timeout(5000)
    page.route("**/*", lambda r: r.continue_() if r.request.url.startswith(origin + "/") else r.abort())
    person = dict(id=1, localId=str(uuid4()), birthday='06-15', name="Kai", world="tide", avatar="", relation="Friend", accent="sky",
                  memories=[], stories=[], letters=[], life=[], unknowns=[], personality=[])
    fixture = {
        "elysium.lang.v1": language,
        "elysium.user.v1": dict(nick="Hazel", dial="", phone="", localLoginId="touch-fixture", postDraftSession=str(uuid4())),
        "elysium.account.v1.login.touch-fixture": dict(people=[person] if resident else [], large=large),
    }
    page.add_init_script("for (const [k,v] of Object.entries(" + json.dumps(fixture) +
                         ")) localStorage.setItem(k,JSON.stringify(v))")
    page.goto(origin)
    return page


def hit_test(page, selector):
    # Probe actual target ownership, including transparent range controls.
    rows = page.locator(selector).evaluate_all("""els => els
      .filter(el => el.getClientRects().length && !el.closest('[hidden],[inert]') &&
                     getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).pointerEvents !== 'none')
      .map(el=>{
        const {x,y,width:w,height:h}=el.getBoundingClientRect()
        const name=el.getAttribute('aria-label') || el.innerText || el.className
        const misses=[]
        for(const [dx,dy] of [[0,0],[22,0],[-22,0],[0,22],[0,-22],[16,16],[-16,16],[16,-16],[-16,-16]]) {
          const target=document.elementFromPoint(x+w/2+dx,y+h/2+dy)
          if (!el.contains(target)) misses.push([dx,dy,target?.tagName])
        }
        return {name,rect:[x,y,w,h].map(a=>Math.round(a*10)/10),misses}
      })""")
    assert rows, selector
    failures = [r for r in rows if min(r["rect"][2:]) < 47.9 or r["misses"]]
    print(page.viewport_size, selector, len(rows), "targets", failures, flush=True)
    assert not failures, failures
    return rows


def world(browser, origin, width, height, language):
    page=local_page(browser,origin,width,height,language,large=width<=320)
    page.locator(".app-bottom-nav button").filter(has_text="星图" if language=="zh-CN" else "Discover").first.tap()
    expect(page.locator(".atlas-root")).to_have_attribute("data-world","tide")
    page.locator('.atlas-planet-target[tabindex="0"]').tap(position={"x":85,"y":55})
    expect(page.locator(".visit-clock-folded")).to_be_visible(timeout=15000)
    hit_test(page, ".visit-clock button")
    page.locator(".visit-clock-info").tap()
    expect(page.locator(".visit-clock-play")).to_be_visible(timeout=15000)
    page.wait_for_function("document.fonts.status === 'loaded'")
    page.wait_for_timeout(350)
    hit_test(page,".visit-clock button,.visit-clock input")
    hit_test(page,".visit-header .visit-icon,.visit-center,.visit-shortcuts button")
    toggle=page.locator(".visit-clock-play")
    before=toggle.get_attribute("aria-pressed")
    # A transformed button can lose a tap between touchend and click even when
    # elementFromPoint and the resting 48px rectangle are both correct.
    for left, right in [(3, 45), (1, 47), (2, 46)]:
        toggle.tap(position={"x":left,"y":24})
        expect(toggle).to_have_attribute("aria-pressed","false" if before=="true" else "true")
        toggle.tap(position={"x":right,"y":24})
        expect(toggle).to_have_attribute("aria-pressed",before)
    season=page.locator(".visit-season-switch")
    season.tap()
    expect(season).to_have_attribute("aria-expanded","true")
    hit_test(page,".visit-seasons button")
    page.keyboard.press("Escape")
    expect(season).to_be_focused()
    expect(page.locator(".visit-clock input")).to_be_visible()
    page.close()


def settings_and_drafts(browser, origin):
    page=local_page(browser,origin,320,568,"en",large=True)
    get=page.locator
    button=lambda label: page.get_by_role("button",name=label,exact=True)
    get(".app-bottom-nav button").last.tap()
    get(".me-edit").tap()
    hit_test(page,".me-panel-heading button")
    expect(get(".me-account-form input")).to_have_value("Hazel")
    get(".me-account-form input").fill("Ash")
    get(".me-account-form button").tap()
    expect(get(".me-identity h1")).to_have_text("Ash")
    get(".me-edit").tap()
    button("Sign out").tap()
    button("Not now").tap()
    expect(get(".me-account-form input")).to_have_value("Ash")
    get(".me-panel-heading button").tap()
    get(".me-days").tap()
    button("Add a date").tap()
    field = get(".day-fields input")
    field.fill("Summer")
    get(".day-editor [data-context-close]").tap()
    button("Keep for this session").tap()
    expect(get(".date-row").filter(has_text="Summer")).to_have_count(0)
    button("Add a date").tap()
    expect(field).to_have_value("Summer")
    page.keyboard.press("Escape")
    button("Discard changes").tap()
    button("Add a date").tap()
    expect(field).to_have_value("")
    get(".day-editor [data-context-close]").tap()
    get(".dates-actions button").first.tap()
    expect(get(".letter-layout")).to_be_visible()
    hit_test(page,'.letter-layout button[aria-label="Close"]')
    get('.letter-layout button[aria-label="Close"]').tap()
    expect(get(".dates-actions button").first).to_be_focused()
    expect(get(".letter-layout")).to_have_count(0)
    get(".dates-header button").first.tap()
    get(".me-setting-row").filter(has_text="Language").tap()
    expect(get(".me-panel-content button")).to_have_count(2)
    get(".me-panel-content button").filter(has_text="简体中文").tap()
    expect(get(".me-identity h1")).to_have_text("Ash")
    expect(get(".me-setting-row").filter(has_text="语言")).to_be_visible()
    page.close()
    print("PASS settings, canceled sign out, paused and discarded dates, return to calendar, language",flush=True)


def new_user(browser, origin):
    page=local_page(browser,origin,320,568,"en",resident=False)
    get=page.locator
    get(".meet-cta").first.tap()
    expect(get(".seek-console-start")).to_be_visible()
    page.wait_for_timeout(350)
    hit_test(page,".seek-console-link,.seek-topbar button,.seek-console-start")
    get(".seek-console-link").tap(position={"x":20,"y":2})
    expect(get("[role=dialog]").last).to_be_visible()
    hit_test(page,'[role=dialog] button[aria-label="Close"]')
    get('[role=dialog] button[aria-label="Close"]').last.tap()
    expect(get(".seek-console-start")).to_be_visible()
    page.close()


def main():
    root=Path(sys.argv[1] if len(sys.argv)>1 else 'dist').resolve()
    assert (root/"index.html").is_file()
    with ThreadingHTTPServer(("127.0.0.1",0),partial(StaticApp,directory=str(root))) as server,sync_playwright() as p:
        Thread(target=server.serve_forever,daemon=True).start()
        browser=p.chromium.launch(channel=os.getenv('PLAYWRIGHT_CHANNEL'),args=["--enable-unsafe-swiftshader"])
        origin=f"http://127.0.0.1:{server.server_port}"
        try:
            new_user(browser,origin)
            settings_and_drafts(browser,origin)
            for size in [(390,844,'zh-CN'),(412,915,'en'),(320,568,'en'),(844,390,'en')]:
                world(browser,origin,*size)
        finally:
            browser.close()
            server.shutdown()


if __name__=="__main__":
    main()
