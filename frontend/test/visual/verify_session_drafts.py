"""Service build, touch navigation, controlled network failures. No public traffic."""
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit
from uuid import uuid4
import sys

from playwright.sync_api import expect, sync_playwright
from verify_world import StaticApp


def verify(browser, origin, zh, output, *, letter_return=False, motion='reduce'):
    lang = 'zh-CN' if zh else 'en-US'
    width, height = (390, 844) if zh else (320, 568)
    if letter_return:
        width, height = (320, 568) if zh else (412, 915)
    page = browser.new_page(locale=lang, is_mobile=True, has_touch=True, reduced_motion=motion,
                            viewport={'width': width, 'height': height})
    page.set_default_timeout(5500)
    page.add_init_script('window.Capacitor = {isNativePlatform: () => true}')
    account, session, world, post = [str(uuid4()) for _ in range(4)]
    now = '2026-12-10T02:00:00.000Z'
    people = {str(uuid4()): name for name in ('Kai', 'Sol')}
    chats = {str(uuid4()): person for person in people}
    messages = {cid: dict(id=str(uuid4()), conversationId=cid, sequence='1', version=1,
                          author=dict(kind='persona',personId=pid,displayName=people[pid],aiGenerated=True),
                          kind='text', text='Welcome '+people[pid], createdAt=now) for cid, pid in chats.items()}
    errors, writes, memories = [], [], []
    available = False
    page.on('pageerror', lambda error: errors.append(str(error)))

    def handle(route):
        req = route.request
        path = urlsplit(req.url).path
        if not req.url.startswith(origin+'/'):
            return route.abort()
        if not path.startswith('/v1/'):
            return route.continue_()
        if req.method == 'POST' and (path.endswith('/memories') or path.endswith('/messages')):
            writes.append((path, req.post_data_json))
            if path.endswith('/messages') or len(writes) == 1:
                return route.fulfill(status=503, json={'error': {'code':'UNAVAILABLE'}})
            body = req.post_data_json
            data = dict(id=str(uuid4()), personId=path.split('/')[3], origin='manual', version=1,
                        title=body['title'], body=body['body'], confirmedAt=now)
            memories.append(data)
        elif path == '/v1/accounts/me/consents':
            return route.fulfill(json=dict(data=[], meta=dict(directChatModelAvailable=available,
                directTextProcessing=dict(allowed=True), aiTextProcessing=dict(allowed=False))))
        elif path == '/v1/sessions/current':
            data = dict(id=session,accountId=account,expiresAt='2099-12-10T12:00:00Z')
        elif path == '/v1/accounts/me':
            data = dict(id=account,displayName='Ari',capabilities=dict(privateStoryDrafts=True))
        elif path == '/v1/operations/resolve':
            return route.fulfill(json={'campaign':None})
        elif path == '/v1/persons':
            data = [dict(id=pid,worldId=world,displayName=name,relationship='Friend',version=1,
                         createdAt=now) for pid, name in people.items()]
        elif path == '/v1/worlds':
            data = [dict(id=world,code='tide',enabled=True)]
        elif path == '/v1/conversations':
            if req.method == 'GET':
                data = [dict(kind='direct',personId=pid,conversationId=cid,title=people[pid],lastActivityAt=now,
                             lastMessage=dict(messages[cid], preview=messages[cid]['text'])) for cid,pid in chats.items()]
            else:
                if letter_return and 'personId' not in req.post_data_json:
                    return route.fulfill(status=403, json={'error': {'code':'CONSENT_REQUIRED'}})
                pid = req.post_data_json['personId']
                data = dict(id=next(cid for cid,p in chats.items() if p==pid), personId=pid,kind='direct',canSend=True)
        elif path.endswith('/messages'):
            data = [messages[path.split('/')[3]]]
        elif path.endswith('/memories'):
            data = [m for m in memories if m['personId']==path.split('/')[3]]
        elif '/memories/' in path:
            data = next(m for m in memories if path == f"/v1/persons/{m['personId']}/memories/{m['id']}")
        elif path == '/v1/feed':
            data = [dict(id=post,kind='user',author={'kind':'self'},body='Sample post',mediaIds=[],reactionCount=0,
                         commentCount=0,reactedByMe=False,reactionPreview=[],commentPreview=[],createdAt=now,version=1)]
        else:
            data = []
        return route.fulfill(json={'data':data,'meta':{'nextCursor':None}})

    def btn(cn, en):
        return page.get_by_role('button', name=cn if zh else en, exact=True)

    def shot(name):
        if output:
            page.screenshot(path=output/(lang+'-'+name+'.png'))

    def open_editor():
        if not page.locator('#chat-actions').is_visible():
            btn('更多','More').tap()
        btn('珍藏记忆','Keep a memory').tap()
        expect(dialog.locator('input')).to_be_visible()

    def close():
        dialog.get_by_role('button', name='关闭' if zh else 'Close', exact=True).tap()

    dialog = page.get_by_role('dialog').last
    page.route('**/*', handle)
    try:
        page.goto(origin+'/')
        if letter_return:
            # A Pixel 8 walkthrough once reached the memory editor after closing
            # a letter. Exercise the next action immediately and after settling.
            page.get_by_text('Welcome Kai').first.tap()
            entry = page.locator('.chat-entry-input').first
            expect(entry).to_be_visible()
            for delay in (0, 240, 1000):
                btn('更多', 'More').tap()
                btn('写信', 'Letter').tap()
                expect(dialog).to_be_visible()
                close()
                expect(page.get_by_role('dialog')).to_have_count(0)
                btn('更多', 'More').tap()
                gather = page.locator('#chat-actions').get_by_role('button', name='围坐' if zh else 'Gather', exact=True)
                expect(gather).to_be_visible()
                if delay:
                    page.wait_for_timeout(delay)
                gather.tap()
                topbar = page.locator('.gathering .chat-topbar')
                expect(topbar).to_be_visible()
                expect(page.get_by_role('dialog')).to_have_count(0)
                topbar.locator('button').first.tap()
                expect(entry).to_be_visible()
                expect(page.get_by_role('dialog')).to_have_count(0)
                assert not writes and not errors, (len(writes), errors)
                print('PASS', lang, motion, delay, 'closed letter, opened Gather and returned to chat')
            return
        tabs = page.locator('.app-bottom-nav button')
        for attempt in range(2):
            tabs.nth(1).tap()
            btn('动态操作','Post actions').tap()
            btn('评论','Comment').tap()
            if not attempt:
                dialog.locator('input').fill('My private draft')
            else:
                expect(dialog.locator('input')).to_have_value('My private draft')
                shot('comment')
            close()
            tabs.first.tap()
        page.get_by_text('Welcome Kai').first.tap()
        expect(page.locator('#chat-reply-availability')).to_be_visible()
        entry = page.locator('.chat-entry-input')
        expect(page.locator('.chat-scene-view > img')).to_have_count(0)
        entry.fill('I remember that sunny day')
        expect(page.locator('.chat-send')).to_have_count(0)
        shot('offline')
        available = True
        btn('重新检查','Check again').tap()
        expect(page.locator('.chat-send')).to_be_enabled()
        expect(entry).to_have_value('I remember that sunny day')
        assert not writes
        btn('更多','More').tap()
        expect(page.locator('#chat-actions')).to_be_visible()
        expect(entry).to_have_value('I remember that sunny day')
        shot('writing-actions')
        btn('更多','More').tap()
        page.locator('.chat-topbar button').first.tap()
        marked = page.locator('.meet-conversation').filter(has=page.locator('.meet-has-draft'))
        expect(marked).to_have_count(1)
        expect(marked).to_contain_text('Kai')
        expect(page.locator('.meet-home-list')).not_to_contain_text('sunny day')
        page.locator('.meet-search-toggle[aria-pressed]').tap()
        expect(marked).to_have_count(0)
        page.locator('.meet-search-toggle[aria-pressed]').tap()
        marked.tap()
        expect(entry).to_have_value('I remember that sunny day')
        assert not writes
        entry.fill('')
        btn('更多','More').tap()
        expect(page.locator('#chat-actions button').nth(3)).to_have_text('珍藏记忆' if zh else 'Keep a memory')
        shot('actions')
        open_editor()
        dialog.locator('input').fill('That summer')
        dialog.locator('textarea').fill('The sea was calm.')
        assert page.evaluate('window.__xijieNativeBack()')
        open_editor()
        expect(dialog.locator('input')).to_have_value('That summer')
        close()
        for name in ('Sol', 'Kai'):
            page.locator('.chat-topbar button').first.tap()
            page.get_by_text('Welcome '+name).first.tap()
            open_editor()
            expect(dialog.locator('textarea')).to_have_value('' if name == 'Sol' else 'The sea was calm.')
            if name == 'Sol':
                close()
        shot('restored')
        keep = dialog.get_by_role('button', name='珍藏' if zh else 'Keep', exact=True)
        keep.tap()
        expect(keep).to_be_enabled()
        expect(dialog.locator('textarea')).to_have_value('The sea was calm.')
        keep.tap()
        expect(dialog).to_have_count(0)
        assert len(writes)==2 and writes[0]==writes[1] and len(memories)==1
        assert ('还没能确认记忆是否保存' if zh else 'We could not confirm whether') not in page.locator('body').inner_text()
        open_editor()
        expect(dialog.locator('input')).to_have_value('')
        dialog.locator('textarea').fill('Discard this')
        btn('不保留','Discard').tap()
        open_editor()
        expect(dialog.locator('textarea')).to_have_value('')
        close()
        page.locator('.chat-topbar button').first.tap()
        tabs.nth(2).tap()
        page.locator('.atlas-planet-target[tabindex="0"]').tap()
        expect(page.locator('.world-place')).to_have_attribute('data-panorama', 'true', timeout=15000)
        clock = page.locator('.visit-clock-info')
        expect(clock).to_have_attribute('aria-expanded', 'false')
        clock.tap()
        expect(clock).to_have_attribute('aria-expanded', 'true')
        btn('黄昏','Dusk').tap()
        btn('查看这里的全部回忆','All memories here').tap()
        page.locator('.visit-resident-select').filter(has_text='Kai').tap()
        page.locator('.visit-memory-row').filter(has_text='That summer').tap()
        expect(page.locator('.world-place')).to_have_attribute('data-scene', 'cabin')
        btn('聊聊这一页','Talk about this page').tap()
        expect(entry).to_have_value('')
        image = page.locator('.chat-scene-view > img')
        expect(image).to_be_visible()
        assert image.get_attribute('src').endswith('/cabin-sunset.webp')
        page.locator('.chat-memory-open').tap()
        quote = btn('引用到聊天草稿','Quote in a chat draft')
        quote.tap()
        expect(entry).to_have_value('「The sea was calm.」\n' if zh else '“The sea was calm.”\n')
        shot('quoted')
        page.locator('.chat-memory-open').tap()
        expect(page.locator('.memory-reader-original')).to_have_text('The sea was calm.')
        expect(quote).to_have_count(0)
        assert len(writes)==2, 'Reading or quoting a journal entry sent a message'
        assert not errors, errors
        print('PASS',lang,'draft restore, target isolation, failure, retry, discard, paused chat, opt-in quote')
    except Exception:
        shot('failure')
        print(page.locator('body').inner_text()[:370],errors[:2])
        raise
    finally:
        page.close()


if __name__ == '__main__':
    root = Path(sys.argv[1]).resolve()
    output = Path(sys.argv[2]).resolve() if len(sys.argv)>2 else None
    with ThreadingHTTPServer(('127.0.0.1',0),partial(StaticApp,directory=str(root))) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever,daemon=True).start()
        browser = pw.chromium.launch(args=["--enable-unsafe-swiftshader"])
        try:
            for zh in [True,False]:
                origin = f'http://127.0.0.1:{server.server_port}'
                verify(browser, origin, zh, output)
                for motion in ('no-preference', 'reduce'):
                    verify(browser, origin, zh, output, letter_return=True, motion=motion)
        finally:
            browser.close()
            server.shutdown()
