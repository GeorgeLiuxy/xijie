import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'
import { fixture } from './fixture.mjs'
import { EncounterStore } from '../dist/encounter-store.js'
import { restrictToLiveWorkers, schedulingAvailable, startGeneralWorkerHealth, workerPresence } from '../dist/worker-presence.js'

async function until(probe) {
 const end=Date.now()+5000
 while (Date.now()<end) {
  if (await probe()) return
  await pause(20)
 }
 assert.fail('scheduler did not settle')
}

test('reply subscriptions only narrow the authorized purposes of their own queue and expire independently', async t=>{
 const f=await fixture(t)
 const account={storyBranchModelAvailable:true,gatherReplyModelAvailable:true,photoReplyModelAvailable:false,directChatModelAvailable:true}
 const first=workerPresence(f.pool,f.queueSchema),other=workerPresence(f.pool,'other')
 const view=()=>restrictToLiveWorkers(f.pool,f.queueSchema,account)
 await other.beat(['story_branch'])
 assert.equal((await view()).storyBranchModelAvailable,false)
 await first.beat(['gather_reply','photo_reply'])
 assert.deepEqual(await view(),{...account,storyBranchModelAvailable:false})
 assert.equal(await schedulingAvailable(f.pool),false)
 await f.pool.query("UPDATE conversation_worker_presence SET heartbeat_at=clock_timestamp()-interval '151 seconds'")
 assert.equal((await view()).gatherReplyModelAvailable,false)
 await first.beat(['story_branch'])
 assert.equal((await view()).storyBranchModelAvailable,true)
 await first.retire()
 assert.equal((await view()).storyBranchModelAvailable,false)
 assert.equal((await f.pool.query('SELECT count(*)::int n FROM conversation_worker_presence')).rows[0].n,1)
})

test('two owners meet on an actual recurring timer, then keep their journals and can pause and withdraw while it is down',async t=>{
 const f=await fixture(t),a=f.account(),b=f.account(),worldId=randomUUID()
 f.dependencies.encounterPerson=async(accountId,personId)=>({accountId,personId,worldId,worldVersion:1,worldCode:'courtyard',worldEnabled:true,accessVersion:1})
 const store=new EncounterStore(f.pool,f.dependencies,()=>1)
 const state=u=>store.state(u.id,u.person.id),events=u=>store.history(u.id,u.person.id)
 const enable=(u,key)=>store.set(u.id,u.person.id,key,1,{enabled:true,worldVersion:1})
 const key=randomUUID()
 await assert.rejects(enable(a,key),{code:'ENCOUNTER_SCHEDULER_UNAVAILABLE'})
 let cycles=0,active=0
 const stop=startGeneralWorkerHealth(f.pool,f.queueSchema,{async runCycle(){
   assert.equal(active++,0)
   try { const result=await store.runCycle(); cycles++; return result }
   finally { active-- }
 }},{first:1,next:35,busy:15})
 try {
   await until(async()=>(await state(a)).schedulingAvailable)
   assert.equal((await enable(a,key)).enabled,true)
   const before=cycles
   await until(()=>cycles>before)
   assert.deepEqual(await events(a),[])
   await enable(b,randomUUID())
   await until(async()=>(await events(a)).length===1)
 } finally { await stop() }
 assert.ok(cycles>=3)
 const [left]=await events(a),[right]=await events(b)
 assert.equal(left.id,right.id)
 assert.notEqual(left.role,right.role)
 assert.equal((await state(a)).schedulingAvailable,false)
 const replay=await enable(a,key)
 assert.equal(replay.enabled,true)
 assert.equal(replay.schedulingAvailable,false)
 await assert.rejects(store.set(a.id,a.person.id,randomUUID(),replay.version,{enabled:true,worldVersion:1,interest:'music'}),{code:'ENCOUNTER_SCHEDULER_UNAVAILABLE'})
 assert.equal((await store.set(a.id,a.person.id,randomUUID(),replay.version,{enabled:false})).enabled,false)
 assert.equal((await events(a)).length,1)
 await store.withdraw(b.id,b.person.id,right.id)
 assert.deepEqual(await events(a),[])
 assert.deepEqual(await events(b),[])
})
