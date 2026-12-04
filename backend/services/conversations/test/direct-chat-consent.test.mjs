import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {test} from 'node:test'
import {GenerationEngine} from '../dist/engine.js'
import {GenerationError} from '../dist/provider.js'
import {AutomaticSourceStore} from '../dist/automatic-sources.js'
import {fixture, text} from './fixture.mjs'

test('chat-only permission limits model inputs, preserves draft retries and fences a revoked reply', async t => {
  const f = await fixture(t)
  const a = f.account(), account = f.accounts.get(a.id)
  const {conversation} = await f.store.ensure(a.id, a.person.id, randomUUID())
  const send = (input, key=randomUUID()) => f.store.send(a.id, conversation.id, key, input, randomUUID())
  const prior = await send(text('Older conversation under a broader permission'))
  await new GenerationEngine(f.store, {generate: async () => ({text:'Older reply'})}).run(prior.generationJobId)
  account.aiTextProcessing = {allowed:false, authorizationVersion:2}
  const draft = text('A new conversation'), key = randomUUID()
  await assert.rejects(send(draft, key), {code:'AI_PERMISSION_REQUIRED'})
  assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM messages WHERE client_message_id=$1',[draft.clientMessageId])).rows[0].n, 0)
  account.directTextProcessing = {allowed:true, authorizationVersion:3}
  account.aiTextProcessing.authorizationVersion = 3
  account.worldActionProcessing = {allowed:true, authorizationVersion:1}
  account.directChatModelAvailable = false
  await assert.rejects(send(draft, key), {status:409,code:'MODEL_EXECUTION_UNAVAILABLE'})
  account.directChatModelAvailable = true
  let otherUses = 0
  for(const name of ['memories','automaticMemories','virtualWorld']) f.dependencies[name] = async () => {otherUses++; throw Error(name)}
  const accepted = await send(draft, key)
  account.directChatModelAvailable = false
  assert.deepEqual(await send(draft, key), accepted)
  account.directChatModelAvailable = true
  let inputs = []
  const engine = new GenerationEngine(f.store, {generate: async input => {
    inputs.push(input.messages.map(m => m.text))
    assert.equal(input.aiTextProcessing.allowed, true)
    assert.equal(input.worldActionProcessing, undefined)
    assert.equal(input.virtualWorld, undefined)
    assert.deepEqual(input.memories, [])
    assert.deepEqual(input.automaticMemories, [])
    return {text:'A reply'}
  }})
  await engine.run(accepted.generationJobId)
  assert.equal((await f.store.getJob(a.id, accepted.generationJobId)).state, 'succeeded')
  const second = await send(text('Follow-up'))
  await engine.run(second.generationJobId)
  assert.deepEqual(inputs, [[draft.text],[draft.text,'A reply','Follow-up']])
  const late = await send(text('Revoke before delivery'))
  await new GenerationEngine(f.store, {generate: async () => {
    account.directTextProcessing = {allowed:false, authorizationVersion:4}
    return {text:'Must be discarded'}
  }}).run(late.generationJobId)
  assert.equal((await f.store.getJob(a.id, late.generationJobId)).state, 'blocked')
  assert.equal(otherUses, 0)
  assert.equal((await f.store.messages(a.id,conversation.id,'older',undefined,20)).some(m=>m.text==='Must be discarded'), false)
})

test('expanding permission cannot retroactively reclassify a chat-only message on retry or in future model input', async t => {
  const f = await fixture(t), a = f.account(), account = f.accounts.get(a.id)
  account.aiTextProcessing = {allowed:false,authorizationVersion:1}
  account.directTextProcessing = {allowed:true,authorizationVersion:1}
  const {conversation} = await f.store.ensure(a.id,a.person.id,randomUUID())
  const send = value => f.store.send(a.id,conversation.id,randomUUID(),text(value),randomUUID())
  const original = await send('Private reply only')
  await new GenerationEngine(f.store,{generate:async()=>{throw new GenerationError('MODEL_TIMEOUT',true)}}).run(original.generationJobId)
  delete account.directTextProcessing
  account.aiTextProcessing = {allowed:true,authorizationVersion:2,automaticMemoryAllowed:true}
  await assert.rejects(f.store.retry(a.id,original.generationJobId,randomUUID(),randomUUID()), {code:'GENERATION_NOT_RETRYABLE'})
  const automatic = new AutomaticSourceStore(f.pool,f.dependencies)
  assert.equal((await automatic.events([a.id])).length,0)
  await assert.rejects(automatic.source(a.id,original.message.id), {status:404})
  const next = await send('New permission')
  await new GenerationEngine(f.store,{generate:async input=>{
    assert.deepEqual(input.messages.map(m=>m.text),['New permission'])
    return {text:'New reply'}
  }}).run(next.generationJobId)
  assert.equal((await f.store.getJob(a.id,next.generationJobId)).state,'succeeded')
})
