export async function mountPage(page) {
  const $ = page.byId
  const main=page.root.querySelector('main')
  const names={open:'待回复',answered:'已回复',closed:'已结束',deletion:'账号注销',privacy:'隐私问题',access:'查看或导出资料'}
  const time=v=>new Date(v).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})
  let offset=0,current,locked=false,busy=false
  const session = page.session
  page.onDispose(() => {
    locked=true;main.hidden=true;$('cases').replaceChildren();$('messages').replaceChildren();$('response').value=''
  })
  async function request(v){
    const result=await session.fetch('privacy-cases',{method:'POST',body:JSON.stringify(v),headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(12000)})
    const data=await result.json()
    if(locked)throw Error()
    if(!result.ok)throw Error(data.error || '暂时无法读取工单。')
    return data
  }
  async function run(fn){
    if(busy||locked)return
    busy=true;$('notice').textContent='';$('notice').classList.remove('success');$('response').readOnly=true
    main.inert=true
    try{await fn()}
    catch(e){$('notice').textContent=/[\u4e00-\u9fff]/.test(e.message)?e.message:'结果尚未确认，请刷新后核对。'}
    finally{busy=false;main.inert=false;$('response').readOnly=false}
  }
  function show(row){
    current=row;$('desk').hidden=!row
    $('messages').replaceChildren()
    if(!row)return
    $('subject').textContent=names[row.topic]+' · '+names[row.state]
    $('detail').textContent=row.id.slice(0,8)+' · '+(row.locale==='en'?'English':'简体中文')+' · '+time(row.expires)+' 到期'
    for(const m of row.messages){
      const article=document.createElement('article'),b=document.createElement('b'),p=document.createElement('p')
      b.textContent=(m.from==='staff'?'客服':'用户')+' · '+time(m.at)
      p.textContent=m.text;article.append(b,p);$('messages').append(article)
    }
    $('answer').hidden=row.state==='closed'
    for(const btn of $('cases').querySelectorAll('button'))btn.setAttribute('aria-pressed',String(btn.id===row.id))
  }
  async function load(to=offset,selected=current?.id){
    const data=await request({offset:to})
    offset=to
    $('cases').replaceChildren()
    for(const r of data.cases){
      const btn=document.createElement('button')
      btn.id=r.id;btn.textContent=names[r.topic]+' · '+names[r.state]+'\n'+r.id.slice(0,8)+' · '+time(r.updated)
      btn.onclick=()=>run(async()=>{
        if(r.id!==current?.id && !discard())return
        const record=await request({id:r.id})
        if(r.id!==current?.id)$('response').value=''
        show(record)
      })
      $('cases').append(btn)
    }
    if(!data.cases.length)$('cases').textContent='暂无工单'
    $('prev').disabled=offset===0;$('next').disabled=!data.more
    const id=selected || data.cases[0]?.id
    if(!id){show(null);return}
    try{show(await request({id}))}catch(e){show(null);throw e}
  }
  function discard(){return !$('response').value.trim() || confirm('离开这份工单并放弃尚未发送的回复？')}
  function submit(state){
    const text=$('response').value.trim()
    if(!text)return $('response').focus()
    if(!current || !confirm(state==='closed'?'发送回复并结束工单？此操作不会注销用户账号。':'将此回复发送给该工单的持码人？'))return
    run(async()=>{
      const row=await request({state,text,id:current.id,version:current.version})
      $('response').value='';show(row);await load(offset,row.id)
      $('notice').classList.add('success');$('notice').textContent='回复已发布。'
    })
  }

  main.hidden=false
  $('prev').onclick=()=>run(()=>{if(discard()){$('response').value='';return load(Math.max(0,offset-25),null)}})
  $('next').onclick=()=>run(()=>{if(discard()){$('response').value='';return load(offset+25,null)}})
  $('reload').onclick=()=>run(()=>load())
  $('send').onclick=()=>submit('answered')
  $('complete').onclick=()=>submit('closed')
  page.canLeave(discard)
  await run(()=>load())
}
