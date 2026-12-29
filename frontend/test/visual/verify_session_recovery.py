"""Android service build checks. All HTTP, user data and native storage are synthetic."""
from collections import Counter
import json
from pathlib import Path
import sys
from time import monotonic
from urllib.parse import unquote, urlsplit
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright
from consent_fixture import ConsentFixture


def verify(browser, root, scenario):
    denied = scenario != 'retry'
    opened = []
    page = browser.new_page(locale='en-US', has_touch=True, is_mobile=True, reduced_motion='reduce',
                            service_workers='block', viewport={'width': 320, 'height': 568})
    page.set_default_timeout(10000)
    account, session, world, person, chat = [str(uuid4()) for _ in range(5)]
    time = '2026-12-11T12:00:00Z'
    expires = '2099-12-10T12:00:00Z'
    old, new = 'Local lighthouse', 'Fresh lighthouse'
    message = dict(id=str(uuid4()), conversationId=chat, sequence='1', version=1,
                   author=dict(kind='persona', personId=person, displayName='Kai', aiGenerated=True),
                   kind='text', text=new, createdAt=time)
    summary = dict(kind='direct', personId=person, conversationId=chat, title='Kai',
                   lastActivityAt=time, lastMessage=dict(message, preview=new))
    fixture = ConsentFixture(session)
    calls, writes, errors = Counter(), [], []
    mode = 'denied' if denied else 'retry'
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.add_init_script('window.model = ' + json.dumps(dict(accountId=account, sessionId=session,
                         rows=[dict(name='Kai', group=False, preview=old, personId=person, conversationId=chat,
                                    world='tide')], version=1)) + """;
        model.expiresAt = Date.parse('2099-12-10T12:00:00Z')
        model.savedAt = Date.now() - 1000
        window.record = {snapshot:JSON.stringify(model), skipped:[], visits:[], badFrame:false}
        Object.defineProperty(navigator, 'onLine', {get: () => false})
        window.Capacitor = {
          isNativePlatform: () => true, getPlatform: () => 'android',
          isPluginAvailable: plugin => ['OfflineHome','OfflineCache'].includes(plugin),
          async nativePromise(plugin, method, args) {
            if (plugin !== 'OfflineHome') return {}
            record.visits.push(method)
            if (method === 'read') return {sessionPresent:true, snapshot:record.snapshot}
            if (method === 'bind') {
              if (args.accountId !== model.accountId || args.sessionId !== model.sessionId) throw Error('scope')
              return {binding:'local-only'}
            }
            if (method === 'clear') record.snapshot = null
            if (method === 'write') record.snapshot = args.snapshot
            return {}
          }
        }
        new MutationObserver(() => {
          if (document.querySelector('.auth-account-start, .auth-account-form, .auth-social-button')) record.badFrame = true
          const rows = document.querySelectorAll('.meet-conversation')
          if (rows.length > 1) record.badFrame = true
          if (rows.length === 1) record.home = true
          if (record.home && document.querySelector('.meet-page') && !rows.length && !record.search) record.skipped.push(performance.now())
        }).observe(document, {childList:true,subtree:true})
    """)

    def handle(route):
        nonlocal mode
        req = route.request
        path = urlsplit(req.url).path
        if not req.url.startswith('https://localhost/'):
            return route.abort()
        if not path.startswith('/v1/'):
            asset = (root / (unquote(path).lstrip('/') or 'index.html')).resolve()
            if root not in asset.parents or not asset.is_file():
                return route.fulfill(status=404)
            return route.fulfill(path=asset)
        calls[path] += 1
        if scenario == 'chat' and mode == 'denied' and path.endswith(('/offline-life/events','/call-sessions','/voice-messages')):
            return route.fulfill(status=403,json={'error':{'code':'STORAGE_PERMISSION_REQUIRED'}})
        if scenario == 'chat' and req.method == 'POST':
            if path == '/v1/conversations':
                assert req.post_data_json['personId'] == person
                opened.append(path)
                if mode == 'denied':
                    return route.fulfill(status=403,json={'error':{'code':'FORBIDDEN'}})
                return route.fulfill(json={'data':dict(kind='direct',id=chat,personId=person,canSend=True)})
            if path == '/v1/accounts/me/consents':
                assert req.post_data_json['purpose'] == 'private_story_storage'
                mode = 'ready'
                return fixture.handle(route)
        if req.method != 'GET':
            writes.append((path, req.method))
            return route.fulfill(status=405)
        if path == '/v1/sessions/current':
            if calls[path] == 1:
                return route.fulfill(status=503, json={'error':{'code':'UNAVAILABLE'}})
            data = dict(id=session, accountId=account, expiresAt=expires)
        elif path == '/v1/accounts/me':
            data = dict(id=account, displayName='Ari', capabilities=dict(privateStoryDrafts=True))
        elif path == '/v1/accounts/me/consents':
            meta = fixture.meta()
            if mode == 'denied':
                meta['storyStorage'].update(allowed=False, privateFeedAllowed=False)
            return route.fulfill(json={'data':[], 'meta':meta})
        elif path.startswith('/v1/policies/'):
            return fixture.handle(route)
        elif path == '/v1/operations/resolve':
            return route.fulfill(json={'campaign':None})
        elif path == '/v1/persons':
            if calls[path] == 1:
                return route.abort('connectionreset')
            data = [dict(id=person, worldId=world, displayName='Kai', relationship='Friend', version=1, createdAt=time)]
        elif path == '/v1/worlds':
            data = [dict(id=world, code='tide', enabled=True)]
        elif path == '/v1/conversations':
            assert req.headers.get('x-xijie-expected-session') == session
            if mode == 'denied':
                return route.fulfill(status=403, json={'error':{'code':'STORAGE_PERMISSION_REQUIRED'}})
            if mode == 'retry' and calls[path] < 3:
                return route.fulfill(status=503, json={'error':{'code':'UNAVAILABLE'}})
            data = [summary]
        elif path == '/v1/conversations/'+chat:
            data = dict(kind='direct',id=chat,personId=person,canSend=True)
        elif path.endswith('/messages'):
            data = [message]
        elif path.endswith('/memories') and mode == 'denied':
            return route.fulfill(status=403, json={'error':{'code':'STORAGE_PERMISSION_REQUIRED'}})
        else:
            data = []
        return route.fulfill(json={'data':data,'meta':{'nextCursor':None}})

    page.route('**/*', handle)
    try:
        start = monotonic()
        page.goto('https://localhost/')
        row = page.locator('.meet-conversation')
        expect(row).to_have_count(1)
        expect(row).to_contain_text(old)
        first = monotonic() - start
        print('cached row',round(first,2),'seconds, session checks',calls['/v1/sessions/current'],flush=True)
        review = page.get_by_role('button', name='Review storage', exact=True)
        if denied:
            expect(review).to_be_visible(timeout=22000)
            expect(row).not_to_contain_text(old)
            expect(row).not_to_contain_text(new)
            page.wait_for_function("record.snapshot && JSON.parse(record.snapshot).rows.length === 1 && !JSON.parse(record.snapshot).rows[0].preview")
            disk = page.evaluate('JSON.parse(record.snapshot).rows[0]')
            assert not disk.get('conversationId') and not disk.get('at')
            if scenario == 'chat':
                page.evaluate('record.search = true')
                row.tap()
                draft = page.locator('.chat-entry-input')
                one = page.locator('#chat-read-availability')
                expect(one).to_have_count(1)
                expect(one).not_to_contain_text('draft')
                away = page.locator('details').filter(has=page.get_by_text('While you were away', exact=True))
                away.locator('summary').tap()
                expect(away).to_contain_text('Review storage in this chat')
                expect(away.get_by_role('button')).to_have_count(0)
                expect(page.get_by_text('Call records could not be loaded.', exact=False)).to_have_count(0)
                assert not any(p.endswith(('/offline-life/events','/call-sessions','/voice-messages')) for p in calls)
                away.locator('summary').tap()
                draft.fill('Unsent note 🌿')
                expect(one).to_contain_text('Your draft is still here')
                page.locator('.chat-more').tap()
                expect(page.get_by_text('Photo', exact=True)).to_be_visible()
                review_button = page.locator('#chat-read-availability button')
                expect(review_button).to_be_in_viewport()
                page.evaluate('''() => {
                    const one = document.querySelector('#chat-read-availability')
                    const watch = () => {
                      if (!one.isConnected || document.querySelectorAll('#chat-read-availability').length !== 1 ||
                          !one.innerText.includes('Your draft is still here')) window.lostNotice=true
                    }
                    window.guard = new MutationObserver(watch)
                    guard.observe(document.body, {childList:true,subtree:true,characterData:true})
                }''')
                before = calls.copy()
                for _ in range(12):
                    page.wait_for_timeout(5000)
                    expect(one).to_have_count(1)
                    expect(draft).to_have_value('Unsent note 🌿')
                page.evaluate('guard.disconnect()')
                assert not page.evaluate('!!window.lostNotice')
                for path, count in calls.items():
                    if path in ['/v1/conversations','/v1/conversations/'+chat+'/messages'] or '/memories' in path or path.endswith(('/offline-life/events','/voice-messages','/call-sessions')):
                        assert count == before[path], (path,count,before[path])
                assert not fixture.grants and not writes and len(opened) == 1
                print('chat and menu stable for 60s with no repeated history reads',flush=True)
                page.locator('.chat-more').tap()
                offset = page.locator('.chat-history').evaluate('el=>el.scrollTop')
                review_button.tap()
                sheet = page.get_by_role('dialog').last
                expect(sheet).to_contain_text('It won’t send drafts')
                expect(sheet).to_contain_text('The older terms aren’t available to compare')
                allow = page.get_by_role('button', name='Allow storage and return', exact=True)
                expect(allow).to_be_enabled()
                page.get_by_role('button', name='Not now', exact=True).tap()
                expect(allow).to_have_count(0)
                expect(draft).to_have_value('Unsent note 🌿')
                assert abs(page.locator('.chat-history').evaluate('el=>el.scrollTop')-offset)<=1
                assert not fixture.grants and not writes
                review_button.tap()
                allow.tap()
                expect(one).to_have_count(0)
                expect(page.locator('.chat-history')).to_contain_text(new)
                expect(draft).to_have_value('Unsent note 🌿')
                expect(away).to_have_count(0)
                assert any(p.endswith('/offline-life/events') for p in calls)
                assert fixture.grants == ['private_story_storage'] and not writes and len(opened)==1
                assert not errors
                print('PASS chat local review, cancel, grant for storage only, automatic read, no message sent',flush=True)
                return
            reads = calls['/v1/conversations']
            page.evaluate("record.search = true")
            page.locator('.meet-search-toggle').last.tap()
            entry = page.locator('.meet-search-bar input')
            entry.fill('Kai')
            expect(page.locator('.meet-page')).to_contain_text('Kai')
            expect(entry).to_have_value('Kai')
            page.wait_for_timeout(600)
            assert not any('search' in url for url in calls)
            page.locator('.meet-search-cancel').tap()
            expect(review).to_have_count(1)
            review.tap()
            expect(page.get_by_role('dialog').last).to_be_visible()
            expect(page.get_by_role('dialog').last).to_contain_text('It won’t send drafts')
            page.keyboard.press('Escape')
            expect(page.get_by_role('dialog')).to_have_count(0)
            expect(review).to_be_visible()
            assert not writes
            for _ in range(12):
                page.wait_for_timeout(5000)
                expect(review).to_have_count(1)
                expect(row).to_have_count(1)
                assert calls['/v1/conversations'] == reads
            print('denied, one action for 60s, no restricted retries',flush=True)
            mode = 'ready'
            page.evaluate("dispatchEvent(new Event('xijie:consents-changed'))")
        expect(row).to_contain_text(new, timeout=22000)
        expect(review).to_have_count(0)
        assert page.evaluate('navigator.onLine') is False
        page.wait_for_function("record.snapshot && JSON.parse(record.snapshot).rows[0]?.preview === 'Fresh lighthouse'")
        assert not page.evaluate('record.badFrame')
        assert not page.evaluate('record.skipped.length')
        assert not writes and not errors
        print('PASS',mode,'seconds',round(monotonic()-start,2),'GETs',dict(calls),flush=True)
    except Exception:
        print(page.locator('body').inner_text()[:300],dict(calls),writes,errors,page.evaluate('record.visits'),flush=True)
        raise
    finally:
        page.close()


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        try:
            for scenario in sys.argv[2:] or ['retry','denied','chat']:
                assert scenario in ('retry','denied','chat')
                verify(browser, Path(sys.argv[1]).resolve(), scenario)
        finally:
            browser.close()
