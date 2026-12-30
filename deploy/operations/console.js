'use strict'

// Keep references to the shell and record controls when the record view is detached.
const shell = new Map([...document.querySelectorAll('[id]')].map(node => [node.id,node]))
const byId = id => shell.get(id)
const pageSlot = byId('pageSlot')
const recordPage = byId('workspace')
const panels = byId('panels')
const dialog = byId('passwordDialog')
const lookup = byId('lookup')
const orderSource = byId('orderSource')
const referenceLabels = {id:'订单编号', purchase:'交易编号', ticket:'售后编号'}
const ticket = /^ELY-[1-9][0-9]{11}$/i
const records = byId('records')
const username = byId('username')
const recordId = byId('recordId')
const feedback = byId('feedback')
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const clock = new Intl.DateTimeFormat('zh-CN', {
  timeZone:'Asia/Shanghai', year:'numeric', month:'2-digit', day:'2-digit',
  hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23',
})
const time = value => clock.format(new Date(value))
const labels = {
  active:'正常', restricted:'受限', deletion_pending:'注销中', deleted:'已注销',
  awaiting_payment:'待支付', confirming:'确认中', paid:'已支付', closed:'已关闭',
  not_eligible:'未达发货条件', fulfilled:'已发货',
  users:'查询用户', orders:'查询订单', login:'登录', logout:'退出',
  password:'修改密码', provision:'设置员工账号', disable:'停用员工账号', audit:'查看审计',
  queues_view:'查看处理进度',
  materials_view:'核对礼物素材',
  recommend_save:'保存推荐草稿', recommend_publish:'发布推荐', recommend_stop:'停止推荐',
  recommend_rollback:'回退推荐', theme_save:'保存主题', theme_activate:'切换生效主题',
  analytics:'查询客户端分析', recommend_view:'查看推荐', theme_view:'查看主题',
  login_policy_view:'查看登录设置', login_policy_publish:'发布登录设置', login_policy_rollback:'回退登录设置',
  login_draft_save:'保存登录草稿', login_draft_discard:'丢弃登录草稿',
  memory_status:'查看自动记忆配置', memory_configure:'保存记忆试用配置', memory_enable:'开启记忆提炼',
  memory_pause:'暂停记忆提炼', memory_remove:'清除记忆配置',
  text_status:'查看对话配置', text_save:'保存待测密钥', text_prepare:'调整对话配置', text_test:'测试对话连接',
  text_publish:'发布文字对话', text_pause:'暂停文字对话', text_discard:'放弃待测配置', text_remove:'移除对话密钥',
  privacy_case_read:'查看隐私工单',privacy_case_reply:'回复隐私工单',
  image_list:'查看图片队列', image_evidence:'查看送审图片', image_decide:'审核图片', image_restrict:'撤销图片批准',
  governance_list:'查看治理记录', governance_issue:'作出账号处置', governance_resolve:'处理申诉或解除限制',
  report_list:'查看举报队列', report_evidence:'核对举报证据', report_resolve:'提交审核决定',
  started:'已开始', unknown:'结果待核对',
  success:'成功', failed:'失败', denied:'已拒绝', limited:'已限流',
}
function price(row) {
  const format = new Intl.NumberFormat('zh-CN', {style:'currency',currency:row.currency,currencyDisplay:'code'})
  return format.format(row.amountMinor / 10 ** format.resolvedOptions().maximumFractionDigits)
}
const views = {
  users: {title:'用户查询', label:'用户 ID', recent:'最近注册的用户', summary:'按注册时间查看最近 20 条记录，或按用户 ID 精确查询。', columns:['用户 ID','账号状态','注册时间'], types:['id','code','text'],
    values:row => [row.id, row.status, time(row.createdAt)]},
  orders: {title:'订单查询', label:'订单 ID', recent:'最近订单', summary:'按完整编号精确查询。交易和售后编号只显示已关联的订单。', columns:['订单 ID','用户 ID','订单报价','支付状态','发货状态','下单时间'],
    types:['id','account','text','code','code','text'],
    values:row => [row.id, row.accountId, price(row), row.status, row.fulfillment, time(row.createdAt)]},
  audit: {title:'操作审计', recent:'最近操作', summary:'查看最近 100 条员工操作记录及执行结果。', columns:['操作时间','员工账号','操作','结果'], types:['text','text','code','code'],
    values:row => [time(row.at), row.username, row.action, row.result]},
}

let session = null
let view = 'users'
let filter = ''
let filterSource = 'id'
// History carries an opaque entry key. Record IDs live only in this staff session.
const historyFilters = new Map()
let reading, writing, idle
const updates = typeof BroadcastChannel === 'function' ? new BroadcastChannel('elynear-ops-session') : null

// The standalone editors import this module only on their production routes.
// All requests stay on the staff origin. The session proof never enters storage.
const navigationGroups = [
  ['业务查询', [
    ['tabUsers','用户查询','/#users','M16 20v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2 M14 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M16 4a3.5 3.5 0 0 1 0 7 M17 14a4 4 0 0 1 3 4v2'],
    ['tabOrders','订单查询','/#orders','M6 3h12v18l-3-2-3 2-3-2-3 2z M9 8h6 M9 12h6'],
    ['tabQueues','处理进度','/queues','M2 12h5l3-8 4 16 3-8h5'],
    ['tabStats','客户端分析','/analytics','M4 4v16h16 M8 16v-5 M13 16V6 M18 16v-8'],
  ]],
  ['内容运营', [
    ['tabMaterials','礼物素材','/materials','M4 9h16v11H4z M2 5h20v4H2z M12 5v15 M12 5Q3 4 7 1q3-1 5 4 M12 5q9-1 5-4-3-1-5 4'],
    ['tabEditor','首页推荐','/campaigns','M4 5h16v14H4z M4 10h16 M10 10v9',true],
    ['tabThemes','彼岸主题','/themes','M3 18l6-9 5 6 3-4 4 7z M18 5a2 2 0 1 1-4 0 2 2 0 0 1 4 0',true],
  ]],
  ['审核与治理', [
    ['tabReports','举报审核','/reports','M5 21V4c5-4 9 4 14 0v10c-5 4-9-4-14 0',true],
    ['tabImages','图片审核','/image-reviews','M3 5h18v14H3z M3 16l5-5 4 4 3-3 6 6 M15.5 9h.01',true],
    ['tabGovernance','违规治理','/governance','M12 3l8 3v5c0 5-4 8-8 10-4-2-8-5-8-10V6z M9 12l2 2 4-5',true],
    ['tabPrivacy','隐私工单','/privacy-cases','M4 10l3-6h10l3 6v9H4z M4 12h5l1 3h4l1-3h5',true],
  ]],
  ['系统设置', [
    ['tabLoginSettings','登录与注册','/login-settings','M13 4h6v16h-6 M3 12h12 M10 7l5 5-5 5'],
    ['tabText','AI 对话','/text-settings','M4 4h16v12H9l-5 4z M8 8h8 M8 12h5',true],
    ['tabMemory','自动长期记忆','/memory-settings','M3 5c4-1 7-1 9 1 2-2 5-2 9-1v13c-4-1-7-1-9 1-2-2-5-2-9-1z M12 6v13',true],
    ['tabAudit','操作审计','/#audit','M8 5H5v16h14V5h-3 M8 3h8v4H8z M8 12h8 M8 16h6',true],
  ]],
]

function icon(pathData) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns,'svg')
  svg.setAttribute('viewBox','0 0 24 24')
  svg.setAttribute('width','18')
  svg.setAttribute('height','18')
  svg.setAttribute('fill','none')
  svg.setAttribute('stroke','currentColor')
  svg.setAttribute('stroke-width','1.65')
  svg.setAttribute('stroke-linecap','round')
  svg.setAttribute('stroke-linejoin','round')
  svg.setAttribute('aria-hidden','true')
  svg.classList.add('opsNavIcon')
  const path = document.createElementNS(ns,'path')
  path.setAttribute('d',pathData)
  svg.append(path)
  return svg
}

let navDrawer, menuToggle, locationGroup, locationPage
function mountNavigation() {
  const header = panels.closest('header')
  const skip = document.createElement('a')
  skip.className = 'opsSkip'
  skip.href = '#pageSlot'
  skip.textContent = '跳到工作区'
  skip.onclick = event => {
    event.preventDefault()
    focusPage()
  }
  header.before(skip)
  const brand = header.querySelector('.brand-label, #workspaceName')
  brand.textContent = '运营中心'
  const locationBox = document.createElement('div')
  locationBox.className = 'opsLocation'
  locationGroup = document.createElement('span')
  locationGroup.className = 'opsLocationGroup'
  locationPage = document.createElement('span')
  locationPage.className = 'opsLocationPage'
  locationBox.append(locationGroup, locationPage)
  brand.after(locationBox)

  menuToggle = document.createElement('button')
  menuToggle.id = 'opsMenuToggle'
  menuToggle.type = 'button'
  menuToggle.setAttribute('aria-controls','opsNavDrawer')
  menuToggle.setAttribute('aria-haspopup','dialog')
  menuToggle.setAttribute('aria-expanded','false')
  menuToggle.append(icon('M3 6h18 M3 12h18 M3 18h18'),'菜单')
  panels.parentElement.prepend(menuToggle)

  navDrawer = document.createElement('dialog')
  navDrawer.id = 'opsNavDrawer'
  navDrawer.setAttribute('aria-labelledby','opsDrawerTitle')
  const drawerBar = document.createElement('div')
  drawerBar.className = 'opsDrawerBar'
  const drawerTitle = document.createElement('strong')
  drawerTitle.id = 'opsDrawerTitle'
  drawerTitle.textContent = '工作区导航'
  const close = document.createElement('button')
  close.id = 'opsMenuClose'
  close.type = 'button'
  close.setAttribute('aria-label','关闭菜单')
  close.append(icon('M6 6l12 12 M18 6L6 18'))
  drawerBar.append(drawerTitle, close)
  navDrawer.append(drawerBar)
  document.body.append(navDrawer)
  menuToggle.onclick = () => {
    navDrawer.showModal()
    menuToggle.setAttribute('aria-expanded','true')
    document.body.classList.add('opsMenuOpen')
    close.focus()
  }
  close.onclick = () => navDrawer.close()
  navDrawer.onclose = () => {
    menuToggle.setAttribute('aria-expanded','false')
    document.body.classList.remove('opsMenuOpen')
  }
  navDrawer.onclick = event => {
    if (event.target !== navDrawer) return
    const box = navDrawer.getBoundingClientRect()
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) navDrawer.close()
  }
  const narrow = matchMedia('(max-width:960px)')
  function placeNavigation() {
    if (narrow.matches) navDrawer.append(panels)
    else {
      const wasOpen = navDrawer.open
      if (wasOpen) navDrawer.close()
      header.after(panels)
      if (wasOpen) panels.querySelector('[aria-current=page]')?.focus()
    }
  }
  narrow.addEventListener('change',placeNavigation)
  placeNavigation()
  document.addEventListener('click', followMenuLink)
}

function markNavigation(route) {
  for (const link of panels.querySelectorAll('a')) {
    if (link.getAttribute('href') !== route || link.hidden) {
      link.removeAttribute('aria-current')
      continue
    }
    link.setAttribute('aria-current','page')
    locationGroup.textContent = link.parentElement.querySelector('.opsNavLabel').textContent
    locationPage.textContent = link.textContent
  }
}

function navigation(role) {
  if (!navDrawer) mountNavigation()
  panels.replaceChildren(...navigationGroups.map(([title,items]) => {
    const group = document.createElement('div')
    group.className = 'opsNavGroup'
    group.setAttribute('role','group')
    const heading = document.createElement('p')
    heading.className = 'opsNavLabel'
    heading.id = items[0][0] + 'Group'
    group.setAttribute('aria-labelledby',heading.id)
    heading.textContent = title
    group.append(heading)
    for (const [id,label,href,path,ownerOnly] of items) {
      const link = document.createElement('a')
      link.id = id
      link.className = 'opsNavLink'
      link.href = href
      link.append(icon(path),label)
      link.hidden = !!ownerOnly && role !== 'owner'
      group.append(link)
    }
    group.hidden = !group.querySelector('a:not([hidden])')
    return group
  }))
  panels.classList.add('opsNav')
  panels.hidden = menuToggle.hidden = locationPage.parentElement.hidden = false
  document.body.classList.add('opsWorkspace')
}

// Only the active work area owns requests, controls and leave handlers.
let activePage = null
let activeHref = ''
let activeIndex = 0
let restoringIndex = null
const shellStyle = document.querySelector('link[href="/console.css"]')
const baseStyle = document.querySelector('link[href="/editor.css"]')
// Only static markup and styles are reusable. Each visit mounts fresh controls and requests live data.
const templates = new Map()
const pageStyles = new Map()

function focusPage() {
  const main = pageSlot.querySelector('main:not([hidden])')
  if (main) {
    main.tabIndex = -1
    main.focus({preventScroll:true})
  }
}

function routeKey(url) {
  if (url.pathname !== '/') return url.pathname
  return ['#orders','#audit'].includes(url.hash) ? '/' + url.hash : '/#users'
}

function permitted(url) {
  const key = routeKey(url)
  return [...panels.querySelectorAll('a:not([hidden])')].some(link => link.getAttribute('href') === key)
}

function closePage() {
  if (activePage) {
    const previous = activePage
    activePage = null
    previous.controller.abort()
    for (const cleanup of previous.cleanup) {
      try { cleanup() } catch { console.error('Work area cleanup failed.') }
    }
  }
  clearRows()
  pageSlot.replaceChildren()
  baseStyle.disabled = false
  byId('routeFeedback').hidden = true
}

function followMenuLink(event) {
  const link = event.target.closest('a[href]')
  if (!session || !link || event.defaultPrevented || event.button !== 0 ||
      event.metaKey || event.ctrlKey || event.shiftKey || event.altKey ||
      link.hasAttribute('download') || (link.target && link.target !== '_self')) return
  if (!panels.contains(link) && !pageSlot.contains(link)) return
  const url = new URL(link.href)
  if (url.origin !== location.origin || !permitted(url)) return
  event.preventDefault()
  if (navDrawer.open) navDrawer.close()
  if (url.href === activeHref) return
  if (url.pathname === '/' && location.pathname === '/' && routeKey(url) === '/#'+view) return
  goTo(url)
}

function goTo(url, filterId = '') {
  if (!session || writing || restoringIndex !== null || !permitted(url) || activePage?.leave?.() === false) return
  history.pushState({opsIndex:activeIndex+1},'',url)
  displayRoute(filterId)
}

function onHistory() {
  if (!session) return
  if (navDrawer?.open) navDrawer.close()
  const index = history.state?.opsIndex
  if (restoringIndex !== null && index === restoringIndex) {
    restoringIndex = null
    return
  }
  if (activeHref !== location.href && (writing || activePage?.leave?.() === false)) {
    if (Number.isInteger(index) && activeIndex !== index) {
      restoringIndex = activeIndex
      history.go(activeIndex-index)
    } else history.replaceState({opsIndex:activeIndex},'',activeHref)
    return
  }
  displayRoute()
}

function routeNotice(text, retry = false) {
  byId('routeMessage').textContent = text
  byId('retryRoute').hidden = !retry
  byId('routeFeedback').hidden = !text
}

function makePage(url) {
  const controller = new AbortController()
  const {signal} = controller
  const root = document.createElement('div')
  root.className = 'opsPage'
  const staff = session
  const page = {
    controller, signal, root, url, cleanup:[],
    byId: id => root.querySelector('#' + CSS.escape(id)),
    canLeave(check) { page.leave = check },
    onDispose(callback) { page.cleanup.push(callback) },
    onLogout(callback) { page.exit = callback },
    clearHash() {
      if (activePage !== page) return
      history.replaceState(history.state,'',location.pathname)
      activeHref = location.href
    },
    session: {
      role:staff.role,
      async fetch(path,options = {}) {
        signal.throwIfAborted()
        const headers = new Headers(options.headers)
        if (options.method === 'POST') headers.set('X-CSRF-Token',staff.csrf)
        const response = await fetch('/admin/' + path,{
          ...options, headers, signal:options.signal ? AbortSignal.any([signal,options.signal]) : signal,
          credentials:'same-origin', mode:'same-origin', cache:'no-store', redirect:'error', referrerPolicy:'no-referrer',
        })
        signal.throwIfAborted()
        if (response.status === 401) {
          lock('登录已过期，请重新登录。')
          throw new Error('请重新登录。')
        }
        if (response.ok) activity()
        return response
      },
      logout() { return authenticate('logout',{}) },
    },
  }
  return page
}

function prepareStyle(path) {
  if (pageStyles.has(path)) return pageStyles.get(path)
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = path
  link.media = 'not all'
  const ready = new Promise((resolve,reject) => {
    link.onload = resolve
    link.onerror = () => {
      link.remove()
      pageStyles.delete(path)
      reject(new Error('stylesheet unavailable'))
    }
  })
  const style = {link,ready}
  pageStyles.set(path,style)
  shellStyle.before(link)
  return style
}

async function pageTemplate(page) {
  // Fetch trusted static templates through the same allowlisted URL as deep links.
  const path = page.url.pathname
  if (templates.has(path)) return templates.get(path)
  const response = await fetch(page.url.pathname,{
    headers:{'X-Ops-View':'fragment'},signal:page.signal,
    mode:'same-origin',redirect:'error',cache:'no-store',
  })
  if (!response.ok) throw new Error('page unavailable')
  const template = new DOMParser().parseFromString(await response.text(),'text/html')
  page.signal.throwIfAborted()
  const script = template.head.querySelector('script[src]')?.getAttribute('src')
  if (!template.body.querySelector('main') || !/^\/(?:themes\/)?[a-z-]+\.js$/.test(script) || script === '/console.js') throw new Error('invalid work area')
  const styles = [...template.head.querySelectorAll('link[rel=stylesheet]')].map(link => link.getAttribute('href'))
  const markup = {template,script,styles}
  templates.set(path,markup)
  return markup
}

async function loadPage(page) {
  const {template,script,styles} = await pageTemplate(page)
  const sheets = styles.filter(path => path !== '/editor.css').map(prepareStyle)
  const [module] = await Promise.all([import(script),...sheets.map(sheet => sheet.ready)])
  page.signal.throwIfAborted()
  baseStyle.disabled = !styles.includes('/editor.css')
  for (const {link} of sheets) {
    link.media = 'all'
    page.onDispose(() => { link.media = 'not all' })
  }
  for (const node of [...template.body.children]) {
    if (!node.matches('header,script,#login')) page.root.append(document.importNode(node,true))
  }
  pageSlot.append(page.root)
  await module.mountPage(page)
}

async function displayRoute(filterId) {
  if (!session || writing) return
  let url = new URL(location.href)
  if (!permitted(url) || (url.pathname==='/' && url.hash && '/'+url.hash !== routeKey(url))) {
    history.replaceState(history.state,'','/#users')
    url = new URL(location.href)
  }
  activeIndex = history.state?.opsIndex ?? 0
  if (!Number.isInteger(history.state?.opsIndex)) history.replaceState({...history.state,opsIndex:activeIndex},'')
  activeHref = url.href
  const label = routeKey(url)
  closePage()
  markNavigation(label)
  const name = locationPage.textContent
  document.title = name + ' · 西界运营中心'
  byId('openPassword').hidden = url.pathname !== '/'
  window.scrollTo(0,0)
  if (url.pathname === '/') {
    pageSlot.append(recordPage)
    recordPage.hidden = false
    show(label.slice(2),filterId ?? historyFilters.get(history.state?.opsEntry) ?? '')
    focusPage()
    return
  }
  const page = activePage = makePage(url)
  routeNotice('正在打开' + name + '…')
  try {
    await loadPage(page)
    if (activePage !== page) return
    routeNotice('')
    if (document.activeElement === document.body || panels.contains(document.activeElement)) focusPage()
  } catch {
    if (activePage !== page) return
    closePage()
    routeNotice(name + '暂时无法打开，请重试。',true)
  }
}

async function request(path, controller, data) {
  const timer = setTimeout(() => controller.abort(), 12000)
  try {
    const headers = {}
    if (data) {
      headers['Content-Type'] = 'application/json'
      if (session) headers['X-CSRF-Token'] = session.csrf
    }
    const response = await fetch('/admin/' + path, {
      method:data ? 'POST' : 'GET', headers, body:data && JSON.stringify(data),
      credentials:'same-origin', mode:'same-origin', redirect:'error', cache:'no-store',
      referrerPolicy:'no-referrer', signal:controller.signal,
    })
    const result = await response.json().catch(() => null)
    if (!response.ok) {
      const message = typeof result?.error === 'string' ? result.error : '请求未完成，请重试。'
      throw Object.assign(new Error(message), {status:response.status})
    }
    if (!result) throw new Error()
    return result
  } finally { clearTimeout(timer) }
}
const explain = error => error.status ? error.message : '暂时无法确认结果，请检查连接后再试。'
function clearRows() {
  reading?.abort()
  reading = null
  records.hidden = byId('orderNote').hidden = true
  byId('rows').replaceChildren()
  byId('resultCount').textContent = ''
  byId('copyNotice').textContent = ''
  byId('recordHint').textContent = ''
  byId('recordState').removeAttribute('data-state')
  byId('lookupError').textContent = ''
  recordId.removeAttribute('aria-invalid')
  feedback.textContent = ''
  feedback.classList.remove('error')
}
function lock(message = '') {
  clearTimeout(idle)
  writing?.abort()
  writing = null
  session = null
  closePage()
  activeHref = ''
  restoringIndex = null
  historyFilters.clear()
  filter = ''
  filterSource = 'id'
  recordId.value = ''
  dialog.close()
  byId('changePassword').reset()
  byId('login').reset()
  byId('workspace').hidden = panels.hidden = byId('staff').hidden = true
  if (navDrawer) {
    if (navDrawer.open) navDrawer.close()
    menuToggle.hidden = locationPage.parentElement.hidden = true
  }
  document.body.classList.remove('opsWorkspace','opsMenuOpen')
  byId('operator').textContent = byId('passwordUser').textContent = byId('status').textContent = ''
  byId('login').hidden = false
  byId('loginError').textContent = message
  document.title = '西界运营中心'
  busy(false)
  username.focus()
}
function activity() {
  clearTimeout(idle)
  idle = setTimeout(() => lock('登录已过期，请重新登录。'), 30 * 60_000)
}
function busy(state) {
  for (const group of [byId('staff'),byId('login'),dialog,recordPage]) {
    for (const control of group.querySelectorAll('button,input')) control.disabled = state
  }
}
function enter(result) {
  if (!result.username || !['owner','viewer'].includes(result.role) || !result.csrf) throw new Error()
  const mountMenu = !session || session.role !== result.role
  session = result
  byId('login').reset()
  byId('login').hidden = true
  panels.hidden = byId('staff').hidden = false
  if (mountMenu) navigation(session.role)
  byId('operator').textContent = session.username
  byId('passwordUser').textContent = session.username
  byId('status').textContent = ''
  activity()
}
function render(rows) {
  const model = views[view]
  const fragment = document.createDocumentFragment()
  for (const item of rows) {
    const row = document.createElement('tr')
    model.values(item).forEach((value, index) => {
      const cell = row.insertCell()
      const type = model.types[index]
      cell.dataset.label = model.columns[index]
      if (type === 'account' && uuid.test(value)) {
        const link = document.createElement('button')
        link.className = 'userLink id'
        link.textContent = value
        link.onclick = () => goTo(new URL('/#users',location.origin),value)
        cell.append(link)
      } else if (type === 'id' && uuid.test(value)) {
        const group = document.createElement('div')
        group.className = 'recordKey'
        const id = document.createElement('span')
        id.className = 'id'
        id.textContent = value
        const copy = document.createElement('button')
        copy.className = 'recordCopy'
        copy.textContent = '复制'
        copy.setAttribute('aria-label','复制' + model.label + ' ' + value)
        copy.onclick = async () => {
          const notice = byId('copyNotice')
          try {
            await navigator.clipboard.writeText(value)
            if (copy.isConnected) {
              copy.textContent = '已复制'
              notice.textContent = model.label + ' 已复制。'
            }
          } catch {
            if (copy.isConnected) notice.textContent = '无法复制，请选中完整 ID 后手动复制。'
          }
        }
        copy.onblur = () => { copy.textContent = '复制' }
        group.append(id,copy)
        cell.append(group)
      } else if (type !== 'code') {
        cell.textContent = value ?? '—'
        if (type === 'id') cell.className = 'id'
      } else {
        cell.textContent = Object.hasOwn(labels,value) ? labels[value] : '未知'
        if (['active','paid','success'].includes(value)) cell.className = 'positive'
        if (['failed','denied','limited','restricted'].includes(value)) cell.className = 'negative'
      }
    })
    fragment.append(row)
  }
  byId('rows').replaceChildren(fragment)
  records.hidden = !rows.length
  byId('orderNote').hidden = view !== 'orders' || !rows.length
  byId('resultCount').textContent = rows.length + ' 条'
  byId('recordState').dataset.state = rows.length ? 'ready' : 'empty'
  feedback.textContent = rows.length ? '已加载 ' + rows.length + ' 条记录' : filter ? '没有匹配的记录' : '暂无记录'
  byId('recordHint').textContent = !rows.length && filter
    ? view !== 'orders' ? '核对完整' + model.label + '，或返回最近记录。'
      : filterSource === 'id' ? '请核对完整订单编号。若客户提供的是交易编号，请改选「交易编号」。'
      : '请核对完整' + referenceLabels[filterSource] + '。购买可能仍在确认中，请由支付专员在支付工作台核对，勿让客户重复购买。'
    : ''
}
function orderInput(source) {
  const radio = [...orderSource.querySelectorAll('input')].find(input => input.value === source)
  if (!radio) return
  radio.checked = true
  byId('lookupLabel').textContent = referenceLabels[source]
  recordId.placeholder = source === 'ticket' ? 'ELY- 后接 12 位数字' : '输入或粘贴完整的' + referenceLabels[source]
}
async function read(id, source='id') {
  if (!session || writing) return
  if (view !== 'orders') source='id'
  else {
    if (ticket.test(id)) { source='ticket'; id=id.toUpperCase(); recordId.value=id }
    orderInput(source)
  }
  if (source==='ticket' ? !ticket.test(id) : id ? !uuid.test(id) : source!=='id') {
    byId('lookupError').textContent = source==='ticket' ? '请输入完整售后编号，格式为 ELY- 后接 12 位数字。' :
      '请输入完整的' + (view==='orders'?referenceLabels[source]:views[view].label) + '，共 36 位，包含 4 个连字符。'
    recordId.setAttribute('aria-invalid','true')
    recordId.focus()
    return
  }
  clearRows()
  filter = id
  filterSource = source
  rememberFilter(id)
  byId('refresh').hidden = false
  byId('recent').hidden = !id
  byId('resultsTitle').textContent = id ? '查询结果' : views[view].recent
  const controller = reading = new AbortController()
  byId('recordState').dataset.state = 'loading'
  feedback.textContent = '正在查询…'
  try {
    const result = source === 'id'
      ? await request(view + (id ? '?id=' + encodeURIComponent(id) : ''),controller)
      : await request('orders',controller,{reference:id})
    if (reading !== controller) return
    activity()
    render(result.rows)
  } catch (error) {
    if (reading !== controller) return
    if (error.status === 401) return lock('登录已过期，请重新登录。')
    byId('recordState').dataset.state = 'error'
    feedback.classList.add('error')
    feedback.textContent = explain(error)
  } finally {
    if (reading === controller) reading = null
  }
}
function rememberFilter(id) {
  const existing = history.state?.opsEntry
  if (!id) {
    historyFilters.delete(existing)
    return
  }
  const entry = existing || crypto.randomUUID()
  if (!existing) history.replaceState({...history.state,opsEntry:entry},'')
  historyFilters.set(entry,{id,source:filterSource})
}

function show(next,saved = '') {
  const {id,source} = typeof saved === 'string' ? {id:saved,source:'id'} : saved
  if (!session || writing || (next === 'audit' && session.role !== 'owner')) return
  view = next
  const model = views[view]
  markNavigation('/#' + view)
  byId('status').textContent = ''
  byId('title').textContent = model.title
  byId('viewSummary').textContent = model.summary
  byId('lookupLabel').textContent = model.label || ''
  document.title = model.title + ' · 西界运营中心'
  lookup.hidden = byId('readOnly').hidden = view === 'audit'
  orderSource.hidden = view !== 'orders'
  byId('refresh').hidden = false
  recordId.value = id
  recordId.placeholder = model.label ? '输入或粘贴完整的' + model.label : ''
  records.dataset.view = view
  byId('columns').replaceChildren(...model.columns.map(label => {
    const th = document.createElement('th')
    th.scope = 'col'
    th.textContent = label
    return th
  }))
  read(id,source)
}
async function authenticate(action,data) {
  if (writing) return
  const controller = writing = new AbortController()
  busy(true)
  const message = byId(action === 'password' ? 'passwordError' : action === 'logout' ? 'status' : 'loginError')
  message.textContent = ''
  message.classList.remove('error')
  // Password rotation revokes the old cookie. Never let an earlier lookup's
  // eventual 401 lock the newly authenticated session.
  const resumeRead = action === 'password' && !!reading
  if (action === 'logout' || resumeRead) clearRows()
  try {
    const result = await request(action,controller,data)
    if (writing !== controller) return
    if (action === 'logout') {
      if (result.ok !== true) throw new Error()
      updates?.postMessage('changed')
      history.replaceState(null,'','/')
      return lock()
    }
    enter(result)
    writing = null
    busy(false)
    if (action !== 'session') updates?.postMessage('changed')
    if (action === 'password') {
      dialog.close()
      byId('status').textContent = '密码已更新。'
    } else {
      displayRoute()
    }
  } catch (error) {
    if (writing !== controller) return
    if (action === 'session') return lock(error.status === 401 ? '' : explain(error))
    if (action !== 'login' && error.status === 401) return lock('登录已过期，请重新登录。')
    if (action === 'logout' && activePage) routeNotice('未能确认退出。' + explain(error))
    message.classList.add('error')
    message.textContent = (action === 'logout' ? '未能确认退出。' : '') + explain(error)
  } finally {
    if (writing === controller) {
      writing = null
      busy(false)
    }
    if (resumeRead && session && !writing) read(filter,filterSource)
  }
}
if (username) initConsole()
function initConsole() {
window.addEventListener('popstate',onHistory)
byId('retryRoute').onclick = () => displayRoute()
function editOrderLookup(source) {
  // Stop a late response being shown under a different reference. Refresh is for a submitted lookup.
  clearRows()
  filter = ''
  filterSource = source
  rememberFilter('')
  byId('refresh').hidden = true
  byId('recent').hidden = false
  byId('resultsTitle').textContent = '查询结果'
}
orderSource.onchange = () => {
  const source = orderSource.querySelector(':checked').value
  // The two UUID formats can be corrected without retyping. A ticket is a different format.
  if ((source === 'ticket') !== (filterSource === 'ticket')) recordId.value = ''
  orderInput(source)
  editOrderLookup(source)
}
lookup.onsubmit = event => {
  event.preventDefault()
  read(recordId.value.trim(),view === 'orders' ? orderSource.querySelector(':checked').value : 'id')
}
recordId.oninput = () => {
  if (view === 'orders' && recordId.value.trim() !== filter) editOrderLookup(filterSource)
  byId('lookupError').textContent = ''
  recordId.removeAttribute('aria-invalid')
}
byId('recent').onclick = () => show(view)
byId('refresh').onclick = () => read(filter,filterSource)
byId('login').onsubmit = event => {
  event.preventDefault()
  const password = byId('password').value
  byId('password').value = ''
  authenticate('login',{username:username.value.trim(),password})
}
byId('exit').onclick = () => activePage?.exit ? activePage.exit() : authenticate('logout',{})
byId('openPassword').onclick = () => {
  byId('passwordError').textContent = ''
  dialog.showModal()
}
byId('cancelPassword').onclick = () => dialog.close()
dialog.oncancel = event => { if (writing) event.preventDefault() }
dialog.onclose = () => byId('changePassword').reset()
byId('changePassword').onsubmit = event => {
  event.preventDefault()
  const currentPassword = byId('currentPassword').value
  const newPassword = byId('newPassword').value
  if (newPassword !== byId('confirmPassword').value) {
    byId('passwordError').textContent = '两次输入的新密码不一致。'
    byId('confirmPassword').focus()
    return
  }
  authenticate('password',{currentPassword,newPassword})
}
if (updates) updates.onmessage = () => lock('其他页面的登录状态已更新，请重新登录。')
window.addEventListener('pagehide', () => lock())
window.addEventListener('pageshow',event => { if (event.persisted) authenticate('session') })
authenticate('session')
}
