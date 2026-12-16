"""Main-site Android smoke check with fresh anonymous cookie jars.

python -B verify.py --client PUBLIC_OIDC_APP_ID [--require-android] [--release free-v1|play-v1]
The default checks browser fallback. Never contacts Google, submits a valid
credential, redeems a ticket, registers an account or reads existing cookies.
"""
import argparse
import hashlib
import json
import re
import secrets
import ssl
import urllib.error
import urllib.parse as url
import urllib.request as http
import uuid
from http.cookiejar import CookieJar

APP = 'https://app.reunion.chat'
AUTH = 'https://auth.reunion.chat'
GOOGLE = '450322357892-miqnhda48l1iq2g63s1kdf09gods1edr.apps.googleusercontent.com'
MOBILE = {'X-Xijie-Login-Version': '2', 'X-Xijie-Platform': 'android', 'X-Xijie-Market': 'global', 'Origin': APP}
# deploy/production/android-internal/native-return.html, normalized to LF.
RETURN_SHA256 = '52e3eac3ee5264a2991f67a7cce360ab0cbd09e94383ea2ad5709bab618e7f4c'
stage = 'arguments'


class NoRedirect(http.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def fresh():
    return http.build_opener(http.ProxyHandler({}), http.HTTPSHandler(context=ssl.create_default_context()),
                             http.HTTPCookieProcessor(CookieJar()), NoRedirect())


def check(condition):
    if not condition:
        raise ValueError()


def request(agent, uri, method='GET', body=None, headers=None, expected=(200,)):
    parsed = url.urlsplit(uri)
    check(parsed.scheme == 'https' and parsed.netloc in ('app.reunion.chat', 'auth.reunion.chat') and not parsed.fragment)
    req = http.Request(uri, method=method, data=None if body is None else json.dumps(body).encode(),
                       headers={**({'Content-Type': 'application/json'} if body is not None else {}), **(headers or {})})
    try:
        res = agent.open(req, timeout=22)
    except urllib.error.HTTPError as error:
        res = error
    with res:
        if res.status not in expected:
            raise SystemExit(f'FAIL {stage}: HTTP {res.status}')
        raw = res.read(2_000_001)
        check(len(raw) <= 2_000_000)
        media = res.headers.get_content_type()
        value = json.loads(raw) if raw and media == 'application/json' else raw
        return value, res.headers.get('Location'), res.headers


def query(uri, base):
    check(uri.startswith(base + '?') and '#' not in uri)
    args = url.parse_qs(url.urlsplit(uri).query, keep_blank_values=True, strict_parsing=True)
    check(all(len(values) == 1 for values in args.values()))
    check(not {'client_secret', 'ticket', 'access_token', 'id_token', 'code'} & args.keys())
    return {key: values[0] for key, values in args.items()}


def verify_return(browser, uri):
    body, _, headers = request(browser, uri)
    check(headers.get_content_type() == 'text/html')
    check(hashlib.sha256(body.replace(b'\r\n', b'\n')).hexdigest() == RETURN_SHA256)
    check('no-store' in headers.get('Cache-Control', '').lower())
    check(headers.get('Referrer-Policy') == 'no-referrer' and headers.get('X-Content-Type-Options') == 'nosniff')
    policy = {s.strip() for s in headers.get('Content-Security-Policy', '').split(';') if s.strip()}
    check(policy == {"default-src 'none'", "img-src data:", "frame-ancestors 'none'", "base-uri 'none'",
                     "form-action 'none'", "script-src 'sha256-I540GgpqduNuS6dX+PYHbPK52/hlrYFcED5chb6Ei9w='",
                     "style-src 'sha256-YLOlIaaQMoffakZsFtlg+62QTMYjNWuAoNIdWiwNAdw='"})


def verify(client, require_android, internal):
    global stage
    check(re.fullmatch('[a-zA-Z0-9._-]{1,128}', client))
    app, browser = fresh(), fresh()
    stage = 'anonymous baseline'
    request(app, APP + '/v1/sessions/current', expected=(401,))
    stage = 'account-first Android policy'
    providers, _, _ = request(app, APP + '/v1/auth/providers', headers=MOBILE)
    policy = providers['meta']['loginPolicy']
    check(sorted(policy['channels']) == ['account', 'google', 'guest'] and policy['preferred'] == 'account')
    check(policy['registration'] == 'open' and policy['maintenance'] is False and policy['resetEnabled'] is False)
    check('google' in policy.get('promotedChannels', ['google']))
    google, = [p for p in providers['data'] if p['id'] == 'google']
    check(google['enabled'] is True and google['nativeHandoffEnabled'] is True)
    if internal:
        check(not google.get('nativeSdkEnabled'))
    stage = 'both Android browser return pages'
    verify_return(browser, APP + '/native-auth/complete')
    verify_return(browser, APP + '/native-auth/complete-internal')
    stage = 'main issuer and Google connector'
    config, _, _ = request(browser, AUTH + '/oidc/.well-known/openid-configuration')
    check(config['issuer'] == AUTH + '/oidc' and config['authorization_endpoint'] == AUTH + '/oidc/auth')
    check(all(config[k].startswith(AUTH + '/oidc/') for k in ('token_endpoint', 'jwks_uri', 'userinfo_endpoint')))
    exp, _, _ = request(browser, AUTH + '/api/.well-known/sign-in-exp')
    connector, = [row['id'] for row in exp['socialConnectors'] if row['target'] == 'google']
    check(re.fullmatch('[a-zA-Z0-9_-]{1,80}', connector))
    stage = 'published terms'
    terms, _, headers = request(app, APP + '/legal/terms.en.txt')
    check(headers.get_content_type() == 'text/plain' and terms.strip())
    edition = hashlib.sha256(terms.replace(b'\r\n', b'\n').replace(b'\r', b'\n')).hexdigest()
    print('PASS account, guest, Google and pinned Android return page')

    def post(path, body, status):
        return request(app, APP + path, 'POST', body, {**MOBILE, 'Idempotency-Key': str(uuid.uuid4())}, (status,))[0]

    def start(sdk=False):
        proof, verifier = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
        body = dict(provider='google', purpose='sign_in', acceptedTerms=edition, launchProof=proof,
                    verifierChallenge=hashlib.sha256(verifier.encode()).hexdigest())
        if sdk:
            body['transport'] = 'google_sdk'
        result = post('/v1/auth/native-attempts', body, 201)['data']
        attempt = result['attemptId']
        check(str(uuid.UUID(attempt, version=4)) == attempt)
        return result, attempt, proof, verifier

    def cancel(attempt):
        request(app, APP + '/v1/auth/attempts/' + attempt, 'DELETE', headers=MOBILE, expected=(204,))

    if require_android:
        stage = 'Android SDK challenge'
        check(google.get('nativeSdkEnabled') is True)
        result, attempt, _, verifier = start(True)
        try:
            check(result['serverClientId'] == GOOGLE and 'launchUrl' not in result)
            check(re.fullmatch('[A-Za-z0-9_-]{43}', result['nonce']))
            stage = 'invalid Android credential rejection'
            reply = post('/v1/auth/native-google/' + attempt + '/complete',
                         dict(idToken='invalid.test.signature', verifier=verifier), 401)
            check(reply['error']['code'] == 'AUTH_GOOGLE_VERIFICATION_FAILED')
            request(app, APP + '/v1/sessions/current', expected=(401,))
        finally:
            cancel(attempt)
        print('PASS Android challenge and invalid credential rejected without a session')

    stage = 'browser launch'
    result, attempt, proof, _ = start()
    finished = False
    try:
        start_url = result['launchUrl']
        check(query(start_url, APP + '/v1/auth/native-launch/' + attempt) == {'proof': proof})
        _, authorize, _ = request(browser, start_url, expected=(303,))
        stage = 'main OIDC authorization'
        args = query(authorize, config['authorization_endpoint'])
        check(args['client_id'] == client and args['direct_sign_in'] == 'social:google')
        check(args['code_challenge_method'] == 'S256' and re.fullmatch('[A-Za-z0-9_-]{43}', args['code_challenge']))
        check(set(args['scope'].split()) == {'openid', 'identities'} and args['redirect_uri'] == APP + '/v1/auth/callback')
        _, page, _ = request(browser, authorize, expected=(303, 302))
        page = url.urljoin(AUTH, page)
        check(page.split('?', 1)[0] == AUTH + '/direct/social/google')
        request(browser, page)
        stage = 'Google interaction initialization'
        api = {'Origin': AUTH, 'Logto-App-Id': client}
        request(browser, AUTH + '/api/experience', 'PUT', {'interactionEvent': 'SignIn'}, api, (204,))
        state = secrets.token_urlsafe(32)
        stage = 'Google URL generation'
        redirect = AUTH + '/callback/' + connector
        reply, _, _ = request(browser, AUTH + '/api/experience/verification/social/' + connector + '/authorization-uri',
                              'POST', dict(state=state, redirectUri=redirect), api, (200, 201))
        google_url = reply['authorizationUri']
        parsed = url.urlsplit(google_url)
        check(parsed.scheme == 'https' and parsed.netloc == 'accounts.google.com')
        g = query(google_url, 'https://accounts.google.com' + parsed.path)
        check(g['client_id'] == GOOGLE and g['state'] == state and g['redirect_uri'] == redirect)
        check(g['response_type'] == 'code' and set(g['scope'].split()) == {'email', 'openid', 'profile'})
        # Deliberately stop here. Never request google_url or identify a user.
        stage = 'authorization cancellation'
        result, _, _ = request(browser, AUTH + '/api/experience/abort', 'POST', {}, api)
        resume = url.urljoin(AUTH, result['redirectTo'])
        check(resume.startswith(AUTH + '/oidc/auth/'))
        _, callback, _ = request(browser, resume, expected=(302, 303))
        failure = query(callback, APP + '/v1/auth/callback')
        check(failure['error'] == 'access_denied' and failure['state'] == args['state'])
        _, finish, _ = request(browser, callback, expected=(303,))
        finish = url.urljoin(APP, finish)
        path = '/native-auth/complete-internal' if internal else '/native-auth/complete'
        check(finish == APP + path + '?attemptId=' + attempt + '&status=failed')
        finished = True
        stage = 'cancelled return page'
        verify_return(browser, finish)
    finally:
        if not finished:
            cancel(attempt)
    stage = 'no session after cancellation'
    for jar in (app, browser):
        request(jar, APP + '/v1/sessions/current', expected=(401,))
    print('PASS Google URL generated, cancelled before identification, no ticket or session')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--client', required=True, help='Main Logto public OIDC application ID')
    parser.add_argument('--require-android', action='store_true')
    build = parser.add_mutually_exclusive_group()
    build.add_argument('--internal', action='store_true', help='Use the internal WebView agent instead of Play')
    build.add_argument('--release', choices=('free-v1', 'play-v1'), default='free-v1', help='Play release marker (default: free-v1)')
    options = parser.parse_args()
    if options.internal and options.require_android:
        parser.error('The internal package uses the browser handoff. Run --require-android separately for Play.')
    MOBILE['User-Agent'] = 'Android ElynearMarket/global' + ('' if options.internal else ' ElynearRelease/' + options.release)
    try:
        verify(options.client, options.require_android, options.internal)
    except Exception:
        # Do not print URLs, headers, proofs, response contents or exception messages.
        raise SystemExit('FAIL ' + stage) from None
