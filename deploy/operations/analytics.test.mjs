import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {mkdtemp,readdir,readFile,rm} from 'node:fs/promises'
import {createServer} from 'node:http'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {start} from './server.mjs'

const midnight=Date.parse('2026-12-09T16:00:00Z'), day=86400000
const json={'content-type':'application/json'}
const event=(patch={})=>({
  eventId:randomUUID(),instance:randomUUID(),platform:'android',channel:'google-play',
  appVersion:'1.0.0',build:'101',webRevision:'home-1',issue:null,...patch,
})
const ios={platform:'ios',channel:'testflight',build:'1.0.2'}
const web={platform:'web',channel:'browser',appVersion:null,build:null}
const post=(url,payload,headers={})=>fetch(url,{method:'POST',headers:{...json,...headers},body:JSON.stringify(payload)})
async function ok(response) {
  const result=await response.json()
  assert.equal(response.status,200,JSON.stringify(result))
  return result
}
async function setup(t,options={}) {
  const dir=await mkdtemp(join(tmpdir(),'elynear-analytics-'))
  let now=midnight-1000
  const opts={dir,adminPort:0,publicPort:0,clock:()=>now,...options}
  let svc=await start(opts)
  t.after(async()=>{await svc.close();await rm(dir,{recursive:true,force:true})})
  const auth=()=>({authorization:'Bearer '+svc.token})
  const api=(route,data,headers)=>post(svc.publicUrl+'/v1/operations/'+route,data,headers)
  const activity=(data,headers)=>api('activity',data,headers)
  return {
    dir,api,activity,auth,get service(){return svc},
    tick:time=>{now=time},
    restart:async()=>{await svc.close();svc=await start(opts)},
    record:async(data,headers)=>assert.deepEqual(await ok(await activity(data,headers)),{ok:true}),
    admin:async(route,data)=>ok(await post(svc.adminUrl+'/admin/'+route,data,{...auth(),origin:svc.adminUrl})),
    report:async(days=7)=>ok(await fetch(svc.adminUrl+'/admin/analytics?days='+days,{headers:auth()})),
  }
}

async function identity(t,cookieName='xijie_dev_session') {
  const sessions=new Map(),requests=[]
  let unavailable=false
  const server=createServer((req,res)=>{
    requests.push({method:req.method,url:req.url,headers:req.headers})
    const data=sessions.get(req.headers.cookie)
    // Deliberately return the cookie's owner even for a stale expected ID.
    // The collector must independently compare the response to the expectation.
    res.writeHead(unavailable?503:data?200:401,{'content-type':'application/json'})
    res.end(JSON.stringify(unavailable?{error:'private upstream detail'}:{data}))
  })
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve))
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections()}))
  function login(accountId=randomUUID(),at=midnight-60000) {
    const id=randomUUID(),secret=randomBytes(32).toString('base64url'),cookie=cookieName+'='+secret
    sessions.set(cookie,{id,accountId,client:'web',authenticatedAt:new Date(at).toISOString(),
      expiresAt:new Date(at+7*day).toISOString(),reauthenticatedAt:null})
    return {id,accountId,secret,headers:{cookie,'X-Xijie-Expected-Session':id}}
  }
  return {identityUrl:'http://127.0.0.1:'+server.address().port,login,requests,fail:()=>{unavailable=true}}
}

test('only authenticated local administrators can read 7 or 30 days of analytics',async t=>{
  const s=await setup(t),{adminUrl,publicUrl}=s.service
  const route='/admin/analytics?days=7',headers=s.auth()
  assert.equal((await fetch(publicUrl+route,{headers})).status,404)
  assert.equal((await fetch(adminUrl+route)).status,401)
  assert.equal((await fetch(adminUrl+route,{headers:{authorization:'Bearer guessed'}})).status,401)
  assert.equal((await fetch(adminUrl+route,{headers:{...headers,origin:'https://example.org'}})).status,403)
  for(const days of ['1','31','7&days=30','30abc']) {
    const res=await fetch(adminUrl+'/admin/analytics?days='+days,{headers})
    assert.ok([400,404].includes(res.status),days)
  }
  const report=await s.report()
  assert.equal(report.timeZone,'Asia/Shanghai')
  assert.equal(report.identityConfigured,false)
  assert.deepEqual(report.today,{day:'2026-12-09',instances:0,users:null,logins:null,errors:0,delivered:0,displayed:0})
  assert.equal(report.daily.length,7)
  assert.equal(report.daily[0].day,'2026-12-03')
  assert.equal((await s.report(30)).daily.length,30)
})

test('rejects unapproved dimensions, free text, client identities and malformed version metadata',async t=>{
  const s=await setup(t)
  for(const patch of [{eventId:'bad'},{instance:'device-123'},{accountId:randomUUID()},{sessionId:randomUUID()},
    {platform:'other'},{channel:'app-store'},{issue:'raw stack trace'},{webRevision:'v1?email=test'},
    {appVersion:'1'.repeat(81)},{appVersion:null},{build:'1.2.3.4'},{...web,appVersion:'1.0.0',build:'1'},
    {issue:undefined},{platform:['ios']},{instance:null}]) {
    assert.equal((await s.activity(event(patch))).status,400,JSON.stringify(patch))
  }
  assert.equal((await s.activity(event(),{'content-type':'text/plain'})).status,415)
  assert.equal((await s.activity(event({issue:'x'.repeat(4096)}))).status,413)
  assert.equal((await s.report()).today.instances,0)
  await s.record(event({channel:'unknown',appVersion:null,build:null}))
  assert.equal((await s.report()).today.instances,1)
})

test('without identity only instances are counted, retries and restarts preserve the latest version per instance',async t=>{
  const s=await setup(t),first=event({issue:'panorama_load'})
  const headers={cookie:'__Host-xijie_session='+randomBytes(32).toString('base64url'),'X-Xijie-Expected-Session':randomUUID()}
  await Promise.all([s.record(first,headers),s.record(first,headers)])
  await s.restart()
  await s.record(event({instance:first.instance,appVersion:'1.0.1',build:'102',webRevision:'home-2'}))
  await s.record(first,headers)
  const report=await s.report()
  assert.deepEqual(report.today,{day:'2026-12-09',instances:1,users:null,logins:null,errors:1,delivered:0,displayed:0})
  assert.deepEqual(report.issues,[{platform:'android',code:'panorama_load',count:1}])
  assert.deepEqual(report.versions,[{platform:'android',channel:'google-play',appVersion:'1.0.1',build:'102',webRevision:'home-2',instances:1}])
})

test('verified users deduplicate across platforms, login counts use session issue day, guest cookies stay local',async t=>{
  const idp=await identity(t),s=await setup(t,{identityUrl:idp.identityUrl,identityCookie:'xijie_dev_session'})
  const a=idp.login(),b=idp.login(a.accountId),first=event()
  await s.record(event(web),{cookie:a.headers.cookie})
  assert.equal(idp.requests.length,0)
  assert.equal((await s.report()).today.users,0)
  await s.record(first,{...a.headers,cookie:'unrelated=secret; '+a.headers.cookie+'; more=private',authorization:'Bearer private'})
  const forwarded=idp.requests[0]
  assert.equal(forwarded.method,'GET')
  assert.equal(forwarded.url,'/v1/sessions/current')
  assert.equal(forwarded.headers.cookie,a.headers.cookie)
  assert.equal(forwarded.headers['x-xijie-expected-session'],a.id)
  assert.equal(forwarded.headers.authorization,undefined)
  await s.record(event({instance:first.instance}),a.headers)
  await s.record(event(ios),b.headers)
  const report=await s.report()
  assert.equal(report.identityConfigured,true)
  assert.deepEqual(report.today,{day:'2026-12-09',instances:3,users:1,logins:2,errors:0,delivered:0,displayed:0})
  assert.deepEqual(report.platforms.map(p=>[p.platform,p.users,p.logins]),[['android',1,1],['ios',1,1],['web',0,0]])
  s.tick(midnight)
  await s.record(first,a.headers)
  assert.equal((await s.report()).today.instances,0)
  await s.record(event({instance:first.instance}),a.headers)
  const next=await s.report()
  assert.deepEqual(next.daily.at(-2),report.today)
  assert.deepEqual(next.today,{day:'2026-12-10',instances:1,users:1,logins:0,errors:0,delivered:0,displayed:0})
  const fresh=idp.login(a.accountId,midnight)
  await s.record(event({instance:first.instance}),fresh.headers)
  assert.equal((await s.report()).today.logins,1)
  const snapshots=[Buffer.from(JSON.stringify(report)),...await Promise.all((await readdir(s.dir)).map(file=>readFile(join(s.dir,file))))]
  for(const raw of [first.eventId,first.instance,a.accountId,a.id,b.id,a.secret,b.secret,fresh.id,fresh.secret]) {
    assert.ok(snapshots.every(bytes=>!bytes.includes(raw)),'sensitive field leaked into report or SQLite files')
  }
})

test('default host cookie, switched accounts, rejected credentials and identity outages fail safely',async t=>{
  const idp=await identity(t,'__Host-xijie_session'),s=await setup(t,{identityUrl:idp.identityUrl})
  const a=idp.login(),b=idp.login(),payload=event()
  const stale=await s.activity(payload,{...a.headers,cookie:b.headers.cookie})
  assert.equal(stale.status,401)
  assert.equal((await s.activity(payload,{'X-Xijie-Expected-Session':a.id})).status,401)
  const calls=idp.requests.length
  for(const cookie of [a.headers.cookie+'; '+b.headers.cookie,'__Host-xijie_session=invalid',a.headers.cookie.replace('__Host-xijie_session','xijie_dev_session')]) {
    assert.equal((await s.activity(payload,{...a.headers,cookie})).status,401)
  }
  assert.equal(idp.requests.length,calls)
  for(const at of [midnight-8*day,midnight+day]) {
    assert.equal((await s.activity(payload,idp.login(a.accountId,at).headers)).status,401)
  }
  const unknown='__Host-xijie_session='+randomBytes(32).toString('base64url')
  assert.equal((await s.activity(payload,{...a.headers,cookie:unknown})).status,401)
  assert.equal((await s.report()).today.instances,0)
  await s.record(payload,b.headers)
  idp.fail()
  const failure=await s.activity(event(),b.headers)
  assert.equal(failure.status,503)
  assert.doesNotMatch(await failure.text(),/private upstream detail/)
  const report=await s.report()
  assert.equal(report.today.instances,1)
  assert.equal(report.today.users,1)
})

test('campaign deliveries and unique impressions keep their own day and expire with events after 30 Shanghai dates',async t=>{
  const s=await setup(t)
  await s.admin('save',{revision:0,title:'等一场潮汐',message:'听一听风。',locale:'zh',image:'tide-sunset',targets:['ios'],endsAt:midnight+day})
  await s.admin('publish',{revision:1})
  const query={slot:'home.recommendation',webRevision:'home-1',platform:'ios',locale:'zh'}
  assert.equal((await ok(await s.api('resolve',{...query,platform:'android'}))).campaign,null)
  const {receipt}=(await ok(await s.api('resolve',query))).campaign
  await s.record(event(ios))
  s.tick(midnight)
  for(let i=0;i<2;i++) await ok(await s.api('impression',{receipt}))
  const report=await s.report()
  assert.equal(report.daily.at(-2).delivered,1)
  assert.equal(report.daily.at(-2).displayed,0)
  assert.equal(report.today.delivered,0)
  assert.equal(report.today.displayed,1)
  assert.equal(report.platforms.find(p=>p.platform==='ios').displayed,1)
  s.tick(midnight+28*day)
  assert.equal((await s.report(30)).daily[0].instances,1)
  assert.equal((await s.report(30)).daily[0].delivered,1)
  s.tick(midnight+29*day)
  assert.equal((await s.report(30)).daily[0].displayed,1)
  const db=new DatabaseSync(join(s.dir,'operations.sqlite'),{readOnly:true})
  try {
    assert.equal(db.prepare('SELECT count(*) n FROM stats_events').get().n,0)
    assert.equal(db.prepare('SELECT count(*) n FROM stats_content').get().n,1)
    s.tick(midnight+30*day)
    await s.report()
    assert.equal(db.prepare('SELECT count(*) n FROM stats_content').get().n,0)
  } finally {db.close()}
})
