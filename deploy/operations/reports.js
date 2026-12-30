export async function mountPage(page) {
  const $ = page.byId
  const main = page.root.querySelector('main')
  const labels = {
    message:'消息',post:'动态',comment:'评论',contribution:'共同回忆投稿',
    harmful:'有害内容',privacy:'隐私问题',impersonation:'冒用身份',spam:'垃圾内容',other:'其他',
    open:'待审核',reviewing:'处理中',resolved:'已结案',
    dismiss:'不予限制',restrict_visibility:'限制内容可见',
    no_violation:'未发现违规',insufficient_evidence:'依据不足',
  }
  const consequences = {
    message:'将移除这条消息。',
    post:'将限制这条动态的可见范围，并移除关联评论。',
    comment:'将移除这条评论和依赖它的 AI 回复。',
    contribution:'将撤回这份投稿，并撤销对它的收录。',
  }
  const time = new Intl.DateTimeFormat('zh-CN',{
    timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23',
  })
  const caption = item => labels[item.subjectType]+' · '+labels[item.reason]
  const short = id => '#'+id.slice(-8).toUpperCase()
  let status='open', cursors=[null], next, current, busy=false, locked=false
  let proof, expiry, generation=0, pending, missing=false, decisionEdited=false
  const dialog=$('confirm')
  const session = page.session
  page.onDispose(() => {
    locked=true
    main.hidden=true
    reset()
    $('queue').replaceChildren()
    $('result').textContent=''
  })

  function notify(text,kind=''){
    $('notice').textContent=text
    $('notice').className=kind
  }
  function detail(text){
    $('detailNotice').textContent=text
  }
  async function request(payload){
    const response=await session.fetch('content-reports',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify(payload),signal:AbortSignal.timeout(30000),
    })
    const data=await response.json().catch(()=>null)
    if(locked)throw Error()
    if(!response.ok){
      if(response.status===403){
        reset()
        $('queue').replaceChildren()
        $('desk').hidden=true
        current=null
      }
      throw Object.assign(Error(typeof data?.error==='string'?data.error:'暂时无法处理请求。'),{status:response.status})
    }
    if(!data?.data)throw Error()
    return data
  }
  async function run(fn){
    if(locked||busy)return
    busy=true
    main.inert=true
    main.setAttribute('aria-busy','true')
    notify('')
    detail('')
    try{await fn()}
    catch(e){
      if(!locked)notify(e.status?e.message:'暂时无法获取审核记录，请刷新队列。','error')
    }finally{
      main.inert=false
      main.removeAttribute('aria-busy')
      busy=false
    }
  }

  // A reveal is scoped to one report on one visible page. Clear both the content
  // and its authorization when leaving, refreshing, or changing the selection.
  function conceal(){
    generation++
    clearTimeout(expiry)
    proof=null
    missing=false
    if(dialog.open)dialog.close()
    $('preview').textContent=$('source').textContent=$('note').textContent=''
    $('impact').replaceChildren()
    $('consequence').replaceChildren()
    $('decision').hidden=$('evidence').hidden=true
    $('cover').hidden=!!pending
    $('progress').textContent=progressMessage(current)
  }
  function progressMessage(item){
    if(!item||item.status==='resolved')return ''
    if(item.recoveryBlocked)return '这条记录需要恢复核验，暂不能处置。'
    if(item.needsAnotherReviewer)return '原处理人不能复核自己的决定。请由另一位审核员登录并核对原举报。'
    return item.status==='reviewing'?'处置正在执行。仅当原内容已更新时，才可核对新版本并再次限制。':''
  }
  function reset(){
    decisionEdited=false
    pending=null
    $('uncertain').hidden=true
    $('reply').value=''
    $('count').textContent='0 / 500'
    $('action').value=''
    detail('')
    conceal()
  }
  function mayLeave(){
    if(pending)return confirm('处理结果尚未确认。离开后请先核对审核状态，再决定是否继续。')
    return !(decisionEdited || $('reply').value.trim()) || confirm('离开这条举报并放弃尚未提交的处理说明？')
  }
  function select(item){
    reset()
    current=item
    $('desk').hidden=!item
    for(const button of $('queue').children)button.setAttribute('aria-pressed',String(button.dataset.report===item?.id))
    if(!item)return
    $('subject').textContent=caption(item)
    $('state').textContent=labels[item.status]
    $('state').dataset.state=item.status
    $('metadata').textContent='编号 '+short(item.id)+' · '+time.format(new Date(item.createdAt))+' 提交'
    $('appeal').textContent=item.appealOf?'复核申请 · 原举报 '+short(item.appealOf):''
    const resolved=item.status==='resolved'
    $('access').hidden=resolved||item.recoveryBlocked||!!item.needsAnotherReviewer
    $('outcome').hidden=!resolved
    $('resultTitle').textContent=resolved?labels[item.decision]+' · 已反馈给举报人':''
    $('result').textContent=resolved?item.resolution||'没有附加说明。':''
    $('govern').hidden=!resolved||!item.governanceEligible
    if($('govern').hidden)$('govern').removeAttribute('href')
    else $('govern').href='/governance#report/'+item.id
    $('progress').textContent=progressMessage(item)
  }
  async function load(filter=status,stack=cursors,selected=current?.id){
    conceal()
    $('reload').textContent='刷新中…'
    let result
    try{
      const cursor=stack.at(-1)
      result=await request({action:'list',status:filter,...(cursor?{cursor}:{})})
    }finally{$('reload').textContent='刷新队列'}
    status=filter
    cursors=stack
    next=result.meta.nextCursor
    for(const btn of $('filters').children)btn.setAttribute('aria-pressed',String(btn.dataset.status===status))
    $('queue').replaceChildren()
    for(const r of result.data){
      const button=document.createElement('button')
      button.dataset.report=r.id
      const top=document.createElement('span')
      top.className='report-row'
      const title=document.createElement('b')
      title.textContent=caption(r)
      top.append(title)
      if(r.appealOf||r.recoveryBlocked){
        const tag=document.createElement('em')
        tag.textContent=r.recoveryBlocked?'待核验':r.needsAnotherReviewer?'需换人复核':'复核'
        top.append(tag)
      }
      const info=document.createElement('small')
      info.textContent=short(r.id)+' · '+time.format(new Date(r.createdAt))
      button.append(top,info)
      button.onclick=()=>{
        if(r.id===current?.id || !mayLeave())return
        notify('')
        select(r)
        if(matchMedia('(max-width:760px)').matches)$('desk').focus()
      }
      $('queue').append(button)
    }
    $('empty').textContent=result.data.length?'':'暂无'+labels[status]+'的举报'
    $('pager').hidden=!next&&stack.length===1
    $('page').textContent='第 '+stack.length+' 页'
    $('prev').disabled=stack.length===1
    $('next').disabled=!next
    select(result.data.find(r=>r.id===selected)??result.data[0])
    $('queue').querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest'})
  }
  function showImpact(container,action){
    container.replaceChildren()
    if(!action)return
    const restrict=action==='restrict_visibility'
    const subject=document.createElement('strong')
    subject.textContent=caption(current)+' · '+short(current.id)
    const visibility=document.createElement('span')
    visibility.textContent=restrict?consequences[current.subjectType]+'本页无法撤回。':
      (missing?'按依据不足结案，不改变可见范围。':'结案，原内容可见范围不变。')
    const appeal=document.createElement('span')
    appeal.textContent=current.appealOf?'本次为复核，举报人不能再次申请复核。':
      restrict?'限制后，举报人不能就本举报申请复核。':'原内容可核对时，举报人可申请一次复核。'
    container.dataset.restrict=String(restrict)
    container.append(subject,visibility,appeal)
  }
  function reasonChoices(){
    const action=$('action').value
    const reasons=missing?['insufficient_evidence']:action==='dismiss'?['no_violation','insufficient_evidence']:
      action==='restrict_visibility'?['harmful','privacy','impersonation','spam','other']:[]
    $('reason').replaceChildren(...(reasons.length===1?[]:[new Option('请选择','')]),...reasons.map(r=>new Option(labels[r],r)))
    $('reason').disabled=!action
    $('submit').disabled=!action
    showImpact($('impact'),action)
  }
  function choices(){
    const inProgress=current.status==='reviewing'
    if(inProgress&&(!proof||proof.reviewedSourceVersion<=current.sourceVersion))return
    $('action').value=missing?'dismiss':inProgress?'restrict_visibility':''
    $('action').disabled=inProgress||missing
    reasonChoices()
    $('decision').hidden=false
  }
  async function reveal(){
    if(!current || current.needsAnotherReviewer)return
    const gen=generation
    const id=current.id
    $('reveal').textContent='正在核对…'
    try{
      const {data:r}=await request({action:'evidence',id})
      if(gen!==generation||document.hidden)return
      if(r.reportId!==id||r.version!==current.version||r.reason!==current.reason||!r.reviewProof||r.sourceVersion<current.sourceVersion){
        detail('举报或原内容已更新，请刷新队列后重新核对。')
        return
      }
      proof={reviewedSourceVersion:r.sourceVersion,reviewedSourceHash:r.sourceHash,reviewProof:r.reviewProof}
      $('source').textContent=r.text||'没有可展示的文字。'
      $('noteTitle').textContent=current.appealOf?'复核申请说明':'举报人说明'
      $('note').textContent=r.note||'未填写。'
      $('cover').hidden=true
      $('evidence').hidden=false
      $('progress').textContent=r.sourceVersion>current.sourceVersion?'原内容已更新。请根据当前版本重新判断。':progressMessage(current)
      choices()
      expiry=setTimeout(()=>{
        if(!pending){conceal();detail('查看时间已到，请重新核对证据。')}
      },15*60000)
    }catch(e){
      if(e.status===403)throw e
      if(gen!==generation)return
      if(e.status===404&&current.status==='open'){
        missing=true
        $('cover').hidden=true
        $('progress').textContent='原内容或举报记录已不可用。请先刷新核对，仍无法查阅时可按依据不足结案。'
        choices()
      }else detail(e.status?e.message:'暂时无法查看证据，请重试。')
    }finally{$('reveal').textContent='查看举报证据'}
  }
  function review(event){
    event.preventDefault()
    if(locked||busy||pending||!current||current.needsAnotherReviewer||(!proof&&!missing))return
    const choice=$('action').value
    const text=$('reply').value.trim()
    if(!text){detail('请填写给举报人的处理说明。');$('reply').focus();return}
    const restrict=choice==='restrict_visibility'
    if(restrict&&!proof)return
    detail('')
    $('confirmTitle').textContent=labels[choice]+' · '+labels[$('reason').value]
    showImpact($('consequence'),choice)
    $('preview').textContent=text
    $('approve').textContent=restrict?'确认限制可见':'确认结案'
    $('approve').dataset.restrict=String(restrict)
    dialog.showModal()
  }
  async function submit(){
    if(!pending){
      if(!dialog.open)return
      const decision=$('action').value
      pending={action:'resolve',id:current.id,key:crypto.randomUUID(),version:current.version,
        decision,reasonCode:$('reason').value,publicResolution:$('preview').textContent,
        ...(decision==='restrict_visibility'?proof:{})}
      dialog.close()
    }
    $('submit').textContent=$('retry').textContent='提交中…'
    let row
    try{
      const result=await request(pending)
      row=result.data
      if(row.id!==pending.id||!['reviewing','resolved'].includes(row.status)||row.version<=pending.version)throw Error()
    }catch(e){
      if(locked||e.status===403)throw e
      if(!e.status||e.status>=500){
        conceal()
        $('uncertain').hidden=false
        return
      }
      pending=null
      $('uncertain').hidden=true
      if([404,409,412].includes(e.status)||!proof&&!missing)conceal()
      detail(e.message)
      return
    }finally{
      $('submit').textContent='核对处理决定'
      $('retry').textContent='重试原决定'
    }
    const message=row.status==='resolved'?'审核已完成，处理说明已对举报人可见。':'已受理，处置结果请在「处理中」核对。'
    const id=row.id
    select(null)
    $('queue').replaceChildren()
    try{
      await load(status,[null],id)
      notify(message,'success')
    }catch{
      notify(message+' 队列未更新，请刷新。','error')
    }
    $('notice').scrollIntoView({block:'nearest'})
  }

  main.hidden=false
  for(const btn of $('filters').children)btn.onclick=()=>{
    if(btn.dataset.status!==status&&mayLeave())run(()=>load(btn.dataset.status,[null],null))
  }
  $('reload').onclick=()=>{if(mayLeave())run(()=>load())}
  $('prev').onclick=()=>{if(mayLeave())run(()=>load(status,cursors.slice(0,-1),null))}
  $('next').onclick=()=>{if(mayLeave())run(()=>load(status,[...cursors,next],null))}
  $('reveal').onclick=()=>run(reveal)
  $('conceal').onclick=()=>{conceal();detail('证据已收起，重新查看可继续审核。')}
  $('action').onchange=reasonChoices
  $('decision').oninput=()=>{decisionEdited=true}
  $('reply').oninput=()=>{$('count').textContent=[...$('reply').value].length+' / 500'}
  $('decision').onsubmit=review
  $('cancel').onclick=()=>dialog.close()
  dialog.onclose=()=>{
    if(dialog.open)return
    $('preview').textContent=''
    $('consequence').replaceChildren()
  }
  $('approve').onclick=$('retry').onclick=()=>run(submit)
  page.canLeave(mayLeave)
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden)conceal()
  },{signal:page.signal})
  await run(()=>load())
}
