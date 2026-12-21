"""Exercise the production gift UI. Local synthetic data, no store or upload calls."""
import argparse
import json
import subprocess
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright
from verify_world import StaticApp


PAPER = ('paper-crane', 'postcard', 'family-letter')
LIGHTS = ('blessing-river-lantern', 'star-lamp', 'path-lamp', 'beacon')


def catalog():
    source = Path(__file__).parents[2] / 'src/gifts/catalog.ts'
    raw = subprocess.check_output(['node', '--no-warnings', '--experimental-transform-types', '--input-type=module',
                                   '-e', 'import {giftCatalog} from ' + json.dumps(source.as_uri()) +
                                   '; process.stdout.write(JSON.stringify(giftCatalog))'])
    return {item['id']: item for item in json.loads(raw) if item['available'] and
            item['effect'] not in ('build', 'fuel') and 'person' in item['audience']}


def run(browser, origin, locale, width, night, code='tide', focused='paper-crane', lost=False, missing=False, history=None, filter_free=False, reversed_debit=False, motion=False):
    zh = locale == 'zh-CN'
    page = browser.new_page(locale=locale, is_mobile=True, has_touch=True, reduced_motion='no-preference' if motion else 'reduce',
                            viewport={'width': width, 'height': 568 if width == 320 else 844}, timezone_id='Asia/Singapore')
    page.set_default_timeout(6000)
    page.clock.set_fixed_time('2026-12-20T21:10:00+08:00' if night else '2026-12-20T10:10:00+08:00')
    account, session, world, person, chat = [str(uuid4()) for _ in range(5)]
    now = '2026-12-19T02:00:00.000Z'
    name = '小岚' if zh else 'Kai'
    initial = dict(id=str(uuid4()), conversationId=chat, sequence='1', version=1, createdAt=now,
                   kind='text', text='See you', author=dict(kind='self'))
    summary = dict(kind='direct', personId=person, conversationId=chat, title=name,
                   lastActivityAt=now, lastMessage=dict(initial, preview=initial['text']))
    errors, writes, blocked, accepted, cards, photo_requests = [], [], [], {}, [], []
    page.on('pageerror', lambda error: errors.append(str(error)))
    label = 'name' if zh else 'en'
    page.add_init_script("""Object.defineProperty(navigator,'clipboard',{value:{
        writeText:async()=>{throw new Error('Copy disabled')}
    }})""")

    def delivery(gift, note, status='arrived'):
        return dict(id=str(uuid4()), personId=person, conversationId=chat, version=1,
                    giftSnapshot=items[gift], personSnapshot=dict(id=person, displayName=name, worldId=world,
                    version=1, worldVersion=1, accessVersion=1, audience='person'), quantity=1, note=note, source='trial',
                    cost=items[gift]['cost'], status=status, createdAt=now, scheduledArrivalAt=now,
                    arrivedAt=now if status == 'arrived' else None, failedAt=now if status == 'delivery_failed' else None,
                    debitTransactionId=str(uuid4()) if items[gift]['cost'] else None, reversalTransactionId=None)

    if history:
        for gift in LIGHTS:
            accepted[gift] = delivery(gift, items[gift][label], history if gift == focused else 'arrived')
        if reversed_debit:
            accepted[focused]['reversalTransactionId'] = str(uuid4())
        # A parcel to another person with the same display name cannot appear here.
        other = delivery('paper-crane', 'Other account record')
        other['personId'] = other['personSnapshot']['id'] = str(uuid4())
        other['conversationId'] = str(uuid4())
        accepted['someone-else'] = other
    if missing:
        page.add_init_script("""const acquire=HTMLCanvasElement.prototype.getContext;
            HTMLCanvasElement.prototype.getContext=function(name, ...rest){
                return name.startsWith('webgl') ? null : acquire.call(this,name,...rest)
            }""")

    def handle(route):
        req = route.request
        path = urlsplit(req.url).path
        if not req.url.startswith(origin + '/'):
            return route.abort()
        if not path.startswith('/v1/'):
            if missing and (focused in path or '/case-' in path and not any('/case-' in p for p in blocked)) and path.endswith('.webp'):
                blocked.append(path)
                return route.abort()
            return route.continue_()
        if path == '/v1/policies/current':
            assert req.method == 'GET' and 'x-xijie-expected-session' not in req.headers
            return route.fulfill(status=503)
        if path == '/v1/sessions/current':
            data = dict(id=session, accountId=account, expiresAt='2099-12-10T12:00:00Z')
        elif path == '/v1/accounts/me':
            data = dict(id=account, displayName='Ari', capabilities=dict(privateStoryDrafts=True))
        elif path == '/v1/operations/resolve':
            return route.fulfill(json={'campaign': None})
        elif path == '/v1/persons':
            data = [dict(id=person, worldId=world, displayName=name, relationship='Friend', version=1, createdAt=now)]
        elif path == '/v1/worlds':
            data = [dict(id=world, code=code, enabled=True)]
        elif path == '/v1/worlds/' + world:
            data = dict(id=world, code=code, enabled=True)
        elif path == '/v1/conversations':
            data = [summary] if req.method == 'GET' else dict(id=chat, personId=person, kind='direct', canSend=True)
        elif path == f'/v1/conversations/{chat}/messages':
            data = [initial, *cards]
        elif path == '/v1/wallet':
            data = dict(version=1, asOf=now, balances=[])
        elif path == '/v1/gift-catalog':
            data = [dict(g, unitPostage=g['cost'], acceptsVoucher=False, availableSources=['trial']) for g in items.values()]
        elif path == '/v1/gift-deliveries':
            if req.method == 'POST':
                body, key = req.post_data_json, req.headers['idempotency-key']
                assert req.headers['x-xijie-expected-session'] == session
                assert body['personId'] == person and body['giftId'] == focused
                assert body['quantity'] == 1 and body['source'] == 'trial' and items[focused]['cost'] == 0
                writes.append((key, body))
                if key not in accepted:
                    accepted[key] = delivery(focused, body['note'])
                    if lost:
                        return route.abort('connectionreset')
                data = accepted[key]
            else:
                data = list(accepted.values())
        elif path.startswith('/v1/gift-deliveries/'):
            if path.endswith('/photo'):
                photo_requests.append(req.method)
                return route.fulfill(status=403, json={'error': {'code': 'GIFT_PHOTO_PERMISSION_REQUIRED'}})
            data = next(d for d in accepted.values() if d['id'] == path.split('/')[-1])
        else:
            if req.method != 'GET' and path.startswith(('/v1/wallet', '/v1/media', '/v1/play')):
                errors.append('unexpected write ' + path)
            data = []
        return route.fulfill(json=dict(data=data, meta={'nextCursor': None}))

    def snapshot(suffix):
        if args.screenshots:
            args.screenshots.mkdir(exist_ok=True, parents=True)
            page.screenshot(path=str(args.screenshots / f'{locale}-{code}-{focused}-{suffix}.png'), animations='disabled')

    page.route('**/*', handle)
    try:
        page.goto(origin)
        page.locator('.meet-conversation').first.tap()
        page.locator('.chat-gift').tap()
        expect(page.locator('.gs-item').first).to_be_visible()
        expect(page.locator('.app-shell')).to_have_attribute('data-tone', 'night' if night else 'day')
        if history:
            page.locator('.gs-compact-footer button').tap()
            rows = page.locator('.gs-receipt-row')
            expect(rows).to_have_count(len(LIGHTS))
            for gift in LIGHTS:
                expect(rows.filter(has_text=items[gift][label]).locator(f'svg[data-light="{gift}"]')).to_have_count(1)
            snapshot('lights')
            rows.filter(has_text=items[focused][label]).first.tap()
            expect(page.locator('.gs-confirmation')).to_be_visible()
            if history == 'delivery_failed':
                expect(page.locator('.gs-delivery-steps')).to_have_count(0)
                expect(page.locator('.gs-bill')).to_contain_text('扣减已撤销' if reversed_debit else 'Reversal unconfirmed')
                expect(page.locator('.gs-confirm-actions button')).to_have_count(2)
                expect(page.locator('.gs-confirm-text h2')).to_have_text('这份心意没能送达' if zh else 'Your gift could not be delivered')
            elif history == 'in_transit':
                expect(page.locator('.gs-confirm-actions button').last).to_be_disabled()
                expect(page.locator('.gs-confirm-actions button').last).to_have_text('抵达后可观看' if zh else 'Watch after arrival')
            else:
                expect(page.locator('.gs-confirm-actions button').last).to_be_enabled()
            if motion:
                page.locator('.gs-confirm-actions button').last.tap()
                expect(page.locator('.cinema-hint')).to_be_visible(timeout=15000)
                snapshot('3d')
                page.locator('.gift-journey header button').last.tap()
                expect(page.locator('.illustrated-journey')).to_be_visible()
                page.locator('.gift-journey header button').first.tap()
                expect(page.locator('.gs-confirmation')).to_be_visible()
                assert photo_requests == ['GET']
            snapshot(history)
            page.locator('.gs-confirm-actions button').first.tap()
            light = page.locator(f'.pgs-prop svg[data-light="{focused}"]')
            if history == 'arrived':
                expect(light).to_be_visible()
                expect(light.locator('.gift-light-halo')).to_have_css('opacity', '0.85' if night else '0')
                expect(page.locator('.pgs-prop[aria-expanded=true]')).to_have_count(1)
                expect(page.locator('.pgs-caption strong')).to_contain_text(items[focused][label])
                snapshot('lamp')
                page.locator('.pgs-receipt').tap()
                expect(page.locator('.gs-confirmation')).to_be_visible()
            else:
                expect(light).to_have_count(0)
                if history == 'in_transit':
                    expect(page.locator('.pgs-pending')).to_be_visible()
                else:
                    expect(page.locator('.pgs-record-title')).to_have_text(items[focused][label])
                    page.locator('.pgs-receipt').tap()
                    expect(page.locator('.gs-confirmation')).to_be_visible()
            assert not errors and not writes and (motion or not photo_requests)
            print('PASS', locale, code, focused, history)
            return
        if filter_free:
            page.locator('.gs-compact-more').tap()
            page.locator('.gs-filter-row select').select_option('free')
            free = [item for item in items.values() if not item['cost']]
            expect(page.locator('.gs-item')).to_have_count(len(free))
            for gift in PAPER:
                expect(page.locator('.gs-item').filter(has_text=items[gift][label])).to_have_count(1)
            snapshot('filtered')
            print('PASS', locale, code, 'filter', len(free))
            assert not errors and not writes
            return
        visible = page.locator('.gs-item').evaluate_all('(list) => list.map(el=>el.getAttribute("aria-label"))')
        print(locale, code, 'quick gifts', visible)
        snapshot('choices')
        for gift in PAPER:
            assert items[gift][label] in visible, ('no free choice', gift, visible)
        item = page.locator('.gs-item', has_text=items[focused][label]).first
        if missing:
            expect(item.locator('svg')).to_be_visible()
            assert blocked
        else:
            expect(item.locator('img')).to_have_js_property('naturalWidth', 288)
        item.tap()
        note = ('愿风吹到你那里。' * 12 if zh else 'Thinking of the sea we saw that day. ' * 3).strip()
        page.locator('.gs-note-field textarea').fill(note)
        assert page.locator('.gs-note-field textarea').evaluate('el=>el.scrollWidth===el.clientWidth && el.clientHeight>55')
        snapshot('note')
        send = page.locator('.gs-send-row .gs-primary')
        expect(send).to_contain_text('0')
        send.scroll_into_view_if_needed()
        expect(send).to_be_in_viewport()
        send.evaluate('(button)=>{button.click();button.click()}')
        if lost:
            expect(send).to_contain_text('继续寄送' if zh else 'Continue sending')
            expect(page.locator('.gs-note-field textarea')).to_have_value(note)
            send.tap()
        live = page.get_by_role('status').filter(has_text='礼物已抵达' if zh else 'Gift delivered')
        expect(live).to_be_visible()
        expect(page.locator('.gm-card')).to_have_count(0)
        assert len(accepted) == 1 and len(writes) == (2 if lost else 1)
        assert writes[0] == writes[-1] and writes[0][1]['note'] == note
        expect(live).to_have_css('opacity', '1')
        snapshot('sent')
        live.get_by_role('button').tap()
        expect(page.locator('.gs-confirmation')).to_be_visible()
        expect(page.locator('.gs-confirm-text blockquote')).to_have_text(note)
        expect(page.locator('.gs-bill')).to_contain_text('免费心意' if zh else 'Free gift')
        expect(page.locator('.gs-delivery-seal ' + ('svg' if missing else 'img'))).to_be_visible()
        snapshot('receipt')
        page.locator('.gs-confirm-text blockquote').scroll_into_view_if_needed()
        expect(page.locator('.gs-confirm-text blockquote')).to_be_in_viewport()
        snapshot('message')
        page.locator('.record-help summary').tap()
        number = page.locator('.record-help bdi')
        expect(number).to_have_text(next(iter(accepted.values()))['id'])
        help_box = page.locator('.record-help')
        help_box.get_by_role('button',name='复制编号' if zh else 'Copy number').tap()
        expect(help_box).to_contain_text('手动复制' if zh else 'press and hold')
        expect(help_box).to_contain_text('暂时无法读取' if zh else 'could not be loaded')
        expect(number).to_be_in_viewport(ratio=1)
        expect(help_box.locator('p[role=status]').first).to_be_in_viewport(ratio=1)
        expect(help_box).not_to_contain_text(note)
        assert help_box.evaluate('e=>e.scrollWidth<=e.clientWidth+1')
        snapshot('help')
        page.locator('.record-help summary').tap()
        controls = page.locator('.gs-confirm-actions button')
        assert controls.evaluate_all("""buttons=>buttons.every(b=>{
            const r=b.getBoundingClientRect();
            return r.height>=44 && r.left>=0 && r.right<=innerWidth &&
              b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
        })""")
        page.get_by_role('button', name='观看这次旅途' if zh else 'Watch the journey', exact=True).tap()
        slides = page.locator('.illustrated-journey')
        expect(slides).to_be_visible()
        if missing:
            expect(slides.locator('.journey-reload')).to_be_visible()
            slides.locator('.journey-reload').tap()
        previous, forward = slides.locator('.journey-controls button').first, slides.locator('.journey-controls button').last
        expect(previous).to_be_disabled()
        for i, art in enumerate(['case', 'hatch', 'loader', 'pallet', code + '-bulk', code + '-last']):
            expect(slides.locator('small')).to_contain_text(f'{i+1} / 6')
            img = slides.locator('.journey-object')
            img.evaluate('el => el.decode()')
            assert '/' + art + '-' in img.get_attribute('src')
            expect(img).to_be_in_viewport()
            expect(forward).to_be_in_viewport()
            if i == 1:
                previous.tap()
                expect(previous).to_be_disabled()
                forward.tap()
            if i == 5:
                snapshot('journey')
            forward.tap()
        expect(slides).to_have_count(0)
        assert not photo_requests, photo_requests
        visit = page.get_by_role('button', name='去 TA 的空间看看' if zh else 'Visit their space', exact=True)
        visit.tap()
        expect(page.locator('.pgs-record-title')).to_contain_text(items[focused][label])
        snapshot('space')
        page.locator('.pgs-receipt').tap()
        expect(page.locator('.gs-confirmation')).to_be_visible()
        expect(page.locator('.gs-confirm-text blockquote')).to_have_text(note)
        record = next(iter(accepted.values()))
        cards.append(dict(id=str(uuid4()), conversationId=chat, version=1, sequence='2', author=dict(kind='self'),
                          text='', kind='gift', createdAt=now, canSuggestMemory=False, gift=dict(record, deliveryId=record['id'])))
        session = str(uuid4())
        page.reload()
        page.locator('.meet-conversation').first.tap()
        card = page.locator('.gm-card')
        expect(card).to_have_count(1)
        expect(card).to_contain_text(items[focused][label])
        snapshot('chat')
        card.tap()
        expect(page.locator('.gs-confirmation')).to_be_visible()
        if missing:
            page.get_by_role('button', name='Watch the journey', exact=True).tap()
            page.get_by_role('button', name='Watch 3D', exact=True).tap()
            expect(page.locator('.cinema-load')).to_contain_text('Scene unavailable')
            page.get_by_role('button', name='Illustrations', exact=True).tap()
            expect(slides).to_be_visible()
            page.locator('.gift-journey header button').first.tap()
            expect(page.locator('.gs-confirmation')).to_be_visible()
            assert photo_requests == ['GET']
        assert not errors and len(accepted) == 1
        print('PASS', locale, code, focused, len(writes))
    except BaseException:
        print(page.locator('body').inner_text()[-390:], errors)
        snapshot('unexpected')
        raise
    finally:
        page.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('build', type=Path)
    parser.add_argument('--screenshots', type=Path)
    args = parser.parse_args()
    items = catalog()
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(StaticApp, directory=str(args.build.resolve()))) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch()
        origin = f'http://127.0.0.1:{server.server_port}'
        try:
            run(browser, origin, 'zh-CN', 390, False, filter_free=True)
            for i, gift in enumerate(LIGHTS):
                run(browser, origin, 'en-US' if i % 2 else 'zh-CN', 320 if i % 2 else 390, i > 1,
                    ('courtyard', 'tide', 'isles', 'courtyard')[i], gift, history='arrived', motion=i == 0)
            run(browser, origin, 'zh-CN', 390, True, 'tide', 'star-lamp', history='in_transit')
            run(browser, origin, 'en-US', 320, True, 'isles', 'beacon', history='delivery_failed')
            run(browser, origin, 'zh-CN', 390, False, 'tide', 'path-lamp', history='delivery_failed', reversed_debit=True)
            run(browser, origin, 'zh-CN', 390, False)
            run(browser, origin, 'en-US', 320, True, 'isles', 'family-letter', lost=True)
            run(browser, origin, 'zh-CN', 390, True, 'courtyard', 'postcard')
            run(browser, origin, 'en-US', 320, False, 'courtyard', missing=True)
        finally:
            browser.close()
            server.shutdown()
