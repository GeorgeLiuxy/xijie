export async function mountPage(page) {
  const $ = page.byId
  const main=page.root.querySelector('main'), dialog=$('confirm'), photo=$('photo')
  const labels={
    person_photo:'人物照片',post_attachment:'动态配图',conversation_attachment:'聊天图片',gift_delivery_photo:'礼物留影',
    pending:'待审核',approved:'已通过',rejected:'已拒绝',invalidated:'已失效',
    approve:'通过审核',reject:'拒绝使用',restrict:'撤销通过并下架',
    reviewed_safe:'未发现违规',sexual_content:'色情低俗',violent_content:'暴力血腥',child_safety:'危害未成年人',
    privacy_violation:'侵犯隐私',fraud_spam:'欺诈或垃圾广告',confirmed_violation:'其他已确认的违规',uncertain_content:'无法确认安全',
  }
  const violations=['sexual_content','violent_content','child_safety','privacy_violation','fraud_spam','confirmed_violation']
  const impact={
    approve:'通过后系统会再次核验图片和授权，核验成功后图片才可用。',
    reject:'这张图片将无法使用，系统会安排清理文件。此操作无法撤回。',
    restrict:'这张图片将立即停止提供给用户，系统会安排清理文件。此操作无法撤回。',
  }
  const date=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',
    hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
  const stamp=item=>item.id.slice(0,8)+' · '+date.format(new Date(item.createdAt))
  const size=item=>item.width+' × '+item.height
  const option=key=>new Option(labels[key],key)
  let state='pending', cursors=[null], next, current, locked=false, busy=false
  let pending, proof, objectUrl, expiry, generation=0, decisionEdited=false
  const session = page.session
  page.onDispose(() => {
    locked=true
    main.hidden=true
    select(null)
    $('queue').replaceChildren()
  })

  function notice(text,kind=''){
    $('notice').textContent=text
    $('notice').className=kind
  }
  async function request(payload) {
    const response=await session.fetch('image-reviews',{method:'POST',headers:{'Content-Type':'application/json'},
      signal:AbortSignal.timeout(30000),body:JSON.stringify(payload)})
    if(locked)throw Error()
    if(!response.ok) {
      if(response.status===403) {
        select(null)
        $('queue').replaceChildren()
      }
      const value=await response.json().catch(()=>null)
      throw Object.assign(Error(typeof value?.error==='string'?value.error:'暂时无法处理请求。'),{status:response.status})
    }
    if(payload.action==='evidence')return response
    const value=await response.json()
    if(!value?.data || locked)throw Error()
    return value
  }
  async function run(task){
    if(locked||busy)return
    busy=main.inert=true
    main.setAttribute('aria-busy','true')
    notice('')
    $('detailNotice').textContent=''
    try{await task()}
    catch(error){
      if(!locked)notice(error.status===403?'没有审核权限，请重新登录。':error.status?error.message:'暂时无法获取审核记录，请刷新队列。','error')
    }finally{
      busy=main.inert=false
      main.removeAttribute('aria-busy')
    }
  }

  function conceal(){
    decisionEdited=false
    generation++
    clearTimeout(expiry)
    proof=null
    if(dialog.open)dialog.close()
    photo.removeAttribute('src')
    if(objectUrl)URL.revokeObjectURL(objectUrl)
    objectUrl=null
    $('evidence').hidden=$('decision').hidden=true
    $('cover').hidden=!!pending||!['pending','approved'].includes(current?.state)
  }
  function select(item){
    current=item
    pending=null
    conceal()
    $('uncertain').hidden=$('outcome').hidden=$('govern').hidden=true
    $('govern').removeAttribute('href')
    $('detailNotice').textContent=''
    $('desk').hidden=!item
    for(const button of $('queue').children)button.setAttribute('aria-pressed',String(button.dataset.id===item?.id))
    if(!item)return
    $('subject').textContent=labels[item.purpose]
    $('metadata').textContent='编号 '+stamp(item)+' · '+size(item)+' · '+Math.ceil(item.byteSize/1024)+' KB'
    $('state').textContent=labels[item.state]
    $('state').dataset.state=item.state
    $('progress').textContent=item.state==='approved'?'如需撤销审核，请重新查看图片并核实违规原因。':''
    if(['invalidated','rejected'].includes(item.state)){
      $('outcome').hidden=false
      $('result').textContent=(item.state==='rejected'?'审核未通过':item.reasonCode?'审核已撤销':'审核已失效')+
        (item.reasonCode?' · '+labels[item.reasonCode]:'')
      $('explain').textContent=item.governanceEligible?'可根据违规情况单独评估是否需要处置账号。':'此记录不支持发起账号处置。'
      if(item.governanceEligible){
        $('govern').href='/governance#image/'+item.id
        $('govern').hidden=false
      }
    }
  }
  function mayLeave(){
    if(pending)return confirm('处理结果尚未确认。离开后请先核对审核状态，再决定是否继续。')
    return !decisionEdited || confirm('离开并放弃尚未提交的图片审核决定？')
  }
  async function load(filter=state,stack=cursors,selected=current?.id){
    conceal()
    const cursor=stack.at(-1)
    $('reload').textContent='刷新中…'
    let result
    try{result=await request({action:'list',state:filter,...(cursor?{cursor}:{})})}
    finally{$('reload').textContent='刷新队列'}
    state=filter
    cursors=stack
    next=result.meta.nextCursor
    for(const button of $('filters').children)button.setAttribute('aria-pressed',String(button.dataset.state===state))
    $('queue').replaceChildren()
    for(const item of result.data){
      const button=document.createElement('button')
      button.dataset.id=item.id
      const title=document.createElement('b'), info=document.createElement('small')
      title.textContent=labels[item.purpose]+' · '+size(item)
      info.textContent=stamp(item)
      button.append(title,info)
      button.onclick=()=>{
        if(busy||!mayLeave())return
        notice('')
        if(item.id!==current?.id)select(item)
        if(matchMedia('(max-width:760px)').matches)$('desk').focus()
      }
      $('queue').append(button)
    }
    $('empty').textContent=result.data.length?'':'暂无'+labels[state]+'的图片'
    $('pager').hidden=!next&&cursors.length===1
    $('prev').disabled=cursors.length===1
    $('next').disabled=!next
    $('page').textContent='第 '+cursors.length+' 页'
    select(result.data.find(item=>item.id===selected)??result.data[0])
    $('queue').querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest'})
  }
  function choices(){
    const action=$('action').value
    const reasons=action==='approve'?['reviewed_safe']:action==='restrict'?violations:
      action==='reject'?[...violations,'uncertain_content']:[]
    $('reason').replaceChildren(...(reasons.length===1?[]:[new Option('请选择原因','')]),...reasons.map(option))
    $('reason').disabled=reasons.length<=1
    $('impact').textContent=impact[action]||''
    $('impact').dataset.positive=String(action==='approve')
    $('submit').disabled=!action
  }
  async function reveal(){
    const gen=generation, {id,version,byteSize,width,height}=current
    const stale=()=>locked||gen!==generation||document.hidden
    $('reveal').textContent='正在核对…'
    try{
      const res=await request({action:'evidence',id,version})
      if(stale())return
      const receipt=res.headers.get('X-Review-Proof')
      if(!receipt||res.headers.get('X-Review-Version')!==String(version))throw Error()
      const file=await res.blob()
      if(stale())return
      if(file.type!=='image/webp'||file.size!==byteSize)throw Error()
      objectUrl=URL.createObjectURL(file)
      photo.src=objectUrl
      await photo.decode()
      if(stale())return
      if(photo.naturalWidth!==width||photo.naturalHeight!==height)throw Error()
      proof=receipt
      $('cover').hidden=true
      $('evidence').hidden=$('decision').hidden=false
      const revoke=current.state==='approved'
      $('action').replaceChildren(...(revoke?[option('restrict')]:[new Option('请选择决定',''),option('approve'),option('reject')]))
      $('action').disabled=revoke
      choices()
      expiry=setTimeout(()=>{
        conceal()
        $('detailNotice').textContent='查看时间已到，请重新核对图片。'
      },14*60000)
    }catch(error){
      if(error.status===403)throw error
      if(stale())return
      conceal()
      $('detailNotice').textContent=error.status?error.message:'图片加载或核验失败，请刷新队列后重试。'
    }finally{$('reveal').textContent='查看图片'}
  }
  function review(event){
    event.preventDefault()
    if(!current||locked||busy||pending||!proof)return
    const action=$('action').value,reason=$('reason').value
    if(!action||!reason)return
    $('confirmTitle').textContent=labels[action]+' · '+labels[reason]
    $('summary').textContent=labels[current.purpose]+' · '+stamp(current)
    $('consequence').textContent=impact[action]
    $('approve').textContent=action==='approve'?'确认通过':action==='reject'?'确认拒绝':'确认下架'
    $('approve').dataset.restrict=String(action!=='approve')
    dialog.showModal()
  }
  async function submit(){
    if(!pending){
      if(!proof||!dialog.open||document.hidden)return
      const decision=$('action').value
      pending={id:current.id,version:current.version,key:crypto.randomUUID(),reviewProof:proof,
        reasonCode:$('reason').value,...(decision==='restrict'?{action:'restrict'}:{action:'decide',decision})}
      conceal()
    }
    $('retry').textContent='提交中…'
    let result
    try{
      result=(await request(pending)).data
      if(result.id!==pending.id||result.version!==pending.version+1)throw Error()
    }catch(error){
      if(locked||error.status===403)throw error
      if(!error.status||error.status>=500){$('uncertain').hidden=false;return}
      pending=null
      $('uncertain').hidden=true
      conceal()
      $('detailNotice').textContent=error.message
      return
    }finally{$('retry').textContent='重试原决定'}
    const message=result.state==='approved'?'已通过图片审核。图片可用时间以系统核验结果为准。':
      result.state==='rejected'?'已拒绝这张图片。':'已撤销通过并下架图片。'
    select(null)
    $('queue').replaceChildren()
    try{
      await load(state,cursors,null)
      notice(message,'success')
    }catch{notice(message+' 队列未更新，请刷新。','error')}
    $('notice').scrollIntoView({block:'nearest'})
  }

  main.hidden=false
  for(const button of $('filters').children)button.onclick=()=>{
    if(button.dataset.state!==state && mayLeave())run(()=>load(button.dataset.state,[null],null))
  }
  $('reload').onclick=()=>{if(mayLeave())run(()=>load(state,[null],null))}
  $('prev').onclick=()=>{if(mayLeave())run(()=>load(state,cursors.slice(0,-1),null))}
  $('next').onclick=()=>{if(mayLeave()&&next)run(()=>load(state,[...cursors,next],null))}
  $('reveal').onclick=()=>run(reveal)
  $('conceal').onclick=()=>{conceal();$('reveal').focus()}
  $('action').onchange=choices
  $('decision').oninput=()=>{decisionEdited=true}
  $('decision').onsubmit=review
  $('cancel').onclick=()=>dialog.close()
  $('approve').onclick=$('retry').onclick=()=>run(submit)
  page.canLeave(mayLeave)
  document.addEventListener('visibilitychange',()=>{if(document.hidden)conceal()},{signal:page.signal})
  await run(()=>load())
}
