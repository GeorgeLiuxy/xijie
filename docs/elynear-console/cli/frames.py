from pathlib import Path
import json,sys
from playwright.sync_api import sync_playwright
dest=Path('../../.tmp/console-preview').resolve()
out=dest/'layers'
out.mkdir(exist_ok=True,parents=True)
extract="""()=>{
 const texts=[]
 const walk=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT)
 let t
 const groups=[...document.querySelectorAll('.panel')]
 while((t=walk.nextNode())){
  const el=t.parentElement
  if(!t.textContent.trim() || el.closest('script,style,textarea,input,select,svg,#toasts,[hidden],.shade')||!el.offsetWidth||!el.offsetHeight)continue
  if(document.querySelector('.drawer')&&!el.closest('.drawer'))continue
  const style=getComputedStyle(el)
  const range=new Range()
  const raw=t.textContent
  range.setStart(t,raw.length-raw.trimStart().length)
  range.setEnd(t,raw.trimEnd().length)
  const rects=[...range.getClientRects()].filter(a=>a.width>.5)
  if(rects.length!==1||style.visibility!=='visible'||style.display==='none'||style.opacity==='0'||style.textOverflow==='ellipsis'&&el.scrollWidth>el.offsetWidth+2)continue
  const rect=rects[0]
  if(rect.x<0||rect.width<1||rect.y<0||rect.right>innerWidth+1||rect.bottom>document.documentElement.scrollHeight+2)continue
  if(el.closest('.drawer')&&rect.bottom>innerHeight-76)continue
  const color=style.color.match(/[0-9.]+/g).map(Number)
  let group=el.closest('.sidenav')?'侧栏导航':el.closest('.top')?'顶栏':el.closest('.lead')?'页面标题':el.closest('.drawer')?'操作抽屉':el.closest('.panel')?'区域 '+(groups.indexOf(el.closest('.panel'))+1):'工作区'
  const family=style.fontFamily.includes('Georgia')?'Georgia':/[一-龥·，。￥]/.test(raw)?'Microsoft YaHei':'Segoe UI'
  texts.push({group,txt:raw.trim(),x:rect.x,y:rect.y,width:rect.width,height:rect.height,color,fontFamily:family,size:parseFloat(style.fontSize),weight:parseInt(style.fontWeight),spacing:parseFloat(style.letterSpacing)||0})
  const tx=document.createElement('span')
  tx.style.webkitTextFillColor='transparent'
  tx.style.textShadow='none'
  tx.style.display='contents'
  tx.className='fig-copy'
  t._tx=tx
 }
 const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT)
 const edited=[]
 while((t=walker.nextNode()))if(t._tx)edited.push(t)
 for(const node of edited){const span=node._tx;node.before(span);span.appendChild(node)}
 return texts
}"""
with sync_playwright() as p:
 b=p.chromium.launch(headless=True,args=['--enable-unsafe-swiftshader'])
 pg=b.new_page(viewport={'width':1440,'height':1020},device_scale_factor=1,locale='zh-CN',reduced_motion='reduce')
 pg.on('pageerror',lambda e:print(str(e)[:120]))
 pg.goto(Path('index.html').resolve().as_uri())
 idx=[]
 for i,id in enumerate(['overview','worlds','review','orders','users','analytics','ai','campaigns','versions','health','settings','worlds:woEdit','review:opsView','orders:opsView','ai:tlBudget','versions:clDetails','campaigns:tlView','campaigns:tlEdit']):
  pg.evaluate('(id)=>C.go(id)',id.split(':')[0])
  if ':' in id:pg.locator('[data-action="'+id.split(':')[1]+'"]').first.click()
  if id=='campaigns:tlView':pg.click('[data-action=tlPreviewClient][data-id=ios]')
  pg.wait_for_timeout(420 if 'worlds' in id else 110)
  name=pg.locator('.drawer h2' if ':' in id else 'h1').first.inner_text()
  if ':' not in id and pg.locator('.subnav .active').count():
   tab=pg.locator('.subnav .active').get_attribute('data-name')
   if name!=tab:name+=' · '+tab
  h=pg.evaluate('Math.max(innerHeight,document.documentElement.scrollHeight)')
  if ':' in id:h=1020
  suffix='-edit.png' if id=='campaigns:tlEdit' else '-drawer.png' if ':' in id else '.png'
  pg.screenshot(path=str(dest/(id.split(':')[0]+suffix)),full_page=':' not in id)
  if id=='campaigns:tlView':pg.locator('.drawer').screenshot(path=str(dest/'ios-preview.png'))
  txt=pg.evaluate(extract)
  pg.screenshot(path=str(out/(str(i)+'.png')),full_page=':' not in id)
  idx.append({'name':name,'width':1440,'height':h,'text':txt})
 (out/'layers.json').write_text(json.dumps(idx,ensure_ascii=False),encoding='utf8')
 print('Frames',len(idx),'Editable text',sum(len(screen['text']) for screen in idx))
 b.close()
