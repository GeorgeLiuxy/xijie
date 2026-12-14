import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {test} from 'node:test'
import {GenerationEngine} from '../dist/engine.js'
import {REPLY_QUEUE} from '../dist/queue.js'
import {fixture, text, eventually} from './fixture.mjs'

async function setup(t, chatOnly = false) {
  const f = await fixture(t)
  const {id,person} = f.account()
  const account = f.accounts.get(id)
  if (chatOnly) {
    account.aiTextProcessing = {allowed:false,authorizationVersion:2}
    account.directTextProcessing = {allowed:true,authorizationVersion:2}
  }
  const {conversation:{id:cid}} = await f.store.ensure(id,person.id,randomUUID())
  const send = (line,key=randomUUID()) => f.store.send(id,cid,key,typeof line === 'string' ? text(line) : line,randomUUID())
  const job = sent => f.store.getJob(id,sent.generationJobId)
  const retry = sent => f.store.retry(id,sent.generationJobId,randomUUID(),randomUUID())
  const remove = ({message}) => f.store.removeMessage(id,cid,message.id,randomUUID(),message.version,randomUUID())
  const inputs = []
  const engine = new GenerationEngine(f.store,{async generate(input) {
    inputs.push(input)
    return {text:'收到。'}
  }})
  const run = sent => engine.run(sent.generationJobId)
  return {...f,id,cid,account,send,job,retry,remove,inputs,engine,run}
}

test('three fragments stay separate on disk, with one pg-boss reply anchored to the last original', async t => {
  const f = await setup(t)
  const queries = []
  f.dependencies.memories = async (_account,_person,query) => { queries.push(query); return [] }
  f.dependencies.validateMemories = async () => true
  const original = text('我收到录取通知了'), key = randomUUID()
  const first = await f.send(original,key)
  const [dispatch] = await f.queue.boss.findJobs(REPLY_QUEUE,{data:{jobId:first.generationJobId}})
  assert.equal(new Date(dispatch.startAfter).getTime()-Date.parse(first.message.createdAt),420)
  const second = await f.send('等一下，先别急着恭喜')
  const last = await f.send('我还没决定要不要去。')
  assert.deepEqual(await f.send(original,key),first)
  assert.deepEqual(await f.send(original),first)
  for (const item of [first,second]) {
    const previous = await f.job(item)
    assert.equal(previous.state,'canceled')
    assert.equal(previous.failure,undefined)
    assert.deepEqual(previous.replyIds,[])
    await assert.rejects(f.retry(item),{code:'GENERATION_NOT_RETRYABLE'})
  }
  await f.queue.work(id => f.engine.run(id))
  await eventually(async () => (await f.job(last)).state === 'succeeded')
  assert.equal(f.inputs.length,1)
  const originals = [first,second,last].map(entry=>entry.message)
  assert.deepEqual(f.inputs[0].messages.map(m=>m.id),originals.map(m=>m.id))
  assert.deepEqual(f.inputs[0].messages.map(m=>m.text),originals.map(m=>m.text))
  assert.deepEqual(queries,[originals.map(m=>m.text).join(' ')])
  const {rows} = await f.pool.query("SELECT reply_to_message_id FROM messages WHERE author_kind='persona'")
  assert.deepEqual(rows,[{reply_to_message_id:last.message.id}])
})

test('a correction supersedes an in-flight answer even when the provider ignores cancellation', async t => {
  const f = await setup(t,true)
  const first = await f.send('我辞职了')
  let latest
  await new GenerationEngine(f.store,{async generate(input) {
    assert.equal(await input.verifyPrivateInputs(),true)
    latest = await f.send('开玩笑，是同事')
    assert.equal(await input.verifyPrivateInputs(),false)
    return {text:'This stale response must never commit.'}
  }}).run(first.generationJobId)
  assert.equal((await f.job(first)).state,'canceled')
  await f.run(latest)
  assert.equal((await f.job(latest)).state,'succeeded')
  assert.deepEqual(f.inputs[0].messages.map(m=>m.text),['我辞职了','开玩笑，是同事'])
  assert.deepEqual((await f.pool.query("SELECT text FROM messages WHERE author_kind='persona'")).rows,[{text:'收到。'}])
})

test('a correction arriving during memory lookup prevents dispatch of the old request', async t => {
  const f = await setup(t)
  const first = await f.send('我辞职了')
  let latest
  f.dependencies.memories = async () => {
    latest ??= await f.send('开个玩笑，是同事')
    return []
  }
  await f.run(first)
  assert.equal(f.inputs.length,0)
  assert.equal((await f.job(first)).state,'canceled')
  await f.run(latest)
  assert.equal((await f.job(latest)).state,'succeeded')
  assert.equal(f.inputs.length,1)
})

test('removing an earlier original invalidates the entire queued or running turn', async t => {
  const f = await setup(t)
  const first = await f.send('我收到录取通知了')
  await f.send('等一下，先别急着恭喜')
  const tail = await f.send('我还没决定要不要去。')
  await f.remove(first)
  await f.run(tail)
  assert.equal((await f.job(tail)).state,'canceled')
  assert.equal(f.inputs.length,0)
  const second = await f.send('我辞职了')
  const correction = await f.send('开玩笑，是同事')
  await new GenerationEngine(f.store,{async generate(input) {
    await f.remove(second)
    assert.equal(await input.verifyPrivateInputs(),false)
    return {text:'This reply references a removed message.'}
  }}).run(correction.generationJobId)
  assert.equal((await f.job(correction)).state,'canceled')
  assert.equal((await f.pool.query("SELECT 1 FROM messages WHERE author_kind='persona'")).rowCount,0)
})

test('enqueue errors roll back supersession and an explicit retry stays independent', async t => {
  const f = await setup(t)
  const first = await f.send('我辞职了')
  const enqueue = f.queue.send
  f.queue.send = async () => { throw new Error('dispatch failed') }
  await assert.rejects(f.send('开玩笑，是同事'),/dispatch failed/)
  f.queue.send = enqueue
  assert.equal((await f.job(first)).state,'queued')
  assert.equal((await f.pool.query('SELECT 1 FROM messages')).rowCount,1)
  const running = await f.store.claim(first.generationJobId)
  await f.store.fail(running,'MODEL_TIMEOUT',true)
  await f.retry(first)
  await f.send('开玩笑，是同事')
  assert.equal((await f.job(first)).state,'queued')
  await f.run(first)
  assert.equal((await f.job(first)).state,'succeeded')
})

test('separate questions, commands, permissions, transcriptions, actions and support keep their jobs', async t => {
  const f = await setup(t)
  async function separate(a,b,between) {
    const first = await f.send(a)
    await between?.(first)
    const next = await f.send(b)
    assert.equal((await f.job(first)).state,'queued',JSON.stringify([a,b]))
    assert.equal((await f.job(next)).state,'queued')
  }
  await separate('你吃饭了吗？','其实我还没吃。')
  await separate('我还有一件事','帮我记住今天')
  await separate('我好像懂了','我想换个话题')
  await separate('我累了','我想问你一件事')
  await separate('我今天好累','我什么时候才能睡着？')
  await separate({...text('我想说点事'),inputMode:'transcribed'},'其实我已经决定了')
  await separate('我想说点事',{...text('其实我已经决定了'),inputMode:'transcribed'})
  await separate('我刚才想起来了','其实我还有个想法',()=>{ f.account.aiTextProcessing.authorizationVersion++ })
  await separate('我收到录取通知了','但是我还没准备好',({message})=>f.pool.query(
    "UPDATE messages SET created_at=created_at-interval '5 seconds' WHERE id=$1",[message.id]))
  const ordinary = await f.send('我有件事')
  const support = await f.send('我现在就要自杀。')
  assert.equal((await f.job(support)).failure.code,'SELF_HARM_SUPPORT_REQUIRED')
  assert.equal((await f.job(ordinary)).state,'queued')
  f.account.worldActionProcessing = {allowed:true,authorizationVersion:1}
  await separate('我想去海边','然后我想看日落')
})

test('private recall quotes a successful joined statement with its correction, never just the superseded claim', async t => {
  const f = await setup(t,true)
  const first = await f.send('我收养了一只白猫，叫汤圆。')
  const correction = await f.send('其实名字改成米糕了。')
  await f.run(correction)
  assert.equal((await f.job(first)).state,'canceled')
  for (let i=0;i<10;i++) await f.run(await f.send('我去散步了。'))
  const ask = () => f.send('你还记得我收养的白猫叫什么吗？')
  await f.run(await ask())
  assert.deepEqual(f.inputs.at(-1).earlierPrivateMessages,[first.message.text,correction.message.text])
  const next = await ask()
  await new GenerationEngine(f.store,{async generate(input) {
    assert.deepEqual(input.earlierPrivateMessages,[first.message.text,correction.message.text])
    await f.remove(correction)
    assert.equal(await input.verifyPrivateInputs(),false)
    return {text:'Stale quotation.'}
  }}).run(next.generationJobId)
  assert.equal((await f.job(next)).failure.code,'CONTEXT_REVOKED')
  await f.run(await ask())
  assert.equal(f.inputs.at(-1).earlierPrivateMessages,undefined)
})
