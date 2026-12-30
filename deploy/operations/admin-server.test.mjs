import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { startAdmin } from './admin-server.mjs'
import { openAdminStore } from './admin-store.mjs'

async function setup(t,query=async()=>({rows:[]}),options={}) {
  const dir=await mkdtemp(join(tmpdir(),'elynear-admin-http-'))
  const file=join(dir,'staff.sqlite')
  const ops=openAdminStore(file)
  const password=randomUUID()
  await ops.provision('manager','owner',password)
  await ops.provision('staff','viewer',password)
  const app=await startAdmin({file,query,...options})
  t.after(async()=>{ await app.close(); ops.close(); await rm(dir,{recursive:true,force:true}) })
  const get=(path,headers={})=>fetch(app.url+path,{headers})
  const post=(path,data,headers={})=>fetch(app.url+path,{method:'POST',headers:{
    origin:app.url,'content-type':'application/json',...headers},body:JSON.stringify(data)})
  async function login(username='manager') {
    const res=await post('/admin/login',{username,password})
    assert.equal(res.status,200)
    const raw=res.headers.get('set-cookie')
    assert.match(raw,/^__Host-elynear_ops=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; Secure; SameSite=Strict$/)
    const body=await res.json()
    assert.deepEqual(Object.keys(body).sort(),['csrf','role','username'])
    return {cookie:raw.split(';')[0],'x-csrf-token':body.csrf}
  }
  return {ops,password,get,post,login,url:app.url}
}
test('login policy is isolated and optional, with a private owner-only mutation path',async t=>{
  const secret='d'.repeat(64)
  const path='/admin/login-policy'
  const platforms=['android','ios','web']
  const policy={maintenance:false,resetEnabled:false,preferred:'auto',registration:'open',
    channels:['sms','password','apple','wechat','google','guest'].map(id=>({id,enabled:id==='guest',platforms}))}
  const data={revision:1,policy,referralsEnabled:false,
    availability:{guest:platforms,reset:[],sms:[],password:[],apple:[],wechat:[],google:[]},
    history:[{revision:0,actor:'system',createdAt:new Date().toISOString(),token:'omitted'}],internal:'private setting'}
  const calls=[]
  let reply=()=>Response.json({data})
  const loginPolicyFetch=async(url,options)=>{
    calls.push({url,...options})
    return reply()
  }
  const {get,post,login}=await setup(t,undefined,{loginPolicyToken:secret,loginPolicyFetch})
  const owner=await login(),viewer=await login('staff')
  for (const asset of ['/login-settings','/login-settings.css','/login-settings.js']) {
    const res=await get(asset)
    assert.equal(res.status,200)
    assert.equal(res.headers.get('cache-control'),'no-store')
    assert(!(await res.text()).includes(secret))
  }
  const change={expectedRevision:0,policy}
  assert.equal((await get(path)).status,401)
  assert.equal((await post(path,change,{cookie:owner.cookie})).status,403)
  assert.equal((await post(path,change,{...owner,origin:'https://evil.example'})).status,403)
  assert.equal((await post(path,change,viewer)).status,403)
  assert.equal((await post(path,{...change,actor:'root'},owner)).status,400)
  assert.equal((await post(path,{...change,policy:{...policy,token:'fake'}},owner)).status,400)
  assert.equal(calls.length,0)
  const state=await (await get(path,viewer)).json()
  assert.deepEqual(state.policy,policy)
  assert.equal(state.internal,undefined)
  assert.equal(state.history[0].token,undefined)
  assert.equal((await post(path,change,owner)).status,200)
  const rollback={expectedRevision:1,rollbackRevision:0}
  assert.equal((await post(path,rollback,owner)).status,200)
  assert.deepEqual(JSON.parse(calls[1].body),{...change,actor:'manager'})
  assert.deepEqual(JSON.parse(calls[2].body),{...rollback,actor:'manager'})
  for (const item of calls) {
    assert.equal(item.url,'http://127.0.0.1:3101/internal/v1/login-policy')
    assert.equal(item.headers.Authorization,'Bearer '+secret)
    assert.equal(item.headers.cookie,undefined)
    assert.equal(item.redirect,'error')
  }
  reply=()=>Response.json({error:{message:'版本冲突，请刷新。'}},{status:409})
  const stale=await post(path,change,owner)
  assert.equal(stale.status,409)
  assert.equal((await stale.json()).error,'版本冲突，请刷新。')
  reply=()=>Response.json({data:{...data,secret}})
  assert.equal((await get(path,viewer)).status,503)
  reply=()=>{throw Error('private upstream detail')}
  const uncertain=await post(path,rollback,owner)
  assert.equal(uncertain.status,503)
  assert.match((await uncertain.json()).error,/核对版本/)
  const {rows}=await (await get('/admin/audit',owner)).json()
  for (const [action,result] of [['publish','denied'],['publish','started'],['publish','success'],['publish','failed'],
    ['rollback','unknown'],['rollback','success'],['view','success']]) {
    assert(rows.some(row=>row.action==='login_policy_'+action && row.result===result))
  }
})
test('login drafts are durable, private, audited and versioned independently from identity releases',async t=>{
  const path='/admin/login-policy'
  const platforms=['android','ios','web']
  const ids=['account','email','sms','password','apple','wechat','google','guest']
  const channels=ids.map(id=>({id,enabled:['account','guest'].includes(id),platforms}))
  const policy={channels,registration:'open',preferred:'auto',maintenance:false,resetEnabled:false}
  const availability=Object.fromEntries([...ids,'reset'].map(id=>[id,['account','guest'].includes(id)?platforms:[]]))
  const data={revision:3,policy,availability,history:[],referralsEnabled:false}
  const pending=structuredClone(policy)
  pending.channels[1].enabled=true
  let writes=0
  const resume=Promise.withResolvers(), dispatched=Promise.withResolvers()
  const loginPolicyFetch=async(url,init)=>{
    if(init.method==='POST'){
      writes++
      assert.deepEqual(JSON.parse(init.body),{actor:'manager',expectedRevision:3,policy})
      dispatched.resolve()
      await resume.promise
      data.revision=4
    } else assert.equal(init.body,undefined)
    return Response.json({data})
  }
  const {get,post,login,ops}=await setup(t,undefined,{loginPolicyToken:'a'.repeat(64),loginPolicyFetch})
  const owner=await login(), viewer=await login('staff')
  const save={action:'saveDraft',expectedRevision:3,expectedDraftVersion:0,policy:pending}
  assert.equal((await post(path,save,viewer)).status,403)
  assert.equal((await post(path,save,{cookie:owner.cookie})).status,403)
  assert.equal((await post(path,{...save,token:'unsafe'},owner)).status,400)
  assert.equal((await post(path,{...save,policy:{...pending,actor:'other'}},owner)).status,400)
  assert.equal((await post(path,{...save,expectedRevision:2},owner)).status,409)
  const saves=await Promise.all([post(path,save,owner),post(path,save,owner)])
  assert.deepEqual(saves.map(r=>r.status).sort(),[200,409])
  const first=await saves.find(r=>r.ok).json()
  assert.equal(first.draftVersion,1)
  assert.equal(first.draft.actor,'manager')
  assert.equal(first.draft.baseRevision,3)
  assert.deepEqual(first.draft.policy,pending)
  assert.deepEqual(first.policy,policy)
  // Independent SQLite connection to the same file.
  assert.deepEqual(ops.loginDraft(owner.cookie.split('=')[1]).draft,first.draft)
  assert.equal((await (await get(path,viewer)).json()).draft,undefined)
  assert.equal((await post(path,{expectedRevision:3,policy},owner)).status,409)
  assert.equal((await post(path,{expectedRevision:3,expectedDraftVersion:0,policy},owner)).status,409)
  assert.equal(writes,0)
  const publishing=post(path,{expectedRevision:3,expectedDraftVersion:1,policy},owner)
  await dispatched.promise
  try {
    assert.equal((await post(path,{...save,expectedDraftVersion:1},owner)).status,200)
  } finally { resume.resolve() }
  const state=await (await publishing).json()
  assert.equal(state.revision,4)
  assert.equal(state.draftVersion,2)
  assert.deepEqual(state.draft.policy,pending)
  assert.equal((await post(path,{expectedRevision:4,expectedDraftVersion:2,policy},owner)).status,409)
  const discard={action:'discardDraft',expectedRevision:4,expectedDraftVersion:2}
  assert.equal((await post(path,discard,viewer)).status,403)
  assert.equal((await post(path,discard,owner)).status,200)
  assert.equal((await post(path,discard,owner)).status,409)
  assert.equal((await post(path,{...save,expectedRevision:4},owner)).status,409)
  assert.equal((await (await get(path,owner)).json()).draft,null)
  assert.equal(writes,1)
  const {rows}=await (await get('/admin/audit',owner)).json()
  for (const action of ['login_draft_save','login_draft_discard']) {
    for (const result of ['success','failed','denied']) assert(rows.some(r=>r.action===action && r.result===result))
  }
})
test('missing login-policy credentials do not expose the internal service or disable the console',async t=>{
  const {get,login}=await setup(t)
  const owner=await login()
  const result=await get('/admin/login-policy',owner)
  assert.equal(result.status,503)
  assert.match((await result.json()).error,/尚未连接/)
  assert.equal((await get('/admin/users',owner)).status,200)
})
test('deep links open the shared shell and fragment requests receive the matching workspace template',async t=>{
  const {get}=await setup(t)
  const shell=await (await get('/')).text()
  const routes=[
    ['/analytics','/editor.js'],['/campaigns','/editor.js'],['/themes','/themes/editor.js'],
    ...['reports','image-reviews','governance','privacy-cases','login-settings','text-settings','memory-settings']
      .map(name=>['/'+name,'/'+name+'.js']),
  ]
  for(const [path,script] of routes) {
    const document=await get(path)
    assert.equal(await document.text(),shell,path)
    const fragment=await get(path,{'X-Ops-View':'fragment'})
    assert.equal(fragment.status,200,path)
    assert.equal(fragment.headers.get('cache-control'),'no-store')
    assert.match(fragment.headers.get('vary'), /x-ops-view/i)
    const html=await fragment.text()
    assert.ok(html.includes('src="'+script+'"'),path)
    assert.ok(!html.includes('data-ops-shell'),path)
  }
  assert.equal((await get('/admin/session',{'X-Ops-View':'fragment'})).status,401)
})
test('production surface rejects development credentials, cross-origin writes, cookie ambiguity and non-staff endpoints',async t=>{
  const {get,post,password,login,url}=await setup(t)
  const head=await fetch(url+'/',{method:'HEAD'})
  assert.equal(head.status,200)
  assert.equal(await head.text(),'')
  for(const path of ['/','/console.js','/console.css','/editor.css','/logo.png']) {
    const r=await get(path)
    assert.equal(r.status,200)
    assert.equal(r.headers.get('cache-control'),'no-store')
    assert.match(r.headers.get('content-security-policy'),/frame-ancestors 'none'/)
  }
  for (const path of ['/admin/session','/admin/users','/admin/orders','/admin/audit']) {
    assert.equal((await get(path,{authorization:'Bearer development',cookie:'__Host-xijie_session=demo'})).status,401)
  }
  assert.equal((await post('/admin/login',{username:'manager',password},{origin:'https://app.reunion.chat'})).status,403)
  assert.equal((await post('/admin/login',{username:'manager',password,role:'owner'})).status,400)
  assert.equal((await post('/admin/login',{password:'x'.repeat(4100)})).status,413)
  const auth=await login()
  for (const url of ['/admin/disable','/v1/operations/activity','/editor.js','/admin/state','/admin/themes/unknown']) {
    assert.equal((await post(url,{},auth)).status,404)
  }
  assert.equal((await get('/admin/session',{cookie:auth.cookie+'; '+auth.cookie})).status,401)
  assert.equal((await post('/admin/logout',{},{cookie:auth.cookie})).status,403)
  assert.equal((await get('/admin/session',{...auth,'sec-fetch-site':'cross-site'})).status,403)
  assert.equal((await get('/admin/session',auth)).status,200)
})
test('only owner sees audit, lookups are typed and a credential change revokes every prior session',async t=>{
  const calls=[]
  const {get,post,login,password}=await setup(t,async(k,id)=>{
    calls.push([k,id])
    if (k==='orders') throw Error('private database path')
    return {rows:[]}
  })
  const owner=await login(),viewer=await login('staff'),other=await login()
  assert.equal((await get('/admin/audit',viewer)).status,403)
  for(const query of ['?id=abc','?id='+randomUUID()+'&id='+randomUUID(),'?limit=500']){
    assert.ok([400,404].includes((await get('/admin/users'+query,viewer)).status))
  }
  const id=randomUUID()
  assert.equal((await get('/admin/users?id='+id,viewer)).status,200)
  const outage=await get('/admin/orders',viewer)
  assert.equal(outage.status,503)
  assert.doesNotMatch(await outage.text(),/private/)
  assert.deepEqual(calls,[['users',id],['orders',null]])
  const {rows}=await (await get('/admin/audit',owner)).json()
  assert.ok(rows.some(x=>x.action==='audit'&&x.result==='denied'))
  assert.ok(rows.some(x=>x.action==='orders'&&x.result==='failed'))
  for(const secret of [password,id,owner.cookie]) assert.ok(!JSON.stringify(rows).includes(secret))
  const change=await post('/admin/password',{currentPassword:password,newPassword:randomUUID()},owner)
  assert.equal(change.status,200)
  for(const old of [owner,other]) assert.equal((await get('/admin/users',old)).status,401)
  const changed={cookie:change.headers.get('set-cookie').split(';')[0],'x-csrf-token':(await change.json()).csrf}
  assert.equal((await post('/admin/logout',{},changed)).status,200)
  assert.equal((await get('/admin/session',changed)).status,401)
})
test('a staff disable while a query is running discards its results',async t=>{
  let ready, release
  const started=new Promise(r=>{ready=r}),finish=new Promise(r=>{release=r})
  const {get,login,ops}=await setup(t,async()=>{ready(); await finish; return {rows:[{id:'do-not-return'}]}})
  const pending=get('/admin/users',await login('staff'))
  await started
  ops.disable('staff')
  release()
  const response=await pending
  assert.equal(response.status,401)
  assert.doesNotMatch(await response.text(),/do-not-return/)
})

test('staff have a read-only audited catalogue, the DB outage is distinct from an empty catalogue', async t=>{
  const item={id:'postcard',version:1,name:'明信片',en:'Card',cost:0,stackable:true,available:true,category:'emotion',
    render:'keepsake',effect:'keepsake',icon:'mail',audience:['person'],outcome:'存入记录',outcomeEn:'Saved'}
  const materialReference={client:[item],seeds:[item],visuals:{postcard:{art:{type:'image'},displayable:false}},categoryLabels:{}}
  let online=true,calls=0
  const catalogQuery=async()=>{calls++;if(!online)throw Error('private-location');return []}
  const {get,post,login}=await setup(t,undefined,{catalogQuery,materialReference})
  assert.equal((await get('/admin/materials')).status,401)
  const user=await login('staff')
  assert.equal((await get('/admin/materials?id=postcard',user)).status,404)
  assert.equal((await post('/admin/materials',{cost:2},user)).status,404)
  assert.equal(calls,0)
  const missing=await (await get('/admin/materials',user)).json()
  assert.equal(missing.rows[0].state,'missing')
  assert.equal(missing.connected,true)
  online=false
  const manager=await login()
  const offline=await (await get('/admin/materials',manager)).json()
  assert.equal(offline.connected,false)
  assert.equal(offline.rows[0].state,'unknown')
  assert.doesNotMatch(JSON.stringify(offline),/private-location/)
  const log=await (await get('/admin/audit',manager)).json()
  assert.deepEqual(log.rows.filter(r=>r.action==='materials_view').map(r=>r.result),['unknown','success'])
})

test('disabling an employee during a catalogue read discards the result',async t=>{
  let begin,end
  const started=new Promise(resolve=>{begin=resolve}), finish=new Promise(resolve=>{end=resolve})
  const materialReference={client:[],seeds:[],visuals:{},categoryLabels:{}}
  const catalogQuery=async()=>{ begin(); await finish; return [{id:'private-item',version:1,snapshot:null}] }
  const {get,login,ops}=await setup(t,undefined,{catalogQuery,materialReference})
  const pending=get('/admin/materials',await login('staff'))
  await started
  ops.disable('staff')
  end()
  const denied=await pending
  assert.equal(denied.status,401)
  assert.doesNotMatch(await denied.text(),/private-item/)
})

test('queue reads are aggregated, audited and recheck staff access across the private socket',async t=>{
  const {serveTextControl}=await import('../../backend/runtime/text-control.mjs')
  const {queueFixture}=await import('./queue-fixture.mjs')
  const root=await mkdtemp(join(tmpdir(),'ely-q-'))
  const textSocket=process.platform==='win32'? String.raw`\\.\pipe\ely-`+randomUUID():join(root,'q.sock')
  let reads=0, notify, resume
  const started=new Promise(resolve=>{notify=resolve}), gate=new Promise(resolve=>{resume=resolve})
  const server=await serveTextControl({async command(input){
    assert.deepEqual(input,{action:'queues'})
    reads++
    if (reads===2) return {error:'private-location'}
    if (reads===3) { notify();await gate }
    const data=queueFixture()
    data.rows[0].message='sensitive'
    return {...data,token:'private'}
  }},textSocket)
  t.after(async()=>{server.close();await rm(root,{recursive:true,force:true})})
  const {get,post,login,ops}=await setup(t,undefined,{textSocket})
  const owner=await login(), user=await login('staff')
  assert.equal((await get('/admin/queues')).status,401)
  assert.equal((await get('/admin/queues?id=1',owner)).status,404)
  assert.equal((await post('/admin/queues',{action:'pause'},user)).status,404)
  assert.equal((await post('/admin/text-settings',{action:'queues'},owner)).status,400)
  assert.equal(reads,0)
  const ok=await get('/admin/queues',user)
  assert.equal(ok.headers.get('cache-control'),'no-store')
  const data=await ok.json()
  assert.equal(data.rows.length,8)
  assert.equal(data.rows[0].expired,1)
  assert.doesNotMatch(JSON.stringify(data),/private|sensitive/)
  const offline=await get('/admin/queues',owner)
  assert.equal(offline.status,503)
  assert.doesNotMatch(await offline.text(),/private|sensitive|waiting/)
  const pending=get('/admin/queues',user)
  await started
  ops.disable('staff')
  resume()
  const denied=await pending
  assert.equal(denied.status,401)
  assert.doesNotMatch(await denied.text(),/waiting/)
  const log=await (await get('/admin/audit',owner)).json()
  assert.deepEqual(log.rows.filter(r=>r.action==='queues_view').map(r=>r.result),['failed','unknown','success'])
})

test('no synthesized zeroes, stale or inconsistent queue snapshots',async()=>{
  const {projectQueues}=await import('./queues-api.mjs')
  const {queueFixture}=await import('./queue-fixture.mjs')
  const d=queueFixture()
  assert.deepEqual(projectQueues(d),d)
  for(const mutator of [
    d=>{d.rows.pop()},d=>{d.rows[1]=d.rows[0]},d=>{d.at=new Date(Date.now()-60000).toISOString()},
    d=>{d.rows[0].signal='secret'},d=>{d.rows[0].seen=null},d=>{d.rows[0].oldest=null},
    d=>{d.rows[0].expired=6},d=>{d.rows[1].next=null},d=>{d.rows[1].failed='0'},
    d=>{d.rows[2].plansDue=-1},d=>{d.rows[6].running=0},d=>{d.rows[7].blocked=0},
  ]){
    const data=structuredClone(d)
    mutator(data)
    assert.throws(()=>projectQueues(data),{status:503})
  }
})

test('exact payment references stay out of URLs and expose only the existing audited order fields',async t=>{
  const purchase=randomUUID(), ticket='ELY-123456789012', calls=[]
  const order={id:randomUUID(),accountId:randomUUID(),amountMinor:199,currency:'SGD',status:'paid',fulfillment:'fulfilled',createdAt:'2026-12-09T12:00:00.000Z'}
  const {login,post,get}=await setup(t,async(kind,id,source)=>{
    calls.push([kind,id,source])
    return {rows:id===ticket||id===purchase ? [{...order,token:'private',ticket}] : []}
  })
  const viewer=await login('staff')
  assert.equal((await post('/admin/orders',{reference:ticket},{})).status,401)
  assert.equal((await post('/admin/orders',{reference:ticket},{cookie:viewer.cookie})).status,403)
  for(const input of [{reference:''},{reference:ticket+'x'},{reference:ticket,extra:'x'},{reference:'12345'}]) {
    assert.equal((await post('/admin/orders',input,viewer)).status,400)
  }
  assert.equal(calls.length,0)
  for(const reference of [purchase.toUpperCase(),ticket]){
    const result=await post('/admin/orders',{reference},viewer)
    assert.equal(result.status,200)
    assert.deepEqual(await result.json(),{rows:[order]})
  }
  assert.deepEqual(calls,[['orders',purchase,'reference'],['orders',ticket,'reference']])
  assert.deepEqual(await (await post('/admin/orders',{reference:randomUUID()},viewer)).json(),{rows:[]})
  const audit=await (await get('/admin/audit',await login())).json()
  assert.ok(audit.rows.some(row=>row.action==='orders'&&row.result==='success'))
  for(const value of [purchase,ticket,order.id]) assert.ok(!JSON.stringify(audit).includes(value))
})
