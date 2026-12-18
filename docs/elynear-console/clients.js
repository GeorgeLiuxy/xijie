// Display fixtures only. No client, device or store is contacted by this prototype.
;(() => {
  const C = window.C
  const slots = ['首页推荐', '彼岸精选']
  const clients = C.clients = [
    {id:'android', label:'Android', icon:'AndroidLogo', tone:'#118f76', channel:'Google Play',
     version:'1.2.2', build:'122',
     active:8152, placements:slots, format:'手机 · 平板', theme:true,
     billing:'Google Play 购买流程待实单验收', notice:'原生安装包和网页资源可分别更新。投放时还需确认实际加载的页面支持展示位。'},
    {id:'ios', label:'iOS', icon:'AppleLogo', tone:'#6756d9', channel:'App Store',
     version:'1.2.1', build:'121', active:4300, placements:slots, format:'iPhone · iPad', theme:true,
     billing:'可查单 · 未接入 Apple 内购', notice:'iPhone 与 iPad 共用内容，分别检查安全区域和宽屏布局。版本分发与 Android 分开记录。'},
    {id:'web', label:'Web', icon:'GlobeSimple', tone:'#3289cd', channel:'浏览器',
     version:'2026.12.09', active:1328, placements:slots, format:'移动端 · 桌面端', theme:true,
     billing:'不使用原生购买入口', notice:'以站点实际加载的前端版本判断支持范围。历史标签页刷新前可能仍使用旧资源。'},
    {id:'mini', label:'小程序', icon:'WechatLogo', tone:'#249963', channel:'微信 · 手记',
     version:'未上报', active:null, placements:[], format:'手记入口', theme:false,
     billing:'无购买入口', notice:'当前为独立的手记体验，未提供首页推荐、彼岸精选和主题包展示位。'},
    {id:'harmony', label:'HarmonyOS', icon:'CirclesFour', tone:'#8287a3', channel:'待接入',
     version:'未接入', active:null, placements:[], format:'待接入', theme:false,
     billing:'待接入', notice:'项目目前仅预留目录。接入客户端、完成能力上报和验收前，不参与活动投放。'}
  ]
  const shown=clients.filter(c=>c.active!==null)
  const all=shown.reduce((n,c)=>n+c.active,0)
  const fmt=n=>n.toLocaleString('en-US')
  const share=c=>(100*c.active/all).toFixed(1)+'%'
  const icon=c=>`<i class="cl-icon" style="--cl:${c.tone}">${C.icon(c.icon,21)}</i>`
  const bar=()=>`<div class="cl-bar" aria-hidden="true">${shown.map(c=>`<i style="flex:${c.active};background:${c.tone}"></i>`).join('')}</div>`
  C.clientSummary=()=>`<section class="panel hbox cl-summary">
    <div class="ptitle"><h2>客户端分布</h2><button class="nlink" data-action="go" data-id="versions">客户端与版本 ${C.icon('CaretRight',14)}</button></div>
    ${bar()}<div class="cl-key">${shown.map(c=>`<button data-action="clDetails" data-id="${c.id}"><i style="background:${c.tone}"></i>${c.label} <b>${share(c)}</b></button>`).join('')}<span>今日活跃设备 · ${fmt(all)} 台</span></div>
  </section>`
  const checks=['活动展示位','首页推荐','彼岸精选','彼岸主题包']
  let check=0
  const capability=c=>{
    if(!check)return c.placements.length?c.placements.join(' · '):c.id==='mini'?'仅手记':'待接入'
    if(check===3)return c.theme?'共用主题包':c.id==='mini'?'无彼岸入口':'待接入'
    return c.placements.includes(checks[check])?'可预览':c.id==='mini'?'无该展示位':'待接入'
  }
  C.clientTable=()=>`<section class="panel tl-spaced cl-panel">
    <div class="tl-bar tl-wrap"><h2>客户端分布</h2><label class="cl-check">查看能力<select class="field" data-cl-check>${checks.map((s,i)=>`<option value="${i}" ${i===check?'selected':''}>${s}</option>`).join('')}</select></label></div>
    <div class="cl-total"><strong>${fmt(all)}</strong> 今日活跃设备 <span>仅统计有上报的客户端</span></div>
    ${bar()}
    <div class="cl-grid cl-head"><span>客户端 / 渠道</span><span>主版本</span><span>今日活跃</span><span>设备占比</span><span>${checks[check]}</span><span></span></div>
    ${clients.map(c=>`<button class="cl-grid cl-line" data-action="clDetails" data-id="${c.id}" aria-label="查看 ${c.label} 客户端详情">
      <span class="cl-platform">${icon(c)}<span><strong>${c.label}</strong><small>${c.channel}</small></span></span>
      <span class="cl-version">${c.version}${c.build?`<small>Build ${c.build}</small>`:''}</span>
      <span class="cl-count">${c.active===null?'—':fmt(c.active)}</span>
      <span class="cl-share">${c.active===null?'—':share(c)}</span>
      <span class="cl-state ${c.placements.length?'':'cl-muted'}">${capability(c)}</span>
      ${C.icon('CaretRight',16)}</button>`).join('')}
  </section>`
  document.addEventListener('change',ev=>{
    if(!ev.target.matches('[data-cl-check]'))return
    check=Number(ev.target.value)
    C.render()
    document.querySelector('[data-cl-check]').focus({preventScroll:true})
  })
  C.actions.clDetails=b=>{
    const c=clients.find(x=>x.id===b.dataset.id)
    if(!c)return
    const row=(key,v)=>`<div class="tl-pair"><span>${key}</span><strong>${v}</strong></div>`
    C.open(c.label+' 客户端',`<div class="cl-detail">
      <div class="cl-platform">${icon(c)}<span><strong>${c.channel}</strong><small>${c.format}</small></span></div>
      <div class="tl-list">
      ${row('今日活跃设备',c.active===null?'暂无上报':fmt(c.active)+' 台 · '+share(c))}
      ${c.id==='web'?'':row(c.build?'安装包主版本':'客户端版本',c.version+(c.build?' · Build '+c.build:''))}
      ${c.theme?row('网页版本','2026.12.09')+row('主题内容版本','内置版 · builtin'):''}
      ${c.id==='android'?row('1.3.0 计划分发', (C.state.tools.rollout||0)+'%'):''}
      ${row('推荐内容',c.placements.join('、')||'不可投放')}
      ${row('彼岸主题',c.theme?'共用主题包 · 需配置主题源':'无可用入口')}
      ${row('支付',c.billing)}
      </div>
      <p>${c.notice}</p>
      <p class="tl-note">${C.icon('Info',17)}当前为方案预览。设备数、版本和展示位均为示例，未连接商店或设备上报。</p>
    </div>`,`<button class="btn" data-action="close">关闭</button>${c.placements.length?`<button class="btn primary" data-action="clCampaign" data-id="${c.id}">为 ${c.label} 新建活动</button>`:''}`)
  }
  C.actions.clCampaign=b=>{
    const client=b.dataset.id
    if(!clients.some(c=>c.id===client&&c.placements.length))return
    C.go('campaigns')
    C.actions.tlEdit({dataset:{id:'',client}})
  }
})()
