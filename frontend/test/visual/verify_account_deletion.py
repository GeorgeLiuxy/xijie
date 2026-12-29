"""Exercise the public self-service handoff in a service build, using isolated fixtures."""
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit
from uuid import uuid4, UUID
import sys
from playwright.sync_api import expect, sync_playwright
from verify_auth import StaticApp
from consent_fixture import ConsentFixture


def verify(browser, origin, zh, output):
    lang = 'zh-CN' if zh else 'en-US'
    page = browser.new_page(locale=lang, viewport={'width': 390 if zh else 320, 'height': 844 if zh else 568},
                            is_mobile=True, has_touch=True, reduced_motion='reduce')
    page.set_default_timeout(7500)
    signed, verified, accepted, resumed, expired = False, False, False, False, False
    events, errors = [], []
    permission_service_ready = False
    permission_profile = 'none'
    policies = ConsentFixture(session=None, initial=())
    page.on('pageerror', lambda e: errors.append(e.name))
    account, session, job = [str(uuid4()) for _ in range(3)]
    pending = {'id':job, 'kind':'delete_account', 'scope':'account_data',
               'requestedAt':'2026-12-10T02:00:00Z', 'updatedAt':'2026-12-10T02:00:00Z'}
    receipt = {}
    get = page.locator
    def button(cn, en):
        return page.get_by_role('button', name=cn if zh else en, exact=True)
    def shot(name):
        if output:
            page.screenshot(path=output / (lang + '-' + name + '.png'))
    def handle(route):
        nonlocal signed, verified, accepted, resumed
        req = route.request
        path = urlsplit(req.url).path
        if not req.url.startswith(origin+'/'):
            return route.abort()
        if not path.startswith('/v1/'):
            return route.continue_()
        if path == '/v1/operations/resolve':
            return route.fulfill(json={'campaign':None})
        if path == '/v1/auth/providers':
            return route.fulfill(json={'data':[], 'meta':{'loginPolicy':{
                'revision':2,'channels':['account','guest'],'preferred':'account',
                'registration':'open','maintenance':False,'resetEnabled':False}}})
        if path == '/v1/sessions/current':
            if not signed:
                return route.fulfill(status=401,json={'error':{'code':'UNAUTHENTICATED'}})
            data={'id':session,'accountId':account,'expiresAt':'2099-12-10T12:00:00Z'}
        elif path == '/v1/auth/account/login':
            assert req.post_data_json['identifier']=='sample.user'
            assert len(req.post_data_json['acceptedTerms'])==64
            signed=True
            data={'status':'verified'}
        elif path == '/v1/accounts/me':
            assert signed
            data={'id':account,'displayName':'Ari'}
        elif path == '/v1/policies/current':
            assert req.method == 'GET'
            return route.fulfill(json={'data':policies.policy_list('zh-CN' if zh else 'en')})
        elif path == '/v1/accounts/me/consents':
            assert signed and req.method == 'GET' and req.headers['x-xijie-expected-session'] == session
            if not permission_service_ready:
                return route.fulfill(status=503,json={'error':{'code':'UNAVAILABLE'}})
            selected = () if permission_profile == 'none' else (
                'privacy_notice','private_story_storage','private_letter_storage','ai_text_processing','production_model_execution')
            sample = ConsentFixture(session, selected)
            sample.direct_only = True
            meta = sample.meta()
            if permission_profile == 'partial':
                del meta['personVoiceStorage']
            return route.fulfill(json={'data':[],'meta':meta})
        elif path == '/v1/accounts/me/authentication':
            assert signed and req.headers['x-xijie-expected-session']==session
            data={'account':{'identifier':'sample.user','canBindEmail':False},
                  'password':{'canManage':False,'phoneBound':False,'maskedPhone':None},
                  'reauthenticationMethods':{'account':True,'sms':False,'social':[]}}
        elif path == '/v1/auth/account/reauthenticate':
            assert signed and req.headers['x-xijie-expected-session']==session
            if req.post_data_json['password']!='sample-password':
                return route.fulfill(status=401,json={'error':{'code':'AUTH_INVALID_CREDENTIALS'}})
            verified=True
            data={'status':'reauthenticated'}
        elif path == '/v1/accounts/me/data-requests' and req.method=='GET':
            assert signed and req.headers['x-xijie-expected-session']==session
            data=[{**pending,'kind':'export','status':'processing'}]
        elif path == '/v1/accounts/me/data-requests' and req.method=='POST':
            assert signed and verified and not accepted and req.headers['x-xijie-expected-session']==session
            body=req.post_data_json
            assert body['kind']=='delete_account' and body['scope']=='account_data'
            assert UUID(req.headers['idempotency-key']).version==4
            assert UUID(body['deletionReceiptId']).version==4 and len(body['statusProof'])==43
            events.append('delete')
            if len(events)==1:
                return route.fulfill(status=503,json={'error':{'code':'DATA_RIGHTS_UNAVAILABLE'}})
            receipt.update(body)
            signed,accepted=False,True
            # The response is lost after the account was fenced. Never submit a second deletion.
            return route.abort()
        elif path.startswith('/v1/data-request-receipts/'):
            assert accepted
            prefix='/v1/data-request-receipts/'+receipt['deletionReceiptId']
            assert receipt['statusProof']==req.headers['x-data-request-proof'] and receipt['statusProof'] not in req.url
            if req.method=='POST':
                assert path==prefix+'/retry' and UUID(req.headers['idempotency-key']).version==4
                events.append('resume')
                resumed=True
                data={**pending,'status':'processing'}
            else:
                assert path==prefix
                if expired:
                    return route.fulfill(status=404,json={'error':{'code':'NOT_FOUND'}})
                data={**pending,'status':'completed' if resumed else 'failed'}
        else:
            return route.fulfill(status=503,json={'error':{'code':'UNAVAILABLE'}})
        route.fulfill(json={'data':data})
    page.route('**/*',handle)
    url=origin+'/?action=delete-account'
    page.goto(url)
    expect(get('[data-deletion-entry]')).to_be_visible()
    shot('login')
    get('[data-deletion-entry] button').tap()
    assert page.url==origin+'/'
    page.goto(url)
    get('.auth-guest-links button').tap()
    get('.auth-guest-options button').last.tap()
    expect(get('.auth-guest textarea')).to_be_visible()
    assert page.url==origin+'/' and not events
    page.goto(url)
    get('.auth-account-start').tap()
    expect(get('[data-account-register]')).to_have_count(0)
    get('[name=identifier]').fill('sample.user')
    get('[name=password]').fill('sample-password')
    get('.auth-agreement').tap()
    get('.auth-account-form [type=submit]').tap()
    verify_btn=button('验证身份后继续','Verify identity to continue')
    expect(verify_btn).to_be_visible()
    expect(get('.me-rights')).to_contain_text('Ari')
    shot('entry')
    export=button('下载我的资料','Download my data')
    export.tap()
    expect(get('.me-rights-progress')).to_contain_text('正在处理' if zh else 'Processing')
    expect(button('下载资料文件','Download data file')).to_have_count(0)
    shot('export')
    get('.me-panel-heading button').tap()
    expect(verify_btn).to_be_visible()
    assert page.url==url and not events
    page.reload()
    expect(verify_btn).to_be_visible()
    get('.me-panel-heading button').tap()
    assert page.url==origin+'/'
    export.tap()
    expect(get('.me-rights-progress')).to_contain_text('正在处理' if zh else 'Processing')
    get('.me-panel-heading button').tap()
    expect(button('注销账号','Delete account')).to_be_visible()
    assert not events
    get('.me-panel-heading button').tap()
    expect(button('注销账号','Delete account')).to_have_count(0)
    get('.me-panel-heading button').tap()
    button('隐私与 AI 说明','Privacy & AI').tap()
    group = page.get_by_role('region', name='管理授权' if zh else 'Manage permissions')
    retry = button('重新核实状态','Check status again')
    expect(retry).to_be_visible()
    permission_service_ready = True
    page.evaluate("window.dispatchEvent(new Event('online'))")
    expect(retry).to_have_count(0)
    expect(group.locator('select')).to_have_count(0)
    expect(group.locator('[data-choice=private_letter_storage]')).to_contain_text('保存时选择' if zh else 'On save')
    expect(group.locator('[data-choice=ai_text_processing]')).to_have_count(0)
    shot('empty-permissions')
    permission_profile = 'partial'
    page.evaluate("window.dispatchEvent(new Event('online'))")
    voice = group.locator('[data-choice=private_person_voice_storage]')
    expect(voice).to_be_disabled()
    expect(voice).to_contain_text('暂时无法核实' if zh else 'Status unavailable')
    expect(group.locator('[data-choice=ai_text_processing]')).to_contain_text('仅私聊' if zh else 'Chat only')
    permission_profile = 'full'
    page.evaluate("window.dispatchEvent(new Event('online'))")
    expect(voice).to_have_count(0)
    for kind in ['private_story_storage','private_letter_storage','production_model_execution']:
        expect(group.locator('[data-choice='+kind+']')).to_contain_text('已允许' if zh else 'Allowed')
    expect(group).not_to_contain_text('未开启' if zh else 'Off')
    assert group.evaluate('el => el.scrollWidth <= el.clientWidth + 1')
    shot('enabled-permissions')
    group.locator('[data-choice=all]').tap()
    expect(group.locator('[data-choice]:not([data-choice=back])')).to_have_count(19)
    expect(voice).to_contain_text('未开启' if zh else 'Off')
    row = group.locator('[data-choice=private_chat_reply_speech]')
    row.tap()
    # A missing document should not masquerade as a disabled permission.
    expect(button('重新读取','Reload')).to_be_in_viewport(ratio=0.95)
    expect(group.locator('.me-ai-purpose')).not_to_contain_text('未开启' if zh else 'Off')
    shot('permission-retry')
    group.locator('[data-choice=back]').tap()
    expect(row).to_be_focused()
    group.locator('[data-choice=back]').tap()
    get('.me-panel-heading button').tap()
    get('.me-account .me-edit').tap()
    expect(button('注销账号','Delete account')).to_have_count(0)
    page.get_by_role('button', name='数据管理' if zh else 'Manage data').tap()
    button('注销账号','Delete account').tap()
    verify_btn.tap()
    pw=get('#account-proof-delete')
    pw.fill('wrong-password')
    button('验证身份','Verify identity').tap()
    expect(get('.me-rights > [role=status]')).to_be_in_viewport(ratio=0.95)
    assert not events
    pw.fill('sample-password')
    button('验证身份','Verify identity').tap()
    confirm=button('确认注销账号','Confirm account deletion')
    expect(confirm).to_be_disabled()
    expect(confirm).to_be_in_viewport(ratio=0.95)
    expect(get('.me-rights [role=status]')).to_be_in_viewport(ratio=0.95)
    expect(get('.me-ai-check input')).not_to_be_checked()
    shot('confirm')
    checkbox=get('.me-ai-check input')
    checkbox.check()
    page.evaluate("""id=>{
      localStorage.setItem('elynear.activity.consent.v1.'+id,'yes')
      localStorage.setItem('elynear.activity.consent.v1.guest','yes')
      localStorage.setItem('elynear.activity.consent.v1.someone-else','yes')
      sessionStorage.setItem('xijie.letter.'+id+'.private','sample draft')
      window.realSet=Storage.prototype.setItem
      Storage.prototype.setItem=function(k,v){
        if(k==='xijie.data-rights.deletion.v1')throw new DOMException('quota','QuotaExceededError')
        window.realSet.call(this,k,v)
      }
    }""",account)
    confirm.tap()
    expect(get('.me-rights > [role=status]')).to_contain_text('尚未提交' if zh else 'No request was sent')
    expect(get('.me-rights > [role=status]')).to_be_in_viewport(ratio=0.95)
    assert not events and page.evaluate("!localStorage.getItem('xijie.data-rights.deletion-receipts.v1')")
    page.evaluate('()=>{Storage.prototype.setItem=window.realSet}')
    confirm.tap()
    expect(get('.me-rights > [role=status]')).to_contain_text('暂时不可用' if zh else 'temporarily unavailable')
    expect(get('.me-rights > [role=status]')).to_be_in_viewport(ratio=0.95)
    assert page.evaluate("!localStorage.getItem('xijie.data-rights.deletion.v1')")
    assert page.evaluate("id=>sessionStorage.getItem('xijie.letter.'+id+'.private')",account)=='sample draft'
    confirm.tap()
    resume=button('继续清理','Resume cleanup')
    expect(resume).to_be_visible()
    assert page.evaluate("""id=>!localStorage.getItem('elynear.activity.consent.v1.'+id)
       && !sessionStorage.getItem('xijie.letter.'+id+'.private')
       && localStorage.getItem('elynear.activity.consent.v1.guest')==='yes'
       && localStorage.getItem('elynear.activity.consent.v1.someone-else')==='yes'""",account)
    button('返回登录','Return to sign-in').tap()
    button('查看注销进度','View deletion progress').tap()
    expect(resume).to_be_visible()
    page.reload()
    expect(resume).to_be_visible()
    shot('retry')
    resume.tap()
    expect(get('.me-panel-content h3')).to_have_text('已完成' if zh else 'Completed')
    saved=page.evaluate("JSON.parse(localStorage.getItem('xijie.data-rights.deletion.v1'))")
    button('返回登录','Return to sign-in').tap()
    expect(get('.auth-account-start')).to_be_visible()
    assert page.evaluate("!localStorage.getItem('xijie.data-rights.deletion.v1')")
    expired=True
    saved['createdAt']='2020-01-01T00:00:00Z'
    page.evaluate("r=>localStorage.setItem('xijie.data-rights.deletion.v1',JSON.stringify(r))",saved)
    page.reload()
    expect(get('.me-panel-content h3')).to_have_text('回执已过期' if zh else 'Receipt expired')
    expect(resume).to_have_count(0)
    button('返回登录','Return to sign-in').tap()
    assert page.evaluate("!localStorage.getItem('xijie.data-rights.deletion.v1')")
    assert events==['delete','delete','resume'] and not errors,(events,errors)
    page.close()


if __name__=='__main__':
    root=Path(sys.argv[1]).resolve()
    output=Path(sys.argv[2]).resolve() if len(sys.argv)>2 else None
    with ThreadingHTTPServer(('127.0.0.1',0),partial(StaticApp,directory=str(root))) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever,daemon=True).start()
        browser=pw.chromium.launch()
        try:
            for zh in [True,False]:
                verify(browser, f'http://127.0.0.1:{server.server_port}', zh, output)
                print('PASS', 'zh-CN' if zh else 'en-US','login handoff, reauth, refusal, lost response, cleanup, retry and receipt')
        finally:
            browser.close()
            server.shutdown()
