"""Exercise ordinary direct replies against a local service build and synthetic account."""
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
import sys
from threading import Thread
from urllib.parse import urlsplit
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright
from verify_world import StaticApp

# Recorded responses from the synthetic two-turn choir evaluation. Replaying
# them through the service contract makes this test independent of the model.
CHOIR = (
    ('还记得我上回说的那个合唱团吗？我试了三回，前两回都没进。', '上回说的细节我记不准了。前两回都没进，你还是去试了第三回……我想听你接着说。'),
    ('这回名单出来了啊啊啊我进了！！', '啊啊啊进了！！这回名单上有你的名字了！\n\n试了三回，终于等到这一下，我都想跟着欢呼了。'),
)


def verify(browser, origin, mode, output):
    zh = mode != 'interrupt'
    width, height = {'regular': (393, 852), 'interrupt': (320, 568)}.get(mode, (390, 844))
    page = browser.new_page(locale='zh-CN' if zh else 'en-US', is_mobile=True, has_touch=True,
                            reduced_motion='reduce' if mode == 'reduce' else 'no-preference',
                            viewport={'width': width, 'height': height})
    page.set_default_timeout(6000)
    account, session, world, person, chat = [str(uuid4()) for _ in range(5)]
    now = '2026-12-10T02:00:00.000Z'
    name = '知夏' if zh else 'Kai'
    persona = dict(kind='persona', personId=person, displayName=name, aiGenerated=True)
    first = dict(id=str(uuid4()), conversationId=chat, sequence='1', version=1, createdAt=now,
                 kind='text', text='等你考完回来啊。' if zh else 'Good luck!', author=persona)
    errors, rows, receipts, jobs = [], [first], [], {}
    if mode == 'regular':
        earlier = str(uuid4())
        jobs[earlier] = 'succeeded'
        rows = [dict(first, author={'kind': 'self'}, clientMessageId=str(uuid4()), generationJobId=earlier, text=CHOIR[0][0]),
                dict(first, id=str(uuid4()), sequence='2', generationJobId=earlier, text=CHOIR[0][1])]
    if mode == 'reading':
        rows.extend(dict(first, id=str(uuid4()), sequence=str(i), text='Start ' + str(i)) for i in range(2, 15))
    summary = dict(kind='direct', personId=person, conversationId=chat, title=name,
                   lastActivityAt=now, lastMessage=dict(rows[-1], preview=rows[-1]['text']))
    page.on('pageerror', lambda error: errors.append(str(error)))
    if mode == 'speech':
        page.add_init_script("""
          localStorage.setItem('elysium.v1',JSON.stringify({readAloud:true}))
          window.spoken = []
          Object.defineProperty(window,'speechSynthesis',{value:{cancel(){},speak(u){spoken.push(u.text)}}})
        """)
    page.add_init_script("""
      window.copied = []
      Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>copied.push(text)}})
      window.paced = []
      window.beats = {}
      new MutationObserver(changes => {
        for (const c of changes) if (c.attributeName === 'data-reply-pacing' && c.target.dataset.replyPacing) {
          const id = c.target.dataset.serverMessageId
          paced.push(id)
          // Sample in the first DOM turn. Saving a screenshot on a slow host
          // may take longer than the entire three-part reveal.
          beats[id] = [...c.target.querySelectorAll('.chat-reply-part')].map(part => ({
            opacity: getComputedStyle(part).opacity,
            delay: part.getAnimations()[0]?.effect.getTiming().delay ?? 0
          }))
        }
      }).observe(document, {attributes: true, subtree: true, attributeFilter:['data-reply-pacing']})
    """)

    def handle(route):
        req = route.request
        path = urlsplit(req.url).path
        if not req.url.startswith(origin + '/'):
            return route.abort()
        if not path.startswith('/v1/'):
            return route.continue_()
        if path == '/v1/sessions/current':
            data = dict(id=session, accountId=account, expiresAt='2099-12-10T12:00:00Z')
        elif path == '/v1/accounts/me':
            data = dict(id=account, displayName='Ari', capabilities=dict(privateStoryDrafts=True))
        elif path == '/v1/accounts/me/consents':
            return route.fulfill(json=dict(data=[], meta=dict(directChatModelAvailable=True,
                                      aiTextProcessing=dict(allowed=False), directTextProcessing=dict(allowed=True))))
        elif path == '/v1/operations/resolve':
            return route.fulfill(json={'campaign': None})
        elif path == '/v1/persons':
            data = [dict(id=person, worldId=world, displayName=name, relationship='Friend', version=1, createdAt=now)]
        elif path == '/v1/worlds':
            data = [dict(id=world, code='tide', enabled=True)]
        elif path == '/v1/conversations':
            data = [summary] if req.method == 'GET' else dict(id=chat, personId=person, kind='direct', canSend=True)
        elif path == f'/v1/conversations/{chat}/messages':
            if req.method == 'POST':
                job = str(uuid4())
                jobs[job] = 'running'
                message = dict(**req.post_data_json, id=str(uuid4()), conversationId=chat, author={'kind': 'self'},
                               sequence=str(len(rows) + 1), version=1, createdAt=now, generationJobId=job)
                rows.append(message)
                data = dict(message=message, generationJobId=job)
            else:
                data = rows
        elif path == f'/v1/conversations/{chat}/read-replies':
            receipts.extend(req.post_data_json['messageIds'])
            for row in rows:
                if row['id'] in receipts:
                    row.pop('unreadReply', None)
            data = dict(read=True)
        elif path.startswith('/v1/generation-jobs/'):
            job = path.split('/')[-1]
            data = dict(id=job, version=1, state=jobs[job])
        else:
            data = []
        return route.fulfill(json={'data': data, 'meta': {'nextCursor': None}})

    page.route('**/*', handle)
    entry = page.locator('.chat-entry-input')

    def send(text):
        entry.fill(text)
        page.locator('.chat-send').tap()
        expect(entry).to_have_value('')
        expect(entry).to_be_editable()

    try:
        page.goto(origin)
        home = page.locator('.meet-conversation').first
        home.tap()
        expect(page.locator('.chat-message-bubble', has_text=rows[0]['text'])).to_be_visible()
        send(CHOIR[1][0] if mode == 'regular' else '我终于过了！' if zh else 'I passed!')
        if mode == 'burst':
            old = rows[-1]['generationJobId']
            send('是科目二！')
            jobs[old] = 'canceled'
        if mode == 'draft':
            entry.fill('还有件事')
        if mode == 'reading':
            page.locator('.chat-history').evaluate("el => {el.scrollTo({top:180,behavior:'instant'}); el.dispatchEvent(new Event('scroll'))}")
        if mode == 'reconnect':
            page.context.set_offline(True)
            page.wait_for_function('!navigator.onLine')
        job = rows[-1]['generationJobId']
        jobs[job] = 'succeeded'
        lines = ['真的啊！', '这回倒车入库是不是一把就过了？'] if zh else ['You passed!', 'That parking spot finally gave in.']
        if mode == 'regular':
            lines = CHOIR[1][1].split('\n\n')
        if mode == 'three':
            lines = ['你过了！', '等等。', '这回是倒车入库一把过的？']
        if mode == 'large':
            lines = ['真的啊！', '好厉害。' * 16]
        text = '\n\n'.join(lines)
        reply = dict(first, id=str(uuid4()), text=text, sequence=str(len(rows) + 1), generationJobId=job, unreadReply=True)
        rows.append(reply)
        if mode == 'reconnect':
            page.context.set_offline(False)
        page.evaluate("window.dispatchEvent(new Event('focus'))")
        row = page.locator(f'[data-server-message-id="{reply["id"]}"]')
        parts = row.locator('.chat-reply-part')
        expect(parts).to_have_count(len(lines))
        if output and mode in ('regular', 'three'):
            page.wait_for_timeout(170)
            page.screenshot(path=output/(mode+'-first.png'))
        expect(parts).to_have_text(lines)
        expect(row.locator('.chat-message-bubble')).to_have_attribute('aria-label', text)
        expect(row.locator('.chat-message-time')).to_have_count(1)
        expect(row.locator('.chat-avatar')).to_have_count(1)
        expect(page.locator('.chat-openers')).to_have_count(0)
        if mode in ('three', 'interrupt', 'regular'):
            assert page.evaluate('paced') == [reply['id']]
            if mode == 'interrupt':
                entry.fill('Another thought')
                expect(entry).to_have_value('Another thought')
                assert parts.last.evaluate("p => getComputedStyle(p).opacity") == '1'
            elif mode == 'three':
                beats = page.evaluate('id => beats[id]', reply['id'])
                assert [beat['opacity'] for beat in beats] == ['1', '0', '0'], beats
                assert 0 < beats[1]['delay'] < 400 < beats[2]['delay'] <= 1240, beats
                assert not receipts
            expect(parts.last).to_have_css('opacity', '1')
            expect(row).not_to_have_attribute('data-reply-pacing', 'true')
            if output:
                page.screenshot(path=output/(mode+'.png'))
            expect(parts.last).to_be_in_viewport()
            assert page.locator('.chat-history').evaluate('e => e.scrollWidth === e.clientWidth')
            if mode == 'regular':
                page.wait_for_timeout(2200)
                assert receipts == [reply['id']], receipts
                for part in (parts.first, parts.last):
                    part.tap()
                    actions = page.locator('.chat-message-actions')
                    expect(actions).to_have_count(0)
                    part.click(delay=620)
                    expect(actions).to_have_count(1)
                    actions.get_by_role('button', name='复制').tap()
                    expect(actions).to_have_count(0)
                    expect(row.locator('.chat-message-bubble')).to_be_focused()
                assert page.evaluate('copied') == [text, text]
                page.locator('.chat-topbar button').first.tap()
                home.tap()
                expect(parts).to_have_count(len(lines))
                assert page.evaluate('paced') == [reply['id']]
        else:
            assert page.evaluate('paced') == []
            if mode == 'draft':
                expect(entry).to_have_value('还有件事')
            if mode == 'speech':
                assert page.evaluate('spoken') == [text]
            if mode == 'reading':
                assert page.locator('.chat-history').evaluate('el => el.scrollTop') == 180
                expect(parts.last).not_to_be_in_viewport()
        assert not errors, errors
        print('PASS', mode)
    except Exception:
        print(page.locator('body').inner_text()[:360], errors)
        raise
    finally:
        page.close()


if __name__ == '__main__':
    root = Path(sys.argv[1]).resolve()
    output = Path(sys.argv[2]).resolve() if len(sys.argv) > 2 else None
    if output:
        output.mkdir(parents=True, exist_ok=True)
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(StaticApp, directory=str(root))) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch()
        try:
            for mode in ('regular', 'three', 'interrupt', 'burst', 'draft', 'reduce', 'speech', 'reading', 'reconnect', 'large'):
                verify(browser, f'http://127.0.0.1:{server.server_port}', mode, output)
        finally:
            browser.close()
            server.shutdown()
