"""Service build, touch navigation, controlled network failures. No public traffic."""
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit
from uuid import uuid4
import sys
import base64

from playwright.sync_api import expect, sync_playwright
from verify_world import StaticApp


def verify(browser, origin, zh, output):
    lang = 'zh-CN' if zh else 'en-US'
    page = browser.new_page(locale=lang, is_mobile=True, has_touch=True, reduced_motion='reduce',
                            viewport={'width': 390 if zh else 320, 'height': 844 if zh else 568})
    page.set_default_timeout(5500)
    page.add_init_script('window.Capacitor = {isNativePlatform: () => true}')
    account, session, world, post = [str(uuid4()) for _ in range(4)]
    now = '2026-12-10T02:00:00.000Z'
    errors, writes = [], []
    page.on('pageerror', lambda error: errors.append(str(error)))

    uid, slot = str(uuid4()),str(uuid4())
    media, uploads, complete, read = {}, [], [], []
    def handle(route):
        req = route.request
        path = urlsplit(req.url).path
        if not req.url.startswith(origin+'/'):
            return route.abort()
        if not path.startswith('/v1/'):
            return route.continue_()
        if path == '/v1/media':
            payload=req.post_data_json
            media.update(id=uid,purpose='post_attachment',status='awaiting_upload',mimeType='image/jpeg',byteSize=payload['byteSize'],authorizationVersion=1,version=1,createdAt=now,updatedAt=now)
            data=dict(media=media,upload=dict(id=slot,method='PUT',url='/v1/media/'+uid+'/uploads/'+slot,requiredHeaders={'Content-Type':'image/jpeg'},expiresAt='2099-01-01T00:00:00Z'))
        elif req.method=='PUT' and '/uploads/' in path:
            uploads.append(route)
            return
        elif path=='/v1/media/'+uid:
            read.append(path)
            if len(read)==1:return route.abort('connectionreset')
            data=media
        elif path.endswith('/complete'):
            complete.append(path)
            media.update(status='ready',mimeType='image/webp',version=2,width=16,height=16)
            data=media
        elif path=='/v1/posts' and req.method=='POST':
            payload=req.post_data_json
            writes.append(payload)
            data=dict(id=str(uuid4()),kind='user',author={'kind':'self'},body=payload['body'],mediaIds=[uid],media=[media],reactionCount=0,
                         commentCount=0,reactedByMe=False,reactionPreview=[],commentPreview=[],createdAt=now,version=1)
        elif path == '/v1/sessions/current':
            data = dict(id=session,accountId=account,expiresAt='2099-12-10T12:00:00Z')
        elif path == '/v1/accounts/me':
            data = dict(id=account,displayName='Ari',capabilities=dict(privateStoryDrafts=True))
        elif path == '/v1/operations/resolve':
            return route.fulfill(json={'campaign':None})
        elif path == '/v1/worlds':
            data = [dict(id=world,code='tide',enabled=True)]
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

    dialog = page.get_by_role('dialog').last
    page.route('**/*', handle)
    try:
        page.goto(origin+'/')
        tabs = page.locator('.app-bottom-nav button')
        tabs.nth(1).tap()
        btn('发动态','New post').tap()
        dialog.locator('textarea').fill('Blue lamp')
        photo=page.evaluate("() => {const c=document.createElement('canvas');c.width=c.height=16;c.getContext('2d').fillRect(2,3,10,10);return c.toDataURL().split(',')[1]}")
        dialog.locator('input[type=file]').set_input_files(dict(name='lamp.png',mimeType='image/png',buffer=base64.b64decode(photo)))
        publish=btn('发表到私人空间','Post to my private space')
        expect(publish).to_be_enabled()
        publish.tap()
        expect(btn('暂停','Pause')).to_be_visible()
        shot('processing')
        btn('暂停','Pause').tap()
        expect(btn('继续发表','Resume posting')).to_be_enabled()
        expect(dialog.locator('textarea')).to_have_value('Blue lamp')
        assert not complete and len(uploads)==1
        uploads[0].abort('aborted')
        shot('paused')
        btn('继续发表','Resume posting').tap()
        expect(btn('重试发表','Retry posting')).to_be_enabled()
        assert not complete and len(uploads)==1
        shot('retry')
        btn('重试发表','Retry posting').tap()
        expect(dialog).to_have_count(0)
        assert len(writes)==len(complete)==len(uploads)==1 and not errors,(writes,complete,uploads,errors)
        print('PASS',lang,'cancel and network retry, 1 PUT, 1 complete, 1 publish')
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
        browser = pw.chromium.launch()
        try:
            for zh in [True,False]:
                verify(browser, f'http://127.0.0.1:{server.server_port}', zh, output)
        finally:
            browser.close()
            server.shutdown()
