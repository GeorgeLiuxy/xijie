"""Exercise account-first Google sign-in and linking with a simulated Android bridge.

python -B frontend/test/visual/verify_google_account.py path/to/service-build [--screenshots DIR]
All application requests are intercepted. No Google account or device is used.
"""
import argparse
from datetime import datetime, timedelta, timezone
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit
from uuid import UUID, uuid4

from playwright.sync_api import expect, sync_playwright

from verify_auth import StaticApp, close_sheet


ANDROID = """
window.launches = []
window.Capacitor = {
  getPlatform: () => 'android', isNativePlatform: () => true,
  isPluginAvailable: name => name === 'NativeAuth',
  nativePromise: async (plugin, method, args) => {
    if (plugin !== 'NativeAuth') return {}
    if (method === 'getCapabilities') return {version:1, browserProviders:['google'],
      googleNative: true, googleLink:true, wechatNative:{configured:false,installed:false}}
    if (method === 'getPending') return window.pending || {pending:false}
    if (method === 'prepare') {
      window.prepared = {...args, startKey:crypto.randomUUID(), redeemKey:crypto.randomUUID(),
        verifierChallenge:'a'.repeat(64), launchProof:'p'.repeat(43)}
      return window.prepared
    }
    if (method === 'launch') {
      if (args.startKey !== window.prepared.startKey) throw Error('Unexpected start key')
      window.launches.push(args)
      window.pending = {...window.prepared, ...args, pending:true, stage:'waiting_provider'}
      return {}
    }
    if (method === 'clear') { window.pending = null; return {} }
    throw Error('Unexpected NativeAuth call ' + method)
  }
}
"""


def verify(browser, origin, locale, width, height, screenshots):
    page = browser.new_page(locale=locale, viewport=dict(width=width, height=height), is_mobile=True,
                            has_touch=True, reduced_motion='reduce', service_workers='block',
                            user_agent='Android Mobile ElynearMarket/global')
    page.set_default_timeout(5500)
    page.add_init_script(ANDROID)
    zh = locale == 'zh-CN'
    account, session = str(uuid4()), str(uuid4())
    errors, starts, writes, cancelled = [], [], [], []
    signed_in = verified = linked = False
    sdk = True
    policy = dict(revision=2, channels=['account', 'guest'], preferred='account',
                  registration='open', maintenance=False, resetEnabled=False)
    page.on('pageerror', lambda e: errors.append(str(e)))
    get = page.locator

    def snap(name):
        if screenshots:
            page.screenshot(path=screenshots / f'{locale}-google-{name}.png')

    def route(r):
        nonlocal verified, linked, signed_in
        req = r.request
        path = urlsplit(req.url).path
        if not req.url.startswith(origin + '/'):
            return r.abort()
        if not path.startswith('/v1/'):
            return r.continue_()
        if path.startswith('/v1/auth/'):
            assert req.headers['x-xijie-platform'] == 'android'
        if path == '/v1/auth/providers':
            assert req.headers['x-xijie-login-version'] == '2'
            assert req.headers['x-xijie-market'] == 'global'
            return r.fulfill(json={'data': [dict(id='google', enabled=True, nativeHandoffEnabled=True,
                                                  nativeSdkEnabled=sdk)], 'meta': {'loginPolicy': policy}})
        if path == '/v1/sessions/current':
            if not signed_in:
                return r.fulfill(status=401, json={'error': {'code': 'UNAUTHENTICATED'}})
            return r.fulfill(json={'data': dict(id=session, accountId=account, expiresAt='2099-12-10T11:00:00Z')})
        if path == '/v1/accounts/me':
            return r.fulfill(json={'data': dict(id=account, displayName='Ari')})
        if path == '/v1/accounts/me/authentication':
            assert req.headers['x-xijie-expected-session'] == session
            return r.fulfill(json={'data': dict(account=dict(identifier='sample-user', googleLinked=linked),
                password=dict(canManage=False, phoneBound=False, maskedPhone=None),
                reauthenticationMethods=dict(account=True, sms=False, social=[]))})
        if req.method == 'DELETE' and path.startswith('/v1/auth/attempts/'):
            cancelled.append(path.rsplit('/', 1)[1])
            return r.fulfill(status=204)
        if path == '/v1/auth/account/login':
            assert not signed_in
            assert req.post_data_json == dict(identifier='sample-user', password='test-password-only',
                                               purpose='sign_in', acceptedTerms=starts[-1]['acceptedTerms'])
            signed_in = True
            return r.fulfill(json={'data': {'status': 'verified'}})
        if req.method != 'GET':
            writes.append(path)
            assert req.headers.get('x-xijie-expected-session') == (session if signed_in else None)
            assert UUID(req.headers['idempotency-key']).version == (4 if signed_in else 8)
        if path == '/v1/auth/account/reauthenticate':
            assert req.post_data_json == {'password': 'test-password-only'}
            verified = True
            return r.fulfill(json={'data': {'status': 'reauthenticated'}})
        if path == '/v1/auth/native-attempts':
            body = req.post_data_json
            assert body['provider'] == 'google'
            starts.append(body)
            if signed_in:
                assert body['purpose'] == 'link_google' and 'acceptedTerms' not in body and 'transport' not in body
                if not verified:
                    return r.fulfill(status=409, json={'error': {'code': 'REAUTHENTICATION_REQUIRED'}})
            else:
                assert body['purpose'] == 'sign_in' and len(body['acceptedTerms']) == 64
            attempt = str(uuid4())
            response = dict(attemptId=attempt, expiresAt=(datetime.now(timezone.utc) + timedelta(minutes=5)).isoformat())
            if body.get('transport') == 'google_sdk':
                assert sdk
                response.update(nonce='n' * 43, serverClientId='synthetic-web-client')
            else:
                response.update(launchUrl=origin + '/v1/auth/native-launch/' + attempt)
            return r.fulfill(json={'data': response})
        if path.startswith('/v1/auth/native-attempts/') and path.endswith('/redeem'):
            assert signed_in and verified
            assert req.post_data_json == dict(verifier='v' * 43, ticket='t' * 43)
            linked = True
            return r.fulfill(json={'data': dict(status='linked', provider='google', sessionId=session)})
        if req.method != 'GET':
            errors.append((req.method, path))
        return r.fulfill(status=503, json={'error': {'code': 'UNAVAILABLE'}})

    page.route('**/*', route)
    page.goto(origin)
    primary = get('.auth-only-methods .auth-account-start.auth-primary')
    guest = get('.auth-guest-links button')
    google = get('.auth-only-methods button[data-channel=google]')
    expect(guest).to_be_visible()
    expect(primary).to_be_visible()
    expect(google).to_have_count(0)
    policy.update(revision=3, channels=['account', 'guest', 'google'])
    page.reload()
    expect(google).to_be_visible()
    for button in (primary, guest, google):
        expect(button).to_be_in_viewport(ratio=1)
    snap('entry')
    guest.tap()
    expect(get('.auth-guest-options button')).to_have_count(2)
    close_sheet(page)
    google.tap()
    sheet = get('.auth-provider-confirm')
    browser_login = sheet.get_by_role('button', name='改用浏览器登录' if zh else 'Use browser instead')
    expect(browser_login).to_be_visible()
    snap('picker')
    sheet.locator('.auth-primary').tap()
    expect(sheet.get_by_role('alert')).to_be_visible()
    assert not starts
    sheet.locator('.auth-agreement').tap()
    sheet.locator('.auth-primary').tap()
    page.wait_for_function('window.launches.length === 1')
    assert starts[0]['transport'] == 'google_sdk'
    assert page.evaluate("launches[0].nonce === 'n'.repeat(43) && !launches[0].launchUrl")
    page.evaluate("""Object.assign(window.pending, {stage:'failed', failed:true, failureCode:'AUTH_PROVIDER_UNAVAILABLE'})
                     window.dispatchEvent(new Event('focus'))""")
    expect(sheet).to_contain_text('暂时无法' if zh else 'chooser is unavailable')
    assert len(starts) == 1
    browser_login.tap()
    page.wait_for_function('window.launches.length === 2')
    assert 'transport' not in starts[1] and starts[1]['acceptedTerms'] == starts[0]['acceptedTerms']
    assert page.evaluate("launches[1].launchUrl.includes('/native-launch/') && !launches[1].nonce")
    browser_attempt = page.evaluate('launches[1].attemptId')
    sheet.get_by_role('button', name='取消' if zh else 'Cancel', exact=True).tap()
    page.wait_for_function('window.pending === null')
    expect(primary).to_be_enabled()
    assert cancelled == [browser_attempt]

    # The service can disable SDK handoff independently. A browser-only build
    # should keep both original login and Google, without offering a picker.
    sdk = False
    page.reload()
    google.tap()
    expect(browser_login).to_have_count(0)
    sheet.locator('.auth-agreement').tap()
    sheet.locator('.auth-primary').tap()
    page.wait_for_function('window.launches.length === 1')
    assert 'transport' not in starts[-1]
    page.evaluate("""Object.assign(window.pending, {stage:'failed', failed:true, failureCode:'AUTH_GOOGLE_ACCOUNT_LINK_REQUIRED'})
                     window.dispatchEvent(new Event('focus'))""")
    expect(sheet).to_contain_text('请用原方式登录' if zh else 'Sign in as before')
    sheet.get_by_role('button', name='已有西界账号？用原方式登录' if zh else
                      'Already use Elynear? Sign in with your original account').tap()
    get('.auth-account-form [name=identifier]').fill('sample-user')
    get('.auth-account-form [name=password]').fill('test-password-only')
    expect(get('.auth-account-form .auth-agreement')).to_have_attribute('aria-checked', 'true')
    get('.auth-account-form button[type=submit]').tap()
    expect(get('.app-bottom-nav')).to_be_visible()
    assert len(starts) == 3
    # Reload as the original account with the picker available again. Linking
    # must use the session-bound browser flow even when the SDK can sign in.
    sdk = True
    page.reload()
    get('.app-bottom-nav button').last.tap()
    get('.me-edit').tap()
    page.get_by_text('关联 Google 账号' if zh else 'Link a Google account', exact=True).tap()
    get('[autocomplete=current-password]').fill('test-password-only')
    snap('link')
    page.get_by_role('button', name='验证并继续' if zh else 'Verify and continue').tap()
    page.wait_for_function('window.launches.length === 1')
    assert page.evaluate("""([account,session]) => pending.previousAccountId === account &&
        pending.expectedSessionId === session && pending.purpose === 'link_google' &&
        pending.launchUrl.includes('/native-launch/') && !pending.transport""", [account, session])
    page.evaluate("""Object.assign(window.pending, {stage:'verified', verifier:'v'.repeat(43), ticket:'t'.repeat(43)})
                     window.dispatchEvent(new Event('focus'))""")
    expect(page.get_by_text('已关联 Google' if zh else 'Google linked', exact=True)).to_be_visible()
    assert verified and linked and len(starts) == 5
    assert not errors, (errors, writes)
    snap('linked')
    print('PASS', locale, 'account / guest / Google, picker failure, explicit browser fallback, original login and linking')
    page.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('build', type=Path)
    parser.add_argument('--screenshots', type=Path)
    args = parser.parse_args()
    assert (args.build / 'index.html').is_file()
    if args.screenshots:
        args.screenshots.mkdir(exist_ok=True, parents=True)
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(StaticApp, directory=str(args.build))) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch()
        try:
            for case in [('zh-CN', 390, 844), ('en-US', 320, 568)]:
                verify(browser, f'http://127.0.0.1:{server.server_port}', *case, args.screenshots)
        finally:
            browser.close()
            server.shutdown()
