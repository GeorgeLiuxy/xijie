"""Measure cold entry, the first tap on a conversation and a repeat tap.

Run with one or two service builds. Each round uses clean Chromium contexts,
alternating the build order. The local fixture adds fixed latency per request,
without modelling bandwidth or Android hardware. No live account or traffic.
"""
import argparse
import asyncio
import json
import statistics
from collections import Counter
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4
from playwright.async_api import async_playwright, expect

ORIGIN = 'http://127.0.0.1:12473'
OPEN = '/v1/sessions/current'
PROVIDERS = '/v1/auth/providers'


async def sample(browser, build, signed_in, delay, slow, fault=None, compose=False):
    page = await browser.new_page(locale='zh-CN', viewport={'width': 390, 'height': 844},
                                  is_mobile=True, has_touch=True, service_workers='block')
    page.set_default_timeout(12000)
    aid, sid, pid, wid, cid, mid = [str(uuid4()) for _ in range(6)]
    now = '2026-12-10T02:00:00.000Z'
    person = dict(id=pid, worldId=wid, displayName='小雨', relationship='Friend', version=1, createdAt=now)
    message = dict(id=mid, kind='text', author=dict(kind='persona', personId=pid, displayName='小雨',
                   aiGenerated=True), text='你还记得那盏灯吗？', createdAt=now, version=1, sequence='1', conversationId=cid)
    summary = dict(kind='direct', personId=pid, conversationId=cid, title='小雨', lastActivityAt=now,
                   lastMessage=dict(message, preview=message['text']))
    history = f'/v1/conversations/{cid}/messages'
    calls, errors = Counter(), []
    release_directory = asyncio.Event()
    early_inbox = asyncio.Event()
    release_binding = asyncio.Event()
    history_ready = asyncio.Event()
    page.on('pageerror', lambda error: errors.append(str(error)))

    async def handle(route):
        req = route.request
        path = urlsplit(req.url).path
        if not req.url.startswith(ORIGIN + '/'):
            return await route.abort()
        calls[req.method, path] += 1
        if delay:
            await asyncio.sleep(delay / 1000)
        if page.is_closed():
            return
        if not path.startswith('/v1/'):
            file = (build / (path.lstrip('/') or 'index.html')).resolve()
            if not file.is_relative_to(build) or not file.is_file():
                return await route.fulfill(status=404)
            mime = {'.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html'}
            return await route.fulfill(path=file, content_type=mime.get(file.suffix))
        meta = dict(nextCursor=None)
        if path == PROVIDERS:
            data = []
            meta['loginPolicy'] = dict(revision=1, channels=['account', 'guest'], preferred='account',
                                       registration='open', maintenance=False, resetEnabled=False)
        elif path == OPEN:
            if not signed_in:
                return await route.fulfill(status=401, json={'error': {'code': 'UNAUTHENTICATED'}})
            data = dict(id=sid, accountId=aid, expiresAt='2099-12-10T12:00:00Z')
        elif path in ('/v1/accounts/me', '/v1/conversations', history):
            if not signed_in or req.headers.get('x-xijie-expected-session') != sid:
                errors.append(f'Unverified {req.method} {path}')
                return await route.fulfill(status=401)
            if path == '/v1/accounts/me':
                data = dict(id=str(uuid4()) if fault == 'account' else aid, displayName='Ari',
                            capabilities=dict(privateStoryDrafts=True))
            elif path == history:
                data = [message]
                meta['afterCursor'] = 'confirmed-tail'
                if compose:
                    await route.fulfill(json=dict(data=data, meta=meta))
                    history_ready.set()
                    return
            else:
                if compose and req.method == 'POST':
                    await release_binding.wait()
                if fault and req.method == 'GET' and calls['GET', path] == 1:
                    stale = dict(summary, lastMessage=dict(message, preview='EARLY_PRIVATE_DATA'))
                    await route.fulfill(json=dict(data=[stale], meta=meta))
                    early_inbox.set()
                    return
                data = [summary] if req.method == 'GET' else dict(id=cid, personId=pid, kind='direct', canSend=True)
        elif path == '/v1/persons':
            if fault:
                await release_directory.wait()
                if fault == 'denied':
                    return await route.fulfill(status=403, json={'error': {'code': 'FORBIDDEN'}})
            data = [person]
        elif path == '/v1/worlds':
            data = [dict(id=wid, code='tide', enabled=True)]
        elif path == '/v1/operations/resolve':
            return await route.fulfill(json=dict(campaign=None))
        else:
            data = []
            if path == '/v1/accounts/me/consents':
                meta.update(directChatModelAvailable=True)
        return await route.fulfill(json=dict(data=data, meta=meta))

    pending_requests = set()
    closing = False

    async def tracked(route):
        if closing:
            return await route.abort()
        task = asyncio.current_task()
        pending_requests.add(task)
        try:
            await handle(route)
        finally:
            pending_requests.discard(task)

    await page.route('**/*', tracked)
    if slow:
        await page.add_init_script("Object.defineProperty(navigator,'connection',{value:{effectiveType:'3g', saveData:true}})")
    await page.add_init_script("""
      const marks = window.marks = {}, visible = (key, selector, start = 0) => {
        const measure = () => {
          if (!document.querySelector(selector)?.getClientRects().length) return requestAnimationFrame(measure)
          requestAnimationFrame(() => { marks[key] = performance.now() - start })
        }
        requestAnimationFrame(measure)
      }
      new MutationObserver(changes => {
        if (document.body?.textContent.includes('EARLY_PRIVATE_DATA')) marks.leak = true
        if (!marks.preview && document.querySelector('.meet-conversation')?.textContent.includes('你还记得那盏灯吗？')) {
          marks.preview = performance.now()
        }
      }).observe(document, {childList:true,subtree:true,characterData:true})
      visible('entry', '.meet-conversation, .auth-account-start:not(:disabled)')
      let taps = 0
      addEventListener('pointerup', e => {
        if (!e.target.closest('.meet-conversation')) return
        const prefix = taps++ ? 'repeat' : 'first'
        marks[prefix+'Tap'] = e.timeStamp
        visible(prefix+'Input', '.chat-entry-input', e.timeStamp)
        visible(prefix+'History', '.chat-message-bubble', e.timeStamp)
      }, true)
    """)
    try:
        await page.goto(ORIGIN, wait_until='commit')
        if fault:
            if fault == 'account':
                await expect(page.locator('.auth-root')).to_be_visible()
                assert not calls['GET', '/v1/persons'] and not calls['GET', '/v1/conversations']
            else:
                await asyncio.wait_for(early_inbox.wait(), timeout=5)
                await expect(page.get_by_text('正在加载联系人…', exact=True)).to_be_visible()
                await expect(page.locator('.meet-conversation')).to_have_count(0)
                if fault != 'denied':
                    await page.evaluate('event => window.dispatchEvent(new Event(event))', fault)
                release_directory.set()
                if fault == 'denied':
                    await expect(page.get_by_text('暂时无法加载联系人。', exact=True)).to_be_visible()
                    assert calls['GET', '/v1/conversations'] == 1
                else:
                    await expect(page.locator('.meet-conversation').first).to_contain_text(message['text'])
                    assert calls['GET', '/v1/conversations'] == 2
            assert not await page.evaluate('!!marks.leak') and not errors
            assert not calls['GET', history] and not calls['POST', '/v1/conversations']
            print('PASS', fault, 'no unverified preview')
            return
        await page.wait_for_function('!!marks.entry')
        entry_scripts = await page.evaluate("performance.getEntriesByType('resource').filter(e => e.name.endsWith('.js')).length")
        if signed_in:
            row = page.locator('.meet-conversation').first
            await expect(row).to_contain_text(message['text'])
            assert not calls['GET', history] and not calls['POST', '/v1/conversations'], 'Read chat before the tap'
            assert calls['GET', '/v1/conversations'] == 1, 'Repeated the inbox request'
            if compose:
                await row.tap()
                await asyncio.wait_for(history_ready.wait(), timeout=5)
                field = page.locator('.chat-entry-input')
                await expect(field).to_be_editable()
                await field.fill('我刚好经过那里')
                await expect(page.locator('.chat-message-bubble')).to_have_count(0)
                release_binding.set()
                await expect(page.locator('.chat-message-bubble').first).to_contain_text(message['text'])
                await expect(field).to_have_value('我刚好经过那里')
                assert calls['GET', history] == calls['POST', '/v1/conversations'] == 1
                assert not calls['POST', history] and not errors
                print('PASS editable unsent draft before verification, history withheld until binding')
                return
            for key in ('first', 'repeat'):
                await row.tap()
                await page.wait_for_function("k=>marks[k+'History']>0 && marks[k+'Input']>0", arg=key)
                await expect(page.locator('.chat-message-bubble').first).to_contain_text(message['text'])
                if key == 'first':
                    await page.locator('.chat-topbar button').first.tap()
                    await expect(row).to_be_visible()
            assert calls['GET', history] == calls['POST', '/v1/conversations'] == 1, calls
        else:
            await expect(page.locator('.auth-account-start')).to_be_enabled()
            assert not calls['GET', '/v1/accounts/me'] and not calls['GET', '/v1/persons']
        assert calls['GET', OPEN] == calls['GET', PROVIDERS] == 1, calls
        assert not errors, errors
        events = await page.evaluate("""() => performance.getEntriesByType('resource')
          .filter(e => e.name.startsWith(location.origin+'/'))
          .map(e => [new URL(e.name).pathname, Math.round(e.startTime), Math.round(e.responseEnd)])""")
        marks = await page.evaluate("window.marks")
        marks['sessionStart'] = next(start for path, start, _ in events if path == OPEN)
        marks['entryScripts'] = entry_scripts
        if signed_in:
            marks['readStart'] = next(start for path, start, _ in events if path == history) - marks.pop('firstTap')
            del marks['repeatTap']
        return {k: round(v) for k,v in marks.items()}, events
    finally:
        release_binding.set()
        release_directory.set()
        # Keep routing isolated until all delayed fixture responses finish.
        closing = True
        try:
            if pending_requests:
                await asyncio.gather(*pending_requests)
        finally:
            await page.close()


async def run(args):
    results = {str(build): {'signin': [], 'home': []} for build in args.builds}
    async with async_playwright() as pw:
        browser = await pw.chromium.launch()
        if args.isolation:
            for path in args.builds:
                for fault in ['account', 'denied', 'xijie:consents-changed', 'xijie:reported-message-hidden']:
                    await sample(browser, path.resolve(), True, 0, True, fault)
                await sample(browser, path.resolve(), True, 0, True, compose=True)
            await browser.close()
            return
        for i in range(args.rounds):
            for path in (args.builds[::-1] if i % 2 else args.builds):
                for signed_in, key in [(False, 'signin'), (True, 'home')]:
                    timings, events = await sample(browser, path.resolve(), signed_in, args.delay, args.slow)
                    if args.trace and i == 0:
                        print(json.dumps({str(path)+' '+key: events}))
                    results[str(path)][key].append(timings)
        await browser.close()
    for path, cases in results.items():
        median = {name: {key: statistics.median(row[key] for row in rows) for key in rows[0]} for name, rows in cases.items()}
        print(json.dumps(dict(build=path, delay=args.delay, saveData=args.slow, rounds=args.rounds, median=median, samples=cases)))


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('builds', type=Path, nargs='+')
    parser.add_argument('--rounds', type=int, default=3)
    parser.add_argument('--delay', type=int, default=120)
    parser.add_argument('--trace', action='store_true')
    parser.add_argument('--slow', action='store_true')
    parser.add_argument('--isolation', action='store_true')
    asyncio.run(run(parser.parse_args()))
