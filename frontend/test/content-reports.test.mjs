import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {test} from 'node:test'
import vm from 'node:vm'
import ts from '../../node_modules/typescript/lib/typescript.js'
const code=ts.transpileModule(await readFile(new URL('../src/serviceReports.ts',import.meta.url),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText
const envelope=(data,meta)=>new Response(JSON.stringify({data,...(meta?{meta}:{})}),{headers:{'Content-Type':'application/json'}})
const context=()=>({accountId:randomUUID(),sessionId:randomUUID(),onUnauthorized(){}}),target=()=>({subjectType:'post',subjectId:randomUUID()}),row=()=>({id:randomUUID(),status:'open',version:1,createdAt:new Date().toISOString()})
async function harness(fetch,map=new Map()){const sessionStorage={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)},sandbox=vm.createContext({fetch,crypto:globalThis.crypto,AbortController,DOMException,sessionStorage}),module=new vm.SourceTextModule(code,{context:sandbox});await module.link(()=>assert.fail('Unexpected import'));await module.evaluate();return{api:module.namespace,map}}
test('lost acceptance retains exact body/key across remount and same-account new session, with separate account scope',async()=>{const a=context(),t=target(),r=row(),calls=[],map=new Map();let n=0;const fetcher=async(path,init)=>{calls.push({path,init});if(++n===1)throw Error('lost response');return envelope(r)};let h=await harness(fetcher,map),client=h.api.createReportClient(a);await assert.rejects(client.submit(t,'privacy','补充\n说明'));assert.equal(map.size,1);client.dispose();h=await harness(fetcher,map);client=h.api.createReportClient({...a,sessionId:randomUUID()});await assert.rejects(client.submit(t,'spam','changed'),e=>e.code==='REPORT_PENDING');assert.equal(calls.length,1);assert.equal((await client.submit(t,'privacy','补充\n说明')).id,r.id);assert.equal(calls[0].init.body,calls[1].init.body);assert.equal(calls[0].init.headers['Idempotency-Key'],calls[1].init.headers['Idempotency-Key']);assert.notEqual(calls[0].init.headers['X-Xijie-Expected-Session'],calls[1].init.headers['X-Xijie-Expected-Session']);assert.equal(map.size,0);await client.submit(t,'spam','');const other=h.api.createReportClient(context());await other.submit(t,'other','');assert.notEqual(calls[2].init.headers['Idempotency-Key'],calls[3].init.headers['Idempotency-Key'])})
test('storage failure and malformed pending state do not send mutations, and lists validate returned identities',async()=>{let calls=0;const a=context(),t=target(),map=new Map([['xijie.content-report.'+a.accountId+'.post.'+t.subjectId,'{}']]),h=await harness(async()=>{calls++;return envelope([],{nextCursor:null})},map),client=h.api.createReportClient(a);await assert.rejects(client.submit(t,'other',''),e=>e.code==='RECOVERY_STORAGE_UNAVAILABLE');assert.equal(calls,0);assert.equal((await client.list()).data.length,0);const bad=await harness(async()=>envelope([row()],{nextCursor:'not-a-uuid'}));await assert.rejects(bad.api.createReportClient(a).list(),e=>e.code==='INVALID_RESPONSE')})
test('disposing a session fences a late accepted result without clearing the durable retry intent',async()=>{const a=context(),t=target(),map=new Map();let complete;const h=await harness(()=>new Promise(r=>complete=r),map),client=h.api.createReportClient(a),pending=client.submit(t,'other','');client.dispose();complete(envelope(row()));await assert.rejects(pending,e=>e.name==='AbortError');assert.equal(map.size,1)})
test('authorization failures never fabricate receipts and notify the current session owner',async()=>{let expired=0;const a={...context(),onUnauthorized(){expired++}},h=await harness(async()=>new Response(JSON.stringify({error:{code:'UNAUTHENTICATED'}}),{status:401})),client=h.api.createReportClient(a);await assert.rejects(client.submit(target(),'other',''),e=>e.status===401);assert.equal(expired,1);assert.equal(h.map.size,1)})

const appeal = () => ({subjectType:'appeal', subjectId:randomUUID()})
test('appeals use only the parent path, current session, trimmed reason and one durable retry key',async()=>{
 const a=context(), t=appeal(), map=new Map(), calls=[]
 const h=await harness(async(path,init)=>{
   calls.push({path,init})
   if(calls.length===1)throw Error('response lost')
   return envelope({...row(),appealOf:t.subjectId,canAppeal:false})
 },map)
 const client=h.api.createReportClient(a)
 for(const note of [' ','a'.repeat(501),'x\u0000'])await assert.rejects(client.submit(t,'other',note),{code:'INVALID_ARGUMENT'})
 assert.equal(calls.length,0)
 await assert.rejects(client.submit(t,'other',' additional context '))
 client.dispose()
 assert.equal(h.api.createReportClient(context()).pending(t),undefined)
 const next=h.api.createReportClient({...a,sessionId:randomUUID()})
 assert.equal(next.pending(t).body.note,'additional context')
 await assert.rejects(next.submit(t,'other','changed'),{code:'REPORT_PENDING'})
 const saved=await next.submit(t,'other','additional context')
 assert.equal(saved.appealOf,t.subjectId)
 assert.equal(calls.length,2)
 for(const {path,init} of calls){
   assert.equal(path,'/v1/content-reports/'+t.subjectId+'/appeal')
   assert.equal(init.method,'POST')
   assert.equal(init.cache,'no-store')
   assert.deepEqual(JSON.parse(init.body),{note:'additional context'})
 }
 assert.equal(calls[0].init.headers['Idempotency-Key'],calls[1].init.headers['Idempotency-Key'])
 assert.notEqual(calls[0].init.headers['X-Xijie-Expected-Session'],calls[1].init.headers['X-Xijie-Expected-Session'])
 assert.equal(map.size,0)
})

test('an unrelated review receipt cannot confirm this appeal; authoritative history resolves a lost result',async()=>{
 const a=context(), t=appeal(), result={...row(),appealOf:t.subjectId,canAppeal:false}
 const h=await harness(async(path,init)=>init.method==='POST'?envelope({...result,appealOf:randomUUID()}):envelope([result],{nextCursor:null}))
 const client=h.api.createReportClient(a)
 await assert.rejects(client.submit(t,'other','review'),{code:'INVALID_RESPONSE'})
 assert.equal(h.map.size,1)
 assert.equal((await client.list()).data[0].appealOf,t.subjectId)
 assert.equal(h.map.size,0)
})

test('legacy receipts remain readable and invalid or recursive appeal decisions fail closed',async()=>{
 const legacy=row()
 let current=legacy
 const h=await harness(async()=>envelope([current],{nextCursor:null}))
 const client=h.api.createReportClient(context())
 assert.equal((await client.list()).data[0].id,legacy.id)
 const dismissed={...row(),status:'resolved',decision:'dismiss',canAppeal:true,appealOf:null}
 for(const extra of [{decision:'restrict_visibility'},{status:'reviewing'},{appealOf:randomUUID()},{subjectType:'account'},{reason:'unknown'},{decision:'unexpected'}]){
   current={...dismissed,...extra}
   await assert.rejects(client.list(),{code:'INVALID_RESPONSE'})
 }
 current=dismissed
 assert.equal((await client.list()).data[0].canAppeal,true)
})

test('all four real subject types are sent unchanged, rejected inputs are editable and concurrent submits are fenced',async()=>{
 const a=context(), calls=[]
 const h=await harness(async(path,init)=>{
   const body=JSON.parse(init.body)
   calls.push(body)
   if(calls.length===1)return new Response(JSON.stringify({error:{code:'RATE_LIMITED'}}),{status:429})
   return envelope({...row(),subjectType:body.subjectType,reason:body.reason})
 })
 const client=h.api.createReportClient(a)
 await assert.rejects(client.submit(target(),'spam',''),{code:'RATE_LIMITED'})
 assert.equal(h.map.size,0)
 for(const subjectType of ['post','comment','message','contribution']){
   const t={subjectType,subjectId:randomUUID()}
   const pending=client.submit(t,'privacy','test')
   await assert.rejects(client.submit(t,'privacy','duplicate'),{code:'IN_PROGRESS'})
   assert.equal((await pending).subjectType,subjectType)
   assert.deepEqual(calls.at(-1),{...t,reason:'privacy',note:'test'})
 }
 assert.equal(calls.length,5)
})
