export async function mountPage(page) {
  const $ = page.byId
  const main = page.root.querySelector('main')
  const dialog = page.root.querySelector('dialog')
  const staff = page.session
  let initialFields, saving = false
  let state, busy = false

  function say(message,error = false) {
    $('feedbackText').textContent = message
    $('feedbackText').classList.toggle('error',error)
  }
  function clear() {
    state = undefined
    $('memoryForm').reset()
    $('key').value = ''
    $('accounts').value = ''
    dialog.close()
    main.hidden = true
  }
  function currentFields() {
    return JSON.stringify([$('modelChoice').value,$('scopeMode').value,$('accounts').value,$('daily').value,$('total').value])
  }
  function scopeLabel() {
    const scope = state.scopeMode === 'all_authorized' ? '所有已授权用户' : '指定账号试用（'+state.accounts.length+' 人）'
    return `${scope} · 每人每天最多 ${state.dailyLimit} 次，每天共 ${state.dailyTotal} 次。`
  }
  function showAccountList() {
    const selected = $('scopeMode').value === 'selected'
    $('accountList').hidden = !selected
    $('accounts').disabled = !selected
    $('accounts').required = selected
    $('retainedListHint').hidden = selected || !(state.trialAccounts ?? state.accounts).length
  }
  function render() {
    $('configuration').hidden = false
    $('state').textContent = state.enabled ? '已开启' : '已暂停'
    $('state').classList.toggle('on',state.enabled)
    const savedScope = state.enabled ? '当前生效' : '下次开启'
    $('liveSummary').textContent = state.configured ? savedScope+' · '+state.model+' · '+scopeLabel() : '先保存模型、开放范围和每日预算，再开启提炼。'
    $('switch').textContent = state.enabled ? '暂停提炼' : '开启提炼'
    $('switch').setAttribute('aria-checked',String(state.enabled))
    $('switch').disabled = !state.configured
    $('key').value = ''
    $('key').required = !state.configured
    $('keyHint').textContent = state.configured ? '已加密保存。留空沿用现有密钥。' : '请输入用于自动记忆提炼的 OpenAI 项目密钥。'
    $('modelChoice').replaceChildren(...state.models.map(model => new Option(model,model,false,model===state.model)))
    $('scopeMode').value = state.scopeMode ?? 'selected'
    showAccountList()
    $('accounts').value = (state.trialAccounts ?? state.accounts).join('\n')
    $('daily').value = state.dailyLimit
    $('total').value = state.dailyTotal
    initialFields = currentFields()
    $('remove').hidden = !state.configured
    $('observation').hidden = !state.enabled
    const observation = state.observation
    $('observationRows').hidden = !observation
    $('observedAt').textContent = observation ? new Intl.DateTimeFormat('zh-CN',{
      timeZone:'Asia/Shanghai',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23',
    }).format(observation.generatedAt)+' 更新（北京时间）' : ''
    $('observationInfo').textContent = observation
      ? `本期参与对话 ${observation.participants} 人。引用人数统计回访时用到相应时长以前聊天记忆的账号，每人只计一次。`
      : '等待本期回访数据。'
    for (const field of ['returnedDay','returnedWeek','recalledDay','recalledWeek']) $(field).textContent = observation ? observation[field] : ''
  }
  function confirm(title,detail) {
    $('confirmTitle').textContent = title
    $('detail').textContent = detail
    dialog.returnValue = ''
    dialog.showModal()
    return new Promise(resolve => dialog.addEventListener('close',() => resolve(dialog.returnValue === 'yes'),{once:true}))
  }
  async function run(action,fields = {}) {
    if (page.signal.aborted || busy || action !== 'status' && !state) return
    busy = true
    saving = action !== 'status'
    main.inert = true
    main.setAttribute('aria-busy','true')
    say('正在核对设置…')
    try {
      const input = action === 'status' ? {action} : {action,revision:state.revision,...fields}
      const response = await staff.fetch('memory-settings',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify(input),signal:AbortSignal.timeout(24000)})
      const value = await response.json()
      if (page.signal.aborted) return
      if (!response.ok) {
        say(value.error || '请刷新核对当前设置。',true)
        return
      }
      state = value
      render()
      say(({configure:'设置已保存，可以开启提炼。',enable:'自动记忆提炼已开启。',pause:'提炼已暂停。',remove:'提炼配置已清除。'})[action] || '')
    } catch { say('连接中断，请刷新核对当前设置。',true) }
    finally { main.inert = false; main.removeAttribute('aria-busy'); busy = saving = false }
  }
  function formFields() {
    const scopeMode = $('scopeMode').value
    const accounts = scopeMode === 'selected' ? $('accounts').value.trim().toLowerCase().split(/[\s,，]+/) : []
    if (accounts.length > 50 || new Set(accounts).size !== accounts.length ||
        accounts.some(id => !/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id))) {
      $('accounts').focus()
      say('请输入 1 至 50 个完整且不重复的账号 ID。',true)
      return
    }
    const dailyLimit = $('daily').valueAsNumber, dailyTotal = $('total').valueAsNumber
    if (dailyTotal < dailyLimit) { $('total').focus(); say('每日总次数应大于或等于每人每日次数。',true); return }
    const key = $('key').value.trim()
    if (key && !/^sk-[a-zA-Z0-9_-]{20,500}$/.test(key)) { $('key').focus(); say('请检查密钥是否完整。',true); return }
    return {model:$('modelChoice').value,scopeMode,accounts,dailyLimit,dailyTotal,...(key ? {key} : {})}
  }
  $('scopeMode').onchange = showAccountList
  $('memoryForm').oninput = () => {
    if (state) {
      if (!state.enabled) $('switch').disabled = true
      say(state.enabled ? '更改待保存。当前仍按上方范围提炼。' : '请先保存更改。')
    }
  }
  $('memoryForm').onsubmit = async event => {
    event.preventDefault()
    const fields = formFields()
    if (!fields || busy) return
    if (state.enabled && !await confirm('暂停提炼并保存设置？','配置保存后，请重新开启提炼以使用这些设置。')) return
    $('key').value = ''
    await run('configure',fields)
  }
  $('switch').onclick = async () => {
    if (state.enabled) {
      if (await confirm('暂停自动记忆提炼？','已保存的记忆仍可在人物资料中管理。')) await run('pause')
    } else {
      const openToAll = state.scopeMode === 'all_authorized'
      const title = openToAll ? '向所有已授权用户开启自动记忆？' : '为指定账号开启自动记忆？'
      const detail = (openToAll ? '当前及以后符合授权条件的用户均可使用。' : '')+state.model+' · '+scopeLabel()+' 模型调用将产生费用。'
      if (await confirm(title,detail)) await run('enable',openToAll ? {confirmAll:true} : {})
    }
  }
  $('remove').onclick = async () => {
    if (await confirm('清除自动记忆提炼配置？','将暂停提炼并移除保存的专用密钥和试用账号名单。')) await run('remove')
  }
  $('refresh').onclick = () => { $('key').value = ''; run('status') }
  page.onDispose(clear)
  page.canLeave(() => {
    if (saving) return window.confirm('操作结果尚未返回。离开后请重新核对配置，确认离开？')
    return !($('key').value || initialFields && initialFields !== currentFields()) || window.confirm('离开并放弃尚未保存的设置？')
  })
  main.hidden = false
  await run('status')
}
