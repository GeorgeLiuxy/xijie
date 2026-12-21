import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {test} from 'node:test'
import vm from 'node:vm'
import ts from '../../node_modules/typescript/lib/typescript.js'
import {encounterPassage} from '../src/world/encounter-passage.ts'
const code=ts.transpileModule(await readFile(new URL('../src/serviceStoryControls.ts',import.meta.url),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText
async function client(fetch,storage,actor){
 const context=vm.createContext({fetch,crypto:globalThis.crypto,URL,Headers,URLSearchParams,DOMException,AbortSignal,sessionStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)}})
 const m=new vm.SourceTextModule(code,{context});await m.link(()=>{throw Error('Unexpected import')});await m.evaluate();return m.namespace.storyClient(actor,new AbortController().signal)
}
const response=data=>new Response(JSON.stringify({data}))

test('an unavailable daily life service does not leave an unconfirmed enable request on the device',async()=>{
 const actor={accountId:randomUUID(),personId:randomUUID(),sessionId:randomUUID(),onUnauthorized(){}}
 const storage=new Map()
 const api=await client(async()=>new Response(JSON.stringify({error:{code:'MODEL_EXECUTION_UNAVAILABLE'}}),{status:409}),storage,actor)
 await assert.rejects(api.setOffline(true,1,'UTC'),{code:'MODEL_EXECUTION_UNAVAILABLE'})
 assert.equal(api.pending,undefined)
 assert.equal(storage.size,0)
 await assert.rejects(api.create('另一条路'),{code:'MODEL_EXECUTION_UNAVAILABLE'})
 assert.equal(api.pending,undefined)
 assert.equal(storage.size,0)
})

test('revisiting a shared event uses the last visible activity and drops it after withdrawal', async () => {
 const actor={accountId:randomUUID(),personId:randomUUID(),sessionId:randomUUID(),onUnauthorized(){}}
 const row={id:randomUUID(),world:'courtyard',activity:'lantern',role:'first',occurredAt:new Date().toISOString()}
 let payload={...row,repeat:true,previousActivity:'postcards',otherPersonId:randomUUID()}
 const api=await client(async()=>response([payload]),new Map(),actor)
 let [event]=await api.encounters()
 assert.equal(event.otherPersonId,undefined)
 assert.match(encounterPassage(event,'zh').reflection,/上回.*明信片/)
 assert.match(encounterPassage(event,'en').reflection,/postcards last time/)
 payload={...row,repeat:false}
 ;[event]=await api.encounters()
 assert.doesNotMatch(encounterPassage(event,'zh').reflection,/明信片|上回/)
 payload=row
 assert.equal((await api.encounters())[0].repeat,false)
 for(const malformed of [{repeat:false,previousActivity:'postcards'},{repeat:true,previousActivity:'private-profile'},{repeat:true}]){
   payload={...row,...malformed}
   await assert.rejects(api.encounters(),{code:'INVALID_RESPONSE'})
 }
})

test('each recorded activity has stable shared scenes and distinct complementary first-person recollections', () => {
 for(const activity of ['postcards','lantern','leaves']){
   for(const language of ['zh','en']){
     const scenes=new Set()
     for(const last of ['0','1']){
       const event={id:'00000000-0000-4000-8000-00000000000'+last,activity,role:'first',repeat:false}
       const first=encounterPassage(event,language)
       const second=encounterPassage({...event,role:'second'},language)
       assert.deepEqual(encounterPassage(event,language),first)
       assert.equal(first.scene,second.scene)
       assert.notEqual(first.reflection,second.reflection)
       assert(first.reflection.length>12&&second.reflection.length>12)
       scenes.add(first.scene)
     }
     assert.equal(scenes.size,2)
   }
 }
})

const openings={postcards:['gust','wet_ink','sorting_table'],lantern:['tilted_frame','torn_shade','workbench'],leaves:['scattered_pattern','brittle_leaves','sheltered_step']}
const canStop=new Set(['gust','torn_shade','brittle_leaves'])
test('both journals describe the same saved setting and outcome across every public scene', async () => {
 const actor={accountId:randomUUID(),personId:randomUUID(),sessionId:randomUUID(),onUnauthorized(){}}
 const event={id:randomUUID(),world:'courtyard',role:'first',occurredAt:new Date().toISOString(),repeat:false}
 let payload=event
 const api=await client(async()=>response([payload]),new Map(),actor)
 const scenes={zh:new Set(),en:new Set()}
 for(const [activity,available] of Object.entries(openings)){
   for(const opening of available){
     const outcomes=['completed','adapted','deferred',...(canStop.has(opening)?['abandoned']:[])]
     for(const world of ['courtyard','tide','isles']){
       const voices={zh:new Set(),en:new Set()}
       for(const outcome of outcomes){
         payload={...event,world,activity,scene:{version:1,opening,outcome,unlisted:'PRIVATE_SENTINEL'}}
         const [decoded]=await api.encounters()
         assert.deepEqual(Object.keys(decoded.scene).sort(),['opening','outcome','version'])
         for(const language of ['zh','en']){
           const first=encounterPassage(decoded,language),second=encounterPassage({...decoded,role:'second'},language)
           assert.equal(first.scene,second.scene)
           assert.notEqual(first.reflection,second.reflection)
           assert.deepEqual(encounterPassage({...decoded,id:randomUUID()},language),first)
           assert.doesNotMatch(first.scene+first.reflection+second.reflection,/undefined|PRIVATE_SENTINEL/)
           voices[language].add(first.reflection)
           voices[language].add(second.reflection)
           scenes[language].add(first.scene)
         }
       }
       for(const dialogue of Object.values(voices))assert.equal(dialogue.size,outcomes.length*2)
     }
   }
 }
 assert.equal(scenes.zh.size,90)
 assert.equal(scenes.en.size,90)
})

test('a specific unfinished event is recalled only when the matching source and continuation are visible',async()=>{
 const actor={accountId:randomUUID(),personId:randomUUID(),sessionId:randomUUID(),onUnauthorized(){}}
 const base={id:randomUUID(),world:'isles',activity:'lantern',role:'first',occurredAt:new Date().toISOString(),
   scene:{version:1,opening:'workbench',outcome:'completed'},repeat:true,previousActivity:'lantern'}
 let payload={...base,resumed:true}
 const api=await client(async()=>response([payload]),new Map(),actor)
 const read=async lang=>encounterPassage((await api.encounters())[0],lang)
 const linked=await read('zh')
 assert.match(linked.reflection,/上回.*没弄好/)
 assert.match((await read('en')).reflection,/left unfinished/)
 payload={...base,repeat:false,previousActivity:undefined}
 const independent=await read('zh')
 assert.equal(independent.scene,linked.scene)
 assert.doesNotMatch(independent.reflection,/上回|又一起试/)
 payload={...base,previousActivity:'leaves'}
 assert.match((await read('en')).reflection,/handling fallen leaves/)
 for(const bad of [
   {...base,resumed:true,previousActivity:'postcards'},
   {...base,resumed:true,scene:{...base.scene,opening:'tilted_frame'}},
   {...base,scene:{...base.scene,opening:'wet_ink'}},
   {...base,scene:{...base.scene,outcome:'abandoned'}},
   {...base,scene:{...base.scene,version:2}},
 ]){
   payload=bad
   await assert.rejects(api.encounters(),{code:'INVALID_RESPONSE'})
 }
})
test('both languages distinguish invitations, refusals, taking turns and three different kinds of joint work; only retained sources generate callbacks',async()=>{
 const actor={accountId:randomUUID(),personId:randomUUID(),sessionId:randomUUID(),onUnauthorized(){}}
 const base={id:randomUUID(),world:'tide',activity:'lantern',role:'first',occurredAt:new Date().toISOString(),repeat:false,scene:{version:1,opening:'workbench',outcome:'completed'}}
 let payload=[]
 const api=await client(async()=>response(payload),new Map(),actor)
 for(const language of ['zh','en']){
   const scenes=new Set()
   for(const pursuit of ['market','music','garden'])for(const [exchange,step] of [['joined'],['declined'],['traded'],['collaborated'],['collaborated','variation'],['collaborated','sharing']]){
     const social={pursuit,exchange,initiative:'second',...(step?{step}:{})}
     const source={...base,id:randomUUID(),social:{pursuit,exchange:'joined',initiative:'first'}}
     const influence=exchange==='traded'?'changed_turn':exchange==='collaborated'?'kept_practice':undefined
     payload=[{...base,repeat:true,previousActivity:source.activity,previousEncounterId:source.id,social:{...social,influence,otherAccount:'PRIVATE'}},source]
     const [decoded]=await api.encounters(),host=encounterPassage({...decoded,role:'second'},language),guest=encounterPassage(decoded,language)
     assert.equal(decoded.previousEncounterId,source.id);assert.equal(decoded.social.otherAccount,undefined)
     assert.equal(host.scene,guest.scene);assert.notEqual(host.reflection,guest.reflection);assert.notEqual(host.moment,host.ending);assert.notEqual(host.moment,guest.moment);scenes.add(host.scene)
     payload=[{...base,social}]
     const fresh=encounterPassage((await api.encounters())[0],language)
     assert.equal(fresh.moment,guest.moment);assert.equal(fresh.ending,guest.ending);assert.notEqual(fresh.reflection,guest.reflection)
     assert.doesNotMatch(host.scene+host.reflection+guest.reflection,/PRIVATE|undefined/)
   }
   assert.equal(scenes.size,18)
 }
 for(const social of [{pursuit:'other',initiative:'first',exchange:'joined'},{pursuit:'garden',initiative:'first',exchange:'traded',step:'sharing'},{pursuit:'garden',initiative:'first',exchange:'joined',influence:'kept_practice'}]){
   payload=[{...base,social}];await assert.rejects(api.encounters(),{code:'INVALID_RESPONSE'})
 }
 payload=[{...base,repeat:true,previousActivity:'lantern',previousEncounterId:randomUUID()}]
 await assert.rejects(api.encounters(),{code:'INVALID_RESPONSE'})
})
test('recognition and resuming any of the three errands name the subsequent outing clearly in either perspective',()=>{
 const zh={postcards:'明信片',lantern:'灯',leaves:'叶'},en={postcards:'postcards',lantern:'lantern',leaves:'lea'}
 const outings={market:['集市','market'],music:['音乐','music'],garden:['园','garden']}
 for(const activity of Object.keys(zh))for(const resumed of [false,true])for(const pursuit of Object.keys(outings)){
   for(const role of ['first','second'])for(const [i,language] of ['zh','en'].entries()){
     for(const exchange of ['joined',...(resumed?['traded','collaborated']:[])]){
       const influence=exchange==='traded'?'changed_turn':exchange==='collaborated'?'kept_practice':undefined
       const view=encounterPassage({activity,world:'courtyard',role,repeat:true,previousActivity:activity,resumed,scene:{opening:openings[activity][2],outcome:'completed'},
         social:{pursuit,initiative:'first',exchange,influence}},language)
       const previous=view.reflection.toLowerCase().indexOf((i?en:zh)[activity])
       const next=view.reflection.toLowerCase().indexOf(outings[pursuit][i])
       assert(previous>=0&&next>previous,language+' '+activity+' '+pursuit+' '+view.reflection)
       if(resumed&&language==='zh')assert.equal(view.reflection.split('上回').length,2)
     }
   }
 }
})
test('the common invitations reflect what the travelers were doing and an unfinished errand can change the reason to decline',()=>{
 for(const language of ['zh','en'])for(const role of ['first','second'])for(const pursuit of ['market','music','garden']){
   const firstPerson=new Set(),noThanks=new Set()
   for(const activity of Object.keys(openings)){
     const e={activity,world:'courtyard',role,repeat:false,scene:{opening:openings[activity][2],outcome:'completed'},social:{pursuit,initiative:'first',exchange:'joined'}}
     firstPerson.add(encounterPassage(e,language).moment)
     for(const outcome of ['completed','deferred'])noThanks.add(encounterPassage({...e,scene:{...e.scene,outcome},social:{...e.social,exchange:'declined'}},language).ending)
   }
   assert.equal(firstPerson.size,3)
   assert.equal(noThanks.size,2)
 }
})
test('story fork retries preserve the exact accepted command after authority change or an invalid acknowledgement',async()=>{
 for(const failure of [()=>new Response(JSON.stringify({error:{code:'AUTHORIZATION_CHANGED'}}),{status:403}),()=>response({})]){
  const actor={accountId:randomUUID(),sessionId:randomUUID(),personId:randomUUID(),onUnauthorized(){}},storage=new Map(),calls=[];let n=0
  const branch={id:randomUUID(),personId:actor.personId,conversationId:randomUUID(),name:'最初分支',version:1,createdAt:new Date().toISOString(),scene:{world:{id:randomUUID(),code:'tide',displayName:'潮汐'},worldVersion:1},fork:{conversationId:randomUUID(),messageSequence:'2',eventRevision:'1'},canSend:true}
  const fetch=async(path,init)=>{calls.push({path,body:init.body,key:init.headers.get('Idempotency-Key')});return ++n===1?failure():response(branch)}
  let api=await client(fetch,storage,actor);await assert.rejects(api.create('最初分支'));assert.equal(storage.size,1)
  api=await client(fetch,storage,actor);assert.equal((await api.create('不能替换')).id,branch.id);assert.deepEqual(calls[0],calls[1]);assert.equal(storage.size,0)
 }
})

test('offline stale-version rejection retires only the unaccepted command and permits a fresh version',async()=>{
 const actor={accountId:randomUUID(),sessionId:randomUUID(),personId:randomUUID(),onUnauthorized(){}},storage=new Map(),calls=[];let n=0
 const api=await client(async(path,init)=>{calls.push(init.headers.get('Idempotency-Key'));return ++n===1?new Response(JSON.stringify({error:{code:'VERSION_CONFLICT'}}),{status:412}):response({personId:actor.personId,enabled:false,timeZone:'UTC',version:4,nextRunAt:null,lastRunAt:null})},storage,actor)
 await assert.rejects(api.setOffline(false,2));assert.equal(storage.size,0);assert.equal(api.pending,undefined)
 await api.setOffline(false,3);assert.notEqual(calls[0],calls[1])
})
