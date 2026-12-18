/* Local prototype. Interaction state is deliberately separate from all application services. */
;(() => {
  'use strict'
  const C = window.C
  const S = () => C.state.tools
  const action = C.actions
  const html = text => String(text).replace(/[&<>"']/g, k => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[k]))
  const button = (name, label, id = '', style = 'btn') =>
    `<button type="button" class="${style}" data-action="${name}" data-id="${html(id)}">${label}</button>`
  const tag = (name, tone = '') => `<span class="tag ${tone}">${name}</span>`
  const row = (name, value) => `<div class="tl-pair"><span>${name}</span><strong>${value}</strong></div>`
  const footer = (name, label, id = '', danger = false) =>
    button('tlCancel', '取消') + button(name, label, id, danger ? 'btn danger' : 'btn primary')
  const field = (label, content) => `<label class="tl-field"><span>${label}</span>${content}</label>`
  const note = s => `<div class="tl-note">${C.icon('Info', 17)}<span>${s}</span></div>`
  const finish = (title, detail) => {
    C.log(title, detail)
    C.save()
    C.close()
    C.render()
    C.toast(title)
  }
  const money = x => '¥' + Number(x).toLocaleString('en-US', { minimumFractionDigits:2, maximumFractionDigits:2 })
  const value = id => document.getElementById(id).value.trim()
  function checkForm() {
    const fields = [...document.querySelectorAll('.tl-form .field')]
    const bad = fields.find(x => !x.checkValidity() || !x.value.trim())
    if (!bad) return true
    bad.focus()
    bad.reportValidity()
    if (!bad.value.trim()) C.toast('请完整填写表单')
    return false
  }
  action.tlCancel = () => C.close()

  const scenes = { 'tide-sunset':'潮汐回廊', 'courtyard-day':'雨后的旧院', 'isles-night':'云上浮岛', 'cabin-sunset':'灯下 · 船舱' }
  const initialCampaigns = [
    {id:'a', name:'寄往冬日的第一封信', image:'cabin-sunset', type:'首页推荐', audience:'全体用户', status:0, message:'在灯下写一封信，把这一年想说的话，留给你想念的人。'},
    {id:'b', name:'一起等一场海上日落', image:'tide-sunset', type:'彼岸精选', audience:'新注册用户', status:0, message:'去潮汐回廊坐一会儿，看晚霞慢慢染红海面。'},
    {id:'c', name:'星光下的云上浮岛', image:'isles-night', type:'彼岸精选', audience:'全体用户', status:1, message:'入夜后，沿着星光漫步，看看云层另一侧的风景。'},
    {id:'d', name:'回到记忆里的旧院', image:'courtyard-day', type:'首页推荐', audience:'回访用户', status:1, message:'庭院里的雨停了，想念的人和事，还记得多少？'},
    {id:'e', name:'深秋回忆手记', image:'cabin-sunset', type:'首页推荐', audience:'全体用户', status:2, message:'一起写下秋日里最让你难忘的一件小事。'}
  ]
  const campaigns = () => S().campaigns || initialCampaigns
  const rollout = () => S().rollout || 0
  C.toolCounts = () => ({campaigns: campaigns().filter(x => !x.status).length, versions: rollout() === 0 ? 1 : 0})

  // Cost figures and capability controls share the same model.
  const features = [
    {name:'日常对话', kind:'文字回复', cost:171.36, count:'18,420', icon:'ChatCircleDots', color:'#7764e6'},
    {name:'记忆提取', kind:'自动整理', cost:65.28, count:'4,268', icon:'Notebook', color:'#61b6c9'},
    {name:'故事生成', kind:'长文本创作', cost:52.22, count:'1,094', icon:'Sparkle', color:'#f2a06d'},
    {name:'语音合成', kind:'语音朗读', cost:37.54, count:'806', icon:'Microphone', color:'#dc8bb5'}
  ]
  const daily = features.reduce((s, f) => s + f.cost, 0)
  const costs = [214.56, 265.04, 249.60, 297.21, 236.08, 302.56, daily]
  const budget = () => S().budget || 500
  const threshold = () => S().threshold || 80
  const off = i => (S().paused || []).includes(+i)
  C.pages.ai = () => {
    const share = daily * 100 / budget()
    const warn = share >= threshold()
    return `<div class="tl-stack"><div class="tl-duo">
      <section class="panel tl-spaced"><div class="tl-bar"><h3>AI 调用成本</h3><span class="tl-muted">12 月 3 日 – 12 月 9 日</span></div>
        <div class="tl-cost">${money(daily)} <span>今日累计</span></div>
        <div class="tl-columns">${costs.map((v,i) => `<button class="tl-col" data-action="tlDay" data-id="${i}" aria-label="12 月 ${i+3} 日，${money(v)}"><span style="height:${v/3.7}%"><b>${money(v)}</b></span><small>${i===6 ? '今天' : '12/'+(i+3)}</small></button>`).join('')}</div>
      </section>
      <section class="panel tl-spaced"><div class="tl-bar"><h3>每日预算</h3>${button('tlBudget',C.icon('SlidersHorizontal',16)+' 调整预算','','tl-link')}</div>
        <div class="tl-dial-wrap"><div class="tl-dial" style="--tl-used:${Math.min(share,100)}%;--tl-tint:${warn ? '#ef995e':'#7160df'}"><div><strong>${share.toFixed(1)}%</strong><span>${warn?'已触发预警':'已使用'}</span></div></div>
          <div>${row('预算',money(budget()))}${row(share>100?'超出':'剩余',money(Math.abs(budget()-daily)))}${row('预警线',threshold()+'%')}</div></div>
        <p class="tl-muted">每天 00:00（北京时间）重置，达到预警线时提醒管理员。</p>
      </section></div>
      <section class="panel tl-spaced"><div class="tl-bar"><h3>能力用量</h3><span class="tl-muted">今日共 24,588 次调用</span></div>
      <div class="tl-segments">${features.map(f=>`<i style="background:${f.color};flex:${f.cost}"></i>`).join('')}</div>
      <div class="tl-x"><table class="tl-table"><thead><tr><th>服务能力</th><th>调用次数</th><th>费用</th><th>费用占比</th><th>状态</th><th>操作</th></tr></thead><tbody>
      ${features.map((f,i)=>`<tr><td><div class="tl-cell"><i style="color:${f.color}">${C.icon(f.icon,20)}</i><b>${f.name}</b></div></td><td>${f.count}</td><td>${money(f.cost)}</td><td>${(f.cost/daily*100).toFixed(1)}%</td><td>${off(i)?tag('已暂停','warn'):tag('运行中','good')}</td><td>${button('tlFeature','管理',i,'tl-link')}</td></tr>`).join('')}
      </tbody></table></div></section></div>`
  }
  action.tlDay = b => {
    const i=+b.dataset.id, cost=costs[i]
    C.open('12 月 '+(3+i)+' 日 · 成本明细', `<div class="tl-cost">${money(cost)}</div><div class="tl-list">${features.map(f=>row(f.name,money(f.cost*cost/daily))).join('')}</div>`+note('按服务调用消耗统计，金额以人民币显示。'),button('tlCancel','关闭'))
  }
  action.tlBudget = () => C.open('调整每日预算', `<div class="tl-form">
    ${field('每日预算（元）',`<input class="field" type="number" required min="1" max="1000000" step="0.01" id="tl-budget" value="${budget()}">`)}
    ${field('预警百分比（%）',`<input class="field" type="number" required min="1" max="100" step="1" id="tl-warn" value="${threshold()}">`)}
    ${note('达到预警线后显示预算提示，已开启的服务会继续运行。')}</div>`,footer('tlSaveBudget','确认调整'))
  action.tlSaveBudget = () => {
    if(!checkForm()) return
    S().budget=+value('tl-budget')
    S().threshold=+value('tl-warn')
    finish('每日预算已更新', money(budget())+' · 预警线 '+threshold()+'%')
  }
  action.tlFeature = b => {
    const i=+b.dataset.id, f=features[i]
    C.open(f.name, `<div class="tl-list">${row('服务用途',f.kind)}${row('今日调用',f.count+' 次')}${row('今日费用',money(f.cost))}${row('当前状态',off(i)?'已暂停':'运行中')}</div>`+note(off(i)?'恢复后，新请求可以继续调用此能力。':'暂停后，此能力将不再接收新请求。正在处理的请求会继续执行。'), footer('tlToggle',off(i)?'确认恢复':'确认暂停',i,!off(i)))
  }
  action.tlToggle = b => {
    const i=+b.dataset.id, paused=new Set(S().paused || [])
    if(paused.has(i)) paused.delete(i)
    else paused.add(i)
    S().paused=[...paused]
    finish(features[i].name+(off(i)?'已暂停':'已恢复'),'AI 服务')
  }

  // Promotion slots only affect this prototype's local catalogue.
  let filter = -1
  const status = ['待发布','进行中','已结束']
  const find = id => campaigns().find(x=>x.id===id)
  function upsert(item) {
    S().campaigns = find(item.id) ? campaigns().map(x=>x.id===item.id?item:x) : [item,...campaigns()]
  }
  C.pages.campaigns = () => {
    const list = campaigns().filter(x=>filter===-1 || x.status===filter)
    return `<div class="tl-stack"><section class="panel tl-spaced">
      <div class="tl-bar tl-wrap"><div class="tl-tabs">${['全部',...status].map((s,i)=>button('tlFilter',s+' <span>'+(i?campaigns().filter(x=>x.status===i-1).length:campaigns().length)+'</span>',i-1,filter===i-1?'tl-tab active':'tl-tab')).join('')}</div>${button('tlEdit',C.icon('Plus',16)+' 新建活动','','btn primary')}</div>
      <div class="tl-x"><table class="tl-table tl-camp"><thead><tr><th>活动名称</th><th>展示位置 / 客户端</th><th>受众</th><th>状态</th><th>操作</th></tr></thead><tbody>
       ${list.map(x => `<tr><td><button class="tl-campaign" data-action="tlView" data-id="${html(x.id)}"><img src="${C.asset(x.image)}" alt=""><div><b>${html(x.name)}</b><small>${scenes[x.image]}</small></div></button></td><td>${html(x.type)}<small>${targetNames(x)}</small></td><td>${html(x.audience)}</td><td>${tag(status[x.status],['warn','good',''][x.status])}</td><td><div class="tl-end">${x.status===0?button('tlEdit','编辑',x.id,'tl-link tl-dim'):''}${button('tlView',['预览发布','查看详情','查看详情'][x.status],x.id,'tl-link')}</div></td></tr>`).join('')}
      </tbody></table></div>${list.length?'':'<p class="tl-empty">当前分类没有活动</p>'}
      </section></div>`
  }
  action.tlFilter = b => {filter=+b.dataset.id;C.render()}
  function options(dict,selected) {
    return Object.entries(dict).map(([id,label])=>`<option value="${id}" ${id===selected?'selected':''}>${label}</option>`).join('')
  }
  const targetsOf = x => x.targets === undefined ? ['android','ios'] : Array.isArray(x.targets) ? x.targets : []
  const clientOf = id => C.clients.find(c=>c.id===id)
  const targetNames = x => targetsOf(x).map(id=>html(clientOf(id)?.label || '未知客户端')).join(' · ') || '未选择'
  const validTargets = x => targetsOf(x).length>0 && targetsOf(x).every(id=>clientOf(id)?.placements.includes(x.type))
  const selectedTargets = () => [...document.querySelectorAll('#tl-targets input:checked')].map(input=>input.value)
  function targetChecks(type,selected) {
    return C.clients.map(c=>{
      const available = c.placements.includes(type)
      return `<label><input type="checkbox" name="tl-target" value="${html(c.id)}" ${!available?'disabled':selected.includes(c.id)?'checked':''}>${html(c.label)}${available?'':`<small>${c.placements.length?'不支持此位置':'未接入展示位'}</small>`}</label>`
    }).join('')
  }
  action.tlEdit = b => {
    const {id,client} = b.dataset
    const x = id ? find(id) : {}
    if (!x || (id && x.status !== 0)) return C.toast('只能编辑待发布的活动')
    const targets = !id && client ? [client] : targetsOf(x)
    const slot = x.type || clientOf(client)?.placements[0] || '首页推荐'
    C.open(x.id?'编辑活动':'新建活动', `<div class="tl-form tl-campaign-form">
      ${field('活动名称',`<input class="field" id="tl-name" maxlength="30" required placeholder="例如，去听一场冬雨" value="${html(x.name||'')}">`)}
      ${field('推荐语',`<textarea class="field" rows="3" id="tl-message" required maxlength="120" placeholder="写下用户会看到的介绍">${html(x.message||'')}</textarea>`)}
      ${field('主题场景',`<select class="field" id="tl-scene">${options(scenes,x.image)}</select>`)}
      <div class="tl-campaign-options">
        ${field('展示位置',`<select class="field" id="tl-slot">${options({'首页推荐':'首页推荐','彼岸精选':'彼岸精选'},slot)}</select>`)}
        ${field('可见范围',`<select class="field" id="tl-audience">${options({'全体用户':'全体用户','新注册用户':'新注册用户','回访用户':'回访用户'},x.audience)}</select>`)}
      </div>
      <fieldset class="tl-target-field"><legend>投放客户端</legend>
        <div id="tl-targets">${targetChecks(slot,targets)}</div>
        <p id="tl-target-note" aria-live="polite">${validTargets({type:slot,targets})?'旧版本缺少该展示位时将隐藏活动。':'部分客户端不可用，请重新确认投放范围。'}</p>
      </fieldset>
    </div>`,footer('tlSaveCampaign','保存为待发布',x.id || ''))
    document.getElementById('tl-slot').onchange=event=>{
      const targets = selectedTargets()
      document.getElementById('tl-targets').innerHTML = targetChecks(event.target.value,targets)
      document.getElementById('tl-target-note').textContent = selectedTargets().length===targets.length?'旧版本缺少该展示位时将隐藏活动。':'已取消不支持该位置的客户端，请确认投放范围。'
    }
    document.getElementById('tl-targets').onchange=()=>{
      document.getElementById('tl-target-note').textContent = selectedTargets().length?'旧版本缺少该展示位时将隐藏活动。':'请至少选择一个可用客户端。'
    }
  }
  action.tlSaveCampaign = b => {
    if (!checkForm()) return
    if (b.dataset.id && find(b.dataset.id)?.status!==0) return C.toast('活动状态已变更，请返回列表')
    const item = {id:b.dataset.id||String(Date.now()),name:value('tl-name'), message:value('tl-message'),type:value('tl-slot'),audience:value('tl-audience'),image:value('tl-scene'),targets:selectedTargets(),status:0}
    if (!validTargets(item)) {
      document.querySelector('#tl-targets input:enabled')?.focus()
      return C.toast('请至少选择一个可用客户端')
    }
    upsert(item)
    filter=0
    finish('活动已保存',item.name+' · '+targetNames(item))
  }
  function renderPreview() {
    const area = document.getElementById('tl-device-preview')
    const x = find(area.dataset.id)
    const c = clientOf(area.dataset.client)
    const legacy = area.dataset.mode==='legacy'
    document.querySelectorAll('.tl-client-picker button, .tl-mode-picker button').forEach(b=>{
      b.setAttribute('aria-pressed',String(b.dataset.id===area.dataset.client || b.dataset.id===area.dataset.mode))
    })
    const hidden = !c?.placements.includes(x.type) || legacy
    const chrome = c?.id==='web' ? '<i></i><i></i><i></i><small>西界</small>' :
      '<b>9:41</b><i></i><span>'+C.icon('WifiHigh',14)+C.icon('BatteryHigh',16)+'</span>'
    area.innerHTML = `<div class="tl-preview-caption">${html(c?.label||'未知客户端')} · ${legacy?'旧版':html(c?.version||'当前版')} · 模拟预览</div>`+
      (hidden?`<div class="tl-hidden-preview">${C.icon('EyeSlash',28)}<strong>此版本不展示活动</strong><span>缺少「${html(x.type)}」展示位，保留原页面布局。</span></div>`:
      `<div class="cl-mock"><div class="cl-chrome" aria-hidden="true">${chrome}</div><div class="cl-slot">${html(x.type)}</div>
        <div class="tl-preview"><img src="${C.asset(x.image)}" alt=""><div><strong>${html(x.name)}</strong><p>${html(x.message)}</p></div></div></div>`)
  }
  action.tlPreviewClient = b => {
    document.getElementById('tl-device-preview').dataset.client=b.dataset.id
    renderPreview()
  }
  action.tlPreviewMode = b => {
    document.getElementById('tl-device-preview').dataset.mode=b.dataset.id
    renderPreview()
  }
  action.tlView = b => {
    const x=find(b.dataset.id)
    if (!x) return
    const targets = targetsOf(x)
    const blocked = !x.status && !validTargets(x)
    C.open('活动预览',`<div class="tl-client-picker" role="group" aria-label="预览客户端">${targets.map(id=>{
      const c=clientOf(id)
      return c?button('tlPreviewClient',C.icon(c.icon,17)+html(c.label),c.id,'tl-tab'):''
    }).join('')}</div>
      <div class="tl-mode-picker" role="group" aria-label="客户端版本">${button('tlPreviewMode','当前版','current','tl-tab')+button('tlPreviewMode','不支持的旧版','legacy','tl-tab')}</div>
      <div id="tl-device-preview" data-mode="current" data-client="${html(targets[0]||'')}" data-id="${html(x.id)}" aria-live="polite"></div>
      <div class="tl-list">${row('投放客户端',targetNames(x))}${row('展示位置',html(x.type))}${row('可见范围',html(x.audience))}${row('主题场景',scenes[x.image])}${row('活动状态',status[x.status])}</div>
      ${blocked?note('投放范围已失效，请编辑活动，重新选择可用客户端。'):x.status<2?note(x.status?'结束后将从所有已选客户端移除活动，保留历史记录。':'发布至全部已选客户端。缺少展示位的旧版会隐藏活动，仅修改本地示例。'):''}`,
      x.status===2?button('tlCancel','关闭'):blocked?button('tlEdit','重新编辑',x.id,'btn primary'):footer('tlRunCampaign',x.status?'确认结束':'确认发布',x.id,!!x.status))
    renderPreview()
  }
  action.tlRunCampaign = b => {
    const x=find(b.dataset.id)
    if(!x || x.status>1) return
    if(!x.status && !validTargets(x)) return C.toast('投放范围已失效，请重新选择客户端')
    upsert({...x,targets:targetsOf(x),status:x.status+1})
    filter=-1
    finish(x.status?'活动已结束':'活动已发布',x.name+' · '+targetNames(x))
  }
  const stages=[0,10,30,100]
  const releaseLabel=()=>rollout()===0?'待确认':rollout()===100?'已全量发布':'灰度中'
  const history = [
    ['1.3.0','Android','2026.12.09','彼岸场景切换、夜间模式与图片加载优化。'],
    ['1.2.2','Android','2026.11.28','修复个别设备从后台返回时的白屏问题。'],
    ['1.2.1','iOS','2026.11.21','改善语音朗读与耳机切换时的音量体验。'],
    ['1.2.0','Android','2026.11.14','新增免登录体验与回忆草稿。']
  ]
  C.pages.versions = () => {
    const pc=rollout()
    return `<div class="tl-stack">
      ${C.clientTable()}
      <section class="panel tl-spaced">
        <div class="tl-bar"><div class="tl-cell"><i>${C.icon('AndroidLogo',21)}</i><h3>Android 1.3.0</h3>${tag(releaseLabel(),pc?'good':'warn')}</div><span class="tl-muted">Build 130</span></div>
        <p class="tl-sub">${history[0][3]}</p>
        <div class="tl-track" style="--tl-step:${stages.indexOf(pc)/3*100}%">${stages.map(v=>`<div class="${v<=pc?'done':''}"><i></i><b>${v? v+'%':'就绪'}</b><small>${['发布前检查','小范围验证','扩大灰度','全量发布'][stages.indexOf(v)]}</small></div>`).join('')}</div>
        <div class="tl-bar tl-wrap"><div class="tl-muted">当前覆盖 <b>${pc}%</b> 的 Android 用户</div><div class="tl-end">${pc?button('tlRoll','停止分发','stop'):''}${pc<100?button('tlRoll',pc?'扩大分发范围':'确认灰度发布','next','btn primary'):button('tlHistory','查看版本','0')}</div></div>
      </section>
      <section class="panel tl-spaced"><h3>版本记录</h3>
        <div class="tl-x"><table class="tl-table"><thead><tr><th>版本号</th><th>平台</th><th>创建日期</th><th>分发状态</th><th>操作</th></tr></thead><tbody>
        ${history.map(([name,platform,date],i)=>`<tr><td><b>v${name}</b></td><td>${platform}</td><td>${date}</td><td>${i===0?tag(releaseLabel(),pc?'good':'warn'):i===3||i===1&&pc===100?tag('已归档'):tag('分发中','good')}</td><td>${button('tlHistory','查看详情',i,'tl-link')}</td></tr>`).join('')}
        </tbody></table></div>
      </section></div>`
  }
  action.tlHistory = b => {
    const i=+b.dataset.id,[name,platform,date,desc]=history[i]
    C.open(platform+' '+name,`<p class="tl-sub">${desc}</p><div class="tl-list">${row('创建日期',date)}${row('平台',platform)}${row('目标分发比例',[rollout(),100-rollout(),100,0][i]+'%')}</div>`,button('tlCancel','关闭'))
  }
  action.tlRoll = b => {
    const stop=b.dataset.id==='stop'
    const target=stop?0:stages[stages.indexOf(rollout())+1]
    C.open(stop?'停止分发新版本':'确认分发范围',`<div class="tl-list">${row('目标版本','Android 1.3.0')}${row('当前分发比例',rollout()+'%')}${row('调整后比例',target+'%')}${row('旧版本保留比例',100-target+'%')}</div>`+note(stop?'新分发恢复至 1.2.2。已经安装新版本的设备不会降级。':'仅模拟渠道分发，真实应用商店及用户设备不会受到影响。'),footer('tlSetRoll',stop?'确认停止':'确认分发',target,stop))
  }
  action.tlSetRoll = b => {
    S().rollout=+b.dataset.id
    finish(rollout()?'分发比例已调整':'已停止新版本分发','Android 1.3.0 · '+rollout()+'%')
  }
  const services=[
    ['身份认证','Identity',32,3112],['人物档案','People',41,2628],['会话消息','Conversations',68,8914],
    ['记忆管理','Memories',56,2870],['社交动态','Social',46,1288],['媒体存储','Media',85,1960],['礼物与支付','Gifts',52,506]
  ]
  const maxLatency=()=>S().maxLatency||250
  const high=s=>s[2]>=maxLatency()
  const minute=i=>String(i).padStart(2,'0')
  C.pages.health = () => {
    const warnings=services.filter(high).length
    return `<div class="tl-stack">
      <section class="panel tl-spaced">
        <div class="tl-bar tl-wrap"><div class="tl-cell"><i class="${warnings?'tl-amber':'tl-green'}">${C.icon(warnings?'WarningCircle':'CheckCircle',24)}</i>
          <div><h3>${warnings?warnings+' 个服务延迟达到预警线':'全部服务运行正常'}</h3><small>新加坡 · 7 个服务在线</small></div>
        </div>${button('tlAlerts',C.icon('BellRinging',17)+' 告警设置')}</div>
        <div class="tl-x"><table class="tl-table tl-health"><thead><tr><th>服务</th><th>最近 24 小时</th><th>请求量</th><th>P95 延迟</th><th>状态</th><th>操作</th></tr></thead><tbody>
        ${services.map((s,i)=>`<tr><td><b>${s[0]}</b><small>${s[1]}</small></td><td><div class="tl-ticks" aria-label="24 小时持续在线">${Array.from({length:36},(_,j)=>`<i style="opacity:${(0.66+0.3*Math.abs(Math.sin(i+j*1.4))).toFixed(2)}"></i>`).join('')}</div></td>
          <td>${s[3].toLocaleString('en-US')}</td><td>${s[2]} ms</td><td>${high(s)?tag('延迟预警','warn'):tag('正常','good')}</td><td>${button('tlService','详情',i,'tl-link')}</td></tr>`).join('')}
        </tbody></table></div>
        <div class="tl-bar tl-muted tl-wrap"><span>过去 24 小时 · 请求延迟预警线 ${maxLatency()} ms</span><span>每 40 分钟一个在线状态采样</span></div>
      </section></div>`
  }
  action.tlAlerts = () => C.open('告警设置',`<div class="tl-form">${field('P95 请求延迟预警线（毫秒）',`<input class="field" type="number" id="tl-max" min="1" max="10000" step="1" required value="${maxLatency()}">`)}${note('调整后将按新阈值重新标记 7 个服务的状态。仅显示站内预警。')}</div>`,footer('tlSetMax','确认保存'))
  action.tlSetMax = () => {
    if(!checkForm())return
    S().maxLatency=+value('tl-max')
    finish('告警设置已更新','P95 延迟预警线 '+maxLatency()+' ms')
  }
  action.tlService = b => {
    const s=services[+b.dataset.id]
    C.open(s[0]+' · '+s[1],`<div class="tl-list">${row('运行状态',high(s)?'延迟预警':'正常')}${row('24 小时请求量',s[3].toLocaleString('en-US'))}${row('P95 延迟',s[2]+' ms')}${row('预警线',maxLatency()+' ms')}</div><h3 class="tl-heading">最近健康检查</h3>${[50,45,40].map(x=>row('14:'+minute(x),'服务可达')).join('')}`,button('tlCancel','关闭')+button('tlAlerts','修改预警线','','btn primary'))
  }
})()
