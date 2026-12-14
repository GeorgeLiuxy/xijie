export async function mountPage(page) {
  const { byId, session:staff } = page
  const owner = staff.role === 'owner'
  const names = {account:'西界账号密码',email:'邮箱',sms:'短信验证码',password:'手机号密码',apple:'Apple',google:'Google',wechat:'微信',guest:'免登录体验'}
  const requirements = {
    account:'启用独立账号服务，配置专用密钥。确认注册、改密与恢复码重置均可用。',
    email:'在身份服务配置邮件投递。使用 Resend 时先验证发信域名，再配置仅能发信的密钥和发件地址。已有 HTTPS 邮件网关也可接入。',
    sms:'配置正式短信服务、签名和模板，在身份服务启用手机号验证码和短信投递。',
    password:'在身份服务启用手机号密码登录。新用户还需可验证的手机号绑定途径。',
    apple:'配置 Apple 开发者账号、服务标识、签名密钥及回调地址。检查客户端授权回跳。',
    google:'配置 Google OAuth 客户端与回调地址。核对 Android 包名、签名和授权回跳。',
    wechat:'配置微信开放平台应用及授权回调。核对移动端签名和关联域名。',
    guest:'由客户端提供免登录体验。草稿保存在用户当前设备上。',
    reset:'启用手机号密码、真实短信投递及手机号找回功能。',
  }
  const platforms = {android:'Android',ios:'iOS',web:'Web'}
  const routes = Object.keys(platforms)
  const labels = {open:'开放注册',invite:'仅限受邀用户注册',closed:'暂停注册'}
  const clock = new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'medium',timeStyle:'short'})
  const element = (tag, text, className) => {
    const node = document.createElement(tag)
    if (text) node.textContent = text
    if (className) node.className = className
    return node
  }
  const say = (message,error=false) => {
    byId('status').textContent = message
    byId('status').classList.toggle('error',error)
  }
  let snapshot, draft, saving = false, busy = false, platform = 'android', moving, compareLive = false
  const differs = policy => JSON.stringify(draft) !== JSON.stringify(policy)
  const stored = () => snapshot.draft?.policy ?? snapshot.policy
  const dirty = () => !!draft && differs(stored())
  const stale = () => snapshot.draft && snapshot.draft.baseRevision !== snapshot.revision
  const ready = (id,p) => snapshot.availability[id].includes(p)
  const enabled = (channel,p,live) => channel.enabled && channel.platforms.includes(p) && (!live || ready(channel.id,p))
  const entries = (policy,p,live=false) => policy.channels.filter(row => row.id !== 'guest' && enabled(row,p,live))
  const guestOn = (p,policy=draft,live=false) => enabled(policy.channels.find(row => row.id === 'guest'),p,live)
  const pending = () => draft.channels.filter(c=>c.enabled && c.platforms.some(p=>!ready(c.id,p)))
  const support = list => !list.length ? '待接入' : list.length===3 ? '已就绪' : '支持 '+list.map(p=>platforms[p]).join('、')
  const independent = row => row.id==='account' || (row.id==='email' && !snapshot.passwordlessEmail)
  function editingDraft() {
    compareLive = false
    say('')
  }

  function validate() {
    if (stale()) return '线上版本已变化。请对照线上设置，重新保存草稿后再发布。'
    for (const channel of draft.channels) {
      if (!channel.enabled) continue
      if (!channel.platforms.length) return '请为“' + names[channel.id] + '”选择至少一个平台。'
      const missing = channel.platforms.filter(p=>!ready(channel.id,p))
      if (missing.length) return names[channel.id]+'尚未支持 '+missing.map(p=>platforms[p]).join('、')+'。可先保存草稿，接入后再发布。'
    }
    for (const p of routes) {
      if (draft.maintenance && !guestOn(p)) return '开启维护前，请为所有平台启用免登录体验。'
      if (!entries(draft,p).length) {
        if (entries(snapshot.policy,p,true).length) return '请保留 ' + platforms[p] + ' 的最后一种登录方式。临时停用请开启登录维护。'
        if (!guestOn(p)) return '请为 ' + platforms[p] + ' 保留至少一个入口。'
      }
    }
    if (draft.registration === 'invite' && !snapshot.referralsEnabled) return '邀请服务尚未开启，请选择其他注册方式。'
    if (draft.resetEnabled && !snapshot.availability.reset.length) return '找回密码服务暂不可用，请先关闭该选项。'
    if (draft.resetEnabled && !draft.channels.some(row => row.id === 'password' && row.enabled)) return '开启找回密码前，请先启用手机号密码登录。'
    return ''
  }

  function renderPreview() {
    const editing = owner && (dirty() || snapshot.draft)
    if (!editing) compareLive = false
    const live = compareLive || !editing
    const policy = live ? snapshot.policy : draft
    const simulate = owner && policy.maintenance && !compareLive
    byId('simulate').hidden = !simulate
    const simulated = simulate && byId('afterMaintenance').checked
    const paused = policy.maintenance && !simulated
    let channels = paused ? [] : entries(policy,platform,live)
    const priorities = policy.preferred === 'market' && snapshot.marketPriorities?.[byId('market').value]?.[platform]
    byId('previewMarket').hidden = !priorities
    if (priorities) {
      const lead = priorities.flatMap(id => channels.filter(row => row.id === id))
      channels = [...lead, ...channels.filter(row => !lead.includes(row))]
    }
    const first = channels.find(row => row.id === policy.preferred) ?? channels[0]
    // Without email codes, email and the Elynear ID share one password form.
    const accountFirst = first && ['account','email'].includes(first.id)
    const other = channels.filter(row => row !== first && !(accountFirst && row.id==='password') &&
      !(first.id==='password' && (row.id==='sms' || independent(row))) &&
      (!independent(row) || !independent(first) && row===channels.find(independent)))
    const options = byId('options')
    options.replaceChildren()
    if (first) {
      const lead = independent(first) ? policy.registration==='closed' ? '登录' : '登录 / 注册' :
        first.id==='email' ? '使用邮箱继续' : names[first.id] + '登录'
      options.append(element('div',lead,'lead'))
      if (other.length) {
        const alternatives = element('div',null,'alternatives')
        for (const row of other.filter(row => !priorities || priorities.includes(row.id))) alternatives.append(element('span',independent(row) ? '账号登录' : names[row.id]))
        if (priorities && other.some(row => !priorities.includes(row.id))) alternatives.append(element('span','其他登录方式'))
        options.append(alternatives)
      }
      if (guestOn(platform,policy,live)) options.append(element('div',names.guest,'secondary'))
    } else if (guestOn(platform,policy,live)) {
      if (paused) options.append(element('div','登录维护中'))
      options.append(element('div','看看彼岸','lead'),element('div','写回忆','secondary'))
    } else options.append(element('div','没有可用入口','error'))
    byId('compare').hidden = !editing
    byId('online').setAttribute('aria-pressed',String(compareLive))
    byId('planned').setAttribute('aria-pressed',String(!compareLive))
    byId('previewState').textContent = simulated ? '模拟开放' : live ? '线上设置' : dirty() ? '未保存' : '已保存 · 未发布'
    const waiting = channels.filter(c=>!ready(c.id,platform)).map(c=>names[c.id])
    byId('summary').textContent = paused ? '维护期间仅提供免登录体验。' :
      first ? labels[policy.registration] + ' · ' + channels.length + ' 种登录方式' +
        (policy.resetEnabled && ready('reset',platform) && channels.some(row => row.id === 'password') ? ' · 可找回密码' : '') +
        (waiting.length ? '。'+waiting.join('、')+'仅作模拟展示。' : '') :
        guestOn(platform,policy,live) ? '当前仅提供免登录体验，用户可以在本机保存草稿。' : '请检查渠道或平台设置。'
    const reason = owner ? validate() : ''
    byId('validation').textContent = reason
    byId('showServices').hidden = !owner || !(pending().length || draft.resetEnabled && !snapshot.availability.reset.length)
    byId('publish').disabled = busy || !owner || !!reason || (!differs(snapshot.policy) && snapshot.revision !== 0)
    byId('saveDraft').disabled = busy || !owner || (!dirty() && !stale())
    byId('discardDraft').disabled = busy
    byId('draftBar').hidden = !owner || !snapshot.draft
    if (snapshot.draft) byId('draftInfo').textContent = '共享草稿 · '+snapshot.draft.actor+' · '+clock.format(new Date(snapshot.draft.updatedAt))+' 上海时间'
  }

  function renderAccess() {
    const preferred = byId('preferred')
    preferred.replaceChildren(new Option('按可用顺序自动选择','auto'))
    if (snapshot.marketPriorities) preferred.add(new Option('按市场与平台推荐','market'))
    for (const row of draft.channels) {
      if (row.id !== 'guest' && row.enabled) preferred.add(new Option(names[row.id],row.id))
    }
    preferred.value = draft.preferred
    if (!preferred.value) preferred.value = draft.preferred = 'auto'
    const registration = byId('registration')
    registration.value = draft.registration
    byId('registrationHint').textContent = draft.registration === 'closed' ? '已有账号仍可登录。' :
      draft.registration === 'invite' && snapshot.referralsEnabled ? '已有账号可正常登录，新用户需使用有效邀请。' :
        snapshot.referralsEnabled ? '' : '邀请服务尚未配置，暂不支持邀请注册。'
    const reset = byId('resetEnabled')
    reset.checked = draft.resetEnabled
    byId('resetHint').textContent = snapshot.availability.reset.length ? '通过已绑定的手机号验证身份。' : '等待密码与短信验证服务就绪。'
    byId('maintenance').checked = draft.maintenance
    renderPreview()
  }

  function move(id,to,selector) {
    const list = draft.channels.filter(row => row.id !== 'guest')
    const from = list.findIndex(row => row.id === id)
    if (busy || !owner || from < 0 || to < 0 || to >= list.length || from === to) return
    editingDraft()
    list.splice(to,0,...list.splice(from,1))
    draft.channels = draft.channels.map(row => row.id === 'guest' ? row : list.shift())
    renderRows()
    const row = byId('rows').querySelector('[data-id="'+id+'"]')
    const focus = row.querySelector(selector+':enabled') || row.querySelector('button:enabled')
    focus?.focus()
  }

  function checkbox(label,checked,onchange,toggle=false) {
    const wrap = element('label',null,toggle ? 'toggle' : '')
    const input = element('input')
    input.type = 'checkbox'
    input.setAttribute('aria-label',label)
    if (toggle) {
      input.className = 'switch'
      input.setAttribute('role','switch')
    }
    input.checked = checked
    input.onchange = () => { editingDraft(); onchange(input.checked) }
    wrap.append(input)
    return wrap
  }

  function renderRows() {
    const rows = byId('rows')
    rows.replaceChildren()
    const sorted = draft.channels.filter(row => row.id !== 'guest')
    sorted.push(draft.channels.find(row => row.id === 'guest'))
    for (const [index,channel] of sorted.entries()) {
      const {id} = channel
      const label = names[id]
      const item = element('div',null,'channel')
      item.dataset.id = id
      const name = element('div',null,'name')
      const controls = element('div',null,'reorder')
      const service = snapshot.availability[id]
      const title = element('div',label)
      title.append(element('small',support(service),service.length ? 'ready' : 'pending'))
      name.append(controls,title)
      item.append(name)
      if (id !== 'guest') {
        const grip = element('span','⠿')
        grip.setAttribute('aria-hidden','true')
        grip.title = '拖动排序'
        grip.draggable = owner
        grip.ondragstart = event => {
          if (busy || !owner) return event.preventDefault()
          moving = id
          event.dataTransfer.setData('text/plain',id)
          event.dataTransfer.effectAllowed = 'move'
        }
        grip.ondragend = () => { moving = null; rows.querySelector('.dragover')?.classList.remove('dragover') }
        item.ondragover = event => {
          if (!moving || moving === id) return
          event.preventDefault()
          item.classList.add('dragover')
        }
        item.ondragleave = () => item.classList.remove('dragover')
        item.ondrop = event => {
          event.preventDefault()
          if (moving) move(moving,index,'button')
          moving = null
        }
        controls.append(grip)
        for (const [step,direction] of [[-1,'上移'],[1,'下移']]) {
          const button = element('button',step === -1 ? '↑' : '↓',step === -1 ? 'up' : 'down')
          button.setAttribute('aria-label',direction + label)
          button.disabled = index + step < 0 || index + step >= sorted.length-1
          button.onclick = () => move(id,index+step,'.'+button.className)
          controls.append(button)
        }
      }
      for (const p of routes) {
        const selected = channel.platforms.includes(p)
        const field = checkbox(label+' · '+platforms[p],selected,checked => {
          channel.platforms = routes.filter(target => target === p ? checked : channel.platforms.includes(target))
          renderRows()
          itemFocus(id,label+' · '+platforms[p])
        })
        field.append(element('span',platforms[p]))
        item.append(field)
      }
      item.append(checkbox('启用'+label,channel.enabled,checked => {
        channel.enabled = checked
        if (checked && !channel.platforms.length) channel.platforms = service.length ? [...service] : [...routes]
        renderRows()
        itemFocus(id,'启用'+label)
      },true))
      rows.append(item)
    }
    renderAccess()
  }
  function itemFocus(id,label) {
    byId('rows').querySelector('[data-id="'+id+'"] [aria-label="'+label+'"]')?.focus({preventScroll:true})
  }

  function lockControls(value) {
    busy = value
    byId('channels').disabled = byId('access').disabled = busy || !owner
    byId('refresh').disabled = busy
    byId('checkServices').disabled = busy
    byId('history').disabled = busy || !snapshot?.history.length
    if (draft) renderPreview()
  }
  function renderServices() {
    const list = byId('serviceList')
    list.replaceChildren()
    for (const id of [...snapshot.policy.channels.map(row=>row.id),'reset']) {
      const item = element('div',null,'option')
      const title = element('div',names[id] || '短信找回密码')
      title.append(element('small',requirements[id]))
      const available = snapshot.availability[id]
      if (id === 'email' && available.length) {
        title.append(element('small',snapshot.passwordlessEmail
          ? '邮箱免密已配置。开放前请用真实收件箱完成一次验证码登录。'
          : '现有邮箱密码方式已配置。要开放免密登录，还需启用验证码投递配置。'))
      }
      item.append(title,element('span',support(available),available.length ? 'ready' : 'pending'))
      list.append(item)
    }
    byId('checkedAt').textContent = '上次检测 · '+clock.format(new Date())+' 上海时间'
  }
  function showSection(tab) {
    for (const button of byId('sections').children) {
      button.setAttribute('aria-pressed',String(tab===button))
      byId(button.getAttribute('aria-controls')).hidden = tab!==button
    }
  }
  for (const tab of byId('sections').children) tab.onclick=()=>showSection(tab)
  byId('showServices').onclick=()=>{
    showSection(byId('servicesTab'))
    byId('servicesTab').focus()
  }
  byId('afterMaintenance').onchange = renderPreview
  byId('online').onclick = ()=>{ compareLive = true; renderPreview() }
  byId('planned').onclick = ()=>{ compareLive = false; renderPreview() }
  byId('checkServices').onclick = ()=>load(null,true)

  async function load(change,checkOnly=false) {
    if (busy || (change && !owner)) return
    saving = !!change
    lockControls(true)
    say(checkOnly ? '正在检测服务…' : change ? '正在提交设置…' : '正在读取登录设置…')
    try {
      const response = await staff.fetch('login-policy', {
        signal:AbortSignal.timeout(16000),
        ...(change ? {method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({expectedRevision:snapshot.revision,expectedDraftVersion:snapshot.draftVersion,...change})} : {}),
      })
      const data = await response.json()
      if (page.signal.aborted) return
      if (!response.ok) {
        say(data.error || '读取失败，请刷新重试。',true)
        return
      }
      if (checkOnly && (data.revision!==snapshot.revision || data.draftVersion!==snapshot.draftVersion ||
          data.policy.channels.length!==snapshot.policy.channels.length)) {
        say('线上设置或共享草稿已变化。当前编辑已保留，请刷新后核对。',true)
        return
      }
      // A saved draft from an older server must never opt into a new channel.
      if (data.draft) {
        for (const row of data.policy.channels) {
          if (!data.draft.policy.channels.some(c=>c.id===row.id)) data.draft.policy.channels.push({id:row.id,enabled:false,platforms:[]})
        }
        if (data.draft.policy.channels.some(c=>!data.availability[c.id])) {
          say('草稿包含新版渠道，当前身份服务暂时无法读取，请联系管理员。',true)
          return
        }
      }
      snapshot = data
      if (!checkOnly) {
        draft = structuredClone(stored())
        compareLive = false
        byId('afterMaintenance').checked = false
      }
      byId('revision').textContent = (data.revision ? '版本 '+data.revision : '跟随服务配置') + (owner ? '' : ' · 只读')
      byId('settings').hidden = false
      renderServices()
      renderRows()
      say(checkOnly ? '服务状态已更新，编辑内容已保留。' :
        change?.action==='saveDraft' ? '已保存共享草稿，线上设置未变。' :
        change?.action==='discardDraft' ? '已丢弃草稿，正在显示线上设置。' :
        change ? '已发布版本 '+data.revision+'。用户再次读取登录方式时生效。' + (data.draft ? '另有共享草稿，请核对。' : '') : '')
    } catch {
      if (!page.signal.aborted) say(change ? '尚未确认提交结果，请先刷新核对版本。' : '读取失败，请刷新重试。',true)
    } finally {
      saving = false
      if (!page.signal.aborted) lockControls(false)
    }
  }
  function confirmAction(title,description,button,action) {
    const dialog = byId('confirmDialog')
    byId('confirmTitle').textContent = title
    byId('confirmText').textContent = description
    byId('confirm').textContent = button
    byId('confirm').onclick = () => { dialog.close(); action() }
    dialog.showModal()
  }
  byId('cancel').onclick = () => byId('confirmDialog').close()
  byId('saveDraft').onclick = () => {
    const save = ()=>load({action:'saveDraft',policy:draft})
    if (!stale()) return save()
    confirmAction('用当前草稿继续编辑？','请确认已对照最新线上设置。保存将以最新版本为基础，保留当前草稿中的全部选择。','确认保存',save)
  }
  byId('discardDraft').onclick = () => confirmAction('丢弃共享草稿？','将删除此草稿及未保存的修改，线上设置不会变化。','确认丢弃',()=>load({action:'discardDraft'}))
  byId('refresh').onclick = () => dirty()
    ? confirmAction('放弃未保存的修改？','刷新后将重新读取线上设置和共享草稿。','放弃并刷新',()=>load())
    : load()
  byId('publish').onclick = () => {
    if (!owner || busy || validate()) return
    const lines = routes.map(p => {
      const visible = draft.maintenance ? [] : entries(draft,p).map(row=>names[row.id])
      if (guestOn(p)) visible.push(names.guest)
      return platforms[p]+'  ·  '+visible.join('、')
    })
    const mode = draft.maintenance ? '维护期间，所有平台暂停登录和注册。' : labels[draft.registration]
    const notice = snapshot.revision === 0
      ? '首次发布后，新接入的登录方式也需要在这里手动开启。'
      : '发布后，用户再次进入登录页将使用新设置。'
    confirmAction('确认发布登录设置？',[mode,...lines,'',notice].join('\n'),'确认发布',()=>load({policy:draft}))
  }
  byId('history').onclick = () => {
    const list = byId('historyList')
    list.replaceChildren()
    for (const {revision,actor,createdAt} of snapshot.history) {
      const row = element('div',null,'option')
      const info = element('div',revision ? '版本 '+revision : '首次发布前的设置')
      info.append(element('small',(actor === 'system' ? '系统' : actor)+' · '+clock.format(new Date(createdAt))+' 上海时间'))
      row.append(info)
      if (revision === snapshot.revision) row.append(element('small','当前版本','ready'))
      else if (owner) {
        const button = element('button','回退到此版')
        button.onclick = () => {
          byId('versions').close()
          confirmAction('回退登录设置？','将'+(revision ? '版本 '+revision : '首次发布前的设置')+' 重新发布为新版本。'+
            (dirty() ? '未保存的修改将被覆盖。' : '')+'已保存的草稿与当前版本仍会保留。','确认回退',()=>load({rollbackRevision:revision}))
        }
        row.append(button)
      }
      list.append(row)
    }
    byId('versions').showModal()
  }
  byId('closeHistory').onclick = () => byId('versions').close()
  byId('market').onchange = renderPreview
  for (const button of byId('platforms').children) button.onclick = () => {
    platform = button.dataset.platform
    for (const other of byId('platforms').children) other.setAttribute('aria-pressed',String(other === button))
    renderPreview()
  }
  for (const key of ['registration','preferred','resetEnabled','maintenance']) byId(key).onchange = event => {
    editingDraft()
    draft[key] = event.target.type === 'checkbox' ? event.target.checked : event.target.value
    if (key==='maintenance') byId('afterMaintenance').checked=false
    renderAccess()
  }
  page.canLeave(() => {
    if (saving) { say('正在提交设置，请等待操作完成。'); return false }
    return !dirty() || window.confirm('登录设置尚未保存，放弃修改并离开？')
  })
  window.addEventListener('beforeunload',event => {
    if (!dirty() && !saving) return
    event.preventDefault()
    event.returnValue = true
  }, {signal:page.signal})
  page.onDispose(() => {
    byId('confirmDialog').close()
    byId('versions').close()
    snapshot = draft = null
  })
  page.onLogout(async () => {
    if (saving || (dirty() && !window.confirm('登录设置尚未保存，放弃修改并退出？'))) return
    try { await staff.logout() }
    catch (error) { if (!page.signal.aborted) say(error.message,true) }
  })
  page.root.querySelector('main').hidden = false
  byId('publish').hidden = !owner
  byId('saveDraft').hidden = !owner
  if (!owner) byId('channelHint').textContent='当前为只读模式。可切换平台查看线上设置。'
  await load()
}
