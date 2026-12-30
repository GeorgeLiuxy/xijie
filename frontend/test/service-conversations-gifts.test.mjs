import {loadConnectivity} from './load-connectivity.mjs'
import assert from 'node:assert/strict'
import {resolveObjectURL} from 'node:buffer'
import {createHash,randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {test} from 'node:test'
import vm from 'node:vm'
import ts from '../../node_modules/typescript/lib/typescript.js'
const compile=async name=>ts.transpileModule(await readFile(new URL('../src/'+name,import.meta.url),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText
const safetyCode=await readFile(new URL('../../backend/runtime/companion-safety.mjs',import.meta.url),'utf8')
const eventsCode=await compile('conversationEvents.ts')
const [giftCode,chatCode,textCode,mediaCode,photoCode,captureCode]=await Promise.all([compile('serviceGifts.ts'),compile('serviceConversations.ts'),compile('gifts/messageText.ts'),compile('serviceMedia.ts'),compile('serviceChatPhotos.ts'),compile('mobile/chatCapture.ts')])
const response=data=>new Response(JSON.stringify({data,meta:{nextCursor:null,afterCursor:null}}))
const settle=async()=>{for(let i=0;i<5;i++)await new Promise(r=>setImmediate(r))}
const defer=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve}}
test('home letter polling ignores cross-session and pre-withdrawal responses',async()=>{
 const a=randomUUID(),b=randomUUID(),item={personId:randomUUID(),letterId:randomUUID(),createdAt:'2026-11-18T01:00:00.000Z'},requests=[]
 const h=await harness((path,init)=>{
  assert.equal(path,'/v1/conversations/letters/unread')
  const request=defer();requests.push({...request,signal:init.signal,sessionId:init.headers.get('X-Xijie-Expected-Session')});return request.promise
 })
 h.renderUnread(a);const old=requests[0]
 assert.equal(old.sessionId,a)
 h.renderUnread(b);assert.equal(old.signal.aborted,true)
 assert.equal(requests[1].sessionId,b)
 old.resolve(response([item]));requests[1].resolve(response([]));await settle()
 assert.equal(h.renderUnread(b),undefined)
 h.dispatch('focus');requests[2].resolve(response([item]));await settle()
 assert.equal(h.renderUnread(b).letterId,item.letterId)
 h.dispatch('focus');const beforeWithdrawal=requests[3]
 h.dispatch('xijie:consents-changed');assert.equal(beforeWithdrawal.signal.aborted,true);assert.equal(h.renderUnread(b),undefined)
 beforeWithdrawal.resolve(response([item]));requests[4].resolve(new Response(JSON.stringify({error:{code:'LETTER_STORAGE_PERMISSION_REQUIRED'}}),{status:403}));await settle()
 assert.equal(h.renderUnread(b),undefined)
 h.dispatch('focus');assert.equal(requests.length,5,'denied letters stay paused')
 h.dispatch('xijie:consents-changed');requests[5].resolve(response([item,item]));await settle();assert.equal(h.renderUnread(b),undefined)
 h.unmount()
})
test('lost voice-to-text acceptance preserves the real transcript mode and exact original keys across remount',async()=>{
 const f=fixture(),storage=new Map(),calls=[];let posted=0,rows=[]
 const transport=async(path,init={})=>{
  if(path==='/v1/conversations')return response({id:f.conversationId,kind:'direct',personId:f.personId})
  if(path.includes('/messages?')){if(posted===1)throw Error('Unknown read');return response(rows)}
  if(path==='/v1/conversations/'+f.conversationId+'/messages'){const body=JSON.parse(init.body),jobId=randomUUID();calls.push({body,key:init.headers.get('Idempotency-Key')});const message={...f.text,clientMessageId:body.clientMessageId,text:body.text,inputMode:body.inputMode,generationJobId:jobId};rows=[message];if(++posted===1)throw Error('Lost acceptance');return response({message,generationJobId:jobId})}
  if(path.startsWith('/v1/generation-jobs/'))return response({id:path.split('/').at(-1),state:'succeeded',version:1})
  throw Error('Unexpected '+path)
 }
 let h=await harness(transport,storage);h.render(f.context);await settle();assert.equal(await h.render(f.context).send('真正识别的最终文字','transcribed'),false);h.unmount();h=await harness(transport,storage);h.render(f.context);await settle();let remote=h.render(f.context);assert.equal(remote.pendingText,'真正识别的最终文字');assert.equal(await remote.send('不得替换的键盘文字','typed'),true);assert.deepEqual(calls[0],calls[1]);assert.equal(calls[1].body.inputMode,'transcribed');assert.equal(storage.size,0);remote=h.render(f.context);assert.equal(remote.messages.find(m=>m.serverId===f.text.id).voice,true);h.unmount()
})

test('a rejected private text opens a scoped choice; agreeing keeps the same send identity until another explicit Send',async()=>{
 const f=fixture(), calls=[], storage=new Map()
 let authorized=false, rows=[]
 const h=await harness(async(path,init={})=>{
  if(path==='/v1/conversations')return response({id:f.conversationId,kind:'direct',personId:f.personId})
  if(path.includes('/messages?'))return response(rows)
  if(path.endsWith('/messages')){
   const body=JSON.parse(init.body);calls.push({key:init.headers.get('Idempotency-Key'),body})
   if(!authorized)return new Response(JSON.stringify({error:{code:'AI_PERMISSION_REQUIRED'}}),{status:403})
   const jobId=randomUUID(),message={...f.text,text:body.text,clientMessageId:body.clientMessageId,inputMode:body.inputMode,generationJobId:jobId}
   rows=[message];return response({message,generationJobId:jobId})
  }
  if(path.startsWith('/v1/generation-jobs/'))return response({id:path.split('/').at(-1),state:'succeeded',version:1})
  throw Error('Unexpected '+path)
 },storage)
 h.render(f.context);await settle()
 assert.equal(await h.render(f.context).send('第一次开口','transcribed'),false)
 let remote=h.render(f.context)
 assert.ok(remote.chatPermission);assert.equal(remote.pendingText,'第一次开口')
 assert.equal(remote.chatPermission.finish(false),true)
 assert.equal(h.render(f.context).pendingText,undefined)
 assert.equal(calls.length,1)
 assert.equal(await h.render(f.context).send('改过的原文','typed'),false)
 const old=h.render(f.context).chatPermission
 const other={...f.context,sessionId:randomUUID(),accountId:randomUUID()}
 h.render(other);await settle()
 assert.equal(h.render(other).chatPermission,undefined);assert.equal(old.finish(true),false)
 h.render(f.context);await settle()
 assert.equal(await h.render(f.context).send('改过的原文'),false)
 remote=h.render(f.context);authorized=true
 h.dispatch('xijie:consents-changed')
 assert.equal(remote.chatPermission.finish(true),true);await settle()
 remote=h.render(f.context);assert.match(remote.feedback.text,/检查好原文/)
 assert.equal(remote.pendingText,'改过的原文');assert.equal(calls.length,3)
 assert.equal(await remote.send('不可替换'),true)
 assert.deepEqual(calls[1],calls[3]);assert.equal(rows.length,1)
 h.unmount()
})

test('a pre-acceptance model shutdown returns an editable private draft and preserves its retry identity until text changes', async()=>{
 const f=fixture(),attempts=[]
 const h=await harness(async(path,init={})=>{
  if(path==='/v1/accounts/me/consents?limit=1')return new Response(JSON.stringify({data:[],meta:{directChatModelAvailable:true}}))
  if(path==='/v1/conversations')return response({id:f.conversationId,kind:'direct',personId:f.personId})
  if(path.includes('/messages?'))return response([])
  if(path.endsWith('/messages')){attempts.push(JSON.parse(init.body));return new Response(JSON.stringify({error:{code:'MODEL_EXECUTION_UNAVAILABLE'}}),{status:409})}
  throw Error('Unexpected '+path)
 })
 h.render(f.context);await settle()
 await h.render(f.context).send('保留这个原句')
 const blocked=h.render(f.context)
 assert.equal(blocked.chatPermission,undefined);assert.equal(blocked.pendingText,'保留这个原句');assert.match(blocked.feedback.text,/没有发送/)
 await blocked.send('保留这个原句');assert.equal(attempts.length,1)
 await blocked.replyNotice.recheck();assert.equal(attempts.length,1)
 await h.render(f.context).send('保留这个原句');assert.deepEqual(attempts[0],attempts[1])
 h.render(f.context).editRejectedText()
 assert.equal(h.render(f.context).pendingText,undefined)
 await h.render(f.context).replyNotice.recheck()
 await h.render(f.context).send('改过的新句')
 assert.equal(attempts[2].text,'改过的新句');assert.notEqual(attempts[1].clientMessageId,attempts[2].clientMessageId)
 h.unmount()
})

test('returning to a paused chat restores editing only until the next explicit send is in doubt', async () => {
  const f = fixture(), storage = new Map(), writes = []
  let available = true
  const transport = async (path, init) => {
    if (path === '/v1/accounts/me/consents?limit=1') return Response.json({ data: [], meta: {
      directChatModelAvailable: available, directTextProcessing: {allowed:true}, aiTextProcessing: {allowed:false},
    } })
    if (path === '/v1/conversations') return response({id:f.conversationId,kind:'direct',personId:f.personId})
    if (path.includes('/messages?')) return response([])
    if (path.endsWith('/messages')) {
      writes.push(JSON.parse(init.body))
      if (writes.length === 1) { available = false; return error(409, 'MODEL_EXECUTION_UNAVAILABLE') }
      throw Error('Unknown acceptance')
    }
    throw Error('Unexpected '+path)
  }
  let h = await harness(transport, storage)
  h.render(f.context); await settle()
  assert.equal(await h.render(f.context).send('原稿'), false)
  h.unmount()
  h = await harness(transport, storage)
  h.render(f.context); await settle()
  const draft = h.render(f.context)
  assert.equal(draft.pendingText, '原稿')
  assert.ok(draft.editRejectedText)
  assert.equal(draft.replyNotice.draftOnly('原稿'), true)
  assert.equal(draft.chatPermission, undefined)
  available = true
  await draft.replyNotice.recheck()
  assert.equal(writes.length, 1)
  assert.equal(await h.render(f.context).send('原稿'), false)
  assert.deepEqual(writes[0], writes[1])
  draft.editRejectedText()
  h.unmount()
  h = await harness(transport, storage)
  h.render(f.context); await settle()
  assert.equal(h.render(f.context).editRejectedText, undefined)
  assert.ok(h.render(f.context).retryText)
  assert.equal(h.render(f.context).pendingText, '原稿')
  h.unmount()
})

test('storyline sends use a distinct transcript and preserve the exact branch after unknown acceptance',async()=>{
 const f=fixture(),branchId=randomUUID(),otherBranch=randomUUID(),storage=new Map(),calls=[],ctx={...f.context,storyBranchId:branchId,storyBranchName:'另一条路'};let posted=0,rows=[]
 const transport=async(path,init={})=>{
  assert.ok(!path.startsWith('/v1/conversations'),'Branch work cannot create or access a main transcript')
  if(path==='/v1/story-branches/'+branchId||path==='/v1/story-branches/'+otherBranch)return response({id:path.split('/').at(-1),conversationId:path.split('/').at(-1),personId:f.personId,canSend:true})
  if(path.includes('/messages?')){if(posted===1&&path.includes(branchId))throw TypeError('Recovery read is temporarily unavailable');return response(path.includes(branchId)?rows:[])}
  if(path==='/v1/story-branches/'+branchId+'/messages'){
   const body=JSON.parse(init.body),jobId=randomUUID();calls.push({path,body,key:init.headers.get('Idempotency-Key')})
   const message={...f.text,id:randomUUID(),conversationId:branchId,clientMessageId:body.clientMessageId,text:body.text,sequence:'1',generationJobId:jobId,generationKind:'story_reply',canSuggestMemory:false};rows=[message]
   if(++posted===1)throw TypeError('Lost accepted result')
   return response({message,generationJobId:jobId,generationKind:'story_reply'})
  }
  if(path.startsWith('/v1/story-generation-jobs/'))return response({id:path.split('/').at(-1),kind:'story_reply',state:'succeeded',version:1})
  throw Error('Unexpected '+path)
 }
 let h=await harness(transport,storage),remote=h.render(ctx);await settle();assert.equal(await remote.send('分支里的原请求'),false);h.unmount()
 h=await harness(transport,storage);h.render({...ctx,storyBranchId:otherBranch});await settle();assert.equal(h.render({...ctx,storyBranchId:otherBranch}).pendingText,undefined)
 h.render(ctx);await settle();remote=h.render(ctx);assert.equal(remote.pendingText,'分支里的原请求');assert.equal(await remote.send('不能替换'),true)
 assert.deepEqual(calls[0],calls[1]);assert.equal(storage.size,0);assert.equal(h.render(ctx).messages[0].canSuggestMemory,false);h.unmount()
})
const fixture=()=>{
 const personId=randomUUID(),conversationId=randomUUID(),createdAt='2026-11-13T00:00:10.000Z'
 const giftSnapshot={id:'flowers',version:1,name:'鲜花',en:'Flowers',category:'care',icon:'flower-2',cost:3,effect:'prop',outcome:'一束花',outcomeEn:'A bouquet',audience:['person'],stackable:true,available:true,render:'flower'}
 const personSnapshot={id:personId,displayName:'合成TA',worldId:randomUUID(),version:1,worldVersion:1,accessVersion:1,audience:'person'}
 const delivery={id:randomUUID(),personId,conversationId,version:1,giftSnapshot,personSnapshot,quantity:1,note:'合成赠言',source:'trial',cost:3,status:'arrived',createdAt,scheduledArrivalAt:createdAt,arrivedAt:createdAt,failedAt:null,debitTransactionId:randomUUID(),reversalTransactionId:null}
 const received={id:randomUUID(),personId,conversationId,sourceDeliveryId:delivery.id,personSnapshot,giftSnapshot,quantity:1,note:'真实生成来源',version:1,createdAt,openedAt:null,placement:null,displayable:true,origin:{kind:'persona_return',contentOrigin:'ai_generated',policyVersion:'person-gift-returns-v1',generationJobId:randomUUID()}}
 const base={conversationId,version:1,createdAt,kind:'gift',text:'',canSuggestMemory:false}
 const outgoing={...base,id:randomUUID(),sequence:'1',author:{kind:'self'},gift:{deliveryId:delivery.id,...delivery}}
 const incoming={...base,id:randomUUID(),sequence:'2',author:{kind:'persona',personId,displayName:'合成TA',aiGenerated:true},gift:{direction:'received',receivedGiftId:received.id,...received}}
 const text={id:randomUUID(),conversationId,sequence:'3',kind:'text',text:'保留的普通文字',version:1,createdAt,author:{kind:'self'}}
 return {personId,conversationId,outgoing,incoming,text,context:{accountId:randomUUID(),sessionId:randomUUID(),personId,onUnauthorized(){}}}
}
test('direct history overlaps opening but only publishes pages bound to the verified person and conversation',async t=>{
 for(const mode of ['match','stale summary','wrong person','unmounted'])await t.test(mode,async()=>{
  const f=fixture(),opening=defer(),reads=[]
  const hint=mode==='stale summary'?randomUUID():f.conversationId
  const ctx={...f.context,historyHint:hint}
  const h=await harness(async(path,init)=>{
   if(path==='/v1/conversations')return opening.promise
   if(path.includes('/messages?')){
    const id=path.split('/')[3]
    reads.push([id,init.headers.get('X-Xijie-Expected-Session')])
    return response([id===f.conversationId?f.text:{...f.text,id:randomUUID(),conversationId:id,text:'过期会话'}])
   }
   return response([])
  })
  h.render(ctx);await settle()
  assert.deepEqual(reads,[[hint,ctx.sessionId]])
  assert.equal(h.render(ctx).messages.length,0)
  if(mode==='unmounted')h.unmount()
  opening.resolve(response({kind:'direct',id:f.conversationId,personId:mode==='wrong person'?randomUUID():f.personId}))
  await settle()
  if(mode!=='unmounted'){
   assert.deepEqual(Array.from(h.render(ctx).messages,m=>m.serverId),mode==='wrong person'?[]:[f.text.id])
   h.unmount()
  }
  assert.deepEqual(reads,mode==='stale summary'?[[hint,ctx.sessionId],[f.conversationId,ctx.sessionId]]:[[hint,ctx.sessionId]])
 })
})

test('an explicit tap overlaps page loading with one binding and one page, without publishing before verification',async()=>{
 const f=fixture(),opening=defer(),calls=[]
 const h=await harness(async(path,init)=>{
  if(path.includes('/consents'))return response([])
  calls.push({path,init})
  return path==='/v1/conversations'?opening.promise:response([f.text])
 })
 const recentThreads=new h.api.RecentThreads(),ctx={...f.context,historyHint:f.conversationId,recentThreads,expiresAt:Date.now()+60000}
 recentThreads.beginOpening(ctx,'zh-CN')
 recentThreads.beginOpening(ctx,'zh-CN')
 await settle()
 assert.deepEqual(calls.map(x=>x.path),['/v1/conversations','/v1/conversations/'+f.conversationId+'/messages?direction=older&limit=50'])
 for(const {init} of calls){
  assert.equal(init.headers.get('X-Xijie-Expected-Session'),ctx.sessionId)
  assert.equal(init.cache,'no-store')
 }
 assert.equal(calls[0].init.method,'POST')
 assert.equal(JSON.parse(calls[0].init.body).personId,f.personId)
 assert.ok(calls[0].init.headers.get('Idempotency-Key'))
 h.render(ctx);await settle()
 assert.equal(h.render(ctx).messages.length,0)
 opening.resolve(response({kind:'direct',id:f.conversationId,personId:f.personId}))
 await settle()
 assert.equal(h.render(ctx).messages[0].serverId,f.text.id)
 h.unmount()
 recentThreads.beginOpening(ctx,'zh-CN')
 assert.equal(calls.length,2,'cached reopen should make no requests')
})

test('discard a tapped conversation on a crossed or expired scope, and on loss of authority before mount',async t=>{
 for(const mode of ['person','account','session','language','binding','hidden','offline','time','clear','leave'])await t.test(mode,async()=>{
  const f=fixture(),signals=[],network={onLine:true},clock=new Map()
  const h=await harness(async(path,init)=>{
   if(path.includes('/consents'))return response([])
   signals.push(init.signal)
   return path==='/v1/conversations'?response({kind:'direct',id:f.conversationId,personId:f.personId}):response([f.text])
  },new Map(),undefined,network,clock)
  const recentThreads=new h.api.RecentThreads(),ctx={...f.context,recentThreads,historyHint:f.conversationId,expiresAt:Date.now()+60000}
  recentThreads.beginOpening(ctx,mode==='language'?'en':'zh-CN')
  await settle()
  assert.equal(signals.length,2)
  if(mode==='clear')recentThreads.clear()
  if(mode==='leave')recentThreads.cancelOpening()
  if(mode==='hidden')clock.setVisibility('hidden')
  if(mode==='offline')network.onLine=false
  if(mode==='time')clock.advance(2100)
  if(mode==='binding')ctx.historyHint=randomUUID()
  if(['session','account','person'].includes(mode))ctx[mode+'Id']=randomUUID()
  h.render(ctx)
  assert.ok(signals[0].aborted && signals[1].aborted)
  assert.equal(signals.length,4,'a different scope must make an independent read')
  h.unmount()
 })
})

test('the tap optimization never runs for an absent binding, expired session, anchor, story, group or offline device',async()=>{
 const f=fixture(),network={onLine:true},calls=[]
 const h=await harness(async path=>{calls.push(path);return response([])},new Map(),undefined,network)
 const c=new h.api.RecentThreads(),ctx={...f.context,historyHint:f.conversationId,expiresAt:Date.now()+60000}
 for(const override of [{historyHint:undefined},{historyHint:'invalid'},{expiresAt:Date.now()-1},{anchor:{messageId:f.text.id,conversationId:f.conversationId}},
  {storyBranchId:randomUUID()},{target:{kind:'gather',worldId:randomUUID()}}]) c.beginOpening({...ctx,...override},'zh-CN')
 network.onLine=false
 c.beginOpening(ctx,'zh-CN')
 await settle()
 assert.deepEqual(calls,[])
})

test('losing authority before the binding returns discards speculative history even if the page is valid',async()=>{
 const f=fixture(),opening=defer(),context={...f.context,historyHint:f.conversationId}
 let reads=0
 const h=await harness(async path=>{
  if(path==='/v1/conversations')return opening.promise
  if(path.includes('/messages?')){reads++;return response([f.text])}
  return response([])
 })
 h.render(context);await settle()
 assert.equal(reads,1)
 h.dispatch('xijie:consents-changed')
 opening.resolve(response({kind:'direct',id:f.conversationId,personId:f.personId}))
 await settle()
 assert.equal(h.render(context).messages.length,0)
 h.unmount()
})

async function harness(fetcher,storage=new Map(),nativeBridge,network={onLine:true},clock){
 let si=0,ri=0,ei=0,uid=100;const states=[],refs=[],effects=[],pending=[],listeners=new Map()
 const add=(n,f)=>{const list=listeners.get(n)??new Set();list.add(f);listeners.set(n,list)},remove=(n,f)=>listeners.get(n)?.delete(f)
 const context=vm.createContext({fetch:fetcher,crypto:globalThis.crypto,Headers,Response,Blob,TextEncoder,atob,AbortSignal,AbortController,DOMException,URLSearchParams,setTimeout,clearTimeout,sessionStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},window:{Capacitor:nativeBridge,setTimeout:()=>1,clearTimeout(){},setInterval:()=>1,clearInterval(){},addEventListener:add,removeEventListener:remove},document:{visibilityState:'visible',addEventListener:add,removeEventListener:remove}})
 context.navigator=network
 context.URL=URL
 if(clock){
  let elapsed=0
  context.Date=class extends Date{static now(){return Date.now()+elapsed}}
  clock.advance=ms=>{elapsed+=ms}
  context.window.setTimeout=(fn,ms)=>{clock.set(fn,ms);return fn}
  context.window.clearTimeout=fn=>clock.delete(fn)
  clock.setVisibility=value=>{context.document.visibilityState=value;for(const fn of listeners.get('visibilitychange')??[])fn()}
 }
 const synthetic=values=>new vm.SyntheticModule(Object.keys(values),function(){for(const [k,v]of Object.entries(values))this.setExport(k,v)},{context})
 const react=synthetic({useState(v){const i=si++;if(!(i in states))states[i]=typeof v==='function'?v():v;return [states[i],v=>states[i]=typeof v==='function'?v(states[i]):v]},useRef(v){const i=ri++;return refs[i]??(refs[i]={current:v})},useEffect(fn,deps){const i=ei++,old=effects[i];if(!old||deps.some((v,j)=>v!==old.deps[j]))pending.push(()=>{old?.cleanup?.();effects[i]={deps,fn,cleanup:fn()}})},useMemo(fn){return fn()},useCallback(fn){return fn}})
 const imports={react,'./model':synthetic({nid:()=>++uid,fileToDataUrl:async file=>file.source}),'./i18n':synthetic({WORLD_IDS:['courtyard','tide','isles'],useI18n:()=>({lang:'zh-CN'}),isZh:()=>true,fmtTime:()=> '00:00'})}
 const media=new vm.SourceTextModule(mediaCode,{context});await media.link(n=>imports[n]);await media.evaluate();imports['./serviceMedia']=media
 const photo=new vm.SourceTextModule(photoCode,{context});await photo.link(n=>imports[n]);await photo.evaluate();imports['./serviceChatPhotos']=photo
 const capture=new vm.SourceTextModule(captureCode,{context});await capture.link(n=>n==='../serviceChatPhotos'?photo:imports[n]);await capture.evaluate()
 imports['./mobile/connectivity']=await loadConnectivity(context)
 const gifts=new vm.SourceTextModule(giftCode,{context});await gifts.link(n=>imports[n]);await gifts.evaluate();imports['./serviceGifts']=gifts
 const text=new vm.SourceTextModule(textCode,{context});await text.link(n=>imports[n]);await text.evaluate();imports['./gifts/messageText']=text
 const safety=new vm.SourceTextModule(safetyCode,{context})
 const events=new vm.SourceTextModule(eventsCode,{context});await events.link(n=>imports[n]);await events.evaluate();imports['./conversationEvents']=events
 await safety.link(n=>imports[n]);await safety.evaluate();imports['../../backend/runtime/companion-safety.mjs']=safety
 const chat=new vm.SourceTextModule(chatCode,{context});await chat.link(n=>imports[n]);await chat.evaluate()
 const personSource=await readFile(new URL('../src/person.tsx',import.meta.url),'utf8'),personAst=ts.createSourceFile('person.tsx',personSource,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),talk=personAst.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='TalkTab')
 const captureEffect=talk.body.statements.find(n=>ts.isExpressionStatement(n)&&ts.isCallExpression(n.expression)&&n.expression.expression.getText(personAst)==='useEffect'&&n.getText(personAst).includes('consumedCaptures.current.has'))
 const recoveryCode=ts.transpileModule("import {useRef,useEffect} from 'react'; import {useServiceConversation} from './serviceConversations'; export function renderCapture(serviceConversation,{captureOperationId,captureRequestId,onCaptureConsumed}){const remote=useServiceConversation(serviceConversation);const consumedCaptures=useRef(new Set());"+captureEffect.getText(personAst)+";return remote}",{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText
 const recovery=new vm.SourceTextModule(recoveryCode,{context});await recovery.link(n=>n==='react'?react:chat);await recovery.evaluate()
 const flush=()=>{while(pending.length)pending.shift()()}
 return {api:chat.namespace,media:media.namespace,capture:capture.namespace,storage,render(value){si=ri=ei=0;const result=chat.namespace.useServiceConversation(value);flush();return result},renderUnread(sessionId){si=ri=ei=0;const result=chat.namespace.useUnreadLetterReply(sessionId);flush();return result},renderCapture(value,route){si=ri=ei=0;const result=recovery.namespace.renderCapture(value,route);flush();return result},strictReplay(){effects.forEach(e=>e.cleanup?.());effects.forEach(e=>e.cleanup=e.fn())},dispatch(name){for(const fn of listeners.get(name)??[])fn(new Event(name))},unmount(){effects.forEach(e=>e.cleanup?.())}}
}

const photoFixture=()=>{
 const f=fixture(),mediaId=randomUUID(),jobId=randomUUID(),clientMessageId=randomUUID(),slot=randomUUID()
 const metadata={id:mediaId,version:3,mimeType:'image/webp',byteSize:4,width:24,height:24}
 const photo={...f.text,id:randomUUID(),sequence:'4',kind:'photo',text:'',clientMessageId,generationJobId:jobId,generationKind:'photo_reply',canSuggestMemory:false,photo:{mediaId,...Object.fromEntries(Object.entries(metadata).filter(([k])=>k!=='id'))}}
 const reply={...f.text,id:randomUUID(),sequence:'5',text:'图中有一个蓝色方块',author:{kind:'persona',personId:f.personId,displayName:'合成TA',aiGenerated:true},generationJobId:jobId,generationKind:'photo_reply',canSuggestMemory:false}
 return {...f,metadata,photo,reply,mediaId,jobId,slot,file:{type:'image/jpeg',size:4,source:'data:image/jpeg;base64,dGVzdA=='},job:{id:jobId,kind:'photo_reply',state:'succeeded',version:1}}
}
function photoTransport(f,{posted=()=>{},loseComplete=false}={}){
 let status='awaiting_upload',completeLost=false,rows=[],inputSize=4;const requests=[]
 const resource=()=>({id:f.mediaId,purpose:'conversation_attachment',status,mimeType:status==='ready'?'image/webp':'image/jpeg',byteSize:status==='ready'?4:inputSize,version:status==='ready'?3:1,authorizationVersion:1,createdAt:f.text.createdAt,updatedAt:f.text.createdAt,...(status==='ready'?{width:24,height:24}:{})})
 const upload={id:f.slot,method:'PUT',url:'/v1/media/'+f.mediaId+'/uploads/'+f.slot,requiredHeaders:{'Content-Type':'image/jpeg'},expiresAt:'2099-01-01T00:00:00Z'}
 const fetcher=async(path,init={})=>{
  requests.push({path,method:init.method??'GET',body:typeof init.body==='string'?init.body:undefined,key:init.headers?.get?.('Idempotency-Key')})
  if(path==='/v1/accounts/me/consents?limit=1'){
   const granted={allowed:true,authorizationVersion:1}
   return new Response(JSON.stringify({data:[],meta:{directChatModelAvailable:true,storyStorage:granted,chatPhotoStorage:granted,chatImageReplies:granted}}))
  }
  if(path==='/v1/conversations')return response({id:f.conversationId,kind:'direct',personId:f.personId})
  if(path.includes('/messages?'))return response(rows)
  if(path==='/v1/media'){const input=JSON.parse(init.body);inputSize=input.byteSize;assert.equal(input.purpose,'conversation_attachment');assert.equal(input.target.kind,'conversation_message');assert.equal(input.target.conversationId,f.conversationId);f.photo.clientMessageId=input.target.id;return response({media:resource(),upload})}
  if(path===upload.url){status='awaiting_upload';return new Response('')}
  if(path==='/v1/media/'+f.mediaId+'/complete'){status='ready';if(loseComplete&&!completeLost){completeLost=true;throw Error('lost complete response')}return response(resource())}
  if(path==='/v1/media/'+f.mediaId)return response(resource())
  if(path==='/v1/conversations/'+f.conversationId+'/messages'){const body=JSON.parse(init.body);assert.deepEqual(body.media,{id:f.mediaId,version:3});assert.equal(body.kind,'photo');assert.equal('text'in body,false);assert.equal('inputMode'in body,false);f.photo.clientMessageId=body.clientMessageId;rows=[f.photo];const result=await posted(requests.at(-1));return result??response({message:f.photo,generationJobId:f.jobId})}
  if(path==='/v1/generation-jobs/'+f.jobId+'?kind=photo_reply')return response(f.job)
  throw Error('Unexpected photo path '+path)
 }
 return {fetcher,requests,get rows(){return rows},set rows(value){rows=value}}
}

test('single photo intent survives unknown acceptance and refresh with the exact media, body and key',async()=>{
 const f=photoFixture(),storage=new Map(),posts=[];let lost=true
 const transport=photoTransport(f,{posted:request=>{posts.push(request);if(lost){lost=false;throw Error('dropped accepted photo response')}}})
 let h=await harness(transport.fetcher,storage);h.render(f.context);await settle();assert.equal(await h.render(f.context).sendPhoto(f.file),false)
 const saved=[...storage.entries()].find(([key])=>key.startsWith('xijie.chat-photo.intent.'));assert(saved);assert(!saved[1].includes('base64'));assert(!saved[1].includes('readProof'));assert.equal(JSON.parse(saved[1]).media.id,f.mediaId)
 h.unmount();h=await harness(transport.fetcher,storage);h.render(f.context);await settle();assert.equal(h.render(f.context).pendingPhoto,true);assert.equal(await h.render(f.context).sendPhoto(),true);await settle()
 assert.equal(posts.length,2);assert.equal(posts[0].key,posts[1].key);assert.equal(posts[0].body,posts[1].body);assert.equal(transport.requests.filter(r=>r.path==='/v1/media').length,1)
 assert.equal(h.render(f.context).pendingPhoto,false);assert.equal(h.render(f.context).messages[0].kind,'photo');assert(![...storage.keys()].some(key=>key.startsWith('xijie.chat-photo.intent.')));h.unmount()
})

test('unknown completed upload resumes by metadata after refresh and never allocates another photo',async()=>{
 const f=photoFixture(),storage=new Map(),transport=photoTransport(f,{loseComplete:true});let h=await harness(transport.fetcher,storage)
 h.render(f.context);await settle();assert.equal(await h.render(f.context).sendPhoto(f.file),false);h.unmount()
 h=await harness(transport.fetcher,storage);h.render(f.context);await settle();assert.equal(await h.render(f.context).sendPhoto(),true)
 assert.equal(transport.requests.filter(r=>r.path==='/v1/media').length,1);assert.equal(transport.requests.filter(r=>r.method==='PUT').length,1);assert.equal(transport.requests.filter(r=>r.path.endsWith('/complete')).length,1);h.unmount()
})

async function missingOriginalPhoto(storage=new Map()){
 const f=photoFixture(),transport=photoTransport(f);let allowBytes=false,requests=0,paused
 const fetcher=async(path,init={})=>{requests++;if(paused&&path==='/v1/media/'+f.mediaId){const gate=paused;paused=undefined;await gate.promise}if(init.method==='PUT'&&!allowBytes)throw Error('Offline before the camera bytes were uploaded');if(path.endsWith('/complete')&&!allowBytes)return new Response(JSON.stringify({error:{code:'UPLOAD_NOT_COMPLETE'}}),{status:409});return transport.fetcher(path,init)}
 let h=await harness(fetcher,storage);h.render(f.context);await settle();assert.equal(await h.render(f.context).sendPhoto(f.file),false);h.unmount()
 h=await harness(fetcher,storage);h.render(f.context);await settle();assert.equal(await h.render(f.context).sendPhoto(),false)
 const remote=h.render(f.context);assert.equal(remote.pendingPhoto,true);assert.equal(remote.photoNeedsSelection,true)
 return {f,h,storage,transport,fetcher,get requests(){return requests},allowBytes(){allowBytes=true},pauseNextResume(){paused=defer();return paused}}
}

test('a camera photo lost before upload can stop only its local retry after remount and then accept a different photo',async()=>{
 const x=await missingOriginalPhoto(),original=JSON.parse([...x.storage.entries()].find(([key])=>key.startsWith('xijie.chat-photo.intent.'))[1])
 const unrelatedKey='xijie.media.intent.'+randomUUID()+'.unrelated',unrelatedValue='keep another account journal';x.storage.set(unrelatedKey,unrelatedValue)
 const before=x.requests,remote=x.h.render(x.f.context)
 assert.equal(await remote.stopPhotoRetry(),true);assert.equal(x.requests,before,'Stopping is entirely local')
 assert.equal(x.h.render(x.f.context).pendingPhoto,false);assert.equal(x.h.render(x.f.context).photoNeedsSelection,false)
 assert.equal(x.storage.size,1);assert.equal(x.storage.get(unrelatedKey),unrelatedValue)
 assert.match(x.h.render(x.f.context).feedback.text,/不会撤回|仍会留在聊天/)
 x.allowBytes();assert.equal(await x.h.render(x.f.context).sendPhoto({...x.f.file,source:'data:image/jpeg;base64,bmV3IQ=='}),true)
 const created=x.transport.requests.filter(item=>item.path==='/v1/media').at(-1),body=JSON.parse(created.body)
 assert.notEqual(body.target.id,original.clientMessageId);assert.equal(x.h.render(x.f.context).pendingPhoto,false);x.h.unmount()
})

test('a stale photo recovery action cannot clear another account or a later image in the same chat',async()=>{
 const x=await missingOriginalPhoto(),oldRemote=x.h.render(x.f.context),original=[...x.storage.entries()].find(([key])=>key.startsWith('xijie.chat-photo.intent.'))
 x.h.render({...x.f.context,accountId:randomUUID(),sessionId:randomUUID()});await settle()
 assert.equal(await oldRemote.stopPhotoRetry(),false);assert.equal(x.storage.get(original[0]),original[1])
 x.h.render(x.f.context);await settle();assert.equal(await x.h.render(x.f.context).sendPhoto(),false)
 const previous=x.h.render(x.f.context);assert.equal(await previous.stopPhotoRetry(),true)
 assert.equal(await x.h.render(x.f.context).sendPhoto({...x.f.file,source:'data:image/jpeg;base64,bmV3IQ=='}),false)
 const newer=[...x.storage.entries()].find(([key])=>key.startsWith('xijie.chat-photo.intent.'))
 assert.notEqual(JSON.parse(newer[1]).key,JSON.parse(original[1]).key)
 assert.equal(await previous.stopPhotoRetry(),false);assert.equal(x.storage.get(newer[0]),newer[1]);x.h.unmount()
})

test('failed persistent photo cleanup keeps a resumable marker and never reports that retry stopped',async()=>{
 for(const prefix of ['xijie.media.intent.','xijie.chat-photo.intent.']){
  const storage=new Map(),x=await missingOriginalPhoto(storage),prior=[...storage.entries()].find(([key])=>key.startsWith('xijie.chat-photo.intent.')),allBefore=[...storage.entries()]
  const remove=storage.delete.bind(storage);storage.delete=key=>key.startsWith(prefix)?false:remove(key)
  assert.equal(await x.h.render(x.f.context).stopPhotoRetry(),false)
  assert.equal(storage.get(prior[0]),prior[1]);assert.deepEqual([...storage.entries()].sort(),allBefore.sort());assert.equal(x.h.render(x.f.context).pendingPhoto,true)
  assert.match(x.h.render(x.f.context).feedback.text,/暂时无法停止/)
  storage.delete=remove;assert.equal(await x.h.render(x.f.context).stopPhotoRetry(),true);assert.equal(storage.size,0);x.h.unmount()
 }
})

test('switching owner while a local retirement is deriving its journal key leaves the original markers intact',async()=>{
 const x=await missingOriginalPhoto(),remote=x.h.render(x.f.context),before=[...x.storage.entries()]
 const stopping=remote.stopPhotoRetry();x.h.render({...x.f.context,accountId:randomUUID(),sessionId:randomUUID()})
 assert.equal(await stopping,false);assert.deepEqual([...x.storage.entries()],before);assert.equal(x.h.render({...x.f.context,accountId:randomUUID(),sessionId:randomUUID()}).pendingPhoto,undefined);x.h.unmount()
})

test('a consent refresh hides a disposed photo recovery action while preserving its exact pending marker for deliberate retry',async()=>{
 const x=await missingOriginalPhoto(),old=x.h.render(x.f.context),before=[...x.storage.entries()]
 x.h.dispatch('xijie:consents-changed');await settle();const refreshed=x.h.render(x.f.context)
 assert.equal(refreshed.pendingPhoto,true);assert.equal(refreshed.photoNeedsSelection,false)
 assert.equal(await old.stopPhotoRetry(),false);assert.deepEqual([...x.storage.entries()],before)
 assert.equal(await refreshed.sendPhoto(),false);const recovered=x.h.render(x.f.context)
 assert.equal(recovered.photoNeedsSelection,true);assert.deepEqual([...x.storage.entries()],before)
 assert.equal(await recovered.stopPhotoRetry(),true);assert.equal(x.storage.size,0);x.h.unmount()
})

test('sending blocks local photo retirement and a late send result cannot be canceled by an older recovery callback',async()=>{
 const x=await missingOriginalPhoto(),idle=x.h.render(x.f.context),before=[...x.storage.entries()],gate=x.pauseNextResume()
 const pending=idle.sendPhoto();await settle();assert.equal(x.h.render(x.f.context).sending,true)
 assert.equal(await idle.stopPhotoRetry(),false);assert.deepEqual([...x.storage.entries()],before)
 x.allowBytes();gate.resolve();assert.equal(await pending,true);await settle()
 assert.equal(await idle.stopPhotoRetry(),false);assert.equal(x.h.render(x.f.context).messages.filter(m=>m.kind==='photo').length,1)
 assert.equal(x.transport.requests.filter(item=>item.path.endsWith('/messages')&&item.method==='POST').length,1);x.h.unmount()
})

test('local retirement locks out a new send until both original journals have been checked and cleared',async()=>{
 const x=await missingOriginalPhoto(),remote=x.h.render(x.f.context),before=x.requests
 const stopping=remote.stopPhotoRetry();assert.equal(x.h.render(x.f.context).sending,true)
 assert.equal(await remote.sendPhoto({...x.f.file,source:'data:image/jpeg;base64,bmV3IQ=='}),false)
 assert.equal(await stopping,true);assert.equal(x.requests,before);assert.equal(x.storage.size,0);x.h.unmount()
})

test('a ready photo with an unknown message result retains exact retry identity and does not offer local retirement',async()=>{
 const f=photoFixture(),storage=new Map(),transport=photoTransport(f,{posted:()=>{throw Error('Accepted result lost')}}),h=await harness(transport.fetcher,storage)
 h.render(f.context);await settle();assert.equal(await h.render(f.context).sendPhoto(f.file),false)
 const before=[...storage.entries()],remote=h.render(f.context);assert.equal(remote.photoNeedsSelection,false)
 assert.equal(await remote.stopPhotoRetry(),false);assert.deepEqual([...storage.entries()],before);h.unmount()
})

test('stopping missing-file recovery never removes a photo already accepted while the local media marker write was lost',async()=>{
 const f=photoFixture(),storage=new Map(),save=storage.set.bind(storage);let mediaReadsOffline=false
 storage.set=(key,value)=>key.startsWith('xijie.chat-photo.intent.')&&JSON.parse(value).media?storage:save(key,value)
 const transport=photoTransport(f,{posted:()=>{throw Error('Accepted message response lost')}})
 const fetcher=async(path,init)=>{if(mediaReadsOffline&&path==='/v1/media/'+f.mediaId)throw Error('Media status is temporarily unavailable');return transport.fetcher(path,init)}
 let h=await harness(fetcher,storage);h.render(f.context);await settle();assert.equal(await h.render(f.context).sendPhoto(f.file),false);h.unmount()
 storage.set=save;mediaReadsOffline=true;h=await harness(fetcher,storage);h.render(f.context);await settle()
 assert.equal(h.render(f.context).messages.filter(m=>m.kind==='photo').length,1)
 assert.equal(await h.render(f.context).sendPhoto(),false);const remote=h.render(f.context);assert.equal(remote.photoNeedsSelection,true)
 const before=transport.requests.length;assert.equal(await remote.stopPhotoRetry(),true);assert.equal(transport.requests.length,before)
 assert.equal(h.render(f.context).messages.filter(m=>m.kind==='photo').length,1);assert.equal(storage.size,0);h.unmount()
})

test('chat journal helper derives the existing single upload without allocation and refuses changed journals or other purposes',async()=>{
 const x=await missingOriginalPhoto(),intent=JSON.parse([...x.storage.entries()].find(([key])=>key.startsWith('xijie.chat-photo.intent.'))[1])
 const mediaEntry=[...x.storage.entries()].find(([key])=>key.startsWith('xijie.media.intent.')),context={...x.f.context,live:()=>true}
 const client=new x.h.media.MediaClient(context,'conversation_attachment',x.f.conversationId),before=x.requests
 const absent=await client.conversationUploadJournal(intent.metadata,randomUUID(),randomUUID());assert.equal(x.storage.size,2);absent.remove();assert.equal(x.storage.size,2)
 const known=await client.conversationUploadJournal(intent.metadata,intent.clientMessageId,intent.key);known.remove();assert.equal(x.storage.has(mediaEntry[0]),false);known.restore();assert.equal(x.storage.get(mediaEntry[0]),mediaEntry[1])
 const changed=await client.conversationUploadJournal(intent.metadata,intent.clientMessageId,intent.key);x.storage.set(mediaEntry[0],'a newer journal value')
 assert.throws(()=>changed.remove(),e=>e.code==='PHOTO_RETRY_CHANGED');assert.equal(x.storage.get(mediaEntry[0]),'a newer journal value')
 const otherPurpose=new x.h.media.MediaClient(context,'post_attachment')
 await assert.rejects(otherPurpose.conversationUploadJournal(intent.metadata,intent.clientMessageId,intent.key),e=>e.code==='INVALID_PHOTO_INPUT')
 assert.equal(x.requests,before);client.dispose();otherPurpose.dispose();x.h.unmount()
})

test('a native capture retains one media allocation after completion response loss and all browser storage is lost',async()=>{
 const f=photoFixture(),operationId=randomUUID(),storage=new Map(),allocations=new Map(),createKeys=[];let durable,first=true
 const resources=new Map(),resource=(id)=>({id,purpose:'conversation_attachment',status:resources.get(id),mimeType:resources.get(id)==='ready'?'image/webp':'image/jpeg',byteSize:4,version:resources.get(id)==='ready'?3:1,authorizationVersion:1,createdAt:f.text.createdAt,updatedAt:f.text.createdAt,...(resources.get(id)==='ready'?{width:24,height:24}:{})})
 const fetcher=async(path,init={})=>{
  if(path==='/v1/media'){const key=init.headers.get('Idempotency-Key');createKeys.push(key);let id=allocations.get(key);if(!id){id=randomUUID();allocations.set(key,id);resources.set(id,'awaiting_upload')}return response({media:resource(id),upload:{id:f.slot,method:'PUT',url:'/v1/media/'+id+'/uploads/'+f.slot,requiredHeaders:{'Content-Type':'image/jpeg'},expiresAt:'2099-01-01T00:00:00Z'}})}
  const id=path.split('/')[3]
  if(init.method==='PUT')return new Response('')
  if(path.endsWith('/complete')){resources.set(id,'ready');if(first){first=false;throw Error('Completed but the host process died before receiving the response')}return response(resource(id))}
  if(path==='/v1/media/'+id)return response(resource(id))
  throw Error('Unexpected path')
 }
 let h=await harness(fetcher,storage),client=new h.media.MediaClient({...f.context,live:()=>true},'conversation_attachment',f.conversationId,{operationId,read:()=>durable,write:async value=>{durable=JSON.parse(JSON.stringify(value))},key:async label=>({allocate:'06f69c46-844f-890e-90a2-09860135deaa',upload:'897b5983-53a0-8f4f-a14d-ac26a57e5384',complete:'1989e00b-d632-8f76-b750-e4f368429b65'}[label]??randomUUID())})
 const prepared=await h.media.preparePhotos([f.file.source]);await assert.rejects(client.upload(prepared,operationId,operationId));const original=[...allocations.values()][0];client.dispose();h.unmount();storage.clear()
 h=await harness(fetcher,storage);client=new h.media.MediaClient({...f.context,live:()=>true},'conversation_attachment',f.conversationId,{operationId,read:()=>durable,write:async value=>{durable=JSON.parse(JSON.stringify(value))},key:async()=>{throw Error('The durable identities must win over a new seed')}})
 assert.equal((await client.upload(prepared,operationId,operationId))[0],original)
 assert.equal(allocations.size,1);assert.equal(createKeys.length,1);client.dispose();h.unmount()
})

function nativeCaptureProtocol(f){
 const bytes=Buffer.from([255,216,255,0,1,2,255,217]),sha256=createHash('sha256').update(bytes).digest('hex'),calls=[];let record,failStage,failRelease=false,readGate
 const bridge={isNativePlatform:()=>true,getPlatform:()=> 'android',isPluginAvailable:()=>true,nativePromise:async(plugin,method,data)=>{
  assert.equal(plugin,'ChatCapture');calls.push({method,data:JSON.parse(JSON.stringify(data))})
  if(method==='capture'){const createdAtMs=Date.now();record={operationId:data.operationId,owner:data.owner,pageId:data.pageId,state:'ready',revision:1,createdAtMs,expiresAtMs:createdAtMs+3600000,restored:false,prepared:{mimeType:'image/jpeg',byteSize:bytes.length,sha256,width:24,height:24}};return JSON.parse(JSON.stringify(record))}
  if(method==='getPending')return record?{pending:true,capture:{...JSON.parse(JSON.stringify(record)),restored:record.pageId!==data.pageId}}:{pending:false}
  if(method==='read'){if(readGate){const gate=readGate;readGate=undefined;await gate.promise}return {...record.prepared,operationId:record.operationId,revision:record.revision,base64:bytes.toString('base64')}}
  if(method==='checkpoint'){
   assert.equal(data.expectedRevision,record.revision);assert.equal(data.plan.photoIntent.key,record.operationId);assert.equal(data.plan.photoIntent.clientMessageId,record.operationId)
   if(failStage?.(data.plan)){failStage=undefined;throw Object.assign(Error('Native durable checkpoint blocked'),{code:'CAPTURE_STORAGE_UNAVAILABLE',data:{status:503}})}
   record={...record,plan:JSON.parse(JSON.stringify(data.plan)),revision:record.revision+1};return {operationId:record.operationId,revision:record.revision}
  }
  if(method==='release'){if(failRelease){failRelease=false;throw Object.assign(Error('Native file cleanup failed'),{code:'CAPTURE_STORAGE_UNAVAILABLE',data:{status:503}})}if(record){assert.equal(data.operationId,record.operationId);if(data.reason==='sent'){assert.equal(data.receipt.messageId,f.photo.id);assert.equal(data.receipt.mediaId,record.plan.photoIntent.media.id);assert.equal(data.receipt.mediaVersion,record.plan.photoIntent.media.version)}}record=undefined;return {operationId:data.operationId,cleared:true}}
  if(method==='reconcileOwner')return {cleared:false}
  throw Error('Unexpected native method')
 }}
 const guardMutation=(path,init)=>{
  if(path==='/v1/media'&&init.method==='POST')assert.equal(init.headers.get('Idempotency-Key'),record.plan.mediaIntent.allocateKey)
  if(init.method==='PUT'){assert.equal(record.plan.mediaIntent.uploadSlotId,f.slot);assert.equal(init.headers.get('Idempotency-Key'),record.plan.mediaIntent.uploadKey)}
  if(path.endsWith('/complete'))assert.equal(init.headers.get('Idempotency-Key'),record.plan.mediaIntent.completeKey)
  if(path.endsWith('/messages')&&init.method==='POST'){assert.equal(record.plan.messageAttempted,true);assert.equal(JSON.parse(init.body).media.id,record.plan.photoIntent.media.id);assert.equal(init.headers.get('Idempotency-Key'),record.operationId)}
 }
 return {bridge,calls,guardMutation,get record(){return record},retire(){record=undefined},failCheckpoint(predicate){failStage=predicate},failCleanup(){failRelease=true},pauseRead(){readGate=defer();return readGate}}
}

test('a cold Talk keeps its continuation through StrictMode setup-cleanup-setup until the actual conversation is loaded',async()=>{
 const f=photoFixture(),native=nativeCaptureProtocol(f),storage=new Map(),transport=photoTransport(f),historyGate=defer(),operationId=randomUUID()
 const fetcher=async(path,init={})=>{native.guardMutation(path,init);if(path.includes('/messages?'))await historyGate.promise;return transport.fetcher(path,init)}
 await native.bridge.nativePromise('ChatCapture','capture',{owner:{accountId:f.context.accountId,sessionId:f.context.sessionId,personId:f.personId,conversationId:f.conversationId},operationId,pageId:randomUUID()})
 const h=await harness(fetcher,storage,native.bridge);h.capture.setChatCaptureIdentity(f.context);const client=new h.capture.ChatCaptureClient(f.context,()=>true),context={...f.context,chatCapture:client};let consumed=0,route={captureOperationId:operationId,captureRequestId:randomUUID(),onCaptureConsumed(){consumed++;route={}}}
 const initial=h.renderCapture(context,route);h.strictReplay();await settle();h.renderCapture(context,route)
 assert.equal(consumed,0,'The first render cannot claim a route request before its live conversation is loaded');assert.equal(native.calls.filter(c=>c.method==='read').length,0)
 historyGate.resolve();await settle();h.renderCapture(context,route);h.renderCapture(context,route);for(let i=0;i<40&&!transport.rows.length;i++)await settle()
 assert.equal(consumed,1);assert.equal(transport.rows.length,1,JSON.stringify({native:native.calls.map(c=>c.method),requests:transport.requests,feedback:h.renderCapture(context,route).feedback}));assert.equal(transport.rows[0].clientMessageId,operationId);assert.equal(native.calls.filter(c=>c.method==='read').length,1);assert.equal(native.record,undefined);h.unmount()
})

test('the live camera sends immediately, while a new document with no browser storage waits and replays the identical accepted body',async()=>{
 const f=photoFixture(),native=nativeCaptureProtocol(f),storage=new Map(),posts=[];let lost=true
 const transport=photoTransport(f,{posted:request=>{posts.push(request);if(lost){lost=false;throw Error('Message accepted while host response was lost')}}})
 const fetcher=(path,init={})=>{native.guardMutation(path,init);return transport.fetcher(path,init)}
 let h=await harness(fetcher,storage,native.bridge);h.capture.setChatCaptureIdentity(f.context);let client=new h.capture.ChatCaptureClient(f.context,()=>true),context={...f.context,chatCapture:client}
 h.render(context);await settle();assert.equal(await h.render(context).takePhoto(),false);assert.equal(posts.length,1);assert(native.record.plan.photoIntent.media);assert.equal(native.record.plan.messageAttempted,true)
 const operationId=native.record.operationId,hash=native.record.prepared.sha256;h.unmount();storage.clear()
 h=await harness(fetcher,storage,native.bridge);h.capture.setChatCaptureIdentity(f.context);client=new h.capture.ChatCaptureClient(f.context,()=>true);context={...f.context,chatCapture:client};h.render(context);await settle()
 const pending=await client.refresh();assert.equal(pending.restored,true);assert.equal(posts.length,1,'Cold pending metadata must not send or read image bytes')
 const reads=native.calls.filter(c=>c.method==='read').length;await settle();assert.equal(native.calls.filter(c=>c.method==='read').length,reads)
 assert.equal(await h.render(context).resumeCapture(operationId),true);assert.equal(posts.length,2);assert.equal(posts[0].key,posts[1].key);assert.equal(posts[0].body,posts[1].body)
 assert.equal(transport.requests.filter(r=>r.path==='/v1/media').length,1);assert.equal(native.calls.filter(c=>c.method==='capture').length,1);assert.equal(pending.prepared.sha256,hash);assert.equal(native.record,undefined);assert.equal(storage.size,0);h.unmount()
})

test('native checkpoint failure cannot allocate media or submit a photo until the same durable operation is explicitly continued',async()=>{
 for(const stage of ['upload','message']){
  const f=photoFixture(),native=nativeCaptureProtocol(f),storage=new Map(),transport=photoTransport(f),fetcher=(path,init={})=>{native.guardMutation(path,init);return transport.fetcher(path,init)}
  native.failCheckpoint(plan=>stage==='upload'?!!plan.mediaIntent:plan.messageAttempted)
  const h=await harness(fetcher,storage,native.bridge);h.capture.setChatCaptureIdentity(f.context);const client=new h.capture.ChatCaptureClient(f.context,()=>true),context={...f.context,chatCapture:client};h.render(context);await settle()
  assert.equal(await h.render(context).takePhoto(),false);assert.equal(transport.requests.filter(r=>r.path.endsWith('/messages')&&r.method==='POST').length,0)
  if(stage==='upload')assert.equal(transport.requests.filter(r=>r.path==='/v1/media').length,0)
  const operation=native.record.operationId;assert.equal(await h.render(context).resumeCapture(operation),true)
  assert.equal(transport.requests.filter(r=>r.path==='/v1/media').length,1);assert.equal(native.record,undefined);h.unmount()
 }
})

test('a retired native original with a ready browser media marker exposes a bounded local stop instead of retrying a missing native record forever',async()=>{
 const f=photoFixture(),native=nativeCaptureProtocol(f),storage=new Map(),transport=photoTransport(f,{posted:()=>{throw Error('Accepted result was lost')}}),fetcher=(path,init={})=>{native.guardMutation(path,init);return transport.fetcher(path,init)}
 const h=await harness(fetcher,storage,native.bridge);h.capture.setChatCaptureIdentity(f.context);const client=new h.capture.ChatCaptureClient(f.context,()=>true),context={...f.context,chatCapture:client};h.render(context);await settle()
 assert.equal(await h.render(context).takePhoto(),false);const operation=native.record.operationId,marker=JSON.parse([...storage.entries()].find(([key])=>key.startsWith('xijie.chat-photo.intent.'))[1]);assert(marker.media)
 native.retire();await settle();assert.equal(await h.render(context).sendPhoto(),false);const missing=h.render(context);assert.equal(missing.photoCaptureMissing,true)
 const before=transport.requests.length;assert.equal(await missing.stopPhotoRetry(),true);assert.equal(transport.requests.length,before);assert.equal(storage.size,0);assert.equal(h.render(context).pendingPhoto,false)
 assert.equal(marker.key,operation);assert.equal(native.record,undefined);assert.equal(transport.rows[0].id,f.photo.id);h.unmount()
})

test('a validated message whose native cleanup fails keeps both journals and retries only its exact original receipt',async()=>{
 const f=photoFixture(),native=nativeCaptureProtocol(f),storage=new Map(),posts=[],transport=photoTransport(f,{posted:request=>{posts.push(request)}}),fetcher=(path,init={})=>{native.guardMutation(path,init);return transport.fetcher(path,init)}
 const h=await harness(fetcher,storage,native.bridge);h.capture.setChatCaptureIdentity(f.context);const client=new h.capture.ChatCaptureClient(f.context,()=>true),context={...f.context,chatCapture:client};h.render(context);await settle();native.failCleanup()
 assert.equal(await h.render(context).takePhoto(),false);const operation=native.record.operationId
 assert([...storage.keys()].some(key=>key.startsWith('xijie.chat-photo.intent.')));assert([...storage.keys()].some(key=>key.startsWith('xijie.media.intent.')));assert.equal(transport.rows[0].id,f.photo.id)
 assert.equal(await h.render(context).resumeCapture(operation),true);assert.equal(posts[0].key,posts[1].key);assert.equal(posts[0].body,posts[1].body);assert.equal(native.record,undefined);assert.equal(storage.size,0);h.unmount()
})

test('consuming a route request while native bytes are delayed does not cancel the owned replay, and a completed capture permits another camera action',async()=>{
 const f=photoFixture(),native=nativeCaptureProtocol(f),storage=new Map(),transport=photoTransport(f),fetcher=(path,init={})=>{native.guardMutation(path,init);return transport.fetcher(path,init)}
 const h=await harness(fetcher,storage,native.bridge);h.capture.setChatCaptureIdentity(f.context);const client=new h.capture.ChatCaptureClient(f.context,()=>true),context={...f.context,chatCapture:client};h.render(context);await settle()
 const gate=native.pauseRead(),sending=h.render(context).takePhoto();await settle();assert(native.record)
 h.render({...context,onMessages(){},captureRequestId:undefined});gate.resolve();assert.equal(await sending,true)
 const first=native.calls.find(c=>c.method==='capture').data.operationId;assert.equal(await h.render(context).takePhoto(),true)
 const captures=native.calls.filter(c=>c.method==='capture');assert.equal(captures.length,2);assert.notEqual(captures[1].data.operationId,first);assert.equal(h.render(context).pendingPhoto,false);h.unmount()
})

test('native renewal recovery keeps the captured expected version and promotes keys with the new slot in one durable checkpoint',async()=>{
 const f=photoFixture(),operationId=randomUUID(),storage=new Map(),nextSlot=randomUUID(),renewals=[];let durable,version=1,status='awaiting_upload',createCount=0,loseRenewal=true,puts=0
 const resource=()=>({id:f.mediaId,purpose:'conversation_attachment',status,mimeType:status==='ready'?'image/webp':'image/jpeg',byteSize:4,version:status==='ready'?3:version,authorizationVersion:1,createdAt:f.text.createdAt,updatedAt:f.text.createdAt,...(status==='ready'?{width:24,height:24}:{})})
 const slot=(id,expiresAt)=>({id,method:'PUT',url:'/v1/media/'+f.mediaId+'/uploads/'+id,requiredHeaders:{'Content-Type':'image/jpeg'},expiresAt})
 const fetcher=async(path,init={})=>{
  if(path==='/v1/media'){createCount++;return response({media:resource(),upload:slot(f.slot,'2000-01-01T00:00:00Z')})}
  if(path==='/v1/media/'+f.mediaId+'/upload-slots'){renewals.push({key:init.headers.get('Idempotency-Key'),version:init.headers.get('If-Match'),body:init.body});version=2;if(loseRenewal){loseRenewal=false;throw Error('Renewal was accepted before the host died')}return response({media:resource(),upload:slot(nextSlot,'2099-01-01T00:00:00Z')})}
  if(init.method==='PUT'){puts++;assert.equal(durable.uploadSlotId,nextSlot);assert.equal(durable.renewal,undefined);return new Response('')}
  if(path.endsWith('/complete')){status='ready';return response(resource())}
  if(path==='/v1/media/'+f.mediaId)return response(resource())
  throw Error('Unexpected capture renewal path')
 }
 const write=async value=>{if(durable&&value.uploadKey!==durable.uploadKey){assert(durable.renewal);assert.equal(value.uploadKey,durable.renewal.uploadKey);assert.equal(value.completeKey,durable.renewal.completeKey);assert.equal(value.uploadSlotId,nextSlot);assert.equal(value.renewal,undefined)}durable=JSON.parse(JSON.stringify(value))}
 let h=await harness(fetcher,storage),client=new h.media.MediaClient({...f.context,live:()=>true},'conversation_attachment',f.conversationId,{operationId,read:()=>durable,write,key:label=>h.capture.captureKey(operationId,label)}),prepared=await h.media.preparePhotos([f.file.source])
 await assert.rejects(client.upload(prepared,operationId,operationId),e=>e.code==='UPLOAD_SLOT_EXPIRED');assert.equal(durable.renewal.version,1);client.dispose();h.unmount();storage.clear()
 h=await harness(fetcher,storage);client=new h.media.MediaClient({...f.context,live:()=>true},'conversation_attachment',f.conversationId,{operationId,read:()=>durable,write,key:label=>h.capture.captureKey(operationId,label)})
 await assert.rejects(client.upload(prepared,operationId,operationId));assert.equal(durable.renewal.version,1);client.dispose();h.unmount();storage.clear()
 h=await harness(fetcher,storage);client=new h.media.MediaClient({...f.context,live:()=>true},'conversation_attachment',f.conversationId,{operationId,read:()=>durable,write,key:label=>h.capture.captureKey(operationId,label)})
 assert.equal((await client.upload(prepared,operationId,operationId))[0],f.mediaId);assert.deepEqual(renewals[0],renewals[1]);assert.equal(renewals[0].version,'"v1"');assert.equal(createCount,1);assert.equal(puts,1);client.dispose();h.unmount()
})

test('post-commit photo authorization failures retain the submitted identity and reject replacing its image',async()=>{
 for(const [status,code]of [[403,'CHAT_IMAGE_REPLY_PERMISSION_REQUIRED'],[409,'AUTHORIZATION_CHANGED']]){
  const f=photoFixture(),posts=[],storage=new Map();let denied=true
  const transport=photoTransport(f,{posted:request=>{posts.push(request);if(denied)return error(status,code)}}),h=await harness(transport.fetcher,storage)
  h.render(f.context);await settle();assert.equal(await h.render(f.context).sendPhoto(f.file),false)
  assert.equal(await h.render(f.context).sendPhoto({...f.file,source:'data:image/jpeg;base64,bmV3IQ=='}),false);assert.equal(posts.length,1);assert(h.render(f.context).feedback.text.includes('上一张照片'))
  denied=false;assert.equal(await h.render(f.context).sendPhoto(),true);assert.equal(posts[0].key,posts[1].key);assert.equal(posts[0].body,posts[1].body);h.unmount()
 }
})

test('an old ready photo rejected before acceptance after regrant retires its intent and permits a newly selected image',async()=>{
 const f=photoFixture(),storage=new Map(),posts=[];let phase='unknown'
 const transport=photoTransport(f,{posted:request=>{posts.push(request);if(phase==='unknown')return error(503,'DEPENDENCY_UNAVAILABLE');if(phase==='regranted')return error(409,'PHOTO_SELECTION_INVALID')}})
 let h=await harness(transport.fetcher,storage);h.render(f.context);await settle();assert.equal(await h.render(f.context).sendPhoto(f.file),false)
 const pending=[...storage.values()].map(value=>JSON.parse(value)).find(value=>value.personId===f.personId);assert.equal(pending.media.id,f.mediaId);h.unmount()
 phase='regranted';h=await harness(transport.fetcher,storage);h.render(f.context);await settle();assert.equal(await h.render(f.context).sendPhoto(),false)
 assert.equal(posts[0].key,posts[1].key);assert.equal(posts[0].body,posts[1].body);assert.equal(h.render(f.context).pendingPhoto,false)
  assert.equal(h.render(f.context).feedback.text,'这张照片未能发出，请重新选择。')
 assert(![...storage.keys()].some(key=>key.startsWith('xijie.chat-photo.intent.')));assert(![...storage.keys()].some(key=>key.startsWith('xijie.media.intent.')))
 phase='new-selection';assert.equal(await h.render(f.context).sendPhoto({...f.file,source:'data:image/jpeg;base64,bmV3IQ=='}),true)
 assert.notEqual(posts[2].key,posts[0].key);assert.notEqual(JSON.parse(posts[2].body).clientMessageId,JSON.parse(posts[0].body).clientMessageId)
 assert.equal(transport.requests.filter(request=>request.path==='/v1/media').length,2);h.unmount()
})

test('confirmed sends retain visible history while the timeline refresh is delayed', async () => {
  for (const kind of ['text', 'photo']) {
    const f = photoFixture()
    const transport = photoTransport(f)
    const previous = [f.outgoing, f.incoming, f.text]
    const refresh = defer()
    let accepted
    const h = await harness(async (path, init = {}) => {
      if (path.includes('/messages?')) {
        if (accepted) await refresh.promise
        return response(accepted ? [...previous, accepted] : previous)
      }
      if (init.method === 'POST' && path.endsWith('/messages')) {
        const input = JSON.parse(init.body)
        accepted = kind === 'photo' ? f.photo : { ...f.text, id: randomUUID(), sequence: '4', text: input.text, generationJobId: f.jobId }
        accepted.clientMessageId = input.clientMessageId
        return response({ message: accepted, generationJobId: f.jobId })
      }
      if (path.includes('/generation-jobs/')) return response({ ...f.job, state: 'running' })
      return transport.fetcher(path, init)
    })
    h.render(f.context)
    await settle()
    const view = h.render(f.context)
    assert.equal(view.messages.length, 3)
    assert.equal(await (kind === 'photo' ? view.sendPhoto(f.file) : view.send('hello')), true)
    assert.deepEqual(Array.from(h.render(f.context).messages, m => m.serverId), [...previous, accepted].map(m => m.id))
    refresh.resolve()
    await settle()
    assert.equal(h.render(f.context).messages.length, 4)
    h.unmount()
  }
})

test('opening an answered private transcript skips old jobs but still checks unanswered messages', async () => {
  const f = photoFixture(), lookups = [], rows = [f.photo, f.reply]
  for (let i = 0; i < 24; ++i) {
    const generationJobId = randomUUID()
    rows.push({ ...f.text, id: randomUUID(), sequence: String(6 + 2*i), generationJobId })
    rows.push({ ...f.text, id: randomUUID(), sequence: String(7 + 2*i), generationJobId, author: f.reply.author })
  }
  const pendingId = randomUUID()
  let reads = 0
  const h = await harness(async path => {
    if (path === '/v1/conversations') return response({ id: f.conversationId, kind: 'direct', personId: f.personId })
    if (path.includes('/messages?')) { reads++; return page(rows) }
    if (path.includes('/generation-jobs/')) {
      lookups.push(path)
      return response({ id: pendingId, state: 'running', version: 1 })
    }
    return page([])
  })
  h.render(f.context); await settle()
  assert.equal(reads, 1)
  assert.equal(h.render(f.context).messages.length, 50)
  assert.deepEqual(lookups, [])
  rows.push({ ...f.text, id: randomUUID(), sequence: '54', generationJobId: pendingId })
  h.dispatch('focus'); await settle()
  assert.equal(h.render(f.context).typing, true)
  rows.push({ ...f.text, id: randomUUID(), sequence: '55', generationJobId: pendingId, author: f.reply.author })
  h.dispatch('focus'); await settle()
  assert.equal(h.render(f.context).typing, false)
  assert.deepEqual(lookups, ['/v1/generation-jobs/' + pendingId])
  h.unmount()
})

test('one foreground clock pauses in background and accelerates after an accepted send without duplicating job reads', async () => {
  const f = fixture(), jobId = randomUUID(), clock = new Map(), gate = defer(), rows = []
  let reads = 0, checks = 0
  const h = await harness(async (path, init = {}) => {
    if (path === '/v1/conversations') return response({ id: f.conversationId, kind: 'direct', personId: f.personId })
    if (path.includes('/messages?')) { reads++; return page(rows) }
    if (path.endsWith('/messages') && init.method === 'POST') {
      const message = { ...f.text, ...JSON.parse(init.body), generationJobId: jobId }
      rows.push(message)
      return response({ message, generationJobId: jobId })
    }
    if (path.includes('/generation-jobs/')) {
      checks++; await gate.promise
      return response({ id: jobId, version: 1, state: 'running' })
    }
    return page([])
  }, new Map(), undefined, { onLine: true }, clock)
  const pollDelays = () => [...clock.values()].filter(delay => delay !== 10000)
  h.render(f.context); await settle()
  assert.deepEqual(pollDelays(), [5000])
  clock.setVisibility('hidden'); h.dispatch('focus')
  assert.equal(clock.size, 0)
  clock.setVisibility('visible'); h.dispatch('focus'); await settle()
  assert.equal(reads, 2)
  assert.equal(await h.render(f.context).send('An afternoon'), true)
  await settle()
  assert.deepEqual(pollDelays(), [750])
  const [poll] = [...clock.keys()].filter(fn => clock.get(fn) === 750)
  clock.delete(poll); poll(); await settle()
  assert.equal(checks, 1)
  gate.resolve(); await settle()
  assert.deepEqual(pollDelays(), [2000])
  h.unmount()
  assert.equal(clock.size, 0)
})

for (const completes of [true, false]) test('direct text checks are bounded and fetch only a committed reply, completes=' + completes, async () => {
  const f = fixture(), jobId = randomUUID(), clock = new Map(), rows = []
  let complete = false, reads = 0, sends = 0
  const h = await harness(async (path, init = {}) => {
    if (path === '/v1/conversations') return response({ id: f.conversationId, kind: 'direct', personId: f.personId })
    if (path.includes('/messages?')) { reads++; return page(rows) }
    if (path.endsWith('/messages') && init.method === 'POST') {
      sends++
      const message = { ...f.text, ...JSON.parse(init.body), generationJobId: jobId }
      rows.push(message)
      return response({ message, generationJobId: jobId })
    }
    if (path.endsWith(jobId)) return response({ id: jobId, version: 1, state: complete ? 'succeeded' : 'running' })
    return page([])
  }, new Map(), undefined, { onLine: true }, clock)
  async function fire(delay) {
    const fn = [...clock.keys()].find(item => clock.get(item) === delay)
    assert.ok(fn)
    clock.delete(fn); fn(); await settle()
  }
  h.render(f.context); await settle()
  assert.equal(await h.render(f.context).send('An afternoon'), true)
  await settle()
  await fire(750)
  const before = reads
  await fire(450)
  assert.equal(reads, before, 'status checks do not reload pending transcripts')
  complete = completes
  if (complete) rows.push({ ...f.text, id: randomUUID(), sequence: '55', text:'A reply', generationJobId: jobId, author: f.incoming.author })
  await fire(450)
  assert.equal(reads, before + Number(complete))
  assert.equal(sends, 1)
  assert.equal(h.render(f.context).typing, !complete)
  assert.deepEqual([...clock.values()], [complete ? 5000 : 2000])
  h.unmount()
})

for (const previousState of ['failed', 'canceled']) test(`a ${previousState} earlier turn cannot overwrite a newer direct reply or leave a stale typing signal`, async () => {
  const f = fixture(), previous = defer(), rows = [], network = { onLine: true }
  const first = randomUUID(), latest = randomUUID()
  let progress = 'queued'
  const h = await harness(async (path, init) => {
    if (path === '/v1/conversations') return response({id:f.conversationId,kind:'direct',personId:f.personId})
    if (path.includes('/messages?')) return response(rows)
    if (path.endsWith('/messages')) {
      const job = rows.length ? latest : first
      const message = {...f.text, ...JSON.parse(init.body), id:randomUUID(), sequence:String(rows.length + 1), generationJobId:job}
      rows.push(message)
      return response({message, generationJobId:job})
    }
    if (path.endsWith(first)) return previous.promise
    if (path.endsWith(latest)) return progress === 'timeout' ? error(503,'DEPENDENCY_UNAVAILABLE') : response({id:latest,state:progress,version:1})
    return response([])
  }, new Map(), undefined, network)
  h.render(f.context); await settle()
  assert.equal(await h.render(f.context).send('第一句'), true)
  await settle()
  assert.equal(h.render(f.context).replyProgress, 'waiting')
  assert.equal(await h.render(f.context).send('第二句'), true)
  if (previousState === 'canceled') previous.resolve(response({id:first,state:'canceled',version:1}))
  await settle()
  assert.equal(h.render(f.context).feedback, null)
  assert.equal(h.render(f.context).typing, false)
  assert.equal(h.render(f.context).replyProgress, 'waiting')
  progress = 'running'
  h.dispatch('focus'); await settle()
  assert.equal(h.render(f.context).typing, true)
  network.onLine = false; h.dispatch('offline')
  assert.equal(h.render(f.context).replyProgress, 'offline')
  assert.equal(h.render(f.context).typing, false)
  network.onLine = true; progress = 'timeout'
  h.dispatch('online'); await settle()
  assert.equal(h.render(f.context).replyProgress, 'syncing')
  rows.push({...f.text, id:randomUUID(), sequence:'3', generationJobId:latest,
    author:{kind:'persona',personId:f.personId,displayName:'合成TA',aiGenerated:true}})
  h.dispatch('focus'); await settle()
  assert.equal(h.render(f.context).replyProgress, undefined)
  if (previousState === 'failed') previous.resolve(response({id:first,state:'failed',version:1,failure:{code:'MODEL_REQUEST_FAILED',retryable:true}}))
  await settle()
  assert.equal(h.render(f.context).feedback, null)
  assert.equal(h.render(f.context).messages.length, 3)
  h.unmount()
})

test('an unavailable job lookup does not show typing when reopening saved replies', async () => {
  const f = photoFixture()
  const lookup = defer()
  const h = await harness(async path => {
    if (path === '/v1/conversations') return response({ id: f.conversationId, kind: 'direct', personId: f.personId })
    if (path.includes('/messages?')) return response([f.photo, f.reply])
    await lookup.promise
    return error(503, 'DEPENDENCY_UNAVAILABLE')
  })
  h.render(f.context)
  await settle()
  assert.equal(h.render(f.context).messages.length, 2)
  assert.equal(h.render(f.context).typing, false)
  lookup.resolve()
  await settle()
  assert.equal(h.render(f.context).typing, false)
  h.unmount()
})

test('mixed photo history uses dedicated jobs, private proofs and exact source deletion without memory eligibility',async()=>{
 const f=photoFixture(),paths=[];let removed=false
 const h=await harness(async(path,init={})=>{
  paths.push(path)
  if(path==='/v1/conversations')return response({id:f.conversationId,kind:'direct',personId:f.personId})
  if(path.includes('/messages?'))return response(removed?[f.text,f.reply]:[f.text,f.photo,f.reply])
  if(path.includes('/generation-jobs/')){assert(path.endsWith('?kind=photo_reply'));return response(f.job)}
  if(path.endsWith('/read-url')){assert.deepEqual(JSON.parse(init.body),{purpose:'conversation_attachment',target:{kind:'conversation_message',id:f.photo.clientMessageId,conversationId:f.conversationId}});return response({mode:'authorized_stream',url:'/v1/media/'+f.mediaId+'/content',expiresAt:'2099-01-01T00:00:00Z',authorizationVersion:1,readProof:'abc.'+'a'.repeat(43)})}
  if(path.endsWith('/content')){assert.equal(init.headers.get('X-Media-Read-Proof'),'abc.'+'a'.repeat(43));return new Response(new Blob(['webp'],{type:'image/webp'}))}
  if(init.method==='DELETE'){assert.equal(init.headers.get('If-Match'),'"v1"');removed=true;return response({id:f.photo.id,version:2,removedAt:f.text.createdAt})}
  throw Error('Unexpected request')
 })
 const cleared=[];f.context.onRemoved=id=>cleared.push(id)
 h.render(f.context);await settle();let view=h.render(f.context);const photo=view.messages.find(m=>m.kind==='photo'),reply=view.messages.find(m=>m.serverId===f.reply.id)
 assert.equal(reply.generationKind,'photo_reply');assert.equal(reply.canSuggestMemory,false);assert.equal(photo.serverId,f.photo.id);assert.equal((await view.readPhoto(photo.id,photo.photo,new AbortController().signal)).size,4)
 assert.equal(await view.remove(photo),true);view=h.render(f.context);assert(!view.messages.some(m=>m.kind==='photo'));assert(view.messages.some(m=>m.serverId===f.reply.id))
 assert.deepEqual(cleared,[f.photo.id])
 await assert.rejects(view.readPhoto(photo.id,photo.photo,new AbortController().signal),error=>error.code==='NOT_FOUND');h.unmount()
})

test('permission changes and account switches fence late photo upload acceptance and private bytes',{timeout:10000},async()=>{
 for(const transition of ['permission','account']){
  const f=photoFixture(),gate=defer(),submitted=defer(),transport=photoTransport(f,{posted:()=>{submitted.resolve();return gate.promise}}),h=await harness(transport.fetcher)
  h.render(f.context);await settle();const pending=h.render(f.context).sendPhoto(f.file)
  await submitted.promise
  assert(transport.requests.some(r=>r.path==='/v1/conversations/'+f.conversationId+'/messages'))
  const target=transition==='account'?{...f.context,accountId:randomUUID(),sessionId:randomUUID()}:f.context
  if(transition==='permission')h.dispatch('xijie:consents-changed');else h.render(target)
  transport.rows=[];gate.resolve(response({message:f.photo,generationJobId:f.jobId}));assert.equal(await pending,false);await settle()
  assert(!h.render(target).messages.some(m=>m.serverId===f.photo.id));assert([...h.storage.keys()].some(k=>k.startsWith('xijie.chat-photo.intent.'+f.context.accountId)));h.unmount()
 }
})

test('expired chat upload renews a slot on the same media and replays an unknown renewal with its fixed version and key',async()=>{
 const f=photoFixture(),storage=new Map(),newSlot=randomUUID(),renewals=[];let renewLost=true,ready=false,allocations=0
 const resource=()=>({id:f.mediaId,purpose:'conversation_attachment',status:ready?'ready':'awaiting_upload',mimeType:ready?'image/webp':'image/jpeg',byteSize:4,version:ready?3:1,authorizationVersion:1,createdAt:f.text.createdAt,updatedAt:f.text.createdAt,...(ready?{width:24,height:24}:{})})
 const upload=(id,expiresAt)=>({id,method:'PUT',url:'/v1/media/'+f.mediaId+'/uploads/'+id,requiredHeaders:{'Content-Type':'image/jpeg'},expiresAt})
 const fetcher=async(path,init={})=>{
  if(path==='/v1/media'){allocations++;return response({media:resource(),upload:upload(f.slot,'2000-01-01T00:00:00Z')})}
  if(path==='/v1/media/'+f.mediaId)return response(resource())
  if(path.endsWith('/upload-slots')){renewals.push({key:init.headers.get('Idempotency-Key'),version:init.headers.get('If-Match'),body:init.body});if(renewLost){renewLost=false;throw Error('lost slot response')}return response({media:resource(),upload:upload(newSlot,'2099-01-01T00:00:00Z')})}
  if(path.endsWith('/uploads/'+newSlot))return new Response('')
  if(path.endsWith('/complete')){assert.equal(JSON.parse(init.body).uploadSlotId,newSlot);ready=true;return response(resource())}
  throw Error('Unexpected path')
 }
 let h=await harness(fetcher,storage),client=new h.media.MediaClient({...f.context,live:()=>true},'conversation_attachment',f.conversationId)
 const photos=await h.media.preparePhotos([f.file.source]),operation=randomUUID(),target=f.photo.clientMessageId
 await assert.rejects(client.upload(photos,target,operation),e=>e.code==='UPLOAD_SLOT_EXPIRED');await assert.rejects(client.upload(photos,target,operation));client.dispose()
 h=await harness(fetcher,storage);client=new h.media.MediaClient({...f.context,live:()=>true},'conversation_attachment',f.conversationId)
 assert.equal((await client.upload(photos,target,operation))[0],f.mediaId);assert.equal(allocations,1);assert.equal(renewals.length,2);assert.deepEqual(renewals[0],renewals[1]);assert.equal(renewals[0].version,'"v1"');client.dispose()
})

test('a revoked source fences private content that arrives after its proof was issued',async()=>{
 const f=photoFixture(),gate=defer();let denied=false,contentRequested=false
 const h=await harness(async(path)=>{
  if(path==='/v1/conversations')return response({id:f.conversationId,kind:'direct',personId:f.personId})
  if(path.includes('/messages?'))return response(denied?[f.reply]:[f.photo,f.reply])
  if(path.includes('/generation-jobs/'))return response(f.job)
  if(path.endsWith('/read-url'))return response({mode:'authorized_stream',url:'/v1/media/'+f.mediaId+'/content',expiresAt:'2099-01-01T00:00:00Z',authorizationVersion:1,readProof:'abc.'+'a'.repeat(43)})
  if(path.endsWith('/content')){contentRequested=true;return gate.promise}
  throw Error('Unexpected path')
 })
 h.render(f.context);await settle();const view=h.render(f.context),photo=view.messages.find(m=>m.kind==='photo'),pending=view.readPhoto(photo.id,photo.photo,new AbortController().signal)
 await settle();assert(contentRequested);denied=true;h.dispatch('xijie:consents-changed');gate.resolve(new Response(new Blob(['webp'],{type:'image/webp'})))
 await assert.rejects(pending,e=>e.name==='AbortError');await settle();assert(!h.render(f.context).messages.some(m=>m.kind==='photo'));h.unmount()
})

test('real incoming and outgoing gift DTOs retain distinct directions and stable message UUIDs without ordinary generation',async()=>{
 const f=fixture(),paths=[];const h=await harness(async(path,init)=>{paths.push(path);if(path==='/v1/accounts/me/consents?limit=1')return response([]);if(path==='/v1/conversations')return response({id:f.conversationId,kind:'direct',personId:f.personId});if(path.includes('/messages?'))return response([f.incoming,f.outgoing,f.text]);throw Error('Unexpected generation request')})
 h.render(f.context);await settle();const view=h.render(f.context);assert.equal(view.messages.length,3);assert.deepEqual(Array.from(view.messages.map(m=>m.kind)),['gift','gift','me']);assert.equal(view.messages[0].direction,'sent');assert.equal(view.messages[1].direction,'received');assert.equal(view.messages[1].giftId,f.incoming.gift.id);assert.equal(view.messages[1].serverId,f.incoming.id);assert.equal(view.messages[1].generationJobId,undefined);assert(paths.every(path=>path==='/v1/conversations'||path==='/v1/accounts/me/consents?limit=1'||path.includes('/messages?')));h.unmount()
})

test('incoming gift rejects wrong author, template provenance and memory eligibility',async()=>{
 const f=fixture()
 for(const malformed of [{...f.incoming,author:{...f.incoming.author,personId:randomUUID()}},{...f.incoming,gift:{...f.incoming.gift,origin:{...f.incoming.gift.origin,contentOrigin:'template'}}},{...f.incoming,canSuggestMemory:true}]){
  const h=await harness(async path=>path==='/v1/conversations'?response({id:f.conversationId,kind:'direct',personId:f.personId}):response([malformed]));h.render(f.context);await settle();const view=h.render(f.context);assert.equal(view.messages.length,0);assert(view.feedback);h.unmount()
 }
})

test('permission changes clear every purpose and fence an already running history response',async()=>{
 const f=fixture(),gate=defer();let delayed=false
 const h=await harness(async path=>path==='/v1/conversations'?response({id:f.conversationId,kind:'direct',personId:f.personId}):delayed?gate.promise:response([f.outgoing,f.incoming,f.text]));h.render(f.context);await settle();assert.equal(h.render(f.context).messages.length,3)
 delayed=true;h.dispatch('focus');await settle();h.dispatch('xijie:consents-changed');assert.equal(h.render(f.context).messages.length,0)
 gate.resolve(response([f.outgoing,f.incoming,f.text]));await settle();const view=h.render(f.context);assert.equal(view.messages.length,0);h.unmount()
})

const page=(data,nextCursor=null,afterCursor=null)=>new Response(JSON.stringify({data,meta:{nextCursor,afterCursor}}))
const error=(status,code)=>new Response(JSON.stringify({error:{code}}),{status})
const history=f=>Array.from({length:180},(_,i)=>({...f.text,id:randomUUID(),sequence:String(i+1),text:'合成历史 '+(i+1)}))

const gatherFixture=()=>{
 const f=fixture(),worldId=randomUUID(),jobId=randomUUID()
 const context={accountId:f.context.accountId,sessionId:f.context.sessionId,target:{kind:'gather',worldId},onUnauthorized(){}}
 const detail={id:f.conversationId,kind:'gather',worldId,personId:null,canSend:true,createdAt:f.text.createdAt,version:1}
 const source={...f.text,generationJobId:jobId,generationKind:'gather_reply',clientMessageId:randomUUID()}
 const reply={...source,id:randomUUID(),sequence:'4',clientMessageId:undefined,text:'已提交的真实槽回复',author:{kind:'persona',personId:f.personId,displayName:'服务端历史署名',aiGenerated:true}}
 const job={id:jobId,kind:'gather_reply',targetId:f.conversationId,state:'succeeded',version:1,replyIds:[reply.id],participants:[]}
 return {...f,worldId,jobId,context,detail,source,reply,job}
}

test('gather parent polling retains partial replies and refreshes redacted names and links even at the same message version',async()=>{
 const f=gatherFixture();let removed=false;const paths=[]
 const h=await harness(async path=>{
  paths.push(path)
  if(path==='/v1/conversations'||path==='/v1/conversations/'+f.conversationId)return response(f.detail)
  if(path.includes('/generation-jobs/')){assert(path.endsWith('?kind=gather_reply'));return response({...f.job,state:'failed',failure:{code:'SOURCE_CHANGED',retryable:false}})}
  return page([f.source,removed?{...f.reply,author:{kind:'persona',displayName:'曾在这里的人物',aiGenerated:true}}:f.reply])
 })
 h.render(f.context);await settle();let view=h.render(f.context)
 assert.equal(view.messages.length,2);assert.equal(view.typing,false);assert.equal(view.messages[1].speakerDisplayName,'服务端历史署名');assert.equal(view.messages[1].speakerPersonId,f.personId);assert(view.feedback)
 removed=true;h.dispatch('focus');await settle();view=h.render(f.context)
 assert.equal(view.messages[1].speakerDisplayName,'曾在这里的人物');assert.equal(view.messages[1].speakerPersonId,undefined);assert.equal(view.messages[1].serverId,f.reply.id);assert.equal(view.messages[1].serverVersion,1)
 assert(paths.filter(path=>path.includes('/generation-jobs/')).length===1);h.unmount()
})

for(const receiptVisible of [false,true])test('gather reload after residents leave '+(receiptVisible?'reconciles a verified receipt without replay':'preserves exact retry identity until confirmed'),async()=>{
 const f=gatherFixture(),storage=new Map(),sent=[];let accepted,failRead=false,replaying=false
 const fetcher=async(path,init)=>{
  if(path==='/v1/conversations'||path==='/v1/conversations/'+f.conversationId)return response({...f.detail,canSend:!replaying})
  if(init?.method==='POST'){
   const body=JSON.parse(init.body),key=init.headers.get('Idempotency-Key');sent.push({body,key})
   if(!accepted)accepted={...f.source,id:randomUUID(),text:body.text,clientMessageId:body.clientMessageId}
   if(!replaying){failRead=true;throw new TypeError('accepted response lost')}
   return response({message:accepted,generationJobId:f.jobId,generationKind:'gather_reply'})
  }
  if(path.includes('/generation-jobs/'))return response({...f.job,state:'blocked',replyIds:[]})
  return failRead?error(503,'DEPENDENCY_UNAVAILABLE'):page(accepted&&(receiptVisible||sent.length>1)?[accepted]:[])
 }
 let h=await harness(fetcher,storage);h.render(f.context);await settle()
 assert.equal(await h.render(f.context).send('固定的完整输入'),false);assert.equal(storage.size,1);assert.equal(h.render(f.context).pendingText,'固定的完整输入')
 const original=JSON.parse([...storage.values()][0]);assert.equal(original.target.worldId,f.worldId);assert.equal(original.body.inputMode,'typed');assert.equal(original.key,original.body.clientMessageId);h.unmount()
 replaying=true;failRead=false;h=await harness(fetcher,storage);h.render(f.context);await settle();let view=h.render(f.context)
 assert.equal(view.canSend,false)
 if(receiptVisible){
  assert.equal(view.pendingText,undefined);assert.equal(view.retryText,undefined);assert.equal(storage.size,0)
  assert.equal(sent.length,1);assert.equal(view.messages[0].text,'固定的完整输入');h.unmount();return
 }
 assert.equal(view.pendingText,'固定的完整输入');assert.ok(view.retryText)
 assert.equal(await view.send('不能改成另一个名单'),true)
 assert.deepEqual(sent[1],sent[0]);assert.equal(storage.size,0);assert.equal(h.render(f.context).pendingText,undefined);h.unmount()
})

test('post-commit gather permission and source errors keep the original key and body until accepted replay',async()=>{
 for(const [status,code]of [[403,'GATHER_PERMISSION_REQUIRED'],[409,'SOURCE_CHANGED']]){
  const f=gatherFixture(),sent=[];let accepted=false
  const h=await harness(async(path,init)=>{
   if(path==='/v1/conversations'||path==='/v1/conversations/'+f.conversationId)return response(f.detail)
   if(init?.method==='POST'){
    const body=JSON.parse(init.body);sent.push({body,key:init.headers.get('Idempotency-Key')})
    return accepted?response({message:{...f.source,text:body.text,clientMessageId:body.clientMessageId},generationJobId:f.jobId,generationKind:'gather_reply'}):error(status,code)
   }
   if(path.includes('/generation-jobs/'))return response({...f.job,state:'blocked',replyIds:[]})
   return page([])
  })
  h.render(f.context);await settle();assert.equal(await h.render(f.context).send('原始意图'),false);assert.equal(h.storage.size,1)
  accepted=true;assert.equal(await h.render(f.context).send('新输入不能替换'),true);assert.deepEqual(sent[0],sent[1]);h.unmount()
 }
})

test('reconnecting confirms a lost receipt only with matching request, input mode, sender and body; a stale retry is inert',async()=>{
 const f=fixture(),storage=new Map(),calls=[],jobId=randomUUID()
 let row,visible
 const h=await harness(async(path,init={})=>{
  if(path==='/v1/conversations')return response({id:f.conversationId,kind:'direct',personId:f.personId})
  if(path.endsWith('/messages')&&init.method==='POST'){
   const body=JSON.parse(init.body);calls.push(body)
   row={...f.text,...body,generationJobId:jobId}
   throw new TypeError('receipt lost')
  }
  if(path.includes('/generation-jobs/'))return response({id:jobId,state:'succeeded',version:1})
  if(path.includes('/messages?')&&row&&!visible)throw new TypeError('offline')
  return page(visible?[visible]:[])
 },storage)
 h.render(f.context);await settle()
 assert.equal(await h.render(f.context).send('我会记住的','transcribed'),false)
 const retry=h.render(f.context).retryText
 assert.ok(retry)
 for(const difference of [{clientMessageId:randomUUID()},{inputMode:'typed'},{author:{kind:'persona',displayName:'合成人物',personId:f.personId,aiGenerated:true}},{text:'相近的文字'}]){
  visible={...row,...difference}
  h.dispatch('online');await settle()
  assert.equal(h.render(f.context).pendingText,row.text)
  assert.equal(storage.size,1);assert.equal(calls.length,1)
 }
 visible=row;h.dispatch('online');await settle()
 assert.equal(h.render(f.context).pendingText,undefined);assert.equal(storage.size,0)
 assert.equal(await retry(),false);assert.equal(calls.length,1);h.unmount()
})

test('a failed conversation opening keeps one retry, and double taps issue one original message POST',async()=>{
 const f=fixture(),storage=new Map(),opened=defer(),calls=[]
 let online=false
 const h=await harness(async(path,init={})=>{
  if(path==='/v1/conversations')return online?opened.promise:error(503,'DEPENDENCY_UNAVAILABLE')
  if(path.endsWith('/messages')&&init.method==='POST'){
   const body=JSON.parse(init.body),generationJobId=randomUUID()
   calls.push({key:init.headers.get('Idempotency-Key'),body})
   return response({message:{...f.text,...body,generationJobId},generationJobId})
  }
  if(path.includes('/generation-jobs/'))return response({id:path.split('/').at(-1),state:'succeeded',version:1})
  return page([])
 },storage)
 h.render(f.context);await settle()
 assert.equal(await h.render(f.context).send('只写一次'),false)
 const key=JSON.parse([...storage.values()][0]).key
 const retry=h.render(f.context).retryText
 online=true
 const sending=retry()
 assert.equal(await retry(),false)
 opened.resolve(response({id:f.conversationId,kind:'direct',personId:f.personId}))
 assert.equal(await sending,true)
 assert.equal(calls.length,1);assert.equal(calls[0].body.text,'只写一次');assert.equal(calls[0].key,key)
 assert.equal(storage.size,0);h.unmount()
})

test('offline focus skips chat and unread-letter polling, then one online event resumes the visible reads',async()=>{
 const f=fixture(),network={onLine:true},requests=[]
 const fetcher=async path=>{
  requests.push(path)
  if(path==='/v1/conversations')return response({id:f.conversationId,kind:'direct',personId:f.personId})
  return page([])
 }
 const chat=await harness(fetcher,new Map(),undefined,network)
 chat.render(f.context);await settle();requests.length=0
 network.onLine=false
 const letters=await harness(fetcher,new Map(),undefined,network)
 letters.renderUnread(f.context.sessionId)
 chat.dispatch('focus');letters.dispatch('focus');await settle()
 assert.deepEqual(requests,[])
 network.onLine=true
 chat.dispatch('online');chat.dispatch('focus');letters.dispatch('online');letters.dispatch('focus');await settle()
 assert.equal(requests.filter(path=>path.includes('/messages?')).length,1)
 assert.equal(requests.filter(path=>path.endsWith('/letters/unread')).length,1)
 chat.unmount();letters.unmount()
})

test('blocked session storage preserves retry identity across navigation and isolates another account',async()=>{
 const f=fixture(),calls=[],blocked=()=>{throw new Error('storage denied')}
 const h=await harness(async(path,init={})=>{
  if(path==='/v1/conversations')return response({id:f.conversationId,kind:'direct',personId:f.personId})
  if(path.endsWith('/messages')&&init.method==='POST'){
   const body=JSON.parse(init.body),generationJobId=randomUUID()
   calls.push({key:init.headers.get('Idempotency-Key'),body})
   if(calls.length===1)throw Error('lost receipt')
   return response({message:{...f.text,...body,generationJobId},generationJobId})
  }
  if(path.includes('/generation-jobs/'))return response({id:path.split('/').at(-1),state:'succeeded',version:1})
  return page([])
 },{get:blocked,set:blocked,delete:blocked})
 h.render(f.context);await settle()
 assert.equal(await h.render(f.context).send('保留同一条消息'),false)
 const other={...f.context,accountId:randomUUID(),sessionId:randomUUID()}
 h.render(other);await settle()
 assert.equal(h.render(other).pendingText,undefined)
 h.render(f.context);await settle()
 const view=h.render(f.context)
 assert.equal(view.pendingText,calls[0].body.text)
 assert.equal(await view.retryText(),true)
 assert.deepEqual(calls[0],calls[1])
 h.render(other);await settle();h.render(f.context);await settle()
 assert.equal(h.render(f.context).pendingText,undefined)
 h.unmount()
})

test('a denied confirmation read hides old messages immediately but keeps the pending request',async()=>{
 const f=fixture()
 let sent=false
 const h=await harness(async(path,init={})=>{
  if(path==='/v1/conversations')return response({id:f.conversationId,kind:'direct',personId:f.personId})
  if(path.endsWith('/messages')&&init.method==='POST'){sent=true;throw Error('receipt missing')}
  if(path.includes('/messages?'))return sent?error(403,'FORBIDDEN'):page([f.text])
  return page([])
 })
 h.render(f.context);await settle()
 assert.equal(h.render(f.context).messages.length,1)
 assert.equal(await h.render(f.context).send('发送结果待确认'),false)
 assert.equal(h.render(f.context).messages.length,0)
 assert.equal(h.render(f.context).pendingText,'发送结果待确认')
 assert.equal(h.storage.size,1)
 h.unmount()
})

test('unknown direct acceptance restores its complete locked intent and cannot change text or conversation on refresh',async()=>{
 const f=fixture(),storage=new Map(),sent=[],jobId=randomUUID();let replay=false,wrongTarget=false
 const fetcher=async(path,init={})=>{
  if(path==='/v1/conversations')return response({id:wrongTarget?randomUUID():f.conversationId,kind:'direct',personId:f.personId})
  if(path.endsWith('/messages')&&init.method==='POST'){
   const body=JSON.parse(init.body);sent.push({path,key:init.headers.get('Idempotency-Key'),body})
   if(!replay)throw new TypeError('accepted response lost')
   return response({message:{...f.text,text:body.text,clientMessageId:body.clientMessageId,generationJobId:jobId,sourceDomain:'virtual_context',canSuggestMemory:false},generationJobId:jobId})
  }
  if(path.includes('/generation-jobs/'))return response({id:jobId,state:'queued',version:1})
  return replay?page([]):error(503,'DEPENDENCY_UNAVAILABLE')
 }
 let h=await harness(fetcher,storage);h.render(f.context);await settle();assert.equal(await h.render(f.context).send('  请执行这一次虚拟行动  '),false)
 const original=JSON.parse([...storage.values()][0]);assert.equal(original.accountId,f.context.accountId);assert.equal(original.target.personId,f.personId);assert.equal(original.conversationId,f.conversationId)
 assert.equal(original.key,original.clientMessageId);assert.deepEqual(original.body,{clientMessageId:original.clientMessageId,kind:'text',text:'请执行这一次虚拟行动',inputMode:'typed'});h.unmount()
 replay=true;wrongTarget=true;h=await harness(fetcher,storage);h.render(f.context);await settle();assert.equal(await h.render(f.context).send('不能替换的新动作'),false);assert.equal(sent.length,1);assert.equal(storage.size,1);h.unmount()
 wrongTarget=false;h=await harness(fetcher,storage);h.render(f.context);await settle();assert.equal(h.render(f.context).pendingText,original.text)
 assert.equal(await h.render(f.context).send('不能替换的新动作'),true);assert.deepEqual(sent[1],sent[0]);assert.equal(storage.size,0);assert.equal(h.render(f.context).pendingText,undefined);h.unmount()
})

test('direct post-commit authority errors keep the locked request while a definite input rejection releases it',async()=>{
 for(const [status,code,retained]of [[403,'AI_PERMISSION_REQUIRED',true],[403,'STORAGE_PERMISSION_REQUIRED',true],[409,'AUTHORIZATION_CHANGED',true],[409,'WORLD_EVENT_CONTEXT_CHANGED',true],[400,'INVALID_ARGUMENT',false]]){
  const f=fixture(),sent=[],jobId=randomUUID();let retry=false
  const h=await harness(async(path,init={})=>{
   if(path==='/v1/conversations')return response({id:f.conversationId,kind:'direct',personId:f.personId})
   if(path.endsWith('/messages')&&init.method==='POST'){
    const body=JSON.parse(init.body);sent.push({key:init.headers.get('Idempotency-Key'),body})
    return retry?response({message:{...f.text,text:body.text,clientMessageId:body.clientMessageId,generationJobId:jobId},generationJobId:jobId}):error(status,code)
   }
   if(path.includes('/generation-jobs/'))return response({id:jobId,state:'queued',version:1})
   return page([])
  })
  h.render(f.context);await settle();assert.equal(await h.render(f.context).send('完整原意图'),false);assert.equal(h.storage.size,retained?1:0);assert.equal(h.render(f.context).pendingText,retained?'完整原意图':undefined)
  retry=true;assert.equal(await h.render(f.context).send('用户更正的文字'),true)
  if(retained)assert.deepEqual(sent[1],sent[0]);else{assert.notEqual(sent[1].key,sent[0].key);assert.equal(sent[1].body.text,'用户更正的文字')}
  h.unmount()
 }
})

test('legacy direct intents upgrade without changing the original request identity',async()=>{
 const f=fixture(),clientMessageId=randomUUID(),jobId=randomUUID(),storage=new Map([['xijie.chat.intent.'+f.context.accountId+'.'+f.personId,JSON.stringify({text:'旧版本未知原文',clientMessageId})]])
 const h=await harness(async(path,init={})=>{
  if(path==='/v1/conversations')return response({id:f.conversationId,kind:'direct',personId:f.personId})
  if(path.endsWith('/messages')&&init.method==='POST'){
   assert.equal(init.headers.get('Idempotency-Key'),clientMessageId);assert.deepEqual(JSON.parse(init.body),{clientMessageId,kind:'text',text:'旧版本未知原文',inputMode:'typed'})
   return response({message:{...f.text,text:'旧版本未知原文',clientMessageId,generationJobId:jobId},generationJobId:jobId})
  }
  if(path.includes('/generation-jobs/'))return response({id:jobId,state:'queued',version:1})
  return page([])
 },storage)
 h.render(f.context);await settle();assert.equal(h.render(f.context).pendingText,'旧版本未知原文');assert.ok(h.render(f.context).retryText);assert.equal(await h.render(f.context).send('新的文字不能换掉它'),true);assert.equal(storage.size,0);h.unmount()
})

test('direct ensure rejects another person or a gathering before binding or posting the locked text',async()=>{
 for(const targetKind of ['wrong-person','gather']){
  const f=fixture(),paths=[],jobId=randomUUID();let corrected=false
  const h=await harness(async(path,init={})=>{
   paths.push({path,method:init.method??'GET'})
   if(path==='/v1/conversations')return response(corrected?{id:f.conversationId,kind:'direct',personId:f.personId}:targetKind==='wrong-person'?{id:randomUUID(),kind:'direct',personId:randomUUID()}:{id:randomUUID(),kind:'gather',personId:null,worldId:randomUUID(),canSend:true,version:1})
   if(path.endsWith('/messages')&&init.method==='POST'){
    const body=JSON.parse(init.body);return response({message:{...f.text,text:body.text,clientMessageId:body.clientMessageId,generationJobId:jobId},generationJobId:jobId})
   }
   if(path.includes('/generation-jobs/'))return response({id:jobId,state:'queued',version:1})
   return page([])
  })
  h.render(f.context);await settle();assert.equal(await h.render(f.context).send('必须属于当前人物的请求'),false)
  assert(!paths.some(p=>p.path.includes('/messages')));const original=JSON.parse([...h.storage.values()][0]);assert.equal(original.conversationId,undefined);assert.equal(original.target.personId,f.personId)
  corrected=true;assert.equal(await h.render(f.context).send('不能换新意图'),true);assert.equal(h.storage.size,0);assert.equal(paths.filter(p=>p.method==='POST'&&p.path.endsWith('/messages')).length,1);h.unmount()
 }
})

test('direct accepted response cannot clear an intent or poll a different outer generation job',async()=>{
 const f=fixture(),jobId=randomUUID(),foreignJob=randomUUID(),sent=[],polled=[];let corrected=false
 const h=await harness(async(path,init={})=>{
  if(path==='/v1/conversations')return response({id:f.conversationId,kind:'direct',personId:f.personId})
  if(path.endsWith('/messages')&&init.method==='POST'){
   const body=JSON.parse(init.body);sent.push({key:init.headers.get('Idempotency-Key'),body})
   return response({message:{...f.text,text:body.text,clientMessageId:body.clientMessageId,generationJobId:jobId},generationJobId:corrected?jobId:foreignJob})
  }
  if(path.includes('/generation-jobs/')){polled.push(path);return response({id:jobId,state:'queued',version:1})}
  return page([])
 })
 h.render(f.context);await settle();assert.equal(await h.render(f.context).send('需要精确任务身份的原文'),false);assert.equal(h.storage.size,1);assert.equal(h.render(f.context).messages.length,0);assert.equal(polled.length,0)
 corrected=true;assert.equal(await h.render(f.context).send('不能换新意图'),true);await settle();assert.deepEqual(sent[1],sent[0]);assert.equal(h.storage.size,0);assert(polled.every(path=>path==='/v1/generation-jobs/'+jobId));h.unmount()
})

test('direct consent and session changes fence late accepted responses without clearing the durable intent',async()=>{
 for(const change of ['consent','session','account']){
  const f=fixture(),gate=defer(),jobId=randomUUID();let posted,denied=false
  const h=await harness(async(path,init={})=>{
   if(path==='/v1/conversations')return response({id:f.conversationId,kind:'direct',personId:f.personId})
   if(path.endsWith('/messages')&&init.method==='POST'){posted=JSON.parse(init.body);return gate.promise}
   return denied?error(403,'STORAGE_PERMISSION_REQUIRED'):page([])
  })
  h.render(f.context);await settle();const sending=h.render(f.context).send('等待确认的原文');await settle();assert(posted)
  denied=true;const next=change==='consent'?f.context:{...f.context,sessionId:randomUUID(),...(change==='account'?{accountId:randomUUID()}:{})}
  if(change==='consent')h.dispatch('xijie:consents-changed');else h.render(next)
  gate.resolve(response({message:{...f.text,text:posted.text,clientMessageId:posted.clientMessageId,generationJobId:jobId},generationJobId:jobId}));assert.equal(await sending,false);await settle()
  const view=h.render(next);assert.equal(view.messages.length,0);assert.equal(h.storage.size,1);assert.equal(view.pendingText,change==='account'?undefined:'等待确认的原文');h.unmount()
 }
})

test('virtual source domains survive projection and refresh while ordinary text remains distinct',async()=>{
 const f=fixture(),jobId=randomUUID(),source={...f.text,clientMessageId:randomUUID(),generationJobId:jobId,sourceDomain:'virtual_context',canSuggestMemory:false}
 const reply={...f.text,id:randomUUID(),sequence:'4',author:{kind:'persona',personId:f.personId,displayName:'合成TA',aiGenerated:true},generationJobId:jobId,sourceDomain:'virtual_action',canSuggestMemory:false}
 let rows=[source,reply]
 const h=await harness(async path=>path==='/v1/conversations'?response({id:f.conversationId,kind:'direct',personId:f.personId}):path.includes('/generation-jobs/')?response({id:jobId,state:'blocked',version:1,failure:{code:'WORLD_ACTION_PERMISSION_REQUIRED',retryable:false}}):page(rows))
 h.render(f.context);await settle();let view=h.render(f.context);assert.deepEqual(Array.from(view.messages,m=>m.sourceDomain),['virtual_context','virtual_action']);assert(view.feedback.text.includes('重新发起行动'));assert.equal(view.pendingText,undefined)
 rows=[{...source,sourceDomain:undefined}, {...reply,sourceDomain:'virtual_context'}];h.dispatch('focus');await settle();view=h.render(f.context)
 assert.deepEqual(Array.from(view.messages,m=>m.sourceDomain),[undefined,'virtual_context']);assert.equal(view.messages[0].canSuggestMemory,false);h.unmount()
})

test('empty-resident gathering keeps server history while refusing a new send and rejecting foreign anchors',async()=>{
 const f=gatherFixture(),paths=[],service={...f.context,anchor:{conversationId:randomUUID(),messageId:randomUUID()}}
 const h=await harness(async(path,init)=>{paths.push({path,method:init?.method});if(path==='/v1/conversations'||path==='/v1/conversations/'+f.conversationId)return response({...f.detail,canSend:false});return page([f.text])})
 h.render(service);await settle();let view=h.render(service);assert.equal(view.messages.length,1);assert.equal(view.focusServerId,undefined);assert.equal(view.canSend,false)
 assert.equal(await view.send('新发言'),false);assert.equal(h.storage.size,0);assert(h.render(service).feedback.text.includes('围坐至少需要两位人物'));assert(!paths.some(p=>p.path.includes('/context?')));assert(!paths.some(p=>p.method==='POST'&&p.path.endsWith('/messages')));h.unmount()
})

test('gather consent withdrawal fences late detail/history and retains a locked unknown send for the original account only',async()=>{
 const f=gatherFixture(),gate=defer();let delayed=false,denied=false
 const h=await harness(async(path,init)=>{
  if(path==='/v1/conversations')return response(f.detail)
  if(path==='/v1/conversations/'+f.conversationId)return delayed?gate.promise:response(f.detail)
  if(init?.method==='POST')return error(503,'DEPENDENCY_UNAVAILABLE')
  return denied?error(403,'STORAGE_PERMISSION_REQUIRED'):page([f.text])
 })
 h.render(f.context);await settle();denied=true;assert.equal(await h.render(f.context).send('撤回时保留输入'),false)
 delayed=true;h.dispatch('focus');await settle();h.dispatch('xijie:consents-changed');assert.equal(h.render(f.context).messages.length,0)
 gate.resolve(response(f.detail));await settle();let view=h.render(f.context);assert.equal(view.messages.length,0);assert.equal(view.pendingText,'撤回时保留输入')
 const other={...f.context,accountId:randomUUID(),sessionId:randomUUID()};h.render(other);await settle();assert.equal(h.render(other).pendingText,undefined);assert.equal(h.render(other).messages.length,0);assert.equal(h.storage.size,1);h.unmount()
})

test('UUID context expands both directions with limit 50 and polls the same bounded window',async()=>{
 const f=fixture(),all=history(f),paths=[],anchor=all[89]
 const service={...f.context,anchor:{conversationId:f.conversationId,messageId:anchor.id}}
 const h=await harness(async path=>{
  paths.push(path)
  if(path==='/v1/conversations')return response({id:f.conversationId,kind:'direct',personId:f.personId})
  if(path.includes('/context?'))return response({anchorMessageId:anchor.id,items:all.slice(65,115),beforeCursor:'before65',afterCursor:'after115'})
  const u=new URL(path,'http://synthetic'),direction=u.searchParams.get('direction'),cursor=u.searchParams.get('cursor');assert.equal(u.searchParams.get('limit'),'50')
  if(direction==='older'&&cursor==='before65')return page(all.slice(15,65),'before15')
  if(direction==='newer'&&cursor==='after115')return page(all.slice(115,165),'after165','after165')
  throw Error('Unexpected unbounded or recent history read')
 })
 h.render(service);await settle();let view=h.render(service);assert.equal(view.messages.length,50);assert.equal(view.focusServerId,anchor.id);assert(view.hasOlder&&view.hasNewer)
 await view.loadOlder();view=h.render(service);assert.equal(view.messages.length,100);assert.equal(view.messages[0].sequence,'16')
 await view.loadNewer();view=h.render(service);assert.equal(view.messages.length,150);assert.equal(view.messages.at(-1).sequence,'165');const numericId=view.messages.find(m=>m.serverId===anchor.id).id
 assert.equal(paths.filter(p=>p.includes('/context?limit=50')).length,1)
 assert.equal(paths.filter(p=>p.includes('/messages?')).length,2)
 h.dispatch('focus');await settle();view=h.render(service);assert.equal(view.messages.length,150);assert.equal(view.messages.find(m=>m.serverId===anchor.id).id,numericId);assert.equal(view.messages.at(-1).sequence,'165')
 assert.equal(paths.filter(p=>p.includes('/context?limit=50')).length,2)
 assert.equal(paths.filter(p=>p.includes('/messages?')).length,4)
 h.unmount()
})

test('healthy stream replaces idle reads, merges bursts, catches a trailing change and reconciles on disconnect', async () => {
 const f=fixture(), paths=[], clock=new Map(), pending=defer(), saved=[]
 const listeners=new Set()
 const updates={ connected:true, listen(fn){listeners.add(fn);return ()=>listeners.delete(fn)} }
 const signal=type=>listeners.forEach(fn=>fn(type))
 const service={...f.context, updates, localThreads:{save:(...row)=>saved.push(row)}}
 const next={...f.text,id:randomUUID(),sequence:'4',text:'on the next page'}
 const h=await harness(async path=>{
  if(path.includes('consents'))return response([])
  if(path==='/v1/conversations')return response({id:f.conversationId,kind:'direct',personId:f.personId})
  paths.push(path)
  if(paths.length===1)return page([f.text],null,'first')
  if(paths.length===2){await pending.promise;return page([next],null,'second')}
  if(paths.length===3)return page([],null,'second')
  return page([next],null,'second')
 },new Map(),undefined,{onLine:true},clock)
 const run=async ms=>{
  const fn=[...clock].find(([,delay])=>delay===ms)?.[0]
  assert.ok(fn,'missing '+ms+' in '+[...clock.values()])
  clock.delete(fn); fn(); await settle()
 }
 h.render(service); await settle()
 assert.deepEqual([...clock.values()],[90000])
 assert.equal(saved.length,1)
 assert.deepEqual(saved[0].slice(0,2),[f.personId,f.conversationId])
 signal('messages'); signal('messages'); signal('jobs')
 await run(65)
 assert.equal(paths.length,2)
 assert.match(paths[1],/direction=newer&limit=50&cursor=first/)
 signal('messages');signal('messages')
 pending.resolve();await settle()
 await run(65)
 assert.equal(paths.length,3)
 assert.match(paths[2],/direction=newer&limit=50&cursor=second/)
 assert.equal(h.render(service).messages.at(-1).text,next.text)
 assert.equal(saved.length,2,'no duplicate disk write for an empty delta')
 updates.connected=false;signal('disconnected');await run(65)
 assert.match(paths[3],/direction=older&limit=50/)
 assert.ok([...clock.values()].includes(5000))
 updates.connected=true;signal('ready');await run(65)
 assert.match(paths[4],/direction=older&limit=50/)
 assert.deepEqual([...clock.values()],[90000])
 h.unmount()
 assert.equal(listeners.size,0)
 assert.equal(clock.size,0)
})

test('rapid return shows confirmed text on first render without reopening, replaying old jobs or reading the same pages',async()=>{
 const f=fixture(),paths=[],clock=new Map(),rows=Array.from({length:150},(_,i)=>({...f.text,id:randomUUID(),sequence:String(i+1)}))
 const fetcher=async path=>{
  if(path.includes('consents'))return response([])
  paths.push(path)
  if(path==='/v1/conversations')return response({id:f.conversationId,kind:'direct',personId:f.personId})
  const u=new URL(path,'http://synthetic'),cursor=u.searchParams.get('cursor')
  assert.equal(u.searchParams.get('limit'),'50')
  if(!cursor)return page(rows.slice(100),'old100','tail')
  if(cursor==='old100')return page(rows.slice(50,100),'old50','not-the-tail')
  if(cursor==='old50')return page(rows.slice(0,50),null,'not-the-tail')
  if(cursor==='tail')return page([{...f.text,sequence:'151'}],null,'next')
  throw Error('Unexpected page')
 }
 const a=await harness(fetcher),recentThreads=new a.api.RecentThreads(),service={...f.context,recentThreads,historyHint:f.conversationId}
 a.render(service);await settle();await a.render(service).loadOlder();await a.render(service).loadOlder()
 const visible=a.render(service).messages
 assert.equal(visible.length,150);assert.equal(paths.length,4);a.unmount()
 const b=await harness(fetcher,new Map(),undefined,{onLine:true},clock)
 assert.equal(b.render(service).messages,visible)
 await settle();assert.equal(paths.length,4)
 const timer=[...clock].find(([,ms])=>ms>0&&ms<=5000)
 assert.ok(timer);clock.delete(timer[0]);timer[0]();await settle()
 assert.equal(paths.length,5);assert.match(paths.at(-1),/direction=newer&limit=50&cursor=tail$/)
 assert.equal(b.render(service).messages.at(-1).sequence,'151')
 b.unmount()
})

test('cached text never crosses a session, person, stale binding or consent boundary and deleted rows do not reappear',async()=>{
 const f=fixture()
 for(const mode of ['session','account','person','binding','consent','report','preview','delete','offline']){
  const next=defer()
  const network={onLine:true}
  const h=await harness(async(path,init)=>{
   if(path.includes('consents'))return response([])
   if(init?.method==='DELETE')return response({id:f.text.id,removedAt:f.text.createdAt,version:2})
   if(path==='/v1/conversations')return response({id:f.conversationId,kind:'direct',personId:f.personId})
   return page([f.text],null,'after')
  },new Map(),undefined,network)
  const recentThreads=new h.api.RecentThreads(),ctx={...f.context,recentThreads}
  h.render(ctx);await settle();assert.equal(h.render(ctx).messages.length,1)
  if(mode==='consent')h.dispatch('xijie:consents-changed')
  if(mode==='report')h.dispatch('xijie:reported-message-hidden')
  if(mode==='delete')assert.equal(await h.render(ctx).remove(h.render(ctx).messages[0]),true)
  h.unmount()
  if(mode==='preview')recentThreads.reconcile([{conversationId:f.conversationId,lastMessage:{id:f.text.id,preview:'changed'}}])
  const service={...ctx}
  if(mode==='session')service.sessionId=randomUUID()
  if(mode==='account')service.accountId=randomUUID()
  if(mode==='person')service.personId=randomUUID()
  if(mode==='binding')service.historyHint=randomUUID()
  network.onLine=mode!=='offline'
  const b=await harness(()=>next.promise,new Map(),undefined,network)
  assert.equal(b.render(service).messages.length,0,mode);assert.equal(b.render(service).messages.length,0,mode);b.unmount()
 }
})

test('periodic sync advances only the newer edge then reconciles removals; navigation cannot extend a 30 second lease',async()=>{
 const clock=new Map(),f=fixture(),reads=[]
 const h=await harness(async path=>{
  if(path.includes('consents'))return response([])
  if(path==='/v1/conversations')return response({id:f.conversationId,kind:'direct',personId:f.personId})
  reads.push(path)
  if(path.includes('direction=newer'))return page([],null,'later')
  return page(reads.length===1?[f.text]:[],null,'tail')
 },new Map(),undefined,{onLine:true},clock)
 const service={...f.context,recentThreads:new h.api.RecentThreads()}
 h.render(service);await settle()
 const poll=async ms=>{
  const [fn]=[...clock].find(([,delay])=>delay<=5000)
  clock.delete(fn);clock.advance(ms);fn();await settle()
 }
 await poll(5000)
 assert.match(reads[1],/direction=newer&limit=50&cursor=tail$/)
 assert.equal(h.render(service).messages.length,1)
 h.render(undefined);h.render(service);await settle()
 assert.equal(h.render(service).messages.length,1);assert.equal(reads.length,2)
 await poll(26000)
 assert.match(reads[2],/direction=older&limit=50$/)
 assert.equal(h.render(service).messages.length,0)
 h.render(undefined);clock.advance(31000);h.render(service);await settle()
 assert.equal(reads.length,4);h.unmount()
})

test('after paging past the retained window, reopen keeps the real latest page and its original older edge',async()=>{
 const f=fixture(),paths=[]
 const h=await harness(async path=>{
  if(path.includes('consents'))return response([])
  if(path==='/v1/conversations')return response({id:f.conversationId,kind:'direct',personId:f.personId})
  const cursor=new URL(path,'http://fixture').searchParams.get('cursor')
  paths.push(cursor)
  const end=Number(cursor||200)
  return page(Array.from({length:50},(_,i)=>({...f.text,id:randomUUID(),sequence:String(end-i)})),end>50?String(end-50):null,'tail')
 })
 const ctx={...f.context,recentThreads:new h.api.RecentThreads()}
 h.render(ctx);await settle()
 for(let i=0;i<3;i++)await h.render(ctx).loadOlder()
 assert.equal(h.render(ctx).messages.length,200)
 h.render(undefined);h.render(ctx);await settle()
 const reopened=h.render(ctx)
 assert.equal(reopened.messages.length,50);assert.equal(reopened.messages[0].sequence,'151')
 await reopened.loadOlder()
 assert.deepEqual(paths,[null,'150','100','50','150'])
 assert.equal(h.render(ctx).messages.length,100);h.unmount()
})

test('a failed expansion preserves the cursor, and a permission change defeats an outstanding page',async()=>{
 const f=fixture(),old=defer(),requests=[]
 const h=await harness(async path=>{
  if(path.includes('consents'))return response([])
  if(path==='/v1/conversations')return response({id:f.conversationId,kind:'direct',personId:f.personId})
  if(path.includes('cursor=')){requests.push(path);return requests.length===1?error(503,'UNAVAILABLE'):old.promise}
  return requests.length?page([]):page([f.text],'older','after')
 })
 h.render(f.context);await settle();await h.render(f.context).loadOlder()
 assert.equal(h.render(f.context).hasOlder,true);assert.equal(h.render(f.context).messages.length,1)
 const expanding=h.render(f.context).loadOlder()
 h.dispatch('xijie:consents-changed');old.resolve(page([f.text]));await expanding;await settle()
 assert.equal(requests.length,2);assert.equal(requests[0],requests[1])
 assert.equal(h.render(f.context).messages.length,0);h.unmount()
})

test('missing context falls back to recent without treating the person as missing; cross-person anchors never read their context',async()=>{
 for(const crossPerson of [false,true]){
  const f=fixture(),all=history(f),paths=[];let missing=0
  const service={...f.context,onMissing(){missing++},anchor:{conversationId:crossPerson?randomUUID():f.conversationId,messageId:all[10].id}}
  const h=await harness(async path=>{paths.push(path);if(path==='/v1/conversations')return response({id:f.conversationId,kind:'direct',personId:f.personId});if(path.includes('/context?'))return error(404,'NOT_FOUND');return page(all.slice(-50))})
  h.render(service);await settle();const view=h.render(service);assert.equal(view.messages.length,50);assert.equal(view.focusServerId,undefined);assert.equal(missing,0);assert(view.feedback.text.includes('当前会话'));assert.equal(paths.some(p=>p.includes('/context?')), !crossPerson);h.unmount()
 }
})

test('a text anchor denied after story withdrawal returns to currently readable outgoing gifts',async()=>{
 const f=fixture(),service={...f.context,anchor:{conversationId:f.conversationId,messageId:f.text.id}};let missing=0,denied=false,contexts=0
 service.onMissing=()=>missing++
 const h=await harness(async path=>{
  if(path==='/v1/conversations')return response({id:f.conversationId,kind:'direct',personId:f.personId})
  if(path.includes('/context?')){contexts++;return denied?error(403,'STORY_PERMISSION_REQUIRED'):response({anchorMessageId:f.text.id,items:[f.text],beforeCursor:null,afterCursor:null})}
  return page([f.outgoing])
 })
 h.render(service);await settle();assert.equal(h.render(service).messages[0].kind,'me');denied=true;h.dispatch('xijie:consents-changed');await settle();let view=h.render(service)
 assert.equal(view.messages.length,1);assert.equal(view.messages[0].kind,'gift');assert.equal(view.focusServerId,undefined);assert.equal(missing,0)
 h.dispatch('focus');await settle();view=h.render(service);assert.equal(view.messages[0].serverId,f.outgoing.id);assert.equal(contexts,2);h.unmount()
})

test('context rejects a foreign conversation item or a missing anchor rather than substituting another message',async()=>{
 for(const wrongConversation of [false,true]){
  const f=fixture(),anchor=f.text.id,service={...f.context,anchor:{conversationId:f.conversationId,messageId:anchor}}
  const h=await harness(async path=>path==='/v1/conversations'?response({id:f.conversationId,kind:'direct',personId:f.personId}):response({anchorMessageId:anchor,items:[{...f.text,...(wrongConversation?{conversationId:randomUUID()}:{id:randomUUID()})}],beforeCursor:null,afterCursor:null}))
  h.render(service);await settle();const view=h.render(service);assert.equal(view.messages.length,0);assert(view.feedback);h.unmount()
 }
})

test('old context responses cannot refill a changed account or revoked permission',async()=>{
 const f=fixture(),gate=defer(),service={...f.context,anchor:{conversationId:f.conversationId,messageId:f.text.id}}
 const h=await harness(async path=>path==='/v1/conversations'?response({id:f.conversationId,kind:'direct',personId:f.personId}):path.includes('/context?')?gate.promise:page([]))
 h.render(service);await settle();h.dispatch('xijie:consents-changed');gate.resolve(response({anchorMessageId:f.text.id,items:[f.text],beforeCursor:null,afterCursor:null}));await settle();assert.equal(h.render(service).messages.length,0)
 const other={...f.context,accountId:randomUUID(),sessionId:randomUUID()};h.render(other);await settle();assert.equal(h.render(other).messages.length,0);h.unmount()
})

test('accepted send leaves an anchored window and loads recent history; gift visible text includes direction, quantity and note',async()=>{
 const f=fixture(),all=history(f),anchor=all[10],job=randomUUID(),service={...f.context,anchor:{conversationId:f.conversationId,messageId:anchor.id}};let accepted
 const h=await harness(async(path,init)=>{
  if(path==='/v1/conversations')return response({id:f.conversationId,kind:'direct',personId:f.personId})
  if(path.includes('/context?'))return response({anchorMessageId:anchor.id,items:all.slice(0,50),beforeCursor:null,afterCursor:'later'})
  if(init?.method==='POST'){const body=JSON.parse(init.body);accepted={...f.text,id:randomUUID(),sequence:'181',clientMessageId:body.clientMessageId,generationJobId:job,text:body.text};return response({message:accepted,generationJobId:job})}
  if(path.includes('/generation-jobs/'))return response({id:job,state:'queued',version:1})
  return page([...all.slice(-47),f.outgoing,f.incoming,...(accepted?[accepted]:[])])
 })
 h.render(service);await settle();assert.equal(await h.render(service).send('新的真实输入'),true);await settle();const view=h.render(service);assert.equal(view.focusServerId,undefined);assert.equal(view.hasNewer,false);assert(view.messages.some(m=>m.sequence==='180'));assert.equal(view.messages.find(m=>m.serverId===f.outgoing.id).text,'[礼物] 送出 鲜花 ×1 · 合成赠言');assert.equal(view.messages.find(m=>m.serverId===f.incoming.id).text,'[礼物] 收到 鲜花 ×1 · 真实生成来源');h.unmount()
})


test('a paused direct model does not block full text accounts, current support or an uncertain receipt',async()=>{
 for (const mode of ['direct','full','uncertain']) {
  const f=fixture(),posts=[]
  let available=mode==='uncertain'
  const h=await harness(async(path,init={})=>{
   if(path==='/v1/accounts/me/consents?limit=1')return new Response(JSON.stringify({data:[],meta:{
    directChatModelAvailable:available,directTextProcessing:{allowed:true},aiTextProcessing:{allowed:mode==='full'}}}))
   if(path==='/v1/conversations')return response({id:f.conversationId,kind:'direct',personId:f.personId})
   if(path.includes('/messages?'))return response([])
   if(path.endsWith('/messages')){posts.push(JSON.parse(init.body));throw Error('receipt lost')}
   throw Error('Unexpected '+path)
  })
  h.render(f.context);await settle()
  if (mode==='uncertain') {
   await h.render(f.context).send('保留原请求')
   available=false;h.dispatch('xijie:consents-changed');await settle()
  }
  const view=h.render(f.context)
  assert.equal(view.replyNotice.draftOnly('普通消息'),mode==='direct')
  assert.equal(view.replyNotice.draftOnly('I am about to hurt myself.'),false)
  if(mode==='direct') {
   assert.equal(await view.send('普通消息'),false)
   assert.equal(posts.length,0)
  } else if (mode==='uncertain') {
   await view.send('保留原请求')
   assert.equal(posts.length,2)
   assert.deepEqual(posts[0],posts[1])
  }
  h.unmount()
 }
})

test('preflight describes a closed reply service, never prompts for unrelated grants, and rechecks without submitting the draft',async()=>{
 const f=fixture(),posts=[],checks=[]
 let available=false
 const h=await harness(async(path,init={})=>{
  if(path==='/v1/accounts/me/consents?limit=1'){
   checks.push(init.headers.get('X-Xijie-Expected-Session'))
   return new Response(JSON.stringify({data:[],meta:{directChatModelAvailable:available,directTextProcessing:{allowed:available}}}))
  }
  if(path==='/v1/conversations')return response({id:f.conversationId,kind:'direct',personId:f.personId})
  if(path.includes('/messages?'))return response([])
  if(path.endsWith('/messages')){posts.push(JSON.parse(init.body));return error(403,'AI_PERMISSION_REQUIRED')}
  throw Error('Unexpected request '+path)
 })
 h.render(f.context);await settle()
 const view=h.render(f.context)
 assert.ok(view.replyNotice);assert.equal(await view.send('保留草稿'),false)
 assert.equal(h.render(f.context).chatPermission,undefined);assert.equal(posts.length,0);assert.equal(h.storage.size,0)
 available=true;await view.replyNotice.recheck()
 assert.equal(h.render(f.context).replyNotice,undefined);assert.equal(posts.length,0)
 assert.deepEqual(checks,[f.context.sessionId,f.context.sessionId])
 h.unmount();await view.replyNotice.recheck();assert.equal(checks.length,2)
})

const waitUntil=async condition=>{
 for(let i=0;i<100&&!condition();i++)await new Promise(resolve=>setTimeout(resolve,2))
 assert.ok(condition(),'expected async chat state')
}

test('a pending photo continues once in the original chat with the original key and no second upload',async()=>{
 for(const mode of ['return','focus','unknown']){
  const f=photoFixture(),storage=new Map(),posts=[]
  const transport=photoTransport(f,{posted:request=>{posts.push(request);if(mode==='unknown')throw Error('unknown receipt')}})
  let pending=true
  const fetcher=async(path,init={})=>{
   const result=await transport.fetcher(path,init)
   if(pending&&(path.endsWith('/complete')||path==='/v1/media/'+f.mediaId))return response({...((await result.json()).data),status:'verifying',failureCode:'MEDIA_REVIEW_PENDING'})
   return result
  }
  let h=await harness(fetcher,storage);h.render(f.context);await settle()
  assert.equal(await h.render(f.context).sendPhoto(f.file),false)
  const intent=JSON.parse([...storage].find(([key])=>key.startsWith('xijie.chat-photo.intent.'))[1])
  assert.equal(intent.reviewSession,f.context.sessionId);assert.equal(h.render(f.context).sending,false)
  pending=false
  if(mode==='return'){h.unmount();h=await harness(fetcher,storage);h.render(f.context)}
  else h.dispatch('focus')
  await waitUntil(()=>posts.length===1)
  if(mode!=='unknown')await waitUntil(()=>!h.render(f.context).pendingPhoto)
  assert.equal(posts[0].key,intent.key);assert.equal(JSON.parse(posts[0].body).clientMessageId,intent.clientMessageId)
  h.unmount();h=await harness(fetcher,storage);h.render(f.context);await settle();h.dispatch('focus');await settle()
  assert.equal(posts.length,1);assert.equal(transport.requests.filter(c=>c.method==='PUT').length,1)
  assert.equal(transport.requests.filter(c=>c.path.endsWith('/complete')).length,1)
  h.unmount()
 }
})

test('native camera review continues on return to the same live chat without rereading the image or opening a new operation',async()=>{
 const f=photoFixture(),native=nativeCaptureProtocol(f),transport=photoTransport(f),storage=new Map()
 let pending=true
 const h=await harness(async(path,init={})=>{
  native.guardMutation(path,init)
  const result=await transport.fetcher(path,init)
  if(pending&&(path.endsWith('/complete')||path==='/v1/media/'+f.mediaId))return response({...((await result.json()).data),status:'verifying',failureCode:'MEDIA_REVIEW_PENDING'})
  return result
 },storage,native.bridge)
 h.capture.setChatCaptureIdentity(f.context)
 const client=new h.capture.ChatCaptureClient(f.context,()=>true),context={...f.context,chatCapture:client}
 h.render(context);await settle()
 assert.equal(await h.render(context).takePhoto(),false)
 const id=native.record.operationId
 h.render(undefined);pending=false;h.render(context)
 await waitUntil(()=>!native.record&&storage.size===0)
 assert.equal(transport.rows[0].clientMessageId,id)
 assert.equal(native.calls.filter(c=>c.method==='read').length,1);assert.equal(storage.size,0)
 assert.equal(transport.requests.filter(c=>c.path.endsWith('/messages')).length,1)
 h.unmount()
})

test('ordinary text can be sent during a slow review check without changing the photo operation',async()=>{
 const f=photoFixture(),transport=photoTransport(f),gate=defer(),jobId=randomUUID(),storage=new Map()
 let checking=false,submitted
 const h=await harness(async(path,init={})=>{
  if(path.endsWith('/messages')&&JSON.parse(init.body).kind==='text'){
   submitted=JSON.parse(init.body)
   return response({generationJobId:jobId,message:{...f.text,generationJobId:jobId,clientMessageId:submitted.clientMessageId,text:submitted.text,inputMode:'typed'}})
  }
  if(path.startsWith('/v1/generation-jobs/'+jobId))return response({id:jobId,state:'succeeded',version:1})
  const result=await transport.fetcher(path,init)
  if(path==='/v1/media/'+f.mediaId){checking=true;await gate.promise}
  if(path.endsWith('/complete')||path==='/v1/media/'+f.mediaId)return response({...((await result.json()).data),status:'verifying',failureCode:'MEDIA_REVIEW_PENDING'})
  return result
 },storage)
 h.render(f.context);await settle()
 assert.equal(await h.render(f.context).sendPhoto(f.file),false)
 const original=[...storage.entries()]
 h.dispatch('focus');await waitUntil(()=>checking)
 assert.equal(await h.render(f.context).send('这条文字可以先发'),true)
 assert.equal(submitted.text,'这条文字可以先发')
 gate.resolve();await settle()
 assert.deepEqual([...storage.entries()],original);assert.equal(h.render(f.context).photoReviewCode,'MEDIA_REVIEW_PENDING')
 h.unmount()
})

test('late review results cannot send after cancellation, revocation or a session switch',async()=>{
 for(const mode of ['cancel','consent','session']){
  const f=photoFixture(),storage=new Map(),transport=photoTransport(f),gate=defer()
  let checking=false
  const h=await harness(async(path,init={})=>{
   const result=await transport.fetcher(path,init)
   if(path.endsWith('/complete'))return response({...((await result.json()).data),status:'verifying',failureCode:'MEDIA_REVIEW_PENDING'})
   if(path==='/v1/media/'+f.mediaId){checking=true;await gate.promise}
   return result
  },storage)
  h.render(f.context);await settle();assert.equal(await h.render(f.context).sendPhoto(f.file),false)
  h.dispatch('focus');await waitUntil(()=>checking)
  if(mode==='cancel')assert.equal(await h.render(f.context).stopPhotoRetry(),true)
  if(mode==='consent')h.dispatch('xijie:consents-changed')
  if(mode==='session')h.render({...f.context,sessionId:randomUUID()})
  gate.resolve();await settle();h.dispatch('focus');await settle()
  assert.equal(transport.requests.filter(c=>c.path.endsWith('/messages')).length,0)
  h.unmount()
 }
})

test('a withdrawal while away blocks automatic sending even if a newer grant exists on return',async()=>{
 for(const mode of ['revoked','regranted','missing','paused']){
  const f=photoFixture(),storage=new Map(),transport=photoTransport(f)
  let away=false
  const fetcher=async(path,init={})=>{
   const result=await transport.fetcher(path,init)
   if(path.endsWith('/complete'))return response({...((await result.json()).data),status:'verifying',failureCode:'MEDIA_REVIEW_PENDING'})
   if(away&&path==='/v1/accounts/me/consents?limit=1'){
    const document=await result.json()
    if(mode==='paused')document.meta.photoReplyModelAvailable=false
    else if(mode==='missing')delete document.meta.chatImageReplies
    else document.meta.chatImageReplies={allowed:mode==='regranted',authorizationVersion:2}
    return new Response(JSON.stringify(document))
   }
   return result
  }
  let h=await harness(fetcher,storage);h.render(f.context);await settle()
  assert.equal(await h.render(f.context).sendPhoto(f.file),false)
  h.unmount();away=true;h=await harness(fetcher,storage);h.render(f.context)
  await waitUntil(()=>h.render(f.context).photoReviewCode===(mode==='paused'?'MODEL_EXECUTION_UNAVAILABLE':'AUTHORIZATION_CHANGED'))
  h.dispatch('focus');await settle()
  assert.equal(transport.requests.filter(c=>c.path.endsWith('/messages')).length,0)
  assert.equal(await h.render(f.context).stopPhotoRetry(),true);assert.equal(storage.size,0)
  h.unmount()
 }
})

test('manual photo review survives remount without posting, reuploading or dropping the original retry, and rejection can be explicitly stopped',async()=>{
 const f=photoFixture(),storage=new Map(),transport=photoTransport(f);let review='MEDIA_REVIEW_PENDING'
 const fetcher=async(path,init={})=>{
  const result=await transport.fetcher(path,init)
  if(path==='/v1/media/'+f.mediaId||path==='/v1/media/'+f.mediaId+'/complete'){
   const value=(await result.json()).data
   return response({...value,status:review==='CONTENT_REJECTED'?'rejected':'verifying',failureCode:review})
  }
  return result
 }
 let h=await harness(fetcher,storage);h.render(f.context);await settle()
 assert.equal(await h.render(f.context).sendPhoto(f.file),false)
 let state=h.render(f.context);assert.equal(state.pendingPhoto,true);assert.equal(state.photoReviewCode,review);assert.ok(!state.feedback);assert.equal(state.messages.length,0)
 h.unmount();h=await harness(fetcher,storage);h.render(f.context);await settle()
 await waitUntil(()=>h.render(f.context).photoReviewCode===review)
 await settle();review='CONTENT_REJECTED';h.dispatch('focus')
 await waitUntil(()=>h.render(f.context).photoReviewCode===review);state=h.render(f.context)
 assert.equal(state.photoReviewCode,review);assert.equal(state.pendingPhoto,true);assert.ok(!state.feedback)
 assert.equal(transport.requests.filter(c=>c.path==='/v1/media').length,1);assert.equal(transport.requests.filter(c=>c.method==='PUT').length,1)
 assert.equal(transport.requests.filter(c=>c.path==='/v1/conversations/'+f.conversationId+'/messages').length,0)
 const count=transport.requests.length;assert.equal(await state.stopPhotoRetry(),true);assert.equal(transport.requests.length,count);assert.equal(h.render(f.context).pendingPhoto,false);h.unmount()
})


test('a live selected photo waiting review can explicitly stop and choose a different photo without losing the typed channel',async()=>{
 const f=photoFixture(),storage=new Map(),transport=photoTransport(f)
 const fetcher=async(path,init={})=>{
  const result=await transport.fetcher(path,init)
  if(path.endsWith('/complete')||path==='/v1/media/'+f.mediaId)return response({...((await result.json()).data),status:'verifying',failureCode:'MEDIA_REVIEW_PENDING'})
  return result
 }
 const h=await harness(fetcher,storage);h.render(f.context);await settle()
 assert.equal(await h.render(f.context).sendPhoto(f.file),false)
 const first=JSON.parse([...storage.entries()].find(([key])=>key.startsWith('xijie.chat-photo.intent.'))[1])
 assert.equal(await h.render(f.context).stopPhotoRetry(),true);assert.equal(h.render(f.context).pendingPhoto,false);assert.equal(storage.size,0)
 assert.equal(await h.render(f.context).sendPhoto({...f.file,source:'data:image/jpeg;base64,bmV3IQ=='}),false)
 const next=JSON.parse([...storage.entries()].find(([key])=>key.startsWith('xijie.chat-photo.intent.'))[1])
 assert.notEqual(first.clientMessageId,next.clientMessageId);assert.equal(h.render(f.context).photoReviewCode,'MEDIA_REVIEW_PENDING')
 const allocations=transport.requests.filter(c=>c.path==='/v1/media');assert.equal(allocations.length,2);assert.notEqual(JSON.parse(allocations[0].body).sha256,JSON.parse(allocations[1].body).sha256);assert.equal(transport.requests.filter(c=>c.path.endsWith('/messages')&&c.method==='POST').length,0);h.unmount()
})

test('native review stop preserves the original and both journals when local or native cleanup fails, including a ready image blocked at binding',async()=>{
 for(const stage of ['upload','binding']){
  const f=photoFixture(),native=nativeCaptureProtocol(f),storage=new Map(),transport=photoTransport(f)
  const fetcher=async(path,init={})=>{
   native.guardMutation(path,init)
   if(stage==='binding'&&path==='/v1/conversations/'+f.conversationId+'/messages')return error(423,'MEDIA_REVIEW_PENDING')
   const result=await transport.fetcher(path,init)
   if(stage==='upload'&&(path.endsWith('/complete')||path==='/v1/media/'+f.mediaId))return response({...((await result.json()).data),status:'verifying',failureCode:'MEDIA_REVIEW_PENDING'})
   return result
  }
  const h=await harness(fetcher,storage,native.bridge);h.capture.setChatCaptureIdentity(f.context)
  const client=new h.capture.ChatCaptureClient(f.context,()=>true),context={...f.context,chatCapture:client};h.render(context);await settle()
  assert.equal(await h.render(context).takePhoto(),false);assert.equal(h.render(context).photoReviewCode,'MEDIA_REVIEW_PENDING')
  const before=[...storage.entries()].sort(),operation=native.record.operationId
  const remove=storage.delete.bind(storage);storage.delete=key=>key.startsWith('xijie.media.intent.')?false:remove(key)
  assert.equal(await h.render(context).stopPhotoRetry(),false);assert.equal(native.record.operationId,operation);assert.equal(native.calls.filter(c=>c.method==='release').length,0);assert.deepEqual([...storage.entries()].sort(),before)
  storage.delete=remove;native.failCleanup()
  assert.equal(await h.render(context).stopPhotoRetry(),false);assert.equal(native.record.operationId,operation);assert.deepEqual([...storage.entries()].sort(),before);assert.equal(h.render(context).pendingPhoto,true)
  assert.equal(await h.render(context).stopPhotoRetry(),true);assert.equal(native.record,undefined);assert.equal(storage.size,0);assert.equal(h.render(context).pendingPhoto,false);h.unmount()
 }
})

test('a private preview lasts through upload and message confirmation without becoming a message or journal entry',async()=>{
 const f=photoFixture(),upload=defer(),receipt=defer(),transport=photoTransport(f,{posted:()=>receipt.promise})
 let waiting=false
 const h=await harness(async(path,init)=>{
  if(init.method==='PUT'){waiting=true;await upload.promise}
  return transport.fetcher(path,init)
 })
 h.render(f.context);await settle()
 const sending=h.render(f.context).sendPhoto(f.file)
 await waitUntil(()=>waiting)
 const state=h.render(f.context),url=state.photoPreview
 assert.equal(state.photoSending,true);assert.equal(state.messages.length,0)
 assert.equal(await resolveObjectURL(url).text(),'test')
 assert.doesNotMatch(JSON.stringify([...h.storage]),/blob:|data:image|dGVzdA==/)
 upload.resolve();await waitUntil(()=>transport.rows.length===1)
 assert.equal(h.render(f.context).photoPreview,url);assert.ok(resolveObjectURL(url))
 assert.equal(h.render(f.context).messages.length,0)
 receipt.resolve();assert.equal(await sending,true)
 const confirmed=h.render(f.context)
 assert.equal(confirmed.photoSending,false);assert.equal(confirmed.photoPreview,undefined)
 assert.equal(resolveObjectURL(url),undefined)
 assert.deepEqual(Array.from(confirmed.messages,m=>m.serverId),[f.photo.id])
 h.unmount()
})

test('review holds only a local thumbnail for gallery and native photos, and revokes it on cancellation, consent or context changes',async()=>{
 for(const mode of ['camera','cancel','consent','accountId','sessionId','personId','leave']){
  const f=photoFixture(),native=mode==='camera'?nativeCaptureProtocol(f):undefined,transport=photoTransport(f)
  const h=await harness(async(path,init)=>{
   const result=await transport.fetcher(path,init)
   if(path.endsWith('/complete')||path==='/v1/media/'+f.mediaId)return response({...((await result.json()).data),status:'verifying',failureCode:'MEDIA_REVIEW_PENDING'})
   return result
  },new Map(),native?.bridge)
  if(native)h.capture.setChatCaptureIdentity(f.context)
  const ctx=native?{...f.context,chatCapture:new h.capture.ChatCaptureClient(f.context,()=>true)}:f.context
  h.render(ctx);await settle()
  const start=h.render(ctx)
  assert.equal(await (native?start.takePhoto():start.sendPhoto(f.file)),false)
  const state=h.render(ctx),url=state.photoPreview
  assert.equal(state.photoSending,false);assert.equal(state.photoReviewCode,'MEDIA_REVIEW_PENDING')
  assert.ok(resolveObjectURL(url));assert.equal(state.messages.length,0)
  assert.doesNotMatch(JSON.stringify([...h.storage]),/blob:|data:image/)
  if(native||mode==='cancel')assert.equal(await state.stopPhotoRetry(),true)
  else if(mode==='consent')h.dispatch('xijie:consents-changed')
  else if(mode==='leave')h.unmount()
  else{
   const other={...ctx,[mode]:randomUUID()}
   assert.equal(h.render(other).photoPreview,undefined)
   assert.equal(await start.sendPhoto(f.file),false)
   assert.equal(h.render(other).photoPreview,undefined)
  }
  assert.equal(resolveObjectURL(url),undefined)
  if(mode!=='leave')h.unmount()
  assert.equal(transport.rows.length,0)
 }
})

test('a temporarily failed photo upload keeps the same local preview for retry, without accepting a different file',async()=>{
 const f=photoFixture(),transport=photoTransport(f)
 let fail=true
 const h=await harness(async(path,init)=>{
  if(fail&&path==='/v1/media')throw Error('offline')
  return transport.fetcher(path,init)
 })
 h.render(f.context);await settle()
 assert.equal(await h.render(f.context).sendPhoto(f.file),false)
 const retry=h.render(f.context),url=retry.photoPreview
 assert.equal(retry.photoSending,false);assert.equal(retry.pendingPhoto,true)
 assert.ok(resolveObjectURL(url))
 assert.equal(await retry.sendPhoto({...f.file,source:'data:image/jpeg;base64,bmV3IQ=='}),false)
 assert.equal(h.render(f.context).photoPreview,url);assert.equal(h.render(f.context).messages.length,0)
 fail=false
 assert.equal(await h.render(f.context).sendPhoto(),true)
 assert.equal(resolveObjectURL(url),undefined)
 assert.equal(transport.rows.length,1)
 h.unmount()
})

for (const kind of ['story', 'gather']) {
 test(kind+' respects read-only history even when Send races opening, and recovers without posting the draft',async()=>{
  const f=gatherFixture(),opening=defer(),posts=[],story=kind==='story'
  const ctx=story?{...fixture().context,personId:f.personId,storyBranchId:f.conversationId}:f.context
  const base=story?'/v1/story-branches/'+f.conversationId:'/v1/conversations/'+f.conversationId
  let hold=true,available=false
  const fetcher=async(path,init={})=>{
   if(path===base||path==='/v1/conversations'){
    if(hold)await opening.promise
    return response(story?{id:f.conversationId,conversationId:f.conversationId,personId:f.personId,canSend:available}:{...f.detail,canSend:available})
   }
   if(path===base+'/messages'&&init.method==='POST'){posts.push(JSON.parse(init.body));return error(409,'MODEL_EXECUTION_UNAVAILABLE')}
   if(path.startsWith(base+'/messages?'))return page([])
   throw Error('unexpected '+path)
  }
  const storage=new Map()
  let h=await harness(fetcher,storage)
  h.render(ctx)
  const sending=h.render(ctx).send('还在路上')
  hold=false;opening.resolve()
  assert.equal(await sending,false);await settle()
  let view=h.render(ctx)
  assert.equal(view.canSend,false)
  assert.equal(view.pendingText,'还在路上')
  assert.equal(view.retryText,undefined)
  assert.ok(view.editRejectedText)
  view.editRejectedText()
  assert.equal(await h.render(ctx).send('明天再说'),false)
  assert.equal(storage.size,0)
  assert.equal(posts.length,0)
  available=true;h.dispatch('focus');await settle()
  view=h.render(ctx);assert.equal(view.canSend,true)
  assert.equal(posts.length,0)
  // The service pauses after opening but before the POST.
  available=false;assert.equal(await view.send('已修改的原文'),false)
  assert.equal(posts.length,1);assert.equal(posts[0].text,'已修改的原文')
  assert.equal(h.render(ctx).canSend,false)
  h.unmount()
  h=await harness(fetcher,storage);h.render(ctx);await settle()
  view=h.render(ctx)
  assert.equal(view.pendingText,'已修改的原文')
  assert.equal(view.retryText,undefined)
  view.editRejectedText();assert.equal(storage.size,0)
  assert.equal(posts.length,1);h.unmount()
 })
}

test('paused photo replies prevent gallery uploads and camera access without suppressing private text',async()=>{
 const f=photoFixture(),transport=photoTransport(f)
 let available=false,capture=0
 const context={...f.context,chatCapture:{operationId(){capture++;return randomUUID()}}}
 const h=await harness(async(path,init)=>{
  if(path==='/v1/accounts/me/consents?limit=1')return new Response(JSON.stringify({data:[],meta:{directChatModelAvailable:true,photoReplyModelAvailable:available}}))
  return transport.fetcher(path,init)
 })
 h.render(context);await settle()
 let view=h.render(context)
 assert.equal(view.replyNotice,undefined)
 assert.equal(view.canChoosePhoto(),false)
 assert.equal(await view.takePhoto(),false)
 assert.equal(await view.sendPhoto(f.file),false)
 assert.equal(capture,0)
 assert.equal(transport.requests.some(r=>r.path.startsWith('/v1/media')),false)
 assert.ok(h.render(context).feedback)
 await settle();available=true;h.dispatch('focus');await settle()
 view=h.render(context);assert.equal(view.canChoosePhoto(),true)
 assert.equal(await view.sendPhoto(f.file),true)
 h.unmount()
})

test('a fast first send waits for permissions and transmits the exact draft only after agreement',async()=>{
 const f=fixture(),gate=defer(),writes=[],storage=new Map()
 let granted=false
 const h=await harness(async(path,init={})=>{
  if(path==='/v1/accounts/me/consents?limit=1'){
   await gate.promise
   return Response.json({data:[],meta:{directChatModelAvailable:true,directTextProcessing:{allowed:granted},
    aiTextProcessing:{allowed:false},requiresProductionModelConsent:true,productionModelExecution:{allowed:granted}}})
  }
  if(path==='/v1/conversations')return response({id:f.conversationId,kind:'direct',personId:f.personId})
  if(path.includes('/messages?'))return response([])
  if(path.endsWith('/messages')){
   const body=JSON.parse(init.body),jobId=randomUUID()
   writes.push({body,key:init.headers.get('Idempotency-Key')})
   return response({message:{...f.text,text:body.text,inputMode:body.inputMode,clientMessageId:body.clientMessageId,generationJobId:jobId},generationJobId:jobId})
  }
  if(path.startsWith('/v1/generation-jobs/'))return response({id:path.split('/').at(-1),state:'succeeded',version:1})
  throw Error('Unexpected '+path)
 },storage)
 h.render(f.context);await settle()
 const early=h.render(f.context).send('暂时不发','typed');await settle()
 assert.equal(writes.length,0)
 gate.resolve();assert.equal(await early,false)
 const declined=h.render(f.context).chatPermission
 assert.ok(declined);assert.equal(declined.finish(false),true)
 assert.equal(writes.length,0)
 assert.equal(await h.render(f.context).send('改好再发','transcribed'),false)
 const remote=h.render(f.context)
 assert.equal(remote.pendingText,'改好再发')
 assert.equal(remote.pendingInputMode,'transcribed')
 const key=remote.chatPermission.id
 assert.equal(writes.length,0)
 granted=true;h.dispatch('xijie:consents-changed')
 assert.equal(remote.chatPermission.finish(true,true),true)
 assert.equal(remote.chatPermission.finish(true,true),false)
 assert.equal(await remote.send(remote.pendingText,remote.pendingInputMode),true)
 assert.equal(writes.length,1)
 assert.equal(writes[0].body.text,'改好再发')
 assert.equal(writes[0].body.inputMode,'transcribed')
 assert.equal(writes[0].body.clientMessageId,writes[0].key)
 assert.equal(writes[0].key,key)
 h.unmount()
})

const congested = (status = 503, seconds = '8') => Response.json(
  {error:{code:status===429?'RATE_LIMITED':'SERVICE_BUSY'}}, {status,headers:{'Retry-After':seconds}})

for (const accepted of [false,true]) test('busy chat waits for a verified read before '+(accepted?'retiring an accepted send':'allowing a manual same-key retry'),async()=>{
 const f=fixture(),clock=new Map(),storage=new Map(),posts=[],reads=[],job=randomUUID()
 let row,notify
 const service={...f.context,updates:{connected:true,listen(fn){notify=fn;return ()=>{}}}}
 const h=await harness(async(path,init)=>{
  assert.equal(init.headers.get('X-Xijie-Expected-Session'),service.sessionId)
  assert.equal(init.redirect,'error')
  assert.equal(init.referrerPolicy,'no-referrer')
  if(path==='/v1/conversations')return response({id:f.conversationId,kind:'direct',personId:f.personId})
  if(path.includes('/messages?')){reads.push(path);return response(row?[row]:[])}
  if(path.endsWith('/messages')){
   const body=JSON.parse(init.body)
   posts.push([init.headers.get('Idempotency-Key'),body])
   if(accepted || posts.length>1)row={...f.text,...body,generationJobId:job}
   if(posts.length===1)return congested(accepted?503:429)
   return response({message:row,generationJobId:job})
  }
  if(path.endsWith(job))return response({id:job,state:'running',version:1})
  return response([])
 },storage,undefined,{onLine:true},clock)
 h.render(service);await settle()
 assert.equal(await h.render(service).send('原稿','transcribed'),false)
 const waiting=h.render(service)
 assert.equal(waiting.pendingText,'原稿')
 assert.equal(waiting.retryWaiting,true)
 const stale=waiting.retryText
 assert.equal(await stale(),false)
 for(let i=0;i<12;i++){h.dispatch('focus');h.dispatch('online');notify('messages')}
 await settle()
 assert.equal(posts.length,1);assert.equal(reads.length,1)
 assert.equal(clock.size,1);assert([...clock.values()][0]>7000)
 clock.advance(9000);h.dispatch('online');await settle()
 const checked=h.render(service)
 assert.equal(posts.length,1)
 assert.equal(reads.length,2)
 assert(!checked.retryWaiting)
 if(accepted){
  assert.equal(checked.pendingText,undefined)
  assert.equal(checked.messages[0].text,'原稿')
  assert.equal(await stale(),false)
 }else{
  assert.equal(checked.pendingText,'原稿')
  assert.equal(await checked.retryText(),true)
  assert.deepEqual(posts[0],posts[1])
 }
 assert.equal(storage.size,0)
 h.unmount()
})

test('restored retry delays stay with the original account and stop after teardown',async()=>{
 const f=fixture(),other=fixture(),storage=new Map(),clock=new Map(),seen=[]
 const h=await harness(async(path,init)=>{
  const session=init.headers.get('X-Xijie-Expected-Session')
  const owner=session===f.context.sessionId?f:other
  if(path==='/v1/conversations')return response({id:owner.conversationId,kind:'direct',personId:owner.personId})
  if(path.endsWith('/messages'))return congested()
  if(path.includes('/messages?'))seen.push(session)
  return response([])
 },storage,undefined,{onLine:true},clock)
 h.render(f.context);await settle()
 await h.render(f.context).send('只有原账户可见')
 h.render(other.context);await settle()
 assert.equal(h.render(other.context).pendingText,undefined)
 assert.deepEqual(seen,[f.context.sessionId,other.context.sessionId])
 h.render(f.context);await settle()
 assert.equal(h.render(f.context).pendingText,'只有原账户可见')
 assert(h.render(f.context).retryWaiting)
 assert.equal(seen.length,2)
 h.unmount()
 assert.equal(clock.size,0)
})

test('a busy opening keeps input editable, never posts it after waiting, and releases it on edit',async()=>{
 const f=fixture(),opening=defer(),clock=new Map(),posts=[]
 let slow=true
 const h=await harness(async(path,init)=>{
  if(path==='/v1/conversations')return slow?opening.promise:response({id:f.conversationId,personId:f.personId,kind:'direct'})
  if(path.endsWith('/messages'))posts.push(init.body)
  return response([])
 },new Map(),undefined,{onLine:true},clock)
 h.render(f.context);await settle()
 const sent=h.render(f.context).send('打开前的原稿')
 opening.resolve(congested())
 assert.equal(await sent,false)
 const view=h.render(f.context)
 assert.equal(view.pendingText,'打开前的原稿')
 assert.equal(view.retryText,undefined)
 assert.equal(typeof view.editRejectedText,'function')
 view.editRejectedText()
 assert.equal(h.render(f.context).pendingText,undefined)
 slow=false;clock.advance(9000);h.dispatch('focus');await settle()
 assert.equal(posts.length,0)
 h.unmount()
})

test('a busy status batch pauses remaining generation reads and ignores concurrent wake events',async()=>{
 const f=fixture(),clock=new Map(),reads=[],jobs=[]
 const rows=Array.from({length:31},(_,i)=>({...f.text,id:randomUUID(),generationJobId:randomUUID(),sequence:String(i+1)}))
 const h=await harness(async path=>{
  if(path==='/v1/conversations')return response({id:f.conversationId,personId:f.personId,kind:'direct'})
  if(path.includes('/messages?')){reads.push(path);return response(rows)}
  if(path.includes('/generation-jobs/')){jobs.push(path);return congested()}
  return response([])
 },new Map(),undefined,{onLine:true},clock)
 h.render(f.context);await settle()
 h.dispatch('online');h.dispatch('focus');await settle()
 assert.equal(jobs.length,4)
 assert.equal(reads.length,1)
 clock.advance(9000);h.dispatch('focus');await settle()
 assert.equal(jobs.length,8)
 assert.equal(reads.length,2)
 h.unmount()
})

test('unread checks use a single retry timer during congestion even without further stream events',async()=>{
 const clock=new Map(),session=randomUUID()
 let calls=0
 const h=await harness(async()=>++calls===1?congested(429):response([]),new Map(),undefined,{onLine:true},clock)
 h.renderUnread(session);await settle()
 h.dispatch('online');h.dispatch('focus');h.dispatch('xijie:consents-changed');await settle()
 assert.equal(calls,1);assert.equal(clock.size,1)
 clock.advance(9000)
 const fn=[...clock.keys()][0]
 clock.delete(fn);fn();await settle()
 assert.equal(calls,2)
 h.unmount()
})

test('storage refusal remains one stable in-place notice across idle polls, focus and a later read-only recovery',async()=>{
 const f=fixture(),calls=[]
 let allowed=false
 const h=await harness(async(path,init={})=>{
   if(path.startsWith('/v1/accounts/me/consents'))return response([])
   calls.push([path,init.method??'GET'])
   if(path==='/v1/conversations')return response({id:f.conversationId,kind:'direct',personId:f.personId})
   if(path.includes('/messages?'))return allowed?page([f.text]):error(403,'STORAGE_PERMISSION_REQUIRED')
   assert.fail(path)
 })
 h.render(f.context);await settle()
 for(let i=0;i<13;i++) {
  h.dispatch('focus');await settle()
  const view=h.render(f.context)
  assert.equal(view.historyState,'permission');assert.equal(view.historyPaused,true)
  assert.equal(view.messages.length,0);assert.equal(view.feedback,null)
 }
 assert.equal(calls.length,2)
 allowed=true;h.dispatch('xijie:consents-changed');await settle()
 const view=h.render(f.context)
 assert.equal(view.historyState,'ready')
 assert.equal(view.messages.length,1)
 assert.equal(calls.length,3)
 assert.equal(calls.at(-1)[1],'GET')
 h.unmount()
})

test('chat reveals local help on explicit submission before a lost receipt, without treating ordinary grief as a request', async () => {
 for (const [text, urgent] of [
  ['我现在不想活了。', true], ['I might hurt myself tonight.', true],
  ['妈妈，我想死你了。', false], ['I miss you so much it hurts.', false],
 ]) {
  const f=fixture(), posts=[]
  let release
  const waiting = new Promise(resolve => { release=resolve })
  const h=await harness(async(path,init={})=>{
   if(path==='/v1/accounts/me/consents?limit=1') return new Response(JSON.stringify({data:[],meta:{
    directChatModelAvailable:true,directTextProcessing:{allowed:true},aiTextProcessing:{allowed:true}}}))
   if(path==='/v1/conversations') return response({id:f.conversationId,kind:'direct',personId:f.personId})
   if(path.includes('/messages?')) return response([])
   if(path.endsWith('/messages')) {
    posts.push(JSON.parse(init.body))
    await waiting
    throw Error('receipt lost')
   }
   throw Error('Unexpected '+path)
  })
  h.render(f.context)
  await settle()
  const view=h.render(f.context)
  assert.equal(view.safetySupport, undefined)
  assert.equal(posts.length,0)
  const sending=view.send(text)
  try {
   await settle()
   assert.equal(posts.length,1)
   assert.equal(h.render(f.context).safetySupport, urgent ? 'local' : undefined)
  } finally {
   release()
   await sending
   h.unmount()
  }
 }
})
