// Composed into the existing, same-origin Play admin page and script. The
// server checks both the operator's role and the version on each operation.
export const deskMarkup = String.raw`
<details id="supportDesk" hidden>
<summary>支付售后 · 接手与跟进</summary>
<form id="caseSearch">
<label>跟进队列<select id="caseFilter">
<option value="open">全部待处理</option><option value="mine">我接手的</option>
<option value="overdue">已到复查时间</option><option value="closed">已结案</option>
</select></label>
<label>按完整售后编号跨队列查找<input id="caseTicket" placeholder="ELY- 后接 12 位数字" maxlength="20" autocomplete="off" spellcheck="false"></label>
<button class="primary">查询售后</button>
</form>
<p id="caseStatus" role="status"></p>
<div id="casePanels">
<div id="caseIndex"><div id="caseList"></div><div class="actions" id="casePaging"></div></div>
<article id="caseDetail" tabindex="-1" aria-label="售后详情" hidden></article>
</div>
</details>`
export const deskStyle = `
#supportDesk{border:1px solid var(--line);background:white;padding:7px 16px;border-radius:12px;margin-top:18px}
#supportDesk summary{padding:10px 0;cursor:pointer;color:var(--blue);font-weight:600}
#caseSearch{display:flex;align-items:flex-end;flex-wrap:wrap;gap:10px;padding-top:6px}
#caseSearch label{flex:1 1 190px;min-width:0;max-width:360px}
#supportDesk :is(button,select,input){min-height:44px}
#supportDesk button{white-space:normal;overflow-wrap:anywhere}
#caseList{display:grid;gap:8px;max-height:58vh;overflow:auto;padding:3px}
#caseList button{display:grid;text-align:left;gap:4px;min-width:0}
#caseList button[aria-pressed=true]{border-color:var(--blue);background:#eef2ff}
#caseList span{font-size:13px;font-weight:400;color:var(--muted)}
#caseList .bad{color:#ad3f1b}
#casePanels{display:grid;grid-template-columns:minmax(240px,1fr) minmax(0,2fr);align-items:start;gap:18px;margin-bottom:12px}
#caseDetail{background:#f7f8fb;padding:16px;border-radius:10px;min-width:0;overflow-wrap:anywhere}
#caseDetail:focus{outline:none}
#caseDetail h3{margin:0 0 12px;text-wrap:balance}
#caseDetail .actions,#casePaging{margin-top:12px;gap:8px}
#caseDetail ol{padding-left:22px;margin:0;font-size:13px}
#caseDetail li{padding:3px}
#caseDetail .confirmCase{border-block:1px solid var(--line);padding-bottom:12px;margin-top:12px}
@media(max-width:780px){#casePanels{grid-template-columns:minmax(0,1fr)}#caseList{max-height:34vh}}
@media(max-width:470px){#caseDetail dl{grid-template-columns:1fr;gap:3px}#caseDetail dd{margin-bottom:6px}}
`
export const deskScript = String.raw`
const caseIssues={missing:'未收到邮资',balance:'余额核对',refund:'退款进度',delivery:'寄件核对'}
const caseStates={received:'待接手',checking:'核对中',waiting:'稍后复查',finance:'财务核对',resolved:'已结案'}
const caseResults={no_refund:'核对时未查到退款申请',released:'退款未完成，预留已解除',credited:'原订单已入账',cancelled:'商店已取消购买',refunded:'商店退款已核实',reviewed:'财务已完成核对',delivered:'礼物已抵达',returned:'寄件未送达，已撤销扣减'}
const caseEvents={open:'新申请',reopen:'重新核对',claim:'接手',release:'退回本组队列',handoff:'转交',wait:'稍后复查',resolve:'结案'}
let staff, selectedCase, caseQuery, caseCursor, casePages=[], caseVersion=0, savingCase=false
function resetDesk(){
  caseVersion++
  savingCase=false
  selectedCase=caseQuery=caseCursor=undefined
  casePages=[]
  for(const id of ['caseList','casePaging','caseDetail'])$(id).replaceChildren()
  $('caseDetail').hidden=true
  caseButtons($('supportDesk'),false)
  $('caseSearch').reset()
  note('caseStatus')
}
function canShowCase(generation){
  return csrf&&staff&&generation===caseVersion&&!$('supportDesk').hidden&&$('supportDesk').open
}
function relatedTicket(action,d){
  const c=selectedCase
  return c && !c.outcome && c.purchaseId===d.id && c.assignee===staff?.reviewer && c.team===staff.role &&
    (action==='retry'||action==='refund'&&d.requestedAt) ? c.ticket : ''
}
function caseButtons(container,disabled) {
  for(const b of container.querySelectorAll('button,select,input'))b.disabled=disabled
}
function caseRow(c) {
  const b=button(mode(c)+' · '+c.ticket+' · '+caseIssues[c.issue],()=>showCase(c.purchaseId))
  b.dataset.reference=c.ticket
  b.setAttribute('aria-pressed',String(c.purchaseId===selectedCase?.purchaseId))
  b.append(el('span',roles[c.team]+' · '+(c.assignee||'未接手')+' · '+(c.outcome?caseResults[c.outcome]:caseStates[c.status])))
  b.append(el('span',c.outcome?'结案 '+time(c.updatedAt):(c.overdue?'已到复查时间 ':'复查 ')+time(c.nextCheckAt),c.overdue?'bad':''))
  return b
}
async function listCases(before,pages=[],retain=false){
  if(savingCase)return
  if(!retain){
    selectedCase=undefined
    $('caseDetail').hidden=true
    $('caseDetail').replaceChildren()
  }
  const generation=++caseVersion
  $('caseList').replaceChildren()
  $('casePaging').replaceChildren()
  note('caseStatus','正在查询售后…')
  try{
    const data=await request('cases',{...caseQuery,before})
    if(!canShowCase(generation))return
    caseCursor=before
    casePages=pages
    $('caseList').replaceChildren(...data.items.map(caseRow))
    if(pages.length)$('casePaging').append(button('上一页',()=>listCases(casePages.at(-1),casePages.slice(0,-1))))
    if(data.next)$('casePaging').append(button('下一页',()=>listCases(data.next,[...casePages,caseCursor])))
    note('caseStatus',data.items.length?'本页 '+data.items.length+' 条。按最早申请排序，复查时间仅供内部跟进。':'当前条件下没有售后记录。')
  }catch(e){if(canShowCase(generation))note('caseStatus','无法读取队列。'+e.message,true)}
}
function searchCases(){
  if(savingCase)return
  const ticket=$('caseTicket').value.trim().toUpperCase()
  if(ticket&&!/^ELY-[1-9][0-9]{11}$/.test(ticket)){
    resetDesk()
    $('caseTicket').value=ticket
    $('caseTicket').focus()
    return note('caseStatus','请填写完整的售后编号。',true)
  }
  caseQuery={ticket,filter:$('caseFilter').value}
  return listCases()
}
$('caseSearch').onsubmit=e=>{e.preventDefault();searchCases()}
$('caseFilter').onchange=()=>{$('caseTicket').value='';searchCases()}
$('supportDesk').ontoggle=()=>{
  if(!$('supportDesk').open)resetDesk()
  else if(staff&&!$('supportDesk').hidden)searchCases()
}
function renderCase(c,message) {
  const box=$('caseDetail')
  const heading=el('h3',c.ticket+' · '+caseIssues[c.issue])
  const detail=el('dl')
  const add=(label,value)=>detail.append(el('dt',label),el('dd',value))
  add('环境',mode(c)+'交易')
  add('状态',c.outcome?'已结案 · '+caseResults[c.outcome]:caseStates[c.status])
  add('负责',roles[c.team]+' · '+(c.assignee||'待接手'))
  add('申请时间',time(c.openedAt))
  if(!c.outcome)add(c.overdue?'已到复查时间':'下次复查',time(c.nextCheckAt))
  add('交易编号',c.purchaseId)
  if(c.deliveryId)add('寄件编号',c.deliveryId)
  const refs=el('div',null,'actions')
  refs.append(button('打开关联交易',()=>inspect(c.purchaseId)))
  if(c.deliveryId)refs.append(button('核对这份寄件',()=>{
    $('trace').open=true
    clearTrace()
    $('deliveryId').value=c.deliveryId
    $('shipment').requestSubmit()
    $('trace').scrollIntoView({block:'start'})
    $('deliveryId').focus({preventScroll:true})
  }))
  refs.append(button('刷新此单',()=>showCase(c.purchaseId)))
  const actions=el('div',null,'actions'), confirm=el('div')
  function offer(event,outcome) {
    const label=event==='resolve'?'结案 · '+caseResults[outcome]:event==='handoff'?'转交'+roles[c.team==='finance'?'support':'finance']:
      event==='claim'&&c.assignee?'接替跟进':caseEvents[event]
    const choice=button(label,()=>{
      if(event==='claim'&&!c.assignee)return saveCase(c,event)
      confirm.className='confirmCase'
      const prompt=el('p',c.ticket+' · '+label+'？'+(outcome?'用户将看到这项处理结果。':'')+'只更新售后，不执行退款或补发。')
      const buttons=el('div',null,'actions')
      const ok=button(event==='resolve'?'确认结案':'确认'+label,()=>saveCase(c,event,outcome),'primary')
      buttons.append(ok,button('取消',()=>{confirm.replaceChildren();confirm.className='';choice.focus()}))
      confirm.replaceChildren(prompt,buttons)
      ok.focus()
    },event==='claim'?'primary':'')
    actions.append(choice)
  }
  for(const event of c.allowed)if(event!=='resolve')offer(event)
  if(c.allowed.includes('resolve'))for(const outcome of c.outcomes)offer('resolve',outcome)
  box.replaceChildren(heading,detail,refs)
  if(message)box.append(el('p',message,'good'))
  if(!c.outcome){
    const instructions= !c.allowed.length?'由对应组别的经办人继续处理。':
      c.assignee&&!c.outcomes.length?'当前记录无法支持结案。请核实关联交易或寄件，之后刷新此单。':'请先核对记录。售后申请不代表用户请求退款。'
    box.append(el('p',instructions),actions,confirm)
  }
  const history=el('details'), list=el('ol')
  history.append(el('summary','处理历史 · 最近 '+c.history.length+' 次'),list)
  for(const h of c.history)list.append(el('li',time(h.at)+' · '+(h.actor?roles[h.role]+' '+h.actor:'用户')+' · '+
    caseEvents[h.event]+(h.event==='handoff'?'至'+roles[h.team]:'')+' · '+caseIssues[h.issue]+(h.outcome?' · '+caseResults[h.outcome]:'')))
  box.append(history)
  box.focus({preventScroll:true})
  box.scrollIntoView({block:'nearest'})
}
async function showCase(purchaseId,message=''){
  if(savingCase)return
  const generation=++caseVersion
  selectedCase=undefined
  $('caseDetail').hidden=false
  $('caseDetail').replaceChildren(el('p','正在读取售后…'))
  note('caseStatus','核对售后时请同时确认交易环境。')
  try{
    const c=await request('followup',{purchaseId})
    if(!canShowCase(generation))return
    if(c.purchaseId!==purchaseId)throw Error('关联交易不一致，请重新查询。')
    selectedCase=c
    renderCase(c,message)
    for(const b of $('caseList').children)b.setAttribute('aria-pressed',String(b.dataset.reference===c.ticket))
  }catch(e){
    if(canShowCase(generation))$('caseDetail').replaceChildren(el('p',message+' 无法读取最新记录。'+e.message,'bad'),button('重新读取',()=>showCase(purchaseId)))
  }
}
async function saveCase(c,event,outcome){
  if(savingCase||selectedCase!==c)return
  const generation=++caseVersion
  savingCase=true
  caseButtons($('supportDesk'),true)
  note('caseStatus','正在更新售后，请勿重复提交。')
  try{
    const data=await request('respond',{purchaseId:c.purchaseId,id:crypto.randomUUID(),version:c.version,event,outcome})
    if(!canShowCase(generation))return
    if(data.purchaseId!==c.purchaseId||data.version<=c.version)throw Error('请先查询最新记录。')
    savingCase=false
    caseButtons($('supportDesk'),false)
    await showCase(c.purchaseId,'已更新售后。')
    if(selectedCase?.purchaseId===c.purchaseId && caseVersion===generation+1)await listCases(caseCursor,casePages,true)
  }catch(e){
    if(!canShowCase(generation))return
    savingCase=false
    selectedCase=undefined
    caseButtons($('supportDesk'),false)
    note('caseStatus','请先查询最新记录，避免重复提交。',true)
    $('caseDetail').replaceChildren(el('p',e.message,'bad'),button('重新读取',()=>showCase(c.purchaseId)))
  }
}
`
