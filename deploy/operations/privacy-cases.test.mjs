import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,readFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {randomUUID,randomBytes} from 'node:crypto'
import {createServer,request} from 'node:http'
import {openAdminStore} from './admin-store.mjs'
import {startAdmin} from './admin-server.mjs'
import {deliveryServer} from './delivery.mjs'

const day=86400000, path='/v1/operations/privacy-requests', staffPath='/admin/privacy-cases'
const issue=(text='How can I remove a fictional test profile?')=>({
  action:'create',locale:'en',topic:'deletion',code:randomBytes(32).toString('base64url'),text
})
const read=code=>({action:'read',code})
const listen=server=>new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve))
const stop=server=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections()})
async function setup(t,{staff=false}={}){
  const dir=await mkdtemp(join(tmpdir(),'elynear-privacy-'))
  let now=Date.now(),identityReads=0,admin
  const clock=()=>now, operationsFile=join(dir,'public.sqlite'),file=join(dir,'staff.sqlite')
  const identity=createServer((_req,res)=>{identityReads++;res.writeHead(500);res.end()})
  await listen(identity)
  const start=async()=>{
    const server=deliveryServer({file:operationsFile,identityUrl:'http://127.0.0.1:'+identity.address().port,clock})
    await listen(server)
    return server
  }
  let server=await start()
  const database=new DatabaseSync(operationsFile,{readOnly:true})
  t.after(async()=>{
    if (admin) await admin.close()
    database.close()
    await stop(server);await stop(identity)
    await rm(dir,{recursive:true,force:true})
    assert.equal(identityReads,0,'a case must not read a session, retrieve an account or invoke deletion')
  })
  const password=randomUUID()
  if(staff){
    const users=openAdminStore(file,clock)
    try {await users.bootstrap('owner',password);await users.provision('reader','viewer',password)}
    finally {users.close()}
    admin=await startAdmin({file,operationsFile,clock,query:async()=>{identityReads++;throw Error('unexpected account lookup')}})
  }
  const client=(data,extra={},url=path)=>new Promise((resolve,reject)=>{
    const payload=data===undefined?'':typeof data==='string'?data:JSON.stringify(data)
    const headers={host:'app.reunion.chat',origin:'https://app.reunion.chat','x-forwarded-proto':'https',
      'x-ops-client':'192.0.2.7','sec-fetch-site':'same-origin','content-type':'application/json',
      'content-length':Buffer.byteLength(payload),...extra}
    const req=request({hostname:'127.0.0.1',port:server.address().port,path:url,method:data===undefined?'GET':'POST',headers},res=>{
      let raw=''
      res.setEncoding('utf8').on('data',s=>raw+=s).on('end',()=>resolve(new Response(raw,{status:res.statusCode,headers:res.headers})))
    })
    req.on('error',reject).end(payload)
  })
  const post=(data,headers={},url=staffPath)=>fetch(admin.url+url,{method:'POST',
    headers:{origin:admin.url,'content-type':'application/json',...headers},body:JSON.stringify(data)})
  const login=async(username='owner')=>{
    const r=await post({username,password},{},'/admin/login')
    assert.equal(r.status,200)
    return {cookie:r.headers.get('set-cookie').split(';')[0],'x-csrf-token':(await r.json()).csrf}
  }
  return {client,post,login,database,admin,advance:ms=>{now+=ms},
    restart:async()=>{await stop(server);server=await start()}}
}
async function ok(response){
  const res=await response
  assert.equal(res.status,200)
  assert.equal(res.headers.get('cache-control'),'no-store')
  return res.json()
}

test('public intake enforces origin, size and scoped paths without account authority',async t=>{
  const {client,database}=await setup(t)
  for(const url of ['/privacy-help','/privacy-help?locale=zh-CN','/privacy-help?locale=en','/privacy-help.js','/privacy.css']){
    const r=await client(undefined,{origin:''},url)
    assert.equal(r.status,200,url)
    assert.equal(r.headers.get('cache-control'),'no-store')
    assert.equal(r.headers.get('referrer-policy'),'no-referrer')
    assert.match(r.headers.get('content-security-policy'),/frame-ancestors 'none'/)
    assert.equal(r.headers.get('set-cookie'),null)
    assert.ok((await r.text()).length>100)
  }
  const item=issue()
  for(const headers of [{origin:''},{origin:'https://admin.reunion.chat'},{'x-forwarded-proto':'http'},
      {'x-ops-client':'not-an-ip'},{host:'elsewhere.test'},{'sec-fetch-site':'cross-site'}]){
    assert.equal((await client(item,headers)).status,403)
  }
  assert.equal((await client(undefined,{host:'invalid.test'},'/privacy-help')).status,403)
  assert.equal((await client(undefined,{},path)).status,404)
  assert.equal((await client(item,{},staffPath)).status,404)
  assert.equal((await client(item,{},path+'?code='+item.code)).status,404)
  assert.equal((await client(item,{'content-type':'text/plain'})).status,415)
  assert.equal((await client('x'.repeat(4097))).status,413)
  assert.equal((await client('{')).status,400)
  assert.equal((await client({...item,accountId:randomUUID()})).status,400)
  assert.equal((await client({...item,action:'delete_account'})).status,404)
  assert.equal(database.prepare('SELECT count(*) n FROM privacy_cases').get().n,0)
  const row=await ok(client(item,{cookie:'__Host-xijie_session='+issue().code,'x-xijie-expected-session':randomUUID()}))
  assert.equal(row.state,'open')
  assert.equal(row.version,1)
  assert.equal(row.expires-row.created,30*day)
  assert.equal(row.messages[0].text,item.text)
  assert(!JSON.stringify(row).includes(item.code))
  const stored=database.prepare('SELECT * FROM privacy_cases').get()
  assert.match(stored.proof,/^[0-9a-f]{64}$/)
  assert(!JSON.stringify(stored).includes(item.code))
  assert.equal((await client(read(row.id))).status,400)
  assert.equal((await client(read(issue().code))).status,404)
  assert.equal((await client({...read(item.code),accountId:randomUUID()})).status,400)
})

test('owner-only moderation, CAS, audit isolation and cross-process durable replies',async t=>{
  const {client,login,post,admin,restart}=await setup(t,{staff:true})
  const req=issue('仅供测试的隐私问题'), {code}=req
  const row=await ok(client(req)),{id}=row
  const owner=await login(), viewer=await login('reader')
  const answer={id,version:1,state:'answered',text:'请不要提供私人资料。'}
  for(const url of ['/privacy-cases','/privacy-cases.js','/privacy.css']){
    const res=await fetch(admin.url+url)
    assert.equal(res.status,200)
    assert(!(await res.text()).includes(req.text))
  }
  assert.equal((await post({id})).status,401)
  assert.equal((await post({id},{cookie:owner.cookie})).status,403)
  assert.equal((await post(answer,{...owner,origin:'https://app.reunion.chat'})).status,403)
  for(const v of [{offset:0},{id},answer])assert.equal((await post(v,viewer)).status,403)
  assert.equal((await post({...answer,accountId:randomUUID()},owner)).status,400)
  assert.equal((await post({...answer,state:'deleted'},owner)).status,400)
  const list=await ok(post({offset:0},owner))
  assert.deepEqual(list.cases.map(row=>row.id),[id])
  assert(!JSON.stringify(list).includes(req.text))
  assert.equal((await client({action:'reply',version:1,code,text:'premature'})).status,409)
  const race=await Promise.all([post(answer,owner),post({...answer,text:'other reply'},owner)])
  assert.deepEqual(race.map(r=>r.status).sort(),[200,409])
  const replied=await ok(client(read(code)))
  assert.equal(replied.version,2)
  assert.equal(replied.state,'answered')
  assert.equal(replied.messages[1].from,'staff')
  await restart()
  assert.deepEqual(await ok(client(req)),replied)
  assert.equal((await client({...req,text:'changed'})).status,409)
  const follow={action:'reply',version:2,code,text:'谢谢'}
  const two=await Promise.all([client(follow),client(follow)])
  assert.deepEqual(two.map(r=>r.status).sort(),[200,409])
  const updated=await ok(post({id},owner))
  assert.equal(updated.state,'open');assert.equal(updated.version,3)
  assert.equal(updated.messages.length,3);assert.equal(updated.messages[2].text,'谢谢')
  assert.equal(updated.expires,row.expires)
  const closed=await ok(post({...answer,version:3,state:'closed'},owner))
  assert.equal(closed.state,'closed')
  assert.equal((await client({...follow,version:4})).status,409)
  assert.equal((await post({...answer,version:4},owner)).status,409)
  const audit=await ok(fetch(admin.url+'/admin/audit',{headers:owner}))
  for(const content of [code,req.text,answer.text,follow.text,id])assert(!JSON.stringify(audit).includes(content))
  for(const outcome of ['started','denied','success','failed']){
    assert(audit.rows.some(v=>v.action==='privacy_case_reply' && v.result===outcome))
  }
  assert.equal((await post({},owner,'/admin/logout')).status,200)
  assert.equal((await post({id},owner)).status,401)
})

test('case removal checks version, blocks delayed creation for 24 hours and expires records at 30 days',async t=>{
  const {client,post,login,database,advance,restart}=await setup(t,{staff:true})
  const req=issue(), {code}=req
  const {id}=await ok(client(req))
  const owner=await login()
  const forget={action:'forget',code,version:1}
  assert.equal((await client({...forget,version:0})).status,409)
  assert.deepEqual(await ok(client(forget)),{removed:true})
  assert.equal(database.prepare('SELECT count(*) n FROM privacy_cases').get().n,0)
  const mark=database.prepare('SELECT * FROM privacy_removed').get()
  assert.deepEqual(Object.keys(mark).sort(),['expires','proof'])
  assert.match(mark.proof,/^[a-f0-9]{64}$/)
  assert(!JSON.stringify(mark).includes(code))
  assert.equal((await client(read(code))).status,404)
  assert.equal((await post({id},owner)).status,404)
  await restart()
  assert.equal((await client(req)).status,409)
  advance(day-1)
  assert.equal((await client(req)).status,409)
  advance(1)
  const replacement=await ok(client(req))
  assert.notEqual(replacement.id,id)
  assert.equal(database.prepare('SELECT count(*) n FROM privacy_removed').get().n,0)
  advance(30*day-1)
  assert.equal((await ok(client(read(code)))).id,replacement.id)
  advance(1)
  assert.equal((await client(read(code))).status,404)
  assert.equal(database.prepare('SELECT count(*) n FROM privacy_cases').get().n,0)
  assert.equal((await client(req)).status,409)
  advance(day);await restart()
  assert.equal(database.prepare('SELECT count(*) n FROM privacy_removed').get().n,0)
})

test('inbox orders open cases first, keeps the last message for closure and caps hourly intake',async t=>{
  const {client,advance,post,login}=await setup(t,{staff:true})
  const owner=await login(), rows=[], first=issue('使用虚构资料的测试工单')
  for(let i=0;i<150;i++){
    const request=i?issue():first
    rows.push(await ok(client(request,{'x-ops-client':'192.0.2.'+(1+i)})))
    advance(1)
  }
  assert.equal((await client(issue())).status,429)
  const page1=await ok(post({offset:0},owner)),page2=await ok(post({offset:25},owner))
  assert.equal(page1.cases.length,25);assert.equal(page1.more,true)
  assert.equal(new Set([...page1.cases,...page2.cases].map(v=>v.id)).size,50)
  assert.equal(page1.cases[0].id,rows.at(-1).id)
  assert.equal((await post({offset:-1},owner)).status,400)
  const id=rows[0].id,answer={id,state:'answered',text:'试验回复'}
  for(let version=1;version<29;version+=2){
    await ok(post({...answer,version},owner))
    await ok(client({action:'reply',version:version+1,code:first.code,text:'补充信息'}))
  }
  assert.equal((await post({...answer,version:29},owner)).status,409)
  const closed=await ok(post({...answer,state:'closed',version:29},owner))
  assert.equal(closed.messages.length,30)
  const last=await ok(post({offset:125},owner))
  assert.equal(last.more,false)
  assert.equal(last.cases.at(-1).id,id)
  assert.equal(last.cases.at(-1).state,'closed')
  advance(3600000)
  assert.equal((await ok(client(issue()))).state,'open')
  assert.equal((await post({offset:0},owner)).status,401)
})

test('secret-like input is rejected and per-IP limits apply independently to creation and lookup',async t=>{
  const {client,advance,database}=await setup(t)
  for(const text of [' ', 'a'.repeat(601),'one\u0000two','密码：私密串','verification code: 123456',
    'ABCD-0000-ABCD-0000-ABCD-0000-ABCD-0000',issue().code]){
    assert.equal((await client(issue(text))).status,400)
    advance(60001)
  }
  for(const patch of [{locale:'xx'},{topic:'account_admin'},{code:'x'}]){
    assert.equal((await client({...issue(),...patch})).status,400)
  }
  assert.equal(database.prepare('SELECT count(*) n FROM privacy_cases').get().n,0)
  advance(60001)
  const v=issue()
  for(let i=0;i<4;i++)await ok(client(v))
  assert.equal((await client(v)).status,429)
  for(let i=0;i<35;i++)await ok(client(read(v.code)))
  assert.equal((await client(read(v.code))).status,429)
  assert.equal((await ok(client(read(v.code),{'x-ops-client':'192.0.2.9'}))).version,1)
  advance(60001)
  assert.equal((await ok(client(v))).version,1)
  assert.equal(database.prepare('SELECT count(*) n FROM privacy_cases').get().n,1)
})

test('gateway separates public intake from the staff listener and strips both credential headers',async()=>{
  const publicConfig=await readFile(new URL('./app-operations.caddy',import.meta.url),'utf8')
  const adminConfig=await readFile(new URL('./admin.caddy',import.meta.url),'utf8')
  const intake=publicConfig.slice(publicConfig.indexOf('@privacyRequests {'),publicConfig.indexOf('@delivery {'))
  assert.match(intake,/method POST/)
  assert.match(intake,/path \/v1\/operations\/privacy-requests\s/)
  assert.match(intake,/max_size 4KB/)
  assert.match(intake,/reverse_proxy 127\.0\.0\.1:8792/)
  for(const name of ['Authorization','Cookie'])assert(intake.includes('header_up -'+name))
  assert(intake.includes('header_up X-Ops-Client {http.request.remote.host}'))
  assert(!publicConfig.includes(staffPath))
  assert(adminConfig.includes(staffPath))
  assert(!adminConfig.includes(path))
})
