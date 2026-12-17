import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { GenerationEngine } from '../dist/engine.js'
import { selectPrivateQuotes } from '../dist/private-history.js'
import { earlierTurnCount } from '../dist/person-reply-style.js'
import { fixture, text } from './fixture.mjs'

const quotes = (...lines) => lines.map((text,i) => ({id:randomUUID(),version:1,sequence:String(1+i*2),text})).reverse()
const ask = '你还记得我收养的白猫叫什么吗？'
const first = '我收养了一只白猫，叫汤圆。'
const correction = '名字改啦，最后定了叫米糕。'

test('retrieve only relevant first-party text, in order, including a subjectless correction', () => {
  const old = quotes(first, correction, '昨天我有点难过。', '我在准备陶艺面试。')
  assert.deepEqual(selectPrivateQuotes(ask, old).map(x=>x.text), [first,correction])
  assert.deepEqual(selectPrivateQuotes('之前那场陶艺面试有结果了', old).map(x=>x.text), ['我在准备陶艺面试。'])
  for (const query of ['嗯。','你还记得吗？','今天我有点难过。','别再提之前的白猫。','上次的画展还记得吗？']) {
    assert.deepEqual(selectPrivateQuotes(query,old), [], query)
  }
  const en = quotes('We adopted a kitten called Peach.', 'Actually, we renamed her Mochi.', 'I had an interview.')
  assert.deepEqual(selectPrivateQuotes('Do you remember the kitten?',en).map(x=>x.text),en.slice(1).reverse().map(x=>x.text))
  assert.deepEqual(selectPrivateQuotes("Don't mention the kitten again.",en),[])
  assert.deepEqual(selectPrivateQuotes(ask,quotes(...Array(6).fill(first))).length,3)
  assert.deepEqual(selectPrivateQuotes(ask,quotes(first.repeat(30))),[])
})

test('recall follows successive corrections without truncating their originals to make room', () => {
  const last = '我说错了，最后定了叫牛奶。'
  const sequence = quotes(first, correction, last)
  assert.deepEqual(selectPrivateQuotes(ask,sequence).map(q=>q.text),[first,correction,last])
  assert.deepEqual(selectPrivateQuotes(ask,quotes(first,correction,last,'我记错了，叫豆花。')),[])
  assert.deepEqual(selectPrivateQuotes(ask,quotes(first,correction,last.repeat(30))),[])
  const [tail,head,original] = sequence
  // Joined correction starts immediately after the original and spans two rows.
  const combined = {...tail,parts:[head,tail],text:head.text+' '+tail.text}
  assert.deepEqual(selectPrivateQuotes(ask,[combined,original]),[original,head,tail])
  const newer=quotes('我收养的白猫毛很长。')[0]
  assert.deepEqual(selectPrivateQuotes(ask,[{...newer,sequence:'7'},combined,original]).map(q=>q.text),[newer.text])
})

test('a later topic boundary suppresses earlier optional quotations without hiding another topic or a new disclosure', () => {
  const noCat = '别再提之前的白猫。'
  const art = '我在准备陶艺面试。'
  const old = quotes(first,correction,art,noCat)
  assert.deepEqual(selectPrivateQuotes(ask,old),[])
  assert.deepEqual(selectPrivateQuotes(ask,quotes(first,correction,'别再提了。')),[])
  assert.deepEqual(selectPrivateQuotes(ask,quotes(first,ask,ask,ask)).map(q=>q.text),[first])
  assert.deepEqual(selectPrivateQuotes(ask,quotes(first,'别再提白猫，改聊陶艺面试吧。',art)).length,0)
  assert.deepEqual(selectPrivateQuotes('记得陶艺面试吗？',quotes(art,'别再提白猫，改聊陶艺面试吧。')).map(q=>q.text),[art])
  assert.deepEqual(selectPrivateQuotes('以前的陶艺面试你还记得吗？',old).map(q=>q.text),[art])
  const recent = '我收养的白猫现在叫小鱼。'
  assert.deepEqual(selectPrivateQuotes(ask,quotes(first,noCat,recent)).map(q=>q.text),[recent])
  const en = quotes('My kitten is called Peach.', 'Please don’t bring up the kitten again.')
  assert.deepEqual(selectPrivateQuotes('Do you remember the kitten?',en),[])
  assert.deepEqual(selectPrivateQuotes(ask,quotes(first,'她说“别再提白猫”。')).some(q=>q.text===first),true)
})

async function setup(t) {
  const f = await fixture(t)
  const a = f.account(), account = f.accounts.get(a.id)
  account.aiTextProcessing = {allowed:false,authorizationVersion:3}
  account.directTextProcessing = {allowed:true,authorizationVersion:3}
  const open = async person => (await f.store.ensure(a.id,person.id,randomUUID())).conversation.id
  const cid = await open(a.person)
  const inputs = []
  async function send(line, options={}) {
    const sent = await f.store.send(a.id,options.cid??cid,randomUUID(),text(line),randomUUID())
    options.beforeRun?.()
    await new GenerationEngine(f.store,{generate:async input=>{
      inputs.push(input)
      await options.during?.()
      return {text:options.reply??'收到。'}
    }}).run(sent.generationJobId)
    const job=await f.store.getJob(a.id,sent.generationJobId)
    assert.equal(job.state,options.expected??'succeeded',JSON.stringify(job.failure))
    return sent.message
  }
  const pad = async () => {
    for (let i=0; i<10; i++) await send('这段时间在散步。')
  }
  const remove = row => f.store.removeMessage(a.id,cid,row.id,randomUUID(),row.version,randomUUID())
  return {f,a,account,cid,open,inputs,send,pad,remove}
}

test('past the live window and across days: isolate people, respect changes and suppress deleted quotes and derived replies', async t => {
  const {f,a,cid,open,inputs,send,pad,remove} = await setup(t)
  const other = {...a.person,id:randomUUID()}
  f.people.set(other.id,other)
  await send('我的白猫叫芝麻。',{cid:await open(other)})
  const original=await send(first,{reply:'我的猜测是棉花。'})
  const updated=await send(correction)
  await pad()
  await f.pool.query("UPDATE messages SET created_at=created_at-interval '2 days' WHERE conversation_id=$1",[cid])
  await send(ask,{reply:'你说过后来叫米糕。'})
  const input=inputs.at(-1)
  assert.equal(input.messages.length,20)
  assert.equal(earlierTurnCount(input.messages),19)
  assert.deepEqual(input.earlierPrivateMessages,[first,correction])
  assert.deepEqual(input.memories,[])
  assert.deepEqual(input.automaticMemories,[])
  assert.equal(input.virtualWorld,undefined)
  await send('晚安。',{reply:'米糕也晚安。'})
  assert.equal(inputs.at(-1).earlierPrivateMessages,undefined)
  await remove(updated)
  await remove(original)
  await send(ask)
  assert.equal(inputs.at(-1).earlierPrivateMessages,undefined)
  assert.doesNotMatch(JSON.stringify(inputs.at(-1).messages),/米糕|芝麻|汤圆|棉花/u)
  assert.ok((await f.store.messages(a.id,cid,'older',undefined,50)).some(m=>m.text==='米糕也晚安。'))
})

test('the database recall path keeps the second correction and respects a boundary on either side of the live window', async t => {
  const {inputs,send,pad} = await setup(t)
  const last = '我说错了，最后定了叫牛奶。'
  for (const line of [first,correction,last]) await send(line)
  await pad()
  await send(ask)
  assert.deepEqual(inputs.at(-1).earlierPrivateMessages,[first,correction,last])
  await send('以后别再提白猫。')
  await send(ask)
  assert.equal(inputs.at(-1).earlierPrivateMessages,undefined)
  await pad()
  await send(ask)
  assert.equal(inputs.at(-1).earlierPrivateMessages,undefined)
})

test('a withdrawn text grant or a renewed storage grant cannot retrieve the old conversation', async t => {
  const {account,inputs,send,pad} = await setup(t)
  await send(first)
  await pad()
  account.storyStorage.authorizationVersion++
  await send(ask)
  assert.equal(inputs.at(-1).earlierPrivateMessages,undefined)
  assert.deepEqual(inputs.at(-1).messages.map(m=>m.text),[ask])
  await send(first)
  await pad()
  account.aiTextProcessing.authorizationVersion=5
  account.directTextProcessing.authorizationVersion=5
  await send(ask)
  assert.equal(inputs.at(-1).earlierPrivateMessages,undefined)
  assert.deepEqual(inputs.at(-1).messages.map(m=>m.text),[ask])
})

for (const phase of ['before','during']) test('delete a quoted turn '+phase+' generation: no stale reply commits',async t=>{
  const {f,a,cid,inputs,send,pad,remove}=await setup(t)
  const source=await send(first)
  await pad()
  const count=inputs.length
  function beforeRun() {
    if (phase!=='before') return
    let reads=0
    const snapshot=f.store.snapshot.bind(f.store)
    f.store.snapshot=async(...args)=>{
      const result=await snapshot(...args)
      if (++reads===2) await remove(source)
      return result
    }
  }
  await send(ask,{beforeRun,expected:'blocked',reply:'Never commit this.',during:phase==='during'?()=>remove(source):undefined})
  assert.equal(inputs.length,count+Number(phase==='during'))
  if (phase==='during') assert.deepEqual(inputs.at(-1).earlierPrivateMessages,[first])
  assert.equal((await f.store.messages(a.id,cid,'older',undefined,50)).some(m=>m.text==='Never commit this.'),false)
})
