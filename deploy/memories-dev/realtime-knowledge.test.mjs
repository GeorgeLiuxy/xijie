import assert from 'node:assert/strict'
import {createHash, randomBytes, randomUUID} from 'node:crypto'
import {createRequire} from 'node:module'
import {test} from 'node:test'
import {fixture as memoryFixture} from '../../backend/services/memories/test/fixture.mjs'
import {fixture as chatFixture, text} from '../../backend/services/conversations/test/fixture.mjs'
import {MemoriesModule, MemoryErrors} from '../../backend/services/memories/dist/http.js'
import {ConversationsModule, ConversationErrors} from '../../backend/services/conversations/dist/http.js'
import {Dependencies} from '../../backend/services/conversations/dist/dependencies.js'
import {GenerationEngine} from '../../backend/services/conversations/dist/engine.js'
import {AutomaticSourceStore} from '../../backend/services/conversations/dist/automatic-sources.js'

const require = createRequire(new URL('../../backend/services/conversations/package.json', import.meta.url))
const {NestFactory} = require('@nestjs/core')

test('a committed import and a newly sent message reach the next direct turn without extraction or embedding', async t => {
  const memories = await memoryFixture(t)
  const chat = await chatFixture(t)
  const owner = chat.account({automaticMemory:true})
  const cookie = 'xijie_dev_session=' + owner.credential
  memories.accounts.set(owner.id, chat.accounts.get(owner.id))
  memories.people.set(owner.person.id, owner.person)
  memories.sessions.set(owner.credential, chat.sessions.get(owner.credential))

  const webOrigin = 'http://127.0.0.1:5184'
  const config = {webOrigin, serviceToken:randomBytes(32).toString('hex'), conversationsToken:randomBytes(32).toString('hex')}
  async function start(module, errors) {
    const app = await NestFactory.create(module, {logger:false, abortOnError:false})
    app.useGlobalFilters(new errors())
    await app.listen(0,'127.0.0.1')
    t.after(()=>app.close())
    return app.getUrl()
  }
  const memoryUrl = await start(MemoriesModule.register(config,memories.store),MemoryErrors)
  const reader = new Dependencies({serviceToken:config.conversationsToken, memoriesOrigin:memoryUrl})
  chat.dependencies.memories = reader.memories.bind(reader)
  chat.dependencies.validateMemories = reader.validateMemories.bind(reader)
  const chatUrl = await start(ConversationsModule.register({...config, sessionCookie:'xijie_dev_session'},chat.store),ConversationErrors)
  async function command(url, body, status, headers={}, method='POST') {
    const response = await fetch(url,{method,headers:{Cookie:cookie,Origin:webOrigin,'X-Xijie-Expected-Session':owner.sessionId,
      'Idempotency-Key':randomUUID(),'Content-Type':'application/json',...headers},body:body === undefined ? undefined : JSON.stringify(body)})
    const value=await response.json()
    assert.equal(response.status,status,JSON.stringify(value))
    return value.data
  }
  const base = memoryUrl+'/v1/persons/'+owner.person.id
  const chatRooms = chatUrl+'/v1/conversations'
  const room = await command(chatRooms,{kind:'direct',personId:owner.person.id},201)
  const send = value => command(chatRooms+'/'+room.id+'/messages',text(value),202)
  const detail = '南侧排练室的开门暗号是银杏七号。'
  const curtain = '南侧排练室的窗帘是陶土红。'
  const fileText = '这一页记的是沿途看到的花草。\n'.repeat(160) + detail + curtain
  const batch = {batchId:randomUUID(),sourceSha256:createHash('sha256').update(fileText).digest('hex'),
    items:[{itemId:randomUUID(),title:'排练手记',body:fileText}]}
  const imported=await command(base+'/memory-imports',batch,200,{'If-Match':'"v1"'})
  const memoryId=imported.items[0].memoryId
  const first=await send('我们约在周五见。')
  // The same committed source is discoverable by the extraction worker before
  // a model reply, a background poll or a semantic index build has occurred.
  const sources=new AutomaticSourceStore(chat.pool,chat.dependencies)
  const accepted=await sources.source(owner.id,first.message.id)
  assert.equal(accepted.personId,owner.person.id)
  assert.equal(accepted.version,first.message.version)
  assert.equal(accepted.text,first.message.text)
  const question=await send('南侧排练室的开门暗号是什么？')
  async function generate(sent, inspect) {
    let captured
    const engine=new GenerationEngine(chat.store,{async generate(input) {
      captured=input
      return {text:'已收到。'}
    }})
    await engine.run(sent.generationJobId)
    assert.ok(captured,'the committed sources should reach the generation boundary')
    await inspect(captured)
    assert.equal((await chat.store.getJob(owner.id,sent.generationJobId)).state,'succeeded')
  }
  await generate(question,async input=>{
    assert.ok(input.messages.some(m=>m.id===first.message.id && m.text==='我们约在周五见。'))
    assert.ok(input.memories.some(m=>m.id===memoryId && m.version===1 && m.body.includes(detail)))
    assert.ok(input.memories.every(m=>!m.body.includes('陶土红')),'the next sentence in the same file answers a different question')
    assert.equal(await input.verifyMemoryInputs(),true)
  })
  const newTopic=await send('给刚烤好的柠檬蛋糕写一句菜单介绍。')
  await generate(newTopic,async input=>{
    assert.deepEqual(input.memories.map(item=>item.id),[],'a new topic must not retrieve the latest imported file by default')
    assert.ok(input.messages.some(m=>m.id===question.message.id),'recent turns must stay available for ordinary conversation')
  })
  const backToRehearsal=await send('说回南侧排练室，开门暗号到底是什么？')
  await generate(backToRehearsal,async input=>{
    assert.ok(input.memories.some(item=>item.id===memoryId && item.body.includes(detail)))
  })
  const askCurtain=await send('那间排练室的窗帘是什么颜色？')
  await generate(askCurtain,async input=>{
    assert.ok(input.memories.some(item=>item.id===memoryId && item.body.includes(curtain)))
    assert.ok(input.memories.every(item=>!item.body.includes('银杏七号')))
  })
  await command(base+'/memories/'+memoryId,undefined,200,{'If-Match':'"v1"'},'DELETE')
  const followup=await send('再核对一下南侧排练室的开门暗号。')
  await generate(followup,async input=>{
    assert.ok(input.messages.every(m=>m.text!=='已收到。'),'reply using the deleted material must not be inherited')
    assert.ok(input.memories.every(m=>m.id!==memoryId))
  })
})
