import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {fixture} from './fixture.mjs'
import {workerPresence} from '../dist/worker-presence.js'
import {queueSnapshot, withQueueRead} from '../dist/staff-queues.js'

import {readFile} from 'node:fs/promises'

async function setup(t) {
  const f=await fixture(t)
  await f.pool.query(await readFile(new URL('../db/028_chat_push.sql',import.meta.url),'utf8'))
  return f
}
function managed() {
  const revision=randomUUID()
  return {completed:Date.now(),revision,policy:{revision,letterReplyRevision:revision,accounts:[randomUUID()]},
    subscribed:{text_reply:true,letter_reply:true,offline_life:false},interrupted:{}}
}
const get=(snapshot,purpose)=>snapshot.rows.find(row=>row.purpose===purpose)

test('one private, read-only snapshot distinguishes scheduled mail, retry, expired lease and bounded failures',async t=>{
  const f=await setup(t), a=f.account(), state=managed()
  Object.assign(f.accounts.get(a.id),{letterStorage:{allowed:true,authorizationVersion:1},letterReplies:{allowed:true,authorizationVersion:1}})
  const create=async(replyMode='now')=>(await f.store.letters.create(a.id,a.person.id,randomUUID(),{
    clientLetterId:randomUUID(),body:'Sensitive synthetic letter',replyMode,
    ...(replyMode==='next_morning'?{timeZone:'Asia/Shanghai'}:{})
  },randomUUID())).replyJobId
  await create('next_morning')
  const wait=await create(), expired=await create(), failed=await create(), blocked=await create(), old=await create()
  await f.pool.query("UPDATE letter_reply_jobs SET next_attempt_at=now()-interval '5 min', scheduled_at=now()-interval '6 min',attempt_count=1 WHERE id=$1",[wait])
  await f.pool.query("UPDATE letter_reply_jobs SET state='running',lease_until=now()-interval '1 min',attempt_id=gen_random_uuid(),attempt_count=1 WHERE id=$1",[expired])
  await f.pool.query("UPDATE letter_reply_jobs SET state='failed',failure_code='sensitive_error' WHERE id=$1",[failed])
  await f.pool.query("UPDATE letter_reply_jobs SET state='blocked' WHERE id=$1",[blocked])
  await f.pool.query("UPDATE letter_reply_jobs SET state='failed',created_at=now()-interval '26h',updated_at=now()-interval '25h' WHERE id=$1",[old])
  const data=await queueSnapshot(f.pool,f.queueSchema,()=>state)
  assert.equal(data.rows.length,8)
  const mail=get(data,'letter_reply')
  assert.deepEqual([mail.signal,mail.waiting,mail.retried,mail.scheduled,mail.running,mail.expired,mail.failed,mail.blocked],
    ['recent',1,1,1,1,1,1,1])
  assert.ok(mail.next>data.at && mail.oldest<data.at)
  assert.equal(get(data,'offline_life').signal,'inactive')
  assert.equal(get(data,'encounters').failed,null)
  assert.equal(get(data,'chat_push').lastSuccess,null)
  assert.ok(JSON.stringify(data).length<8192)
  for (const text of ['Sensitive synthetic','sensitive_error',a.id,a.person.id,wait,expired,failed,state.revision,state.policy.accounts[0]]) {
    assert.equal(JSON.stringify(data).includes(text),false)
  }
  assert.equal((await f.pool.query("SELECT state FROM letter_reply_jobs WHERE id=$1",[expired])).rows[0].state,'running')
})

test('signals are purpose-specific, stale-safe and never imply that a user can send',async t=>{
  const f=await setup(t), state=managed(), other=workerPresence(f.pool,'another'), self=workerPresence(f.pool,f.queueSchema)
  const snapshot=()=>queueSnapshot(f.pool,f.queueSchema,()=>state)
  await other.beat(['photo_reply','encounters'])
  await self.beat(['gather_reply','story_branch'])
  await f.pool.query("UPDATE conversation_worker_presence SET heartbeat_at=now()-interval '151 seconds' WHERE purpose='story_branch'")
  state.interrupted.letter_reply=true
  const data=await snapshot()
  assert.equal(get(data,'photo_reply').signal,'unseen')
  assert.equal(get(data,'gather_reply').signal,'recent')
  assert.equal(get(data,'story_branch').signal,'stale')
  assert.equal(get(data,'encounters').signal,'recent')
  assert.equal(get(data,'letter_reply').signal,'interrupted')
  state.policy.revision=randomUUID()
  assert.equal(get(await snapshot(),'text_reply').signal,'changing')
  state.completed-=21000
  assert.equal(get(await snapshot(),'text_reply').signal,'stale')
  state.policy=null
  state.completed=Date.now()
  state.revision=undefined
  assert.equal(get(await snapshot(),'text_reply').signal,'inactive')
})

test('only an exact queue read joins a pending snapshot and an unavailable result never reuses a prior one',async()=>{
  let total=0,delegated=0
  const command=withQueueRead(async value=>{delegated++;return value},async()=>{
    total++
    if (total===2) throw Error('internal detail')
    return total
  })
  const read=()=>command({action:'queues'})
  assert.deepEqual(await command({action:'queues',id:'invalid'}),{error:'invalid'})
  assert.deepEqual(await command({action:'status'}),{action:'status'})
  assert.equal(delegated,1)
  assert.deepEqual(await Promise.all([read(),read()]),[1,1])
  assert.deepEqual(await read(),{error:'unavailable'})
  assert.equal(await read(),3)
})
