"""Exercise the trial up to Google's account chooser. Uses synthetic browser state, no Google credentials."""
import argparse
import hashlib
from http.cookiejar import CookieJar
import json
import secrets
import ssl
import urllib.error
import urllib.parse as url
import urllib.request as http
import uuid

APP = 'https://trial.reunion.chat'
AUTH = 'https://auth-trial.reunion.chat'
GOOGLE = '450322357892-miqnhda48l1iq2g63s1kdf09gods1edr.apps.googleusercontent.com'
CERT = '1C:49:EC:EA:44:0D:16:14:92:56:F9:68:77:F7:FC:B9:F3:A0:04:05:80:DB:4D:F2:4E:A4:8B:9F:1A:B1:27:6F'

class NoRedirect(http.HTTPRedirectHandler):
    def redirect_request(self,*args):
        return None

def verify(local_ca=None, require_android=False):
    def client():
        return http.build_opener(http.ProxyHandler({}), http.HTTPSHandler(context=ssl.create_default_context(cafile=local_ca)),
                                 http.HTTPCookieProcessor(CookieJar()),NoRedirect())
    app, browser = client(),client()
    def request(agent, uri, method='GET', payload=None, headers=None, expected=(200,)):
        parsed=url.urlsplit(uri)
        if parsed.scheme != 'https' or parsed.netloc not in ('trial.reunion.chat','auth-trial.reunion.chat'):
            raise ValueError('Unexpected redirect origin')
        req=http.Request(uri,method=method, data=None if payload is None else json.dumps(payload).encode(),
                         headers={**({'Content-Type':'application/json'} if payload is not None else {}),**(headers or {})})
        try: res=agent.open(req,timeout=12)
        except urllib.error.HTTPError as e: res=e
        with res:
            if res.status not in expected:
                raise ValueError(f'{method} {parsed.netloc}{parsed.path}: HTTP {res.status}')
            body=res.read(2_000_000)
            media = res.headers.get_content_type()
            if body and media=='application/json':
                result=json.loads(body)
            elif media=='text/plain':
                result=body.decode('utf8')
            else:
                result=None
            return result,res.headers.get('Location')
    links,_=request(app,APP+'/.well-known/assetlinks.json')
    assert links == [{'relation':['delegate_permission/common.handle_all_urls'],'target':{'namespace':'android_app',
        'package_name':'app.elysium.xijie.googletrial','sha256_cert_fingerprints':[CERT]}}]
    config,_=request(browser,AUTH+'/oidc/.well-known/openid-configuration')
    assert config['issuer']==AUTH+'/oidc' and all(config[k].startswith(AUTH+'/oidc/') for k in ('token_endpoint','jwks_uri','userinfo_endpoint','authorization_endpoint'))
    exp,_=request(browser,AUTH+'/api/.well-known/sign-in-exp')
    assert exp['signIn']['methods']==[] and exp['signUp']['identifiers']==[] and exp['signUp']['password'] is False
    assert [(row['id'],row['target']) for row in exp['socialConnectors']]==[('elynear-google','google')]
    mobile={'X-Xijie-Login-Version':'2','X-Xijie-Platform':'android','X-Xijie-Market':'global','Origin':APP}
    providers,_=request(app,APP+'/v1/auth/providers',headers=mobile)
    assert set(providers['meta']['loginPolicy']['channels'])=={'google','guest'}
    assert any(p['id']=='google' and p['enabled'] and p['nativeHandoffEnabled'] for p in providers['data'])
    for origin,path,method in [(APP,'/v1/auth/account/register','POST'),(APP,'/v1/auth/attempts','POST'),
            (APP,'/internal/v1/login-policy','GET'),(AUTH,'/api/users','GET'),(AUTH,'/api/connectors','GET'),
            (AUTH,'/oidc/auth?client_id=other','GET'),(AUTH,'/api/experience/verification/password','POST')]:
        request(app,origin+path,method,expected=(404,))
    request(app,APP+'/v1/sessions/current',expected=(401,))
    terms={}
    for locale in ('en','zh-CN'):
        body,_=request(app,APP+'/legal/terms.'+locale+'.txt')
        assert isinstance(body,str) and body.strip(), 'Missing readable terms for '+locale
        terms[locale]=hashlib.sha256(body.replace('\r\n','\n').replace('\r','\n').encode()).hexdigest()
    assert terms['en']!=terms['zh-CN']
    if require_android:
        assert any(p['id']=='google' and p.get('nativeSdkEnabled') for p in providers['data'])
        verifier=secrets.token_urlsafe(32)
        android,_=request(app,APP+'/v1/auth/native-attempts','POST',dict(provider='google',purpose='sign_in',
            transport='google_sdk',acceptedTerms=terms['en'],verifierChallenge=hashlib.sha256(verifier.encode()).hexdigest(),
            launchProof=secrets.token_urlsafe(32)),{**mobile,'Idempotency-Key':str(uuid.uuid4())},expected=(201,))
        auth=android['data']
        assert len(auth['nonce'])==43 and auth['serverClientId']==GOOGLE and 'launchUrl' not in auth
        result,_=request(app,APP+'/v1/auth/native-google/'+auth['attemptId']+'/complete','POST',
            dict(idToken='invalid.test.signature',verifier=verifier),{**mobile,'Idempotency-Key':str(uuid.uuid4())},expected=(401,))
        assert result['error']['code']=='AUTH_GOOGLE_VERIFICATION_FAILED'
        request(app,APP+'/v1/sessions/current',expected=(401,))
        request(app,APP+'/v1/auth/attempts/'+auth['attemptId'],'DELETE',headers=mobile,expected=(200,204))
        print('PASS Android native challenge, invalid credential rejected without sign-in.')
    proof=secrets.token_urlsafe(32)
    attempt,_=request(app,APP+'/v1/auth/native-attempts','POST',dict(provider='google',purpose='sign_in',
        acceptedTerms=terms['en'],verifierChallenge=hashlib.sha256(secrets.token_bytes(32)).hexdigest(), launchProof=proof),
        {**mobile,'Idempotency-Key':str(uuid.uuid4())},expected=(201,))
    start=attempt['data']['launchUrl']
    _,authorize=request(browser,start,expected=(303,))
    query=url.parse_qs(url.urlsplit(authorize).query)
    assert query['code_challenge_method']==['S256'] and query['direct_sign_in']==['social:google']
    assert set(query['scope'][0].split())=={'openid','identities'} and query['redirect_uri']==[APP+'/v1/auth/callback']
    _,page=request(browser,authorize,expected=(303,302))
    assert url.urlsplit(page).path=='/direct/social/google'
    request(browser,url.urljoin(AUTH,page))
    api={'Origin':AUTH,'Logto-App-Id':'elynear-google-trial'}
    request(browser,AUTH+'/api/experience','PUT',{'interactionEvent':'SignIn'},api,expected=(204,))
    state=secrets.token_urlsafe(32)
    reply,_=request(browser,AUTH+'/api/experience/verification/social/elynear-google/authorization-uri','POST',
        {'state':state,'redirectUri':AUTH+'/callback/elynear-google'},api,expected=(200,201,))
    google=url.urlsplit(reply['authorizationUri'])
    q=url.parse_qs(google.query)
    assert google.scheme=='https' and google.netloc=='accounts.google.com' and q['client_id']==[GOOGLE]
    assert q['state']==[state] and q['redirect_uri']==[AUTH+'/callback/elynear-google'] and q['response_type']==['code']
    assert 'client_secret' not in q and set(q['scope'][0].split())=={'email','openid','profile'}
    # Follow Logto's own cancellation path, never manufacture a successful token or session.
    result,_=request(browser,AUTH+'/api/experience/abort','POST',{},api,expected=(200,))
    resume=url.urljoin(AUTH,result['redirectTo'])
    _,callback=request(browser,resume,expected=(302,303))
    assert callback.startswith(APP+'/v1/auth/callback?') and url.parse_qs(url.urlsplit(callback).query)['error']==['access_denied']
    _,finish=request(browser,callback,expected=(303,))
    assert url.urlsplit(finish).path=='/native-auth/complete' and 'ticket' not in url.parse_qs(url.urlsplit(finish).query)
    request(app,APP+'/v1/sessions/current',expected=(401,))
    print('PASS same-app association, isolated endpoints, Android policy, native launch, Logto → Google authorization request, cancellation without session.')

if __name__=='__main__':
    if not __debug__:
        raise SystemExit('Python assertions must be enabled')
    parser=argparse.ArgumentParser()
    parser.add_argument('--require-android',action='store_true')
    verify(require_android=parser.parse_args().require_android)
