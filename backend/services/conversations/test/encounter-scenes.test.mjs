import assert from 'node:assert/strict'
import {test} from 'node:test'
import {randomUUID} from 'node:crypto'
import {fixture as baseFixture} from './fixture.mjs'
import {workerPresence} from '../dist/worker-presence.js'
async function fixture(t){
 const f=await baseFixture(t)
 await workerPresence(f.pool,f.queueSchema).beat(['encounters'])
 return f
}
import {EncounterStore} from '../dist/encounter-store.js'
import {chooseEncounterScene,chooseOuting,nextWalkHours,encounterOpenings} from '../dist/encounter-scenes.js'

function draws(...values){
 const drawsLeft=[...values]
 return size=>{assert.ok(drawsLeft.length,'Unexpected draw');return drawsLeft.shift()%size}
}

test('public encounter choices cover 30 compatible opening/outcome combinations and unfinished plans can change what happens',()=>{
 const facts=new Set()
 for(let activity=0;activity<3;activity++)for(let opening=0;opening<3;opening++)for(let outcome=0;outcome<4;outcome++){
   const event=chooseEncounterScene([],draws(activity,opening,outcome))
   assert.equal(encounterOpenings[event.activity].includes(event.opening),true)
   if(event.outcome==='abandoned')assert.ok(['gust','torn_shade','brittle_leaves'].includes(event.opening))
   facts.add([event.activity,event.opening,event.outcome].join('.'))
 }
 assert.equal(facts.size,30)
 const source={id:randomUUID(),activity:'postcards',opening:'wet_ink',outcome:'deferred'}
 assert.deepEqual(chooseEncounterScene([source],draws(1,0)),{activity:'postcards',opening:'sorting_table',outcome:'completed',resumedFrom:source.id})
 const passed=chooseEncounterScene([source],draws(0,0,0,0))
 assert.notEqual(passed.activity,'postcards');assert.equal(passed.resumedFrom,null)
 for(const outcome of ['completed','adapted','abandoned']){
   const event=chooseEncounterScene([{...source,outcome}],draws(0,0,0))
   assert.notEqual(event.activity,source.activity);assert.equal(event.resumedFrom,null)
 }
 const again=chooseEncounterScene([{...source,opening:'sorting_table'}],draws(1,1))
 assert.notEqual(again.outcome,'deferred','Avoid repeating the exact most recent failed attempt when a fresh outcome is available')
})

test('both journals read one stable result, legacy events remain intact, withdrawal detaches only its real continuation',async t=>{
 const f=await fixture(t),a=f.account(),b=f.account(),worldId=randomUUID(),owners=new Map([[a.person.id,a.id],[b.person.id,b.id]])
 f.dependencies.encounterPerson=async(accountId,personId)=>{
   assert.equal(owners.get(personId),accountId)
   return {accountId,personId,worldId,worldVersion:1,worldCode:'tide',worldEnabled:true,accessVersion:1}
 }
 let sequence=draws(1,0,1,0,0,3,18)
 const store=new EncounterStore(f.pool,f.dependencies,n=>sequence(n))
 for(const u of [a,b])await store.set(u.id,u.person.id,randomUUID(),1,{enabled:true,worldVersion:1,interest:'garden'})
 const read=u=>store.history(u.id,u.person.id)
 assert.equal((await store.runCycle(1)).matched,1)
 const [wet]=await read(a)
 assert.deepEqual(wet.scene,{version:1,opening:'wet_ink',outcome:'deferred'});assert.equal(wet.resumed,undefined)
 await f.pool.query("UPDATE encounter_plans SET next_at=clock_timestamp()-interval '1 second'")
 sequence=draws(1,1,0,0,0,6,2)
 assert.equal((await store.runCycle(1)).matched,1)
 const [retried]=await read(a),[other]=await read(b)
 assert.deepEqual(retried.scene,{version:1,opening:'sorting_table',outcome:'completed'})
 assert.deepEqual({...retried,role:other.role},other);assert.notEqual(retried.role,other.role)
 assert.equal(retried.resumed,true);assert.equal(retried.previousActivity,wet.activity)
 assert.equal(retried.previousEncounterId,wet.id);assert.equal(retried.social.influence,'kept_practice')
 assert.equal((await store.runCycle(1)).matched,0)
 assert.deepEqual((await read(a))[0],retried)
 const ins=`INSERT INTO encounter_events(a_account,a_person,b_account,b_person,world_code,activity,scene_version,opening,outcome,resumed_from)
   VALUES($1,$2,$3,$4,'tide','postcards',1,'sorting_table',$5,$6)`
 const pair=[a.id,a.person.id,b.id,b.person.id]
 await assert.rejects(f.pool.query(ins,[...pair,'abandoned',null]),{code:'23514'})
 await assert.rejects(f.pool.query(ins,[...pair,'completed',retried.id]),{code:'23514'})
 const legacy=(await f.pool.query(`INSERT INTO encounter_events(a_account,a_person,b_account,b_person,world_code,activity,occurred_at)
   VALUES($1,$2,$3,$4,'tide','leaves',clock_timestamp()-interval '2 days') RETURNING id`,pair)).rows[0]
 const old=(await read(a)).find(e=>e.id===legacy.id)
 assert.equal(old.scene,undefined);assert.equal(old.resumed,undefined)
 await store.withdraw(b.id,b.person.id,wet.id)
 for(const user of [a,b]){
   const events=await read(user),current=events.find(e=>e.id===retried.id)
   assert.equal(events.some(e=>e.id===wet.id),false)
   assert.equal(current.resumed,undefined);assert.equal(current.previousActivity,'leaves')
   assert.equal(current.previousEncounterId,legacy.id);assert.equal(current.social.influence,undefined)
   assert.deepEqual(current.scene,retried.scene)
 }
 assert.deepEqual((await f.pool.query('SELECT resumed_from,social_source FROM encounter_events WHERE id=$1',[retried.id])).rows[0],{resumed_from:null,social_source:null})
})

test('a refusal changes the next decision across swapped participant order; a shared interest can develop and conclude',()=>{
 const a={person_id:randomUUID(),interest:'music'},b={person_id:randomUUID(),interest:'garden'}
 const first=chooseOuting([a,b],[],draws(0,0))
 assert.deepEqual(first,{pursuit:'music',initiative:'first',exchange:'declined',source:null})
 const refusal={id:randomUUID(),pursuit:first.pursuit,exchange:first.exchange,lead_person:a.person_id}
 const together=chooseOuting([b,a],[refusal],draws(1))
 assert.deepEqual(together,{pursuit:'garden',initiative:'first',exchange:'traded',source:refusal.id})
 const apart=chooseOuting([a,b],[refusal],draws(0))
 assert.deepEqual(apart,{pursuit:'garden',initiative:'second',exchange:'declined',source:refusal.id})
 const history=[{...refusal,id:randomUUID(),pursuit:'garden',exchange:'traded'}]
 for(const step of [undefined,'variation','sharing']){
   const event=chooseOuting([a,b],history,draws(0,0))
   assert.equal(event.pursuit,'garden');assert.equal(event.exchange,'collaborated');assert.equal(event.source,history[0].id);assert.equal(event.step,step)
   history.unshift({id:randomUUID(),pursuit:event.pursuit,exchange:event.exchange,practice_step:event.step,lead_person:a.person_id})
 }
 assert.equal(chooseOuting([a,b],history,draws(0,1)).pursuit,'music')
})

test('each participant draws their own next outing and a frequent pair can spend time apart without blocking a first meeting',async t=>{
 for(const tail of ['00','01','02']){
   const person=randomUUID().slice(0,-2)+tail
   assert.equal(nextWalkHours(person,true,()=>0),24)
   assert.equal(nextWalkHours(person,false,()=>0),6)
   assert.equal(nextWalkHours(person,true,max=>max-1),48+parseInt(tail)*12)
 }
 const f=await fixture(t),a=f.account(),b=f.account(),worldId=randomUUID()
 f.dependencies.encounterPerson=async(accountId,personId)=>({accountId,personId,worldId,worldVersion:1,worldCode:'courtyard',worldEnabled:true,accessVersion:1})
 let draw=n=>1%n
 const store=new EncounterStore(f.pool,f.dependencies,n=>draw(n))
 for(const u of [a,b])await store.set(u.id,u.person.id,randomUUID(),1,{enabled:true,worldVersion:1,interest:'music'})
 const due=()=>f.pool.query("UPDATE encounter_plans SET next_at=clock_timestamp()-interval '1 minute'")
 assert.equal((await store.runCycle(1)).matched,1)
 await due();assert.equal((await store.runCycle(1)).matched,1)
 await due();draw=draws(1,0,8)
 assert.equal((await store.runCycle(1)).matched,0)
 const next=(await f.pool.query("SELECT round(EXTRACT(EPOCH FROM next_at-clock_timestamp())/3600)::int AS hours FROM encounter_plans ORDER BY hours")).rows
 assert.deepEqual(next,[{hours:6},{hours:14}]);assert.equal((await store.history(a.id,a.person.id)).length,2)
 // Withdrawing one earlier meeting also releases its influence on cadence.
 const [latest]=await store.history(a.id,a.person.id)
 await store.withdraw(a.id,a.person.id,latest.id)
 await due();draw=n=>1%n;assert.equal((await store.runCycle(1)).matched,1)
})

test('an outing cannot borrow a source from another pair, world, expired date or invented stage; a recent child survives expiry',async t=>{
 const f=await fixture(t),a=f.account(),b=f.account(),c=f.account(),worldId=randomUUID()
 f.dependencies.encounterPerson=async(accountId,personId)=>({accountId,personId,worldId,worldVersion:1,worldCode:'tide',worldEnabled:true,accessVersion:1})
 const store=f.store.encounters
 for(const u of [a,b,c])await store.set(u.id,u.person.id,randomUUID(),1,{enabled:true,worldVersion:1})
 const add=async({left=a,right=b,world='tide',days=0,exchange='joined',initiative='first',source=null,step=null}={})=>
   (await f.pool.query(`INSERT INTO encounter_events(a_account,a_person,b_account,b_person,world_code,activity,occurred_at,
     scene_version,opening,outcome,pursuit,initiative,exchange,social_source,practice_step)
     VALUES($1,$2,$3,$4,$5,'lantern',clock_timestamp()-$6*interval '1 day',1,'workbench','completed','garden',$7,$8,$9,$10) RETURNING id`,
     [left.id,left.person.id,right.id,right.person.id,world,days,initiative,exchange,source,step])).rows[0].id
 const old=await add({days:31}),prior=await add({days:29})
 for(const invalid of [{source:old},{source:prior,left:a,right:c},{source:prior,world:'courtyard'},{source:prior,step:'sharing'}]){
   await assert.rejects(add({exchange:'collaborated',...invalid}),{code:'23514'})
 }
 const later=await add({left:b,right:a,source:prior,exchange:'collaborated'})
 const get=async u=>(await store.history(u.id,u.person.id)).find(e=>e.id===later)
 for(const u of [a,b])assert.equal((await get(u)).social.influence,'kept_practice')
 await f.pool.query("UPDATE encounter_events SET occurred_at=occurred_at-interval '2 days' WHERE id=$1",[prior])
 for(const u of [a,b]){
   const event=await get(u)
   assert.equal(event.social.influence,undefined);assert.equal(event.repeat,false);assert.equal(event.previousEncounterId,undefined)
   assert.equal(event.social.exchange,'collaborated');assert.equal(event.social.pursuit,'garden')
 }
})
