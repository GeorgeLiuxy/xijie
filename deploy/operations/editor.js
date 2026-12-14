export async function mountPage(page) {
  const root = page?.root ?? document
  const byId = page?.byId ?? (id => document.getElementById(id))
  const main = root.querySelector('main')
  const targets = [...root.querySelectorAll('input[name=targets]')]
  const platforms = { android: 'Android', ios: 'iOS', web: 'Web' }
  const languages = { zh: '中文', en: 'English' }
  const actions = { save: '保存草稿', publish: '发布推荐', stop: '停止投放', rollback: '回退上一版' }
  const formatTime = time => new Date(time).toLocaleString('zh-CN', { hour12: false })
  const names = (list,limits) => list.map(id => platforms[id] + (limits?.[id] ? '（构建号 ≥ ' + limits[id] + '）' : '')).join('、')
  const selected = () => targets.filter(el => el.checked).map(el => el.value)
  const active = item => item && item.endsAt > Date.now()
  const details = item => [names(item.targets,item.minBuilds), languages[item.locale], formatTime(item.endsAt) + ' 结束'].join(' · ')
  const staff = page?.session
  const minimum = {android:byId('minAndroid'),ios:byId('minIos')}
  function minBuilds() {
    const list = selected()
    for (const [id,field] of Object.entries(minimum)) {
      field.disabled = field.parentElement.hidden = !list.includes(id)
    }
    byId('buildLimits').hidden = minimum.android.disabled && minimum.ios.disabled
    return Object.fromEntries(Object.entries(minimum).map(([id,field])=>[id,field.disabled || !field.value ? null : Number(field.value)]))
  }
  function api(path,options) {
    if (staff) return staff.fetch(path,options)
    return fetch('/admin/'+path,{...options,headers:{...options.headers,Authorization:'Bearer '+token},
      credentials:'omit',redirect:'error',cache:'no-store'})
  }
  let token = ''
  let state = null
  let dirty = false
  let busy = false
  let stale = false
  let pending = null
  let saving = false

  function tell(message, error = false) {
    byId('status').textContent = message
    byId('status').classList.toggle('error', error)
  }

  function ask(title, text, next) {
    pending = next
    byId('promptTitle').textContent = title
    byId('promptText').textContent = text
    byId('confirm').textContent = title
    byId('approval').showModal()
  }
  byId('confirm').onclick = () => {
    const next = pending
    pending = null
    byId('approval').close()
    next?.()
  }
  byId('cancel').onclick = () => byId('approval').close()
  byId('approval').onclose = () => { pending = null }

  function controls() {
    if (!staff) {
      byId('connect').disabled = byId('token').disabled = byId('exit').disabled = busy
    }
    for (const id of ['refresh', 'save', 'fields']) byId(id).disabled = busy
    byId('discard').disabled = busy || !dirty
    byId('publish').disabled = busy || dirty || !active(state?.draft)
    byId('stop').disabled = busy || !active(state?.live)
    byId('rollback').disabled = busy || !active(state?.previous)
    byId('draftStatus').textContent = dirty ? '尚未保存' : state?.draft
      ? active(state.draft) ? '草稿已保存' : '草稿已过期，请调整时间' : state?.live ? '基于当前推荐' : '新草稿'
  }

  function preview() {
    const src = '/art/' + byId('image').value + '.webp'
    if (byId('picture').getAttribute('src') !== src) byId('picture').src = src
    byId('previewTitle').textContent = byId('title').value.trim()
    byId('previewMessage').textContent = byId('message').value.trim()
    byId('previewLocale').textContent = languages[byId('locale').value]
    byId('scope').textContent = names(selected(),minBuilds()) || '请至少选择一个客户端'
  }

  function loadEditor() {
    const current = state.draft || state.live
    byId('title').value = current?.title || ''
    byId('message').value = current?.message || ''
    byId('image').value = current?.image || 'tide-sunset'
    byId('locale').value = current?.locale || 'zh'
    for (const input of targets) input.checked = (current?.targets || ['web']).includes(input.value)
    for (const [id,field] of Object.entries(minimum)) field.value = current?.minBuilds?.[id] ?? ''
    const until = new Date(current?.endsAt ?? Date.now() + 86400000)
    byId('endsAt').value = new Date(+until - until.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
    dirty = false
    stale = false
    preview()
    controls()
  }

  function renderLive() {
    const { live, previous, metrics } = state
    const running = active(live)
    byId('liveTitle').textContent = running ? '投放中 · ' + live.title : '当前没有投放'
    byId('liveInfo').textContent = running ? details(live) : live ? '推荐已过期' : '保存草稿后，确认发布即可生效。'
    byId('previous').textContent = previous ? '上一版 · ' + previous.title + (active(previous) ? '' : '（已过期）') : ''
    const rows = Object.entries(platforms).map(([id, name]) => {
      const row = document.createElement('tr')
      const count = running && metrics.find(item => item.platform === id)
      for (const value of [name, count?.delivered ?? 0, count?.displayed ?? 0]) {
        const cell = document.createElement('td')
        cell.textContent = value
        row.append(cell)
      }
      return row
    })
    byId('metrics').replaceChildren(...rows)
    controls()
  }

  function show(next, reset) {
    if (!reset && dirty && state && state.revision !== next.revision) stale = true
    state = next
    if (reset || !dirty) loadEditor()
    byId('revision').textContent = '修订 ' + state.revision
    renderLive()
    byId('history').replaceChildren(...state.history.map(item => {
      const row = document.createElement('li')
      const stamp = document.createElement('time')
      stamp.textContent = formatTime(item.at)
      row.append(actions[item.action] + ' · ' + item.revision, stamp)
      return row
    }))
  }

  async function request(action, data) {
    if (busy) return
    const connecting = !state
    saving = !!data
    busy = true
    controls()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 12000)
    try {
      const headers = {}
      if (data) headers['Content-Type'] = 'application/json'
      const response = await api(action, {
        method: data ? 'POST' : 'GET', headers, body: data ? JSON.stringify(data) : undefined,
        signal: controller.signal,
      })
      const result = await response.json()
      if (page?.signal.aborted) return
      if (response.status === 409) throw new Error('其他操作已更新内容。已保留输入，请刷新数据后再核对。')
      if (!response.ok) throw new Error(result.error || '请求未完成，请重试。')
      show(result, action === 'save')
      if (!staff) {
        byId('login').hidden = true
        byId('exit').hidden = byId('panels').hidden = false
      }
      main.hidden = false
      tell(stale ? '服务器版本有变化，已保留输入。请核对后再保存。' :
        action === 'state' ? (connecting ? '' : '数据已刷新') : actions[action] + '成功', stale)
    } catch (error) {
      if (page?.signal.aborted) return
      const reason = error instanceof TypeError || controller.signal.aborted || error instanceof SyntaxError
        ? '未取得服务确认，请检查连接并刷新数据后核对。' : error.message
      if (connecting) {
        token = ''
        if (staff) byId('staffNotice').hidden = false
        else byId('loginError').textContent = reason
      } else tell(reason, true)
    } finally {
      clearTimeout(timer)
      saving = busy = false
      if (!page?.signal.aborted) controls()
    }
  }

  if (!staff) byId('login').onsubmit = event => {
    event.preventDefault()
    if (busy) return
    token = byId('token').value.trim()
    byId('token').value = ''
    byId('loginError').textContent = ''
    request('state')
  }
  byId('refresh').onclick = () => request('state')
  byId('editor').oninput = () => {
    dirty = true
    if (!stale) tell('')
    controls()
    preview()
  }
  byId('editor').onsubmit = event => {
    event.preventDefault()
    const data = {
      revision: state.revision, title: byId('title').value.trim(), message: byId('message').value.trim(),
      locale: byId('locale').value, image: byId('image').value, targets: selected(),
      endsAt: Date.parse(byId('endsAt').value),
      minBuilds: minBuilds(),
    }
    if (Object.values(data.minBuilds).some(n => n !== null && (!Number.isSafeInteger(n) || n < 1 || n > 2147483647)))
      return tell('最低构建号请填写 1 至 2147483647 之间的整数，或留空。',true)
    if (!data.title || !data.message) return tell('请填写标题和推荐语。', true)
    if (!data.targets.length) return tell('请至少选择一个投放客户端。', true)
    if (!(data.endsAt > Date.now())) return tell('结束时间须晚于当前时间。', true)
    if (stale) {
      const description = state.draft ? '将替换服务器上的草稿「' + state.draft.title + '」。' : '将基于最新修订保存本次输入。'
      ask('确认保存草稿', description + '当前投放内容不变。', () => request('save', data))
    } else request('save', data)
  }
  byId('discard').onclick = () => ask('重置编辑', '将放弃未保存的输入，恢复最近读取的内容。', () => {
    loadEditor()
    tell('')
  })

  for (const action of ['publish', 'stop', 'rollback']) {
    byId(action).onclick = () => {
      const { live, draft, previous, revision } = state
      const item = { publish: draft, stop: live, rollback: previous }[action]
      if (!active(item)) return tell('内容已过期，请刷新数据。', true)
      const effect = action === 'stop' ? '客户端下次刷新后将不再展示。'
        : active(live) ? '将替换正在投放的「' + live.title + '」。' : '确认后在选中的客户端生效。'
      ask('确认' + actions[action], '「' + item.title + '」\n' + details(item) + '\n' + effect, () => request(action, { revision }))
    }
  }

  async function exit() {
    if (staff) {
      try { await staff.logout() }
      catch (error) {
        if (byId('editorPanel').hidden) byId('statsStatus').textContent = error.message
        else tell(error.message,true)
      }
      return
    }
    dirty = false
    token = ''
    clearStats()
    location.reload()
  }
  const requestExit = () => dirty ? ask('退出工作区', '当前编辑尚未保存，退出后将丢失。', exit) : exit()
  if (page) {
    page.onLogout(() => { if (!busy) requestExit() })
    page.canLeave(() => {
      if (saving) { tell('正在提交，请等待操作完成。'); return false }
      return !dirty || window.confirm('当前推荐尚未保存，放弃修改并离开？')
    })
  } else byId('exit').onclick = requestExit
  window.addEventListener('beforeunload', event => {
    if (dirty || saving) {
      event.preventDefault()
      event.returnValue = true
    }
  }, {signal:page?.signal})
  byId('zone').textContent = ' · ' + Intl.DateTimeFormat().resolvedOptions().timeZone
  const liveTimer = setInterval(() => { if (state && !busy) renderLive() }, 15000)

  const measures = {
    instances: ['活跃实例', '按平台和本地存储标识每日去重。清除存储或更换浏览器会产生新实例，实例数不代表设备数。'],
    users: ['活跃用户', '按服务端核验的账号每日跨平台去重，未登录的访客不计入。'],
    logins: ['登录会话', '仅统计当天完成认证且上报过活动的会话，同一会话每天只计一次。'],
    errors: ['异常次数', '同一页面 60 秒内同类异常只上报一次。此处仅统计收到的事件，不代表全部故障。'],
    delivered: ['推荐下发', '统计各次投放的推荐下发次数，同一实例可多次请求。'],
    displayed: ['推荐展示', '统计客户端回传的推荐展示次数，同一实例可多次展示。'],
  }
  const channels = { browser: '浏览器', debug: '调试版', 'google-play': 'Google Play', 'app-store': 'App Store', testflight: 'TestFlight', unknown: '未知' }
  const issues = {
    campaign_fetch: '推荐请求', campaign_image: '推荐图片', theme_fetch: '主题请求',
    panorama_load: '全景加载', runtime: '运行时错误', promise: '未处理的异步错误',
  }
  const clock = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', timeStyle: 'medium', hourCycle: 'h23' })
  const countText = value => value == null ? '—' : value.toLocaleString('zh-CN')
  const counts = row => Object.keys(measures).map(key => countText(row[key]))
  let measure = 'instances'
  let statsRequest = null

  function tableRows(id, rows, emptyText) {
    const body = byId(id)
    body.replaceChildren()
    if (!rows.length) {
      const cell = body.insertRow().insertCell()
      cell.colSpan = body.closest('table').tHead.rows[0].cells.length
      cell.className = 'noData'
      cell.textContent = emptyText
    }
    const labels = Array.from(body.closest('table').tHead.rows[0].cells, cell => cell.textContent)
    for (const values of rows) {
      const row = body.insertRow()
      values.forEach((value, index) => {
        const cell = row.insertCell()
        cell.dataset.label = labels[index]
        cell.textContent = value ?? '—'
      })
    }
  }

  function showTrend(daily) {
    const [name, info] = measures[measure]
    byId('trendTitle').textContent = name + '趋势'
    byId('metricInfo').textContent = info
    for (const button of byId('statsCards').children) button.setAttribute('aria-pressed', button.dataset.metric === measure)
    const trend = byId('statsTrend')
    const peak = Math.max(0, ...daily.map(row => row[measure]))
    trend.replaceChildren()
    if (!peak) {
      trend.textContent = '近 ' + daily.length + ' 天暂无' + name + '记录'
      return
    }
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('role', 'img')
    svg.setAttribute('aria-label', name + '每日最高值 ' + countText(peak) + '，具体数值见每日明细')
    function draw(tag, attrs, text) {
      const el = document.createElementNS(svg.namespaceURI, tag)
      for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value)
      if (text) el.textContent = text
      svg.append(el)
      return el
    }
    for (const y of [26, 78, 130]) draw('line', { x1: 0, x2: '100%', y1: y, y2: y })
    draw('text', { x: 0, y: 15 }, countText(peak))
    const step = 100 / daily.length
    daily.forEach((row, i) => {
      const height = 104 * row[measure] / peak
      const bar = draw('rect', { x: (i + .21) * step + '%', y: 130 - height, width: step * .58 + '%', height, rx: 4 })
      const title = document.createElementNS(svg.namespaceURI, 'title')
      title.textContent = row.day + ' · ' + countText(row[measure])
      bar.append(title)
      const last = i === daily.length - 1
      if (i % Math.ceil(daily.length / 3) === 0 || last) {
        const edge = daily.length > 7 && (!i || last)
        draw('text', { x: edge ? (last ? '100%' : 0) : (i + .5) * step + '%', y: 152,
          'text-anchor': edge ? (last ? 'end' : 'start') : 'middle' }, row.day.slice(5).replace('-', '/'))
      }
    })
    trend.append(svg)
  }

  function renderStats(report) {
    const { today, daily, identityConfigured } = report
    byId('statsTime').textContent = daily.at(-1).day + ' ' + clock.format(new Date(report.asOf)) + ' · 上海时间'
    byId('statsIdentity').hidden = identityConfigured
    byId('statsDedup').hidden = !identityConfigured
    if (today[measure] == null) measure = 'instances'
    byId('statsCards').replaceChildren(...Object.entries(measures).map(([key, [name]]) => {
      const button = document.createElement('button')
      const value = document.createElement('strong')
      value.textContent = countText(today[key])
      button.dataset.metric = key
      button.disabled = today[key] == null
      button.append(name, value)
      button.onclick = () => {
        measure = key
        showTrend(daily)
      }
      return button
    }))
    showTrend(daily)
    tableRows('statsDaily', daily.map(row => [row.day, ...counts(row)]))
    tableRows('statsPlatforms', report.platforms.map(row => [
      platforms[row.platform], ...counts(row), row.lastSeen && clock.format(new Date(row.lastSeen)),
    ]), '今日暂无平台上报')
    tableRows('statsVersions', report.versions.map(row => [
      platforms[row.platform], channels[row.channel], row.appVersion, row.build, row.webRevision, countText(row.instances),
    ]), '今日暂无版本上报')
    tableRows('statsIssues', report.issues.map(row => [
      platforms[row.platform], issues[row.code], countText(row.count),
    ]), today.instances ? '今日暂无异常上报' : '今日暂无客户端上报')
    byId('statsStatus').textContent = today.instances ? '' : '今日尚未收到客户端活动上报。'
    byId('statsReport').hidden = false
  }

  function clearStats() {
    statsRequest?.abort()
    statsRequest = null
    byId('statsReport').hidden = true
    byId('statsRefresh').disabled = false
    for (const id of ['statsStatus', 'statsTime', 'statsCards', 'statsTrend', 'statsDaily', 'statsPlatforms', 'statsVersions', 'statsIssues']) {
      byId(id).replaceChildren()
    }
  }

  async function loadStats() {
    clearStats()
    const controller = new AbortController()
    statsRequest = controller
    const timer = setTimeout(() => controller.abort(), 12000)
    const status = byId('statsStatus')
    status.classList.remove('error')
    status.textContent = '正在读取客户端数据…'
    byId('statsRefresh').disabled = true
    try {
      const response = await api('analytics?days=' + byId('statsDays').value, {signal:controller.signal})
      if (!response.ok) throw new Error('analytics')
      const report = await response.json()
      if (controller === statsRequest) renderStats(report)
    } catch {
      if (controller !== statsRequest) return
      clearStats()
      status.classList.add('error')
      status.textContent = '暂时无法读取客户端数据，请检查连接后刷新。'
    } finally {
      clearTimeout(timer)
      if (controller === statsRequest) {
        statsRequest = null
        byId('statsRefresh').disabled = false
      }
    }
  }

  function switchPanel(stats) {
    if (byId('editorPanel').hidden === stats) return
    if (!staff) {
      byId('tabEditor').setAttribute('aria-pressed', !stats)
      byId('tabStats').setAttribute('aria-pressed', stats)
    }
    byId('editorPanel').hidden = stats
    byId('statsPanel').hidden = !stats
    document.title = (stats ? '客户端分析' : '首页推荐') + ' · 西界运营中心'
    if (stats) loadStats()
    else clearStats()
  }
  if (!staff) {
    byId('tabEditor').onclick = () => switchPanel(false)
    byId('tabStats').onclick = () => switchPanel(true)
  }
  byId('statsDays').onchange = byId('statsRefresh').onclick = loadStats

  if (page) {
    page.onDispose(() => {
      clearInterval(liveTimer)
      statsRequest?.abort()
      statsRequest = null
      byId('approval').close()
    })
    if (page.url.pathname === '/analytics') {
      main.hidden = false
      switchPanel(true)
    } else await request('state')
  } else {
    byId('login').hidden = byId('localBadge').hidden = false
  }
}

if (!document.body.hasAttribute('data-ops-shell')) mountPage(null)
