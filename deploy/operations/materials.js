const states = {unknown:'实际库未核对',match:'三方一致',missing:'实际库缺项',invalid:'实际库记录异常',extra:'仅实际库存在',different:'实际库有差异'}
const artTypes = {image:'原画与实物图',light:'专属灯饰',illustration:'专属插画',symbol:'通用图标'}
const zones = {flowers:'花草位',seat:'座位旁',door:'门前灯饰位'}
const audience = {person:'人物',pet:'宠物',object:'旧物'}
const effects = {keepsake:'留念',prop:'物件',scene:'场景',service:'服务',build:'共建',fuel:'航行'}
const labels = {
  version:'版本',name:'中文名',en:'英文名',cost:'邮资',available:'启用',audience:'对象',effect:'用途',
  category:'分类',render:'旅途模型',icon:'图标标识',stackable:'可叠加',outcome:'中文说明',outcomeEn:'英文说明',
}
const sources = ['客户端','服务初始','实际库']
const issue = row => row.sourceDiff.length || !['match','unknown'].includes(row.state)
const hasDbDiff = row => !['match','unknown'].includes(row.state)
const nameOf = row => row.client ?? row.seed ?? row.active
const delivery = row => !row.seed ? '无初始定义' : !row.direct ? '非人物直送' : row.placement ? '直送 · 可摆放' : '直送 · 存入记录'
const price = row => !row.direct ? '—' : row.seed.cost ? row.seed.cost + ' 邮资' : '免费'
const stateOf = row => row.sourceDiff.length && row.state !== 'extra' ? '客户端与服务需核对' : states[row.state]
function describe(key,value) {
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (key === 'audience') return value.map(v=>audience[v]).join('、')
  if (key === 'effect' && Object.hasOwn(effects,value)) return effects[value]
  return String(value)
}
function element(tag, text, cls) {
  const el = document.createElement(tag)
  if (text != null) el.textContent = text
  if (cls) el.className = cls
  return el
}

function impactSummary(row,changes) {
  const box=element('section',null,'material-impact')
  const relevant=(...fields)=>fields.some(field=>changes.has(field))
  const places=new Set()
  if (relevant('name','en','category','available','audience','source','cost','icon','art','effect','stackable')
      || ['invalid','extra','missing'].includes(row.state)) places.add('礼物列表')
  if (relevant('cost','available','name','en','audience','source','version')) places.add('寄送确认')
  if (relevant('outcome','outcomeEn','effect','name','en')) places.add('新寄件回执')
  if (relevant('art','icon','render','placement')) {
    places.add('礼物预览')
    if (row.placement || changes.has('placement')) places.add('世界摆放')
  }
  const live = row.active
    ? '实际库 v'+row.active.version+' · '+(row.active.available?'已启用':'未启用')
    : states[row.state]
  box.append(element('strong',live))
  if (places.size) box.append(element('p','需核对入口 · '+[...places].join('、')))
  if (changes.size) {
    const list=element('dl',null,'material-differences')
    const special={art:'缺少客户端预览图',placement:'摆放规则不一致',source:'客户端或初始定义缺项'}
    for (const key of changes) {
      if (Object.hasOwn(special,key)) {
        list.append(element('dt','定义'),element('dd',special[key]))
        continue
      }
      if (!Object.hasOwn(labels,key)) continue
      const values=new Map()
      ;[row.client,row.seed,row.active].forEach((record,i)=>{
        if (!record) return
        const value=describe(key,record[key])
        values.set(value,[...(values.get(value)??[]),sources[i]])
      })
      const pair=element('dd')
      for (const [value,from] of values) {
        const line=element('div')
        line.append(element('small',from.join(' / ')),element('span',value))
        pair.append(line)
      }
      list.append(element('dt',labels[key]),pair)
    }
    box.append(list)
  }
  return box
}

export async function mountPage(page) {
  const $ = page.byId
  const fields = ['materialUse','materialArt','materialCheck']
  const query = $('materialQuery')
  const dialog = $('materialRecord')
  const urls = new Map()
  let rows = [], connected = false
  function release() {
    dialog.close()
    for (const url of urls.values()) URL.revokeObjectURL(url)
    urls.clear()
    $('materialList').replaceChildren()
    $('materialBody').replaceChildren()
    rows = []
  }
  page.onDispose(release)
  function image(row) {
    const box = element('span',null,'material-image')
    if (!row.art) { box.textContent = '暂无图'; return box }
    box.dataset.type = row.art.type
    if (!urls.has(row.id)) {
      const bytes = Uint8Array.from(atob(row.art.base64), c=>c.charCodeAt(0))
      const type = row.art.type === 'image' ? 'image/webp' : 'image/svg+xml'
      urls.set(row.id, URL.createObjectURL(new Blob([bytes],{type})))
    }
    const img = element('img')
    img.alt = ''
    img.onerror = () => { box.textContent = '图片异常' }
    img.src = urls.get(row.id)
    box.append(img)
    return box
  }
  function show(row) {
    const item = nameOf(row)
    $('materialTitle').textContent = item?.name ?? row.id
    const top = element('div',null,'material-show')
    const detail = element('div')
    detail.append(element('strong',item?.en ?? '缺少英文名'), element('p',row.id + ' · ' + (row.category?.[0] ?? '未知分类')),
      element('p',delivery(row) + (row.placement ? ' · ' + zones[row.placement[0]] : '')),
      element('p',row.art ? artTypes[row.art.type] : '本版没有对应素材'))
    top.append(image(row),detail)
    let note = stateOf(row) + '。'
    if (row.sourceDiff.length && row.state !== 'extra') note += '先核对客户端和服务的定义与摆放规则。'
    if (!connected) note += '实际库未连接，无法判断当前启用状态。'
    else if (hasDbDiff(row)) note += '核实发布版本和存量目录，保留历史寄件快照。'
    else if (row.activeDirect) note += '当前目录支持人物直送。'
    else note += '当前目录不支持人物直送。'
    const changes = new Set([...row.diff,...row.sourceDiff])
    const priority = ['cost','available','version','name','en',...Object.keys(labels)]
    const fields = [...new Set(priority)].sort((a,b)=>Number(changes.has(b))-Number(changes.has(a)))
    const table = element('table')
    table.id = 'materialComparison'
    const header = table.createTHead().insertRow()
    for (const name of ['核对项', ...sources]) header.append(element('th',name))
    const body = table.createTBody()
    for (const key of fields) {
      const label = labels[key]
      const tr = body.insertRow()
      const heading = element('th',label)
      heading.scope = 'row'
      tr.append(heading)
      ;[row.client,row.seed,row.active].forEach((record,i)=>{
        const td = tr.insertCell()
        td.dataset.label = sources[i]
        td.textContent = record ? describe(key,record[key]) : i !== 2 ? '缺项'
          : !connected ? '未核对' : row.state === 'invalid' ? '记录异常' : '缺项'
        if (i === 2 && key === 'version' && row.state === 'invalid' && row.dbVersion) td.textContent += ' · ' + row.dbVersion
        if (i === 2 && row.diff.includes(key) || i === 0 && row.sourceDiff.includes(key)) td.className = 'changed'
      })
    }
    const original=element('details',null,'material-sources')
    original.append(element('summary','查看三方原值与素材来源'))
    if (row.art) original.append(element('code',row.art.file))
    original.append(table)
    $('materialBody').replaceChildren(top,impactSummary(row,changes),
      element('p',note,'material-tip' + (issue(row) ? ' warn' : '')),original)
    dialog.showModal()
    dialog.scrollTop = 0
  }
  function card(row) {
    const item = nameOf(row)
    const button = element('button',null,'material-entry')
    button.type = 'button'
    button.dataset.gift = row.id
    button.setAttribute('aria-haspopup','dialog')
    const label = element('span',null,'material-name')
    label.append(element('strong',item?.name || '未知礼物'),element('small',item?.en),element('code',row.id))
    const placement = element('span',null,'material-line')
    placement.append(element('span',delivery(row)),element('strong',price(row)))
    const line = element('span',null,'material-line')
    const status = element('span',stateOf(row),'material-state')
    status.dataset.status = issue(row) ? 'warn' : row.state
    line.append(element('span',artTypes[row.art?.type] || '暂无图'),status)
    button.append(image(row),label,placement,line)
    button.onclick = () => show(row)
    return button
  }
  function render() {
    const needle = query.value.trim().toLowerCase()
    const [use,art,check] = fields.map(id=>$(id).value)
    const matches = rows.filter(row => {
      if (needle && ![row.id, ...[row.client,row.seed,row.active].flatMap(v=>[v?.name,v?.en])].some(v=>v?.toLowerCase().includes(needle))) return false
      if (art !== 'all' && art !== row.art?.type) return false
      if (use === 'free' && (!row.direct || row.seed.cost !== 0) || use === 'direct' && !row.direct ||
          use === 'indirect' && (!row.seed || row.direct) || use === 'space' && !(row.direct && row.placement) ||
          use === 'record' && !(row.direct && !row.placement)) return false
      return check === 'all' || check === 'issues' && issue(row) || check === 'source' && row.sourceDiff.length || check === 'live' && hasDbDiff(row)
        || check === 'missing' && row.state === 'missing' || check === 'match' && !issue(row) && row.state === 'match'
    })
    $('materialCount').textContent = '显示 ' + matches.length + ' / ' + rows.length + ' 款'
    $('materialList').replaceChildren(...matches.map(card))
    $('noMaterials').hidden = !!matches.length
  }
  async function read() {
    const feedback = $('materialState')
    $('reviewDiff').hidden = true
    feedback.textContent = '正在核对礼物定义…'
    feedback.dataset.error = 'false'
    $('refresh').disabled = true
    $('materialContent').hidden = true
    release()
    try {
      const response = await page.session.fetch('materials')
      if (!response.ok) throw Error()
      const data = await response.json()
      page.signal.throwIfAborted()
      rows = data.rows
      connected = data.connected
      const when = new Date(data.checkedAt).toLocaleString('zh-CN',{hour12:false})
      const reviewCount = rows.filter(issue).length
      $('reviewDiff').hidden = !reviewCount
      $('reviewDiff').textContent = '查看 ' + reviewCount + ' 款差异'
      const initial = rows.filter(r=>r.seed)
      const direct = initial.filter(r=>r.direct)
      const drift = rows.filter(hasDbDiff)
      const count = rows.filter(r=>r.sourceDiff.length).length
      const result = !connected ? '实际库未连接，当前仅展示本版定义。'
        : drift.length ? '实际库有 ' + drift.length + ' 款需核对。' : '服务初始定义与实际库一致。'
      feedback.textContent = (count ? '客户端与服务有 ' + count + ' 款需核对。' : '客户端与服务初始定义一致。') + result + '　' + when
      feedback.dataset.active = String(connected && !drift.length && !count)
      const totals = [['服务初始目录', initial.length],['可直送人物', direct.length],
        ['其中免费',direct.filter(r=>!r.seed.cost).length],['直送并摆放',direct.filter(r=>r.placement).length]]
      $('materialTotals').replaceChildren(...totals.map(([name,count])=>{
        const group = element('div',name)
        group.append(element('strong',count))
        return group
      }))
      const select = $('materialCheck')
      for (const option of select.options) option.disabled = !connected && !['all','source','issues'].includes(option.value)
      if (select.selectedOptions[0]?.disabled) select.value = 'all'
      render()
      $('materialContent').hidden = false
    } catch {
      if (page.signal.aborted) return
      feedback.dataset.error = 'true'
      feedback.textContent = '暂时无法读取礼物素材，请重新核对。'
    } finally { $('refresh').disabled = false }
  }
  $('closeMaterial').onclick = () => dialog.close()
  query.oninput = render
  for (const id of fields) $(id).onchange = render
  function reset(check) {
    query.value = ''
    for (const id of fields) $(id).value = 'all'
    $('materialCheck').value = check
    render()
  }
  $('reviewDiff').onclick = () => {
    reset('issues')
    $('materialList').querySelector('button')?.focus()
  }
  $('clearMaterials').onclick = () => { reset('all'); query.focus() }
  $('refresh').onclick = read
  await read()
}
