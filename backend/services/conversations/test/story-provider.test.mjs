import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {createStoryProvider,storyOutput} from '../dist/story-provider.js'
import {projectLifeContinuity} from '../dist/story-continuity.js'
import {offlineOpportunity,recentLocalEpisodes} from '../dist/story-opportunities.js'
function fixture(t,mode='branch'){const keys=['MODEL_BASE_URL','MODEL_NAME','MODEL_API_KEY','MODEL_EXECUTION_ENABLED','MODEL_ALLOWED_ACCOUNT_IDS','NODE_ENV'],saved=keys.map(k=>[k,process.env[k]]);t.after(()=>{for(const[k,v]of saved)v===undefined?delete process.env[k]:process.env[k]=v});const accountId=randomUUID(),person={id:randomUUID(),accountId,displayName:'Synthetic character',relationship:'friend',story:'Synthetic profile',worldId:randomUUID(),worldVersion:1,version:1,accessVersion:1,status:'active',photos:['PRIVATE_PHOTO_SENTINEL']};Object.assign(process.env,{MODEL_BASE_URL:'https://api.openai.com/v1',MODEL_NAME:'gpt-6-test',MODEL_API_KEY:'synthetic-key',MODEL_ALLOWED_ACCOUNT_IDS:accountId,MODEL_EXECUTION_ENABLED:'true',NODE_ENV:'test'});return{mode,accountId,jobId:randomUUID(),attemptId:randomUUID(),permission:{allowed:true,authorizationVersion:3},authorizationVersion:3,aiTextProcessing:{allowed:true,authorizationVersion:5},aiAuthorizationVersion:5,person,scene:{world:{id:person.worldId,code:'courtyard',displayName:'Synthetic courtyard'},worldVersion:1},messages:mode==='branch'?[{id:randomUUID(),version:1,text:'Wave twice in this story.',authorKind:'self'}]:[],events:[],memories:[{id:randomUUID(),version:1,title:'Synthetic treasure',body:'Synthetic shared text',private:'EXTRA_SENTINEL'}],signal:new AbortController().signal}}
const response=value=>new Response(JSON.stringify({id:'actual-test-response',model:'synthetic-model',created:1,choices:[{index:0,message:{role:'assistant',content:JSON.stringify(value)},finish_reason:'stop'}],usage:{prompt_tokens:10,completion_tokens:10,total_tokens:20}}),{status:200,headers:{'Content-Type':'application/json'}})
test('real SDK serialization carries only approved branch/offline text and requires actual provenance',async t=>{for(const mode of ['branch','offline'])await t.test(mode,async t=>{const input=fixture(t,mode),value=mode==='branch'?{decision:'execute',text:'A finite virtual response',action:{requestQuote:input.messages[0].text,summary:'Waved twice',memory:'Waved twice'}}:{decision:'event',text:'A daily virtual response',summary:'Observed clouds',memory:'Observed clouds'};let calls=0;const provider=createStoryProvider({fetch:async(url,init)=>{calls++;assert.equal(new URL(url).origin,'https://api.openai.com');const body=JSON.parse(init.body);assert.equal(body.store,false);assert.equal(body.max_completion_tokens,4000);assert.equal(init.redirect,'error');const context=JSON.parse(body.messages[1].content);assert.equal(context.scene.line,mode==='branch'?'独立故事分支':'main');assert.equal(context.messages.length,mode==='branch'?1:0);for(const omitted of [input.accountId,input.person.id,input.jobId,input.attemptId,input.person.worldId,'PRIVATE_PHOTO_SENTINEL','EXTRA_SENTINEL','synthetic-key'])assert(!init.body.includes(omitted));return response(value)}});const result=await provider.generate(input);assert.equal(result.provenance.responseId,'actual-test-response');assert.equal(result.provenance.promptVersion,mode==='branch'?'person-story-branches-v1':'person-offline-life-v1');assert.equal(calls,1)})})
test('independent exact grants and unsupported endpoint fail before transport; errors have no fallback',async t=>{const input=fixture(t),provider=createStoryProvider({fetch:async()=>assert.fail('transport forbidden')});for(const permission of [{allowed:false,authorizationVersion:3},{allowed:true,authorizationVersion:4}])await assert.rejects(provider.generate({...input,permission}),{code:'STORY_BRANCH_PERMISSION_REQUIRED'});await assert.rejects(provider.generate({...input,aiAuthorizationVersion:4}),{code:'AI_PERMISSION_REQUIRED'});process.env.MODEL_BASE_URL='http://127.0.0.1:54321/v1';await assert.rejects(createStoryProvider({fetch:async()=>assert.fail('loopback must not transport')}).generate(input),{code:'STORY_BRANCH_PERMISSION_REQUIRED'});process.env.MODEL_BASE_URL='https://api.openai.com/v1';let calls=0;await assert.rejects(createStoryProvider({fetch:async()=>{calls++;throw Error('synthetic')}}).generate(input),{code:'MODEL_REQUEST_FAILED'});assert.equal(calls,1)})
test('offline strict output accepts none without fabricated events and rejects actions/extra structure',()=>{const input={mode:'offline',messages:[]};assert.deepEqual(storyOutput({decision:'none'},input),{decision:'none',text:''});for(const value of [{decision:'none',summary:'fake'},{decision:'execute',text:'fake'},{decision:'event',text:'ok',summary:'ok',memory:'ok',asset:1},{decision:'event',text:'ok',summary:'x'.repeat(601),memory:'ok'},{decision:'event',text:'ok',summary:'ok',memory:'\ud800'}])assert.throws(()=>storyOutput(value,input),{code:'MODEL_INVALID_OUTPUT'})})

test('recent affect fades and open interests expire independently of recollection', () => {
  const scene = {worldId: randomUUID(), worldVersion: 1}
  const event = {...scene, occurredAt: '2026-08-01T08:00:00Z', memory: '放下画笔时有些懊恼，还惦记桥面落下的影子。',
    lifeContinuity: {moodQuote: '有些懊恼', interestQuote: '还惦记桥面落下的影子'}}
  const start = Date.parse(event.occurredAt), hour = 3_600_000
  const at = hours => projectLifeContinuity([event], scene, start + hours * hour)
  assert.equal(at(0).mood.strength, 'fresh')
  assert.equal(at(24).mood.strength, 'fading')
  assert.equal(at(48).mood, undefined)
  assert.equal(at(72).openInterest.evidence, event.lifeContinuity.interestQuote)
  assert.equal(at(168), undefined)
  assert.equal(at(-1), undefined)
  assert.equal(projectLifeContinuity([event], {...scene, worldVersion: 3}, start), undefined)
  assert.equal(projectLifeContinuity([{...event, lifeContinuity: undefined}], scene, start), undefined)
})

test('offline model consumes only grounded current cues and can let a prior interest end', async t => {
  const input = fixture(t, 'offline')
  const prior = {id:randomUUID(), version:1, worldId:input.scene.world.id, worldVersion:1,
    worldName:input.scene.world.displayName, inherited:true, summary:'A walk in the courtyard.',
    memory:'I felt curious about the nesting swallows.', occurredAt:new Date(Date.now()-26*3_600_000).toISOString(),
    lifeContinuity:{moodQuote:'felt curious', interestQuote:'nesting swallows'}}
  input.events.push(prior)
  const value = {decision:'event',text:'I stayed and watched until the courtyard quieted.',summary:'Watched a swallow land.',
    memory:'I felt content after watching the swallow land.',lifeContinuity:{moodQuote:'felt content'}}
  const provider = createStoryProvider({fetch: async (_url, init) => {
    const context = JSON.parse(JSON.parse(init.body).messages[1].content)
    assert.deepEqual(context.lifeContinuity, {sourceOccurredAt:prior.occurredAt,
      mood:{evidence:'felt curious',strength:'fading'},openInterest:{evidence:'nesting swallows'}})
    assert.equal(context.events[0].inCurrentResidency, true)
    assert.equal(context.events[0].lifeContinuity, undefined)
    assert(!init.body.includes(prior.id))
    return response(value)
  }})
  const result = await provider.generate(input)
  assert.deepEqual(result.lifeContinuity, {moodQuote:'felt content'})
  assert.equal(result.provenance.promptRevision, 'interest-v4')
  const unresolved='I am still curious about the nesting swallows'
  assert.throws(()=>storyOutput({...value,memory:unresolved,lifeContinuity:undefined,
    interestEnd:{previousInterest:'nesting swallows',outcome:'resolved',evidence:unresolved}},input),{code:'MODEL_INVALID_OUTPUT'})
  for (const extra of [{moodQuote:'different'}, {interestQuote:' '}, {}, {mood:'happy'}, {interestQuote:'x'.repeat(121)}]) {
    assert.throws(() => storyOutput({...value, lifeContinuity:extra}, input), {code:'MODEL_INVALID_OUTPUT'})
  }
  assert.throws(() => storyOutput({decision:'none', lifeContinuity:value.lifeContinuity}, input), {code:'MODEL_INVALID_OUTPUT'})
})

test('a misquoted optional mood does not discard a real episode or become a fact',async t=>{
 const input=fixture(t,'offline'), memory='数过地上的叶子。我还想知道树叶为什么卷起来。'
 const value={decision:'event',text:memory,summary:'数过落叶',memory,
  lifeContinuity:{moodQuote:'很兴奋',interestQuote:'还想知道树叶为什么卷起来'}}
 const provider=createStoryProvider({fetch:async()=>response(value)})
 const result=await provider.generate(input)
 assert.equal(result.action.memory,memory)
 assert.deepEqual(result.lifeContinuity,{interestQuote:'还想知道树叶为什么卷起来'})
 value.lifeContinuity={inventedField:'很兴奋'}
 await assert.rejects(provider.generate(input),{code:'MODEL_INVALID_OUTPUT'})
})

test('a third near-identical episode becomes no progress; same setting with a genuinely different action can commit', t => {
  const input=fixture(t,'offline')
  const seed=(summaries)=>summaries.map((summary,i)=>({
    id:randomUUID(),worldId:input.scene.world.id,worldVersion:1,occurredAt:new Date(1000*i).toISOString(),summary,memory:summary,
  }))
  const output=summary=>storyOutput({decision:'event',text:summary,summary,memory:summary},input)
  const examples=[
    ['在日光庭院听风吹纸页，留意到纸页声短促、树叶声更散。','在日光庭院听风吹纸页，留意到纸页声短促，树叶声拖得更久。','侧耳分辨那阵窸窣，纸声急而叶声长。'],
    ['沿着小路散步。','在石阶旁溜达了一圈。','慢慢踱过院角，再绕着走回去。'],
    ['Took a walk around the courtyard.','Strolled beside the wall.','Wandered along the path.'],
  ]
  for(const [a,b,third] of examples){
    input.events=seed([a,b]).reverse()
    const past=recentLocalEpisodes(input.events,input.scene),plan=offlineOpportunity(input.jobId,past)
    assert.equal(plan.changeOfActionRequired,true)
    assert.equal(plan.previousEpisode.did,b)
    assert.deepEqual(offlineOpportunity(input.jobId,past),plan)
    assert.deepEqual(output(third),{text:'',decision:'none'})
    assert.equal(output('用指尖画出一片树叶的轮廓，线条歪了，便笑着收手。').decision,'event')
    input.events[0].worldVersion=2
    assert.equal(output(third).decision,'event')
  }
})

test('a completed finding cannot become an open wish in new or previously stored episodes', t => {
  const input=fixture(t,'offline')
  for(const conclusion of ['觉得纸页声短促，树叶声更散。','两种声音贴在一起时，长短差异很清楚。','纸页声短短落下，树叶声慢慢散开']){
    const memory='有些高兴。'+conclusion,lifeContinuity={moodQuote:'有些高兴',interestQuote:conclusion}
    const result=storyOutput({decision:'event',text:memory,summary:conclusion,memory,lifeContinuity},input)
    assert.deepEqual(result.lifeContinuity,{moodQuote:'有些高兴'})
    const scene={worldId:input.scene.world.id,worldVersion:1}
    assert.equal(projectLifeContinuity([{...scene,memory,occurredAt:new Date().toISOString(),lifeContinuity}],scene).openInterest,undefined)
  }
  const question='还想弄清背风处会不会更安静'
  assert.deepEqual(storyOutput({decision:'event',text:question,summary:'在回廊停下。',memory:question,
    lifeContinuity:{interestQuote:question}},input).lifeContinuity,{interestQuote:question})
})
