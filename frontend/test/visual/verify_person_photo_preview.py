"""Run against a service-mode build. All accounts, images and responses are local fixtures."""
import base64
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


def verify(browser, origin):
    page = browser.new_page(locale='en-US', is_mobile=True, has_touch=True,
                            reduced_motion='reduce', viewport={'width': 360, 'height': 740})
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

    def respond(status):
        mid = str(uuid4())
        photo = dict(id=mid, width=24, height=24, mimeType='image/webp', byteSize=len(content),
                     status=status, purpose='person_photo', authorizationVersion=1, version=1,
                     createdAt=now, updatedAt=now)
        if status == 'verifying':
            photo.update(failureCode='MEDIA_REVIEW_PENDING')
        media[mid] = photo
        allocations.pop().fulfill(json={'data': {'media': photo}})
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
    picker.set_input_files(sample('red'))
    page.get_by_role('button', name='Not now', exact=True).tap()
    selected = page.get_by_alt_text('Unsaved photo 1')
    expect(selected).to_be_visible()
    assert not allocations and not permissions.grants
    assert not page.evaluate('JSON.stringify([localStorage, sessionStorage]).includes("data:image/")')
    page.get_by_role('button', name='Clear selection').tap()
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
    allocations.pop().fulfill(status=503, json={'error': {'code': 'UNAVAILABLE'}})
    expect(page.get_by_text('Local preview only')).to_be_visible()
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
    allocations.pop().fulfill(status=409, json={'error': {'code': 'CONTENT_REJECTED'}})
    expect(page.get_by_text('A photo did not pass review.', exact=False)).to_be_visible()
    expect(preview).to_have_count(0)
    expect(picker).to_be_enabled()
    expect(page.get_by_role('button', name='Retry photo save')).to_have_count(0)

    choose('pink')
    page.evaluate("window.dispatchEvent(new Event('xijie:consents-changed'))")
    expect(preview).to_have_count(0)
    allocations.pop().fulfill(status=403, json={'error': {'code': 'AUTHORIZATION_CHANGED'}})
    expect(picker).to_be_enabled()
    expect(preview).to_have_count(0)
    expect(page.get_by_role('button', name='Retry photo save')).to_have_count(0)
    assert not errors, errors
    page.close()


if __name__ == '__main__':
    root = Path(sys.argv[1]).resolve()
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(StaticApp, directory=str(root))) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch()
        try:
            verify(browser, f'http://127.0.0.1:{server.server_port}')
            print('Local character photos, retry, pending approval, portrait order and consent clearing passed.')
        finally:
            browser.close()
            server.shutdown()
