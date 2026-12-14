import assert from 'node:assert/strict'
import {test} from 'node:test'
import {once} from 'node:events'
import {spawn} from 'node:child_process'
import {request,createServer} from 'node:http'
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {randomBytes,randomUUID} from 'node:crypto'
import {setTimeout as sleep} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import pg from 'pg'
import {fixture} from './automatic-fixture.mjs'

test('managed worker persists a pilot, pages authorized accounts, checks grants and resets discovery on switch',async t=>{
  const f=await fixture(t)
  const temp=mkdtempSync(join(tmpdir(),'ely-memory-worker-')),policy=join(temp,'policy.json')
  const db=new URL(f.connectionString),queue='managed_test_'+randomUUID().replaceAll('-','')
  db.searchParams.set('options','-c search_path='+f.schema)
  const account=randomUUID(),nextAccount=randomUUID(),requests=[]
  const [first,revoked,second]=[randomUUID(),randomUUID(),randomUUID()].sort()
  const pages=[],sources=[]
  let selectedHasGrant=true,selectedDiscoveries=0
  const identity=createServer((req,res)=>{
    const url=new URL(req.url,'http://localhost')
    requests.push(req.url)
    const send=data=>{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({data}))}
    if(url.pathname==='/internal/v1/model-executions/accounts'&&url.searchParams.get('purpose')==='automatic_memory'){
      let live
      try{live=JSON.parse(readFileSync(policy,'utf8'))}catch{return send({items:[],nextCursor:null})}
      if(live.scopeMode==='selected'){
        selectedDiscoveries++
        // Even a stale extra account returned by Identity must be excluded locally.
        const authorized=selectedHasGrant?live.accounts:[]
        return send({items:[...authorized,revoked].sort(),nextCursor:null})
      }
      const after=url.searchParams.get('after')
      pages.push(after)
      if(after===null)return send({items:[first,revoked],nextCursor:revoked})
      if(after===revoked)return send({items:[second],nextCursor:null})
    }
    const context=url.pathname.match(/^\/internal\/v1\/accounts\/([0-9a-f-]+)\/context$/)
    if(context&&[first,revoked,second].includes(context[1])){
      return send({accountId:context[1],status:'active',accessVersion:1,storyStorage:{allowed:true,authorizationVersion:1},
        aiTextProcessing:{allowed:true,authorizationVersion:1,automaticMemoryAllowed:context[1]!==revoked}})
    }
    if(url.pathname==='/internal/v1/automatic-memory/events'){
      sources.push(url.searchParams.get('accountIds'));return send([])
    }
    res.writeHead(404);res.end()
  })
  identity.listen(0,'127.0.0.1');await once(identity,'listening')
  const origin='http://127.0.0.1:'+identity.address().port
  writeFileSync(join(temp,'memory-master'),randomBytes(32),{mode:0o400})
  const socket=process.platform==='win32'?'\\\\.\\pipe\\elynear-'+randomUUID():join(temp,'control.sock')
  const env={...process.env,NODE_ENV:'test',AUTOMATIC_MEMORY_ENABLED:'false',MODEL_EXECUTION_ENABLED:'false',
    DATABASE_URL:db.href,MEMORIES_QUEUE_SCHEMA:queue,STATE_DIRECTORY:temp,CREDENTIALS_DIRECTORY:temp,
    ELYNEAR_MEMORY_POLICY_FILE:policy,ELYNEAR_MEMORY_SOCKET:socket,
    XIJIE_MEMORIES_SERVICE_TOKEN:'aa'.repeat(32),XIJIE_CONVERSATIONS_SERVICE_TOKEN:'bb'.repeat(32),
    XIJIE_PEOPLE_URL:origin,XIJIE_IDENTITY_URL:origin,XIJIE_CONVERSATIONS_URL:origin}
  const script=fileURLToPath(new URL('../dist/automatic-worker.js',import.meta.url))
  let child
  async function stop(){
    if(!child||child.exitCode!==null||child.signalCode!==null)return
    const done=once(child,'exit')
    child.kill();await done
  }
  async function command(body){
    return new Promise((resolve,reject)=>{
      const req=request({socketPath:socket,path:'/control',method:'POST',headers:{'content-type':'application/json'}},res=>{
        let text=''
        res.setEncoding('utf8').on('data',v=>{text+=v}).on('end',()=>{try{resolve(JSON.parse(text))}catch(e){reject(e)}})
      })
      req.on('error',reject);req.end(JSON.stringify(body))
    })
  }
  async function start(){
    child=spawn(process.execPath,[script],{env,stdio:'ignore',windowsHide:true})
    const deadline=Date.now()+12000
    while(Date.now()<deadline && child.exitCode===null){
      try{return await command({action:'status'})}catch{await sleep(80)}
    }
    throw Error('memory worker did not become ready, exit '+child.exitCode)
  }
  t.after(async()=>{
    await stop();identity.close();identity.closeAllConnections()
    rmSync(temp,{force:true,recursive:true})
    const admin=new pg.Pool({connectionString:f.connectionString})
    try{await admin.query('DROP SCHEMA IF EXISTS '+queue+' CASCADE')}finally{await admin.end()}
  })
  const off=await start()
  assert.equal(off.enabled,false)
  const settings={action:'configure',model:'gpt-4.1-mini',accounts:[account],dailyLimit:1,dailyTotal:2}
  const draft=await command({...settings,revision:off.revision,key:'sk-'+randomBytes(24).toString('hex')})
  const on=await command({action:'enable',revision:draft.revision})
  assert.equal(on.enabled,true)
  const enabledAt=JSON.parse(readFileSync(policy,'utf8')).activatedAt
  await stop()
  assert.deepEqual(await start(),on)
  assert.equal(JSON.parse(readFileSync(policy,'utf8')).activatedAt,enabledAt)
  const replacement=await command({...settings,revision:on.revision,accounts:[nextAccount]})
  assert.equal(replacement.enabled,false)
  assert.deepEqual(await command({action:'enable',revision:on.revision}),{error:'stale'})
  const reopened=await command({action:'enable',revision:replacement.revision})
  assert.deepEqual(reopened.accounts,[nextAccount])
  assert.ok(JSON.parse(readFileSync(policy,'utf8')).activatedAt>enabledAt)
  assert.ok(requests.every(url=>url.includes(account)||url.includes(nextAccount)||url.includes('model-executions/accounts')))
  const configureAll={...settings,scopeMode:'all_authorized',accounts:[]}
  const wide=await command({...configureAll,revision:reopened.revision})
  assert.equal(wide.enabled,false)
  assert.deepEqual(await command({action:'enable',revision:wide.revision}),{error:'scope'})
  const onAll=await command({action:'enable',revision:wide.revision,confirmAll:true})
  async function waitFor(check){
    const until=Date.now()+15000
    while(!check()&&Date.now()<until)await sleep(50)
    assert.ok(check(),'expected worker poll before deadline')
  }
  await waitFor(()=>sources.length>=2)
  assert.deepEqual(pages,[null]);assert.deepEqual(sources,[first,first])
  // The cursor points beyond page one. Pause and resume before the next poll.
  const paused=await command({action:'pause',revision:onAll.revision})
  const resumed=await command({action:'enable',revision:paused.revision,confirmAll:true})
  await waitFor(()=>sources.filter(id=>id===second).length===2)
  assert.deepEqual(pages,[null,null,revoked])
  assert.ok(!sources.some(ids=>ids.includes(revoked)))
  const limited=await command({...settings,scopeMode:'selected',revision:resumed.revision,accounts:[first]})
  await command({action:'enable',revision:limited.revision})
  const seen=sources.length
  await waitFor(()=>sources.length>=seen+2)
  assert.deepEqual(pages,[null,null,revoked]);assert.deepEqual(sources.slice(-2),[first,first])
  selectedHasGrant=false
  const readCount=sources.length,discoveryCount=selectedDiscoveries,requestCount=requests.length
  // For the next two complete discovery cycles no selected user has a model grant.
  await waitFor(()=>selectedDiscoveries>=discoveryCount+2)
  assert.equal(sources.length,readCount)
  assert.ok(requests.slice(requestCount).every(path=>path.includes('model-executions/accounts')))
})
