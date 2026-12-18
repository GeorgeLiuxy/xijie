/* Isolated interaction prototype. Contains synthetic identifiers only. */
;(() => {
  const C = window.C
  const I = (name, size = 17) => C.icon(name, size)
  const esc = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]))
  const users = [
    ['U10864','江予','中国香港','Apple','11.26','14:36','正常'],
    ['U10836','阿柚','新加坡','Google','11.25','14:21','正常'],
    ['U10652','Mira','加拿大','Google','11.20','13:58','正常'],
    ['U10592','白川','日本','手机号','11.18','13:46','正常'],
    ['U10426','叶声','中国台湾','Apple','11.12','11:32','注销审核中'],
    ['U10387','Yvonne','美国','Google','11.09','10:50','正常'],
    ['U10251','迟夏','中国香港','手机号','10.29','09:10','已限制'],
    ['U10134','阿澄','马来西亚','Google','10.23','08:35','正常']
  ].map(([id,name,region,provider,joined,time,status],i)=>({id,name,region,provider,joined,time,status,i}))
  const reviews = [
    ['MR-2081',0,'tide-sunset','共享相册','14:35','待审核'],
    ['MR-2080',2,'isles-day','公开动态','14:19','待审核'],
    ['MR-2079',3,'courtyard-day','共享相册','14:02','待审核'],
    ['MR-2078',1,'cabin-night','公开动态','13:51','待审核'],
    ['MR-2077',5,'tide-day','公开动态','13:26','待审核'],
    ['MR-2076',7,'isles-sunset','共享相册','13:14','待审核'],
    ['MR-2075',2,'courtyard-night','共享相册','12:45','已通过'],
    ['MR-2074',0,'cabin-day','公开动态','12:37','已通过']
  ].map(([id,i,image,type,time,status])=>({id,i,image,type,time,status}))
  const orders = [
    ['EL-68129',1,120,'9.99','14:32','退款待审批'],
    ['EL-68128',0,60,'4.99','14:12','发货异常'],
    ['EL-68127',5,30,'2.99','13:40','退款待审批'],
    ['EL-68126',3,120,'9.99','13:18','已发货'],
    ['EL-68125',2,60,'4.99','12:54','已发货'],
    ['EL-68124',7,30,'2.99','12:37','已退款'],
    ['EL-68123',0,120,'9.99','11:55','已发货'],
    ['EL-68122',1,60,'4.99','11:23','已发货']
  ].map(([id,i,qty,price,time,status])=>({id,i,qty,price,time,status}))
  const records = {users,review:reviews,orders}
  const local = () => (C.state.ops ||= {})
  const state = x => local()[x.id]?.status || x.status
  const pending = x => ['退款待审批','发货异常'].includes(state(x))
  C.opsCounts = () => ({
    review: reviews.filter(x=>state(x)==='待审核').length,
    orders: orders.filter(pending).length
  })
  const defaults = {users:'全部用户',review:'待审核',orders:'需复核'}
  const filter = {...defaults}
  const query = {users:'',review:'',orders:''}
  let role = 'support'
  const config = {
    users: {
      tabs: ['全部用户','正常','已限制','注销审核中'],
      search:'搜索昵称或用户 ID',
      cols: ['用户','地区','登录方式','注册日期','最近活跃','账号状态','操作'],
      note:'仅显示账号信息，私人对话与回忆不可查看'
    },
    review: {
      tabs: ['待审核','已通过','已驳回','全部'],
      search:'搜索审核编号或用户 ID',
      cols: ['送审图片','内容来源','提交账号','提交时间','状态','操作'],
      note:'仅展示本次送审的图片，不开放私人相册'
    },
    orders: {
      tabs: ['需复核','全部订单','已发货','退款相关'],
      search:'搜索订单号或用户 ID',
      cols: ['订单编号','用户 ID','商品','支付金额','下单时间','订单状态','操作'],
      note:'客服可提交重新核查，退款申请由财务审批'
    }
  }
  const inTab = (x,t) => t.startsWith('全部') || t===state(x) ||
    (t==='需复核' && pending(x)) ||
    (t==='退款相关' && state(x).includes('退款'))
  const badge = x => {
    const s = state(x)
    const cls=['正常','已通过','已发货'].includes(s) ? 'good' :
      ['已驳回','发货异常','已限制','退款已拒绝'].includes(s) ? 'bad' :
      ['待审核','退款待审批','注销审核中'].includes(s) ? 'warn' : ''
    return `<span class="tag ${cls}">${s}</span>`
  }
  const username = x => `<div class="ops-person"><span class="ops-avatar ops-a${x.i%5}">${x.name[0]}</span><div><strong>${x.name}</strong><small>${x.id}</small></div></div>`
  const cell = (html,cls='') => `<td class="${cls}">${html}</td>`
  const row = (p,x) => {
    let values
    const user = users[x.i]
    if (p==='users') values=[username(x),x.region,x.provider,`2026.${x.joined}`,`今天 ${x.time}`]
    if (p==='review') values=[`<div class="ops-photo"><img src="${C.asset(x.image)}" alt="送审风景缩略图"><b>${x.id}</b></div>`,x.type,user.id,`今天 ${x.time}`]
    if (p==='orders') values=[`<strong>${x.id}</strong><small>Google Play</small>`,user.id,`${x.qty} 邮资`,`<strong>$${x.price}</strong>`,`今天 ${x.time}`]
    const label = p==='review' && state(x)==='待审核' ? '审核' : p==='orders' && pending(x) ? '复核' : '详情'
    return `<tr data-action="opsView" data-id="${x.id}" data-page="${p}">${values.map(v=>cell(v)).join('')}${cell(badge(x))}${cell(`<button type="button" class="ops-link" data-action="opsView" data-id="${x.id}" data-page="${p}" aria-label="${label} ${x.id}">${label} ${I('CaretRight',13)}</button>`)}</tr>`
  }
  const list = p => {
    const q = query[p].trim().toLowerCase()
    return records[p].filter(x=>inTab(x,filter[p]) &&
      [x.id,users[x.i].id,x.name,x.type,x.provider,x.region,state(x)].filter(Boolean).join(' ').toLowerCase().includes(q))
  }
  const rows = (p,items) => items.length ? items.map(x=>row(p,x)).join('') :
    `<tr><td colspan="${config[p].cols.length}"><div class="ops-empty">${I(query[p]?'MagnifyingGlass':'Check',25)}<strong>${query[p]?'没有找到匹配的记录':'当前队列没有记录'}</strong><button class="ops-link" data-action="opsReset" data-page="${p}">查看全部</button></div></td></tr>`
  const page = p => {
    const spec = config[p], items = list(p)
    return `<section class="panel ops-panel" data-ops="${p}">
      <div class="ops-bar">
        <div class="ops-tabs">${spec.tabs.map(t=>`<button type="button" class="ops-tab" aria-pressed="${filter[p]===t}" data-action="opsFilter" data-page="${p}" data-tab="${t}">${t}<span>${records[p].filter(x=>inTab(x,t)).length}</span></button>`).join('')}</div>
        <div class="ops-tools">
          <label class="ops-search">${I('MagnifyingGlass')}<input type="search" data-opssearch="${p}" aria-label="${spec.search}" autocomplete="off" placeholder="${spec.search}" value="${esc(query[p])}"></label>
          ${p==='orders'?`<label class="ops-role"><select class="field" aria-label="切换模拟操作角色" data-opsrole><option value="support" ${role==='support'?'selected':''}>客服视角</option><option value="finance" ${role==='finance'?'selected':''}>财务视角</option></select></label>`:''}
        </div>
      </div>
      <div class="ops-scroll"><table class="ops-table"><thead><tr>${spec.cols.map(t=>`<th scope="col">${t}</th>`).join('')}</tr></thead><tbody>${rows(p,items)}</tbody></table></div>
      <div class="ops-foot"><span>${I('ShieldCheck',16)}${spec.note}</span><span aria-live="polite" data-opstotal>共 ${items.length} 条</span></div>
    </section>`
  }
  for(const p of Object.keys(config)) C.pages[p]=()=>page(p)
  C.opsOpen = p => { filter[p]=defaults[p];query[p]='';C.go(p) }
  document.addEventListener('input',e=>{
    const p=e.target.dataset?.opssearch
    if(!p)return
    query[p]=e.target.value
    const wrap=e.target.closest('.ops-panel'), items=list(p)
    wrap.querySelector('tbody').innerHTML=rows(p,items)
    wrap.querySelector('[data-opstotal]').textContent=`共 ${items.length} 条`
  })
  document.addEventListener('change',e=>{
    if(e.target.matches('[data-opsrole]')){role=e.target.value;C.render()}
  })
  const find = (p,id) => records[p].find(x=>x.id===id)
  const kv = (label,value) => `<div><dt>${label}</dt><dd>${value}</dd></div>`
  const facts = pairs=>`<dl class="ops-kv">${pairs.map(([a,b])=>kv(a,b)).join('')}</dl>`
  const guide = (text,icon='ShieldCheck')=>`<div class="ops-guide">${I(icon,18)}<span>${text}</span></div>`
  const btn = (action,label,cls='',x=null,p='',decision='')=>`<button type="button" class="btn ${cls}" data-action="${action}" data-id="${x?.id||''}" data-page="${p}" data-decision="${decision}">${label}</button>`
  const close = () => btn('opsClose','关闭')
  const audit = x => {
    const a=local()[x.id]?.history||[]
    if (!a.length)return ''
    return `<section class="ops-audit"><h4>操作记录</h4>${a.map(y=>`<div>${I('Clock',16)}<div><b>${esc(y.result)} · ${esc(y.by)}</b><p>${esc(y.reason)} · ${esc(y.time)}</p></div></div>`).join('')}</section>`
  }
  const decisions = {
    restrict:{title:'限制账号',status:'已限制',page:'users',from:'正常',reasons:['异常访问行为','违规操作复核','用户申请保护'],desc:'账号将暂时无法登录。保留账号资料和交易记录，后续可以恢复。',danger:true},
    restore:{title:'恢复账号',status:'正常',page:'users',from:'已限制',reasons:['身份复核通过','申诉通过','风险已解除'],desc:'解除登录限制，保留历史处置记录。'},
    approve:{title:'通过审核',status:'已通过',page:'review',from:'待审核',reasons:['符合发布规范','授权材料已核实'],desc:'当前图片将移出待审核队列，其他图片不受影响。'},
    decline:{title:'驳回图片',status:'已驳回',page:'review',from:'待审核',reasons:['存在隐私风险','版权授权不明','不符合内容规范'],desc:'当前图片将停止展示，驳回原因会保存在审核记录中。',danger:true},
    refund:{title:'批准退款',status:'退款待执行',page:'orders',from:'退款待审批',role:'finance',reasons:['误购且邮资未使用','重复购买已核实'],desc:'审批通过后进入待执行队列。实际到账必须以 Google Play 的退款结果为准。'},
    refuse:{title:'拒绝退款',status:'退款已拒绝',page:'orders',from:'退款待审批',role:'finance',reasons:['不符合退款规则','申请信息与订单不符'],desc:'此申请将关闭，并解除原批次的邮资预留。',danger:true},
    recheck:{title:'重新核查',status:'核查中',page:'orders',from:'发货异常',role:'support',reasons:['已付款但未收到邮资','订单与入账记录不符'],desc:'提交查单请求，等待核查结果。不会直接补发邮资或改写付款状态。'}
  }
  const allowed=(p,x,d)=>d && d.page===p && state(x)===d.from && (!d.role||d.role===role)
  function details(p,x) {
    const s=state(x)
    const idlabel={users:'用户详情',review:'图片审核',orders:'订单详情'}[p]
    let content='',footer=close()
    const ask=(key,text,cls='primary')=>btn('opsAsk',text,cls,x,p,key)
    const person=users[x.i]
    const header=`<div class="ops-title"><strong>${x.id}</strong>${badge(x)}</div>`
    if(p==='users'){
      content=`<div class="ops-title ops-profile">${username(x)}${badge(x)}</div>`+
        facts([['所在地区',x.region],['登录方式',x.provider],['注册日期','2026.'+x.joined],['最近活跃','今天 '+x.time],['登录设备',x.provider==='Apple'?'iOS':'Android']])+
        guide(s==='注销审核中'?'用户已申请注销。需要在隐私专员核验身份后，按数据保留规则处理。':'私人对话、照片和回忆受保护。运营人员只能查看履行职责所需的账号信息。','LockKey')
      if(s==='正常')footer+=ask('restrict','限制登录','danger')
      if(s==='已限制')footer+=ask('restore','恢复登录')
    }
    if(p==='review'){
      content=header+`<div class="ops-evidence"><img src="${C.asset(x.image)}" alt="本次送审图片"></div>`+
        facts([['内容来源',x.type],['提交账号',person.id],['提交时间','今天 '+x.time],['审核范围','单张图片']])+
        guide('仅供本次审核使用。请核对隐私、版权与内容安全，不要转存或分享送审图片。')
      if(s==='待审核')footer=ask('decline','驳回','danger')+ask('approve','通过审核')
    }
    if(p==='orders'){
      const paidBack=s==='已退款', reserved=['退款待审批','退款待执行'].includes(s)
      content=header+`<div class="ops-bill"><span>订单金额 · USD</span><b>$${x.price}</b><span>Google Play · ${x.qty} 邮资</span></div>`+
        facts([['用户 ID',person.id],['商店单号','GPA-•••••-'+x.id.slice(-5)],['下单时间','今天 '+x.time],['入账状态',paidBack?'已冲正':['发货异常','核查中'].includes(s)?'未确认':'已入账'],['预留邮资',reserved?x.qty+' 邮资':'无'],['当前视角',role==='finance'?'财务 · 退款审批':'客服 · 订单核查']])
      if(s==='退款待审批'){
        content+=guide('用户反馈误购，本批次邮资未使用。'+(role==='finance'?'请核对付款金额和预留数量后审批。':'需由财务审批。可切换到财务视角预览审批流程。'),'Info')
        footer=role==='finance'?ask('refuse','拒绝退款','danger')+ask('refund','批准退款'):close()+btn('opsRole','切换财务视角','primary',x,p,'finance')
      }else if(s==='发货异常'){
        content+=guide('付款已确认，尚未找到对应入账流水。请由客服提交重新核查。','Info')
        footer+=role==='support'?ask('recheck','重新核查'):btn('opsRole','切换客服视角','primary',x,p,'support')
      }else if (s==='退款待执行')content+=guide('已完成模拟审批，等待平台结果。在确认退款成功前，预留邮资不会释放。')
      else if(s==='核查中') content+=guide('已提交模拟核查，等待渠道结果。无需重复提交。')
    }
    C.open(idlabel,`<div class="ops-detail">${content}${audit(x)}</div>`,footer)
  }
  C.actions.opsClose=()=>C.close()
  C.actions.opsFilter=b=>{const {page,tab}=b.dataset;filter[page]=tab;query[page]='';C.render()}
  C.actions.opsReset=b=>{const p=b.dataset.page;filter[p]=config[p].tabs.find(s=>s.startsWith('全部'));query[p]='';C.render()}
  C.actions.opsView=b=>{const {page,id}=b.dataset;details(page,find(page,id))}
  C.actions.opsRole=b=>{
    const {page,id,decision}=b.dataset
    role=decision
    C.render()
    details(page,find(page,id))
  }
  C.actions.opsAsk=b=>{
    const {page:p,id,decision}=b.dataset,x=find(p,id),d=decisions[decision]
    if(!allowed(p,x,d)){C.toast('当前状态已变更，请刷新记录');C.close();return}
    const prompt=`<div class="ops-detail">
      <div class="ops-confirm"><span>${p==='orders'?'订单编号':p==='users'?'用户 ID':'审核编号'}</span><strong>${id}</strong></div>
      ${decision==='refund'?`<div class="ops-confirm"><span>退款金额</span><strong>$${x.price} USD</strong></div>`:''}
      <p class="ops-explain">${d.desc}</p>
      <label class="ops-reason">处理原因<select class="field" id="opsReason"><option value="">请选择原因</option>${d.reasons.map(s=>`<option>${s}</option>`).join('')}</select></label>
      ${guide('原型演示仅更新本机示例记录，操作会记入日志。','Info')}
    </div>`
    const footer=btn('opsView','返回','',x,p)+btn('opsConfirm','确认'+d.title,d.danger?'danger':'primary',x,p,decision)
    C.open('确认'+d.title,prompt,footer)
  }
  C.actions.opsConfirm=b=>{
    const {page:p,id,decision}=b.dataset,x=find(p,id),d=decisions[decision]
    const select=document.getElementById('opsReason')
    if(!allowed(p,x,d)){C.toast('当前记录已处理，请返回列表');C.close();C.render();return}
    if(!select||!d.reasons.includes(select.value)){select?.focus();C.toast('请先选择处理原因');return}
    const by=d.role==='finance'?'财务':d.role==='support'?'客服':p==='users'?'账号管理员':'内容审核员'
    const history=local()[id]?.history || []
    const time=new Date().toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false})
    local()[id]={status:d.status,history:[{result:d.title,reason:select.value,by,time},...history]}
    C.log(d.title,`${id} · ${by} · ${select.value}`)
    C.save()
    C.close()
    C.render()
    C.toast(`${id} · ${d.status}`)
  }
})()
