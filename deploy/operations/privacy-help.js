const $=id=>document.getElementById(id)
const en=new URLSearchParams(location.search).get('locale')==='en'
const t=(zh,eng)=>en?eng:zh
if(en){
  document.documentElement.lang='en'
  document.title='Privacy support · Elynear'
  document.querySelectorAll('[data-en]').forEach(n=>n.textContent=n.dataset.en)
  $('lang').textContent='简体中文'
  $('lang').href='?locale=zh-CN'
  $('policy').href='/v1/policies/privacy?locale=en'
}
let receipt='',current,pending=false,saved=false,submitted=null
const say=(text,ok=false)=>{$('notice').classList.toggle('success',ok);$('notice').textContent=text}
const makeCode=()=>btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).slice(0,43).replaceAll('+','-').replaceAll('/','_')
function tab(create){
  $('create').setAttribute('aria-pressed',String(create))
  $('lookup').setAttribute('aria-pressed',String(!create))
  $('new').hidden=!create
  $('existing').hidden=create
  say('')
}
function clear(){
  receipt='';current=null;saved=false;submitted=null
  for(const id of ['question','code','text','secret'])$(id).value=''
  $('messages').replaceChildren()
  $('entry').hidden=false;$('details').hidden=true
  tab(true)
}
function show(data){
  current=data;$('entry').hidden=true;$('details').hidden=false
  $('secret').value=receipt
  $('state').textContent=({open:t('等待客服回复','Waiting for a reply'),answered:t('客服已回复','Reply received'),closed:t('工单已结束','Request closed')})[data.state]
  $('expires').textContent=t('工单到期日 ','Expires ')+new Date(data.expires).toLocaleDateString(en?'en':'zh-CN')
  $('messages').replaceChildren(...data.messages.map(m=>{
    const row=document.createElement('article'),who=document.createElement('b'),text=document.createElement('p')
    who.textContent=m.from==='user'?t('我','You'):t('西界客服','Elynear support')
    text.textContent=m.text;row.append(who,text);return row
  }))
  $('follow').hidden=data.state!=='answered'
  $('state').scrollIntoView({block:'nearest'})
}
async function act(action){
  if(pending)return
  const req={action}
  if(action==='create'){
    if(!$('question').value.trim())return $('question').focus()
    Object.assign(req,{locale:en?'en':'zh-CN',topic:$('topic').value,text:$('question').value.trim()})
    if(!submitted)submitted={...req,code:makeCode()}
    if(req.text!==submitted.text || req.topic!==submitted.topic)return say(t('上次提交结果待确认，请先凭码查询。','Check your previous request with the code first.'))
    receipt=submitted.code
  } else if(action==='read' && !current){
    receipt=$('code').value.trim();saved=true
  } else if(action==='reply'){
    if(!$('text').value.trim())return $('text').focus()
    Object.assign(req,{text:$('text').value.trim(),version:current.version})
  } else if(action==='forget'){
    if(!confirm(t('永久删除这份工单及回复？账号不受影响。','Permanently delete this request and replies? Your account will be unchanged.')))return
    req.version=current.version
  }
  if(!/^[A-Za-z0-9_-]{43}$/.test(receipt))return say(t('请填写完整的查询码。','Enter the full code.'))
  req.code=receipt
  pending=true
  const controls=document.querySelectorAll('button,select,textarea,#code')
  controls.forEach(el=>el.disabled=true)
  say(t('正在处理…','Working…'))
  try{
    const res=await fetch('/v1/operations/privacy-requests',{method:'POST',mode:'same-origin',redirect:'error',credentials:'omit',
      headers:{'Content-Type':'application/json'},cache:'no-store',body:JSON.stringify(req),signal:AbortSignal.timeout(12000)})
    if(!res.ok){
      if(res.status>=500)throw Error()
      if(action==='create' && res.status!==409)submitted=null
      const errors={400:t('请检查内容，移除密码、验证码和恢复码。','Remove secrets and check your message.'),404:t('工单不存在或已过期。','Invalid or expired code.'),409:t('工单已更新，请刷新后再试。','Refresh before continuing.'),429:t('请求过多，请稍后再试。','Please wait before trying again.')}
      return say(errors[res.status]||t('请稍后再试。','Try again later.'))
    }
    const data=await res.json()
    if(data.removed){clear();return say(t('工单已删除。','Request removed.'),true)}
    if(action==='reply')$('text').value=''
    if(action==='create')saved=false
    submitted=null;show(data);say('')
  }catch{
    if(action==='create'){$('code').value=receipt;tab(false)}
    say(t('结果尚未确认，请保留查询码，稍后查询。','Result unconfirmed. Keep your code and check again.'))
  }finally{pending=false;controls.forEach(el=>el.disabled=false)}
}
$('create').onclick=()=>tab(true)
$('lookup').onclick=()=>tab(false)
$('copy').onclick=async()=>{
  try{await navigator.clipboard.writeText(receipt);saved=true;say(t('已复制，请妥善保管。','Copied. Keep the code private.'),true)}
  catch{$('secret').select();say(t('请手动复制查询码。','Please copy the code manually.'))}
}
$('back').onclick=()=>{if(saved || confirm(t('已保存查询码？离开后需要凭码查询。','Saved your code? You will need it to return.')))clear()}
for(const id of ['submit','read','refresh','reply','forget'])$(id).onclick=()=>act(({submit:'create',refresh:'read'})[id]||id)
window.addEventListener('pagehide',clear)
clear()
