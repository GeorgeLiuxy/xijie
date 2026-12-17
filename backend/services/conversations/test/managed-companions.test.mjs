import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {textControl} from '../../../runtime/text-control.mjs'
import {readTextPolicy,textAllowed,textModel} from '../../../runtime/managed-text.mjs'
import {managedCompanions} from '../dist/managed-companions.js'
import {worldContextRevision} from '../dist/virtual-world.js'
import {eventually,fixture} from './fixture.mjs'

test('managed letter and daily life workers use separate approvals, actual queues and the pinned SDK transport',async t=>{
  const f=await fixture(t),a=f.account(),p=a.person,account=f.accounts.get(a.id)
  const dir=await mkdtemp(join(tmpdir(),'companion-worker-')),masterFile=join(dir,'master')
  const settings={
    ELYNEAR_TEXT_POLICY_FILE:join(dir,'live.json'),ELYNEAR_LETTER_REPLY_REVISION:'',ELYNEAR_OFFLINE_LIFE_REVISION:'',
    MODEL_EXECUTION_ENABLED:'false',MODEL_ALLOWED_ACCOUNT_IDS:'invalid',MODEL_BASE_URL:'invalid',NODE_ENV:'test',
  }
  const old=Object.fromEntries(Object.keys(settings).map(k=>[k,process.env[k]]))
  Object.assign(process.env,settings)
  t.after(async()=>{
    for(const [k,v] of Object.entries(old)) v===undefined?delete process.env[k]:process.env[k]=v
    await rm(dir,{recursive:true,force:true})
  })
  await writeFile(masterFile,randomBytes(32),{mode:0o600})
  const key='sk-proj-'+randomBytes(24).toString('hex')
  const control=textControl({masterFile,vault:join(dir,'vault'),fetcher:async()=>Response.json({
    choices:[{message:{content:'OK'},finish_reason:'stop'}],
  })})
  let status=await control.command({action:'status'})
  for(const step of [{action:'save',key},{action:'test'},{action:'publish',accounts:[a.id],dailyLimit:5,dailyTotal:5,confirmAll:false}]){
    status=await control.command({...step,revision:status.revision})
    assert.equal(status.error,undefined)
  }
  const revision=readTextPolicy().revision
  const granted={allowed:true,authorizationVersion:1}
  Object.assign(account,{letterStorage:granted,letterReplies:granted,offlineLife:granted,worldActionProcessing:granted,
    productionModelExecution:granted,storyBranches:granted})
  p.worldVersion=1
  f.dependencies.virtualWorld=async()=>{
    const w={accountId:a.id,personId:p.id,personVersion:p.version,worldVersion:1,reality:'virtual',branch:'main',
      currentWorld:{id:p.worldId,code:'courtyard',displayName:'Synthetic courtyard',catalogVersion:1,enabled:true},recentMovements:[]}
    return {...w,revision:worldContextRevision(w)}
  }
  const requests=[]
  const workers=managedCompanions(f.store,f.queue,control,async (url,init)=>{
    const body=JSON.parse(init.body)
    assert.equal(String(url),'https://api.openai.com/v1/chat/completions')
    assert.equal(new Headers(init.headers).get('authorization'),'Bearer '+key)
    assert.equal(init.redirect,'error')
    assert.equal(body.model,textModel)
    assert.equal(body.store,false)
    const message=body.messages.at(-1).content
    requests.push(message)
    const content=message.startsWith('Letter')?'A synthetic reply.':JSON.stringify({
      decision:'event',summary:'在廊下数了几片落叶',memory:'风吹过的时候，我数了数廊下的落叶。',text:'今天在廊下数了几片落叶。',
    })
    return Response.json({id:'synthetic-'+requests.length,model:textModel,created:1750000000,
      choices:[{index:0,message:{role:'assistant',content},finish_reason:'stop'}]})
  })
  const sync=async()=>{
    control.heartbeat()
    const policy=readTextPolicy()
    account.directChatModelActivatedAt=policy?.activatedAt
    account.letterReplyModelAvailable=textAllowed(policy,a.id,'letter_reply')
    account.offlineLifeModelAvailable=textAllowed(policy,a.id,'offline_life')
    await workers.sync(policy)
  }
  const offer=(mode,id=randomUUID())=>f.store.letters.create(a.id,p.id,id,{
    clientLetterId:id,body:'Letter '+mode,replyMode:mode,...(mode==='next_morning'?{timeZone:'Asia/Shanghai'}:{}),
  },randomUUID())
  const enable=()=>f.store.stories.setLife(a.id,p.id,randomUUID(),1,{enabled:true,timeZone:'UTC'})
  const unavailable={status:409,code:'MODEL_EXECUTION_UNAVAILABLE'}
  try {
    process.env.ELYNEAR_LETTER_REPLY_REVISION=randomUUID()
    await sync()
    assert.equal(control.credentials(a.id,'letter_reply'),null)
    assert.equal(control.credentials(a.id,'offline_life'),null)
    await assert.rejects(offer('now'),unavailable)
    await assert.rejects(offer('next_morning'),unavailable)
    await assert.rejects(enable(),unavailable)
    assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM letters')).rows[0].n,0)
    assert.equal((await offer('none')).replyJobId,undefined)

    process.env.ELYNEAR_LETTER_REPLY_REVISION=revision
    await sync()
    await assert.rejects(enable(),unavailable)
    assert.equal(control.credentials(randomUUID(),'letter_reply'),null)
    const credential=control.credentials(a.id,'letter_reply')
    const id=randomUUID(),now=await offer('now',id),morning=await offer('next_morning')
    assert.equal(await f.store.letters.claim(morning.replyJobId),null)
    await eventually(async()=> (await f.store.letters.find(now.replyJobId)).state==='succeeded')
    assert.deepEqual(requests,['Letter now'])
    // Move only this test's accepted local-morning dispatch to the due instant.
    await f.pool.query("UPDATE letter_reply_jobs SET scheduled_at=clock_timestamp()-interval '1 second',next_attempt_at=clock_timestamp()-interval '1 second' WHERE id=$1",[morning.replyJobId])
    await f.pool.query('UPDATE letters SET reply_at=(SELECT scheduled_at FROM letter_reply_jobs WHERE id=$1) WHERE reply_job_id=$1',[morning.replyJobId])
    const client=await f.pool.connect()
    try { await f.queue.sendLetter(client,morning.replyJobId,randomUUID(),new Date()) } finally { client.release() }
    await eventually(async()=> (await f.store.letters.find(morning.replyJobId)).state==='succeeded')
    assert.deepEqual(requests,['Letter now','Letter next_morning'])
    account.directChatModelActivatedAt=Date.now()+60000
    const prePublication=await offer('now')
    await eventually(async()=> (await f.store.letters.find(prePublication.replyJobId)).state==='blocked')
    assert.equal(requests.length,2)
    assert.equal((await f.store.letters.get(a.id,p.id,prePublication.id)).body,'Letter now')

    delete process.env.ELYNEAR_LETTER_REPLY_REVISION
    process.env.ELYNEAR_OFFLINE_LIFE_REVISION=revision
    await sync()
    assert.equal(credential.valid(a.id),false)
    assert.equal((await offer('now',id)).reply.body,'A synthetic reply.')
    await assert.rejects(offer('now'),unavailable)
    const plan=await enable()
    await f.pool.query("UPDATE offline_life_plans SET next_run_at=clock_timestamp()-interval '1 second' WHERE account_id=$1",[a.id])
    await f.store.stories.reconcile(true)
    await eventually(async()=> (await f.store.stories.lifeEvents(a.id,p.id)).length===1)
    assert.equal(requests.length,3)
    assert.ok(!requests[2].includes('Letter now'))
    assert.equal(control.credentials(a.id,'story_branch'),null)
    await control.command({action:'pause',revision:status.revision})
    await sync()
    assert.equal(readTextPolicy(),null)
    assert.equal((await f.store.stories.setLife(a.id,p.id,randomUUID(),plan.version,{enabled:false})).enabled,false)
    assert.equal((await f.store.stories.lifeEvents(a.id,p.id)).length,1)
  } finally {
    workers.stop()
    control.close()
  }
})
