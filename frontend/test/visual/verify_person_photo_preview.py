"""Run against a service-mode build. All accounts, images and responses are local fixtures."""
import argparse
import base64
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from time import monotonic
from urllib.parse import urlsplit
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright
from verify_world import StaticApp
from consent_fixture import ConsentFixture


def verify(browser, origin, *, width=360, height=740, large=False, shots=None):
    def snapshot(label):
        if shots:
            shots.mkdir(exist_ok=True, parents=True)
            path = shots / f'{browser.browser_type.name}-{width}-{label}.png'
            page.screenshot(path=str(path), animations='disabled')

    page = browser.new_page(locale='en-US', is_mobile=True, has_touch=True,
                            reduced_motion='reduce', viewport={'width': width, 'height': height})
    if large:
        page.add_init_script("localStorage.setItem('elysium.v1',JSON.stringify({large:true}))")
    page.set_default_timeout(6000)
    account, session, world, pid, draft = [str(uuid4()) for _ in range(5)]
    now = '2026-12-01T00:00:00Z'
    target = dict(kind='person_draft', id=draft)
    person = dict(id=pid, worldId=world, displayName='Kai', relationship='Friend', version=1,
                  createdAt=now, status='active', photoTarget=target, mediaIds=[], media=[])
    card = dict(id=world, code='tide', enabled=True)
    media, allocations, errors = {}, [], []
    permissions = ConsentFixture(session)
    page.on('pageerror', lambda error: errors.append(str(error)))

    def sample(color):
        url = page.evaluate("""color => {
          const c = document.createElement('canvas')
          c.width = c.height = 24
          const g = c.getContext('2d')
          g.fillStyle = color
          g.fillRect(0, 0, 24, 24)
          return c.toDataURL('image/webp')
        }""", color)
        return dict(name='local.webp', mimeType='image/webp', buffer=base64.b64decode(url.split(',')[1]))

    content = sample('green')['buffer']

    def held_request():
        # WebKit can emit the request before its interception callback runs.
        # Wait for the actual route, and never silently accept a duplicate.
        until = monotonic() + 3
        while not allocations and monotonic() < until:
            page.wait_for_timeout(10)
        assert len(allocations) == 1, len(allocations)
        return allocations.pop()

    def respond(status):
        mid = str(uuid4())
        photo = dict(id=mid, width=24, height=24, mimeType='image/webp', byteSize=len(content),
                     status=status, purpose='person_photo', authorizationVersion=1, version=1,
                     createdAt=now, updatedAt=now)
        if status == 'verifying':
            photo.update(failureCode='MEDIA_REVIEW_PENDING')
        media[mid] = photo
        held_request().fulfill(json={'data': {'media': photo}})
        return mid

    def publish(ids):
        person.pop('photoUpdate', None)
        person.update(version=person['version'] + 1, mediaIds=ids, media=[media[i] for i in ids])

    def handle(route):
        req = route.request
        path = urlsplit(req.url).path
        if not req.url.startswith(origin + '/'):
            return route.abort()
        if not path.startswith('/v1/'):
            return route.continue_()
        if permissions.handle(route):
            return
        data, meta = [], dict(nextCursor=None)
        if path == '/v1/sessions/current':
            data = dict(id=session, accountId=account, expiresAt='2099-12-10T12:00:00Z')
        elif path == '/v1/accounts/me':
            data = dict(id=account, displayName='Ari', capabilities=dict(privateStoryDrafts=True))
        elif path == '/v1/persons':
            data = [person]
        elif path == '/v1/worlds':
            data = [card]
        elif path == '/v1/worlds/' + world:
            data = card
        elif path == '/v1/media':
            assert req.headers['x-xijie-expected-session'] == session
            assert req.post_data_json['target'] == target
            allocations.append(route)  # Hold network completion until the preview is visible.
            return
        elif path.endswith('/read-url'):
            data = dict(mode='authorized_stream', url=path.replace('/read-url', '/content'),
                        expiresAt='2099-12-10T12:00:00Z', authorizationVersion=1, readProof='test.' + 'a'*43)
        elif path.endswith('/content'):
            return route.fulfill(body=content, content_type='image/webp')
        elif path == '/v1/persons/' + pid:
            if req.method == 'PATCH':
                body = req.post_data_json
                assert req.headers['x-xijie-expected-session'] == session
                assert req.headers['if-match'] == '"v%d"' % person['version']
                if body.get('allowPending'):
                    person.update(version=person['version'] + 1, photoUpdate='pending')
                else:
                    publish(body['mediaIds'])
            data = person
        return route.fulfill(json={'data': data, 'meta': meta})

    page.route('**/*', handle)
    page.goto(origin)
    page.locator('.meet-conversation').first.tap()
    page.locator('.chat-profile-link').first.tap()
    page.locator('button[aria-label="About them"]').last.tap()
    picker = page.get_by_label('Add character photos')
    preview = page.get_by_alt_text('Local preview of photo 1')
    first = page.get_by_role('button', name='Choose photo 1')
    second = page.get_by_role('button', name='Choose photo 2')

    def choose(color):
        with page.expect_request(origin + '/v1/media'):
            picker.set_input_files(sample(color))
        expect(preview).to_be_visible()
        expect(page.get_by_text('Local preview · Uploading…')).to_be_visible()
        assert preview.evaluate('img => img.src.startsWith("data:image/jpeg") && img.naturalWidth === 24')
        assert not page.evaluate('JSON.stringify([localStorage, sessionStorage]).includes("data:image/")')

    # Declining leaves only an in-memory selection. The existing account
    # grant for private text never permits uploading a profile photo.
    # Enter through the real label at the lower edge. A retained selection
    # below the fold would satisfy to_be_visible() but still appear lost.
    label = picker.locator('..')
    label.evaluate("el => el.scrollIntoView({block:'end', behavior:'instant'})")
    with page.expect_file_chooser() as chooser:
        label.tap()
    chooser.value.set_files(sample('red'))
    expect(page.get_by_role('button', name='Not now', exact=True)).to_be_visible()
    snapshot('permission')
    page.get_by_role('button', name='Not now', exact=True).tap()
    selected = page.get_by_alt_text('Unsaved photo 1')
    expect(selected).to_be_in_viewport(ratio=1)
    expect(page.get_by_role('group', name='Unsaved photos')).to_be_focused()
    assert page.viewport_size == dict(width=width, height=height)
    snapshot('selected')
    for action in ('Continue saving photos', 'Clear selection'):
        button = page.get_by_role('button', name=action)
        expect(button).to_be_in_viewport(ratio=1)
        assert button.evaluate("""el => {
            const r = el.getBoundingClientRect()
            return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
        }""")
    assert not allocations and not permissions.grants
    assert not page.evaluate('JSON.stringify([localStorage, sessionStorage]).includes("data:image/")')
    page.get_by_role('button', name='Clear selection').tap()
    expect(picker).to_be_focused()
    expect(label).to_be_in_viewport(ratio=1)
    expect(selected).to_have_count(0)
    picker.set_input_files(sample('red'))
    page.get_by_role('button', name='Not now', exact=True).tap()
    page.get_by_role('button', name='Continue saving photos').tap()
    assert not allocations and not permissions.grants
    with page.expect_request(origin + '/v1/media'):
        page.get_by_role('button', name='Allow and save photos').tap()
    assert permissions.grants == ['private_person_photo_storage']
    expect(preview).to_be_visible()
    expect(selected).to_have_count(0)
    expect(page.get_by_text('Local preview · Uploading…')).to_be_visible()
    expect(first).to_have_count(0)
    held_request().fulfill(status=503, json={'error': {'code': 'UNAVAILABLE'}})
    expect(page.get_by_text('Local preview only')).to_be_visible()
    expect(page.get_by_role('button', name='Retry photo save')).to_be_in_viewport(ratio=1)
    snapshot('retry')
    with page.expect_request(origin + '/v1/media'):
        page.get_by_role('button', name='Retry photo save').tap()
    first_id = respond('ready')
    expect(first.locator('img')).to_be_visible()
    expect(preview).to_have_count(0)

    choose('blue')
    second_id = respond('verifying')
    expect(page.get_by_text('Local preview only')).to_be_visible()
    expect(page.get_by_text('Saved', exact=True)).to_have_count(0)
    expect(first).to_have_attribute('aria-pressed', 'true')
    expect(second).to_have_count(0)
    media[second_id].update(status='ready', failureCode=None)
    publish([first_id, second_id])
    page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
    expect(second.locator('img')).to_be_visible()
    expect(preview).to_have_count(0)
    assert person['mediaIds'] == [first_id, second_id]
    second.tap()
    page.get_by_role('button', name='Use as portrait').tap()
    expect(page.get_by_role('button', name='Use as portrait')).to_have_count(0)
    assert person['mediaIds'] == [second_id, first_id]

    choose('yellow')
    respond('verifying')
    expect(page.get_by_text('Local preview only')).to_be_visible()
    person.update(version=person['version'] + 1, photoUpdate='rejected')
    page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
    expect(page.get_by_text('A photo violated our rules.', exact=False)).to_be_visible()
    expect(preview).to_have_count(0)
    expect(picker).to_be_enabled()
    assert person['mediaIds'] == [second_id, first_id]

    choose('orange')
    held_request().fulfill(status=409, json={'error': {'code': 'CONTENT_REJECTED'}})
    expect(page.get_by_text('A photo did not pass review.', exact=False)).to_be_visible()
    expect(preview).to_have_count(0)
    expect(picker).to_be_enabled()
    expect(page.get_by_role('button', name='Retry photo save')).to_have_count(0)

    choose('pink')
    page.evaluate("window.dispatchEvent(new Event('xijie:consents-changed'))")
    expect(preview).to_have_count(0)
    held_request().fulfill(status=403, json={'error': {'code': 'AUTHORIZATION_CHANGED'}})
    expect(picker).to_be_enabled()
    expect(preview).to_have_count(0)
    expect(page.get_by_role('button', name='Retry photo save')).to_have_count(0)
    page.unroute_all(behavior='wait')
    assert not allocations and not errors, (allocations, errors)
    page.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('build', type=Path)
    parser.add_argument('--screenshots', type=Path)
    parser.add_argument('--webkit', action='store_true', help='Also run on Playwright WebKit')
    args = parser.parse_args()
    root = args.build.resolve()
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(StaticApp, directory=str(root))) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            for engine in ([pw.chromium, pw.webkit] if args.webkit else [pw.chromium]):
                browser = engine.launch()
                try:
                    for w, h, large in [(360, 740, False), (320, 568, True), (412, 915, True), (690, 360, False)]:
                        verify(browser, f'http://127.0.0.1:{server.server_port}', width=w, height=h,
                               large=large, shots=args.screenshots)
                        print('PASS', engine.name, w, h, 'large' if large else 'normal',
                              'defer, local preview, retry, approval, portrait order, consent clearing')
                finally:
                    browser.close()
        finally:
            server.shutdown()
