import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,readFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID,randomBytes,createHash} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {openAdminStore} from './admin-store.mjs'
import {startAdmin} from './admin-server.mjs'

const id=randomUUID(), key=randomUUID()
const ticket={id,subjectType:'post',reason:'privacy',status:'open',version:1,
  sourceVersion:2,createdAt:new Date().toISOString(),appealOf:null,recoveryBlocked:false}
const item={...ticket,subjectId:randomUUID(),accountId:randomUUID(),note:'private note',text:'private body'}
const evidence={reportId:id,version:1,reason:ticket.reason,note:item.note,text:item.text,
  sourceVersion:2,sourceHash:'d'.repeat(64),accountId:item.accountId}
const list={action:'list',status:'open'}
const read={action:'evidence',id}
const decide={action:'resolve',id,version:1,key,decision:'restrict_visibility',reasonCode:'privacy',publicResolution:'已限制该内容。'}
async function setup(t,enabled=true){
  const dir=await mkdtemp(join(tmpdir(),'elynear-review-'))
  const file=join(dir,'admin.sqlite')
  const pw=randomUUID(),secret=randomBytes(32).toString('hex')
  let now=Date.now()
  const staff=openAdminStore(file)
  try {await staff.bootstrap('owner',pw);await staff.provision('reader','viewer',pw)}finally{staff.close()}
  const calls=[]
  const state={result:null}
  const admin=await startAdmin({file,clock:()=>now,reportsToken:enabled?secret:undefined,
    reportsFetch:async(url,opts)=>{
      assert.equal(opts.headers.Authorization,'Bearer '+secret)
      assert.equal(opts.redirect,'error')
      assert.ok(url.startsWith('http://127.0.0.1:3101/v1/ops/content-reports'))
      calls.push({url,opts})
      if(state.result)return state.result()
      if(url.endsWith('/evidence'))return Response.json({data:evidence})
      if(url.endsWith('/resolve'))return Response.json({data:{id,version:3,status:'resolved',resolution:decide.publicResolution}})
      return Response.json({data:[item],meta:{nextCursor:null}})
    }})
  t.after(async()=>{await admin.close();await rm(dir,{recursive:true,force:true})})
  const post=(data,h={},path='/admin/content-reports')=>fetch(admin.url+path,{method:'POST',
    headers:{origin:admin.url,'content-type':'application/json',...h},body:JSON.stringify(data)})
  const login=async(username='owner')=>{
    const res=await post({username,password:pw},{},'/admin/login')
    assert.equal(res.status,200)
    return {cookie:res.headers.get('set-cookie').split(';')[0],'x-csrf-token':(await res.json()).csrf}
  }
  return {file,login,secret,state,post,calls,admin,advance:ms=>now+=ms}
}
test('staff reports enforce session, CSRF, role and route scope without forwarding customer identifiers',async t=>{
  const {post,calls,login,secret,admin}=await setup(t)
  const viewer=await login('reader'),owner=await login()
  assert.equal((await post(list)).status,401)
  assert.equal((await post(list,viewer)).status,403)
  assert.equal((await post(read,viewer)).status,403)
  assert.equal((await post(decide,viewer)).status,403)
  assert.equal((await post(read,{cookie:owner.cookie})).status,403)
  assert.equal((await post(read,{...owner,origin:'https://app.reunion.chat'})).status,403)
  assert.equal((await post({...read,id:'../sessions'},owner)).status,400)
  assert.equal((await post({...list,cursor:'?status=open'},owner)).status,400)
  assert.equal((await post({...list,token:'injected'},owner)).status,400)
  assert.equal((await post(list,owner,'/admin/content-reports?user=x')).status,404)
  assert.equal(calls.length,0)
  const r=await post(list,owner)
  assert.equal(r.headers.get('cache-control'),'no-store')
  assert.deepEqual(await r.json(),{data:[ticket],meta:{nextCursor:null}})
  assert.equal(calls.length,1)
  assert.equal(calls[0].url,'http://127.0.0.1:3101/v1/ops/content-reports?status=open&limit=20')
  assert.deepEqual(calls[0].opts.headers,{Authorization:'Bearer '+secret})
  const audit=await (await fetch(admin.url+'/admin/audit',{headers:owner})).json()
  assert.ok(audit.rows.some(r=>r.action==='report_evidence'&&r.result==='denied'))
  assert.ok(!JSON.stringify(audit).includes(item.note))
})
test('review proof is scoped to staff session, report, version and source and expires in 15 minutes',async t=>{
  const {post,calls,login,advance,file}=await setup(t)
  const one=await login(),two=await login()
  const {data}=await (await post(read,one)).json()
  assert.equal(data.text,item.text)
  assert.ok(!('accountId' in data))
  const command={...decide,reviewedSourceVersion:data.sourceVersion,reviewedSourceHash:data.sourceHash,reviewProof:data.reviewProof}
  for (const patch of [{id:randomUUID()},{version:2},{reviewedSourceVersion:5},{reviewedSourceHash:'a'.repeat(64)},{reviewProof:'bogus'}])
    assert.equal((await post({...command,...patch},one)).status,412)
  assert.equal((await post(command,two)).status,412)
  assert.equal((await post({...command,publicResolution:' '},one)).status,400)
  assert.equal(calls.length,1)
  assert.equal((await post(command,one)).status,200)
  const {opts}=calls.at(-1)
  assert.equal(opts.headers['If-Match'],'"v1"')
  assert.equal(opts.headers['Idempotency-Key'],key)
  assert.deepEqual(JSON.parse(opts.body),{decision:decide.decision,reasonCode:decide.reasonCode,
    publicResolution:decide.publicResolution,reviewedSourceVersion:2,reviewedSourceHash:data.sourceHash})
  advance(900000)
  assert.equal((await post(command,one)).status,412)
  const db=new DatabaseSync(file,{readOnly:true})
  try {
    const entries=db.prepare("SELECT * FROM staff_audit WHERE action LIKE 'report_%'").all()
    assert.ok(entries.some(r=>r.action==='report_resolve'&&r.result==='success'&&r.report_ref===createHash('sha256').update('report/'+id).digest('hex')))
    for (const value of [item.note,item.text,decide.publicResolution,id,data.reviewProof]) assert.ok(!JSON.stringify(entries).includes(value))
  }finally{db.close()}
})
test('unknown resolution, upstream secrets, changed evidence and a concurrent logout fail safely',async t=>{
  const {post,state,login,secret,calls}=await setup(t)
  const owner=await login()
  state.result=()=>Response.json({data:{...evidence,reportId:randomUUID()}})
  assert.equal((await post(read,owner)).status,502)
  state.result=()=>Response.json({data:{...evidence,text:secret}})
  const blocked=await post(read,owner)
  assert.equal(blocked.status,502)
  assert.ok(!(await blocked.text()).includes(secret))
  state.result=()=>Response.json({error:{code:'SOURCE_CHANGED'}},{status:412})
  assert.equal((await post(read,owner)).status,412)
  state.result=()=>Response.json({error:{code:'SOURCE_UNAVAILABLE'}},{status:404})
  assert.equal((await post(read,owner)).status,404)
  const dismiss={...decide,decision:'dismiss',reasonCode:'insufficient_evidence'}
  state.result=()=>{throw Error('timeout')}
  const unknown=await post(dismiss,owner)
  assert.equal(unknown.status,503)
  assert.match((await unknown.json()).error,/尚未确认/)
  state.result=null
  assert.equal((await post(dismiss,owner)).status,200)
  assert.equal(calls.at(-1).opts.headers['Idempotency-Key'],calls.at(-2).opts.headers['Idempotency-Key'])
  state.result=async()=>{
    await post({},owner,'/admin/logout')
    return Response.json({data:evidence})
  }
  const late=await post(read,owner)
  assert.equal(late.status,401)
  assert.ok(!(await late.text()).includes(item.text))
})
test('the disabled operator never contacts Identity and only the staff gateway exposes review routes',async t=>{
  const {post,login,calls}=await setup(t,false)
  assert.equal((await post(list,await login())).status,503)
  assert.equal(calls.length,0)
  const gateway=await readFile(new URL('./admin.caddy',import.meta.url),'utf8')
  const customer=await readFile(new URL('./app-operations.caddy',import.meta.url),'utf8')
  for (const path of ['/reports','/reports.js','/reports.css','/admin/content-reports']){
    assert.ok(gateway.split(/\s+/).includes(path))
    assert.ok(!customer.includes(path))
  }
  assert.ok(!gateway.includes('/v1/ops'))
})
