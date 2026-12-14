import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, rmSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { openAdminStore } from './admin-store.mjs'
import { startAdmin } from './admin-server.mjs'
import { serveTextControl, textControl } from '../../backend/runtime/text-control.mjs'
import { readTextPolicy } from '../../backend/runtime/managed-text.mjs'

const fakeKey = () => 'sk-proj-'+randomBytes(24).toString('hex')
function setup(t, fetcher) {
  const root=mkdtempSync(join(tmpdir(),'ely-text-'))
  const masterFile=join(root,'master'),vault=join(root,'vault')
  const socketPath=process.platform==='win32'? String.raw`\\.\pipe\ely-`+randomUUID():join(root,'control.sock')
  const old=process.env.ELYNEAR_TEXT_POLICY_FILE
  const policy=process.env.ELYNEAR_TEXT_POLICY_FILE=join(root,'live.json')
  const reset=()=>writeFileSync(masterFile,randomBytes(32),{mode:0o600})
  reset()
  const opts={masterFile,vault,fetcher}
  const control=textControl(opts)
  const cleanup=[]
  t.after(async()=>{
    for(const release of cleanup) await release()
    if (old===undefined) delete process.env.ELYNEAR_TEXT_POLICY_FILE
    else process.env.ELYNEAR_TEXT_POLICY_FILE=old
    rmSync(root,{recursive:true,force:true})
  })
  return {root,control,socketPath,policy,vault,opts,reset,cleanup}
}
const ok = () => Response.json({choices:[{message:{content:'OK'},finish_reason:'stop'}]})
const trial = {accounts:[randomUUID()],dailyLimit:7,dailyTotal:100,confirmAll:false}

test('owner-only staff request crosses private socket, publishes only a tested key, never reflects it',async t=>{
  const key=fakeKey()
  let calls=0
  const {root,control,socketPath,vault,policy,cleanup}=setup(t,async (url,init)=>{
    calls++
    assert.equal(url,'https://api.openai.com/v1/chat/completions')
    assert.equal(init.redirect,'error')
    assert.equal(init.headers.authorization,'Bearer '+key)
    const data=JSON.parse(init.body)
    assert.equal(data.store,false)
    assert.equal(data.model,'gpt-5.4-mini')
    assert.deepEqual(data.messages,[{role:'user',content:'Reply only with OK.'}])
    return ok()
  })
  const server=await serveTextControl(control,socketPath)
  const file=join(root,'staff.sqlite'), staff=openAdminStore(file), password=randomUUID()
  await staff.provision('manager','owner',password)
  await staff.provision('viewer','viewer',password)
  const app=await startAdmin({file,textSocket:socketPath})
  cleanup.push(async()=>{ await app.close(); staff.close(); server.close(); control.close() })
  const post=(path,input,headers={})=>fetch(app.url+'/admin/'+path,{method:'POST',headers:{'content-type':'application/json',origin:app.url,...headers},body:JSON.stringify(input)})
  async function login(username) {
    const r=await post('login',{username,password})
    const {csrf}=await r.json()
    return {cookie:r.headers.get('set-cookie').split(';')[0],'x-csrf-token':csrf}
  }
  const owner=await login('manager'),viewer=await login('viewer')
  async function command(input,status=200,headers=owner) {
    const r=await post('text-settings',input,headers)
    assert.equal(r.headers.get('cache-control'),'no-store')
    const value=await r.text()
    assert.ok(!value.includes(key))
    assert.equal(r.status,status,value)
    return JSON.parse(value)
  }
  const read={action:'status'}
  await command(read,401,{})
  await command(read,403,viewer)
  await command(read,403,{cookie:owner.cookie})
  await command(read,403,{...owner,origin:'https://evil.invalid'})
  let {revision}=await command(read)
  const save={action:'save',revision,key}
  await command({...save,url:'https://evil.invalid'},400)
  await command(save,403,viewer)
  const draft=await command(save)
  assert.equal(draft.candidate,true)
  assert.equal(calls,0)
  assert.equal(readTextPolicy(),null)
  await command(save,409)
  await command({action:'publish',revision:draft.revision,...trial},409)
  const verified=await command({action:'test',revision:draft.revision})
  assert.ok(verified.verified)
  assert.equal(calls,1)
  assert.equal(readTextPolicy(),null)
  await command({action:'publish',revision:verified.revision,...trial,accounts:['*']},400)
  await command({action:'publish',revision:verified.revision,...trial,dailyTotal:1},400)
  const live=await command({action:'publish',revision:verified.revision,...trial})
  assert.deepEqual(readTextPolicy().accounts,trial.accounts)
  assert.equal(control.credentials(randomUUID()),null)
  assert.ok(control.credentials(trial.accounts[0]).valid(trial.accounts[0]))
  assert.ok(!readFileSync(vault).includes(key) && !readFileSync(policy).includes(key))
  const pause=await command({action:'pause',revision:live.revision})
  assert.ok(pause.candidate && !pause.verified && !pause.active)
  assert.equal(readTextPolicy(),null)
  const removed=await command({action:'remove',revision:pause.revision})
  assert.equal(removed.candidate,false)
  const audit=await (await fetch(app.url+'/admin/audit',{headers:owner})).text()
  assert.ok(audit.includes('text_publish') && audit.includes('denied') && !audit.includes(key))
  for(const path of [file,file+'-wal']) assert.ok(!readFileSync(path).includes(key))
})

test('an invalid probe cannot replace live traffic, stale results cannot resurrect a paused key',async t=>{
  let now=Date.now()-2000000,reply=ok
  const {opts,control,policy,reset}=setup(t,async()=>reply())
  control.close()
  const service=textControl({...opts,clock:()=>now})
  const run=async(action,fields={})=>service.command({action,revision:(await service.command({action:'status'})).revision,...fields})
  await run('save',{key:fakeKey()})
  await run('test')
  now+=1800001
  assert.equal((await run('publish',trial)).error,'untested')
  now=Date.now()-11000
  await run('test')
  await run('publish',trial)
  const credentials=service.credentials(trial.accounts[0])
  assert.ok(credentials)
  await run('save',{key:fakeKey()})
  assert.ok(credentials.valid(trial.accounts[0]))
  now+=11000
  reply=()=>Response.json({error:{message:'do not expose this'}},{status:401})
  assert.deepEqual(await run('test'),{error:'key'})
  assert.ok(credentials.valid(trial.accounts[0]))
  assert.deepEqual(await run('test'),{error:'rate'})
  now+=11000
  let finish
  reply=()=>new Promise(resolve=>{finish=resolve})
  const pending=run('test')
  await new Promise(setImmediate)
  await run('pause')
  finish(ok())
  assert.deepEqual(await pending,{error:'stale'})
  assert.ok(!credentials.valid(trial.accounts[0]))
  assert.equal(readTextPolicy(),null)
  service.close()
  const restored=textControl(opts)
  assert.equal((await restored.command({action:'status'})).candidate,true)
  assert.equal(restored.credentials(trial.accounts[0]),null)
  restored.close()
  reset()
  assert.throws(()=>textControl(opts),/Cannot open/)
  writeFileSync(policy,JSON.stringify({...trial,model:'gpt-5.4-mini',activatedAt:Date.now()-40000,revision:randomUUID(),timestamp:Date.now()-30000}))
  chmodSync(policy,0o640)
  assert.equal(readTextPolicy(),null)
})
