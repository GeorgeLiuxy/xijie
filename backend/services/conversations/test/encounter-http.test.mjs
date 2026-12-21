import 'reflect-metadata'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID,randomBytes} from 'node:crypto'
import {NestFactory} from '@nestjs/core'
import {fixture} from './fixture.mjs'
import {ConversationsModule,ConversationErrors,conversationHeaders} from '../dist/http.js'
import {EncounterStore} from '../dist/encounter-store.js'
import {workerPresence} from '../dist/worker-presence.js'
import {ConversationError} from '../dist/contracts.js'
import {eraseConversations,exportConversations} from '../dist/data-rights.js'

const walk=async scheduler=>(await scheduler.runCycle(1)).matched===1

test('encounters require two distinct opt-ins, share one revocable fact, and isolate each account',async t=>{
 const f=await fixture(t),a=f.account(),b=f.account(),stranger=f.account(),worldId=randomUUID()
 const members=new Map([a,b,stranger].map(p=>[p.person.id,{accountId:p.id,personId:p.person.id,worldId,worldVersion:1,worldCode:'courtyard',worldEnabled:true,accessVersion:1}]))
 // Production uses the People metadata-only API. Guard against accidental reads of private profiles.
 f.dependencies.encounterPerson=async(accountId,personId)=>{
   const view=members.get(personId)
   if(view?.accountId!==accountId)throw new ConversationError(404,'NOT_FOUND','Missing')
   return structuredClone(view)
 }
 f.dependencies.person=async()=>{throw new Error('Private profile accessed')}
 f.dependencies.memories=async()=>{throw new Error('Private memories accessed')}
 const config={webOrigin:'http://127.0.0.1:5184',serviceToken:randomBytes(32).toString('hex'),queueSchema:f.queueSchema}
 const app=await NestFactory.create(ConversationsModule.register(config,f.store),{logger:false})
 app.use(conversationHeaders);app.useGlobalFilters(new ConversationErrors());await app.listen(0,'127.0.0.1');t.after(()=>app.close())
 const origin=await app.getUrl()
 async function call(user,person,sub='',method='GET',body,version,key=randomUUID()){
   const headers={cookie:'xijie_dev_session='+user.credential,'X-Xijie-Expected-Session':user.sessionId,origin:config.webOrigin,'Content-Type':'application/json','Idempotency-Key':key}
   if(version!==undefined)headers['If-Match']='"v'+version+'"'
   const res=await fetch(origin+'/v1/persons/'+person+'/encounters'+sub,{method,headers,...(body===undefined?{}:{body:JSON.stringify(body)})})
   const json=await res.json();return {status:res.status,data:json.data,error:json.error}
 }
 const set=(user,enabled,version,key)=>call(user,user.person.id,'','PUT',{enabled,...(enabled?{worldVersion:members.get(user.person.id).worldVersion}:{})},version,key)
 const history=async user=>(await call(user,user.person.id,'/events')).data
 const deterministic=new EncounterStore(f.pool,f.dependencies,()=>1)
 const skip=new EncounterStore(f.pool,f.dependencies,()=>0)
 const allowWalk=()=>f.pool.query("UPDATE encounter_plans SET next_at=clock_timestamp()-interval '1 minute'")
 assert.deepEqual((await call(a,a.person.id)).data,{personId:a.person.id,enabled:false,version:1,worldVersion:1,schedulingAvailable:false})
 assert.equal((await set(a,true,1)).error.code,'ENCOUNTER_SCHEDULER_UNAVAILABLE')
 assert.equal((await f.pool.query('SELECT 1 FROM encounter_plans')).rowCount,0)
 const pulse=workerPresence(f.pool,f.queueSchema)
 await pulse.beat(['encounters'])
 assert.equal((await call(a,a.person.id)).data.schedulingAvailable,true)
 assert.equal((await call(a,b.person.id)).status,404)
 assert.equal((await set(a,true)).status,428)
 assert.equal((await call(a,a.person.id,'','PUT',{enabled:true,peer:b.person.id},1)).status,400)
 assert.equal((await call(a,a.person.id,'','PUT',{enabled:true,worldVersion:1,interest:'private story'},1)).status,400)
 assert.equal((await call(a,a.person.id,'','PUT',{enabled:false,interest:'market'},1)).status,400)
 const key=randomUUID(),enabled=await set(a,true,1,key)
 assert.equal(enabled.status,200);assert.equal(enabled.data.enabled,true)
 assert.deepEqual((await set(a,true,1,key)).data,enabled.data)
 assert.equal((await set(a,false,1,key)).status,409)
 assert.equal((await set(a,false,1)).status,412)
 assert.equal(await walk(deterministic),false)
 members.get(b.person.id).worldId=randomUUID()
 assert.equal((await set(b,true,1)).data.enabled,true)
 assert.equal(await walk(deterministic),false)
 members.get(b.person.id).worldId=worldId;members.get(b.person.id).worldVersion++
 const moved=await call(b,b.person.id)
 assert.equal(moved.data.enabled,false)
 assert.equal((await call(b,b.person.id,'','PUT',{enabled:true,worldVersion:1},moved.data.version)).status,409)
 assert.equal((await set(b,true,moved.data.version)).data.enabled,true)
 assert.equal(await walk(skip),false)
 assert.deepEqual(await history(a),[])
 await allowWalk()
 const attempts=await Promise.all([walk(deterministic),walk(deterministic),walk(deterministic)])
 assert.equal(attempts.filter(Boolean).length,1);assert.equal(await walk(deterministic),false)
 const [first]=await history(a),[peer]=await history(b)
 assert.deepEqual(Object.keys(first).sort(),['activity','id','occurredAt','repeat','role','scene','social','world'])
 assert.deepEqual({...first,role:peer.role},peer);assert.notEqual(first.role,peer.role);assert.equal(first.repeat,false)
 assert.deepEqual(await history(stranger),[])
 await call(stranger,stranger.person.id,'/events/'+first.id,'DELETE')
 assert.equal((await history(a))[0].id,first.id)
 const settings=(await call(a,a.person.id)).data
 assert.equal((await set(a,false,settings.version)).data.enabled,false)
 assert.equal((await history(a)).length,1)
 await allowWalk();assert.equal(await walk(deterministic),false)
 await set(a,true,(await call(a,a.person.id)).data.version)
 assert.equal(await walk(deterministic),true)
 const [again]=await history(b)
 assert.notEqual(again.id,first.id);assert.equal(again.repeat,true);assert.equal(again.previousActivity,first.activity);assert.notEqual(again.activity,first.activity)
 const exported=await exportConversations(f.pool,f.dependencies,b.id,'account_data')
 assert.equal(exported.data.encounterHistory[0].events.length,2)
 assert.equal(JSON.stringify(exported.data.encounterHistory).includes(a.id),false)
 assert.equal(JSON.stringify(exported.data.encounterHistory).includes(a.person.id),false)
 assert.equal((await call(a,a.person.id,'/events/'+first.id,'DELETE')).data.withdrawn,true)
 assert.equal((await call(a,a.person.id,'/events/'+first.id,'DELETE')).data.withdrawn,true)
 assert.equal((await history(b))[0].repeat,false);assert.equal((await history(a)).length,1)
 members.get(b.person.id).worldVersion++;await allowWalk()
 assert.equal(await walk(deterministic),false)
 assert.equal((await call(b,b.person.id)).data.enabled,false)
 assert.equal((await history(a)).length,1)
 // Removing the counterpart in People hides both perspectives before background cleanup or export.
 const meta=members.get(b.person.id);members.delete(b.person.id)
 assert.deepEqual(await history(a),[])
 members.set(b.person.id,meta)
 assert.equal((await history(a)).length,1)
 await eraseConversations(f.pool,f.queueSchema,b.id,randomUUID())
 assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM encounter_events')).rows[0].n,0)
 assert.deepEqual(await history(a),[])
})

test('an owner can revise a meeting preference, retry the change, pause, and reset it; lost storage authority removes it',async t=>{
 const f=await fixture(t),u=f.account(),worldId=randomUUID()
 await workerPresence(f.pool,f.queueSchema).beat(['encounters'])
 f.dependencies.encounterPerson=async(accountId,personId)=>({accountId,personId,worldId,worldVersion:1,worldCode:'courtyard',worldEnabled:true,accessVersion:1})
 const store=new EncounterStore(f.pool,f.dependencies)
 const state=()=>store.state(u.id,u.person.id)
 const set=(version,interest,key=randomUUID(),enabled=true)=>store.set(u.id,u.person.id,key,version,{enabled,worldVersion:enabled?1:undefined,interest})
 const original=await set(1,'garden'),key=randomUUID(),changed=await set(original.version,'music',key)
 assert.equal(changed.interest,'music');assert.deepEqual(await set(original.version,'music',key),changed)
 await assert.rejects(set(original.version,'market',key),{code:'IDEMPOTENCY_CONFLICT'})
 await assert.rejects(set(original.version,'market'),{code:'VERSION_CONFLICT'})
 const paused=await set(changed.version,undefined,randomUUID(),false);assert.equal(paused.interest,'music')
 const resumed=await set(paused.version,undefined);assert.equal(resumed.interest,'music')
 const reset=await set(resumed.version,'auto');assert.equal(reset.interest,undefined)
 await set(reset.version,'market')
 const rights=f.accounts.get(u.id).storyStorage
 rights.allowed=false;rights.authorizationVersion++
 assert.equal((await state()).interest,undefined)
 await f.pool.query("UPDATE encounter_plans SET check_at=clock_timestamp()-interval '1 minute'")
 await store.runCycle(1)
 assert.equal((await f.pool.query('SELECT interest FROM encounter_plans')).rows[0].interest,null)
})

test('same-owner residents cannot meet and a pause while the worker checks permissions wins',async t=>{
 const f=await fixture(t),a=f.account(),b=f.account(),worldId=randomUUID(),sibling=randomUUID()
 await workerPresence(f.pool,f.queueSchema).beat(['encounters'])
 const owners=new Map([[a.person.id,a.id],[sibling,a.id],[b.person.id,b.id]])
 let held=false,entered,release
 const waiting=new Promise(r=>entered=r),resumed=new Promise(r=>release=r)
 f.dependencies.encounterPerson=async(account,id)=>{
   if(owners.get(id)!==account)throw new ConversationError(404,'NOT_FOUND','Missing')
   if(held&&id===b.person.id){held=false;entered();await resumed}
   return {accountId:account,personId:id,worldId,worldVersion:1,worldCode:'isles',worldEnabled:true,accessVersion:1}
 }
 const store=new EncounterStore(f.pool,f.dependencies,()=>1)
 const on={enabled:true,worldVersion:1},off={enabled:false}
 await store.set(a.id,a.person.id,randomUUID(),1,on)
 await store.set(a.id,sibling,randomUUID(),1,on)
 assert.equal(await walk(store),false)
 await store.set(b.id,b.person.id,randomUUID(),1,on)
 await f.pool.query("UPDATE encounter_plans SET check_at=clock_timestamp()+interval '1 hour'")
 held=true
 const working=walk(store)
 await waiting
 try{await store.set(b.id,b.person.id,randomUUID(),2,off)}finally{release()}
 assert.equal(await working,false)
 assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM encounter_events')).rows[0].n,0)
 // An authorization version change also invalidates a previously enabled setting.
 const oldVersion=(await store.state(a.id,a.person.id)).version
 f.accounts.get(a.id).storyStorage.authorizationVersion++
 assert.equal((await store.state(a.id,a.person.id)).enabled,false)
 await assert.rejects(store.set(a.id,a.person.id,randomUUID(),oldVersion,on),{code:'VERSION_CONFLICT'})
})

test('a busy world drains in bounded batches and a quiet world stops immediately',async t=>{
 const f=await fixture(t),worldId=randomUUID(),users=Array.from({length:8},()=>f.account())
 await workerPresence(f.pool,f.queueSchema).beat(['encounters'])
 const owners=new Map(users.map(user=>[user.person.id,user.id]))
 f.dependencies.encounterPerson=async(accountId,personId)=>{
   assert.equal(owners.get(personId),accountId)
   return {accountId,personId,worldId,worldVersion:1,worldCode:'tide',worldEnabled:true,accessVersion:1}
 }
 const scheduler=new EncounterStore(f.pool,f.dependencies,()=>1)
 for(const u of users)await scheduler.set(u.id,u.person.id,randomUUID(),1,{enabled:true,worldVersion:1})
 assert.deepEqual(await scheduler.runCycle(3),{attempted:3,matched:3,full:true})
 assert.deepEqual(await scheduler.runCycle(3),{attempted:1,matched:1,full:false})
 assert.deepEqual(await scheduler.runCycle(3),{attempted:0,matched:0,full:false})
 const rows=(await f.pool.query('SELECT a_person,b_person FROM encounter_events')).rows
 assert.equal(new Set(rows.flatMap(e=>[e.a_person,e.b_person])).size,8)
})
