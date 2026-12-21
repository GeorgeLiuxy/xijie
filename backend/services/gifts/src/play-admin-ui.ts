import { deskMarkup, deskStyle, deskScript } from './play-support-ui.js'

// The isolated operator process serves these three resources without a public web root.
export const adminPage = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>支付运营 · Elynear</title><link rel="stylesheet" href="/admin.css"><script defer src="/admin.js"></script></head>
<body>
<header><b><i aria-hidden="true"></i>Elynear</b><span>支付运营</span><div id="identity" hidden><span id="operator"></span><button id="logout">退出</button></div></header>
<main>
<section id="login" hidden>
<small>GOOGLE PLAY</small><h1>登录财务工作台</h1>
<p>请使用启动终端中显示的一次性口令。口令有效期为 5 分钟。</p>
<form id="login-form"><label for="code">登录口令</label><input type="password" id="code" autocomplete="off" required maxlength="64" spellcheck="false">
<button class="primary">进入工作台</button></form>
</section>
<p id="message" role="status" hidden></p>
<section id="workspace" hidden>
<div class="bar"><div><small>GOOGLE PLAY</small><h1>交易与补偿</h1></div><button id="refresh">刷新列表</button></div>
<p id="health" role="status"></p>
${deskMarkup}
<details id="trace" hidden>
<summary>按寄件编号核对礼物与邮资</summary>
<form id="shipment"><label>寄件编号<textarea id="deliveryId" placeholder="回执 → 寄件编号与帮助" rows="1" maxlength="100" required autocomplete="off" spellcheck="false"></textarea></label>
<button id="findDelivery" class="primary">核对寄件</button></form>
<p id="traceStatus" role="status">只需完整寄件编号，无需聊天截图、付款凭证或人物信息。</p>
<div id="traceBody"></div>
</details>
<form id="filters">
<label>处理队列<select id="queue"><option value="all">全部交易</option><option value="approvals">退款待审批</option><option value="refunding">退款执行中</option><option value="review">待人工核查</option><option value="failed">异常补偿</option><option value="delayed">已到重试时间</option><option value="resolved">差额已处理</option></select></label>
<label>环境<select id="mode"><option value="">全部环境</option><option value="live">正式</option><option value="test">测试</option></select></label>
<label>交易状态<select id="state"><option value="">全部状态</option></select></label>
<label class="search">精确查找<input id="search" placeholder="订单、交易、意图、账号 UUID 或 GPA 单号" maxlength="64" autocomplete="off" spellcheck="false"></label>
<button class="primary">查询</button>
</form>
<div class="table"><table><thead><tr><th>创建时间</th><th>交易与订单</th><th>商品</th><th>金额</th><th>交易进度</th><th>下次核查</th><th>尝试</th><th>操作</th></tr></thead><tbody id="rows"></tbody></table></div>
<p id="empty" role="status"></p>
<footer><span id="page"></span><button id="prev">上一页</button><button id="next">下一页</button></footer>
</section>
</main>
<dialog id="inspector" aria-labelledby="title"><div class="bar"><h2 id="title">交易详情</h2><button id="close" aria-label="关闭详情">关闭</button></div>
<div id="facts"></div><div id="operations"></div>
<form id="command" hidden><h3 id="operation"></h3><p id="warning"></p>
<label>处理依据<select id="reason" required></select></label>
<label>脱敏工单编号<input id="ticket" autocomplete="off" placeholder="例如 FIN-1234" maxlength="27" pattern="[A-Z]{2,10}\\-[0-9]{1,16}"></label>
<label id="evidence" hidden><input type="checkbox" id="verified"><span id="attestation"></span></label>
<label><span id="challenge"></span><input id="confirmation" autocomplete="off" required maxlength="8" pattern="[0-9a-f]{8}"></label>
<div class="actions"><button class="primary" id="confirm">确认提交</button><button type="button" id="cancel">取消</button></div>
</form>
<p id="result" role="status" hidden></p><div id="history"></div></dialog>
</body></html>`

export const adminStyle = `
:root{color-scheme:light;font:14px/1.55 system-ui,"Microsoft YaHei",sans-serif;color:#162741;background:#f7f8fb;--line:#dce2ed;--muted:#596980;--blue:#3456bf}
*{box-sizing:border-box}body{margin:0}button,input,select{color:inherit;font:inherit;border:1px solid #cfd7e4;background:white;padding:8px 12px;border-radius:7px;min-height:39px}
button{cursor:pointer;font-weight:550;white-space:nowrap}button:hover{background:#f0f4ff}button:disabled{opacity:.5;cursor:default}:focus-visible{outline:3px solid #8aa6ff;outline-offset:2px}
.primary{background:var(--blue);color:white;border-color:transparent}.primary:hover{background:#23459d}
header,.bar,footer,#identity,.actions,header b{display:flex;align-items:center;gap:12px}
header{padding:16px 5vw;background:white;border-bottom:1px solid var(--line);height:72px}
header b{font:600 25px Georgia,serif;letter-spacing:-.7px}header b:after{content:"";width:1px;height:18px;background:var(--line)}
i{display:block;width:14px;height:22px;transform:rotate(-20deg);border-radius:10px 16px 6px 17px;background:linear-gradient(160deg,#72c5f6,#485dde 60%,#8154db)}
#identity{margin-left:auto;color:var(--muted)}main{max-width:1560px;padding:44px 5vw 65px;margin:auto}#login{max-width:380px;margin:10vh auto 32px}
small{font-size:11px;color:var(--muted);letter-spacing:.16em;font-weight:650}
h1,h2,h3,p{margin:0}h1{font-size:29px;letter-spacing:-.03em;line-height:1.3;margin-top:5px}h2{font-size:22px}h3{font-size:16px;margin:22px 0 12px}
p{color:var(--muted);margin:12px 0;overflow-wrap:anywhere}
#login-form,#command{display:grid;gap:12px}#login-form{margin-top:28px}label{display:grid;gap:5px;color:var(--muted);font-size:13px}input,select{min-width:0;width:100%;color:#142844;font-size:14px}
.bar{justify-content:space-between}.bar button{align-self:center}
#trace{border:1px solid var(--line);background:white;padding:7px 16px;border-radius:12px;margin-top:18px}
#trace summary{padding:10px 0;cursor:pointer;color:var(--blue);font-weight:600}
#shipment{display:flex;align-items:flex-end;flex-wrap:wrap;gap:10px;padding-top:6px}
#shipment label{min-width:0;flex:1 1 350px}
#shipment textarea{min-width:0;width:100%;min-height:44px;font:13px/1.5 monospace;resize:vertical;border:1px solid #cfd7e4;padding:10px 12px;border-radius:7px}
@media(max-width:500px){#shipment textarea{min-height:64px}}
#trace button{min-height:44px}
#traceBody{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,350px),1fr));gap:12px;margin-bottom:10px}
#traceBody article{padding:0 14px 14px;background:#f7f8fb;border-radius:10px;min-width:0}
#traceBody button{margin-top:15px}
#traceBody h3{overflow-wrap:anywhere}
@media(max-width:470px){#traceBody dl{grid-template-columns:1fr;gap:3px}#traceBody dd{margin-bottom:6px}}
#filters{display:flex;flex-wrap:wrap;gap:12px;align-items:end;margin:30px 0 20px}
#filters label{min-width:125px}.search{flex:1 1 310px}
.table{overflow-x:auto;border:1px solid var(--line);border-radius:10px;background:white}
table{border-collapse:collapse;font-variant-numeric:tabular-nums;width:100%;white-space:nowrap;text-align:left}
th,td{padding:14px 16px}th{font-size:12px;color:var(--muted);background:#f0f3f9;font-weight:600}td{border-top:1px solid #edf0f6;font-size:13px}
tr:hover td{background:#f9faff}td button{font-size:13px;color:var(--blue);background:transparent;border:none;min-height:36px}
td span{display:block;color:var(--muted);font-size:12px}footer{margin-top:16px;justify-content:end}footer span{margin-right:auto;color:var(--muted)}
#empty{text-align:center;font-size:15px;padding:28px 0}#empty:empty{display:none}.bad{color:#ad3f1b}.good{color:#10704b}
#message,#result{padding:12px;background:#eef2ff;color:var(--blue);border-radius:8px}
#evidence{display:flex;gap:10px;align-items:flex-start;color:#162741}#evidence input{width:18px;height:18px;min-height:0;margin:1px 0;flex-shrink:0}
#message.bad,#result.bad,#warning{color:#963d1f;background:#fff3e9}#warning{padding:12px;margin:0;border-radius:7px}#message{max-width:760px;margin:0 auto 20px}
dialog{margin:0 0 0 auto;width:min(100%,550px);height:100%;max-height:none;max-width:none;padding:0 26px 40px;border:none;color:inherit;box-shadow:-12px 0 48px #101e4414;overflow:auto;overscroll-behavior:contain}
dialog::backdrop{background:#11234755}dialog .bar{position:sticky;top:0;background:white;border-bottom:1px solid var(--line);padding:20px 0;z-index:1}
dl{display:grid;grid-template-columns:110px 1fr;gap:8px 12px;font-size:13px;margin:0}dt{color:var(--muted)}dd{margin:0;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
#history article{border-top:1px solid var(--line);padding:12px 0;font-size:13px;overflow-wrap:anywhere}#history p{margin:3px 0}.actions{flex-wrap:wrap}#operations{margin-top:22px}
#command{border-top:1px solid var(--line)}#command h3{margin-bottom:0}#command input{font-family:monospace}body:has(dialog[open]){overflow:hidden}
@media(max-width:650px){header{font-size:12px;gap:8px}header b{font-size:20px}header>span{display:none}#identity{gap:8px}main{padding-top:28px}#filters label{flex:1 1 40%;min-width:110px}#filters .search{flex:1 1 100%}#filters button{width:100%}dialog{padding-inline:16px}dl{grid-template-columns:90px 1fr}#message{font-size:13px}}
${deskStyle}
[hidden]{display:none!important}`

export const adminScript = String.raw`
'use strict'
const $ = id => document.getElementById(id)
const states = {verifying:'验单中',pending:'平台待付款',credited:'已发货，待消费',consumed:'已确认',cancelled:'已取消',refunded:'已退款',review:'待人工核查'}
const names = {retry:'重新核查',refund:'发起退款',reject:'拒绝退款',resolve:'登记差额处理',clear_review:'确认未退款并复查'}
const roles = {viewer:'只读',support:'客服',finance:'财务'}
const errors = {
  SUPPORT_CHANGED:'售后已变化，请重新读取。', SUPPORT_EVIDENCE_CHANGED:'处理依据已变化，请重新核对。',
  SUPPORT_TICKET_MISMATCH:'请确认售后尚未结案、由本人接手且对应当前交易。',
  SUPPORT_EVIDENCE_REQUIRED:'此项操作需要独立的外部工单证据，不能使用售后查询编号。',
  SESSION_REQUIRED:'会话已结束，请重新启动工作台。', LOGIN_CODE_EXPIRED:'口令已使用或过期，请重新启动工作台。',
  INVALID_LOGIN_CODE:'登录口令无效。', OPERATOR_PERMISSION_REQUIRED:'当前操作员无此权限。',
  DELIVERY_NOT_FOUND:'查不到这笔寄件。请核对环境及完整寄件编号。', VALIDATION_FAILED:'请核对查询编号、工单编号或确认码。', CONFIRMATION_REQUIRED:'确认码与交易编号不符。',
  IDEMPOTENCY_CONFLICT:'指令编号已使用，请重新核查交易。', NOT_FOUND:'未找到交易，请刷新列表。',
  PLAY_STATE_CHANGED:'订单状态已变化，请刷新后核查。',
  SECOND_REVIEWER_REQUIRED:'须由原审批人以外的另一位财务独立核实并提交。',
  OPERATOR_RETRY_LIMIT:'已达到每小时人工核查上限，请稍后再试。',
  REFUND_REQUIRES_REVIEW:'原批次邮资已使用，请核实余额与处理依据。',
  RESTORE_REVIEW_REQUIRED:'数据恢复后尚未复核，无法执行操作。', OPERATION_UNAVAILABLE:'暂时无法确认操作结果，请核对审计记录。'
}
const warnings = {
  retry:'提交后将重新查询商店状态。只有平台凭据核验通过后，系统才会继续处理。',
  refund:'将向 Google Play 提交全额退款并撤销权益。请核对环境、原始金额和工单。此操作无法撤回。',
  reject:'将拒绝这次用户退款申请，释放对应的预留邮资。请确认审核结论已记录在工单中。',
  clear_review:'仅在 Google Play 明确确认未退款后提交。系统将重新查单，结果吻合才会释放原预留。超时、平台仍在处理或证据不明时不得解除。',
  resolve:'仅在部分退款或已使用邮资的差额已完成线下对账后登记。此操作不会退款、冲正或修改余额。'
}
let traceVersion=0
let csrf, reasons, row, command, filters, cursor, next, pages=[], revision=0, idleTimer, absoluteTimer, sending=false
function el(tag,text,cls) {
  const n = document.createElement(tag)
  if (text != null) n.textContent = text
  if (cls) n.className = cls
  return n
}
function note(id,text='',bad=false) {
  $(id).textContent = text
  $(id).classList.toggle('bad',bad)
  $(id).hidden = !text
}
function clearSession(text='') {
  clearTimeout(idleTimer);clearTimeout(absoluteTimer)
  revision++
  csrf = row = command = reasons = staff = undefined
  resetDesk()
  $('supportDesk').open=false
  $('supportDesk').hidden=true
  $('inspector').close()
  clearTrace()
  $('trace').open=false
  $('trace').hidden=true
  $('shipment').reset()
  for(const id of ['history','facts','rows','operations']) $(id).replaceChildren()
  for(const id of ['filters','command','login-form']) $(id).reset()
  $('identity').hidden = $('workspace').hidden = true
  $('login').hidden = false
  note('message',text,!!text)
  $('code').focus()
}
async function request(path,body={}) {
  const response = await fetch('/api/'+path,{
    method:'POST', credentials:'same-origin', redirect:'error', signal:AbortSignal.timeout(15000),
    headers:{'Content-Type':'application/json',...(csrf?{'X-CSRF-Token':csrf}:{})},body:JSON.stringify(body)
  })
  const value = await response.json()
  if(!response.ok) {
    const code = value.error?.code || 'OPERATION_UNAVAILABLE'
    if (response.status===401 && path!=='login') clearSession(path==='session'?'':errors.SESSION_REQUIRED)
    throw Error(errors[code] || '操作未完成，请核对最新状态。('+code+')')
  }
  if(path!=='logout') {
    clearTimeout(idleTimer)
    idleTimer = setTimeout(()=>clearSession(errors.SESSION_REQUIRED),15*60*1000)
  }
  return value.data
}
async function login(path,body) {
  $('login-form').querySelector('button').disabled=true
  try{
    const data=await request(path,body)
    csrf=data.csrf;reasons=data.reasons
    absoluteTimer=setTimeout(()=>clearSession(errors.SESSION_REQUIRED),Math.max(0,data.remainingMs))
    $('trace').hidden=!['support','finance'].includes(data.operator.role)
    staff=data.operator
    $('supportDesk').hidden=$('trace').hidden
    $('operator').textContent=data.operator.reviewer+' · '+roles[data.operator.role]
    $('code').value=''
    $('login').hidden=true
    $('identity').hidden=$('workspace').hidden=false
    await refresh()
  } catch(error) {
    if(path==='login'||error.message!==errors.SESSION_REQUIRED) clearSession(error.message)
  } finally { $('login-form').querySelector('button').disabled=false }
}
function time(t) {
  if (!t) return '—'
  return new Intl.DateTimeFormat('sv-SE',{dateStyle:'short',timeStyle:'medium',hour12:false}).format(new Date(t))
}
function money(d) { return d.amountMinor==null?'—':(d.currency||'SGD')+' '+(d.amountMinor/100).toFixed(2) }
function progress(d) {
  if(d.reviewActionId)return '等待平台复查'
  if(d.resolution) return '差额已处理'
  if(d.platformReview&&d.status!=='refunded'&&d.status!=='cancelled')return '待 Google Play 审核'
  if(d.status==='review') return states.review
  if(d.status==='refunded') return states.refunded
  if(d.sentAt) return '已提交平台退款'
  if(d.approvedAt) return '退款已批准'
  if(d.requestedAt) return '退款待审批'
  return states[d.status]
}
function mode(d){return d.mode==='live'?'正式':'测试'}
function button(label,fn,cls='') {
  const b=el('button',label,cls);b.type='button';b.onclick=fn;return b
}
function renderList(items) {
  $('rows').replaceChildren()
  for(const d of items) {
    const tr=el('tr')
    function cell(value,sub,cls) {
      const td=el('td',value,cls)
      if(sub) td.append(el('span',sub))
      tr.append(td);return td
    }
    cell(time(d.createdAt),mode(d))
    cell('…'+d.id.slice(-12), d.orderId?'…'+d.orderId.slice(-12):'尚未生成订单')
    cell(d.productId,d.storeSuffix?'GPA …'+d.storeSuffix:null)
    cell(money(d))
    cell(progress(d),d.error,d.error&&!d.resolution?'bad':'')
    cell(d.busy?'执行中':time(d.nextAt))
    cell(d.attempts)
    cell().append(button('查看详情',()=>inspect(d.id)))
    $('rows').append(tr)
  }
  $('empty').textContent=items.length?'':'没有符合条件的交易'
  $('page').textContent='第 '+(pages.length+1)+' 页 · '+items.length+' 笔 · 本地时间'
}
async function loadPage(target,stack) {
  const current=++revision
  $('refresh').disabled=$('prev').disabled=$('next').disabled=true
  $('rows').replaceChildren()
  $('empty').textContent='正在读取交易…'
  $('page').textContent=''
  note('message')
  try {
    const data=await request('list',{...filters,cursor:target})
    if(current!==revision||!csrf)return
    next=data.next;cursor=target;pages=stack
    const h=data.health
    if(h){
      const alert=h.unmatched+h.awaitingReview
      note('health','工作进程上次心跳 '+time(h.workerAt)+' · 撤销清单核对至 '+time(h.throughAt)+(h.oldestDueAt?' · 最早到期任务 '+time(h.oldestDueAt):'')+(h.error?' · '+h.error:'')+
        (alert?' · 平台退款待处理 '+h.awaitingReview+' 笔，未匹配通知 '+h.unmatched+' 条。请在通知后 24 小时内到 Google Play 处理。':''),!!h.error||!!alert)
    }else note('health','未找到撤销清单扫描记录，请核查补偿任务。',true)
    renderList(data.items)
    $('prev').disabled=!pages.length
    $('next').disabled=!next
  } catch(e){ if(current===revision){$('empty').textContent='';note('message',e.message,true)} }
  finally{if(current===revision)$('refresh').disabled=false}
}
function clearTrace() {
  traceVersion++
  $('findDelivery').disabled=false
  $('traceBody').replaceChildren()
  note('traceStatus','只需完整寄件编号，无需聊天截图、付款凭证或人物信息。')
}
function showDelivery(d) {
  const status={in_transit:'运送中',arrived:'已抵达',delivery_failed:'未送到'}[d.status]
  const zone={door:'门前灯饰位',flowers:'花草位',seat:'座位旁'}[d.zone]
  const origin={trial:'试用',promotion:'活动',paid:'购买'}
  const asset={postage:'邮资',inventory:'背包物件',voucher:'赠礼券'}
  const help=d.status==='delivery_failed' ? d.debitId&&!d.reversalId?'寄送失败，尚未核实原扣减已撤销，请核对账本。'
      : d.reversalId?'寄送失败，已记录撤销。退款追回可能影响可用余额，请核对各批次。':'寄送失败，本次未记扣减。'
    : d.status==='in_transit'?'请核对预计抵达时间。送达前不会放入空间。'
    : !zone?'这份礼物保存在礼物记录里，不单独占用摆放位置。'
    : d.newerInZone?'同一位置后来有其他礼物抵达。请从原回执进入人物空间查看这份礼物。'
    :'可从原回执进入人物空间。当前显示还与用户所在世界和客户端版本有关。'
  note('traceStatus',status+' · '+help)
  function add(title,fields) {
    const article=el('article'),dl=el('dl')
    for(const [name,value] of Object.entries(fields))dl.append(el('dt',name),el('dd',value??'—'))
    article.append(el('h3',title),dl)
    $('traceBody').append(article)
    return article
  }
  add(d.name+' × '+d.quantity,{
    '寄件编号':d.id,'寄出时款式':d.giftId+' · v'+d.version,'摆放规则':zone||'保存在礼物记录',
    '受理时间':time(d.createdAt),'预计抵达':time(d.scheduledAt),
    '处理结果':status+' '+time(d.arrivedAt||d.failedAt),'扣减流水':d.debitId,'撤销流水':d.reversalId,
  })
  if(!d.funding.length)add('资产核对',{'记录':d.debitId||d.cost?'缺少对应批次，请复核账本':'本次未扣减资产'})
  d.funding.forEach((line,i)=>{
    const entry=add('来源 '+(i+1)+' · '+origin[line.origin]+asset[line.asset],{
      '使用数量':line.units,'已撤销数量':line.returned,'退款追回数量':line.recaptured,
      '关联订单':line.orderId,'Play 交易':line.purchaseId,
      '交易进度':line.purchaseId?mode(line)+' · '+states[line.paymentStatus]:null,
    })
    if(line.purchaseId)entry.append(button('打开关联交易',()=>inspect(line.purchaseId)))
  })
}
$('deliveryId').oninput=clearTrace
$('deliveryId').onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();$('shipment').requestSubmit()}}
$('trace').ontoggle=()=>{if(!$('trace').open){clearTrace();$('shipment').reset()}}
$('shipment').onsubmit=async e=>{
  e.preventDefault()
  const id=$('deliveryId').value.trim().toLowerCase()
  clearTrace()
  if(!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id))return note('traceStatus','请使用回执里的完整寄件编号。',true)
  const current=traceVersion
  $('findDelivery').disabled=true
  note('traceStatus','正在核对本次寄件使用的批次…')
  try{
    const data=await request('delivery',{id})
    if(!csrf||current!==traceVersion||!$('trace').open)return
    if(data.id!==id)throw Error('寄件编号不一致，请重新核对。')
    showDelivery(data)
  }catch(error){
    if(current===traceVersion){$('traceBody').replaceChildren();note('traceStatus',error.message,true)}
  }finally{if(current===traceVersion)$('findDelivery').disabled=false}
}
function refresh() {
  filters={queue:$('queue').value,mode:$('mode').value,state:$('state').value,search:$('search').value.trim()}
  return loadPage(undefined,[])
}
function facts(title,fields) {
  const dl=el('dl')
  for(const [key,value] of Object.entries(fields))dl.append(el('dt',key),el('dd',value??'—'))
  $('facts').append(el('h3',title),dl)
}
function label(action) {
  if(action==='resolve'&&row.error==='PARTIAL_REFUND')return '核对部分退款并复查'
  return action==='refund'&&row.requestedAt?'批准退款':names[action]
}
function renderDetail(d) {
  row=d
  $('facts').replaceChildren()
  if(d.chargeback)$('facts').append(el('p','平台记录为拒付，请一并核对拒付记录和邮资差额。','bad'))
  if(d.reviewActionId)$('facts').append(el('p','复查已受理，尚未确认最终结果。请以平台复查结果和原批次预留量为准。'))
  else if(d.platformReview&&d.status!=='refunded'&&d.status!=='cancelled')$('facts').append(el('p','请在通知后 24 小时内前往 Google Play 处理平台退款审核。','bad'))
  if(!d.reviewActionId&&!d.resolution&&d.status==='review'&&['REFUND_REVIEW','REFUND_CHECK_REQUIRED','PARTIAL_REFUND'].includes(d.error)){
    $('facts').append(el('p',(d.approvedAt?'必须由原审批人以外的第二位财务复核。':'')+'平台结果尚未核实时，不得解除预留。','bad'))
  }
  facts(mode(d)+'交易 · '+progress(d),{
    '交易编号':d.id,'商店单号尾号':d.storeSuffix,'内部订单':d.orderId,'购买意图':d.intentId,
    '商品':d.productId,'核验金额':money(d),'账号绑定':d.bound?'已关联':'待核实',
    '创建时间':time(d.createdAt),'更新时间':time(d.updatedAt),'已尝试':d.attempts,
    '下次核查':d.busy?'任务执行中':time(d.nextAt),'异常代码':d.error
  })
  facts('发货与退款',{
    '付款时间':time(d.paidAt),'消费确认':time(d.consumedAt),'入账流水':d.creditId,
    '原批次邮资':d.lots?.issued==null?'—':'共 '+d.lots.issued+' · 剩余 '+d.lots.remaining+' · 预留 '+d.lots.reserved,
    '退款申请':time(d.requestedAt),'退款批准':time(d.approvedAt),'最近批准人':d.approver,'发起退款时间':time(d.sentAt),
    '待复查指令':d.reviewActionId,
    '退款记录':d.refund?.id,'冲正流水':d.refund?.debitId,'差额邮资':d.shortfall,'人工处理':d.resolution
  })
  const actions=el('div',null,'actions')
  for(const action of d.allowed) actions.append(button(label(action),()=>begin(action)))
  $('operations').replaceChildren(d.allowed.length?actions:el('p',d.busy?'任务执行中，请稍后重新查询。':'当前状态或权限下没有可执行的操作。'))
  $('operations').hidden=false
  $('history').replaceChildren(el('h3','最近操作 · 最多 50 条'))
  if(!d.history.length) $('history').append(el('p','暂无人工操作'))
  for(const event of d.history) {
    const article=el('article')
    article.append(el('b',names[event.action]+' · '+event.reviewer),el('p',time(event.at)+' · '+event.reasonCode),el('p','指令 '+event.id))
    $('history').append(article)
  }
}
async function inspect(id,message='') {
  const current=++revision
  $('command').hidden=$('operations').hidden=true
  $('facts').replaceChildren(el('p','正在读取交易…'))
  $('history').replaceChildren()
  note('result',message)
  if(!$('inspector').open)$('inspector').showModal()
  $('inspector').scrollTop=0
  try {
    const d=await request('detail',{id})
    if(current===revision&&csrf&&$('inspector').open) renderDetail(d)
  } catch(e){if(current===revision){$('facts').replaceChildren();note('result',e.message,true)}}
}
function begin(action){
  command={action,purchaseId:row.id,id:crypto.randomUUID()}
  if(action==='refund'||action==='reject')command.expectedRequestedAt=row.requestedAt
  if(action==='resolve'&&row.error==='REFUND_SHORTFALL')command.expectedShortfall=row.shortfall
  $('operations').hidden=true
  $('command').hidden=false
  $('command').reset()
  $('operation').textContent=mode(row)+'交易 · '+label(action)+' · '+money(row)
  const partial=action==='resolve'&&row.error==='PARTIAL_REFUND'
  const verify=partial||action==='clear_review'
  $('warning').textContent=(verify&&row.approvedAt?'需由第二位财务独立复核。':'')+(partial?
    '核实平台部分退款金额并完成账外对账后再提交。仅在再次查单仍确认部分退款后，系统才会释放原预留、登记处置。未核实结果不得解除预留。':warnings[action])
  $('evidence').hidden=!verify
  $('verified').required=verify
  $('attestation').textContent=partial?'我已核实部分退款金额，完成账外处理并保留工单证据。':'我已确认平台最终未退款，且工单含可核实的处理依据。'
  const select=$('reason')
  select.replaceChildren(new Option('选择处理依据',''))
  for(const [value,text] of Object.entries(reasons[action])) {
    if(action==='resolve'&&value!==({PARTIAL_REFUND:'partial_reconciled',CHARGEBACK:'chargeback_reconciled',REFUND_SHORTFALL:row.chargeback?'chargeback_shortfall_reconciled':'shortfall_reconciled'})[row.error])continue
    select.add(new Option(text,value))
  }
  $('ticket').required=action!=='retry'
  $('ticket').value=relatedTicket(action,row)
  $('challenge').textContent='输入交易编号末 8 位 '+row.id.slice(-8)+' 确认'
  $('confirm').textContent='确认'+label(action)
  note('result')
  select.focus()
}
$('queue').add(new Option('Google Play 待审核','platform'))
$('queue').add(new Option('等待平台复查','rechecking'))
for(const [id,name] of Object.entries(states)) $('state').add(new Option(name,id))
$('login-form').onsubmit=e=>{e.preventDefault();login('login',{code:$('code').value.trim()})}
$('logout').onclick=async()=>{try{await request('logout')}finally{clearSession('已退出，请重新启动工作台登录。')}}
$('filters').onsubmit=e=>{e.preventDefault();refresh()}
for(const id of ['queue','state','mode']) $(id).onchange=refresh
$('refresh').onclick=refresh
$('prev').onclick=()=>loadPage(pages.at(-1),pages.slice(0,-1))
$('next').onclick=()=>loadPage(next,[...pages,cursor])
$('close').onclick=()=>$('inspector').close()
$('inspector').oncancel=e=>{if(sending)e.preventDefault()}
$('cancel').onclick=()=>{$('command').hidden=true;$('operations').hidden=false;note('result')}
$('command').onsubmit=async e=>{
  e.preventDefault()
  if(sending)return
  const body={...command,ticket:$('ticket').value,reason:$('reason').value,confirmation:$('confirmation').value}
  sending=true
  for(const id of ['close','confirm','cancel'])$(id).disabled=true
  note('result','正在提交指令…')
  try{
    await request('operate',body)
    if(!csrf)return
    await refresh()
    if(csrf)await inspect(body.purchaseId,'指令已受理，最终结果请以交易进度为准。')
  } catch(e){note('result',e.message+' 请先查阅操作记录。指令 '+body.id,true)}
  finally{sending=false;for(const id of ['close','confirm','cancel'])$(id).disabled=false}
}
${deskScript}
login('session',{})
`
