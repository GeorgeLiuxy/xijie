"""Measure actual touch navigation against a service build and isolated HTTP fixtures.

python frontend/test/visual/verify_mobile_latency.py path/to/build [--baseline] [--contacts 24] [--rounds 6]
Timings end at the animation frame after the first frame with the requested UI.
They include emulated HTTP latency, not an estimate of real device or WAN speed.
"""
import argparse
import asyncio
import json
import statistics
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4
from playwright.async_api import async_playwright, expect
from verify_world import StaticApp


async def run(origin, options):
    account, session, world = [str(uuid4()) for _ in range(3)]
    now = '2026-12-10T02:00:00.000Z'
    people = [dict(id=str(uuid4()), worldId=world, displayName='小雨'+str(i), relationship='Friend',
                   version=1, createdAt=now) for i in range(options.contacts)]
    pid = people[0]['id']
    cid, mid = str(uuid4()), str(uuid4())
    message = dict(id=mid, kind='text', author=dict(kind='persona', personId=pid, displayName='小雨0',
                   aiGenerated=True), text='你还记得那盏灯吗？', createdAt=now, version=1, sequence='1', conversationId=cid)
    summary = dict(kind='direct', personId=pid, conversationId=cid, title='小雨0', lastActivityAt=now,
                   lastMessage=dict(message, preview=message['text']))
    memory_ids = {p['id']: str(uuid4()) for p in people}
    # A gift in the transcript must still activate its ledger after plain
    # conversations stopped fetching it in the background.
    gift_visible = False
    delivery = dict(id=str(uuid4()), personId=pid, conversationId=cid, version=1, quantity=1, note='给你一束花',
        source='voucher', cost=0, status='arrived', createdAt=now, scheduledArrivalAt=now, arrivedAt=now,
        failedAt=None, debitTransactionId=str(uuid4()), reversalTransactionId=None,
        personSnapshot=dict(id=pid, displayName='小雨0', worldId=world, version=1, worldVersion=1, accessVersion=1, audience='person'),
        giftSnapshot=dict(id='flowers', version=1, name='一束鲜花', en='Flowers', category='care', icon='flower-2',
            cost=3, unitPostage=3, effect='prop', outcome='窗边鲜花', outcomeEn='Flowers by the window',
            audience=['person'], stackable=True, available=True, render='flower', acceptsVoucher=True))
    parcel = dict(id=str(uuid4()), conversationId=cid, sequence='2', version=1, createdAt=now, kind='gift',
                  text='', author=dict(kind='self'), gift=dict(deliveryId=delivery['id'], **delivery), canSuggestMemory=False)
    author = people[-1]['id']
    echo = dict(id=str(uuid4()), kind='memory_echo', personId=author, worldId=world,
                author=dict(kind='persona', personId=author, displayName='小雨', aiGenerated=True),
                worldSnapshot=dict(id=world, code='tide', displayName='潮汐回廊', enabled=True, catalogVersion=1),
                sourceMemoryId=memory_ids[author], sourceMemoryVersion=1,
                sourceMemory=dict(personId=author, memoryId=memory_ids[author], version=1, excerpt='路灯亮了'),
                body='傍晚的光落在窗边。', mediaIds=[], reactionCount=0, commentCount=0, reactedByMe=False,
                reactionPreview=[], commentPreview=[], createdAt=now, version=1)
    reads, errors, calls = [], [], []
    openings, pages = [], []
    hold_memory, release_memory = asyncio.Event(), asyncio.Event()
    latency = options.latency / 1000
    async def handle(route):
        req = route.request
        path = urlsplit(req.url).path
        if not req.url.startswith(origin+'/'):
            return await route.abort()
        if not path.startswith('/v1/'):
            return await route.continue_()
        calls.append(path)
        meta = dict(nextCursor=None)
        if path == '/v1/sessions/current':
            data = dict(id=session, accountId=account, expiresAt='2099-12-10T12:00:00Z')
        elif path == '/v1/accounts/me':
            data = dict(id=account, displayName='测试', capabilities=dict(privateStoryDrafts=True))
        elif path == '/v1/accounts/me/consents':
            data = []
            meta.update(directChatModelAvailable=True)
        elif path == '/v1/operations/resolve':
            return await route.fulfill(json={'campaign':None})
        elif path == '/v1/persons':
            data = people
        elif path == '/v1/worlds':
            data = [dict(id=world, code='tide', enabled=True)]
        elif path == '/v1/worlds/'+world:
            data = dict(id=world, code='tide', enabled=True)
        elif path == '/v1/notifications':
            data = []
            meta.update(totalCount=0, unreadCount=0)
        elif path == '/v1/gift-deliveries':
            data = [delivery] if gift_visible else []
        elif path == '/v1/feed':
            data = [echo]
        elif path == '/v1/conversations':
            if req.method == 'GET':
                data = [summary]
            else:
                assert req.post_data_json['personId']==pid
                openings.append(pid)
                await asyncio.sleep(latency)
                data = dict(id=cid, personId=pid, kind='direct', canSend=True)
        elif path.endswith('/messages'):
            assert path == '/v1/conversations/'+cid+'/messages' and req.method == 'GET'
            assert req.headers.get('x-xijie-expected-session')==session
            query = parse_qs(urlsplit(req.url).query)
            assert query['limit'] == ['50']
            direction = query['direction'][0]
            pages.append(direction)
            await asyncio.sleep(latency)
            meta.update(afterCursor='confirmed-tail')
            if direction == 'newer':
                assert query['cursor'] == ['confirmed-tail']
                data = []
            else:
                assert direction == 'older'
                data = [message, parcel] if gift_visible else [message]
        elif path.endswith('/memories'):
            target = path.split('/')[3]
            reads.append(target)
            if hold_memory.is_set():
                await release_memory.wait()
                return await route.fulfill(status=503, json={'error':{'code':'DEPENDENCY_UNAVAILABLE'}})
            await asyncio.sleep(.08)
            data = [dict(id=memory_ids[target], personId=target, origin='manual', version=1,
                         title='那盏灯' if target == pid else '另一位的珍藏', body='路灯亮了', confirmedAt=now)]
        else:
            data = []
        await route.fulfill(json={'data':data,'meta':meta})

    async with async_playwright() as pw:
        browser = await pw.chromium.launch()
        page = await browser.new_page(locale='zh-CN', is_mobile=True, has_touch=True,
                                      viewport={'width':390,'height':844})
        page.set_default_timeout(7500)
        page.on('pageerror', lambda error: errors.append(str(error)))
        await page.route('**/*', handle)
        await page.add_init_script("""
        window.probe = selectors => {
          window.result = null
          addEventListener('pointerup', e => {
            const t = e.timeStamp, found = {}
            function observe() {
              for (const key of selectors) {
                const el = document.querySelector(key)
                if (!(key in found) && el && el.getClientRects().length) {
                  found[key] = null
                  requestAnimationFrame(() => {
                    found[key] = performance.now() - t
                    if (selectors.every(k => found[k] > 0)) window.result = found
                  })
                }
              }
              if (!selectors.every(k => k in found)) requestAnimationFrame(observe)
            }
            requestAnimationFrame(observe)
          }, {once:true, capture:true})
        }""")
        await page.goto(origin)
        row = page.locator('.meet-conversation').first
        await expect(row).to_contain_text(message['text'])
        await page.wait_for_timeout(5600)
        idle_reads = len(reads)
        idle_calls = len(calls)
        reads.clear()
        results = []
        async def tap(button, *targets):
            await page.evaluate('(selectors)=>window.probe(selectors)', list(targets))
            await button.tap()
            await page.wait_for_function('!!window.result')
            measured = await page.evaluate('window.result')
            return [round(measured[t]) for t in targets]
        for attempt in range(options.rounds):
            shell, history = await tap(row, '.chat-entry-input', '.chat-message-bubble')
            await expect(page.locator('.chat-message-bubble').first).to_contain_text(message['text'])
            if not attempt:
                await page.wait_for_timeout(5500 + options.latency)
                chat_reads = len(reads)
                if not options.baseline:
                    assert set(reads) <= {pid}, 'Chat requested unrelated private memories'
                    assert '/v1/notifications' in calls
                    assert not set(calls).intersection(['/v1/gift-deliveries','/v1/received-gifts','/v1/gift-delivery-photos'])
                    assert sum(p.endswith('/call-sessions') for p in calls) == 1
                    assert pages[:2] == ['older','newer'], 'Idle chat refetched the first page'
            elif attempt == 1 and not options.baseline:
                assert len(openings) == 1, 'Reopening repeated the verified binding'
                assert pages.count('older') == 1, 'Reopening fetched cached messages'
            back, = await tap(page.locator('.chat-topbar button').first, '.meet-conversation')
            await expect(row).to_contain_text(message['text'])
            tabs = page.locator('.app-bottom-nav button')
            me, = await tap(tabs.last, '.me-page')
            home, = await tap(tabs.first, '.meet-conversation')
            await expect(row).to_contain_text(message['text'])
            results.append(dict(shell=shell, history=history, back=back, me=me, home=home))
        measured_openings, measured_pages = len(openings), pages.copy()
        if not options.baseline:
            reads.clear()
            feeds = calls.count('/v1/feed')
            await page.locator('.app-bottom-nav button').nth(1).tap()
            await expect(page.get_by_text(echo['body'], exact=True)).to_be_visible()
            assert reads == [author], 'Feed did not limit reads to the source of its echo'
            assert calls.count('/v1/feed') == feeds + 1, 'Loading a memory refetched the feed'
            # A cold profile must never present a slow or failed read as a zero count.
            await page.reload()
            await expect(row).to_contain_text(message['text'])
            reads.clear()
            hold_memory.set()
            await row.tap()
            await page.locator('.chat-profile-link').first.tap()
            count = page.get_by_role('button', name='记忆 —')
            await expect(count).to_be_visible()
            await count.tap()
            state = page.locator('[role="status"][data-memory-state]')
            memory = page.get_by_text('那盏灯', exact=True)
            other = page.get_by_text('另一位的珍藏', exact=True)
            await expect(state).to_be_visible()
            await expect(state).to_have_attribute('data-memory-state', 'loading')
            await expect(memory).to_have_count(0)
            await expect(other).to_have_count(0)
            release_memory.set()
            await expect(state).to_have_attribute('data-memory-state', 'error')
            await expect(state).to_be_visible()
            assert (await state.inner_text()).strip(), 'The error must be readable'
            await expect(memory).to_have_count(0)
            await expect(other).to_have_count(0)
            assert reads == [pid], 'The failed read must belong only to this person'
            hold_memory.clear()
            await page.evaluate("window.dispatchEvent(new Event('focus'))")
            await expect(memory).to_be_visible()
            await expect(state).to_have_count(0)
            await expect(other).to_have_count(0)
            assert reads == [pid, pid], 'Expected one read and a single recovery for the same person'
            gift_visible = True
            await page.reload()
            await expect(row).to_contain_text(message['text'])
            calls.clear()
            await row.tap()
            await expect(page.locator('.gm-card')).to_contain_text('一束鲜花')
            assert '/v1/gift-deliveries' in calls and '/v1/gift-delivery-photos' not in calls
            # A memory search is a side trip. Keep the exact home query, its list position
            # and the invoking button, including when neither scope has a match.
            await page.locator('.chat-topbar button').first.tap()
            await page.get_by_role('button', name='搜索人物或消息', exact=True).tap()
            field = page.locator('.meet-search input')
            clear = page.get_by_role('button', name='清除搜索', exact=True)
            for query in ['  不存在的查询  ', '小雨']:
                await field.fill(query)
                if query == '小雨':
                    await expect(page.locator('.meet-home-list .meet-conversation').first).to_be_visible()
                else:
                    await expect(page.get_by_text('没有找到匹配的会话')).to_be_visible()
                await expect(clear).to_have_count(1)
                link = page.get_by_role('button', name='用「'+query.strip()+'」搜珍藏', exact=True)
                await link.scroll_into_view_if_needed()
                scroller = page.locator('.meet-home-list')
                offset = await scroller.evaluate('el => el.scrollTop')
                await link.tap()
                await expect(page.locator('.atlas-directory-empty')).to_be_visible()
                await expect(clear).to_have_count(1)
                await page.locator('.atlas-clue-close').tap()
                await expect(field).to_have_value(query)
                await expect(link).to_be_focused()
                await page.wait_for_function('y => Math.abs(document.querySelector(".meet-home-list").scrollTop - y) < 2', arg=offset)
                await clear.tap()
                await expect(field).to_have_value('')
                await expect(field).to_be_focused()
        await browser.close()
        assert not errors, errors
        print(json.dumps(dict(contacts=options.contacts, latency=options.latency, homeMemoryReads=idle_reads,
            chatMemoryReads=chat_reads, homeRequests=idle_calls, samples=results,
            openings=measured_openings, messagePages=measured_pages,
            median={k:statistics.median(row[k] for row in results) for k in results[0]})))
        if not options.baseline:
            assert idle_reads == 0 and 1 <= chat_reads <= 2


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('build', type=Path)
    parser.add_argument('--contacts', type=int, default=24)
    parser.add_argument('--rounds', type=int, default=6)
    parser.add_argument('--latency', type=int, default=180)
    parser.add_argument('--baseline', action='store_true')
    options = parser.parse_args()
    assert (options.build/'index.html').is_file()
    with ThreadingHTTPServer(('127.0.0.1',0),partial(StaticApp,directory=str(options.build.resolve()))) as server:
        Thread(target=server.serve_forever,daemon=True).start()
        try:
            asyncio.run(run('http://127.0.0.1:'+str(server.server_port),options))
        finally:
            server.shutdown()
