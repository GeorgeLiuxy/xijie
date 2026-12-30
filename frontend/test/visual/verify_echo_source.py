"""Touch checks on an isolated service build. All API responses are local fixtures.

python frontend/test/visual/verify_echo_source.py path/to/build [--screenshots path/to/output]
"""
import argparse
import asyncio
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit
from uuid import uuid4

from playwright.async_api import async_playwright, expect
from verify_world import StaticApp
from consent_fixture import ConsentFixture


async def verify(browser, origin, locale, screenshots, compact):
    zh = locale == 'zh-CN'
    page = await browser.new_page(locale=locale, is_mobile=True, has_touch=True, reduced_motion='reduce',
                                  timezone_id='Asia/Shanghai',
                                  viewport={'width': 320, 'height': 568} if compact else
                                  {'width': 390 if zh else 320, 'height': 844 if zh else 640})
    page.set_default_timeout(7500)
    await page.clock.set_fixed_time('2026-12-12T10:08:00+08:00')
    theme = 'day' if zh else 'night'
    await page.add_init_script(f"localStorage.setItem('elysium.v1', JSON.stringify({{theme:'{theme}',large:{str(compact).lower()}}}))")
    account, session, world, pid, cid, mid, memory_id, job, candidate = [str(uuid4()) for _ in range(9)]
    consents = ConsentFixture(session, ('privacy_notice', 'private_story_storage', 'ai_text_processing', 'production_model_execution'))
    consents.flags['memorySuggestionModelAvailable'] = True
    now = '2026-12-12T02:00:00.000Z'
    person = dict(id=pid, worldId=world, displayName='阿澄' if zh else 'Kai',
                  relationship='朋友' if zh else 'Friend', version=1, createdAt=now)
    author = dict(kind='persona', personId=pid, displayName=person['displayName'], aiGenerated=True)
    reply = '瓜还没切，你就站在旁边等着了。' if zh else 'You were waiting before I even cut the melon.'
    message = dict(id=mid, conversationId=cid, author=author, kind='text', sequence='1',
                   version=1, createdAt=now, text=reply)
    summary = dict(kind='direct', personId=pid, conversationId=cid, title=person['displayName'],
                   lastActivityAt=now, lastMessage=dict(message, preview=reply))
    excerpt = '每到夏天，你就把西瓜最中间那一勺挖给我。' if zh else 'Each summer you saved me the sweetest bite.'
    private = '还会把小银勺提前放进冰箱。' if zh else 'You even chilled the little silver spoon first.'
    title = '夏天的第一勺' if zh else 'The first bite of summer'
    memory = dict(id=memory_id, personId=pid, origin='manual', version=1, title=title,
                  body=excerpt + '\n' + private, confirmedAt=now)
    post = dict(mediaIds=[], reactionCount=0, commentCount=0, reactedByMe=False,
                reactionPreview=[], commentPreview=[], version=1)
    echo = dict(post, id=str(uuid4()), createdAt=now, kind='memory_echo', personId=pid, author=author,
                worldId=world, worldSnapshot=dict(id=world, code='tide', displayName='潮汐回廊',
                enabled=True, catalogVersion=1), sourceMemoryId=memory_id, sourceMemoryVersion=1,
                sourceMemory=dict(personId=pid, memoryId=memory_id, version=1, excerpt=excerpt),
                body='刚刚切了个西瓜。最中间那一勺，还是给你留着。' if zh else 'I saved you the middle of the melon.')
    other = dict(person, id=str(uuid4()), displayName='小林' if zh else 'Lin')
    other_text = '窗台上的那盆薄荷。' if zh else 'The mint on the windowsill.'
    other_memory = dict(memory, id=str(uuid4()), personId=other['id'], title=other_text, body=other_text)
    other_echo = dict(echo, id=str(uuid4()), createdAt='2026-12-11T02:00:00.000Z', personId=other['id'],
                      author=dict(author, personId=other['id'], displayName=other['displayName']),
                      sourceMemoryId=other_memory['id'], body='薄荷长大了。' if zh else 'The mint has grown.',
                      sourceMemory=dict(personId=other['id'], memoryId=other_memory['id'], version=1, excerpt=other_text))
    unavailable = set()
    # Place the echo well down the list, with more below it, to exercise return position.
    notes = ['去湖边走了一圈。', '今天买了今年第一只西瓜。', '雨总算停了。', '阳台的薄荷又长高了一点。', '早安。'] if zh else [
        'Walked around the lake.', 'First melon of the summer.', 'The rain finally stopped.',
        'The mint on my balcony grew another inch.', 'Good morning.']
    entries = [dict(post, id=str(uuid4()), createdAt=f'2026-12-12T0{hour}:{minute:02}:00.000Z',
                    kind='user', author=dict(kind='self'), body=note)
               for note, (hour, minute) in zip(notes, [(0, 12), (1, 41), (2, 2), (2, 4), (2, 6)])]
    draft = '那年夏天，我总等着第一勺西瓜。' if zh else 'That summer I waited for the first bite of melon.'
    edited = '我想留下自己的写法。' if zh else 'I would like to keep my own words.'
    memories = f'/v1/persons/{pid}/memories'
    candidates = f'/v1/persons/{pid}/memory-candidates'
    errors, reads, saves, writes = [], [], [], []
    waiting, release = asyncio.Event(), asyncio.Event()
    source_waiting, source_release = asyncio.Event(), asyncio.Event()
    source_release.set()
    page.on('pageerror', lambda error: errors.append(str(error)))

    async def handle(route):
        req = route.request
        path = urlsplit(req.url).path
        if not req.url.startswith(origin + '/'):
            return await route.abort()
        if not path.startswith('/v1/'):
            return await route.continue_()
        if req.method != 'GET':
            writes.append((req.method, path))
        data, meta = [], dict(nextCursor=None)
        if path == '/v1/sessions/current':
            data = dict(id=session, accountId=account, expiresAt='2099-12-10T12:00:00Z')
        elif path == '/v1/accounts/me':
            data = dict(id=account, displayName='小禾' if zh else 'Ari', capabilities=dict(privateStoryDrafts=True))
        elif path == '/v1/accounts/me/consents':
            assert req.method == 'GET'
            meta.update(consents.meta())
        elif path == '/v1/policies/current':
            data = consents.policy_list('zh-CN' if zh else 'en')
        elif path == '/v1/operations/resolve':
            return await route.fulfill(json={'campaign': None})
        elif path == '/v1/persons':
            data = [person, other]
        elif path == '/v1/worlds':
            data = [dict(id=world, code='tide', enabled=True)]
        elif path == '/v1/notifications':
            meta.update(totalCount=0, unreadCount=0)
        elif path == '/v1/feed':
            data = [echo, *entries, other_echo]
        elif path == '/v1/conversations':
            data = [summary] if req.method == 'GET' else dict(id=cid, personId=pid, kind='direct', canSend=True)
        elif path == f'/v1/conversations/{cid}/messages':
            data = [message]
        elif req.method == 'GET' and path.endswith('/memories') and path.split('/')[3] in unavailable:
            return await route.fulfill(status=503, json={'error': {'code': 'DEPENDENCY_UNAVAILABLE'}})
        elif path == '/v1/persons/' + other['id'] + '/memories':
            data = [other_memory]
        elif path == memories:
            if req.method == 'GET':
                data = [memory]
            else:
                payload = req.post_data_json
                assert req.method == 'POST' and payload['clientMemoryId'] == req.headers['idempotency-key']
                saves.append(payload)
                data = dict(memory, id=str(uuid4()), body=payload['body'], title=payload['title'],
                            origin='ai_candidate' if 'candidateId' in payload else 'manual')
        elif path == memories + '/' + memory_id:
            reads.append((req.method, req.headers.get('x-xijie-expected-session')))
            data = memory.copy()
            source_waiting.set()
            await source_release.wait()
        elif path == candidates:
            assert req.post_data_json['sourceMessageId'] == mid
            data = dict(generationJobId=job)
        elif path == '/v1/generation-jobs/' + job:
            data = dict(id=job, kind='memory_suggestion', targetId=pid, updatedAt=now, state='succeeded',
                        version=2, resultRef=dict(kind='memory_candidate', id=candidate))
        elif path == candidates + '/' + candidate:
            waiting.set()
            await release.wait()
            data = dict(id=candidate, personId=pid, sourceMessageId=mid, state='ready', version=3,
                        expiresAt='2099-12-10T12:00:00Z', title=title, body=draft)
        await route.fulfill(json=dict(data=data, meta=meta))

    def button(root, cn, en):
        return root.get_by_role('button', name=cn if zh else en, exact=True)

    async def snap(name):
        if screenshots:
            await page.evaluate('document.fonts.ready')
            await page.screenshot(path=screenshots / f'{locale}-{name}.png', scale='css', animations='disabled')

    await page.route('**/*', handle)
    try:
        await page.goto(origin)
        tabs = page.locator('.app-bottom-nav button')
        await tabs.nth(1).tap()
        quote = page.locator('button.moments-quote', has_text=excerpt)
        other_quote = page.locator('button.moments-quote', has_text=other_text)
        await expect(quote).to_contain_text(excerpt)
        await expect(other_quote).to_have_count(1)
        await expect(page.get_by_text(private, exact=False)).to_have_count(0)
        position = 'el => el.closest(".scroll-quiet").scrollTop'
        await quote.evaluate("el => el.scrollIntoView({block:'center'})")
        offset = await quote.evaluate(position)
        assert offset > 0 and not reads
        await snap('echo')
        baseline = writes.copy()
        await quote.tap()
        reader = page.get_by_role('dialog', name='这条回响的出处' if zh else 'Source of this echo')
        await expect(reader).to_contain_text(private)
        await expect(reader.get_by_role('button')).to_have_count(1)
        await snap('source')
        # A failed refresh for another person must not close this verified source.
        unavailable.add(other['id'])
        await page.evaluate("window.dispatchEvent(new Event('focus'))")
        await expect(other_quote).to_have_count(0)
        await expect(reader).to_contain_text(private)
        await button(reader, '关闭', 'Close').tap()
        await expect(reader).to_have_count(0)
        await expect(quote).to_be_focused()
        assert abs(await quote.evaluate(position) - offset) < 2
        unavailable.clear()
        await button(page, '重新读取', 'Try again').tap()
        await expect(other_quote).to_have_count(1)
        await quote.tap()
        await expect(reader).to_contain_text(private)
        unavailable.add(pid)
        await page.evaluate("window.dispatchEvent(new Event('focus'))")
        await expect(reader).to_have_count(0)
        await expect(quote).to_have_count(0)
        await expect(other_quote).to_have_count(1)
        unavailable.clear()
        await button(page, '重新读取', 'Try again').tap()
        await expect(quote).to_have_count(1)
        await expect(reader).to_have_count(0)
        await quote.evaluate("el => el.scrollIntoView({block:'center'})")
        # Invalidate an opening while its authorized read is still in flight.
        source_waiting.clear()
        source_release.clear()
        await quote.tap()
        await asyncio.wait_for(source_waiting.wait(), 5)
        await expect(reader).to_be_visible()
        await expect(reader).not_to_contain_text(private)
        await page.evaluate("window.dispatchEvent(new Event('xijie:consents-changed'))")
        await expect(reader).to_have_count(0)
        async with page.expect_response(origin + memories + '/' + memory_id):
            source_release.set()
        await expect(quote).to_be_focused()
        await expect(page.get_by_text(private, exact=False)).to_have_count(0)
        # The same prefix on a newer version is not the source of the old echo.
        memory.update(version=2, body=excerpt + '\nPRIVATE REPLACEMENT')
        await quote.tap()
        await expect(quote).to_have_count(0)
        await expect(reader).to_have_count(0)
        await expect(page.get_by_text('PRIVATE REPLACEMENT', exact=False)).to_have_count(0)
        assert reads == [('GET', session)] * 4 and writes == baseline, (reads, writes)

        await tabs.first.tap()
        await page.locator('.meet-conversation', has_text=person['displayName']).first.tap()
        sheet = page.get_by_role('dialog', name='珍藏这段记忆' if zh else 'Keep this memory')
        original = button(sheet, '这句 AI 回复', 'AI reply')
        offer = button(sheet, 'AI 整理稿', 'AI draft')

        async def open_sheet():
            await page.locator('.chat-message-bubble').first.press('Enter')
            await button(page, '珍藏', 'Keep').tap()
            await expect(sheet).to_be_visible()
            assert not waiting.is_set()
            await button(sheet, '请 AI 整理', 'Ask AI for a draft').tap()
            await asyncio.wait_for(waiting.wait(), 5)
            await expect(original).to_have_attribute('aria-pressed', 'true')
            await expect(sheet).to_contain_text(reply)
            await expect(offer).to_have_count(0)
            await expect(page.locator('.chat-header')).to_have_attribute('inert', '')
            assert await page.locator('.chat-history').evaluate('el => !!el.closest("[inert]")')

        await open_sheet()
        await page.evaluate('history.back()')
        await expect(sheet).to_have_count(0)
        await expect(page.locator('.chat-message-bubble').first).to_be_focused()
        assert not saves and not await page.locator('.chat-header').evaluate('el => el.inert')
        waiting.clear()
        await open_sheet()
        release.set()
        await expect(offer).to_be_visible()
        await expect(sheet).to_contain_text(reply)
        await expect(sheet).not_to_contain_text(draft)
        await expect(sheet.get_by_text(reply, exact=True)).to_be_in_viewport(ratio=1)
        await snap('reply')
        await offer.tap()
        await expect(sheet).to_contain_text(draft)
        await expect(sheet.get_by_text(draft, exact=True)).to_be_in_viewport(ratio=1)
        await snap('draft')
        await original.tap()
        await expect(sheet).to_contain_text(reply)
        assert not saves
        await offer.tap()
        await button(sheet, '珍藏', 'Keep').tap()
        await expect(sheet).to_have_count(0)
        assert len(saves) == 1 and saves[0]['body'] == draft
        assert saves[0]['candidateId'] == candidate and saves[0]['candidateVersion'] == 3
        assert 'sourceMessageId' not in saves[0]

        waiting.clear()
        release.clear()
        await open_sheet()
        await button(sheet, '修改', 'Edit').tap()
        await sheet.locator('textarea').fill(edited)
        release.set()
        await button(sheet, '完成', 'Done').tap()
        await expect(offer).to_have_count(0)
        await expect(sheet).to_contain_text(edited)
        await button(sheet, '珍藏', 'Keep').tap()
        await expect(sheet).to_have_count(0)
        assert len(saves) == 2 and saves[1]['body'] == edited
        assert saves[1]['sourceMessageId'] == mid and saves[1]['sourceMessageVersion'] == 1
        assert 'candidateId' not in saves[1] and not errors, errors
        print('PASS', locale, 'source, partial failure, retry, return position, consent change, version withdrawal, explicit choice, protected edits')
    except Exception:
        await snap('failure')
        raise
    finally:
        source_release.set()
        release.set()
        await page.close()


async def run(build, screenshots, compact):
    if screenshots:
        screenshots.mkdir(parents=True, exist_ok=True)
    assert (build / 'index.html').is_file()
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(StaticApp, directory=str(build))) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        async with async_playwright() as pw:
            browser = await pw.chromium.launch()
            try:
                for locale in ('zh-CN', 'en-US'):
                    await verify(browser, f'http://127.0.0.1:{server.server_port}', locale, screenshots, compact)
            finally:
                await browser.close()
                server.shutdown()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('build', type=Path)
    parser.add_argument('--screenshots', type=Path)
    parser.add_argument('--compact', action='store_true', help='320x568 viewport with large type')
    args = parser.parse_args()
    asyncio.run(run(args.build.resolve(), args.screenshots, args.compact))
