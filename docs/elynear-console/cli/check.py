from playwright.sync_api import sync_playwright
from pathlib import Path
import sys
sys.stdout.reconfigure(encoding="utf-8")
with sync_playwright() as w:
 b=w.chromium.launch(args=['--enable-unsafe-swiftshader'])
 p=b.new_page(viewport={'width':1440,'height':990},reduced_motion='reduce')
 p.set_default_timeout(3400)
 errors=[]
 p.on('pageerror',lambda e:errors.append(str(e)))
 p.on('console',lambda m: errors.append(m.text[:95]) if m.type=='error' or 'Missing icon' in m.text else None)
 url=Path('index.html').resolve().as_uri()
 groups={'overview':['overview','analytics'],'users':[],'worlds':[],'ai':[],'orders':[],
         'settings':['settings','review','campaigns','versions','health']}
 routes={id:main for main,tabs in groups.items() for id in tabs or [main]}
 def c(sel):p.locator(sel).first.click()
 def a(x):c('[data-action="'+x+'"]')
 def to(id):p.evaluate("i=>C.go(i)",id)
 def ids(sel):return p.locator(sel).evaluate_all('els=>els.map(e=>e.dataset.id)')
 def check_page(id):
  main=routes[id]
  p.wait_for_url(url+'#'+id)
  for sel,selected in [('.navitem',main),('.subnav [data-id]',id if groups[main] else None)]:
   if selected:p.locator(f'{sel}.active[aria-current="page"][data-id="{selected}"]').wait_for(state='attached')
   assert ids(sel+'.active')==([selected] if selected else []),id
  assert ids('.navitem')==list(groups) and ids('.subnav [data-id]')==groups[main],id
 for size in [1440,1150,810,390]:
  p.set_viewport_size({'width':size,'height':960})
  for id in routes:
   p.goto(url+'#'+id);check_page(id)
   v=p.evaluate("""()=>[document.documentElement.scrollWidth,[...document.querySelectorAll('[data-action]')].filter(e=>!C.actions[e.dataset.action]).map(e=>e.dataset.action)]""")
   assert v[0]<=size+1 and not v[1],('layout/action issue',size,id,v)
  print('11 pages',size)
 c('.crumbs [data-action=collapse]');assert p.locator('.sidemask').is_visible()
 p.keyboard.press('Escape');assert not p.locator('.sidemask').is_visible()
 c('.crumbs [data-action=collapse]');c('.navitem[data-id=overview]');check_page('overview')
 assert not p.locator('.sidemask').is_visible()
 c('.subnav [data-id=analytics]');check_page('analytics')
 p.go_back();check_page('overview')
 p.set_viewport_size({'width':1440,'height':990})
 for main in groups:
  c(f'.navitem[data-id="{main}"]');check_page(main)
 for id in groups['settings']:
  c(f'.subnav [data-id="{id}"]');check_page(id)
 for term,id in [('审核','review'),('退款','orders'),('监控','health'),('预算','ai'),('设置','settings'),('苹果','versions'),('Android','versions'),('版本管理','versions')]:
  a('search');p.fill('.searchfield',term);p.press('.searchfield','Enter');check_page(id)
 for width in [390,1440]:
  p.set_viewport_size({'width':width,'height':880})
  to('overview');c('.cl-summary [data-id=versions]')
  check_page('versions')
  assert ids('.cl-line')==['android','ios','web','mini','harmony']
  p.select_option('[data-cl-check]','3')
  assert p.locator('.cl-state').all_text_contents()==['共用主题包']*3+['无彼岸入口','待接入']
  for client in ['harmony','mini','android','web','ios']:
   c(f'.cl-line[data-id="{client}"]')
   assert p.locator('[data-action=clCampaign]').count()==int(client not in ['harmony','mini'])
   if client!='ios':c('.drawer-head [data-action=close]')
  a('clCampaign');check_page('campaigns')
  assert p.locator('#tl-targets :checked').evaluate_all('els=>els.map(e=>e.value)')==['ios']
  assert p.locator('#tl-targets :disabled').count()==2
  p.fill('#tl-name','跨端测试 '+str(width));p.fill('#tl-message','在这里听一场雨。')
  p.uncheck('#tl-targets [value=ios]');a('tlSaveCampaign')
  assert p.locator('#tl-name').input_value()=='跨端测试 '+str(width)
  p.check('#tl-targets [value=ios]');p.check('#tl-targets [value=web]')
  a('tlSaveCampaign')
  key=p.evaluate('C.state.tools.campaigns[0].id')
  p.reload();check_page('campaigns')
  assert p.evaluate('C.state.tools.campaigns[0].targets')==['ios','web']
  c(f'[data-action=tlView][data-id="{key}"]')
  assert ids('[data-action=tlPreviewClient]')==['ios','web']
  for client in ['ios','web']:
   c(f'[data-action=tlPreviewClient][data-id="{client}"]')
   assert p.locator('.tl-preview').count()==1
   c('[data-action=tlPreviewMode][data-id=legacy]')
   assert p.locator('.tl-hidden-preview').count() and not p.locator('.tl-preview').count()
   c('[data-action=tlPreviewMode][data-id=current]')
   assert p.locator('.drawer-body').evaluate('e=>e.scrollWidth<=e.clientWidth+1')
  a('tlRunCampaign')
  assert p.evaluate('C.state.tools.campaigns[0].status')==1
  assert not p.locator(f'[data-action=tlEdit][data-id="{key}"]').count()
  c(f'[data-action=tlView][data-id="{key}"]');a('tlRunCampaign')
  assert p.evaluate('C.state.tools.campaigns[0].status')==2
 print('Client targeting, draft persistence, old clients, publish and end passed')
 to('overview');a('range');c('[data-action="pickRange"][data-id="14"]')
 assert p.locator('.h-actions').inner_text().find('14')>=0
 with p.expect_download() as f:a('export')
 print('report',f.value.suggested_filename)
 c('[data-action="task"][data-id="review"]');a('opsView');c('[data-decision="approve"]');p.select_option('#opsReason',index=1);a('opsConfirm')
 assert p.evaluate('C.opsCounts().review')==5
 to('orders');p.select_option('[data-opsrole]','finance');c('[data-action=opsView][data-id=EL-68129]');c('[data-decision=refund]');p.select_option('#opsReason',index=1);a('opsConfirm')
 assert p.evaluate('C.opsCounts().orders')==2
 to('worlds');c('[data-action=woTime][data-id=night]');a('woEdit')
 p.fill('input[name=pitch]','86');assert not p.locator('#wo-form').evaluate('f=>f.checkValidity()')
 p.fill('input[name=pitch]','85');p.fill('input[name="title"]','新潮汐');a('woSave');a('woPublish');a('woApply')
 assert p.evaluate("C.worldName('tide')")=='新潮汐'
 c('[data-action=woPublish]');a('woApply');assert p.evaluate("C.worldName('tide')")=='潮汐回廊'
 to('ai');a('tlBudget');p.fill('#tl-budget','888');a('tlSaveBudget')
 to('overview');a('search');p.fill('.searchfield','系统设置');p.press('.searchfield','Enter')
 check_page('settings')
 p.reload();assert p.evaluate('C.opsCounts().review')==5
 print('records',p.evaluate('C.state.records.length'))
 a('reset');a('resetYes');p.wait_for_timeout(400)
 assert p.evaluate('C.opsCounts().review')==6
 print('errors',list(set(errors))[:8])
 assert not errors
 b.close()
