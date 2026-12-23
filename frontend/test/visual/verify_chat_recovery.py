"""Exercise the service build with lost receipts. No public traffic or real messages."""
import sys
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright
from verify_world import StaticApp
from consent_fixture import ConsentFixture


def verify(browser, origin, locale, shots=None):
    zh = locale == 'zh-CN'
    page = browser.new_page(locale=locale, is_mobile=True, has_touch=True, reduced_motion='reduce',
                            viewport={'width': 390 if zh else 320, 'height': 844 if zh else 568})
    page.set_default_timeout(5500)
    account, session, world, person, chat = [str(uuid4()) for _ in range(5)]
    now = '2026-12-10T02:00:00.000Z'
    initial = dict(id=str(uuid4()), conversationId=chat, sequence='1', version=1, createdAt=now,
                   kind='text', text='Welcome Kai', author=dict(kind='persona', personId=person,
                   displayName='Kai', aiGenerated=True))
    summary = dict(kind='direct', personId=person, conversationId=chat, title='Kai',
                   lastActivityAt=now, lastMessage=dict(initial, preview=initial['text']))
    errors, writes, accepted = [], [], {}
    consent = ConsentFixture(session)
    consent.flags['photoReplyModelAvailable'] = False
    unavailable, paused, progress = False, False, None
    reply = []
    page.on('pageerror', lambda error: errors.append(str(error)))

    def handle(route):
        nonlocal unavailable, paused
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
        elif path == '/v1/accounts/me/consents' or path.startswith('/v1/policies/'):
            consent.flags['directChatModelAvailable'] = not paused
            assert consent.handle(route)
            return
        elif path == '/v1/operations/resolve':
            return route.fulfill(json={'campaign': None})
        elif path == '/v1/persons':
            data = [dict(id=person, worldId=world, displayName='Kai', relationship='Friend', version=1, createdAt=now)]
        elif path == '/v1/worlds':
            data = [dict(id=world, code='tide', enabled=True)]
        elif path == '/v1/conversations':
            data = [summary] if req.method == 'GET' else dict(id=chat, personId=person, kind='direct', canSend=True)
        elif path == f'/v1/conversations/{chat}/messages':
            assert req.headers.get('x-xijie-expected-session') == session
            if req.method == 'POST':
                body, key = req.post_data_json, req.headers['idempotency-key']
                assert key == body['clientMessageId']
                assert consent.direct_only and consent.grants == ['ai_text_processing', 'production_model_execution']
                writes.append((body, key))
                if body['text'] == 'Paused while sending':
                    paused = True
                    return route.fulfill(status=409, json={'error': {'code': 'MODEL_EXECUTION_UNAVAILABLE'}})
                if key not in accepted:
                    accepted[key] = dict(**body, id=str(uuid4()), conversationId=chat, author={'kind':'self'},
                                         sequence=str(len(accepted)+2), version=1, createdAt=now, generationJobId=str(uuid4()))
                    if progress is None:
                        unavailable = True
                        return route.abort('connectionreset')
                unavailable = False
                data = dict(message=accepted[key], generationJobId=accepted[key]['generationJobId'])
            elif unavailable:
                return route.fulfill(status=503, json={'error': {'code': 'UNAVAILABLE'}})
            else:
                data = [initial, *accepted.values(), *reply]
        elif path.startswith('/v1/generation-jobs/'):
            job = path.split('/')[-1]
            latest = list(accepted.values())[-1]['generationJobId']
            data = dict(id=job, version=1, state=progress if progress and job == latest else 'succeeded')
        else:
            data = []
        return route.fulfill(json={'data':data, 'meta':{'nextCursor':None}})

    page.route('**/*', handle)
    try:
        page.goto(origin)
        row = page.locator('.meet-conversation').first
        row.tap()
        entry = page.locator('.chat-entry-input')
        retry = page.get_by_role('button', name='重试' if zh else 'Retry', exact=True)
        # Exercise the real composer without opening a microphone or sending
        # audio to a provider. Only a final result may reach the editable draft.
        page.evaluate("""() => {
            window.SpeechRecognition = class {
                start() {
                    this.onstart()
                    this.onresult({results: [{0:{transcript:'Unfinished'}, isFinal:false}]})
                }
                stop() {
                    queueMicrotask(() => {
                        this.onresult({results:[{0:{transcript:'Remember that afternoon'}, isFinal:true}]})
                        this.onend()
                    })
                }
                abort() {}
            }
        }""")
        def tap(cn, en):
            page.get_by_role('button', name=cn if zh else en, exact=True).tap()
        # A text-only account should not be asked for camera or gallery access.
        choices = []
        page.on('filechooser', lambda chooser: choices.append(chooser))
        entry.fill('My unposted draft')
        page.locator('.chat-more').tap()
        for action in (('照片', 'Photo'), ('拍摄', 'Camera')):
            tap(*action)
            expect(page.get_by_text('照片回复暂未开放' if zh else 'Photo replies are unavailable', exact=False)).to_be_visible()
            expect(entry).to_have_value('My unposted draft')
        assert not choices and not writes
        page.locator('.chat-more').tap()
        entry.fill('')
        tap('切换到语音输入', 'Voice input')
        tap('允许语音识别', 'Allow speech recognition')
        tap('点按说话', 'Tap to speak')
        tap('结束', 'Finish')
        expect(entry).to_have_value('Remember that afternoon')
        expect(entry).to_be_editable()
        assert not writes and not consent.grants
        page.locator('.chat-send').tap()
        permission = page.get_by_role('dialog', name='开始文字对话' if zh else 'Start a text conversation', exact=True)
        primary = permission.locator('.me-primary')
        expect(primary).to_be_enabled()
        expect(primary).to_have_text('同意并发送这条消息' if zh else 'Allow and send message')
        expect(permission).to_contain_text('OpenAI')
        expect(primary).to_be_in_viewport(ratio=0.99)
        if shots:
            shots.mkdir(exist_ok=True, parents=True)
            page.screenshot(path=shots / f'{locale}-chat-choice.png', animations='disabled', scale='css')
        permission.locator('summary').tap()
        expect(permission.locator('.me-privacy-document-part')).to_have_count(3)
        expect(primary).to_be_in_viewport(ratio=0.99)
        permission.locator('summary').tap()
        expect(primary).to_be_in_viewport(ratio=0.99)
        assert not writes and not consent.grants
        permission.get_by_role('button', name='暂不继续，返回编辑' if zh else 'Not now, return to editing', exact=True).tap()
        expect(entry).to_be_editable()
        expect(entry).to_have_value('Remember that afternoon')
        assert not writes and not consent.grants
        page.locator('.chat-send').tap()
        expect(primary).to_be_enabled()
        primary.evaluate('el=>{el.click();el.click()}')
        expect(permission).to_have_count(0)
        expect(retry).to_be_visible()
        assert consent.direct_only and consent.grants == ['ai_text_processing','production_model_execution']
        assert writes[0][0]['inputMode']=='transcribed'
        expect(entry).to_have_value('Remember that afternoon')
        expect(entry).not_to_be_editable()
        assert len(writes) == 1
        page.locator('.chat-topbar button').first.tap()
        row.tap()
        expect(retry).to_be_visible()
        expect(entry).to_have_value('Remember that afternoon')
        retry.tap()
        expect(entry).to_have_value('')
        expect(entry).to_be_editable()
        expect(page.locator('.chat-message-bubble', has_text='Remember that afternoon')).to_have_count(1)
        assert len(writes) == 2 and writes[0] == writes[1]
        entry.fill('The second message')
        page.locator('.chat-send').tap()
        expect(retry).to_be_visible()
        page.reload()
        row.tap()
        expect(retry).to_be_visible()
        unavailable = False
        page.evaluate("window.dispatchEvent(new Event('online'))")
        expect(entry).to_have_value('')
        expect(entry).to_be_editable()
        expect(retry).to_have_count(0)
        expect(page.locator('.chat-message-bubble', has_text='The second message')).to_have_count(1)
        assert len(writes) == 3 and len(accepted) == 2 and not errors, (writes, errors)
        print('PASS', locale, 'manual retry, original request identity, reload, read-only receipt recovery')
        entry.fill('Paused while sending')
        page.locator('.chat-send').tap()
        expect(page.locator('#chat-reply-availability')).to_be_visible()
        page.reload()
        row.tap()
        expect(entry).to_have_value('Paused while sending')
        expect(entry).to_be_editable()
        expect(page.locator('#chat-reply-availability')).to_be_visible()
        expect(page.locator('.chat-send')).to_have_count(0)
        entry.fill('Edited after returning')
        paused = False
        tap('重新检查', 'Check again')
        expect(page.locator('#chat-reply-availability')).to_have_count(0)
        assert len(writes) == 4
        progress = 'queued'
        page.locator('.chat-send').tap()
        expect(entry).to_have_value('')
        expect(page.get_by_text('等待回复…' if zh else 'Waiting for a reply…', exact=True)).to_be_visible()
        assert writes[-1][1] != writes[-2][1]
        progress = 'running'
        page.evaluate("window.dispatchEvent(new Event('focus'))")
        typing = page.get_by_text('正在输入…' if zh else 'Typing…', exact=True)
        expect(typing).to_be_visible()
        page.context.set_offline(True)
        expect(typing).to_have_count(0)
        offline = page.get_by_text('网络已断开' if zh else 'Offline. Replies sync')
        expect(offline).to_be_visible()
        assert offline.evaluate("""node => {
            const signal = node.closest('[role="status"]').getBoundingClientRect()
            const pane = document.querySelector('.chat-thread-area').getBoundingClientRect()
            return signal.left >= pane.left && signal.right <= pane.right &&
                signal.top >= pane.top && signal.bottom <= pane.top + 40
        }""")
        entry.fill('My next thought')
        progress = 'succeeded'
        last = list(accepted.values())[-1]
        reply.append(dict(initial, id=str(uuid4()), sequence='5', generationJobId=last['generationJobId'],
                          text='Reply from the test service'))
        page.context.set_offline(False)
        expect(page.locator('.chat-message-bubble', has_text=reply[0]['text'])).to_have_count(1)
        expect(offline).to_have_count(0)
        expect(entry).to_have_value('My next thought')
        assert len(writes) == 5 and len(accepted) == 3 and not errors, (writes, errors)
        print('PASS', locale, 'editable refused draft, queued, running, offline, recovered reply and next draft')
    finally:
        page.close()


if __name__ == '__main__':
    root = Path(sys.argv[1]).resolve()
    with ThreadingHTTPServer(('127.0.0.1',0), partial(StaticApp,directory=str(root))) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever,daemon=True).start()
        browser = pw.chromium.launch()
        try:
            for locale in ('zh-CN', 'en-US'):
                verify(browser, f'http://127.0.0.1:{server.server_port}', locale, Path(sys.argv[2]) if len(sys.argv) > 2 else None)
        finally:
            browser.close()
            server.shutdown()
