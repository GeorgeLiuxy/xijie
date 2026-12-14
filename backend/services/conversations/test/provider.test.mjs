import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { createGenerationProvider } from '../dist/provider.js'
import { personPerspective } from '../dist/person-reply-style.js'

test('direct replies keep the actor, latest turn and conversation breaks distinct across personae', async t => {
  const cases = [
    {story:'他习惯先听完，再问要不要帮忙。', tone:'quiet', text:'面试砸了。先别劝我。', followUp:'算了，我们聊点别的吧。', gap:5, expected:undefined},
    {story:'她平时会打趣，遇到正经事就收起来。', tone:'witty', text:'大家都笑了，我没觉得好笑。', followUp:'今天有件真的好笑的事。', gap:18 * 60, expected:2},
    {story:'They usually ask one practical question.', tone:'stern', text:'No advice today.', followUp:'Actually, can we work it out together?', gap:3, expected:undefined},
    {story:'她平时先听我说，遇到不同意见会直说。', tone:'gentle', text:'我还在为比赛失落。', followUp:'后来有转机，选上了！', gap:2 * 24 * 60, expected:2},
    {story:'习惯直接回答。', tone:'quiet', text:'我去了集市。', followUp:'你在那儿见过小舟吗？', gap:12, expected:undefined},
    {story:'有疑问会坦白说。', tone:'gentle', text:'还没把名单贴出去。', followUp:'改一下，名单昨晚就贴出去了。现在还有什么办法？', gap:2, expected:undefined},
    {story:'Careful about promises.', tone:'gentle', text:'I thought the invitations had already gone out.', followUp:'Actually, they are still drafts. What do you think?', gap:8, expected:undefined},
    {story:'她讲究分寸。', tone:'quiet', text:'我们讨论一下。', followUp:'如果都已经寄出去了，你会怎么收场？我是在打比方。', gap:1, expected:undefined},
    {story:'她会坦白讲出担心。', tone:'gentle', text:'我们两个定好了周三轮值。', followUp:'我发了改期通知，对方还没回复。你怎么看？', gap:2, expected:undefined},
  ]
  const env={NODE_ENV:'test',MODEL_EXECUTION_ENABLED:'true',MODEL_BASE_URL:'https://api.openai.com/v1',MODEL_NAME:'gpt-6-luna',MODEL_API_KEY:'synthetic-key',MODEL_ALLOWED_ACCOUNT_IDS:'',MODEL_API_KEY_FILE:undefined}
  for (const [key,value] of Object.entries(env)) {
    const old=process.env[key]
    if(value===undefined)delete process.env[key];else process.env[key]=value
    t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old})
  }
  for (const c of cases) {
    const accountId=randomUUID()
    process.env.MODEL_ALLOWED_ACCOUNT_IDS=accountId
    const at=minute=>new Date(Date.UTC(2026,1,1,12,minute)).toISOString()
    const messages=[
      {author:{kind:'self'},text:c.text,createdAt:at(0)},
      {author:{kind:'persona'},text:'A reply in this conversation.',createdAt:at(1)},
      {author:{kind:'self'},text:c.followUp,createdAt:at(1+c.gap)},
    ]
    const provider=createGenerationProvider({fetch:async (_url,req)=>{
      const wire=JSON.parse(req.body).messages
      const instruction=wire[0].content
      const context=JSON.parse(instruction.slice(instruction.indexOf('{"name"')))
      assert.equal(context.story,c.story)
      assert.equal(context.userResponsePreferences.conversationTone,c.tone)
      assert.equal(context.earlierTurnCount,c.expected)
      assert.ok(!instruction.includes(personPerspective.trim()))
      assert.match(instruction,/不自动写成文案、比喻或作品赏析/u)
      assert.match(instruction,/已经做完的事.+事后沟通、更正或补救/u)
      assert.match(instruction,/作假设或更正先前叙述时，照最新原话/u)
      assert.match(instruction,/只在原话确有既有约定.+仍可能未经对方同意/u)
      assert.match(instruction,/对方只说遇到困难时，直接接这个困难/u)
      assert.match(instruction,/用户.*提出更正时，立即调整/u)
      assert.match(instruction,/分清用户明说的感受/u)
      assert.match(instruction,/一次往事可以作为例子/u)
      assert.match(instruction,/不要凭空认人或断言从没见过/u)
      assert.match(instruction,/按已知习惯选第一反应/u)
      assert.match(instruction,/用户转而明确求助时直接帮忙/u)
      assert.match(instruction,/不用查询系统、资料或记录的口吻/u)
      assert.deepEqual(wire.slice(1).map(({role,content})=>[role,content]),[
        ['user',c.text],['assistant',messages[1].text],['user',c.followUp],
      ])
      for(const forbidden of ['offline-event-sentinel','other-person-encounter-sentinel',accountId,messages[0].createdAt])assert(!req.body.includes(forbidden))
      return Response.json({id:'mock',object:'chat.completion',created:1,model:'fixture',choices:[{index:0,message:{role:'assistant',content:'Test transport.'},finish_reason:'stop'}]})
    }})
    await provider.generate({accountId,jobId:randomUUID(),attemptId:randomUUID(),aiTextProcessing:{allowed:true,authorizationVersion:1},
      person:{id:randomUUID(),displayName:'Fictional test person',story:c.story,conversationTone:c.tone},messages,
      worldEvents:[{memory:'offline-event-sentinel'}],encounters:[{name:'other-person-encounter-sentinel'}],signal:new AbortController().signal})
  }
})

test('SDK requires independent AI consent and the authorized provider before transmitting text', async t => {
  const names = ['MODEL_BASE_URL','MODEL_NAME','MODEL_API_KEY','MODEL_EXECUTION_ENABLED','MODEL_ALLOWED_ACCOUNT_IDS','NODE_ENV']
  const previous = new Map(names.map(name => [name,process.env[name]]))
  t.after(() => { for (const [name,value] of previous) value === undefined ? delete process.env[name] : process.env[name] = value })
  const input = {
    jobId:randomUUID(), attemptId:randomUUID(), accountId:randomUUID(),
    aiTextProcessing:{allowed:true,authorizationVersion:1},
    person:{id:randomUUID(),displayName:'Synthetic fixture',relationship:'fictional',story:'说话常停顿一下再回应。',conversationTone:'quiet',personality:['用短句'],calledMe:'小禾',catchphrase:'慢慢来'},
    messages:[{author:{kind:'self'},text:'Synthetic test message'}], signal:new AbortController().signal,
  }
  for (const name of names) delete process.env[name]
  await assert.rejects(createGenerationProvider().generate({...input,aiTextProcessing:undefined}),{code:'AI_PERMISSION_REQUIRED'})
  await assert.rejects(createGenerationProvider().generate(input),{code:'MODEL_NOT_CONFIGURED'})
  Object.assign(process.env,{MODEL_EXECUTION_ENABLED:'true',NODE_ENV:'test',MODEL_BASE_URL:'https://api.openai.com/v1',MODEL_NAME:'gpt-6-luna',MODEL_API_KEY:'synthetic-key'})
  let calls=0
  const options={async fetch(url,options){
    calls++
    assert.equal(options.redirect,'error')
    assert.equal(String(url),'https://api.openai.com/v1/chat/completions')
    const body=JSON.parse(options.body)
    assert.equal(body.max_tokens,undefined)
    assert.equal(body.max_completion_tokens,1000)
    assert.equal(body.store,false)
    assert.equal(body.reasoning_effort,'none')
    assert.equal(options.body.includes('synthetic-key'),false)
    const instructions=body.messages[0].content
    const profile=JSON.parse(instructions.slice(instructions.indexOf('{"name"')))
    assert.equal(profile.userResponsePreferences.conversationTone,input.person.conversationTone)
    assert.deepEqual(profile.personality,input.person.personality)
    assert.equal(profile.story,input.person.story)
    assert.equal(profile.calledMe,input.person.calledMe)
    assert.equal(profile.catchphrase,input.person.catchphrase)
    assert.match(instructions,/优先采用用户在人物设置中明确选择的 conversationTone/u)
    assert.match(instructions,/只在合适时自然使用称呼和口头禅/u)
    assert.match(instructions,/不从年龄、照片或关系套用性格/u)
    assert.equal(body.messages.at(-1).content,'Synthetic test message')
    return new Response(JSON.stringify({id:'intercepted-sdk-fixture',object:'chat.completion',created:1,model:body.model,
      choices:[{index:0,message:{role:'assistant',content:'Intercepted request fixture.'},finish_reason:'stop'}]}),
      {status:200,headers:{'Content-Type':'application/json'}})
  }}
  await assert.rejects(createGenerationProvider(options).generate(input),{code:'MODEL_EXECUTION_UNAVAILABLE',retryable:false,blocked:true})
  process.env.MODEL_ALLOWED_ACCOUNT_IDS=input.accountId
  process.env.MODEL_EXECUTION_ENABLED='false'
  await assert.rejects(createGenerationProvider(options).generate(input),{code:'MODEL_EXECUTION_UNAVAILABLE',retryable:false,blocked:true})
  process.env.MODEL_EXECUTION_ENABLED='true'
  for (const permission of [undefined,{allowed:false,authorizationVersion:2},{allowed:1,authorizationVersion:1},{allowed:true,authorizationVersion:0},{allowed:true,authorizationVersion:'1'}, {allowed:true,authorizationVersion:NaN}]) {
    await assert.rejects(createGenerationProvider(options).generate({...input,aiTextProcessing:permission}),{code:'AI_PERMISSION_REQUIRED'})
  }
  assert.equal(calls,0)
  assert.deepEqual(await createGenerationProvider(options).generate(input),{text:'Intercepted request fixture.'})
  assert.equal(calls,1)
  process.env.MODEL_BASE_URL='https://api.openai.com/v1/'
  assert.deepEqual(await createGenerationProvider(options).generate(input),{text:'Intercepted request fixture.'})
  for (const url of ['https://another-provider.example/v1','http://127.0.0.1:12345/v1','https://api.openai.com/v2','https://api.openai.com:8443/v1']) {
    process.env.MODEL_BASE_URL=url
    await assert.rejects(createGenerationProvider(options).generate(input),{code:'MODEL_EXECUTION_UNAVAILABLE'})
  }
  assert.equal(calls,2)
  process.env.NODE_ENV='production'
  process.env.MODEL_BASE_URL='https://api.openai.com/v1'
  await assert.rejects(createGenerationProvider(options).generate(input),{code:'MODEL_NOT_CONFIGURED'})
  assert.equal(calls,2)
})

test('the real SDK transport meters reported usage without counting omitted cache or prompt quantities as zero', async t => {
  const accountId=randomUUID()
  const env={NODE_ENV:'development',MODEL_EXECUTION_ENABLED:'true',MODEL_ALLOWED_ACCOUNT_IDS:accountId,MODEL_BASE_URL:'https://api.openai.com/v1',MODEL_NAME:'gpt-5-mini',MODEL_API_KEY:'synthetic-key',MODEL_API_KEY_FILE:undefined,XIJIE_IDENTITY_URL:'http://127.0.0.1:2222',XIJIE_CONVERSATIONS_SERVICE_TOKEN:'1'.repeat(64)}
  for(const [key,value] of Object.entries(env)){
    const previous=process.env[key]
    if(value===undefined)delete process.env[key];else process.env[key]=value
    t.after(()=>{if(previous===undefined)delete process.env[key];else process.env[key]=previous})
  }
  const finishes=[]
  t.mock.method(globalThis,'fetch',async(url,request)=>{
    assert.equal(url.origin,'http://127.0.0.1:2222')
    const body=JSON.parse(request.body)
    if(url.pathname.endsWith('/claim'))return Response.json({data:{id:body.attemptId}})
    finishes.push(body)
    return Response.json({data:{allowed:body.succeeded}})
  })
  let usage={prompt_tokens:100,completion_tokens:10,prompt_tokens_details:{cached_tokens:40}},providerFailure=false
  const provider=createGenerationProvider({fetch:async url=>{
    assert.equal(String(url),'https://api.openai.com/v1/chat/completions')
    if(providerFailure)return Response.json({error:{message:'Private synthetic failure'}},{status:503})
    return Response.json({id:'synthetic-provider-response',object:'chat.completion',created:1,model:'gpt-5-mini-2025-08-07',
      choices:[{index:0,message:{role:'assistant',content:'Synthetic reply.'},finish_reason:'stop'}],usage})
  }})
  const input={
    accountId,jobId:randomUUID(),attemptId:randomUUID(),signal:new AbortController().signal,
    aiTextProcessing:{allowed:true,authorizationVersion:1},
    person:{id:randomUUID(),displayName:'Synthetic fixture',relationship:'fictional',story:'Invented test data only.'},
    messages:[{author:{kind:'self'},text:'Synthetic test message'}],
  }
  await provider.generate(input)
  usage={completion_tokens:0}
  await provider.generate({...input,attemptId:randomUUID()})
  providerFailure=true
  await assert.rejects(provider.generate({...input,attemptId:randomUUID()}),{code:'MODEL_REQUEST_FAILED'})
  assert.deepEqual(finishes.map(({succeeded,usage})=>[succeeded,usage.state,usage.resolvedModel,usage.inputTokens,usage.outputTokens,usage.cachedInputTokens]),[
    [true,'returned','gpt-5-mini-2025-08-07',100,10,40],
    [true,'returned','gpt-5-mini-2025-08-07',null,0,null],
    [false,'failed',null,null,null,null],
  ])
  assert.doesNotMatch(JSON.stringify(finishes),/Synthetic reply|Private synthetic failure|synthetic-provider-response|synthetic-key/)
})
