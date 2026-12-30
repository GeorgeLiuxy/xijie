"""Run against a service-mode build. All API traffic, accounts and photos are synthetic."""
import base64
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
import sys
from threading import Thread
from urllib.parse import urlsplit
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright
from verify_world import StaticApp


def check_reading(page, newest, post, feed, reactions, reads, shot):
    """A returning reader with a narrow display, an interrupted reaction and a changing feed."""
    tabs = page.locator('.app-bottom-nav button')
    timeline = page.locator('.moments-scroll')
    dialog = page.get_by_role('dialog').last
    photo = newest.get_by_role('button', name='View photo 1', exact=True)
    expect(page.locator('#timeline-material-scope')).to_have_count(0)
    page.evaluate("""() => {
      window.barStyles = []
      window.Capacitor.nativePromise = async (plugin, method, options) => {
        if (plugin === 'SystemBars' && method === 'setStyle') barStyles.push(options.style)
        return {}
      }
    }""")
    photo.tap()
    page.wait_for_function("barStyles.at(-1) === 'DARK'", timeout=3500)
    expect(dialog).to_contain_text('Photo 1 / 2')
    expect(dialog.get_by_role('button', name='Previous')).to_be_disabled()
    viewer = dialog.locator('.moments-viewer')
    expect(viewer.locator('img[src^="blob:"]')).to_have_count(1)
    assert viewer.bounding_box()['width'] >= page.viewport_size['width'] - 1
    # The dialog initially focuses Close. Keyboard navigation must work there too.
    page.keyboard.press('ArrowRight')
    expect(dialog).to_contain_text('Photo 2 / 2')
    page.keyboard.press('ArrowLeft')
    expect(dialog).to_contain_text('Photo 1 / 2')

    # Two real touch contacts in the emulated Chromium viewport. A pinch must
    # neither turn the page nor generate a tap that closes the viewer.
    rect = viewer.bounding_box()
    x, y = rect['x'] + rect['width'] / 2, rect['y'] + rect['height'] / 2
    touch = page.context.new_cdp_session(page)
    try:
        expect(dialog.get_by_role('button', name='Zoom in')).to_be_enabled()
        # Start both gestures inside the image, away from the title and bottom controls.
        for distances, action in [((28, 37, 55, 80, 90), 'Fit'), ((90, 80, 55, 35, 20), 'Zoom in')]:
            for i, distance in enumerate(distances):
                touch.send('Input.dispatchTouchEvent', {
                    'type': 'touchStart' if i == 0 else 'touchMove',
                    'touchPoints': [dict(x=x-distance, y=y, id=1), dict(x=x+distance, y=y, id=2)]})
            touch.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
            expect(dialog).to_contain_text('Photo 1 / 2')
            expect(dialog.get_by_role('button', name=action, exact=True)).to_be_visible()
            scale = viewer.locator('img').evaluate("i => new DOMMatrix(getComputedStyle(i).transform).a")
            if action == 'Fit':
                assert scale > 2, scale
            else:
                assert abs(scale - 1) < 0.001, scale
    finally:
        touch.detach()

    def swipe(left):
        rect = viewer.bounding_box()
        y = rect['y'] + rect['height'] / 2
        start, end = (0.8, 0.2) if left else (0.2, 0.8)
        page.mouse.move(rect['x'] + rect['width'] * start, y)
        page.mouse.down()
        page.mouse.move(rect['x'] + rect['width'] * end, y, steps=8)
        page.mouse.up()

    swipe(False)
    expect(dialog).to_contain_text('Photo 1 / 2')
    swipe(True)
    expect(dialog).to_contain_text('Photo 2 / 2')
    expect(dialog.get_by_role('button', name='Next')).to_be_disabled()
    expect(viewer.locator('img[src^="blob:"]')).to_have_count(1)
    dialog.get_by_role('button', name='Zoom in').tap()
    expect(dialog.get_by_role('button', name='Fit')).to_be_visible()
    swipe(False)
    expect(dialog).to_contain_text('Photo 2 / 2')
    assert viewer.locator('img').evaluate("n => new DOMMatrix(getComputedStyle(n).transform).e > 0")
    shot('zoom')
    dialog.get_by_role('button', name='Fit').tap()
    dialog.get_by_role('button', name='Close photo').tap()
    expect(viewer).to_have_count(0)
    expect(photo).to_be_focused()
    page.wait_for_function("barStyles.at(-1) === 'LIGHT'", timeout=3500)

    def open_menu():
        newest.get_by_role('button', name='Post actions').tap()
        menu = newest.locator('.moments-post-menu')
        expect(menu).to_be_in_viewport(ratio=1)
        assert menu.locator('button').all_text_contents() == ['Like', 'Comment', 'Delete', 'Report']
        assert menu.locator('button').evaluate_all("""buttons => buttons.every(b => {
          const r = b.getBoundingClientRect()
          return [.15,.5,.85].every(x => [.15,.5,.85].every(y =>
            b.contains(document.elementFromPoint(r.left + r.width*x, r.top + r.height*y))))
        })""")
        return menu

    menu = open_menu()
    shot('menu')
    menu.get_by_role('button', name='Like', exact=True).tap()
    expect(newest).to_contain_text('Reaction unconfirmed')
    expect(newest).not_to_contain_text('draft')
    assert len(reactions) == 1 and reactions[0][0] == dict(active=True) and reactions[0][1]
    before = len(reads)
    page.evaluate("for(const k of ['online','focus','online']) window.dispatchEvent(new Event(k))")
    page.wait_for_timeout(460)
    assert len(reads) == before + 1 and len(reactions) == 1
    newest.get_by_role('button', name='Retry', exact=True).tap()
    expect(newest).not_to_contain_text('Reaction unconfirmed')
    assert len(reactions) == 2 and reactions[0] == reactions[1]
    newest.get_by_role('button', name='Post actions').tap()
    expect(newest.get_by_role('button', name='Unlike')).to_have_attribute('aria-pressed', 'true')
    newest.get_by_role('button', name='Post actions').tap()

    marker = page.get_by_text('Earlier 10', exact=True)
    marker.evaluate("el => el.scrollIntoView({block:'center', behavior:'instant'})")
    page.wait_for_timeout(90)
    offset = marker.bounding_box()['y']
    assert timeline.evaluate('el => el.scrollTop') > 500
    tabs.nth(0).tap()
    tabs.nth(1).tap()
    expect(marker).to_be_in_viewport()
    assert abs(marker.bounding_box()['y'] - offset) < 3
    feed.insert(0, post('Just arrived', [], '2026-12-11T02:00:00Z'))
    page.evaluate("window.dispatchEvent(new Event('online'))")
    more = page.get_by_role('button', name='↑ New posts')
    expect(more).to_be_visible()
    assert abs(marker.bounding_box()['y'] - offset) < 3
    shot('restored')
    # Drop the partially visible article. Keep the nearest surviving one at the edge.
    first, neighbor = timeline.evaluate("""s => {
      const edge = s.querySelector('header').getBoundingClientRect().bottom
      return [...s.querySelectorAll('article')].filter(n => n.getBoundingClientRect().bottom > edge)
        .slice(0, 2).map(n => n.innerText.match(/Earlier [0-9]+/)[0])
    }""")
    feed[:] = [item for item in feed if item['body'] != first]
    page.evaluate("window.dispatchEvent(new Event('online'))")
    expect(page.get_by_text(first, exact=True)).to_have_count(0)
    top = page.get_by_text(neighbor, exact=True).evaluate("n => n.closest('article').getBoundingClientRect().top")
    assert abs(top - timeline.locator("header").evaluate("n => n.getBoundingClientRect().bottom")) < 3
    more.tap()
    expect(page.get_by_text('Just arrived', exact=True)).to_be_in_viewport()
    assert len(reactions) == 2


def verify(browser, origin, mode, output):
    zh = mode in ('direct', 'withdraw', 'denied', 'rejected', 'self')
    immediate = mode in ('direct', 'lost', 'self')
    page = browser.new_page(locale='zh-CN' if zh else 'en-US', is_mobile=True, has_touch=True,
                            reduced_motion='reduce', viewport={'width': 390 if zh else 320, 'height': 844 if zh else 568})
    page.set_default_timeout(6500)
    page.add_init_script("""
      window.Capacitor = {isNativePlatform: () => true}
      const read = FileReader.prototype.readAsDataURL
      FileReader.prototype.readAsDataURL = function(file) {
        if (file.name === 'second.png') window.releasePhoto = () => read.call(this, file)
        else read.call(this, file)
      }
    """)
    account, session, world = (str(uuid4()) for _ in range(3))
    now, expires = '2026-12-10T02:00:00Z', '2099-01-01T00:00:00Z'
    media, uploads, writes, proofs, errors = {}, [], [], [], []
    reactions, reads = [], []
    page.on('pageerror', lambda error: errors.append(str(error)))

    def post(body, ids, created):
        return dict(id=str(uuid4()), kind='user', author={'kind': 'self'}, body=body, mediaIds=ids,
                    media=[media[key] for key in ids], reactionCount=0, commentCount=0, reactedByMe=False,
                    reactionPreview=[], commentPreview=[], createdAt=created, version=1)

    # The service breaks time ties by UUID. Give the reading marker a stable
    # place halfway down the page, independent of the random IDs in this run.
    feed = [post(f'Earlier {i}', [], f'2026-11-15T02:00:{59-i:02d}Z') for i in range(22)]

    def ready(item):
        item.pop('failureCode', None)
        item.update(status='ready', mimeType='image/webp', version=3, width=16, height=16, byteSize=len(webp))

    def handle(route):
        req = route.request
        if not req.url.startswith(origin + '/'):
            return route.abort()
        path = urlsplit(req.url).path
        if not path.startswith('/v1/'):
            return route.continue_()
        if path == '/v1/media':
            if mode == 'denied':
                return route.fulfill(status=403, json={'error': {'code': 'PHOTO_STORAGE_PERMISSION_REQUIRED'}})
            uid, slot = str(uuid4()), str(uuid4())
            media[uid] = dict(id=uid, purpose='post_attachment', status='awaiting_upload', mimeType='image/jpeg',
                              byteSize=req.post_data_json['byteSize'], authorizationVersion=1, version=1, createdAt=now, updatedAt=now)
            data = dict(media=media[uid], upload=dict(id=slot, method='PUT', url=f'/v1/media/{uid}/uploads/{slot}',
                        requiredHeaders={'Content-Type': 'image/jpeg'}, expiresAt=expires))
        elif path.startswith('/v1/media/'):
            uid = path.split('/')[3]
            data = media[uid]
            if req.method == 'PUT':
                uploads.append(route)
                return
            if path.endswith('/complete'):
                if immediate or len(media) > 1:
                    ready(data)
                else:
                    data.update(status='verifying', failureCode='MEDIA_REVIEW_PENDING', version=2)
            elif path.endswith('/read-url'):
                proofs.append(uid)
                data = dict(mode='authorized_stream', url=f'/v1/media/{uid}/content', expiresAt=expires,
                            authorizationVersion=1, readProof='synthetic.' + 'a' * 43)
            elif path.endswith('/content'):
                return route.fulfill(content_type='image/webp', body=webp)
        elif path == '/v1/posts' and req.method == 'POST':
            writes.append(req.post_data_json)
            if mode == 'lost':
                return route.abort('connectionreset')
            data = post(writes[0]['body'], writes[0]['mediaIds'], now)
            feed.insert(0, data)
        elif path == '/v1/feed':
            reads.append(path)
            data = feed
        elif path.endswith('/reactions/me') and req.method == 'PUT':
            reactions.append((req.post_data_json, req.headers.get('idempotency-key')))
            if len(reactions) == 1:
                return route.fulfill(status=503, json={'error': {'code': 'UNAVAILABLE'}})
            assert path == f"/v1/posts/{feed[0]['id']}/reactions/me"
            feed[0].update(version=2, reactedByMe=True, reactionCount=1)
            data = dict(active=True, reactionCount=1, postVersion=2)
        elif path == '/v1/sessions/current':
            data = dict(id=session, accountId=account, expiresAt=expires)
        elif path == '/v1/accounts/me':
            data = dict(id=account, displayName='Ari', capabilities=dict(privateStoryDrafts=True))
        elif path == '/v1/operations/resolve':
            return route.fulfill(json={'campaign': None})
        elif path == '/v1/worlds':
            data = [dict(id=world, code='tide', enabled=True)]
        else:
            data = []
        return route.fulfill(json={'data': data, 'meta': {'nextCursor': None}})

    def button(cn, en):
        return page.get_by_role('button', name=cn if zh else en, exact=True)

    def shot(stage):
        if output:
            page.screenshot(path=output / f'{mode}-{stage}.png')

    def release_upload(index):
        with page.expect_request('**/complete'):
            uploads[index].fulfill(status=204)

    page.route('**/*', handle)
    caption = '今天的两束光' if zh else 'Two lights today'
    try:
        page.goto(origin + '/')
        page.locator('.app-bottom-nav button').nth(1).tap()
        expect(page.locator('article.moments-post')).to_have_count(len(feed))
        space = page
        if mode == 'self':
            button('我的空间', 'My space').tap()
            space = page.get_by_role('dialog', name='我的空间', exact=True)
        dialog = space.get_by_role('dialog').last
        preview = space.locator('.moments-local-preview')
        newest = space.locator('article.moments-post').first
        assert newest.evaluate('el => { const sc = el.parentNode.parentNode; sc.scrollTop = 910; return sc.scrollTop }') > 800
        images = page.evaluate("""() => {
          const c = document.createElement('canvas'), ctx = c.getContext('2d')
          c.width = c.height = 16
          function draw(color, type) {
            ctx.fillStyle = color; ctx.fillRect(0, 0, 16, 16)
            return c.toDataURL(type).split(',')[1]
          }
          return [draw('#eaa276'), draw('#5298c2'), draw('#89ba78', 'image/webp')]
        }""")
        first, second, webp = map(base64.b64decode, images)
        space.get_by_role('button', name='发动态' if zh else 'New post', exact=True).tap()
        dialog.locator('textarea').fill(caption)
        dialog.locator('input[type=file]').set_input_files([
            dict(name='first.png', mimeType='image/png', buffer=first),
            dict(name='second.png', mimeType='image/png', buffer=second)])
        publish = button('发表到私人空间', 'Post to my private space')
        page.wait_for_function('() => !!window.releasePhoto')
        expect(dialog.locator('img')).to_have_count(1)
        expect(publish).to_be_disabled()
        page.evaluate('window.releasePhoto()')
        expect(publish).to_be_enabled()
        sources = dialog.locator('img').evaluate_all('imgs => imgs.map(i => i.src)')
        assert len(set(sources)) == 2 and all(s.startswith('data:image/jpeg;') for s in sources)
        if mode == 'denied':
            publish.tap()
            button('返回编辑', 'Back to editing').tap()
        else:
            with page.expect_request('**/uploads/*'):
                publish.tap()
            expect(dialog).to_have_count(0)
            expect(preview).to_be_in_viewport()
            expect(space.get_by_text('正在上传照片 1 / 2' if zh else 'Uploading photo 1 of 2')).to_be_visible()
            assert newest.evaluate('el => !el.closest("[inert]")')
            assert preview.locator('img').evaluate_all('imgs => imgs.map(i => i.src)') == sources
            assert not writes and not proofs
            shot('sending')
            if mode == 'browse':
                actions = newest.get_by_role('button', name='Post actions')
                actions.tap()
                expect(actions).to_have_attribute('aria-expanded', 'true')
                actions.tap()
                newest.evaluate('el => el.parentNode.parentNode.scrollTop = 1200')
            if mode == 'pause':
                button('暂停', 'Pause').tap()
                expect(button('继续发表', 'Resume posting')).to_be_enabled()
                uploads[0].abort('aborted')
            elif mode == 'lost-permission':
                uploads[0].fulfill(status=403, json={'error': {'code': 'PHOTO_STORAGE_PERMISSION_REQUIRED'}})
                button('返回编辑', 'Back to editing').tap()
            elif mode == 'network':
                uploads[0].abort('connectionreset')
                expect(button('重试发表', 'Retry posting')).to_be_enabled()
            elif immediate:
                with page.expect_request('**/uploads/*'):
                    release_upload(0)
            else:
                release_upload(0)
                expect(dialog).to_have_count(0)
                expect(button('取消并编辑', 'Cancel and edit')).to_be_visible()
                if mode == 'browse':
                    assert newest.evaluate('el => el.parentNode.parentNode.scrollTop') > 500
                else:
                    expect(preview).to_be_in_viewport()
                expect(preview).to_have_text(caption)
                assert preview.locator('img').evaluate_all('imgs => imgs.map(i => i.src)') == sources
                assert not writes and not proofs and len(uploads) == 1
                shot('waiting')
                item = next(iter(media.values()))
                if mode == 'cancel':
                    button('取消并编辑', 'Cancel and edit').tap()
                elif mode == 'withdraw':
                    page.evaluate("window.dispatchEvent(new Event('xijie:consents-changed'))")
                    button('查看草稿', 'View draft').tap()
                elif mode == 'rejected':
                    item.update(status='rejected', failureCode='CONTENT_REJECTED', version=3)
                    button('查看草稿', 'View draft').tap()
                    expect(publish).to_be_disabled()
                else:
                    with page.expect_request('**/uploads/*'):
                        ready(item)
            if immediate or mode in ('approved', 'browse'):
                expect(preview).to_be_visible()
                expect(space.get_by_text('正在上传照片 2 / 2' if zh else 'Uploading photo 2 of 2')).to_be_visible()
                release_upload(1)
        if mode in ('direct', 'approved', 'self', 'browse'):
            expect(newest).to_contain_text(caption)
            if mode == 'browse':
                assert newest.evaluate('el => el.parentNode.parentNode.scrollTop') > 500
                newest.evaluate('el => el.parentNode.parentNode.scrollTop = 0')
            expect(newest).to_be_in_viewport()
            expect(newest.locator('img[src^="blob:"]')).to_have_count(2)
            expect(preview).to_have_count(0)
            assert len(uploads) == 2 and len(writes) == 1 and writes[0]['mediaIds'] == list(media) and set(proofs) == set(media)
            shot('published')
            if mode == 'browse':
                check_reading(page, newest, post, feed, reactions, reads, shot)
        else:
            expect(dialog.locator('textarea')).to_have_value(caption)
            expect(preview).to_have_count(0)
            assert dialog.locator('img').evaluate_all('imgs => imgs.map(i => i.src)') == sources
            if mode == 'lost':
                expect(dialog.get_by_text('Check your posts before retrying.')).to_be_visible()
            assert len(writes) == (1 if mode == 'lost' else 0) and not proofs
        assert not errors, errors
        print('PASS', mode)
    except Exception:
        shot('failure')
        print(page.locator('body').inner_text()[:420], errors[:2])
        raise
    finally:
        page.close()


if __name__ == '__main__':
    root = Path(sys.argv[1]).resolve()
    output = Path(sys.argv[2]).resolve() if len(sys.argv) > 2 else None
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(StaticApp, directory=str(root))) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch()
        try:
            for mode in ('direct', 'approved', 'self', 'browse', 'pause', 'network', 'cancel', 'withdraw',
                         'denied', 'lost-permission', 'rejected', 'lost'):
                verify(browser, f'http://127.0.0.1:{server.server_port}', mode, output)
        finally:
            browser.close()
            server.shutdown()
