import {loadConnectivity} from './load-connectivity.mjs'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {test} from 'node:test'
import vm from 'node:vm'
import ts from '../../node_modules/typescript/lib/typescript.js'
const code=ts.transpileModule(await readFile(new URL('../src/serviceGifts.ts',import.meta.url),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText
const json=(data,nextCursor=null)=>new Response(JSON.stringify({data,meta:{nextCursor}}),{headers:{'Content-Type':'application/json'}})
const deny=(status,code)=>new Response(JSON.stringify({error:{code}}),{status})
const defer=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve}}
const settle=()=>new Promise(r=>setImmediate(r))
const definition={id:'flowers',version:1,name:'一束鲜花',en:'Flowers',category:'care',icon:'flower-2',cost:3,unitPostage:3,effect:'prop',outcome:'窗边鲜花',outcomeEn:'Flowers by the window',audience:['person'],stackable:true,available:true,render:'flower',acceptsVoucher:true}
const context=()=>({accountId:randomUUID(),sessionId:randomUUID(),onUnauthorized(){}})
const fixture=()=>{const personId=randomUUID(),worldId=randomUUID();return {personId,worldId,person:{id:71,serverId:personId,name:'合成TA'},delivery:{id:randomUUID(),personId,conversationId:randomUUID(),version:1,giftSnapshot:definition,personSnapshot:{id:personId,displayName:'合成TA',worldId,version:1,worldVersion:1,accessVersion:1,audience:'person'},quantity:1,note:'合成赠言',source:'voucher',cost:0,status:'in_transit',createdAt:'2026-11-13T00:00:00.000Z',scheduledArrivalAt:'2026-11-13T00:00:08.000Z',arrivedAt:null,failedAt:null,debitTransactionId:randomUUID(),reversalTransactionId:null}}}
const wallet=(units=1)=>({version:1,asOf:new Date().toISOString(),balances:[{assetType:'voucher',assetId:'return-stamp',source:'trial',availableUnits:units,nearestExpiryAt:null}]})
const receivedFixture=f=>({id:randomUUID(),personId:f.personId,conversationId:f.delivery.conversationId,sourceDeliveryId:f.delivery.id,personSnapshot:f.delivery.personSnapshot,giftSnapshot:definition,quantity:1,note:'真实来源合成附言',version:1,createdAt:'2026-11-13T00:00:09.000Z',openedAt:null,placement:null,displayable:true,origin:{kind:'persona_return',contentOrigin:'ai_generated',policyVersion:'person-gift-returns-v1',generationJobId:randomUUID()}})
const notificationFixture=(f,r)=>({id:randomUUID(),version:1,type:'gift_received',createdAt:r.createdAt,readAt:null,sourceEventId:randomUUID(),objectId:r.id,personId:f.personId,target:{kind:'received_gift',id:r.id}})
async function harness(fetcher,storage=new Map(),now=Date.now){
 let si=0,ri=0,mi=0,ei=0,unmounted=false,afterUnmount=0,uid=200
 const states=[],refs=[],memos=[],effects=[],pending=[],listeners=new Map()
 const add=(name,fn)=>{const set=listeners.get(name)??new Set();set.add(fn);listeners.set(name,set)},remove=(name,fn)=>listeners.get(name)?.delete(fn)
 const runtime=vm.createContext({fetch:fetcher,crypto:globalThis.crypto,Headers,Response,AbortController,DOMException,URLSearchParams,setTimeout,clearTimeout,
  Date:class extends Date {static now(){return now()}},
  document:{visibilityState:'visible',addEventListener:add,removeEventListener:remove},window:{setInterval(fn,ms){assert.equal(ms,5000);add('tick',fn);return fn},clearInterval(fn){remove('tick',fn)},addEventListener:add,removeEventListener:remove},sessionStorage:{getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)}})
 const synthetic=(names,values)=>new vm.SyntheticModule(names,function(){for(const name of names)this.setExport(name,values[name])},{context:runtime})
 const react=synthetic(['useState','useRef','useMemo','useEffect'],{
  useState(initial){const i=si++;if(!(i in states))states[i]=typeof initial==='function'?initial():initial;return [states[i],v=>{if(unmounted)afterUnmount++;states[i]=typeof v==='function'?v(states[i]):v}]},
  useRef(initial){const i=ri++;return refs[i]??(refs[i]={current:initial})},
  useMemo(fn,deps){const i=mi++,old=memos[i];if(!old||deps.some((v,j)=>v!==old.deps[j]))memos[i]={deps:[...deps],value:fn()};return memos[i].value},
  useEffect(fn,deps){const i=ei++,old=effects[i];if(!old||deps.some((v,j)=>v!==old.deps[j]))pending.push(()=>{old?.cleanup?.();effects[i]={deps:[...deps],cleanup:fn()}})},
 })
 const modules={react,'./mobile/connectivity':await loadConnectivity(runtime),'./i18n':synthetic(['WORLD_IDS'],{WORLD_IDS:['courtyard','tide','isles']}),'./model':synthetic(['nid'],{nid:()=>++uid})}
 const module=new vm.SourceTextModule(code,{context:runtime});await module.link(name=>modules[name]??Promise.reject(Error('Unexpected import '+name)));await module.evaluate()
 const flush=()=>{while(pending.length)pending.shift()()}
 return {api:module.namespace,storage,document:runtime.document,render(ctx,people=[],target,run=true,watchAssets=true,watchRecords=true){si=ri=mi=ei=0;const v=module.namespace.useServiceGifts(ctx,people,target,watchAssets,watchRecords);if(run)flush();return v},flush,dispatch(name){for(const fn of [...(listeners.get(name)??[])])fn()},get afterUnmount(){return afterUnmount},unmount(){unmounted=true;effects.forEach(e=>e?.cleanup?.())}}
}
function transport(f,options={}){
 return async(path,init)=>{
  if(path.startsWith('/v1/gift-catalog?'))return options.catalog?options.catalog(path,init):json([definition])
  if(path==='/v1/wallet')return json(wallet(options.balance?.()??1))
  if(path.startsWith('/v1/wallet/ledger?'))return json(options.ledger?.()??[])
  if(path.startsWith('/v1/received-gifts?'))return options.receivedResponse?options.receivedResponse():json(options.received?.()??[])
  if(path.startsWith('/v1/notifications?'))return new Response(JSON.stringify({data:options.notifications?.()??[],meta:{nextCursor:null,totalCount:options.notifications?.().length??0,unreadCount:options.notifications?.().filter(n=>n.readAt===null).length??0}}))
  if(path.startsWith('/v1/received-gifts/'))return options.receivedAction(path,init)
  if(path.startsWith('/v1/notifications/'))return options.notificationAction(path,init)
  if(path.startsWith('/v1/gift-deliveries?'))return json(options.deliveries?.()??[])
  if(path==='/v1/worlds/'+f.worldId)return json({id:f.worldId,code:'courtyard'})
  if(path==='/v1/gift-deliveries')return options.send(path,init)
  throw Error('Unexpected request '+path)
 }
}
const input=(f,source='reward')=>({requestId:randomUUID(),target:{id:71,identity:f.personId,name:'合成TA',world:'courtyard',audience:'person'},giftId:'flowers',quantity:1,note:'合成赠言',source})

test('home checks notices only, and a delayed preview cannot overwrite the newly opened inbox',async()=>{
 const f=fixture(),ctx=context(),gift=receivedFixture(f),notice=notificationFixture(f,gift),gate=defer(),calls=[]
 const fetcher=transport(f,{received:()=>[gift],notifications:()=>[notice]})
 const h=await harness((path,init)=>{calls.push(path.split('?')[0]);return calls.length===2?gate.promise:fetcher(path,init)})
 const home=()=>h.render(ctx,[f.person],undefined,true,false,false)
 const inbox=()=>h.render(ctx,[f.person],undefined,true,false,true)
 home();await settle();assert.equal(home().unreadCount,1)
 h.dispatch('tick');await settle()
 assert.deepEqual(calls,['/v1/notifications','/v1/notifications'])
 inbox();await settle()
 assert.equal(inbox().state.received[0].id,gift.id)
 gate.resolve(deny(403,'GIFT_RETURN_PERMISSION_REQUIRED'));await settle()
 assert.equal(inbox().unreadCount,1)
 assert.equal(inbox().state.received[0].id,gift.id)
 home();await settle()
 h.document.visibilityState='hidden';h.dispatch('visibilitychange')
 const before=calls.length
 h.document.visibilityState='visible';h.dispatch('visibilitychange');await settle();h.dispatch('focus');await settle()
 assert.deepEqual(calls.slice(before),['/v1/notifications'])
 h.dispatch('xijie:consents-changed')
 assert.equal(home().state.received?.length??0,0)
 h.unmount()
})

test('chat polls only live records, publishes changes and refreshes assets on entry or payment',async()=>{
 const f=fixture(),ctx=context(),r=receivedFixture(f),n=notificationFixture(f,r),calls=[]
 let arrived=false,balance=4
 const fetcher=transport(f,{balance:()=>balance,received:()=>arrived?[r]:[],notifications:()=>arrived?[n]:[]})
 const h=await harness((path,init)=>{calls.push(path);return fetcher(path,init)})
 const chat=()=>h.render(ctx,[f.person],undefined,true,false)
 chat(); await settle()
 const first=chat()
 assert.deepEqual(calls.map(path=>path.split('?')[0]).sort(),['/v1/gift-deliveries','/v1/notifications','/v1/received-gifts'])
 h.dispatch('tick');await settle(); assert.equal(chat().state,first.state)
 arrived=true;h.dispatch('tick');await settle()
 assert.equal(chat().unreadCount,1);assert.equal(chat().state.received[0].id,r.id)
 assert(!calls.some(path=>path.startsWith('/v1/wallet')||path.startsWith('/v1/gift-catalog')))
 h.render(ctx,[f.person]);await settle()
 assert.equal(h.render(ctx,[f.person]).state.entitlements['return-stamp'],4)
 h.render(ctx,[f.person],f.personId);await settle()
 assert(calls.some(path=>path.includes('personId='+f.personId)))
 chat();balance=7;await chat().refresh()
 assert.equal(chat().state.entitlements['return-stamp'],7)
 assert.equal(calls.filter(path=>path==='/v1/wallet').length,3)
 assert.equal(calls.filter(path=>path.startsWith('/v1/wallet/ledger?')).length,3)
 h.unmount()
})

test('slow background reads finish across ticks, hidden tabs pause, resume and reconnect coalesce',async()=>{
 const f=fixture(),ctx=context(),gate=defer(),fetcher=transport(f)
 let calls=0,blocked=true
 const h=await harness((path,init)=>{calls++;return blocked&&path.startsWith('/v1/gift-deliveries?')?gate.promise:fetcher(path,init)})
 const chat=()=>h.render(ctx,[f.person],undefined,true,false)
 chat();h.dispatch('tick');h.dispatch('focus');await settle();assert.equal(calls,3)
 gate.resolve(json([]));blocked=false;await settle();assert.equal(chat().receivedStatus,'ready')
 h.document.visibilityState='hidden';h.dispatch('visibilitychange');h.dispatch('tick');h.dispatch('online')
 assert.equal(calls,3)
 h.document.visibilityState='visible';h.dispatch('visibilitychange');h.dispatch('focus');await settle();assert.equal(calls,6)
 h.dispatch('online');await settle();assert.equal(calls,9)
 h.unmount();h.dispatch('tick');h.dispatch('online');assert.equal(calls,9)
})

test('quick tab switches reuse an in-flight wallet, but a new recipient requests their own catalog',async()=>{
 const f=fixture(),ctx=context(),gate=defer(),calls=[]
 const h=await harness(transport(f,{catalog:path=>{
  calls.push(path)
  return path.includes('personId=')?json([definition]):gate.promise
 }}))
 h.render(ctx,[f.person])
 h.render(ctx,[f.person],undefined,true,false)
 h.render(ctx,[f.person])
 assert.equal(calls.length,1)
 h.render(ctx,[f.person],f.personId);await settle()
 assert.equal(calls.length,2);assert(calls[1].includes('personId='+f.personId))
 gate.resolve(json([]));await settle()
 assert.equal(h.render(ctx,[f.person],f.personId).catalog[0].id,definition.id)
 h.unmount()
})

test('recent activity spans tab switches and a pending wallet upgrade, but balance, ledger and recipient catalogue stay live',async()=>{
 const f=fixture(),ctx=context(),gate=defer(),calls=[]
 let clock=10_000,balance=2
 const base=transport(f,{balance:()=>balance})
 const h=await harness((path,init)=>{
  calls.push(path.split('?')[0])
  return path.startsWith('/v1/gift-deliveries?')?gate.promise.then(()=>json([])):base(path,init)
 },new Map(),()=>clock)
 const tab=(assets=false,records=true)=>h.render(ctx,[f.person],undefined,true,assets,records)
 const count=path=>calls.filter(entry=>entry==='/v1/'+path).length
 const activity=()=>['gift-deliveries','received-gifts','notifications'].map(count)
 tab();tab(true)
 assert.deepEqual(activity(),[1,1,1])
 gate.resolve();await settle()
 assert.equal(tab(true).state.entitlements['return-stamp'],2)
 clock+=4999
 tab();tab(false,false);tab();balance=7;tab(true);await settle()
 assert.deepEqual(activity(),[1,1,1])
 assert.equal(tab(true).state.entitlements['return-stamp'],7)
 assert.deepEqual(['wallet','wallet/ledger','gift-catalog'].map(count),[2,2,2])
 clock++
 tab();await settle()
 assert.deepEqual(activity(),[2,2,2])
 await tab().refresh()
 assert.deepEqual(activity(),[3,3,3])
 h.unmount()
})

test('activity reuse stops on arrival, denied reads, access changes, offline or foreground refresh',async()=>{
 const f=fixture(),ctx=context(),due=Date.parse(f.delivery.scheduledArrivalAt)
 let reads=0,clock=due-1,denied=false
 const base=transport(f,{deliveries:()=>clock<=due?[f.delivery]:[]})
 const h=await harness((path,init)=>{
  if(path.startsWith('/v1/received-gifts?')){reads++;if(denied)return deny(403,'GIFT_RETURN_PERMISSION_REQUIRED')}
  return base(path,init)
 },new Map(),()=>clock)
 const tab=assets=>h.render(ctx,[f.person],undefined,true,assets)
 tab(false);await settle()
 assert.equal(reads,1)
 clock=due;denied=true;tab(true);await settle()
 assert.equal(reads,2)
 assert.equal(tab(true).receivedStatus,'error')
 clock++;denied=false;tab(false);await settle()
 assert.equal(reads,3)
 assert.equal(tab(false).receivedStatus,'ready')
 h.dispatch('xijie:consents-changed');await settle()
 h.dispatch('offline');h.dispatch('online');await settle()
 h.dispatch('focus');await settle()
 assert.equal(reads,6)
 h.unmount()
})

test('opening a received gift and changing people or sessions invalidate reusable lists',async()=>{
 const f=fixture(),ctx=context()
 let current=receivedFixture(f),reads=0
 const h=await harness(transport(f,{
  received:()=>{reads++;return [current]},
  receivedAction:async()=>{current={...current,version:2,openedAt:current.createdAt,placement:'record'};return json(current)},
 }))
 const tab=(assets,person=f.person,session=ctx)=>h.render(session,[person],undefined,true,assets)
 tab(false);await settle()
 await tab(false).openReceived(current.id)
 tab(true);await settle()
 assert.equal(reads,2)
 assert.equal(tab(true).state.received[0].serverVersion,2)
 const changed={...f.person,id:101}
 tab(false,changed);await settle()
 assert.equal(reads,3)
 assert.equal(tab(false,changed).state.received[0].from.id,101)
 const nextSession={...ctx,sessionId:randomUUID()}
 assert.equal(tab(false,changed,nextSession).state.received.length,0)
 await settle()
 assert.equal(reads,4)
 h.unmount()
})

test('new real gift account has authoritative zero balances and never adopts the preview initial 120',async()=>{
 const f=fixture(),ctx=context(),h=await harness(transport(f,{balance:()=>0}));let service=h.render(ctx,[f.person],f.personId);await service.refresh();service=h.render(ctx,[f.person],f.personId)
 assert.equal(service.status,'ready');assert.equal(service.state.credits,0);assert.equal(service.state.entitlements['return-stamp'],0);assert.equal(service.state.receipts.length,0);assert.equal(service.catalog[0].cost,3);h.unmount()
})

test('spendable postage includes verified paid lots while the ledger preserves their actual source',async()=>{
 const f=fixture(),ctx=context(),paidLot=randomUUID(),tx=randomUUID(),value={version:2,asOf:new Date().toISOString(),balances:[{assetType:'postage',assetId:'postage',source:'trial',availableUnits:3,nearestExpiryAt:null},{assetType:'postage',assetId:'postage',source:'paid',availableUnits:19,nearestExpiryAt:null}]}
 const ledger=[{transactionId:tx,reason:'purchase_credit',sourceId:randomUUID(),createdAt:new Date().toISOString(),policyVersion:'commerce-core-v1',originalTransactionId:null,entries:[{assetType:'postage',assetId:'postage',source:'paid',lotId:paidLot,direction:'credit',units:20}]}]
 const original=transport(f,{ledger:()=>ledger}),h=await harness((path,init)=>path==='/v1/wallet'?json(value):original(path,init));let service=h.render(ctx,[f.person]);await service.refresh();service=h.render(ctx,[f.person])
 assert.equal(service.status,'ready');assert.equal(service.state.credits,22);assert.equal(service.ledger[0].entries[0].source,'paid');assert.equal(service.ledger[0].entries[0].units,20);h.unmount()
})

test('lost voucher receipt freezes full send and key through balance refresh and component remount',async()=>{
 const f=fixture(),ctx=context(),storage=new Map(),calls=[];let balance=1,attempts=0
 const fetcher=transport(f,{balance:()=>balance,send:async(path,init)=>{calls.push({body:JSON.parse(init.body),key:init.headers.get('Idempotency-Key')});balance=0;if(++attempts===1)throw new TypeError('Lost accepted response');return json(f.delivery)}})
 let h=await harness(fetcher,storage),service=h.render(ctx,[f.person],f.personId);await service.refresh();service=h.render(ctx,[f.person],f.personId)
 await assert.rejects(()=>service.send(input(f)));await service.refresh();service=h.render(ctx,[f.person],f.personId)
 assert.equal(service.state.entitlements['return-stamp'],0);assert.equal(service.pending(f.personId).body.source,'voucher');h.unmount()
 h=await harness(fetcher,storage);service=h.render(ctx,[f.person],f.personId);await service.refresh();service=h.render(ctx,[f.person],f.personId)
 const changed={...input(f,'trial'),quantity:5,note:'不能替换未知结果'};const receipt=await service.send(changed)
 assert.deepEqual(calls[0],calls[1]);assert.equal(calls[1].body.source,'voucher');assert.equal(calls[1].body.note,'合成赠言');assert.equal(calls[1].body.quantity,1);assert.equal(calls[1].body.catalogVersion,1)
 assert.equal(receipt.id,f.delivery.id);assert.equal(receipt.target.identity,f.personId);assert.equal(receipt.status,'in_transit','A past scheduled time is not delivery authority');assert.equal(service.pending(f.personId),undefined);assert.equal(storage.size,0);h.unmount()
})

test('insufficient asset is a confirmed rejection, retains no fake receipt and permits a deliberate new source',async()=>{
 const f=fixture(),ctx=context();let calls=0
 const h=await harness(transport(f,{send:async()=>{calls++;return deny(409,'INSUFFICIENT_ASSET')}}));let service=h.render(ctx,[f.person]);await service.refresh();service=h.render(ctx,[f.person])
 await assert.rejects(()=>service.send(input(f)),e=>e.code==='INSUFFICIENT_ASSET');assert.equal(service.pending(f.personId),undefined);assert.equal(h.storage.size,0);assert.equal(h.render(ctx,[f.person]).state.receipts.length,0);assert.equal(calls,1);h.unmount()
})

test('switching verified session fences a late accepted gift and cannot call unauthorized on the new account',async()=>{
 const f=fixture(),a=context(),b=context(),gate=defer();let entered;const started=new Promise(r=>entered=r),unauthorized=[];a.onUnauthorized=()=>unauthorized.push('old');b.onUnauthorized=()=>unauthorized.push('new')
 const h=await harness(transport(f,{send:()=>{entered();return gate.promise}}));let service=h.render(a,[f.person]);await service.refresh();service=h.render(a,[f.person]);const sending=service.send(input(f));await started
 h.render(b,[],undefined,false);gate.resolve(deny(401,'UNAUTHENTICATED'));await assert.rejects(()=>sending,e=>e.name==='AbortError');assert.deepEqual(unauthorized,[]);assert.equal(h.render(b,[],undefined,false).state.receipts.length,0);h.flush();h.unmount()
})

test('permission withdrawal immediately removes gift views and fences a late send while keeping its unknown intent',async()=>{
 const f=fixture(),ctx=context(),gate=defer();let denyReads=false,entered;const started=new Promise(r=>entered=r)
 const underlying=transport(f,{deliveries:()=>[f.delivery],send:()=>{entered();return gate.promise}})
 const h=await harness((path,init)=>denyReads&&init?.method!=='POST'?Promise.resolve(deny(403,'GIFT_STORAGE_PERMISSION_REQUIRED')):underlying(path,init));let service=h.render(ctx,[f.person]);await service.refresh();service=h.render(ctx,[f.person]);assert.equal(service.state.receipts.length,1)
 const sending=service.send(input(f));await started;denyReads=true;h.dispatch('xijie:consents-changed');assert.equal(h.render(ctx,[f.person]).state.receipts.length,0)
 gate.resolve(json(f.delivery));await assert.rejects(()=>sending);await settle();assert.equal(h.render(ctx,[f.person]).state.receipts.length,0);assert(service.pending(f.personId));h.unmount()
})

test('unavailable reads and cyclic pages produce an explicit error without local catalogue or fake balances',async()=>{
 const f=fixture(),ctx=context(),h=await harness(transport(f,{catalog:()=>json([definition],'repeated')}));let service=h.render(ctx,[f.person]);await service.refresh();service=h.render(ctx,[f.person]);assert.equal(service.status,'error');assert.equal(service.state.credits,0);assert.equal(service.catalog.length,0);h.unmount()
})

test('real wallet usage follows debit and reversal entries even when the original person receipt is unavailable',async()=>{
 const f=fixture(),ctx=context(),lotA=randomUUID(),lotB=randomUUID(),debitId=randomUUID()
 const entry=(lotId,direction,units)=>({assetType:'postage',assetId:'postage',source:'trial',lotId,direction,units})
 const base={createdAt:'2026-11-13T00:00:00.000Z',policyVersion:'gift-trial-v1',originalTransactionId:null}
 const grant={...base,transactionId:randomUUID(),reason:'trial_grant',sourceId:'synthetic',entries:[entry(lotA,'credit',12)]}
 const debit={...base,transactionId:debitId,reason:'gift_debit',sourceId:f.delivery.id,entries:[entry(lotA,'debit',1),entry(lotB,'debit',2)]}
 const reversal={...base,transactionId:randomUUID(),reason:'gift_reversal',sourceId:'gift_reversal:'+f.delivery.id,originalTransactionId:debitId,entries:[entry(lotA,'credit',1),entry(lotB,'credit',2)]}
 let ledger=[grant];const h=await harness(transport(f,{ledger:()=>ledger}));let service=h.render(ctx,[f.person]);await service.refresh();service=h.render(ctx,[f.person]);assert.equal(h.api.giftLedgerUsage(service.ledger,service.state.receipts).length,0)
 ledger=[reversal,debit,grant];await service.refresh();service=h.render(ctx,[]);const usage=h.api.giftLedgerUsage(service.ledger,service.state.receipts)
 assert.equal(service.ledger.length,3);assert.equal(service.state.receipts.length,0);assert.equal(usage.length,2);assert.equal(usage[0].units,3);assert.equal(usage[0].returned,true);assert.equal(usage[1].units,-3);assert.equal(usage[1].returned,false);assert.equal(usage[1].receipt,undefined)
 const malformed={...debit,entries:[entry(lotA,'debit',-3)]};ledger=[malformed];await service.refresh();assert.equal(h.render(ctx,[]).status,'error');h.unmount()
})

test('gift reversals show only net returned postage by lot, even when the refund is on another page', async () => {
 const f=fixture(),ctx=context(),id=randomUUID(),lotA=randomUUID(),lotB=randomUUID()
 const entry=(lotId,units,recapturedUnits)=>({assetType:'postage',assetId:'postage',source:'paid',lotId,direction:'credit',units,recapturedUnits})
 const reversal={transactionId:id,createdAt:f.delivery.createdAt,reason:'gift_reversal',policyVersion:'gift-trial-v1',
  originalTransactionId:f.delivery.debitTransactionId,sourceId:'gift_reversal:'+f.delivery.id,entries:[entry(lotA,3,3),entry(lotB,4,0)]}
 let ledger=[reversal]
 const h=await harness(transport(f,{ledger:()=>ledger}))
 const view=()=>h.render(ctx,[f.person])
 await view().refresh()
 assert.equal(view().status,'ready')
 const usage=(rows=ledger)=>h.api.giftLedgerUsage(rows,[f.delivery])
 const [partial]=usage(view().ledger)
 assert.equal(partial.receipt.id,f.delivery.id)
 assert.equal(partial.units,4)
 assert.equal(partial.recapturedUnits,3)
 assert.equal(partial.returned,true)
 const recapture={...reversal,reason:'purchase_refund',transactionId:randomUUID(),policyVersion:'play-refund-recapture-v1',
  sourceId:randomUUID()+':'+id,entries:[{...entry(lotA,3),direction:'debit'}]}
 for(const rows of [[recapture,reversal],[reversal,recapture]]) {
  const result=usage(rows)
  assert.equal(result.length,1)
  assert.equal(result[0].units,4)
 }
 const fullySpent={...reversal,entries:[entry(lotA,40,40)]}
 const [all]=usage([fullySpent])
 assert.equal(all.units,0)
 assert.equal(all.returned,false)
 assert.equal(all.recapturedUnits,40)
 const normal={...reversal,entries:[entry(lotA,3,0)]}
 const ordinaryRefund={...recapture,policyVersion:'other-refund',sourceId:randomUUID()}
 assert.equal(usage([ordinaryRefund,normal])[0].units,3)
 assert.equal(usage([recapture,normal])[0].units,null)
 const historical={...reversal,entries:[entry(lotA,3)]}
 assert.equal(usage([recapture,historical])[0].units,0)
 for (const refund of [ordinaryRefund,{...recapture,sourceId:randomUUID()+':'+randomUUID()},
  {...recapture,entries:[{...entry(lotB,3),direction:'debit'}]}, {...recapture,entries:[{...entry(lotA,2),direction:'debit'}]}]) {
  const [unknown]=usage([historical,refund])
  assert.equal(unknown.units,null)
  assert.equal(unknown.returned,false)
 }
 const mixed={...historical,entries:[entry(lotA,3),entry(lotB,4,0),{...entry(randomUUID(),2),source:'trial'}]}
 const [unverified,trial]=usage([mixed])
 assert.equal(unverified.units,null)
 assert.equal(trial.units,2)
 assert.equal(trial.returned,true)
 for (const invalid of [-1,4,0.5,'3']) {
  ledger=[{...reversal,entries:[entry(lotA,3,invalid)]}]
  await view().refresh()
  assert.equal(view().status,'error')
 }
 h.unmount()
})

test('authorization and missing-session responses after possible commit retain the original key and full intent',async()=>{
 for(const [status,code] of [[409,'AUTHORIZATION_CHANGED'],[403,'GIFT_STORAGE_PERMISSION_REQUIRED'],[403,'FORBIDDEN'],[401,'UNAUTHORIZED'],[404,'NOT_FOUND']]){
  const f=fixture(),ctx=context(),calls=[];let first=true
  const h=await harness(transport(f,{send:async(path,init)=>{calls.push({key:init.headers.get('Idempotency-Key'),body:init.body});if(first){first=false;return deny(status,code)}return json(f.delivery)}}));let service=h.render(ctx,[f.person]);await service.refresh();service=h.render(ctx,[f.person])
  await assert.rejects(()=>service.send(input(f)),error=>error.code===code);assert(service.pending(f.personId),code+' cannot establish that no transaction committed')
  await service.send({...input(f,'trial'),note:'不得改变原附言',quantity:5});assert.deepEqual(calls[0],calls[1]);assert.equal(service.pending(f.personId),undefined);h.unmount()
 }
})

test('accepted send with a failed receipt dependency retains its key until the same receipt can be read',async()=>{
 const f=fixture(),ctx=context(),calls=[];let blocked=true
 const underlying=transport(f,{send:async(path,init)=>{calls.push({key:init.headers.get('Idempotency-Key'),body:init.body});return json(f.delivery)}})
 const h=await harness((path,init)=>path==='/v1/worlds/'+f.worldId&&blocked?Promise.resolve(deny(404,'NOT_FOUND')):underlying(path,init));let service=h.render(ctx,[f.person]);await service.refresh();service=h.render(ctx,[f.person])
 await assert.rejects(()=>service.send(input(f)));assert(service.pending(f.personId));blocked=false;await service.send({...input(f,'trial'),note:'cannot change'});assert.deepEqual(calls[0],calls[1]);h.unmount()
})

test('an initial failed gift read settles every pending view without inventing records or rechecking a refusal',async()=>{
 for (const [status,code] of [[403,'GIFT_STORAGE_PERMISSION_REQUIRED'],[403,'GIFT_PERMISSION_REQUIRED'],[503,'UNAVAILABLE']]){
  const f=fixture(),ctx=context(),normal=transport(f)
  let blocked=true,reads=0
  const h=await harness(async(path,init)=>{
   if(path.startsWith('/v1/gift-catalog?')&&blocked){reads++;return deny(status,code)}
   return normal(path,init)
  })
  const render=()=>h.render(ctx,[f.person])
  await render().refresh()
  const failed=render()
  assert.equal(failed.status,'error')
  assert.equal(failed.error,code)
  assert.equal(failed.receivedStatus,'error')
  assert.equal(failed.receivedError,code)
  assert.equal(failed.notificationsStatus,'error')
  assert.equal(failed.notificationsError,code)
  assert.equal(failed.notifications.length,0)
  assert.equal(failed.unreadCount,0)
  assert.equal(failed.state.received?.length??0,0)
  if(status===403){
   const count=reads
   h.dispatch('tick');h.dispatch('online');await settle()
   assert.equal(reads,count)
  }
  blocked=false
  h.dispatch('xijie:consents-changed')
  await settle()
  await render().refresh()
  const back=render()
  assert.equal(back.status,'ready')
  assert.equal(back.receivedStatus,'ready')
  assert.equal(back.notificationsStatus,'ready')
  assert.equal(back.receivedError,undefined)
  assert.equal(back.notificationsError,undefined)
  h.unmount()
 }
})

test('missing return permission isolates the received area without blocking outgoing gifts or assets',async()=>{
 const f=fixture(),ctx=context(),h=await harness(transport(f,{receivedResponse:()=>deny(403,'GIFT_RETURN_PERMISSION_REQUIRED')}));let service=h.render(ctx,[f.person]);await service.refresh();service=h.render(ctx,[f.person])
 assert.equal(service.status,'ready');assert.equal(service.receivedStatus,'error');assert.equal(service.receivedError,'GIFT_RETURN_PERMISSION_REQUIRED');assert.equal(service.state.received.length,0);assert.equal(service.state.entitlements['return-stamp'],1);h.unmount()
})

test('an already opened return gift is read-only even when a notification has just reloaded it',async()=>{
 const f=fixture(),ctx=context(),calls=[]
 let item={...receivedFixture(f),version:2,openedAt:'2026-11-13T00:00:10.000Z',placement:'record'}
 const h=await harness(transport(f,{received:()=>[item],receivedAction:async(path,init)=>{
  calls.push([path,init.method??'GET']);return json(item)
 }}))
 let service=h.render(ctx,[f.person]);await service.refresh();service=h.render(ctx,[f.person])
 assert.equal((await service.openReceived(item.id)).placement,'record')
 assert.deepEqual(calls,[])
 item={...item,version:3,placement:'space'}
 const latest=await service.readReceived(item.id)
 assert.equal(latest.placement,'space')
 assert.equal((await service.openReceived(item.id)).serverVersion,3)
 assert.deepEqual(calls,[['/v1/received-gifts/'+item.id,'GET']])
 assert.equal(service.pendingReceived(item.id),undefined)
 h.unmount()
})

test('lost open response retains one identity across refresh and does not undo later display or mint assets',async()=>{
 const f=fixture(),ctx=context(),storage=new Map(),calls=[];let value=receivedFixture(f),first=true
 const fetcher=transport(f,{received:()=>[value],receivedAction:async(path,init)=>{calls.push({path,key:init.headers.get('Idempotency-Key'),match:init.headers.get('If-Match'),body:init.body});if(first){first=false;value={...value,version:2,openedAt:'2026-11-13T00:00:10.000Z',placement:'record'};throw TypeError('lost commit')}return json(value)}})
 let h=await harness(fetcher,storage),service=h.render(ctx,[f.person]);await service.refresh();service=h.render(ctx,[f.person]);await assert.rejects(()=>service.openReceived(value.id));assert(service.pendingReceived(value.id));h.unmount()
 value={...value,version:3,placement:'space'};h=await harness(fetcher,storage);service=h.render(ctx,[f.person]);await service.refresh();service=h.render(ctx,[f.person]);const opened=await service.openReceived(value.id)
 assert.equal(opened.placement,'space');assert.equal(opened.serverVersion,3);assert.deepEqual(calls[0],calls[1]);assert.equal(calls[0].match,null);assert.equal(service.pendingReceived(value.id),undefined)
 service=h.render(ctx,[f.person]);assert.equal(service.state.credits,0);assert.equal(Object.keys(service.state.inventory).length,0);assert.equal(service.state.entitlements['return-stamp'],1);h.unmount()
})

test('unknown placement freezes the original desired state and If-Match through remount',async()=>{
 const f=fixture(),ctx=context(),storage=new Map(),calls=[];let value={...receivedFixture(f),version:2,openedAt:'2026-11-13T00:00:10.000Z',placement:'record'},first=true
 const fetcher=transport(f,{received:()=>[value],receivedAction:async(path,init)=>{calls.push({key:init.headers.get('Idempotency-Key'),match:init.headers.get('If-Match'),body:init.body});if(first){first=false;value={...value,version:3,placement:'space'};throw TypeError('lost commit')}return json(value)}})
 let h=await harness(fetcher,storage),service=h.render(ctx,[f.person]);await service.refresh();service=h.render(ctx,[f.person]);await assert.rejects(()=>service.placeReceived(value.id,'space'));await service.refresh()
 await assert.rejects(()=>service.placeReceived(value.id,'record'),error=>error.code==='PENDING_GIFT_OPERATION');assert.equal(calls.length,1);h.unmount()
 h=await harness(fetcher,storage);service=h.render(ctx,[f.person]);await service.refresh();service=h.render(ctx,[f.person]);await service.retryReceived(value.id);assert.deepEqual(calls[0],calls[1]);assert.equal(calls[0].match,'"v2"');assert.equal(JSON.parse(calls[0].body).placement,'space');assert.equal(h.render(ctx,[f.person]).state.received[0].placement,'space');h.unmount()
})

test('placement conflict refreshes authority without silently overwriting another placement',async()=>{
 const f=fixture(),ctx=context(),calls=[];let value={...receivedFixture(f),version:2,openedAt:'2026-11-13T00:00:10.000Z',placement:'record'}
 const h=await harness(transport(f,{received:()=>[value],receivedAction:async(path,init)=>{if(!init?.method)return json(value);calls.push(init);value={...value,version:4,placement:'space'};return deny(412,'VERSION_CONFLICT')}}));let service=h.render(ctx,[f.person]);await service.refresh();service=h.render(ctx,[f.person])
 await assert.rejects(()=>service.placeReceived(value.id,'space'),error=>error.code==='VERSION_CONFLICT');await settle();assert.equal(calls.length,1);assert.equal(service.pendingReceived(value.id),undefined);assert.equal(h.render(ctx,[f.person]).state.received[0].serverVersion,4);h.unmount()
})

test('notification read is independent of opening gifts and preserves total count and replay identity',async()=>{
 const f=fixture(),r=receivedFixture(f),ctx=context(),calls=[],storage=new Map();let notice=notificationFixture(f,r),first=true
 const fetcher=transport(f,{received:()=>[r],notifications:()=>[notice],receivedAction:()=>{throw Error('Read must not open a gift')},notificationAction:async(path,init)=>{calls.push({key:init.headers.get('Idempotency-Key'),match:init.headers.get('If-Match'),body:init.body});notice={...notice,version:2,readAt:'2026-11-13T00:00:10.000Z'};if(first){first=false;throw TypeError('lost commit')}return json(notice)}})
 let h=await harness(fetcher,storage),service=h.render(ctx,[f.person]);await service.refresh();service=h.render(ctx,[f.person]);await assert.rejects(()=>service.readNotification(notice.id));h.unmount()
 h=await harness(fetcher,storage);service=h.render(ctx,[f.person]);await service.refresh();service=h.render(ctx,[f.person]);assert.equal(service.totalCount,1);assert.equal(service.unreadCount,0);assert.equal(service.state.received[0].openedAt,undefined)
 await service.readNotification(notice.id);assert.deepEqual(calls[0],calls[1]);assert.equal(calls[0].match,'"v1"');assert.equal(calls[0].body,'{"read":true}');h.unmount()
})

test('late received mutations after withdrawal or session switch cannot repopulate private gifts',async()=>{
 for(const change of ['withdraw','switch']){
  const f=fixture(),r=receivedFixture(f),ctx=context(),gate=defer();let denied=false
  const underlying=transport(f,{received:()=>[r],receivedAction:()=>gate.promise})
  const h=await harness((path,init)=>denied&&init?.method!=='POST'?Promise.resolve(deny(403,'GIFT_RETURN_PERMISSION_REQUIRED')):underlying(path,init));let service=h.render(ctx,[f.person]);await service.refresh();service=h.render(ctx,[f.person]);const operation=service.openReceived(r.id)
  const next=change==='switch'?context():ctx
  if(change==='withdraw'){denied=true;h.dispatch('xijie:consents-changed')}else h.render(next,[],undefined,false)
  gate.resolve(json({...r,version:2,openedAt:'2026-11-13T00:00:10.000Z',placement:'record'}));await assert.rejects(()=>operation);await settle();assert.equal(h.render(next,[],undefined,false).state.received.length,0);assert(service.pendingReceived(r.id));h.flush();h.unmount()
 }
})

test('received gift provenance and notification target types are validated before rendering',async()=>{
 const f=fixture(),r=receivedFixture(f),ctx=context(),h=await harness(transport(f,{received:()=>[{...r,origin:{...r.origin,contentOrigin:'template'}}]}));let service=h.render(ctx,[f.person]);await service.refresh();service=h.render(ctx,[f.person]);assert.equal(service.receivedStatus,'error');assert.equal(service.state.received.length,0)
 assert.throws(()=>h.api.validateGiftNotification({...notificationFixture(f,r),target:{kind:'delivery',id:r.id}}));h.unmount()
})

test('a confirmed parcel shows its receipt while waiting for the updated wallet', async () => {
  const f = fixture(), ctx = context(), delayedWallet = defer()
  let sent = false
  const base = transport(f, {
    deliveries: () => sent ? [f.delivery] : [],
    send: () => { sent = true; return json(f.delivery) },
  })
  const h = await harness((path, init) => path === '/v1/wallet' && sent ? delayedWallet.promise.then(() => json(wallet(0))) : base(path, init))
  let service = h.render(ctx, [f.person])
  await service.refresh()
  service = h.render(ctx, [f.person])
  assert.equal(service.status, 'ready')
  await service.send(input(f))
  service = h.render(ctx, [f.person])
  assert.equal(service.state.receipts[0].id, f.delivery.id)
  assert.equal(service.status, 'loading')
  delayedWallet.resolve()
  await service.refresh()
  service = h.render(ctx, [f.person])
  assert.equal(service.status, 'ready')
  assert.equal(service.state.entitlements['return-stamp'], 0)
  h.unmount()
})

test('opening a parcel rejects retargeting and late transit data without replacing the verified receipt',async()=>{
 const f=fixture(),ctx=context(),other=randomUUID(),base=transport(f,{deliveries:()=>[f.delivery]})
 const delayed=defer(),responses=[
  json({...f.delivery,personId:other,personSnapshot:{...f.delivery.personSnapshot,id:other}}),
  delayed.promise,
  json({...f.delivery,version:2,status:'delivery_failed',failedAt:'2026-11-13T00:00:10.000Z',reversalTransactionId:randomUUID()})
 ]
 const h=await harness((path,init)=>path==='/v1/gift-deliveries/'+f.delivery.id?responses.shift():base(path,init))
 const view=()=>h.render(ctx,[f.person],f.personId)
 view();await settle()
 const read=()=>view().readDelivery(f.delivery.id)
 await assert.rejects(read(),/INVALID_GIFT_RESPONSE/)
 assert.equal(view().state.receipts[0].target.identity,f.personId)
 const slow=read()
 const latest=await read()
 assert.ok(latest.reversalTransactionId)
 delayed.resolve(json(f.delivery))
 await assert.rejects(slow,/INVALID_GIFT_RESPONSE/)
 assert.equal(view().state.receipts[0].status,'delivery_failed')
 assert.equal(view().state.receipts[0].reversalTransactionId,latest.reversalTransactionId)
 h.unmount()
})

test('only a definite crisis rejection releases the exact send key, without storing a false receipt',async()=>{
 const f=fixture(),ctx=context(),calls=[],original={...input(f),note:'我现在想自杀。'}
 const h=await harness(transport(f,{send:async(_,init)=>{
  calls.push({body:JSON.parse(init.body),key:init.headers.get('Idempotency-Key')})
  return deny(calls.length===1?503:422,'SELF_HARM_SUPPORT_REQUIRED')
 }}))
 let service=h.render(ctx,[f.person],f.personId);await service.refresh();service=h.render(ctx,[f.person],f.personId)
 await assert.rejects(service.send(original),{status:503})
 assert.equal(service.pending(f.personId).body.note,original.note)
 await assert.rejects(service.send(input(f)),{status:422,code:'SELF_HARM_SUPPORT_REQUIRED'})
 assert.deepEqual(calls[0],calls[1])
 assert.equal(service.pending(f.personId),undefined)
 assert.equal(h.storage.size,0)
 assert.equal(h.render(ctx,[f.person],f.personId).state.receipts.length,0)
 assert.equal(calls.length,2)
 h.unmount()
})

test('a gift-record denial stops repeated reads and a free preview cannot expose private inventory',async()=>{
 const {acceptsVoucher,unitPostage,...item}=definition
 const sample={...item,cost:0}
 let next=sample
 const calls=[]
 const h=await harness(async(path,init)=>{
  calls.push([path,init.method??'GET'])
  if(path==='/v1/gift-catalog?view=free')return Response.json({data:[next],meta:{view:'free',nextCursor:null}})
  return deny(403,'GIFT_STORAGE_PERMISSION_REQUIRED')
 })
 const ctx=context()
 h.render(ctx);await settle()
 const view=h.render(ctx)
 assert.equal(view.error,'GIFT_STORAGE_PERMISSION_REQUIRED')
 const total=calls.length
 for(const event of ['tick','focus','online','tick'])h.dispatch(event)
 await settle()
 assert.equal(calls.length,total)
 const examples=await view.previewFree()
 assert.equal(examples.length,1);assert.equal(examples[0].id,sample.id)
 for(const rejected of [{cost:1},{availableSources:[]},{acceptsVoucher:false},{unitPostage:0},{balance:12},{inventory:[]},{personId:randomUUID()}]){
  next={...sample,...rejected}
  await assert.rejects(view.previewFree())
 }
 assert.ok(calls.every(([,method])=>method==='GET'))
 assert.equal(h.render(ctx).error,'GIFT_STORAGE_PERMISSION_REQUIRED')
 h.unmount()
})
