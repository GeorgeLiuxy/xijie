(()=>{
const $=s=>document.querySelector(s)
const e=s=>String(s??'').replace(/[&<>"']/g,t=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[t]))
const icon=(n,s=18)=>{if(!ICONS[n]) console.warn('Missing icon '+n);return `<svg class="ico" width="${s}" height="${s}" fill="currentColor" viewBox="0 0 256 256" aria-hidden="true">${ICONS[n]||ICONS.Circle}</svg>`}
const asset=n=>ASSETS[n]
const sections=[
 {label:'运营概览',items:[
  ['overview','今日概览','SquaresFour','首页 工作台 待办 操作日志'],
  ['analytics','数据分析','ChartBar','趋势 报表 导出 收入 留存 明细 CSV']
 ]},
 {label:'用户管理',items:[['users','用户管理','UsersThree','账号 查询 用户详情']]},
 {label:'彼岸世界',items:[['worlds','彼岸世界','Planet','主题包 全景 热点 昼夜 草稿 回退']]},
 {label:'AI 管理',items:[['ai','AI 服务','Sparkle','预算 模型 成本 用量']]},
 {label:'交易管理',items:[['orders','订单与退款','Receipt','支付 发货 复核 交易异常']]},
 {label:'系统管理',items:[
  ['settings','系统设置','GearSix','权限 成员 角色 偏好 操作日志 隐私'],
  ['review','内容审核','ShieldCheck','图片 审核证据'],
  ['campaigns','运营配置','Megaphone','活动 发布'],
  ['versions','客户端与版本','Devices','版本管理 灰度 发布 平台 苹果 iOS iPhone iPad Android 安卓 微信 小程序 鸿蒙 HarmonyOS Web 渠道 设备'],
  ['health','系统监控','Pulse','服务状态 健康 预警']
 ]}
]
const nav=sections.flatMap(g=>g.items),pages={},actions={}
const sectionOf=id=>sections.find(g=>g.items.some(item=>item[0]===id))
const logs=[
 ['更新潮汐回廊草稿','林屿 · 彼岸世界','15:42','Planet'],
 ['完成图片审核','许言 · 内容审核','14:28','ShieldCheck'],
 ['调整 AI 每日预算','林屿 · AI 服务','13:56','Sparkle'],
 ['提交冬日来信活动','唐宁 · 运营配置','11:30','Megaphone']]
let page='overview',range=7,metric=0,collapsed=false,prev=null,saveOK=true
const storage='elynear.console.prototype.v1'
let state={ops:{},worlds:{},tools:{},records:[],prefs:{},...(()=>{try{return JSON.parse(localStorage.getItem(storage))||{}}catch{return {}}})()}
function save(){try{localStorage.setItem(storage,JSON.stringify(state))}catch{saveOK=false}}
function log(title,detail){state.records.unshift([title,detail,new Date().toTimeString().slice(0,5),'CheckCircle']);state.records=state.records.slice(0,100);save()}
function toast(msg){const t=$('#toasts');t.innerHTML=icon('CheckCircle',19)+'<span>'+e(msg)+'</span>';t.classList.add('on');clearTimeout(t.timer);t.timer=setTimeout(()=>t.classList.remove('on'),2650)}
function close(){document.body.classList.remove('modal-open');$('#layer').replaceChildren();$('#root').inert=false;if(prev?.isConnected)prev.focus({preventScroll:true});prev=null}
function open(title,body,footer=''){
 if(!$('#layer').children.length)prev=document.activeElement
 $('#root').inert=true;document.body.classList.add('modal-open')
 $('#layer').innerHTML=`<div class="shade" data-action="close"></div><aside class="drawer" role="dialog" aria-modal="true" aria-label="${e(title)}"><header class="drawer-head"><h2>${e(title)}</h2><button class="iconbtn" aria-label="关闭" data-action="close">${icon('X',19)}</button></header><div class="drawer-body">${body}</div>${footer?'<footer class="drawer-foot">'+footer+'</footer>':''}</aside>`
 $('.drawer-head button').focus({preventScroll:true})
}
function go(id,push=true){
 if(!sectionOf(id)||!pages[id])return
 close()
 document.body.classList.remove('showmenu')
 if(push&&page!==id)history.pushState(null,'','#'+id)
 page=id
 render()
 window.scrollTo(0,0)
}
const C=window.C={pages,actions,icon,asset,open,close,toast,render,go,save,log,state,start}
const counts=()=>({...C.opsCounts?.(),...C.toolCounts?.()})
const total=()=>Object.values(counts()).reduce((n,v)=>n+v,0)
const art=`<div class="sideart" aria-hidden="true"><svg viewBox="0 0 215 185" preserveAspectRatio="none"><defs>
<linearGradient id="ridge" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#fedfc8"/><stop offset=".48" stop-color="#e3d8fa"/><stop offset="1" stop-color="#d4e5ff"/></linearGradient>
<linearGradient id="hill"><stop stop-color="#c5cbf8"/><stop offset="1" stop-color="#b3d2ff"/></linearGradient>
<radialGradient id="orb" cx=".33" cy=".2" r=".8"><stop stop-color="#fff6dd"/><stop offset=".5" stop-color="#ffcfb5"/><stop offset="1" stop-color="#e6ccf0"/></radialGradient></defs>
<circle cx="159" cy="69" r="26" fill="url(#orb)"/><g fill="none" stroke-width=".8" stroke="#d7d7f4"><path d="M-12 83Q146 128 230 8"/><path d="M-20 29Q156 18 232 128"/></g>
<ellipse cx="159" cy="69" rx="48" ry="9" stroke="white" fill="none" transform="rotate(-23 159 69)"/>
<g fill="#aea5ee"><path d="m70 44 2 6 6 2-6 2-2 6-2-6-6-2 6-2z"/><circle cx="34" cy="78" r="2"/><circle cx="185" cy="26" r="2"/></g>
<path d="M0 77Q41 78 70 108T215 79V185H0Z" fill="url(#ridge)"/><path d="M0 114Q57 66 126 110T215 91V185H0Z" fill="url(#hill)" opacity=".5"/><path d="M0 91Q75 145 124 119T215 112V185H0Z" fill="#e2e6fe"/></svg></div>`
function badge(n){return n?`<b class="navcount" aria-label="${n} 项待办">${n}</b>`:''}
function side(current){
 const pending=counts()
 const buttons=sections.map(group=>{
  const [[id,,ic]]=group.items
  const n=group.items.reduce((sum,[key])=>sum+(pending[key]||0),0)
  return `<button data-action="go" data-id="${id}" title="${group.label}" aria-label="${group.label}" class="navitem ${group===current?'active':''}" ${group===current?'aria-current="page"':''}>${icon(ic,20)}<span>${group.label}</span>${badge(n)}</button>`
 }).join('')
 return `<nav class="sidenav" aria-label="运营导航"><button class="brand" data-action="go" data-id="overview"><img src="${asset('logo')}" alt="西界"><span><strong>Elynear</strong><small>CONSOLE</small></span></button><div class="navinner">${buttons}</div>${art}<button class="sys" data-action="go" data-id="health" title="系统监控" aria-label="系统监控"><span><i class="liveDot"></i><span>服务运行正常</span></span>${icon('CaretRight',14)}</button></nav><button class="sidemask" data-action="collapse" aria-label="关闭导航"></button>`
}
function tabs(group){
 if(group.items.length===1)return ''
 const pending=counts()
 return `<nav class="subnav ${group.items.length>2?'wide':''}" aria-label="${group.label}">${group.items.map(([id,title])=>
  `<button data-action="go" data-id="${id}" data-name="${title}" class="${id===page?'active':''}" ${id===page?'aria-current="page"':''}>${title}${badge(pending[id])}</button>`
 ).join('')}</nav>`
}
function render(){
 const group=sectionOf(page)
 const [,label]=nav.find(x=>x[0]===page)
 document.title=label+' · Elynear Console'
 document.body.classList.toggle('nomotion',state.prefs.motion===false)
 const home=page==='overview'||page==='analytics'
 const scroll=$('.navinner')?.scrollTop||0
 $('#root').innerHTML=side(group)+`<div class="bodymain"><header class="top"><div class="crumbs"><button class="iconbtn" title="切换导航" aria-label="切换导航" data-action="collapse">${icon('SidebarSimple',21)}</button><em></em>${group.items.length===1?`<span>西界运营中心</span>${icon('CaretRight',13)}<b>${label}</b>`:''}</div>${tabs(group)}
 <div class="toptools"><button class="sbtn" data-action="search" aria-label="搜索功能">${icon('MagnifyingGlass',17)}<span>搜索功能</span><kbd>Ctrl K</kbd></button><button class="iconbtn" data-action="notices" aria-label="待办通知">${icon('Bell',21)}${total()&&state.prefs.news!==false?'<i class="notify"></i>':''}</button><i class="sep"></i><button class="profile" data-action="profile"><span class="avatar">林</span><span>林屿</span>${icon('CaretDown',13)}</button></div></header>
 <main class="workspace"><section class="lead"><div class="row"><h1>${page==='versions'?label:group.label}</h1><button class="dataflag" data-action="about">示例数据</button></div>${home?`<div class="h-actions"><button class="btn" data-action="range">${icon('CalendarBlank',17)}<span>近 ${range} 天</span>${icon('CaretDown',13)}</button><button class="btn primary" data-action="export">${icon('DownloadSimple',17)}导出报表</button></div>`:''}</section><div id="work">${pages[page]()}</div><footer class="footline"><span>Elynear Console · ${saveOK?'原型数据仅保存在本机':'当前仅在此会话保存'}</span><button data-action="about">原型说明</button></footer></main></div>`
 $('.navinner').scrollTop=scroll
}
const labels=['活跃用户','新增用户','支付收入','AI 成本']
const tones=['#7161ed','#259fda','#ff8668','#23b198']
const specs=[['UsersThree','12,846','18.6'],['UserPlus','1,284','12.4'],['Wallet','¥8,652','9.8'],['Cpu','¥326.40','6.2']]
const points=[
 [36,39,34,51,45,48,65,55,60,54,61,80,73,92],
 [24,29,47,36,42,35,44,62,49,52,72,61,65,84],
 [32,38,33,48,32,34,50,63,51,65,54,61,84,92],
 [59,53,63,45,55,66,53,60,46,52,36,39,23,33]]
function pathOf(list,w,h,top){
 const step=w/(list.length-1), y=n=>+(h-h*n/top).toFixed(2)
 return list.map((n,i)=>i===0?'M0 '+y(n):'C'+((i-.61)*step).toFixed(1)+' '+y(list[i-1])+' '+((i-.39)*step).toFixed(1)+' '+y(n)+' '+(i*step).toFixed(1)+' '+y(n)).join(' ')
}
function series(i){
 const base=[{a:[8350,10760,9610,14420,12830,10831,12846],b:[5380,7920,6770,9260,8560,10900,9950],max:20000},{a:[814,1130,870,940,1350,1142,1284],b:[617,780,694,1120,810,932,1142],max:1600},{a:[4289,6823,5940,7702,6260,7880,8652],b:[3650,5200,5980,4810,6170,6390,7880],max:10000},{a:[242,315,274,368,284,348,326.4],b:[202,290,250,310,328,277,348],max:400}][i]
 const extend=(l,k)=>Array.from({length:range-7},(_,n)=>Math.round(base.max*(.36+.09*Math.sin(n*1.63+k)+.05*Math.cos(n*3.81)+n*.008-k*.055))).concat(l)
 const date=index=>{const d=new Date(2026,11,10-range+index);return (d.getMonth()+1)+'/'+String(d.getDate()).padStart(2,'0')}
 return {a:extend(base.a,0),b:extend(base.b,1),top:base.max,date}
}
const fmt=(n,i)=>((i>1?'¥':'')+n.toLocaleString('en-US',{minimumFractionDigits:i===3?2:0,maximumFractionDigits:2}))
function kpis(){
 return `<section class="panel kpis">${specs.map(([ic,v,p],i)=>{
 const t=tones[i],line=pathOf(points[i],108,43,100)
 return `<button data-action="metric" data-id="${i}" class="kpi" style="--tone:${t};--wash:${t}18" title="查看${labels[i]}趋势"><span class="metrics-label"><span class="metric-square">${icon(ic,17)}</span>今日${labels[i]}</span><strong>${v}</strong><small>较昨日<span class="trend ${i===3?'down':''}">${icon(i===3?'ArrowDownRight':'ArrowUpRight',14)}${p}%</span></small>
 <svg class="spark" viewBox="0 0 108 43" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="spark${i}" x1="0%" y1="0%" x2="0%" y2="100%"><stop stop-color="${t}" stop-opacity=".22"/><stop offset="1" stop-color="${t}" stop-opacity=".01"/></linearGradient></defs><path d="${line}L108 43H0Z" fill="url(#spark${i})"/><path d="${line}" fill="none" stroke="${t}" stroke-width="2" stroke-linecap="round"/></svg></button>`}).join('')}</section>`
}
function marker(i){
 const {a,b,top,date}=series(metric),pct=100*i/(range-1)
 return `<span class="chartpin" style="left:${pct}%">${[a,b].map((ns,j)=>`<i class="cd" style="top:${(1-ns[i]/top)*100}%;--c:${j?'#55b6ed':'#7161ed'};--a:${j?'#55b6ed20':'#7161ed20'}"></i>`).join('')}</span><div class="charttip" style="${pct>=(innerWidth>1200?71:50)?'right:calc('+(100-pct)+'% + 14px)':'left:calc('+pct+'% + 14px)'}"><strong>${date(i).replace('/',' 月 ')} 日</strong>${[a,b].map((ns,j)=>`<div><i style="background:${j?'#55b6ed':'#7161ed'}"></i>${j?'上期':'本期'}<b>${fmt(ns[i],metric)}</b></div>`).join('')}</div>`
}
function chart(){
 const {a,b,top,date}=series(metric),line=pathOf(a,680,188,top),prior=pathOf(b,680,188,top)
 return `<section class="panel hbox"><div class="ptitle"><h2>${['活跃用户趋势','新增用户趋势','支付收入趋势','AI 成本趋势'][metric]}</h2><div class="filterset">${['活跃','新增','收入','成本'].map((s,i)=>`<button data-action="metric" data-id="${i}" class="${i===metric?'sel':''}">${s}</button>`).join('')}</div></div>
 <div class="legend"><span><i style="--t:#7161ed"></i>本期</span><span><i style="--t:#55b6ed"></i>上期</span><span style="margin-left:auto">${date(0)} – ${date(range-1)}</span></div>
 <div class="chart" role="group" tabindex="0" aria-label="使用左右方向键逐日查看趋势">${[4,3,2,1,0].map(i=>`<div class="guide"><span>${(top*i/4).toLocaleString('en-US')}</span></div>`).join('')}
 <div class="plot"><svg viewBox="0 0 680 188" preserveAspectRatio="none"><defs><linearGradient id="area" x1="0%" y1="0%" x2="0%" y2="100%"><stop stop-color="#8371ff" stop-opacity=".26"/><stop offset="1" stop-color="#8371ff" stop-opacity=".02"/></linearGradient></defs><path fill="url(#area)" d="${line}L680 188H0Z"/><path d="${prior}" fill="none" stroke="#5bbaf0" stroke-width="2.2" stroke-linecap="round" stroke-dasharray="5 5" vector-effect="non-scaling-stroke"/><path d="${line}" fill="none" stroke="#7060ee" stroke-width="3" stroke-linecap="round" vector-effect="non-scaling-stroke"/></svg><div class="pinset">${marker(Math.round((range-1)*.67))}</div></div>
 <div class="xticks">${Array.from({length:7},(_,j)=>'<span>'+date(Math.round(j*(range-1)/6))+'</span>').join('')}</div></div></section>`
}
const link=(s,fn)=>`<button class="nlink" data-action="${fn}">${s}${icon('CaretRight',14)}</button>`
function tasks(){
 const nums=counts()
 return [['review','内容审核','待审核的图片','Image','#ec7b51','#fff0e6'],['orders','订单复核','退款与发货异常','Receipt','#e96688','#ffedf2'],['campaigns','活动发布','待发布的活动','Megaphone','#8164e6','#f1edff'],['versions','版本确认','等待灰度发布','RocketLaunch','#498edd','#eaf4ff']].map(([id,name,sub,ic,c,bg])=>`<button class="task" data-action="task" data-id="${id}"><span class="taskicon" style="color:${c};background:${bg}">${icon(ic,21)}</span><span><span class="taskname">${name}</span><span class="taskdesc">${nums[id]?sub:'当前已处理完毕'}</span></span><span class="tasknum">${nums[id]||0}</span>${icon('CaretRight',15)}</button>`).join('')
}
function records(all=false){
 return `<div class="logs">${[...state.records,...logs].slice(0,all?104:4).map(([t,d,time,ic],i)=>`<div class="logrow"><span class="logline" style="background:${['#efedff','#e6f8f4','#ffefe9','#e8f2ff'][i%4]};color:${['#7a63e4','#28a691','#ef835d','#558de9'][i%4]}">${icon(ic,16)}</span><div class="logcopy"><b>${e(t)}</b><small>${e(d)}</small></div><time>${e(time)}</time></div>`).join('')}</div>`
}
function worlds(){
 return `<section class="panel hbox"><div class="ptitle"><h2>彼岸世界访问排行</h2>${link('管理世界','allworlds')}</div>
 <div class="worldgrid">${[['tide','day','4,286'],['isles','sunset','3,152'],['courtyard','day','2,816']].map(([id,period,n],i)=>`<button class="scene" data-action="world" data-id="${id}"><span class="scene-img"><img src="${asset(id+'-'+period)}" alt=""><em>0${i+1}</em></span><span class="scene-info">${e(C.worldName(id))}${icon('ArrowUpRight',15)}</span><span class="scene-desc">${icon('Eye',15)}${n} 次访问</span></button>`).join('')}</div></section>`
}
pages.overview=()=>`<div class="dash">${kpis()}<div class="duo">${chart()}<section class="panel hbox todo"><div class="ptitle"><h2>待处理事项<span class="badgenum">${total()}</span></h2>${link('查看全部','notices')}</div><div class="todo-list">${tasks()}</div></section></div><div class="duo">${worlds()}<section class="panel hbox"><div class="ptitle"><h2>最近操作</h2>${link('操作日志','records')}</div>${records()}</section></div>${C.clientSummary()}</div>`
pages.analytics=()=>`<div class="dash">${kpis()}<div class="duo">${chart()}<section class="panel hbox"><div class="ptitle"><h2>新用户转化</h2><span class="tag">近 ${range} 天</span></div><div class="funnel">${['完成注册','创建思念对象','首次发送消息','首次珍藏回忆'].map((x,i)=>`<div><div class="ptitle"><b>${x}</b><span>${Math.round([7012,5430,4230,2650][i]*range/7).toLocaleString()} · ${[100,77.4,60.3,37.8][i]}%</span></div><div class="fbar"><i style="width:${[100,77.4,60.3,37.8][i]}%"></i></div></div>`).join('')}</div></section></div>
 <section class="panel hbox"><div class="ptitle"><h2>每日经营明细</h2>${link('导出 CSV','export')}</div><div class="simpletable"><table><thead><tr><th>日期</th>${labels.map(l=>'<th>'+l+'</th>').join('')}</tr></thead><tbody>${daily().reverse().map(r=>'<tr>'+r.map(s=>'<td>'+s+'</td>').join('')+'</tr>').join('')}</tbody></table></div></section></div>`
function daily(){const vals=labels.map((_,i)=>series(i));return vals[0].a.map((_,j)=>[vals[0].date(j),...vals.map((s,i)=>fmt(s.a[j],i))])}
function exportData(){
 const csv='\ufeff'+[['日期',...labels],...daily()].map(row=>row.map(v=>'"'+v+'"').join(',')).join('\r\n')
 const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}))
 const a=document.createElement('a');a.href=url;a.download='西界运营示例数据-'+range+'天.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);toast('已导出 '+range+' 天的示例报表')
}
function option(id,title,desc,ic,fn='pref'){return `<button class="ins-row" data-action="${fn}" data-id="${id}"><i class="taskicon">${icon(ic,20)}</i><span><b>${title}</b><small>${desc}</small></span>${fn==='pref'?'<i class="sw '+(state.prefs[id]!==false?'yes':'')+'"></i>':icon('CaretRight',16)}</button>`}
const staff=[['林屿','运营负责人','全部业务概览、主题与活动发布'],['许言','内容审核员','仅限分配的审核证据'],['沈舟','财务复核员','查单、退款审批、对账'],['唐宁','运营专员','活动及主题草稿、数据分析']]
pages.settings=()=>`<div class="dash"><div class="duo"><section class="panel hbox"><div class="ptitle"><h2>成员与角色</h2><span class="tag">4 名成员</span></div>${staff.map(([s,r,desc],i)=>option(i,s+' · '+r,desc,'UserCircle','staff')).join('')}</section><section class="panel hbox"><h2>工作偏好</h2>${option('news','待办提醒','在顶部显示未处理标记','Bell')}${option('motion','界面动效','使用柔和的页面过渡','Wind')}${option('','操作日志','查看原型内的操作记录','ClockCounterClockwise','records')}${option('','恢复示例','清除本机的原型改动','ArrowCounterClockwise','reset')}</section></div><section class="panel hbox"><h2>安全与隐私</h2>${option('','隐私与账号注销','双语说明、公开联系方式和保留期限','ShieldCheck','policy')}${option('','访问边界','独立操作员、分权审批和最小可见范围','LockKey','about')}</section></div>`
function results(s=''){
 const normalize=value=>value.toLowerCase().replace(/\s+/g,'')
 const q=normalize(s)
 return nav.filter(([id,title,,keywords])=>[title,sectionOf(id).label,keywords].some(t=>normalize(t).includes(q)))
  .map(([id,title,ic])=>option(id,title,sectionOf(id).label,ic,'go')).join('')||'<p class="emptytext">没有匹配的功能，请尝试其他关键词。</p>'
}
Object.assign(actions,{
 go:b=>go(b.dataset.id),close,collapse(){if(matchMedia('(max-width:900px)').matches){document.body.classList.toggle('showmenu')}else{collapsed=!collapsed;document.body.classList.toggle('compact',collapsed)}},
 search(){open('搜索功能','<input class="field searchfield" type="search" autofocus placeholder="搜索功能，例如 退款、审核、预算"><div id="results">'+results()+'</div>');$('.searchfield').focus();$('.searchfield').oninput=ev=>$('#results').innerHTML=results(ev.target.value);$('.searchfield').onkeydown=ev=>{if(ev.key==='Enter')$('#results button')?.click()}},
 notices(){open('待处理事项 · '+total(),'<div class="todo-list">'+tasks()+'</div>')},
 allworlds:()=>go('worlds'),world:b=>C.worldDetail(b.dataset.id),task(b){const id=b.dataset.id;close();if(['orders','review'].includes(id))C.opsOpen(id);else go(id)},
 metric(b){metric=Number(b.dataset.id);render()},export:exportData,
 range(){open('报表时间范围','<p class="muteline">调整趋势图与导出范围。今日指标固定为 2026 年 12 月 9 日的示例快照。</p>'+[7,14,30].map(n=>option(n,'近 '+n+' 天',seriesFor(n)+' 至 12 月 9 日',range===n?'CheckCircle':'CalendarBlank','pickRange')).join(''))},
 pickRange(b){range=+b.dataset.id;close();render()},records(){open('操作日志','<p class="muteline">原型操作按发生顺序倒序排列，仅保存在当前浏览器。</p><div class="expanded">'+records(true)+'</div>')},
 profile(){open('个人工作区','<div class="identity"><span class="avatar">林</span><h2>林屿</h2><p>运营负责人 · 示例身份</p></div>'+option('settings','系统设置','成员角色、偏好与隐私','GearSix','go')+option('','操作日志','浏览本机模拟操作','ClockCounterClockwise','records')+option('','原型说明','数据与体验范围','Info','about'))},
 staff(b){let [name,role,scope]=staff[+b.dataset.id];open(name+' · '+role,'<div class="textblock"><h3>工作范围</h3><p>'+scope+'。</p><h3>数据边界</h3><p>私人聊天、回忆和未举报的照片默认不可见。财务操作需要独立复核，所有处置按角色记录。</p><h3>账号安全</h3><p>正式环境应使用个人身份及双重验证，此处展示角色设计。</p></div>')},
 policy(){open('隐私与账号注销','<div class="textblock"><span class="tag warn">待运营方确认</span><h3>公开资料</h3><p>核对实际运营主体、可用联系方式及中英文说明，确保未登录用户也能提交删除请求。</p><h3>处理期限</h3><p>明确账号信息、备份及交易凭证各自的删除或留存期限，核验申请人的身份后再执行。</p><h3>发布流程</h3><p>双语内容复核通过后，发布并独立检查两个公开页面。原型不会更新线上条款。</p></div>')},
 pref(b){let id=b.dataset.id;state.prefs[id]=state.prefs[id]===false;save();render()},
 reset(){open('恢复初始示例','<p class="muteline">将清除当前浏览器保存的原型草稿、审批进度、偏好和操作记录。不会影响线上服务。</p>','<button class="btn" data-action="close">取消</button><button class="btn danger" data-action="resetYes">确认恢复</button>')},
 resetYes(){try{localStorage.removeItem(storage)}catch{};location.reload()},
 about(){open('关于西界运营中心','<div class="identity"><img width="68" alt="" src="'+asset('logo')+'"><h2>Elynear Console</h2><p>交互原型 · 2026 年 12 月</p></div><div class="textblock"><h3>体验范围</h3><p>所有用户、订单、内容和统计均为示例。审核、发布、退款和服务配置只在本机模拟。请勿录入真实资料。</p><h3>快速探索</h3><p>从待办打开审核或订单复核，切换彼岸的昼夜预览，修改主题草稿后体验发布与回退。在最近操作中查看每一次记录。</p></div>', '<button class="btn" data-action="reset">恢复初始示例</button><button class="btn primary" data-action="close">知道了</button>')}
})
function seriesFor(n){let d=new Date(2026,11,10-n);return (d.getMonth()+1)+' 月 '+d.getDate()+' 日'}
function start(){
 function restore(){
  const id=location.hash.slice(1)
  const next=sectionOf(id)?id:'overview'
  if(id!==next)history.replaceState(null,'','#'+next)
  if(page!==next)go(next,false)
 }
 document.addEventListener('click',evt=>{const b=evt.target.closest('[data-action]');if(!b||b.disabled)return;const f=actions[b.dataset.action];if(f)f(b,evt)})
 document.addEventListener('pointermove',evt=>{const box=evt.target.closest('.chart');if(!box)return;let rect=box.querySelector('.plot').getBoundingClientRect();updatePin(Math.round((evt.clientX-rect.left)/rect.width*(range-1)))})
 document.addEventListener('keydown',evt=>{
 if((evt.ctrlKey||evt.metaKey)&&evt.key.toLowerCase()==='k'){evt.preventDefault();actions.search()}
 if(evt.key==='Escape'){if($('.drawer'))close();else document.body.classList.remove('showmenu')}
 if(evt.key==='Tab'&&$('.drawer')){const a=Array.from($('.drawer').querySelectorAll('button:not(:disabled),input:not(:disabled),select,textarea,[tabindex="0"]')).filter(b=>b.offsetParent);if(!a.length)return;let i=a.indexOf(document.activeElement);if(i===a.length-1&&!evt.shiftKey||i===0&&evt.shiftKey){evt.preventDefault();a[evt.shiftKey?a.length-1:0].focus()}}
 if(evt.target.closest('.chart')&&['ArrowRight','ArrowLeft'].includes(evt.key)){evt.preventDefault();updatePin(+($('.pinset').dataset.i??Math.round((range-1)*.67))+(evt.key==='ArrowRight'?1:-1))}
 })
 window.addEventListener('popstate',restore)
 window.addEventListener('hashchange',restore)
 restore()
 if(!$('.sidenav'))render()
}
function updatePin(n){let p=$('.pinset');if(!p)return;let i=Math.min(range-1,Math.max(0,n));if(p.dataset.i!==String(i)){p.dataset.i=i;p.innerHTML=marker(i)}}
})();
