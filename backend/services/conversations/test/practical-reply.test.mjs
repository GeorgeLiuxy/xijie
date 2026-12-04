import 'reflect-metadata'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {test} from 'node:test'
import {NestFactory} from '@nestjs/core'
import {GenerationEngine} from '../dist/engine.js'
import {ConversationErrors,ConversationsModule,conversationHeaders} from '../dist/http.js'
import {practicalReply} from '../dist/practical-reply.js'
import {createGenerationProvider} from '../dist/provider.js'
import {worldContextRevision} from '../dist/virtual-world.js'
import {fixture,text} from './fixture.mjs'

// Verbatim from the two-person scheduling evaluation, including the question
// at the end. Only the unsupported introductory clause may be removed.
const schedule='我答应陪阿洛收摊，也答应在闭馆前替小齐交作品。时间撞在一起了，我还没告诉他们。你会先跟我说什么？'
const remainder='先把两边的时间和能不能调整弄清楚。既然都答应了，眼下最要紧的是尽快告诉他们时间撞了，别让他们一直按原计划等着。你已经知道收摊和交作品各自最晚要到什么时候吗？'
const reply='先别急着怪自己，'+remainder
const user=body=>({kind:'text',author:{kind:'self'},text:body})
test('practical advice preserves expressed feelings, quotations, creative requests, and incomplete remainders',()=>{
 const input={messages:[user(schedule)]}
 assert.equal(practicalReply(reply,input),remainder)
 assert.equal(practicalReply('先别急着替自己找理由。'+remainder,input),remainder)
 for(const source of [
  '请用以下原话回复。'+schedule,'我在写剧本。'+schedule,'如果扮演一位朋友呢？'+schedule,
  '我很内疚。'+schedule,'I feel guilty. '+schedule,'My bookings overlap. What should I do?',
  '我答应他们了。时间到了。','我有个难题，你会先说什么？','请帮我翻译。'+schedule,
 ])assert.equal(practicalReply(reply,{messages:[user(source)]}),reply,source)
 for(const answer of ['“'+reply+'”','先别急着怪自己。','先别急着怪自己，哪怕时间已经撞在一起。','先别急着怪自己，先把两边的时间。','先别急着怪自己，先把两边的时间理清之后再说也不迟。',"Don't blame yourself. First check both times."]){
  assert.equal(practicalReply(answer,input),answer)
 }
 for(const context of [
  {messages:[user('那件事我一直很自责。'),user(schedule)]},
  {messages:[user('请逐字重复接下来这段文字。'),user(schedule)]},
  {messages:[user('Translate my upcoming dialogue.'),user(schedule)]},
  {...input,person:{catchphrase:'先别急着怪自己'}},
  {...input,memories:[{title:'值班',body:'I was blaming myself over this.'}]},
  {...input,automaticMemories:[{body:'谈过换班',evidence:'是我的错。'}]},
  {messages:[{...user(schedule),author:{kind:'persona'}}]},
 ])assert.equal(practicalReply(reply,context),reply)
})

test('ordinary HTTP delivery persists the recorded SDK reply on both direct routes and preserves world decisions',async t=>{
 const f=await fixture(t)
 const config={webOrigin:'http://localhost',serviceToken:randomUUID(),queueSchema:f.queueSchema}
 const app=await NestFactory.create(ConversationsModule.register(config,f.store),{logger:false})
 app.use(conversationHeaders);app.useGlobalFilters(new ConversationErrors())
 await app.listen(0,'127.0.0.1');t.after(()=>app.close())
 const origin=await app.getUrl()
 const env={NODE_ENV:'test',MODEL_BASE_URL:'https://api.openai.com/v1',MODEL_API_KEY:'fictional-test-key',MODEL_NAME:'gpt-6-luna',MODEL_EXECUTION_ENABLED:'true',MODEL_ALLOWED_ACCOUNT_IDS:''}
 for(const [key,value] of Object.entries(env)){
  const previous=process.env[key];process.env[key]=value
  t.after(()=>{if(previous===undefined)delete process.env[key];else process.env[key]=previous})
 }
 for(const mode of ['text','chat','clarify','execute']){
  const a=f.account()
  process.env.MODEL_ALLOWED_ACCOUNT_IDS=a.id
  a.person.worldVersion=1
  const world={accountId:a.id,personId:a.person.id,personVersion:1,worldVersion:1,reality:'virtual',branch:'main',
   currentWorld:{id:a.person.worldId,code:'courtyard',displayName:'日光庭院',catalogVersion:1,enabled:true},recentMovements:[]}
  f.dependencies.virtualWorld=async()=>({...world,revision:worldContextRevision(world)})
  if(mode!=='text')f.accounts.get(a.id).worldActionProcessing={allowed:true,authorizationVersion:1}
  const headers={Origin:config.webOrigin,Cookie:'xijie_dev_session='+a.credential,'X-Xijie-Expected-Session':a.sessionId}
  async function request(path,body){
   const res=await fetch(origin+'/v1/'+path,body?{method:'POST',headers:{...headers,'Content-Type':'application/json','Idempotency-Key':randomUUID()},body:JSON.stringify(body)}:{headers})
   const json=await res.json();assert(res.ok,JSON.stringify(json));return json.data
  }
  const source=mode==='execute'?schedule+'先去庭院挥挥手。':schedule
  const conversation=await request('conversations',{kind:'direct',personId:a.person.id})
  const path='conversations/'+conversation.id+'/messages'
  const sent=await request(path,text(source))
  let calls=0
  const provider=createGenerationProvider({fetch:async(_url,wire)=>{
   calls++
   const content=JSON.parse(wire.body).messages.at(-1).content
   assert.equal(mode==='text'?content:JSON.parse(content).currentMessage.text,source)
   const action=mode==='execute'?{action:{requestQuote:'先去庭院挥挥手。',summary:'在庭院挥手。',memory:'我在庭院挥了挥手。'}}:{}
   const answer=mode==='text'?reply:JSON.stringify({text:reply,decision:mode,...action})
   return Response.json({id:'chatcmpl-recorded',object:'chat.completion',created:1,model:'test',choices:[{index:0,message:{role:'assistant',content:answer},finish_reason:'stop'}]})
  }})
  await new GenerationEngine(f.store,provider).run(sent.generationJobId)
  const job=await request('generation-jobs/'+sent.generationJobId)
  assert.equal(job.state,'succeeded',JSON.stringify(job));assert.equal(calls,1)
  const recorded=await request(path)
  assert.equal(recorded.find(m=>m.author.kind==='self').text,source)
  assert.equal(recorded.find(m=>m.author.kind==='persona').text,['text','chat'].includes(mode)?remainder:reply)
 }
})
