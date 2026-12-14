export async function mountPage(page) {
  const $ = page.byId
  const root = page.root.querySelector('main')
  const dialog = page.root.querySelector('dialog')
  const staff = page.session
  let initialFields, saving = false
  let state, busy = false, expiry
  function say(message, error = false) {
    $('feedbackText').textContent = message
    $('feedbackText').classList.toggle('error', error)
  }
  function clear() {
    $('key').value = ''
    $('accounts').value = ''
    $('all').checked = false
    dialog.close()
    clearTimeout(expiry)
    root.hidden = true
    state = undefined
  }
  function confirmAction(title, detail) {
    $('confirmTitle').textContent = title
    $('detail').textContent = detail
    dialog.returnValue = ''
    dialog.showModal()
    return new Promise(resolve=>dialog.addEventListener('close',()=>resolve(dialog.returnValue==='yes'),{once:true}))
  }
  function currentFields() {
    return JSON.stringify([$('audience').value,$('accounts').value,$('daily').value,$('total').value,$('all').checked])
  }
  function audience() {
    const all = $('audience').value === 'all'
    $('trial').hidden = all
    $('accounts').required = !all
    $('ack').hidden = !all
    $('all').required = all
    $('all').checked = false
  }
  function render(reset) {
    const {active,candidate,verified,model} = state
    $('configuration').hidden = false
    $('state').textContent = active ? '已开放' : '未开放'
    $('state').classList.toggle('on',!!active)
    $('model').textContent = model
    $('liveSummary').textContent = active
      ? (active.accounts[0]==='*'?'全部已授权用户':active.accounts.length+' 个试用账号')+' · 每人每天 '+active.dailyLimit+' 次 · 全站每天 '+active.dailyTotal+' 次'
      : '用户暂时不会收到 AI 文字回复。'
    $('keyHint').textContent = candidate ? '待发布密钥已加密保存。可重新录入以替换。'
      : active ? '已有密钥正在使用。需要更换时，请在下方保存新密钥。' : '请使用西界专用的 OpenAI 项目密钥。'
    $('pause').hidden = !active
    $('prepare').hidden = !active || candidate
    $('remove').hidden = !active && !candidate
    $('connection').hidden = !candidate
    $('testState').textContent = verified ? '连接正常' : '待测试'
    $('testState').classList.toggle('on',verified)
    $('test').textContent = verified ? '重新测试' : '测试连接'
    $('limits').disabled = !verified
    $('scopeHint').hidden = verified
    $('scopeHint').textContent = candidate ? '通过连接测试后，才能发布。'
      : active ? '如需修改，请先点「调整开放范围」。' : '保存并通过连接测试后，才能发布。'
    if (reset) {
      $('audience').value = active?.accounts[0]==='*'?'all':'trial'
      $('accounts').value = active?.accounts.filter(id=>id!=='*').join('\n') || ''
      $('daily').value = active?.dailyLimit ?? 20
      $('total').value = active?.dailyTotal ?? 200
      audience()
      initialFields = currentFields()
    }
    clearTimeout(expiry)
    if (verified) expiry = setTimeout(()=>{
      $('limits').disabled = true
      $('testState').textContent = '请重新测试'
      $('testState').classList.remove('on')
      $('scopeHint').textContent = '请重新测试连接后再发布。'
      $('scopeHint').hidden = false
    }, Math.max(0, state.testedAt + 1800000 - Date.now()))
  }
  async function run(action, fields={}, success='') {
    if (page.signal.aborted || busy || (!state && action!=='status')) return
    busy = true
    saving = action !== 'status'
    root.inert = true
    root.setAttribute('aria-busy','true')
    say(action==='test'?'正在测试连接…':'正在核对配置…')
    try {
      const r = await staff.fetch('text-settings',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({action,...(action==='status'?{}:{revision:state.revision}),...fields}),
        signal:AbortSignal.timeout(24000)})
      const result = await r.json()
      if (page.signal.aborted) return
      if (!r.ok) {
        if (action==='test') { $('limits').disabled = true; $('testState').textContent = '请重新测试'; $('testState').classList.remove('on') }
        if (action==='test' || r.status===409) {
          const check = await staff.fetch('text-settings',{method:'POST',headers:{'Content-Type':'application/json'},body:'{"action":"status"}',signal:AbortSignal.timeout(5000)})
          if (check.ok) {
            const latest=await check.json()
            if (page.signal.aborted) return
            state=latest
            render(true)
          }
        }
        say(result.error || '无法确认当前设置，请刷新核对。',true)
        return
      }
      state=result
      render(action!=='test')
      say(success)
    } catch { say('连接中断，请刷新核对当前配置。',true) }
    finally { root.inert=false; root.removeAttribute('aria-busy'); busy=saving=false }
  }
  $('secret').onsubmit = async e=>{
    e.preventDefault()
    const key = $('key').value.trim()
    $('key').value = ''
    if (!/^sk-[a-zA-Z0-9_-]{20,500}$/.test(key)) return say('请检查密钥是否完整。',true)
    await run('save',{key},'已加密保存。请测试连接，当前开放范围不变。')
  }
  $('refresh').onclick = ()=>{ $('key').value=''; run('status') }
  $('test').onclick = ()=>run('test',{},'已收到测试回复。请在 30 分钟内确认范围并发布。')
  $('prepare').onclick = ()=>run('prepare',{},'已沿用当前密钥，请先测试连接。')
  $('discard').onclick = async ()=>{
    if (await confirmAction('放弃待发布的更改？','将删除待发布密钥，当前线上配置保持不变。')) await run('discard',{},'已放弃更改。')
  }
  $('pause').onclick = async ()=>{
    if (await confirmAction('暂停 AI 文字回复？',state.candidate?'保留待发布密钥，正在使用的密钥将移除。':'已保存的密钥仍会保留，恢复时需重新测试并发布。')) await run('pause',{},'已暂停文字回复。')
  }
  $('remove').onclick = async ()=>{
    if (await confirmAction('移除全部对话密钥？','文字回复将停用。重新开放需再次录入密钥。如需吊销密钥，请前往 OpenAI 项目管理。')) await run('remove',{},'已移除服务器保存的对话密钥。')
  }
  $('audience').onchange = audience
  $('publishForm').onsubmit = async e=>{
    e.preventDefault()
    const confirmAll = $('audience').value==='all'
    const accounts = confirmAll ? ['*'] : $('accounts').value.trim().toLowerCase().split(/[\s,，]+/)
    const dailyLimit = Number($('daily').value), dailyTotal = Number($('total').value)
    if (!confirmAll && (accounts.length>100 || new Set(accounts).size!==accounts.length ||
      accounts.some(id=>!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)))) return say('请输入完整且不重复的试用用户 ID。',true)
    if (dailyTotal < dailyLimit) return say('全站每日上限不能低于个人上限。',true)
    const scope = confirmAll?'全部已授权用户':accounts.length+' 个指定账号'
    if (await confirmAction('发布 AI 文字对话？',scope+'可以使用文字回复，每人每天最多 '+dailyLimit+' 次，全站每天最多 '+dailyTotal+' 次。实际调用将产生费用。'))
      await run('publish',{accounts,dailyLimit,dailyTotal,confirmAll},'配置已生效。')
  }
  page.onDispose(clear)
  page.canLeave(() => {
    if (saving) return window.confirm('操作结果尚未返回。离开后请重新核对配置，确认离开？')
    return !($('key').value || initialFields && initialFields !== currentFields()) || window.confirm('离开并放弃尚未保存的设置？')
  })
  root.hidden = false
  await run('status')
}
