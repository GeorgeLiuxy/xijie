const names={text_reply:'私聊回复',letter_reply:'回信',offline_life:'离线生活',gather_reply:'围坐回复',
  photo_reply:'照片回复',story_branch:'故事分支',encounters:'偶遇计划',chat_push:'设备通知'}
const signals={recent:'近期有心跳',stale:'心跳过期',inactive:'未启用',unseen:'未检测到心跳',
  changing:'状态待确认',interrupted:'恢复检查中断'}
const clock=value=>new Date(value).toLocaleString('zh-CN',{hour12:false})
function age(at,oldest) {
  const seconds=Math.max(0,Math.floor((Date.parse(at)-Date.parse(oldest))/1000))
  if (seconds<60) return '不足 1 分钟'
  if (seconds<3600) return Math.floor(seconds/60)+' 分钟'
  return Math.floor(seconds/3600)+' 小时 '+Math.floor(seconds%3600/60)+' 分钟'
}
function check(row,at) {
  const waitingLong=row.oldest && Date.parse(at)-Date.parse(row.oldest)>=5*60000
  return waitingLong || row.expired>0 || row.failed>0 || ['interrupted','stale','changing'].includes(row.signal) ||
    (row.signal!=='recent' && (row.waiting>0 || row.running>0 || row.plansDue>0))
}
const impact = {
  text_reply:'对话回复', letter_reply:'信件送达', offline_life:'近况更新', gather_reply:'围坐回应',
  photo_reply:'照片回应', story_branch:'故事推进', encounters:'偶遇匹配', chat_push:'通知送达',
}
function priority(row,at) {
  if (!check(row,at)) return 0
  if (row.expired) return 4
  if (['interrupted','stale'].includes(row.signal)) return 3
  if (row.failed) return 2
  return 1
}
function handoff(r,at) {
  const team = r.purpose==='chat_push' ? '通知服务值班人员' : '对话服务值班人员'
  const where = [names[r.purpose],r.purpose,'核对时间 '+clock(at),signals[r.signal],
    r.waiting!==null && '待处理 '+r.waiting, r.expired!==null && '超时 '+r.expired,
    r.failed!==null && '24 小时内失败 '+r.failed, r.oldest && '最早到期 '+clock(r.oldest),
    r.lastSuccess && '最近成功 '+clock(r.lastSuccess), r.seen && '心跳核对 '+clock(r.seen)]
    .filter(Boolean).join(' · ')
  const group=el('div',undefined,'queue-handoff')
  const copy=el('button','复制定位信息','queue-copy')
  copy.type='button'
  copy.setAttribute('aria-label','复制'+names[r.purpose]+'定位信息')
  const note=el('span')
  note.setAttribute('role','status')
  const manual=el('textarea')
  manual.readOnly=true
  manual.hidden=true
  manual.setAttribute('aria-label','手动复制'+names[r.purpose]+'定位信息')
  manual.rows=4
  manual.value=where
  copy.onclick=async()=>{
    try {
      await navigator.clipboard.writeText(where)
      manual.hidden=true
      note.textContent='已复制'
    } catch {
      if (!group.isConnected) return
      manual.hidden=false
      note.textContent='请手动复制下方信息。'
      manual.focus()
      manual.select()
    }
  }
  group.append(el('strong','交给'+team),copy,note,manual)
  return group
}
function guidance(r) {
  const notes=[]
  if (r.signal==='inactive') notes.push('核对本次开放范围。未启用时请勿向用户承诺完成时间。')
  if (r.signal==='unseen') notes.push('先确认这项能力是否计划开放。若已开放，请检查对应处理程序及其连接。')
  if (r.signal==='changing') notes.push('等待下一轮核对。若状态持续不变，请核对发布版本与任务订阅。')
  if (r.signal==='stale' || r.signal==='interrupted') notes.push('核对最近一次进程检查和数据库连接，恢复后再次查看心跳。')
  if (r.expired) notes.push('核对超时任务能否被自动接手，避免让用户重复发送。')
  if (r.failed) notes.push('查对应服务的失败分类和最近恢复情况。')
  if (r.blocked) notes.push('受限可能与授权或内容规则有关，先核实原因。')
  if (r.waiting || r.plansDue) notes.push('再次核对最早等待时间和数量，持续积压时交值班人员排查。')
  if (!notes.length) notes.push(r.scheduled ? '尚未到时的任务可在预计时间后再核对。' : '用户反馈未收到时，另查该次请求的回执。')
  const help={
    gather_reply:'每位回应者各计一次，同一条消息可能对应多个任务。',
    offline_life:'到期计划尚待调度，单列在任务之外。生活检查成功时也可能没有新事件。',
    encounters:'按已开启的计划计数。到时会尝试匹配，双方符合条件才会留下记录。',
    chat_push:'延后可能与静音时段或重试有关。仅统计未过期任务，不记录设备是否收到。心跳按当前通知配置核对。',
    letter_reply:'按下次处理时间计算，包含约在次日的回信。',
  }
  if (help[r.purpose]) notes.push(help[r.purpose])
  return notes.join('')
}
function el(tag,text,cls) {
  const node=document.createElement(tag)
  if (text!==undefined) node.textContent=text
  if (cls) node.className=cls
  return node
}
function item(r,at,opened) {
  const details=el('details')
  details.dataset.queue=r.purpose
  details.dataset.check=String(check(r,at))
  details.open=opened
  const heading=el('summary')
  const title=el('div',undefined,'queue-title')
  title.append(el('strong',names[r.purpose]),el('span',signals[r.signal],'queue-signal'))
  const needsCheck=check(r,at)
  if (needsCheck) title.append(el('span',impact[r.purpose]+'可能延迟','queue-warn'))
  const metrics=el('div',undefined,'queue-counts')
  for (const [name,value] of [['待处理',r.waiting],['稍后处理',r.scheduled],['处理中',r.running],['超时',r.expired]]) {
    if (value===null) continue
    const pair=el('span',name)
    if (name==='超时' && value) pair.className='queue-urgent'
    pair.append(el('b',value))
    metrics.append(pair)
  }
  const summary=el('div',undefined,'queue-age')
  if (r.oldest) summary.append(el('span','最久已等 '+age(at,r.oldest)))
  else if (r.plansDue) summary.append(el('span','到期计划 '+r.plansDue))
  else if (r.next) summary.append(el('span','下次 '+clock(r.next)))
  else summary.append(el('span','暂无等待'))
  if (r.failed || r.blocked) summary.append(el('span','24 小时内失败 '+r.failed+' · 受限 '+r.blocked))
  const latest=r.lastSuccess ? '最近成功 '+clock(r.lastSuccess)
    : r.seen ? '最近核对 '+clock(r.seen) : '尚无最近处理记录'
  summary.append(el('span',latest))
  if (needsCheck) summary.append(el('span','只读 · 可复制定位信息','queue-mode'))
  heading.append(title,metrics,summary)
  const body=el('div',undefined,'queue-info')
  const table=el('dl')
  const add=(label,value)=>table.append(el('dt',label),el('dd',value))
  const managed=['text_reply','letter_reply','offline_life'].includes(r.purpose)
  add(managed?'进程最近核对':'最近心跳',r.seen?clock(r.seen):'暂无记录')
  if (r.oldest) add('最早到期',clock(r.oldest))
  if (r.next) add('下次预计',clock(r.next))
  if (r.retried!==null) add('排队中已尝试过',r.retried)
  if (r.plansDue!==null) add('到期生活计划',r.plansDue)
  if (r.failed!==null) {
    add('24 小时内失败',r.failed)
    add('24 小时内受限',r.blocked)
    add('24 小时内最近成功',r.lastSuccess?clock(r.lastSuccess):'暂无记录')
  } else add('完成情况','该项未统计成功与失败')
  const action=el('div',undefined,'queue-advice')
  action.append(el('p',guidance(r)))
  if (needsCheck) action.append(handoff(r,at))
  body.append(action,table)
  details.append(heading,body)
  return details
}

export async function mountPage(page) {
  const $=page.byId
  let timer
  let opened=new Set()
  function filter() {
    const cards=[...$('queueList').children]
    for (const node of cards) node.hidden=$('attention').checked && node.dataset.check!=='true'
    $('nothingPending').hidden=cards.some(node=>!node.hidden)
  }
  function clear() {
    clearTimeout(timer)
    $('queueContent').hidden=true
    $('queueList').replaceChildren()
    $('queueTotals').replaceChildren()
  }
  async function read() {
    if ($('queueList').childElementCount) {
      opened=new Set([...$('queueList').querySelectorAll('details[open]')].map(node=>node.dataset.queue))
    }
    clear()
    $('refresh').disabled=true
    const status=$('queueState')
    status.dataset.alert='false'
    status.textContent='正在核对…'
    try {
      const response=await page.session.fetch('queues')
      if (!response.ok) throw Error()
      const {at,rows}=await response.json()
      page.signal.throwIfAborted()
      const counters=[
        ['需排查',rows.filter(r=>check(r,at)).length],
        ['有任务待处理',rows.filter(r=>r.waiting || r.plansDue).length],
        ['有任务超时',rows.filter(r=>r.expired).length],
      ]
      for (const [label,count] of counters) {
        const stat=el('div',label)
        stat.append(el('strong',count+' 项'))
        $('queueTotals').append(stat)
      }
      const ordered=[...rows].sort((a,b)=>priority(b,at)-priority(a,at))
      for (const row of ordered) $('queueList').append(item(row,at,opened.has(row.purpose)))
      filter()
      status.textContent='核对时间 '+clock(at)+' · 本地时间 · 手动刷新'
      $('queueContent').hidden=false
      timer=setTimeout(()=>{
        status.dataset.alert='true'
        status.textContent='这份记录来自 '+clock(at)+'。已超过 1 分钟，请重新核对当前进度。'
      },60000)
    } catch {
      if (page.signal.aborted) return
      clear()
      status.dataset.alert='true'
      status.textContent='暂时无法核对处理进度。请查看对话服务和内部连接后重试。'
    } finally { $('refresh').disabled=false }
  }
  page.onDispose(clear)
  $('attention').onchange=filter
  $('refresh').onclick=read
  await read()
}
