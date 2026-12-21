import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {Dependencies, MemoryLookupTransportError} from '../dist/dependencies.js'
import {GenerationEngine} from '../dist/engine.js'
import {worldContextRevision} from '../dist/virtual-world.js'
import {fixture,text} from './fixture.mjs'

async function chat(t){
  const f=await fixture(t),user=f.account({automaticMemory:true})
  const room=(await f.store.ensure(user.id,user.person.id,randomUUID())).conversation
  const send=value=>f.store.send(user.id,room.id,randomUUID(),text(value),randomUUID())
  const run=async(value,generate)=>{
    const sent=await send(value)
    await new GenerationEngine(f.store,{generate}).run(sent.generationJobId)
    return {sent,job:await f.store.findJob(sent.generationJobId)}
  }
  return {f,user,room,send,run}
}

test('a saved correction is available immediately during a transport outage without sending prior assistant replies or partial retrieval',async t=>{
  const {f,run}=await chat(t)
  await run('摄影展在周日举行。',async()=>({text:'我听到了。'}))
  await run('我说错了，是周六。',async()=>({text:'已经改了时间。'}))
  f.dependencies.memories=async()=>[{id:randomUUID(),version:1,title:'Partial',body:'must not be disclosed'}]
  f.dependencies.automaticMemories=async()=>{throw new MemoryLookupTransportError()}
  let input
  const {job}=await run('在我刚才说的哪一天？',async value=>{input=value;return {text:'你刚说改成了周六。'}})
  assert.equal(job.state,'succeeded')
  assert.equal(input.memoryLookupUnavailable,true)
  assert.equal(await input.verifyPrivateInputs(),true)
  assert.deepEqual(input.messages.map(v=>v.text),['摄影展在周日举行。','我说错了，是周六。','在我刚才说的哪一天？'])
  assert.deepEqual(input.memories,[]); assert.deepEqual(input.automaticMemories,[])
  assert.deepEqual(job.memory_context_refs,[])
})

test('a known memory lineage and a revoked grant each forbid text-only recovery',async t=>{
  const {f,user,run}=await chat(t)
  const memory={id:randomUUID(),version:1,title:'Private note',body:'Private evidence'}
  f.dependencies.memories=async()=>[memory]
  f.dependencies.validateMemories=async()=>true
  assert.equal((await run('已有记忆',async()=>({text:'这句来自旧记忆。'}))).job.state,'succeeded')
  let calls=0
  const generate=async()=>{calls++;return {text:'unexpected'}}
  f.dependencies.memories=async()=>{throw new MemoryLookupTransportError()}
  assert.equal((await run('引用过记忆的聊天',generate)).job.state,'failed')
  f.dependencies.validateMemories=async()=>false
  f.dependencies.memories=async()=>{
    f.accounts.get(user.id).aiTextProcessing.allowed=false
    throw new MemoryLookupTransportError()
  }
  assert.equal((await run('正在撤回授权',generate)).job.state,'blocked')
  assert.equal(calls,0)
})

test('removal during lookup never discloses the deleted input',async t=>{
  const {f,user,room,run}=await chat(t)
  const {sent}=await run('待删除的原话',async()=>({text:'收到。'}))
  f.dependencies.memories=async()=>{
    await f.store.removeMessage(user.id,room.id,sent.message.id,randomUUID(),1,randomUUID())
    throw new MemoryLookupTransportError()
  }
  let calls=0
  const {job}=await run('继续',async()=>{calls++;return {text:'unexpected'}})
  assert.equal(calls,0);assert.equal(job.state,'blocked');assert.equal(job.reply_id,null)
})

test('new profile versions omit old assistant summaries but retain the user’s permitted recent words',async t=>{
  const {f,user,run,send}=await chat(t)
  await run('我喜欢看画展。',async()=>({text:'回答复述了旧档案内容。'}))
  const queued=await send('旧档案下排队的问题')
  f.people.set(user.person.id,{...user.person,story:'新人物背景',version:2})
  let staleCalls=0
  await new GenerationEngine(f.store,{generate:async()=>{staleCalls++;return {text:'stale'}}}).run(queued.generationJobId)
  assert.equal(staleCalls,0);assert.equal((await f.store.findJob(queued.generationJobId)).state,'blocked')
  let input
  const {job}=await run('接着聊吧。',async value=>{input=value;return {text:'继续聊画展。'}})
  assert.equal(job.state,'succeeded')
  assert.deepEqual(input.messages.map(item=>item.text),['我喜欢看画展。','旧档案下排队的问题','接着聊吧。'])
  assert.equal(input.person.story,'新人物背景')
})

test('deleting an older user turn also removes indirect assistant paraphrases from future model context',async t=>{
  const {f,user,room,run}=await chat(t)
  const {sent}=await run('准备参加画展。',async()=>({text:'祝顺利。'}))
  await run('最近那件事呢？',async()=>({text:'你说过要去画展。'}))
  await f.store.removeMessage(user.id,room.id,sent.message.id,randomUUID(),1,randomUUID())
  let input
  const {job}=await run('听我说吧。',async value=>{input=value;return {text:'我在听。'}})
  assert.equal(job.state,'succeeded')
  assert.deepEqual(input.messages.map(item=>item.text),['最近那件事呢？','听我说吧。'])
})

test('renewal of storage or AI authorization does not recover prior recent texts as model inputs',async t=>{
  const {f,user,run}=await chat(t)
  await run('第一段授权期间的文字。',async()=>({text:'第一段回复。'}))
  const account=f.accounts.get(user.id)
  account.aiTextProcessing.authorizationVersion++
  let current
  const generate=async value=>{current=value;return {text:'本轮回复。'}}
  assert.equal((await run('第二段授权期间。',generate)).job.state,'succeeded')
  assert.deepEqual(current.messages.map(item=>item.text),['第二段授权期间。'])
  account.storyStorage.authorizationVersion++
  assert.equal((await run('第三段授权期间。',generate)).job.state,'succeeded')
  assert.deepEqual(current.messages.map(item=>item.text),['第三段授权期间。'])
})

test('a transport outage cannot silently change a world-action turn into an ordinary reply',async t=>{
  const {f,user,run}=await chat(t)
  f.accounts.get(user.id).worldActionProcessing={allowed:true,authorizationVersion:1}
  const person={...user.person,worldVersion:1}; f.people.set(person.id,person)
  const world={accountId:user.id,personId:person.id,personVersion:1,worldVersion:1,reality:'virtual',branch:'main',
    currentWorld:{id:person.worldId,code:'courtyard',displayName:'Synthetic courtyard',catalogVersion:1,enabled:true},recentMovements:[]}
  f.dependencies.virtualWorld=async()=>({...world,revision:worldContextRevision(world)})
  f.dependencies.memories=async()=>{throw new MemoryLookupTransportError()}
  let calls=0
  const {job}=await run('请在虚拟庭院里看看花。',async()=>{calls++;return {text:'unexpected'}})
  assert.equal(calls,0);assert.equal(job.world_action_authorization_version,1);assert.equal(job.state,'failed')
})

test('only network lookup failure qualifies: authorization, version, malformed data and Identity failure stay fatal',async t=>{
  const deps=new Dependencies({memoriesOrigin:'https://memories.example.invalid',identityOrigin:'https://identity.example.invalid',serviceToken:'test'})
  const id=randomUUID(),person=randomUUID(),request=()=>deps.memories(id,person,'fixture')
  const previous=globalThis.fetch;t.after(()=>{globalThis.fetch=previous})
  globalThis.fetch=async()=>{throw new DOMException('fixture','TimeoutError')}
  await assert.rejects(request,MemoryLookupTransportError)
  await assert.rejects(()=>deps.account(id),err=>!(err instanceof MemoryLookupTransportError))
  for(const status of [200,401,403,404,409,503]){
    globalThis.fetch=async()=>new Response('{}',{status})
    await assert.rejects(request,err=>!(err instanceof MemoryLookupTransportError))
  }
})

test('a returning owner gets their own correction after a day and a fresh service instance, never a second account’s similar story',async t=>{
 const f=await fixture(t)
 const visitors=[
   {user:f.account(),name:'晴川',relationship:'朋友',original:'周五我会去听小提琴。',change:'记错了，改到周六。',follow:'上次说的演出是哪一天？'},
   {user:f.account(),name:'Pine',relationship:'old neighbor',original:'The rehearsal is on Monday.',change:'Correction, it is Tuesday.',follow:'Which day is the rehearsal?'},
 ]
 async function turn(store,visitor,line){
   const {user}=visitor
   const room=(await store.ensure(user.id,user.person.id,randomUUID())).conversation
   const sent=await store.send(user.id,room.id,randomUUID(),text(line),randomUUID())
   let delivered
   await new GenerationEngine(store,{async generate(input){
     delivered={person:input.person,owner:input.accountId,lines:input.messages.filter(m=>m.author.kind==='self').map(m=>m.text),current:await input.verifyPrivateInputs()}
     return {text:'Synthetic acknowledgement.'}
   }}).run(sent.generationJobId)
   assert.equal((await store.findJob(sent.generationJobId)).state,'succeeded')
   return delivered
 }
 for(const v of visitors){
   f.people.set(v.user.person.id,{...v.user.person,displayName:v.name,relationship:v.relationship})
   const first=await turn(f.store,v,v.original)
   assert.deepEqual(first.lines,[v.original])
   await turn(f.store,v,v.change)
 }
 // Move only the two isolated test transcripts. No real clock manipulation.
 await f.pool.query("UPDATE messages SET created_at=created_at-interval '26 hours'")
 const {ConversationStore}=await import('../dist/store.js')
 const reopened=new ConversationStore(f.pool,f.dependencies,f.queue)
 for(const v of visitors.slice().reverse()){
   const input=await turn(reopened,v,v.follow)
   assert.equal(input.person.displayName,v.name)
   assert.equal(input.person.relationship,v.relationship)
   assert.equal(input.owner,v.user.id)
   assert.equal(input.current,true)
   assert.deepEqual(input.lines,[v.original,v.change,v.follow])
 }
})
