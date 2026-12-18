from pathlib import Path
from playwright.sync_api import sync_playwright, expect
import json,re,sys,secrets
d=Path(__file__).parent
link=sys.argv[1]
with sync_playwright() as e:
 b=e.webkit.launch();ctx=b.new_context(**e.devices['iPhone 13'],locale='zh-CN');p=ctx.new_page();p.set_default_timeout(6000)
 fault={'active':True,'requests':0}
 def reject(route):
  fault['requests']+=1
  if fault['active']:route.fulfill(status=503,content_type='application/json',body='{"error":"temporarily unavailable"}')
  else:route.continue_()
 p.route('**/api/invites/memory',reject)
 def button(s):return p.get_by_role('button',name=s,exact=True).last
 def tap(s):button(s).click()
 p.goto(link)
 phone=p.get_by_role('textbox',name='手机号');phone.fill('139' + str(secrets.randbelow(100000000)).zfill(8));p.locator('button.auth-agreement').click();tap('获取验证码')
 p.locator('input').first.fill('123456');tap('寻找 TA');tap('称呼');p.get_by_role('textbox').first.fill('阿禾');tap('完成');tap('故事');p.get_by_role('textbox').fill('周末去花市');tap('完成');tap('开始寻找');button('很像 TA').wait_for(state='visible',timeout=30000);tap('很像 TA');tap('挚友');tap('加入联系人')
 box=p.get_by_role('textbox',name='说点什么');expect(box).to_be_visible()
 p.wait_for_timeout(500);assert fault['requests']>0
 assert '邀请奖励的进度' not in p.locator('body').inner_text()
 p.screenshot(path=d/'reward-chat.png',scale='css')
 tap('返回');tap('空间');tap('发动态')
 p.locator('textarea').fill('周末的花市');assert '邀请奖励的进度' not in p.locator('body').inner_text();assert '首段记忆的邀请进度' not in p.locator('body').inner_text()
 p.screenshot(path=d/'reward-post.png',scale='css')
 tap('关闭');tap('我');p.locator('button.me-invite-link').click()
 retry=button('重试更新进度');expect(retry).to_be_visible();p.screenshot(path=d/'reward-invite.png',scale='css')
 prev=fault['requests'];retry.click();p.wait_for_timeout(500);assert fault['requests']>prev
 expect(retry).to_be_visible()
 fault['active']=False
 with p.expect_response(lambda r:'/api/invites/memory' in r.url) as restored:
  if '--auto' not in sys.argv: retry.click()

 status=restored.value.status
 expect(retry).to_have_count(0)
 print(json.dumps({'url':link,'engine':b.version,'scope':'local demo; controlled invitation-memory failure, no reward issued','recovery_method':'page refresh timer' if '--auto' in sys.argv else 'retry button','registration_requests':fault['requests'],'chat_unobstructed':True,'composer_unobstructed':True,'retry_on_invitation_page':True,'failed_retry_remains_available':True,'restored_memory_endpoint_http_status':status,'pending_notice_cleared_after_recovery':True},ensure_ascii=False,indent=2))
 b.close()
