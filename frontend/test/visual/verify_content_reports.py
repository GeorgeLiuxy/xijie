"""Real service-mode UI, isolated HTTP fixtures. Run after a web build."""
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit
from uuid import uuid4, UUID
import sys

from playwright.sync_api import expect, sync_playwright
from verify_world import StaticApp


def verify(browser, origin, zh, output):
    lang = 'zh-CN' if zh else 'en-US'
    page = browser.new_page(locale=lang, viewport={'width': 390 if zh else 320, 'height': 844 if zh else 568},
                            is_mobile=True, has_touch=True, reduced_motion='reduce')
    page.set_default_timeout(7500)
    now = '2026-12-10T02:00:00.000Z'
    account, session, post_id, comment_id, parent, review = (str(uuid4()) for _ in range(6))
    person, world, convo, message = (str(uuid4()) for _ in range(4))
    author = {'kind':'persona','personId':person,'displayName':'Kai','aiGenerated':True}
    preview = {'id':message,'kind':'text','author':author,'preview':'Sample reply','createdAt':now}
    album_id, contribution_id = str(uuid4()), str(uuid4())
    album = dict(id=album_id,personId=person,kind='album',status='active',title='Shared wish',
                 message='Test wish',version=1,current=1,target=6,createdAt=now,url=None,
                 contributions=[dict(id=contribution_id,text='Sample contribution',version=1,status='pending',seat=None)])
    post = dict(id=post_id,kind='user',author={'kind':'self'},body='Sample post',mediaIds=[],reactionCount=0,
                commentCount=1,reactedByMe=False,reactionPreview=[],commentPreview=[],createdAt=now,version=1)
    comment = dict(id=comment_id,postId=post_id,author={'kind':'self'},body='Sample comment',createdAt=now,version=1)
    original = dict(id=parent,status='open',createdAt=now,version=1,reason='privacy',subjectType='comment',canAppeal=False,appealOf=None)
    child = dict(original,id=review,appealOf=parent)
    writes, submissions, reports, errors = [], [], [], []
    page.on('pageerror', lambda e:errors.append(e.name))
    def handle(route):
        req=route.request
        path=urlsplit(req.url).path
        if not req.url.startswith(origin+'/'):
            return route.abort()
        if not path.startswith('/v1/'):
            return route.continue_()
        if path=='/v1/sessions/current':
            data={'id':session,'accountId':account,'expiresAt':'2099-12-10T12:00:00Z'}
        elif path=='/v1/accounts/me':
            data={'id':account,'displayName':'Ari','capabilities':{'privateStoryDrafts':True}}
        elif path=='/v1/operations/resolve':
            return route.fulfill(json={'campaign':None})
        elif path=='/v1/persons':
            data=[dict(id=person,worldId=world,version=1,displayName='Kai',relationship='Friend',createdAt=now)]
        elif path=='/v1/worlds':
            data=[dict(id=world,code='tide',enabled=True)]
        elif path=='/v1/conversations':
            if req.method=='GET':
                data=[dict(kind='direct',personId=person,conversationId=convo,title='Kai',lastActivityAt=now,lastMessage=preview)]
            else:
                data=dict(id=convo,personId=person,kind='direct',canSend=True)
        elif path=='/v1/conversations/'+convo+'/messages':
            data=[dict(preview,conversationId=convo,sequence='1',version=1,text='Sample reply',canSuggestMemory=False)]
        elif path=='/v1/shared-albums':
            data=[album]
        elif path=='/v1/shared-albums/'+album_id:
            data=album
        elif path=='/v1/feed':
            data=[post]
        elif path=='/v1/posts/'+post_id+'/comments':
            data=[comment] if post['commentCount'] else []
        elif path.startswith('/v1/content-reports'):
            assert req.headers['x-xijie-expected-session']==session
            if req.method=='GET':
                assert path=='/v1/content-reports'
                data=reports
            else:
                key=req.headers['idempotency-key']
                assert UUID(key).version==4 and req.headers['origin']==origin
                if path=='/v1/content-reports':
                    subject=req.post_data_json['subjectType']
                    submissions.append(subject)
                    if subject!='comment':
                        expected_id={'post':post_id,'message':message,'contribution':contribution_id}[subject]
                        assert req.post_data_json==dict(subjectType=subject,subjectId=expected_id,reason='other',note='')
                        return route.fulfill(status=201,json={'data':dict(id=str(uuid4()),status='open',createdAt=now,
                            version=1,reason='other',subjectType=subject,canAppeal=False,appealOf=None)})
                    writes.append((path, key, req.post_data_json))
                    assert req.post_data_json==dict(subjectType='comment',subjectId=comment_id,reason='privacy',note='Sensitive detail')
                    reports.append(original)
                    data=original
                else:
                    writes.append((path, key, req.post_data_json))
                    assert path=='/v1/content-reports/'+parent+'/appeal'
                    assert req.post_data_json==dict(note='Please recheck the quoted detail.')
                    if len(writes)==2:
                        return route.abort()
                    assert writes[1]==writes[2]
                    original.update(canAppeal=False)
                    reports.insert(0,child)
                    data=child
        else:
            return route.fulfill(status=503,json={'error':{'code':'UNAVAILABLE'}})
        return route.fulfill(json={'data':data,'meta':{'nextCursor':None}})

    def btn(cn,en):
        return page.get_by_role('button',name=cn if zh else en,exact=True)
    def shot(name):
        if output: page.screenshot(path=output/(lang+'-'+name+'.png'))
    def dialog():
        return page.get_by_role('dialog').last
    def submit_other():
        submit = dialog().get_by_role('button',name='提交' if zh else 'Submit',exact=True)
        expect(submit).to_be_disabled()
        expect(dialog().locator('input[type=radio]:checked')).to_have_count(0)
        option = dialog().get_by_role('radio', name='其他' if zh else 'Other', exact=True)
        option.check()
        expect(option).to_be_checked()
        expect(submit).to_be_enabled()
        submit.tap()
        expect(btn('查看处理进度','View progress')).to_be_visible()
        dialog().get_by_role('button',name='关闭' if zh else 'Close',exact=True).tap()
    page.route('**/*',handle)
    try:
        page.goto(origin+'/')
        page.locator('.app-bottom-nav button').nth(1).tap()
        expect(page.get_by_text('Sample comment',exact=False)).to_be_visible()
        btn('动态操作','Post actions').tap()
        btn('举报','Report').tap()
        expect(dialog().get_by_role('radio')).to_have_count(5)
        submit_other()
        btn('举报这条评论','Report this comment').tap()
        expect(dialog()).to_contain_text('#'+comment_id[-8:].upper())
        expect(dialog()).not_to_contain_text('Sample comment')
        expect(dialog()).to_contain_text('获授权' if zh else 'authorized reviewers')
        expect(dialog().get_by_role('button',name='提交' if zh else 'Submit',exact=True)).to_be_disabled()
        dialog().get_by_role('radio', name='隐私问题' if zh else 'Privacy',exact=True).check()
        dialog().get_by_role('textbox').fill('Sensitive detail')
        shot('report')
        btn('提交','Submit').tap()
        expect(dialog()).to_contain_text('#'+parent[-8:].upper())
        btn('查看处理进度','View progress').tap()
        expect(dialog()).to_contain_text('已收到' if zh else 'Received')
        expect(dialog()).to_contain_text('#'+parent[-8:].upper())
        expect(dialog()).not_to_contain_text('Sensitive detail')
        original.update(status='resolved',decision='dismiss',canAppeal=True,version=3,resolution='Reviewed the original report.')
        btn('刷新进度','Refresh progress').tap()
        expect(dialog()).to_contain_text('未限制内容展示' if zh else 'No restriction applied')
        shot('decision')
        btn('申请复核','Request another review').tap()
        submit=btn('提交复核申请','Submit review request')
        expect(submit).to_be_disabled()
        dialog().get_by_role('textbox').fill('Please recheck the quoted detail.')
        submit.tap()
        expect(btn('重试这次提交','Retry submission')).to_be_visible()
        expect(dialog().get_by_role('textbox')).to_be_disabled()
        shot('retry')
        page.reload()
        page.locator('.app-bottom-nav button').last.tap()
        btn('举报记录','Your reports').tap()
        btn('申请复核','Request another review').tap()
        expect(dialog().get_by_role('textbox')).to_have_value('Please recheck the quoted detail.')
        btn('重试这次提交','Retry submission').tap()
        btn('查看处理进度','View progress').tap()
        expect(dialog().locator('article')).to_have_count(2)
        expect(btn('申请复核','Request another review')).to_have_count(0)
        child.update(status='reviewing',version=2)
        btn('刷新进度','Refresh progress').tap()
        expect(dialog()).to_contain_text('处理中' if zh else 'In review')
        post.update(commentCount=0)
        child.update(status='resolved',decision='restrict_visibility',version=3,resolution='The comment is hidden.')
        btn('刷新进度','Refresh progress').tap()
        expect(dialog()).to_contain_text('已限制内容展示' if zh else 'Content visibility restricted')
        expect(dialog()).to_contain_text('The comment is hidden.')
        assert dialog().evaluate('d=>d.scrollWidth<=d.clientWidth')
        shot('resolved')
        dialog().get_by_role('button',name='关闭' if zh else 'Close',exact=True).tap()
        page.locator('.app-bottom-nav button').nth(1).tap()
        expect(page.get_by_text('Sample post',exact=True)).to_be_visible()
        expect(page.get_by_text('Sample comment',exact=False)).to_have_count(0)
        page.locator('.app-bottom-nav button').first.tap()
        page.get_by_text('Sample reply').first.tap()
        bubble = page.locator('.chat-message-bubble').first
        before = bubble.bounding_box()
        actions = page.locator('.chat-message-actions')
        bubble.tap()
        expect(actions).to_have_count(0)
        bubble.dispatch_event('pointerdown', dict(isPrimary=True, pointerType='touch', button=0, pointerId=9))
        expect(actions).to_be_visible()
        bubble.dispatch_event('pointerup', dict(isPrimary=True, pointerType='touch', button=0, pointerId=9))
        # The release of a long press may synthesize a click at the old finger position.
        delete = actions.get_by_role('button', name='删除' if zh else 'Delete', exact=True)
        delete.dispatch_event('click', dict(detail=1))
        expect(actions.get_by_role('group')).to_have_count(0)
        assert bubble.bounding_box() == before, 'Message menu moved the transcript'
        delete.tap()
        expect(actions.get_by_role('group')).to_be_visible()
        actions.get_by_role('button', name='取消' if zh else 'Cancel', exact=True).tap()
        page.keyboard.press('Escape')
        expect(actions).to_have_count(0)
        expect(bubble).to_be_focused()
        assert bubble.bounding_box() == before
        bubble.press('Shift+F10')
        btn('举报','Report').tap()
        expect(dialog().get_by_role('radio')).to_have_count(5)
        shot('chat')
        submit_other()
        page.locator('.chat-gift').tap()
        page.locator('.gs-compact-more').tap()
        btn('一起完成','Together').tap()
        page.locator('.gs-existing-goals button').first.tap()
        expect(page.get_by_text('Sample contribution',exact=True)).to_be_visible()
        page.locator('.gg-contributions').get_by_role('button',name='举报' if zh else 'Report',exact=True).tap()
        expect(dialog().get_by_role('radio')).to_have_count(5)
        shot('contribution')
        submit_other()
        assert submissions==['post','comment','message','contribution']
        assert len(writes)==3 and not errors
    except Exception:
        shot('failure')
        print(page.locator('body').inner_text()[:460])
        raise
    finally:
        page.close()


if __name__=='__main__':
    root=Path(sys.argv[1]).resolve()
    output=Path(sys.argv[2]).resolve() if len(sys.argv)>2 else None
    with ThreadingHTTPServer(('127.0.0.1',0),partial(StaticApp,directory=str(root))) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever,daemon=True).start()
        browser=pw.chromium.launch()
        try:
            for zh in [True,False]:
                verify(browser,f'http://127.0.0.1:{server.server_port}',zh,output)
                print('PASS', 'zh-CN' if zh else 'en-US','report, decision, appeal retry, refresh, restriction')
        finally:
            browser.close()
            server.shutdown()
