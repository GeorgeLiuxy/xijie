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
from gift_photo_fixture import JourneyPhoto
from consent_fixture import ConsentFixture


PAPER = ('paper-crane', 'postcard', 'family-letter')
DRAWINGS = ('spark-wish-slip', 'postmark', 'flowers', 'cushion', 'umbrella', 'nameplate', 'bench',
            'bookshelf', 'hearth', 'film-roll', 'record-rack', 'station-clock', 'folded-bag')
LIGHTS = ('blessing-river-lantern', 'star-lamp', 'path-lamp', 'beacon')


def catalog():
    source = Path(__file__).parents[2] / 'src/gifts/catalog.ts'
    raw = subprocess.check_output(['node', '--no-warnings', '--experimental-transform-types', '--input-type=module',
                                   '-e', 'import {giftCatalog} from ' + json.dumps(source.as_uri()) +
                                   '; process.stdout.write(JSON.stringify(giftCatalog))'])
    return {item['id']: item for item in json.loads(raw) if item['available'] and
            item['effect'] not in ('build', 'fuel') and 'person' in item['audience']}


def check_space(page, items, label, focused, snapshot):
    """An older receipt can show its own object without replacing the latest."""
    caption = page.locator('.pgs-caption')
    props = page.locator('.pgs-prop')
    expect(props).to_have_count(3)
    expect(caption.locator('strong')).to_contain_text(items[focused][label])
    snapshot('focused')
    for selector in ('.pgs-dismiss', '.pgs-receipt'):
        assert page.locator(selector).evaluate("""el=>{
            const r=el.getBoundingClientRect()
            return [r.top+2,r.bottom-2].every(y=>el.contains(document.elementFromPoint(r.left+r.width/2,y)))
        }"""), selector
    caption.locator('.pgs-dismiss').tap()
    expect(caption).to_have_count(0)
    expect(page.locator('.pgs-prop:focus')).to_have_count(1)
    expect(props.locator('[data-light="beacon"]')).to_have_count(1)
    expect(props.locator('[data-illustration="cushion"]')).to_have_count(1)
    expect(props.locator('img')).to_have_count(0)
    snapshot('current')
    hits = props.evaluate_all("""buttons=>buttons.map(b=>{
        const r=b.getBoundingClientRect(), art=b.querySelector('.pgs-object').getBoundingClientRect()
        const at=(x,y)=>b.contains(document.elementFromPoint(x,y))
        const label=document.querySelector('.moments-identity > span').getBoundingClientRect()
        const separate=art.bottom<=label.top || art.top>=label.bottom || art.right<=label.left || art.left>=label.right
        return [b.getAttribute('aria-label'), r.width>=44 && r.height>=44,
          at(r.left+r.width/2,r.top+r.height/2),
          at(art.left+art.width/2,art.top+art.height/2),
          at(art.left+art.width/2,art.bottom-3),separate]
    })""")
    assert all(all(entry[1:]) for entry in hits), hits
    for css, gift in (('bouquet','flowers'),('cushion','cushion'),('lantern','beacon')):
        button = page.locator('.pgs-'+css)
        button.tap()
        expect(button).to_have_attribute('aria-expanded','true')
        expect(caption.locator('strong')).to_contain_text(items[gift][label])
        if css!='lantern':
            page.keyboard.press('Escape')
            expect(caption).to_have_count(0)
            expect(button).to_be_focused()
    caption.locator('.pgs-receipt').tap()
    expect(page.locator('.gs-confirmation')).to_contain_text(items['beacon'][label])


def run(browser, origin, locale, width, night, code='tide', focused='paper-crane', lost=False, missing=False, history=None, filter_free=False, reversed_debit=False, motion=False, replay=None, drawing=False, placement=False, records_only=False):
    zh = locale == 'zh-CN'
    page = browser.new_page(locale=locale, is_mobile=True, has_touch=True, reduced_motion='no-preference' if motion else 'reduce',
                            viewport={'width': width, 'height': 568 if width == 320 else 844}, timezone_id='Asia/Singapore')
    page.set_default_timeout(6000)
    clock = '2026-12-20T21:10:00+08:00' if night else '2026-12-20T10:10:00+08:00'
    if records_only == 'recover':
        # A frozen Date.now() would keep Retry-After forever in the future.
        page.clock.install(time=clock)
    else:
        page.clock.set_fixed_time(clock)
    account, session, world, person, chat = [str(uuid4()) for _ in range(5)]
    now = '2026-12-19T02:00:00.000Z'
    consent = ConsentFixture(session) if records_only else None
    disconnected = False
    record_writes = []
    free_reads = []
    name = '小岚' if zh else 'Kai'
    if placement and not zh:
        name = 'Kai Clementine Everly'
        page.add_init_script("""localStorage.setItem('elysium.v1',JSON.stringify({large:true}))""")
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
        gifts = ('flowers', 'cloth', 'cushion', *LIGHTS) if placement else sorted(set(LIGHTS) | {focused})
        for seq, gift in enumerate(gifts):
            accepted[gift] = delivery(gift, items[gift][label], history if gift == focused else 'arrived')
            if placement:
                arrival = f'2026-12-19T02:00:0{seq}.000Z'
                accepted[gift].update(createdAt=arrival, scheduledArrivalAt=arrival, arrivedAt=arrival,
                                      note=('我想把这盏光留给你。' if zh else 'A little light for your window. ') * 3)
        if reversed_debit:
            accepted[focused]['reversalTransactionId'] = str(uuid4())
        # A parcel to another person with the same display name cannot appear here.
        other = delivery('paper-crane', 'Other account record')
        other['personId'] = other['personSnapshot']['id'] = str(uuid4())
        other['conversationId'] = str(uuid4())
        accepted['someone-else'] = other
    fixture = JourneyPhoto(accepted[focused]['id'], session, replay in ('keep','replace')) if replay and replay!='private' else None
    lose_scenery = missing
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
            if missing and (focused in path or lose_scenery and '/world-themes/builtin/' in path) and path.endswith('.webp'):
                blocked.append(path)
                return route.abort()
            return route.continue_()
        if consent:
            if path == '/v1/policies/current' and disconnected:
                return route.fulfill(status=503, json={'error':{'code':'UNAVAILABLE'}})
            if path.startswith('/v1/policies/') or path == '/v1/accounts/me/consents':
                if 'x-xijie-expected-session' in req.headers and consent.handle(route):
                    return
            if req.method != 'GET' and path != '/v1/conversations':
                record_writes.append(path)
            if path == '/v1/gift-catalog' and urlsplit(req.url).query == 'view=free':
                assert req.method == 'GET' and req.headers.get('x-xijie-expected-session') == session
                free_reads.append(req.method)
                if records_only == 'recover' and len(free_reads) == 1:
                    return route.fulfill(status=503, headers={'Retry-After': '2'}, json={'error':{'code':'UNAVAILABLE'}})
                if records_only == 'legacy':
                    return route.fulfill(status=422, json={'error':{'code':'VALIDATION_FAILED'}})
                preview = [items[g] for g in PAPER]
                if records_only == 'malformed':
                    preview[0] = dict(preview[0], availableSources=['inventory'])
                return route.fulfill(json={'data':preview, 'meta':{'view':'free','nextCursor':None}})
            if path in ('/v1/wallet','/v1/wallet/ledger','/v1/gift-deliveries','/v1/received-gifts','/v1/gift-catalog') and 'virtual_gift_storage' not in consent.grants:
                return route.fulfill(status=403,json={'error':{'code':'GIFT_STORAGE_PERMISSION_REQUIRED'}})
        if fixture and fixture.handle(route,path):
            return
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
            paid = sum(d['cost'] for d in accepted.values()) if drawing else 0
            balance = dict(assetType='postage', assetId='postage', source='trial', availableUnits=40-paid, nearestExpiryAt=None)
            data = dict(version=1+len(writes), asOf=now, balances=[balance] if drawing else [])
        elif path == '/v1/gift-catalog':
            data = [dict(g, unitPostage=g['cost'], acceptsVoucher=False, availableSources=['trial']) for g in items.values()]
        elif path == '/v1/gift-deliveries':
            if req.method == 'POST':
                body, key = req.post_data_json, req.headers['idempotency-key']
                assert req.headers['x-xijie-expected-session'] == session
                assert body['personId'] == person and body['giftId'] == focused
                assert body['quantity'] == 1 and body['source'] == 'trial' and (drawing or items[focused]['cost'] == 0)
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
        if consent:
            tiles = page.locator('.gs-item')
            def button(cn, en):
                return page.get_by_role('button', name=cn if zh else en, exact=True)

            review = button('查看记录保存说明', 'Review record storage')
            if records_only == 'private':
                page.locator('.gs-compact-more').tap()
                for cn, en, heading, english in [('收到的','Received','收到的礼物','Received gifts'),
                                               ('背包','My bag','我的礼物背包','My gift collection'),
                                               ('已寄出的','Sent','寄出的礼物','Sent gifts')]:
                    page.locator('.gs-bottom-nav').get_by_role('button', name=cn if zh else en).tap()
                    expect(page.locator('.gs-main h2')).to_have_text(heading if zh else english)
                    expect(review).to_have_count(1)
                    expect(page.locator('.gs-main [role="status"]')).to_have_count(1)
                    expect(page.locator('.gs-main')).not_to_contain_text('正在读取来礼' if zh else 'Loading received gifts')
                    expect(page.locator('.gs-main .gs-empty, .gs-main .gs-local-note, .gs-main .gs-receipt-list')).to_have_count(0)
                    review.tap()
                    expect(button('允许保存赠礼记录','Allow gift records')).to_be_visible()
                    button('暂不开启，返回','Not now').tap()
                    expect(page.locator('.gs-main h2')).to_have_text(heading if zh else english)
                assert not consent.grants and not record_writes and not writes and not accepted and not errors
                print('PASS',locale,'private gift tabs, no stale loading or fake empty states')
                return
            if records_only == 'recover':
                expect(page.locator('.gs-main')).to_contain_text('连接恢复后会自动更新' if zh else 'will refresh when the connection returns')
                page.evaluate("window.dispatchEvent(new Event('online'))")
                page.wait_for_timeout(350)
                assert free_reads == ['GET']
                expect(tiles).to_have_count(3)
                assert free_reads == ['GET','GET'] and not record_writes and not consent.grants and not errors
                print('PASS', locale, 'read-only free list recovered, server retry deadline respected')
                return
            control = button('查看赠礼保存说明', 'Review gift storage') if records_only == 'free' else review
            if records_only == 'free':
                expect(tiles).to_have_count(3)
                expect(control).to_have_count(0)
                assert set(tiles.evaluate_all('list=>list.map(e=>e.getAttribute("aria-label"))')) == {items[g][label] for g in PAPER}
                assert not consent.grants and not record_writes
                snapshot('free-before-records')
                tiles.filter(has_text=items[focused][label]).first.tap()
                note = '送你一只纸鹤。' if zh else 'Here’s a paper crane.'
                page.locator('.gs-note-field textarea').fill(note)
                expect(page.locator('.gs-send-row')).to_have_count(0)
            else:
                expect(tiles).to_have_count(0)
            expect(control).to_be_visible()
            control.scroll_into_view_if_needed()
            expect(control).to_be_in_viewport(ratio=0.95)
            if records_only == 'free':
                expect(page.locator('.gs-main')).to_contain_text('不会付款或寄送' if zh else 'Nothing will be charged or sent')
            else:
                expect(page.locator('.gs-main')).to_contain_text('目前只能浏览图例' if zh else 'Only illustrations are available')
                page.evaluate("window.dispatchEvent(new Event('online'))")
                page.wait_for_timeout(350)
                assert free_reads == ['GET']
            assert page.locator('.gs-main').evaluate('el=>el.scrollWidth<=el.clientWidth+1')
            assert not consent.grants and not record_writes
            snapshot('record-access-'+records_only)
            disconnected = True
            control.tap()
            retry = button('重新检查', 'Check again')
            expect(retry).to_be_visible()
            assert not record_writes and not consent.grants
            disconnected = False
            retry.tap()
            allow = button('允许保存赠礼记录', 'Allow gift records')
            expect(allow).to_be_enabled()
            button('暂不开启，返回','Not now').tap()
            if records_only == 'free':
                expect(page.locator('.gs-note-field textarea')).to_have_value(note)
            assert not consent.grants and not record_writes
            control.tap()
            allow.tap()
            if records_only == 'free':
                expect(page.locator('.gs-send-row .gs-primary')).to_be_enabled()
                expect(page.locator('.gs-note-field textarea')).to_have_value(note)
                expect(control).to_have_count(0)
                snapshot('ready-before-send')
            else:
                expect(tiles.first).to_be_visible()
            assert consent.grants == ['virtual_gift_storage']
            assert not record_writes and not writes and not accepted and not errors
            print('PASS', locale, records_only, 'record access only, connection retry, no gift, payment or AI grants')
            return
        expect(page.locator('.gs-item').first).to_be_visible()
        expect(page.locator('.app-shell')).to_have_attribute('data-tone', 'night' if night else 'day')
        if history:
            page.locator('.gs-compact-footer button').tap()
            rows = page.locator('.gs-receipt-row')
            expect(rows).to_have_count(len(gifts))
            for gift in LIGHTS:
                expect(rows.filter(has_text=items[gift][label]).locator(f'svg[data-light="{gift}"]')).to_have_count(1)
            snapshot('lights')
            rows.filter(has_text=items[focused][label]).first.tap()
            expect(page.locator('.gs-confirmation')).to_be_visible()
            if history == 'delivery_failed':
                expect(page.locator('.gs-delivery-steps')).to_have_count(0)
                expect(page.locator('.gs-confirmation .wing-mark')).to_have_count(0)
                expect(page.locator('.gs-bill')).to_contain_text('扣减已撤销' if reversed_debit else 'Reversal unconfirmed')
                expect(page.locator('.gs-confirm-actions button')).to_have_count(2)
                expect(page.locator('.gs-confirm-text h2')).to_have_text('这份心意没能送达' if zh else 'Your gift could not be delivered')
            elif history == 'in_transit':
                expect(page.locator('.gs-confirmation .wing-mark')).to_have_count(1)
                expect(page.locator('.gs-delivery-steps [aria-current=step]')).to_be_visible()
                expect(page.locator('.gs-confirm-actions button').last).to_be_disabled()
                expect(page.locator('.gs-confirm-actions button').last).to_have_text('抵达后可观看' if zh else 'Watch after arrival')
            else:
                expect(page.locator('.gs-confirm-actions button').last).to_be_enabled()
            if replay:
                page.locator('.gs-confirm-actions button').last.tap()
                if not motion:
                    expect(page.locator('.illustrated-journey')).to_be_visible()
                    assert not photo_requests
                    page.locator('.gift-journey header button').last.tap()
                cinema = page.locator('.cinema')
                canvas = cinema.locator('canvas.cinema-canvas')
                expect(cinema.locator('.cinema-hint')).to_be_visible(timeout=15000)
                expect(cinema.locator('.cinema-hud span')).to_have_text(items[focused][label])
                box = cinema.get_by_role('checkbox')
                if replay in ('keep','replace'):
                    expect(box).not_to_be_checked()
                    if replay=='replace':
                        box.check()
                elif fixture:
                    expect(box).to_be_checked()
                else:
                    expect(box).to_have_count(0)
                if motion:
                    pause = cinema.locator('.cinema-pause')
                    pulse = cinema.locator('.cinema-hold')
                    pulse.focus()
                    page.keyboard.down('Space')
                    expect(pulse).to_have_attribute('aria-pressed','true')
                    page.keyboard.up('Space')
                    expect(pulse).to_have_attribute('aria-pressed','false')
                    pause.tap()
                    expect(pulse).to_be_disabled()
                    value = cinema.get_by_role('progressbar').get_attribute('aria-valuenow')
                    area = canvas.bounding_box()
                    page.mouse.move(area['x']+60,area['y']+50)
                    page.mouse.down()
                    page.mouse.move(area['x']+106,area['y']+78,steps=4)
                    page.mouse.up()
                    page.wait_for_timeout(250)
                    expect(cinema.get_by_role('progressbar')).to_have_attribute('aria-valuenow',value)
                    snapshot('pause')
                    if replay=='skip':
                        cinema.locator('.pp-row button').last.tap()
                    elif replay=='context':
                        canvas.evaluate("el=>el.getContext('webgl2').getExtension('WEBGL_lose_context').loseContext()")
                        expect(cinema.locator('.cinema-load button')).to_be_visible()
                        cinema.locator('.cinema-load button').tap()
                        expect(cinema.locator('.cinema-hint')).to_be_visible(timeout=15000)
                        page.locator('.gift-journey header button').first.tap()
                    else:
                        pause.tap()
                        for phase in (1,2):
                            expect(canvas).to_have_attribute('data-phase',str(phase),timeout=24000)
                            snapshot('motion-'+str(phase))
                else:
                    expect(cinema.locator('.cinema-hold')).to_have_count(0)
                    for phase in (0,1,2):
                        expect(canvas).to_have_attribute('data-phase',str(phase))
                        page.wait_for_timeout(300)
                        assert cinema.evaluate('e=>e.scrollWidth<=e.clientWidth+1')
                        snapshot('still-3d-'+str(phase))
                        cinema.locator('.pp-row button').first.tap()
                expect(page.locator('.gs-confirmation')).to_be_visible(timeout=22000)
                if replay in ('new','replace'):
                    expect(page.locator('.gs-delivery-photo')).to_be_visible(timeout=10000)
                    assert fixture.writes == ['allocate','upload','complete','bind'], fixture.writes
                    assert fixture.number == (3 if replay=='replace' else 2)
                    if args.screenshots:
                        (args.screenshots / (focused+'-capture.jpg')).write_bytes(fixture.uploaded)
                elif fixture:
                    page.wait_for_timeout(350)
                    assert fixture.writes == []
                    if replay=='keep':
                        assert fixture.number==2
                else:
                    assert photo_requests == ['GET']
                assert not writes and not errors, errors
                print('PASS', locale, code, focused, replay)
                return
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
            if placement:
                check_space(page, items, label, focused, snapshot)
                assert not errors and not writes and not photo_requests
                print('PASS', locale, code, focused, 'cover and receipt')
                return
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
            page.locator('.gs-filter-row').get_by_role('button', name='免费' if zh else 'Free', exact=True).tap()
            free = [item for item in items.values() if not item['cost']]
            expect(page.locator('.gs-item')).to_have_count(len(free))
            for gift in PAPER:
                expect(page.locator('.gs-item').filter(has_text=items[gift][label])).to_have_count(1)
            snapshot('filtered')
            print('PASS', locale, code, 'filter', len(free))
            assert not errors and not writes
            return
        artwork = f'svg[data-illustration="{focused}"]'
        if drawing:
            page.locator('.gs-compact-more').tap()
            page.locator('.gs-category-scroll button').nth(1).tap()
            expect(page.locator('.gs-item')).to_have_count(len(items))
            expect(page.locator('.gs-item svg[data-illustration]')).to_have_count(len(DRAWINGS))
            expect(page.locator('.gs-item-art > :is(img,svg[data-light],svg[data-illustration])')).to_have_count(len(items))
            expect(page.locator('.gs-header h1')).to_contain_text(name)
            assert page.locator('.gs-header h1,.gs-grid b').evaluate_all(
                '(list) => list.every(el=>el.scrollWidth<=el.clientWidth+1 && el.scrollHeight<=el.clientHeight+1)')
            snapshot('all')
            page.locator('.gs-search input').fill(items[focused][label])
            item = page.locator('.gs-item', has_text=items[focused][label]).first
            expect(item.locator(artwork)).to_be_in_viewport()
            if not zh:
                expect(page.locator('.gs-filter-row span')).to_have_text('1 gift')
            item.tap()
            expect(page.locator('.gs-selected-art '+artwork)).to_be_visible()
            # Verify gradient IDs from the selection and search result are independent.
            assert page.locator('.gift-studio '+artwork).evaluate_all('''nodes=>{
              const ids=nodes.flatMap(n=>[...n.querySelectorAll('[id]')].map(e=>e.id));
              return nodes.length>=2 && ids.length>0 && ids.length===new Set(ids).size
            }''')
            expect(page.locator('.gs-outcome')).to_contain_text(
                ('放在' if zh else 'placed') if focused in ('flowers','cushion') else ('礼物记录' if zh else 'gift records'))
        else:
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
        send = page.locator('.gs-send-row .gs-primary')
        expect(send).to_contain_text(str(items[focused]['cost']))
        if drawing:
            # Playwright can otherwise scroll an unreachable button through an
            # overflow:hidden parent. Test the screen a thumb actually sees.
            page.wait_for_function("""() => ['.gs-selected-head h3','.gs-note-field textarea',
                  '.gs-send-row .gs-primary','.gs-bottom-nav button'].every(selector=>{
                const el=document.querySelector(selector), r=el.getBoundingClientRect();
                const hit=(y)=>el.contains(document.elementFromPoint(r.left+r.width/2,y));
                return r.width>0 && hit(r.top+2) && hit(r.bottom-2)
            })""")
        else:
            send.scroll_into_view_if_needed()
        snapshot('note')
        expect(send).to_be_in_viewport()
        if drawing:
            send.tap()
        else:
            send.evaluate('(button)=>{button.click();button.click()}')
        if lost:
            expect(send).to_contain_text('继续寄送' if zh else 'Continue sending')
            expect(page.locator('.gs-note-field textarea')).to_have_value(note)
            send.tap()
        if not drawing:
            live = page.get_by_role('status').filter(has_text='礼物已抵达' if zh else 'Gift delivered')
            expect(live).to_be_visible()
            expect(live.locator('svg.wing-mark')).to_have_count(1)
            expect(page.locator('.gm-card')).to_have_count(0)
        assert len(accepted) == 1 and len(writes) == (2 if lost else 1)
        assert writes[0] == writes[-1] and writes[0][1]['note'] == note
        if not drawing:
            expect(live).to_have_css('opacity', '1')
            snapshot('sent')
            live.get_by_role('button').tap()
        expect(page.locator('.gs-confirmation')).to_be_visible()
        expect(page.locator('.gs-confirm-text blockquote')).to_have_text(note)
        if drawing:
            expect(page.locator('.gs-bill')).to_contain_text(str(items[focused]['cost']))
            expect(page.locator('.gs-delivery-seal '+artwork)).to_be_visible()
        else:
            expect(page.locator('.gs-bill')).to_contain_text('免费心意' if zh else 'Free gift')
            expect(page.locator('.gs-delivery-seal ' + ('svg' if missing else 'img'))).to_be_visible()
        snapshot('receipt')
        page.locator('.gs-confirm-text blockquote').scroll_into_view_if_needed()
        expect(page.locator('.gs-confirm-text blockquote')).to_be_in_viewport()
        snapshot('message')
        page.locator('.record-help > summary').tap()
        number = page.locator('.record-help bdi.select-all')
        expect(number).to_be_hidden()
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
        page.locator('.record-help > summary').tap()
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
            lose_scenery = False
            slides.locator('.journey-reload').tap()
        previous, forward = slides.locator('.journey-controls button').first, slides.locator('.journey-controls button').last
        expect(previous).to_be_disabled()
        backdrop = slides.locator('.journey-backdrop')
        backdrop.evaluate('el => el.decode()')
        assert '/'+code+'-' in backdrop.get_attribute('src')
        for i in range(3):
            expect(slides.locator('small')).to_contain_text(f'{i+1} / 3')
            expect(slides.locator('.journey-plate')).to_have_attribute('data-step',str(i))
            expect(slides.locator('svg.journey-object')).to_be_in_viewport()
            expect(slides.locator('.journey-gift .gift-icon')).to_have_count(0 if i==1 else 1)
            assert slides.evaluate('e=>e.scrollWidth<=e.clientWidth+1')
            if drawing and i!=1:
                expect(slides.locator('.journey-gift '+artwork)).to_be_in_viewport()
            snapshot('wing-'+str(i+1))
            expect(forward).to_be_in_viewport()
            if i == 1:
                previous.tap()
                expect(previous).to_be_disabled()
                forward.tap()
            if i == 2:
                snapshot('journey')
            forward.tap()
        expect(slides).to_have_count(0)
        assert not photo_requests, photo_requests
        if drawing:
            # Reduced motion is a deliberate, manual opt-in to static 3D.
            page.locator('.gs-confirm-actions button').last.tap()
            expect(slides).to_be_visible()
            page.locator('.gift-journey header button').last.tap()
            cinema = page.locator('.cinema')
            canvas = cinema.locator('canvas.cinema-canvas')
            expect(cinema.locator('.cinema-hint')).to_be_visible(timeout=15000)
            expect(cinema.locator('.cinema-hud span')).to_have_text(items[focused][label])
            expect(cinema.get_by_role('checkbox')).to_have_count(0)
            for phase in (0,1,2):
                expect(canvas).to_have_attribute('data-phase',str(phase))
                if phase != 1:
                    snapshot('model-'+str(phase))
                cinema.locator('.pp-row button').first.tap()
            expect(cinema).to_have_count(0)
            assert photo_requests == ['GET']
        visit = page.get_by_role('button', name='去 TA 的空间看看' if zh else 'Visit their space', exact=True)
        visit.tap()
        if focused in ('cushion','flowers'):
            expect(page.locator('.pgs-caption strong')).to_contain_text(items[focused][label])
            expect(page.locator('.pgs-prop[aria-expanded=true]')).to_have_count(1)
        else:
            expect(page.locator('.pgs-record-title')).to_contain_text(items[focused][label])
            if drawing:
                expect(page.locator('.pgs-record-title '+artwork)).to_be_visible()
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
        if drawing:
            expect(card.locator(artwork)).to_be_visible()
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
    parser.add_argument('--drawings-only', action='store_true')
    parser.add_argument('--placements-only', action='store_true')
    parser.add_argument('--replay-only', action='store_true')
    parser.add_argument('--records-only', action='store_true')
    args = parser.parse_args()
    items = catalog()
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(StaticApp, directory=str(args.build.resolve()))) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch()
        origin = f'http://127.0.0.1:{server.server_port}'
        try:
            if args.records_only:
                for locale,width in [('zh-CN',390),('en-US',320)]:
                    for mode in ('private','recover','free','legacy','malformed'):
                        run(browser,origin,locale,width,locale=='en-US',records_only=mode)
                raise SystemExit(0)
            if args.placements_only:
                for locale,width in [('zh-CN',390),('en-US',320)]:
                    for code in ('isles','tide','courtyard'):
                        for gift in ('blessing-river-lantern','cloth'):
                            run(browser,origin,locale,width,locale=='en-US',code,gift,history='arrived',placement=True)
                raise SystemExit(0)
            if args.drawings_only:
                assert set(items)==set(PAPER) | set(LIGHTS) | set(DRAWINGS) | {'cloth'}
                for n, gift in enumerate(DRAWINGS):
                    run(browser,origin,'en-US' if n%2 else 'zh-CN',320 if n%2 else 390,n%4 in (1,2),
                        ('tide','isles','courtyard')[n%3],gift,lost=n==9,drawing=True)
                raise SystemExit(0)
            if args.replay_only:
                for n, mode in enumerate(('keep','new','replace','skip','context','private')):
                    run(browser, origin, 'en-US' if n%2 else 'zh-CN',320 if n%2 else 390,n in (1,2,4),
                        ('courtyard','isles','tide')[n%3], PAPER[n%3], history='arrived', motion=n>=3, replay=mode)
                raise SystemExit(0)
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
