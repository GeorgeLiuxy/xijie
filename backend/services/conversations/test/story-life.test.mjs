import assert from 'node:assert/strict'
import {test} from 'node:test'
import {randomUUID} from 'node:crypto'
import {fixture,text} from './fixture.mjs'
import {worldContextRevision} from '../dist/virtual-world.js'
import {GenerationEngine} from '../dist/engine.js'
import {StoryEngine} from '../dist/story-engine.js'
import {projectLifeContinuity} from '../dist/story-continuity.js'
import {storyOutput} from '../dist/story-provider.js'
import {exportConversations,eraseConversations} from '../dist/data-rights.js'
import {validateStoryControls} from '../../../../deploy/recovery/story-controls.mjs'
const provenance={model:'synthetic',responseId:'synthetic-response',promptVersion:'person-world-actions-v1',promptRevision:'history-v3'}

test('a paused branch stays readable and a refused new branch or turn leaves no job',async t=>{
 const {f,a,person}=await setup(t),account=f.accounts.get(a.id)
 const service=f.store.stories, create=()=>service.createBranch(a.id,person().id,randomUUID(),{name:'Synthetic branch'})
 const branch=await create(),key=randomUUID(),body=text('Remember this')
 const one=await service.send(a.id,branch.id,key,body)
 account.storyBranchModelAvailable=false
 const unavailable={status:409,code:'MODEL_EXECUTION_UNAVAILABLE'}
 await assert.rejects(create(),unavailable)
 await assert.rejects(service.send(a.id,branch.id,randomUUID(),text('Do not submit')),unavailable)
 const branches=await service.branches(a.id,person().id)
 assert.equal(branches.length,1)
 assert.equal(branches[0].canSend,false)
 assert.equal((await service.branch(a.id,branch.id)).dto.canSend,false)
 assert.equal((await service.messages(a.id,branch.id)).length,1)
 assert.equal((await service.send(a.id,branch.id,key,body)).message.id,one.message.id)
 assert.equal((await f.pool.query('SELECT * FROM story_jobs')).rowCount,1)
})

test('an unrelated episode preserves an earlier question; a grounded ending stops it for chat and later life', async t => {
 for(const outcome of ['resolved','released'])await t.test(outcome, async t=>{
  const s=await setup(t,{virtualDays:true}),{f,a,cid}=s,person=s.person()
  await f.store.stories.setLife(a.id,person.id,randomUUID(),1,{enabled:true,timeZone:'UTC'})
  const seed=await s.main('Notice the echo in the north passage.')
  const question='还想知道北边的回声从哪来'
  const ending=outcome==='resolved'?'原来是廊角有两面墙把声音折了回来':'我决定先放下那阵回声，安静待一会'
  const episodes=[
   {memory:'听见回声，有点急。我'+question+'。',summary:'听了北边廊下的回声',lifeContinuity:{interestQuote:question,moodQuote:'有点急'}},
   {memory:'沿路数过地上的落叶，心里很静。',summary:'数了沿路的落叶',lifeContinuity:{moodQuote:'心里很静'}},
   {memory:ending,summary:'停在廊角拍了一下掌',interestEnd:{outcome,previousInterest:question,evidence:ending}},
  ]
  for(const [index,episode] of episodes.entries()){
   await f.pool.query('UPDATE test_day_offset SET days=$1',[index-2])
   const {id}=await due(s)
   let called=false
   await new StoryEngine(f.store.stories,{async generate(input){
    called=true
    const cues=projectLifeContinuity(input.events,person)
    if(index===2){
     assert.equal(cues.mood.evidence,'心里很静')
     assert.equal(cues.openInterest.evidence,question)
     for(const interestEnd of [{...episode.interestEnd,previousInterest:'不是本人的疑问'},{...episode.interestEnd,evidence:'没有发生的结局'}]){
      assert.throws(()=>storyOutput({decision:'event',text:ending,summary:episode.summary,memory:ending,interestEnd},input),{code:'MODEL_INVALID_OUTPUT'})
     }
    }
    const {memory,summary,...cuesOut}=episode
    return {text:memory,decision:'event',action:{summary,memory,requestQuote:'授权内的每日虚拟生活'},...cuesOut,
     provenance:{provider:'openai',model:'synthetic',responseId:id,promptVersion:'person-offline-life-v1',promptRevision:'interest-v4'}}
   }}).run('offline',id)
   const job=await f.store.stories.find('offline',id)
   assert(called)
   assert.equal(job.decision,'event')
   const row=(await f.pool.query('SELECT life_interest_status,life_interest_end_quote FROM person_world_events WHERE id=$1',[job.event_id])).rows[0]
   assert.equal(row.life_interest_status,['open','background',outcome][index])
   assert.equal(row.life_interest_end_quote,index===2?ending:null)
   const {input}=await s.main('还有什么让你惦记的吗？',false)
   assert.equal(projectLifeContinuity(input.worldEvents,person)?.openInterest?.evidence,index===2?undefined:question)
  }
  await f.store.removeMessage(a.id,cid,seed.sent.message.id,randomUUID(),1,randomUUID())
  assert.deepEqual(await f.store.stories.lifeEvents(a.id,person.id),[])
 })
})

test('recent private life remains available for recall after forty virtual days', async t=>{
 const s=await setup(t,{virtualDays:true}),{f,a}=s,person=s.person()
 await f.pool.query('UPDATE test_day_offset SET days=-39')
 await f.store.stories.setLife(a.id,person.id,randomUUID(),1,{enabled:true,timeZone:'UTC'})
 let lastId,oldId
 const activities=['He listened','She drew','I sang','I walked']
 for(let day=0;day<40;day++){
  await f.pool.query('UPDATE test_day_offset SET days=$1',[day-39])
  const {id}=await due(s)
  await new StoryEngine(f.store.stories,{async generate(input){
   const summary=activities[day%activities.length]+' on day '+day+(day===30?' saffron':'')
   const result=output(input,'event')
   return {...result,action:{...result.action,summary,memory:summary},provenance:{...result.provenance,promptRevision:'interest-v4'}}
  }}).run('offline',id)
  const job=await f.store.stories.find('offline',id)
  assert.equal(job.decision,'event')
  lastId=job.event_id
  if(day===30)oldId=job.event_id
 }
 const {input}=await s.main('What happened on day 39?',false)
 assert(input.worldEvents.some(event=>event.id===lastId),'the newest committed event must remain reachable')
 const recall=await s.main('saffron',false)
 assert(recall.input.worldEvents.some(event=>event.id===oldId),'explicit older recollection survives the new storyline')
})

test('a third equivalent action from the offline provider consumes the day without writing a world event', async t => {
  const s=await setup(t), personId=s.person().id
  await s.main('在院子旁边散步')
  await s.main('一路踱到廊下')
  await s.f.store.stories.setLife(s.a.id,personId,randomUUID(),1,{enabled:true,timeZone:'UTC'})
  const run=await due(s)
  await new StoryEngine(s.f.store.stories,{async generate(input){
    assert.equal(input.events.length,2)
    const result=output(input,'event')
    result.action.summary='沿原路溜达了一圈'
    return {...result,provenance:{...result.provenance,promptRevision:'variation-v3'}}
  }}).run('offline',run.id)
  const job=await s.f.store.stories.find('offline',run.id)
  assert.equal(job.state,'succeeded')
  assert.equal(job.decision,'none')
  assert.equal(job.event_id,null)
  assert.deepEqual(await s.f.store.stories.lifeEvents(s.a.id,personId),[])
})

test('only an eligible committed episode carries grounded life cues into the main world', async t => {
  const s = await setup(t), personId = s.person().id
  const first = await s.main('Look at a swallow in the courtyard.')
  await s.f.store.stories.setLife(s.a.id,personId,randomUUID(),1,{enabled:true,timeZone:'UTC'})
  const run = await due(s)
  const lifeContinuity = {moodQuote:'felt hopeful',interestQuote:'the pattern of its wings'}
  await new StoryEngine(s.f.store.stories,{async generate(input){
    assert(input.events.some(event=>event.memory.includes('swallow')))
    const result=output(input,'event')
    result.action.memory='I felt hopeful. I was still curious about the pattern of its wings.'
    return {...result,lifeContinuity,provenance:{...result.provenance,promptRevision:'continuity-v2'}}
  }}).run('offline',run.id)
  const job=await s.f.store.stories.find('offline',run.id)
  assert.equal(job.state,'succeeded')
  const {input}=await s.main('How did it go?',false)
  const event=input.worldEvents.find(e=>e.id===job.event_id)
  assert.deepEqual(event.lifeContinuity,lifeContinuity)
  assert.equal(projectLifeContinuity([event],s.person()).mood.evidence,'felt hopeful')
  const exported=await exportConversations(s.f.pool,s.f.dependencies,s.a.id,'account_data')
  assert.equal(exported.data.worldEvents.find(e=>e.id===event.id).life_interest_quote,lifeContinuity.interestQuote)

  const scope={account_id:s.a.id,person_id:personId,conversation_id:s.cid,source_message_id:null}
  const read=async()=>s.f.store.worldActions.context(scope,await s.f.dependencies.virtualWorld(),'',[],true)
  s.move()
  s.move()
  const past=(await read()).events.find(e=>e.id===event.id)
  assert.equal(past.memory,event.memory)
  assert.equal(past.lifeContinuity,undefined)
  await s.f.store.removeMessage(s.a.id,s.cid,first.sent.message.id,randomUUID(),1,randomUUID())
  assert(!(await read()).events.some(e=>e.id===event.id))
})
async function setup(t,options){const f=await fixture(t,options),a=f.account();let person={...a.person,worldVersion:1},moves=[];const cards=[{id:person.worldId,code:'courtyard',displayName:'Synthetic A',enabled:true,catalogVersion:1},{id:randomUUID(),code:'tide',displayName:'Synthetic B',enabled:true,catalogVersion:1}];f.people.set(person.id,person);Object.assign(f.accounts.get(a.id),{worldActionProcessing:{allowed:true,authorizationVersion:1,historicalWorldEventsAllowed:true},storyBranches:{allowed:true,authorizationVersion:1},offlineLife:{allowed:true,authorizationVersion:1}});f.dependencies.virtualWorld=async()=>{const w={accountId:a.id,personId:person.id,personVersion:person.version,worldVersion:person.worldVersion,reality:'virtual',branch:'main',currentWorld:cards.find(c=>c.id===person.worldId),recentMovements:moves};return{...w,revision:worldContextRevision(w)}};f.dependencies.resolveWorldStages=async(w,refs)=>refs.map(r=>({worldVersion:r.worldVersion,world:cards.find(c=>c.id===r.worldId),basis:r.worldVersion===w.worldVersion?'current_catalog':r.worldVersion===1?'departure_snapshot':'arrival_snapshot'}));const cid=(await f.store.ensure(a.id,person.id,randomUUID())).conversation.id;const main=async(body,execute=true)=>{const sent=await f.store.send(a.id,cid,randomUUID(),text(body),randomUUID());let input;await new GenerationEngine(f.store,{async generate(v){input=v;return{text:'Synthetic response',decision:execute?'execute':'chat',...(execute?{action:{requestQuote:body,summary:'Synthetic main episode '+body,memory:'Synthetic main memory '+body}}:{}),provenance}}}).run(sent.generationJobId);assert.equal((await f.pool.query('SELECT state FROM generation_jobs WHERE id=$1',[sent.generationJobId])).rows[0].state,'succeeded');return{sent,input}};return{f,a,cid,main,move(){const from=cards.find(c=>c.id===person.worldId),to=cards.find(c=>c.id!==person.worldId);person={...person,worldId:to.id,version:person.version+1,worldVersion:person.worldVersion+1};f.people.set(person.id,person);moves.unshift({id:randomUUID(),worldVersion:person.worldVersion,personVersion:person.version,fromWorld:from,toWorld:to,occurredAt:new Date().toISOString(),recordedAt:new Date().toISOString()})},person:()=>person}}
const output=(input,decision='execute')=>({text:'Synthetic story response',decision,...(decision==='execute'||decision==='event'?{action:{requestQuote:input.messages.at(-1)?.text??'授权内的每日虚拟生活',summary:'Synthetic bounded experience',memory:'Synthetic bounded memory'}}:{}),provenance:{provider:'openai',model:'synthetic',responseId:'synthetic-response',promptVersion:input.mode==='branch'?'person-story-branches-v1':'person-offline-life-v1'}})
async function branchTurn(s,b,body='Perform a bounded branch action.'){const sent=await s.f.store.stories.send(s.a.id,b.id,randomUUID(),text(body));let input;await new StoryEngine(s.f.store.stories,{async generate(v){input=v;return output(v)}}).run('branch',sent.generationJobId??sent.generationJob.id);assert.equal((await s.f.store.stories.job(s.a.id,sent.generationJobId??sent.generationJob.id)).state,'succeeded');return{sent,input}}
test('branches freeze the scene, inherit only the main prefix, isolate siblings, and propagate source deletion',async t=>{const s=await setup(t),first=await s.main('Wave once.');const b=await s.f.store.stories.createBranch(s.a.id,s.person().id,randomUUID(),{name:'Branch A'}),other=await s.f.store.stories.createBranch(s.a.id,s.person().id,randomUUID(),{name:'Branch B'});await s.main('Nod once.');s.move();const turn=await branchTurn(s,b);assert.equal(turn.input.scene.world.id,b.scene.world.id);assert.notEqual(turn.input.scene.world.id,s.person().worldId);assert.equal(turn.input.events.length,1);assert(!JSON.stringify(turn.input).includes('Nod once'));assert.equal((await s.f.store.stories.messages(s.a.id,other.id)).length,0);assert.equal((await s.f.store.stories.events(s.a.id,b.id)).length,2);await s.f.store.removeMessage(s.a.id,s.cid,first.sent.message.id,randomUUID(),1,randomUUID());assert.equal((await s.f.store.stories.events(s.a.id,b.id)).length,0);assert.equal((await s.f.store.stories.messages(s.a.id,b.id)).length,2);const next=await branchTurn(s,b,'Recall the previous event.');assert.equal(next.input.events.length,0);assert(!next.input.messages.some(m=>m.authorKind==='persona'))})
test('branch unknown replays retain one identity after permission withdrawal and rejects changed body',async t=>{const s=await setup(t),key=randomUUID(),input={name:'Unknown branch'},b=await s.f.store.stories.createBranch(s.a.id,s.person().id,key,input),message=text('Synthetic branch message'),sendKey=randomUUID(),one=await s.f.store.stories.send(s.a.id,b.id,sendKey,message);s.f.accounts.get(s.a.id).storyBranches={allowed:false,authorizationVersion:2};assert.equal((await s.f.store.stories.createBranch(s.a.id,s.person().id,key,input)).id,b.id);const replay=await s.f.store.stories.send(s.a.id,b.id,sendKey,message);assert.equal(replay.message.id,one.message.id);await assert.rejects(s.f.store.stories.send(s.a.id,b.id,sendKey,{...message,text:'changed'}),{code:'IDEMPOTENCY_CONFLICT'});let calls=0;await new StoryEngine(s.f.store.stories,{async generate(){calls++;throw Error()}}).run('branch',one.generationJobId??one.generationJob.id);assert.equal(calls,0);assert.equal((await s.f.store.stories.job(s.a.id,one.generationJobId??one.generationJob.id)).state,'blocked')})
async function due(s){await s.f.pool.query("UPDATE offline_life_plans SET next_run_at=clock_timestamp()-interval '1 second' WHERE account_id=$1",[s.a.id]);await s.f.store.stories.reconcile();return(await s.f.pool.query('SELECT * FROM offline_life_runs WHERE account_id=$1 ORDER BY created_at DESC',[s.a.id])).rows[0]}
test('daily life uses an independent source, feeds actual main context, never mints messages, and has one daily occurrence',async t=>{const s=await setup(t);const empty=await s.f.store.stories.life(s.a.id,s.person().id);assert.equal(empty.enabled,false);assert.equal(empty.version,1);await s.f.store.stories.setLife(s.a.id,s.person().id,randomUUID(),1,{enabled:true,timeZone:'UTC'});const j=await due(s);let input;await new StoryEngine(s.f.store.stories,{async generate(v){input=v;return output(v,'event')}}).run('offline',j.id);assert.equal((await s.f.store.stories.find('offline',j.id)).state,'succeeded');assert.deepEqual(input.messages,[]);assert.equal((await s.f.pool.query('SELECT count(*)::int n FROM messages WHERE account_id=$1',[s.a.id])).rows[0].n,0);const result=await s.main('Recall your daily life.',false);assert.equal(result.input.worldEvents.length,1);assert.equal(result.input.worldEvents[0].memory,'Synthetic bounded memory');await due(s);assert.equal((await s.f.pool.query('SELECT count(*)::int n FROM offline_life_runs WHERE account_id=$1',[s.a.id])).rows[0].n,1);await assert.rejects(s.f.store.stories.setLife(s.a.id,s.person().id,randomUUID(),2,{enabled:true,timeZone:'Asia/Shanghai'}),{code:'TIME_ZONE_LOCKED'});const exported=await exportConversations(s.f.pool,s.f.dependencies,s.a.id,'account_data');assert.equal(exported.data.offlineLifeRuns.length,1);assert.equal(exported.data.worldEvents[0].source_kind,'offline_life');await eraseConversations(s.f.pool,s.f.queueSchema,s.a.id,randomUUID());for(const table of ['story_branches','story_messages','story_jobs','story_events','offline_life_plans','offline_life_runs','person_world_events'])assert.equal((await s.f.pool.query('SELECT count(*)::int n FROM '+table+' WHERE account_id=$1',[s.a.id])).rows[0].n,0)})
test('pause fences an in-flight life result; regrant does not resume disabled schedules',async t=>{const s=await setup(t);await s.f.store.stories.setLife(s.a.id,s.person().id,randomUUID(),1,{enabled:true,timeZone:'UTC'});const j=await due(s);await new StoryEngine(s.f.store.stories,{async generate(v){await s.f.store.stories.setLife(s.a.id,s.person().id,randomUUID(),2,{enabled:false});return output(v,'event')}}).run('offline',j.id);assert.equal((await s.f.store.stories.find('offline',j.id)).state,'canceled');assert.equal((await s.f.store.stories.lifeEvents(s.a.id,s.person().id)).length,0);await s.f.store.stories.setLife(s.a.id,s.person().id,randomUUID(),3,{enabled:true});s.f.accounts.get(s.a.id).offlineLife={allowed:false,authorizationVersion:2};await s.f.store.stories.reconcile();assert.equal((await s.f.store.stories.life(s.a.id,s.person().id)).enabled,false);s.f.accounts.get(s.a.id).offlineLife={allowed:true,authorizationVersion:3};await s.f.store.stories.reconcile();assert.equal((await s.f.store.stories.life(s.a.id,s.person().id)).enabled,false)})
test('branch message and treasured-memory lineage remains transitive beyond the visible model window',async t=>{const s=await setup(t),b=await s.f.store.stories.createBranch(s.a.id,s.person().id,randomUUID(),{name:'Lineage'}),treasure={id:randomUUID(),version:1,title:'Shared',body:'Unique synthetic treasure'};let active=true,reads=0;s.f.dependencies.memories=async()=>reads++===0?[treasure]:[];s.f.dependencies.validateMemories=async(a,p,refs)=>!refs.some(r=>r.id===treasure.id)||active;const first=await branchTurn(s,b);for(let i=0;i<11;i++)await branchTurn(s,b,'Continue the same bounded story '+i);const jobs=(await s.f.pool.query('SELECT * FROM story_jobs WHERE account_id=$1 ORDER BY created_at',[s.a.id])).rows;assert(jobs.at(-1).message_refs.some(r=>r.id===first.sent.message.id));assert(jobs.at(-1).memory_refs.some(r=>r.id===treasure.id));active=false;const sent=await s.f.store.stories.send(s.a.id,b.id,randomUUID(),text('Recall only valid history'));let input;await new StoryEngine(s.f.store.stories,{async generate(v){input=v;return output(v,'chat')}}).run('branch',sent.generationJobId);assert(input);assert(!input.messages.some(m=>m.authorKind==='persona'));assert.equal(input.events.length,0);assert(!JSON.stringify(input).includes(treasure.body))})
test('expired premodel lease sends nothing, authorization change during postmodel dependencies cannot commit',async t=>{for(const mode of ['lease','revoke'])await t.test(mode,async t=>{const s=await setup(t),b=await s.f.store.stories.createBranch(s.a.id,s.person().id,randomUUID(),{name:mode}),sent=await s.f.store.stories.send(s.a.id,b.id,randomUUID(),text('A finite action'));let calls=0,generated=false;s.f.dependencies.memories=async()=>{if(mode==='lease')await s.f.pool.query("UPDATE story_jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1",[sent.generationJobId]);return[{id:randomUUID(),version:1,title:'Synthetic',body:'Synthetic'}]};s.f.dependencies.validateMemories=async()=>{if(mode==='revoke'&&generated)s.f.accounts.get(s.a.id).storyBranches={allowed:false,authorizationVersion:2};return true};await new StoryEngine(s.f.store.stories,{async generate(v){calls++;generated=true;return output(v)}}).run('branch',sent.generationJobId);assert.equal(calls,mode==='lease'?0:1);assert.notEqual((await s.f.store.stories.job(s.a.id,sent.generationJobId)).state,'succeeded');assert.equal((await s.f.pool.query('SELECT count(*)::int n FROM story_events WHERE account_id=$1',[s.a.id])).rows[0].n,0)})})
test('offline no-progress and finite retries consume one occurrence, and missed days do not backfill',async t=>{const s=await setup(t);await s.f.store.stories.setLife(s.a.id,s.person().id,randomUUID(),1,{enabled:true,timeZone:'UTC'});await s.f.pool.query("UPDATE offline_life_plans SET next_run_at=clock_timestamp()-interval '3 days' WHERE account_id=$1",[s.a.id]);await s.f.store.stories.reconcile();assert.equal((await s.f.pool.query('SELECT count(*)::int n FROM offline_life_runs WHERE account_id=$1',[s.a.id])).rows[0].n,0);const j=await due(s);await new StoryEngine(s.f.store.stories,{async generate(v){return output(v,'none')}}).run('offline',j.id);assert.equal((await s.f.store.stories.find('offline',j.id)).decision,'none');assert.equal((await s.f.store.stories.lifeEvents(s.a.id,s.person().id)).length,0);await due(s);assert.equal((await s.f.pool.query('SELECT count(*)::int n FROM offline_life_runs WHERE account_id=$1',[s.a.id])).rows[0].n,1)})
test('recovery metadata SQL executes against actual branch and life tables without reading private bodies',async t=>{const s=await setup(t),b=await s.f.store.stories.createBranch(s.a.id,s.person().id,randomUUID(),{name:'Native metadata'});await branchTurn(s,b);await s.f.store.stories.setLife(s.a.id,s.person().id,randomUUID(),1,{enabled:true,timeZone:'UTC'});const j=await due(s);await new StoryEngine(s.f.store.stories,{async generate(v){return output(v,'event')}}).run('offline',j.id);const consentTime=new Date(Date.now()-3600000).toISOString(),notice={account_id:s.a.id,purpose:'privacy_notice',authorization_version:1,decision:'acknowledge',recorded_at:consentTime};const consents=[notice,...['private_story_storage','ai_text_processing','person_story_branches','person_offline_life','person_world_actions'].map(purpose=>({account_id:s.a.id,purpose,authorization_version:1,notice_authorization_version:1,decision:'grant',recorded_at:consentTime,policy_id:randomUUID(),policy_version:1}))];const seen=[];const runtime={async query(target,sql){seen.push(sql);if(target.domain==='conversations')return(await s.f.pool.query(sql.replaceAll('public.',s.f.schema+'.').replace("table_schema='public'","table_schema='"+s.f.schema+"'"))).rows;if(target.domain==='identity')return sql.includes('FROM public.accounts')?[{id:s.a.id,access_version:1}]:consents;if(target.domain==='people'){if(sql.includes('FROM public.persons'))return[{id:s.person().id,account_id:s.a.id,version:1,access_version:1,world_id:s.person().worldId,world_version:1}];if(sql.includes('FROM public.worlds'))return[{id:s.person().worldId,catalog_version:1}];return[]}return[]}};const report=await validateStoryControls(runtime,['conversations','identity','people','memories'].map(domain=>({domain})));assert.equal(report.verified,true);assert.equal(report.branchEventCount,1);assert.equal(report.lifeRunCount,1);assert(seen.every(sql=>!sql.includes('SELECT *')));assert(!JSON.stringify(report).includes(s.a.id))})
