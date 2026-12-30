"""Run against a service-mode build. All notices and API responses are local fixtures."""
import argparse
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright
from consent_fixture import AUTHORITIES, ConsentFixture
from verify_gift_journey import catalog
from verify_world import StaticApp


def uid():
    return str(uuid4())


def check(browser, origin, case, gift, shots):
    zh = case in ('read', 'opened', 'gone')
    received = case != 'sent'
    page = browser.new_page(locale='zh-CN' if zh else 'en-US', is_mobile=True, has_touch=True, reduced_motion='reduce',
                            viewport=dict(width=390 if zh else 320, height=844 if zh else 568))
    page.set_default_timeout(6000)
    account, session, person, world, chat, ref = (uid() for _ in range(6))
    then, now = '2026-12-20T02:00:00Z', '2026-12-21T10:00:00Z'
    permissions = ConsentFixture(session, ('privacy_notice', *AUTHORITIES))
    notice = dict(id=uid(), version=1, type='gift_received' if received else 'gift_arrived', sourceEventId=uid(),
                  objectId=ref, personId=person, createdAt=then, readAt=None if case == 'read' else now,
                  target=dict(kind='received_gift' if received else 'delivery', id=ref))
    note = 'By the sycamore tree'
    detail = dict(id=ref, personId=person, conversationId=chat, version=1, quantity=1, note=note, createdAt=then,
                  giftSnapshot=gift, personSnapshot=dict(id=person, displayName='Kai', worldId=world, version=1,
                                                        worldVersion=1, accessVersion=1, audience='person'))
    collection = '/v1/received-gifts' if received else '/v1/gift-deliveries'
    target = collection + '/' + ref
    if received:
        detail.update(sourceDeliveryId=uid(), openedAt=now, placement='record', displayable=False,
                      origin=dict(kind='persona_return', contentOrigin='ai_generated',
                                  policyVersion='person-gift-returns-v1', generationJobId=uid()))
        opened = dict(detail, version=2)
        if case == 'unopened':
            detail.update(openedAt=None, placement=None)
    else:
        detail.update(source='trial', cost=gift['cost'], status='arrived', scheduledArrivalAt=now, arrivedAt=now,
                      failedAt=None, debitTransactionId=uid() if gift['cost'] else None, reversalTransactionId=None)
    message = dict(id=uid(), conversationId=chat, sequence='1', version=1, createdAt=then, kind='text', text='Today',
                   preview='Today', author=dict(kind='self'))
    data = {
        '/v1/sessions/current': dict(id=session, accountId=account, expiresAt='2099-01-01T00:00:00Z'),
        '/v1/accounts/me': dict(id=account, displayName='Ari', capabilities=dict(privateStoryDrafts=True)),
        '/v1/persons': [dict(id=person, worldId=world, displayName='Kai', relationship='Friend', version=1, createdAt=then)],
        '/v1/worlds/' + world: dict(id=world, code='tide', enabled=True),
        '/v1/worlds': [dict(id=world, code='tide', enabled=True)],
        '/v1/conversations': [dict(kind='direct', personId=person, conversationId=chat,
                                   title='Kai', lastActivityAt=then, lastMessage=message)],
        '/v1/wallet': dict(version=1, asOf=now, balances=[]),
        '/v1/gift-catalog': [dict(gift, unitPostage=gift['cost'], acceptsVoucher=False, availableSources=['trial'])],
        collection: [detail],
    }
    reads, writes, errors = [], [], []
    page.on('pageerror', lambda error: errors.append(str(error)))

    def handle(route):
        request = route.request
        if not request.url.startswith(origin + '/'):
            return route.abort()
        path = urlsplit(request.url).path
        if not path.startswith('/v1/'):
            return route.continue_()
        if path == '/v1/operations/resolve':
            return route.fulfill(json={'campaign': None})
        if path.startswith('/v1/policies/') or path == '/v1/accounts/me/consents':
            if 'x-xijie-expected-session' in request.headers and permissions.handle(route):
                return
        if request.method != 'GET':
            writes.append((path, request.method, request.headers.get('idempotency-key'), request.post_data))
            if path == '/v1/notifications/' + notice['id'] and request.method == 'PATCH':
                if len(writes) == 1:
                    return route.fulfill(status=503, json={'error': {'code': 'UNAVAILABLE'}})
                notice.update(version=2, readAt=now)
                return route.fulfill(json={'data': notice})
            if case == 'unopened' and path == target + '/open' and request.method == 'POST':
                detail.update(opened)
                return route.fulfill(json={'data': detail})
            return route.abort()
        if path == '/v1/notifications':
            return route.fulfill(json={'data': [notice], 'meta': dict(nextCursor=None, totalCount=1,
                                                                      unreadCount=int(not notice['readAt']))})
        if path == target:
            reads.append(path)
            if case in ('denied', 'gone'):
                return route.fulfill(status=403 if case == 'denied' else 410, json={'error': {'code': 'NOT_FOUND'}})
            if len(reads) == 1:
                return route.fulfill(status=503, json={'error': {'code': 'UNAVAILABLE'}})
            return route.fulfill(json={'data': detail})
        return route.fulfill(json={'data': data.get(path, []), 'meta': {'nextCursor': None}})

    def snap(name):
        if shots:
            shots.mkdir(exist_ok=True, parents=True)
            page.screenshot(path=str(shots / f'{case}-{name}.png'), animations='disabled')

    page.route('**/*', handle)
    try:
        page.goto(origin)
        page.get_by_role('button', name='系统通知' if zh else 'System notices').first.tap()
        toggle = page.locator('.asset-notice-toggle')
        action = page.locator('.asset-notice-balance button')
        problem = page.locator('.asset-notice [role=alert]')
        retry = problem.get_by_role('button', name='重试' if zh else 'Retry')
        toggle.tap()
        if case != 'read':
            action.tap()
        expect(problem).to_be_visible()
        expect(action).to_have_count(0)
        snap('interrupted')
        if case in ('denied', 'gone'):
            expect(problem).to_contain_text('无法查看' if zh else 'no longer available')
            expect(retry).to_have_count(0)
            expect(page.get_by_text(note)).to_have_count(0)
            assert reads == [target] and not writes
        elif case == 'read':
            retry.tap()
            expect(problem).to_have_count(0)
            expect(action).to_be_visible()
            assert not reads and len(writes) == 2 and writes[0][2] and writes[0] == writes[1]
        else:
            assert reads == [target] and not writes
            retry.tap()
            opened_view = page.get_by_text(note).first if received else page.get_by_role('region', name='Parcel receipt')
            expect(opened_view).to_be_visible()
            expect(problem).to_have_count(0)
            snap('opened')
            back = ('关闭' if zh else 'Close') if received else 'Back'
            page.get_by_role('button', name=back, exact=True).last.tap()
            expect(toggle).to_have_attribute('aria-expanded', 'true')
            expect(toggle).to_be_focused()
            assert reads == [target, target]
            assert [w[0] for w in writes] == ([target + '/open'] if case == 'unopened' else [])
        assert not errors and not permissions.grants, errors
        snap('result')
        print('PASS', case, 'target reads', len(reads), 'writes', len(writes))
    except Exception:
        snap('failure')
        print('FAIL', case, page.locator('body').inner_text()[-480:], errors, len(reads), [w[:2] for w in writes])
        raise
    finally:
        page.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('build', type=Path)
    parser.add_argument('--screenshots', type=Path)
    args = parser.parse_args()
    gift = catalog()['paper-crane']
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(StaticApp, directory=str(args.build.resolve()))) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch()
        try:
            for scenario in ('read', 'sent', 'opened', 'unopened', 'denied', 'gone'):
                check(browser, f'http://127.0.0.1:{server.server_port}', scenario, gift, args.screenshots)
        finally:
            browser.close()
            server.shutdown()
