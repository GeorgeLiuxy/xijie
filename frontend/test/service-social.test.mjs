import {loadConnectivity} from './load-connectivity.mjs'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {test} from 'node:test'
import vm from 'node:vm'
import ts from '../../node_modules/typescript/lib/typescript.js'

const json=(data,nextCursor=null)=>new Response(JSON.stringify({data,meta:{nextCursor}}),{headers:{'Content-Type':'application/json'}})
const denied=(status,code)=>new Response(JSON.stringify({error:{code}}),{status})
const defer=()=>{let resolve;const promise=new Promise(r=>{resolve=r});return {promise,resolve}}
const settle=()=>new Promise(resolve=>setImmediate(resolve))
const now='2026-11-12T06:00:00.000Z'
const makePost=(extra={})=>({id:randomUUID(),kind:'user',author:{kind:'self'},body:'合成用户动态',mediaIds:[],reactionCount:0,commentCount:0,reactedByMe:false,reactionPreview:[],commentPreview:[],createdAt:now,version:1,...extra})
const makeComment=(postId,extra={})=>({id:randomUUID(),postId,author:{kind:'self'},body:'合成手动评论',createdAt:now,version:1,...extra})
const makeContext=()=>({accountId:randomUUID(),sessionId:randomUUID(),onUnauthorized(){}})
const echoFixture=()=>{
 const personId=randomUUID(),memoryId=randomUUID(),card={id:randomUUID(),code:'tide',displayName:'生成当时的回廊',enabled:false,catalogVersion:3}
 const author={kind:'persona',personId,displayName:'生成时的称呼',aiGenerated:true},excerpt='合成原文：我们曾在河边一起照顾盆栽。'
 const item=makePost({kind:'memory_echo',author,personId,worldId:card.id,worldSnapshot:card,sourceMemoryId:memoryId,sourceMemoryVersion:4,sourceMemory:{personId,memoryId,version:4,excerpt},body:'合成模型回响正文'})
 const person={id:520,serverId:personId,name:'如今的称呼',world:'courtyard',memories:[{id:90,serverId:memoryId,serverVersion:4,body:excerpt+'其余内容。'}]}
 return {item,person,author,excerpt}
}
const sources={}
for(const file of ['serviceSocial.ts','serviceMedia.ts','moments.tsx','MomentGallery.tsx','momentPosition.ts','sessionDrafts.tsx','postPhotoSource.ts','PrivatePhoto.tsx','devicePostDraft.ts','guestJournal.ts'])sources[file]=ts.transpileModule(await readFile(new URL('../src/'+file,import.meta.url),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.ReactJSX}}).outputText
const uiSource=ts.createSourceFile('ui.tsx',await readFile(new URL('../src/ui.tsx',import.meta.url),'utf8'),ts.ScriptTarget.ES2022,true,ts.ScriptKind.TSX)
const toastSource=uiSource.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='Toast').getText(uiSource)
sources['toast.tsx']=ts.transpileModule(toastSource,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.ReactJSX}}).outputText

// The real adapter/components run against isolated hook lifetimes and controlled
// transport acknowledgements. These checks do not claim real browser acceptance.
async function harness(file,fetcher=()=>{throw Error('Unexpected request')},storage=new Map(),options={}){
 let current;const fibers=new Map(),effects=[],haptics=[],timers=new Map();let uid=100,afterUnmount=0,timerId=0
 const later=options.fakeTimers?(fn,delay)=>{const id=++timerId;timers.set(id,{fn,delay});return id}:setTimeout
 const cancel=options.fakeTimers?id=>timers.delete(id):clearTimeout
 const listeners=new Map(),objectURLs=[],revokedURLs=[]
 class BrowserURL extends URL {static createObjectURL(blob){const value='blob:synthetic-'+objectURLs.length;objectURLs.push({value,blob});return value}static revokeObjectURL(value){revokedURLs.push(value)}}
 const runtime=vm.createContext({fxPrefs:{calm:!!options.calm},fetch:(...args)=>fetcher(...args),crypto:globalThis.crypto,Headers,Response,Blob,atob,btoa,URL:BrowserURL,AbortController,AbortSignal,DOMException,URLSearchParams,TextEncoder,console,setTimeout:later,clearTimeout:cancel,
  ...(options.now ? {Date:class extends Date { static now(){return options.now()} }} : {}),
  ...(options.observer?{IntersectionObserver:options.observer}:{}),
  window:{setTimeout:later,clearTimeout:cancel,addEventListener:(name,fn)=>{const set=listeners.get(name)??new Set();set.add(fn);listeners.set(name,set)},removeEventListener:(name,fn)=>listeners.get(name)?.delete(fn)},localStorage:{getItem:options.localRead??(()=>null)},sessionStorage:{getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)}})
 const synthetic=(names,values)=>new vm.SyntheticModule(names,function(){for(const name of names)this.setExport(name,values[name])},{context:runtime})
 const draftContext={Provider:'DraftsProvider'}
 const react=synthetic(['useState','useRef','useMemo','useEffect','useLayoutEffect','createContext','useContext','useSyncExternalStore'],{
  createContext:()=>draftContext,
  useLayoutEffect: (fn,deps)=>react.namespace.useEffect(fn,deps),
  useSyncExternalStore:(_subscribe,read)=>read(),
  useState(initial){const fiber=current,index=fiber.stateIndex++;if(!(index in fiber.states))fiber.states[index]=typeof initial==='function'?initial():initial;return [fiber.states[index],value=>{if(fiber.unmounted)afterUnmount++;fiber.states[index]=typeof value==='function'?value(fiber.states[index]):value}]},
  useRef(initial){const index=current.refIndex++;return current.refs[index]??(current.refs[index]={current:initial})},
  useMemo(fn,deps){const index=current.memoIndex++,old=current.memos[index];if(!old||deps.some((value,i)=>value!==old.deps[i]))current.memos[index]={deps:[...deps],value:fn()};return current.memos[index].value},
  useEffect(fn,deps){const fiber=current,index=fiber.effectIndex++,old=fiber.effects[index];if(!old||!deps||deps.some((value,i)=>value!==old.deps[i]))effects.push(()=>{old?.cleanup?.();fiber.effects[index]={deps:deps?[...deps]:null,cleanup:fn()}})},
  useContext:context=>context===draftContext?options.drafts:options.night??false,
 })
 const jsx=(type,props,key)=>({type,props:props??{},key})
 const i18n=synthetic(['WORLD_IDS','isZh','useI18n'],{WORLD_IDS:['courtyard','tide','isles'],isZh:()=>true,useI18n:()=>({lang:'zh-CN',t:key=>key})})
 const modules={'./mobile/connectivity':await loadConnectivity(runtime),
  './auth/FeatureConsent':synthetic(['useFeatureRequest'],{useFeatureRequest:()=>options.review??(()=>{})}),react,'./i18n':i18n,'react/jsx-runtime':synthetic(['jsx','jsxs','Fragment'],{jsx,jsxs:jsx,Fragment:'Fragment'}),
  './model':synthetic(['nid','fileToDataUrl','accountOwner','loadUser','USER_STORE'],{nid:()=>++uid,fileToDataUrl:async()=> 'data:synthetic',accountOwner:u=>'account.'+u.id,loadUser:()=>undefined,USER_STORE:'elysium.user.v1'}),
  './worlds':synthetic(['worldPreview','WORLDS','WorldScene'],{worldPreview:(world,night)=>(night?'night-':'day-')+world,WORLDS:Object.fromEntries(['courtyard','tide','isles'].map((code,index)=>[code,{code:'ELY-'+index,img:'stock-'+code,glow:'',thumb:''}])) ,WorldScene:'WorldScene'}),
  './fx':synthetic(['DeepField','Lens'],{DeepField:'DeepField',Lens:'Lens'}),
  './ui':synthetic(['I','NightCtx','Sheet','Toast','haptic','useStatusTone'],{I:new Proxy({},{get:(_,key)=>'Icon'+String(key)}),NightCtx:{},Sheet:'Sheet',Toast:'Toast',haptic:value=>haptics.push(value),useStatusTone:()=>{}}),
  './gifts/PersonalGiftScene':synthetic(['PersonalGiftScene'],{PersonalGiftScene:'PersonalGiftScene'}),
  './gifts/ReceivedGiftsShelf':synthetic(['ReceivedGiftsShelf'],{ReceivedGiftsShelf:'ReceivedGiftsShelf'}),
  './mobile/back':synthetic(['useNativeBack','useBrowserBackStep'],{useNativeBack:()=>{},useBrowserBackStep:()=>{}}),
  './moments-theme.css':synthetic([],{}),
  './PrivatePhoto':synthetic(['PrivatePhoto'],{PrivatePhoto:'PrivatePhoto'}),
  './MemoryReader':synthetic(['MemoryReader'],{MemoryReader:'MemoryReader'}),
  './ContentReports':synthetic(['useContentReports'],{useContentReports:()=>options.reports}),
  './auth/MaterialGuidance':synthetic(['MaterialGuidance'],{MaterialGuidance:'MaterialGuidance'}),
 }
 const mediaModule=new vm.SourceTextModule(sources['serviceMedia.ts'],{context:runtime});await mediaModule.link(spec=>Promise.reject(new Error('Unexpected media runtime import '+spec)));await mediaModule.evaluate()
 modules['./serviceMedia']=file==='moments.tsx'?synthetic(['socialPhotoDataUrl'],{socialPhotoDataUrl:options.photoReader??(async()=> 'data:synthetic')}):mediaModule
 if(file==='moments.tsx'){
  modules['./momentPosition']=new vm.SourceTextModule(sources['momentPosition.ts'],{context:runtime})
  modules['./MomentGallery']=new vm.SourceTextModule(sources['MomentGallery.tsx'],{context:runtime})
  modules['./sessionDrafts']=new vm.SourceTextModule(sources['sessionDrafts.tsx'],{context:runtime})
  modules['./auth/PrivacyStatement']=synthetic(['PrivacyStatement'],{PrivacyStatement:()=>null})
  modules['./postPhotoSource']=new vm.SourceTextModule(sources['postPhotoSource.ts'],{context:runtime})
  const guest=new vm.SourceTextModule(sources['guestJournal.ts'],{context:runtime})
  await guest.link(()=>assert.fail('Unexpected guest import'));await guest.evaluate()
  const device=new vm.SourceTextModule(sources['devicePostDraft.ts'],{context:runtime})
  await device.link(spec=>spec==='./guestJournal'?guest:assert.fail('Unexpected device draft import'));await device.evaluate()
  modules['./devicePostDraft']=options.device?synthetic(Object.keys(options.device),options.device):device
 }
 const module=new vm.SourceTextModule(sources[file],{context:runtime})
 await module.link(spec=>modules[spec]??Promise.reject(new Error('Unexpected runtime import '+spec)));await module.evaluate()
 function render(fn,args,flush=true){
  let fiber=fibers.get(fn);if(!fiber){fiber={states:[],refs:[],memos:[],effects:[],unmounted:false};fibers.set(fn,fiber)}
  current=fiber;Object.assign(fiber,{stateIndex:0,refIndex:0,memoIndex:0,effectIndex:0});const value=fn(...args);if(flush)while(effects.length)effects.shift()();return value
 }
 const exported=file==='serviceSocial.ts'?'useServiceSocial':file==='toast.tsx'?'Toast':file==='PrivatePhoto.tsx'?'PrivatePhoto':'Moments'
 function sessionDraft(owner,accountId,session){return render(module.namespace.useMomentsPostDraft,[owner,accountId,session])}
 const localDraft=file==='moments.tsx'?sessionDraft('fixture'):undefined
 return {storage,haptics,objectURLs,revokedURLs,sessionDraft,get afterUnmount(){return afterUnmount},render(...args){if(localDraft)args[0]={postDraft:localDraft,...args[0]};return render(module.namespace[exported],args)},renderType(fn,props){return render(fn,[props])},renderWithoutEffects(...args){return render(module.namespace[exported],args,false)},flushEffects(){while(effects.length)effects.shift()()},dispatch(name,detail){for(const fn of [...(listeners.get(name)??[])])fn({detail})},
  wouldBlockUnload(){let blocked=false;const event={preventDefault(){blocked=true}};for(const fn of listeners.get('beforeunload')??[])fn(event);return blocked},
  fireTimers(delay){for(const [id,timer] of [...timers])if(timer.delay===delay){timers.delete(id);timer.fn()}},
  unmount(){for(const fiber of fibers.values()){fiber.unmounted=true;fiber.effects.forEach(effect=>effect?.cleanup?.())}},api:module.namespace,mediaApi:mediaModule.namespace}
}
function nodes(value){if(!value||typeof value!=='object')return [];if(Array.isArray(value))return value.flatMap(nodes);const result=value.type?[value]:[];if(value.props)for(const child of Object.values(value.props))if(typeof child!=='function')result.push(...nodes(child));return result}
const find=(tree,predicate)=>{const result=nodes(tree).find(predicate);assert(result,'Expected original component/control');return result}
function openGallery(h, tree, expected) {
 const entry=find(tree,node=>node.type.name==='MomentGallery')
 const sheet=h.renderType(entry.type,entry.props)
 assert.equal(sheet.type,'Sheet')
 assert.equal(sheet.props.title.props.children.join(''),expected)
 return sheet
}
const composer=tree=>find(tree,node=>typeof node.type==='function'&&node.type.name==='Composer')

test('private session drafts protect new edits from late receipts, logout and account changes',async()=>{
 const options={}
 const h=await harness('sessionDrafts.tsx',undefined,undefined,options)
 const login=(owner,session)=>{options.drafts=h.renderType(h.api.SessionDrafts,{owner,session}).props.value}
 const read=()=>h.renderType(h.api.useMemoryDraft,'same-person')
 const date=()=>h.renderType(h.api.useDateDraft,'new')
 login('account.a','session1')
 date().change({item:{label:'private day'}})
 assert.equal(date().value.item.label,'private day')
 read().change({title:'original',body:'first'})
 const sent=read()
 read().change({title:'new',body:'next'})
 sent.complete()
 assert.equal(read().value.body,'next')
 h.dispatch('xijie:private-drafts-erased',{accountId:'b'})
 assert.equal(read().value.body,'next')
 h.dispatch('xijie:private-drafts-erased',{accountId:'a'})
 assert.equal(read().value,undefined)
 assert.equal(date().value,undefined)
 date().change({item:{label:'old'}})
 read().change({body:'old'})
 login('account.a','session2')
 assert.equal(date().value,undefined)
 assert.equal(read().value,undefined)
 read().change({body:'private'})
 login('account.b','session3')
 assert.equal(read().value,undefined)
 assert.equal(h.storage.size,0)
 h.unmount()
})

test('a local preview can save its draft without requesting service material policies',async()=>{
 for (const accountId of [undefined,'account-a']) {
  const view=await harness('moments.tsx')
  const postDraft=view.sessionDraft(accountId ? 'account.account-a' : 'preview', accountId, 'session-one')
  assert.ok(postDraft.key)
  const input={...props,postDraft}
  find(view.render(input),node=>node.type==='button' && node.props['aria-label']==='moments.post').props.onClick()
  const sheet=composer(view.render(input))
  const parts=nodes(view.renderType(sheet.type,sheet.props))
  assert.equal(parts.some(node=>node.type==='MaterialGuidance'), Boolean(accountId))
  view.unmount()
 }
})

test('a short return to Moments reuses one in-flight or completed feed, without postponing expiry or skipping explicit reads',async()=>{
 const ctx=makeContext(),post=makePost({commentCount:1}),comment=makeComment(post.id),first=defer()
 let feeds=0,comments=0,time=100
 const h=await harness('serviceSocial.ts',async route=>{
  if(route.startsWith('/v1/feed?')){feeds++;return json([post])}
  comments++
  return comments===1?first.promise:json([comment])
 },new Map(),{now:()=>time})
 const {service}=h.render(ctx,[])
 const read=service.refresh(true,true)
 await settle()
 const returning=service.refresh(true,true)
 assert.deepEqual([feeds,comments],[1,1])
 first.resolve(json([comment]))
 await Promise.all([read,returning])
 assert.equal(h.render(ctx,[]).posts[0].comments[0].serverId,comment.id)
 time+=9999
 await service.refresh(true,true)
 assert.deepEqual([feeds,comments],[1,1])
 time++
 await service.refresh(true,true)
 assert.deepEqual([feeds,comments],[2,2])
 await service.refresh(true)
 await service.refresh()
 assert.deepEqual([feeds,comments],[4,4])
 h.unmount()
})

test('returning to Moments must read again after changes in access, connectivity, writes, errors or session',async()=>{
 const ctx=makeContext(),post=makePost()
 let reads=0,denied=false
 const h=await harness('serviceSocial.ts',async(route,init)=>{
  if(init.method==='PUT')return json({active:true,reactionCount:1,postVersion:2})
  reads++
  return denied?new Response('',{status:403}):json([post])
 })
 const {service}=h.render(ctx,[])
 await service.refresh(true,true)
 for(const event of ['visibilitychange','focus','pagehide','offline','online','xijie:consents-changed','xijie:governance-change','xijie:private-drafts-erased']){
  const before=reads
  h.dispatch(event)
  await service.refresh(true,true)
  assert.equal(reads,before+1,event)
 }
 const before=reads
 assert.equal(await service.like(h.render(ctx,[]).posts[0].id),true)
 await service.refresh(true,true)
 assert.equal(reads,before+1)
 denied=true
 await service.refresh()
 assert.equal(h.render(ctx,[]).posts.length,0)
 denied=false
 await service.refresh(true,true)
 assert.equal(reads,before+3)
 const next=h.render({...ctx,sessionId:randomUUID()},[])
 assert.equal(next.posts.length,0)
 await next.service.refresh(true,true)
 assert.equal(reads,before+4)
 h.unmount()
})

test('a review restriction drops cached content immediately and an older in-flight feed cannot restore it',async()=>{
 const post=makePost(), first=defer(), latest=defer(),ctx=makeContext()
 let reads=0
 const h=await harness('serviceSocial.ts',async()=>{
   reads++
   if(reads===1)return json([post])
   return reads===2?first.promise:latest.promise
 })
 const {service}=h.render(ctx,[])
 await service.refresh()
 assert.equal(h.render(ctx,[]).posts[0].serverId,post.id)
 const stale=service.refresh()
 service.invalidateVisibility()
 assert.equal(h.render(ctx,[]).posts.length,0)
 first.resolve(json([post]))
 await stale
 assert.equal(h.render(ctx,[]).posts.length,0)
 latest.resolve(json([]))
 await settle()
 assert.equal(h.render(ctx,[]).readStatus,'ready')
 assert.equal(h.render(ctx,[]).posts.length,0)
 h.unmount()
})

test('full feed and full comment pagination retain stable UUID mappings instead of displaying previews as complete',async()=>{
 const a=makePost({commentCount:5}),b=makePost(),comments=Array.from({length:5},(_,i)=>makeComment(a.id,{body:'评论'+i}));a.commentPreview=comments.slice(2)
 const requests=[],h=await harness('serviceSocial.ts',async(route,init)=>{
  requests.push({route,init});const query=new URL(route,'http://local').searchParams
  if(route.startsWith('/v1/feed?'))return query.has('cursor')?json([b]):json([a],'feed-next')
  if(route.startsWith('/v1/posts/'+a.id+'/comments?'))return query.has('cursor')?json(comments.slice(2)):json(comments.slice(0,2),'comments-next')
  throw Error('Unexpected route')
 }),ctx=makeContext()
 let state=h.render(ctx,[]);await state.service.refresh();state=h.render(ctx,[])
 assert.equal(state.posts.length,2);assert.equal(state.posts.find(p=>p.serverId===a.id).comments.length,5)
 const ids=Object.fromEntries(state.posts.map(p=>[p.serverId,p.id]));await state.service.refresh();state=h.render(ctx,[])
 assert.deepEqual(Object.fromEntries(state.posts.map(p=>[p.serverId,p.id])),ids)
 assert(requests.every(({init})=>init.credentials==='same-origin'&&init.cache==='no-store'&&init.headers.get('X-Xijie-Expected-Session')===ctx.sessionId))
 h.unmount()
})

test('a committed relocation uses its historical target and associated person, never a generated-memory label',async()=>{
 const personId=randomUUID(),from={id:randomUUID(),code:'courtyard',displayName:'旧院',enabled:false,catalogVersion:1},to={id:randomUUID(),code:'tide',displayName:'当时的回廊',enabled:false,catalogVersion:2},movement={id:randomUUID(),personId,personName:'合成人物',worldVersion:2,reality:'virtual',branch:'main',fromWorld:from,toWorld:to,occurredAt:now,recordedAt:now}
 const item=makePost({kind:'world_notice',author:{kind:'system',worldId:to.id},worldId:to.id,personId,sourceMovementId:movement.id,worldMovement:movement})
 const h=await harness('serviceSocial.ts',async()=>json([item])),ctx=makeContext(),people=[{id:510,serverId:personId,name:'现在的称呼',world:'courtyard'}]
 let state=h.render(ctx,people);await state.service.refresh();state=h.render(ctx,people)
 assert.equal(state.posts[0].kind,'movement');assert.equal(state.posts[0].world,'tide');assert.equal(state.posts[0].author,'world:tide');assert.equal(state.posts[0].authorName,'当时的回廊');assert.equal(state.posts[0].relatedPersonId,510)
 state=h.render(ctx,[]);state=h.render(ctx,[]);assert.equal(state.posts.length,0,'Local removed-person view must not retain the projection')
 h.unmount()
})

test('lost publish acknowledgement reuses both identities across remount, rejects malformed photos locally, and never stores draft text',async()=>{
 const item=makePost({body:'独立合成私密文字'}),ctx=makeContext(),calls=[],storage=new Map();let posts=0
 const transport=async(route,init)=>{assert.equal(route,'/v1/posts');calls.push({key:init.headers.get('Idempotency-Key'),body:JSON.parse(init.body)});if(++posts===1)throw new TypeError('Lost acknowledgement');return json(item)}
 let h=await harness('serviceSocial.ts',transport,storage),state=h.render(ctx,[])
 assert.equal(await state.service.post('独立合成私密文字',[]),false);assert.equal(h.render(ctx,[]).posts.length,0)
 assert(![...storage].some(([key,value])=>key.includes('独立合成私密文字')||value.includes('独立合成私密文字')))
 h.unmount();h=await harness('serviceSocial.ts',transport,storage);state=h.render(ctx,[])
 assert.equal(await state.service.post('独立合成私密文字',[]),true)
 assert.equal(calls[0].key,calls[1].key);assert.equal(calls[0].body.clientPostId,calls[1].body.clientPostId)
 assert.equal(h.render(ctx,[]).posts.length,1)
 assert.equal(await state.service.post('图片草稿',['data:synthetic']),false);assert.equal(calls.length,2);assert.match(h.render(ctx,[]).notice,/文字与照片已保留/)
 assert.equal(await state.service.post('独立合成私密文字',[]),true);assert.notEqual(calls[1].key,calls[2].key,'A deliberate new confirmed post gets a new intent')
 h.unmount()
})

test('likes are confirmed desired states, block duplicate taps, and preserve the retry key after an unknown result',async()=>{
 const item=makePost(),ctx=makeContext(),wait=defer(),entered=defer(),calls=[];let puts=0
 const h=await harness('serviceSocial.ts',async(route,init)=>{
  if(route.startsWith('/v1/feed?'))return json([item])
  const body=JSON.parse(init.body);calls.push({body,key:init.headers.get('Idempotency-Key')});puts++
  if(puts===1){entered.resolve();await wait.promise;throw Error('Lost like acknowledgement')}
  return json({active:body.active,reactionCount:body.active?1:0,postVersion:puts})
 })
 let state=h.render(ctx,[]);await state.service.refresh();state=h.render(ctx,[]);const id=state.posts[0].id
 const pending=state.service.like(id);await entered.promise
 assert.equal(h.render(ctx,[]).posts[0].likes.length,0);assert.equal(await state.service.like(id),false);assert.equal(puts,1)
 wait.resolve();assert.equal(await pending,false);assert.equal(await state.service.like(id),true)
 assert.deepEqual(calls.map(call=>call.body),[{active:true},{active:true}]);assert.equal(calls[0].key,calls[1].key)
 assert.equal(h.render(ctx,[]).posts[0].likes[0],'me');assert.equal(await state.service.like(id),true);assert.equal(calls[2].body.active,false)
 h.unmount()
})

test('manual comment retry preserves the client identity and displays the saved comment without simulated AI',async()=>{
 let item=makePost();const saved=makeComment(item.id,{body:'人工合成评论'}),ctx=makeContext(),calls=[];let comments=0
 const h=await harness('serviceSocial.ts',async(route,init)=>{
  if(route.startsWith('/v1/feed?'))return json([item])
  if(init.method!=='POST')return json([saved])
  calls.push({key:init.headers.get('Idempotency-Key'),body:JSON.parse(init.body)})
  if(++comments===1)throw Error('Lost comment acknowledgement')
  item={...item,version:2,commentCount:1,commentPreview:[saved]};return json(saved)
 })
 let state=h.render(ctx,[]);await state.service.refresh();state=h.render(ctx,[]);const id=state.posts[0].id
 assert.equal(await state.service.comment(id,'人工合成评论'),false);assert.equal(await state.service.comment(id,'人工合成评论'),true)
 await settle();state=h.render(ctx,[])
 assert.equal(calls[0].key,calls[1].key);assert.equal(calls[0].body.clientCommentId,calls[1].body.clientCommentId)
 assert.equal(state.posts[0].comments.length,1);assert.equal(state.posts[0].comments[0].author,'me');assert.equal(state.posts[0].comments[0].ai,undefined)
 h.unmount()
})

test('account changes and unmount fence late acknowledgements and late unauthorized callbacks before effects clean up',async()=>{
 const wait=defer(),entered=defer();let unauthorized=0
 const h=await harness('serviceSocial.ts',async()=>{entered.resolve();return wait.promise}),a={...makeContext(),onUnauthorized:()=>unauthorized++},b=makeContext()
 const old=h.render(a,[]).service,running=old.post('旧账号合成草稿',[]);await entered.promise
 assert.equal(h.renderWithoutEffects(b,[]).posts.length,0)
 wait.resolve(denied(401,'UNAUTHENTICATED'));assert.equal(await running,false);assert.equal(unauthorized,0)
 h.render(b,[]);h.unmount();assert.equal(await old.post('不可提交',[]),false);assert.equal(h.afterUnmount,0)
})

test('denied storage and unavailable source reads remove the old private view instead of treating stale cache as current',async()=>{
 let status=200;const item=makePost(),h=await harness('serviceSocial.ts',async()=>status===200?json([item]):denied(status,status===403?'STORAGE_PERMISSION_REQUIRED':'DEPENDENCY_UNAVAILABLE')),ctx=makeContext()
 let state=h.render(ctx,[]);assert.equal(state.readStatus,'loading');await state.service.refresh();assert.equal(h.render(ctx,[]).posts.length,1)
 status=403;await state.service.refresh();state=h.render(ctx,[]);assert.equal(state.posts.length,0);assert.equal(state.notice,null);assert.equal(state.readIssue,'permission')
 assert.equal(state.readStatus,'error')
 status=200;await state.service.refresh();assert.equal(h.render(ctx,[]).posts.length,1);assert.equal(h.render(ctx,[]).readStatus,'ready')
 status=503;await state.service.refresh();assert.equal(h.render(ctx,[]).posts.length,0);assert.equal(h.render(ctx,[]).readStatus,'error');h.unmount()
})

test('a late interaction acknowledgement cannot resurrect post text removed by a newer denied read',async()=>{
 for(const action of ['like','comment']){
  const item=makePost(),saved=makeComment(item.id,{body:'在途评论'}),ctx=makeContext(),wait=defer(),entered=defer();let unavailable=false
  const h=await harness('serviceSocial.ts',async(route,init)=>{
   if(route.startsWith('/v1/feed?'))return unavailable?denied(503,'DEPENDENCY_UNAVAILABLE'):json([item])
   entered.resolve();return wait.promise
  })
  let state=h.render(ctx,[]);await state.service.refresh();state=h.render(ctx,[]);const id=state.posts[0].id
  const writing=action==='like'?state.service.like(id):state.service.comment(id,'在途评论');await entered.promise
  unavailable=true;await state.service.refresh();assert.equal(h.render(ctx,[]).posts.length,0)
  wait.resolve(action==='like'?json({active:true,reactionCount:1,postVersion:2}):json(saved));assert.equal(await writing,true)
  await settle();assert.equal(h.render(ctx,[]).posts.length,0);h.unmount()
 }
})

test('an old like replay applies current authority without pretending the old desired state was achieved',async()=>{
 const item=makePost(),ctx=makeContext(),keys=[]
 const h=await harness('serviceSocial.ts',async(route,init)=>{
  if(route.startsWith('/v1/feed?'))return json([item])
  keys.push(init.headers.get('Idempotency-Key'));return json({active:keys.length>1,reactionCount:keys.length>1?1:0,postVersion:keys.length+1})
 })
 let state=h.render(ctx,[]);await state.service.refresh();state=h.render(ctx,[]);const id=state.posts[0].id
 assert.equal(await state.service.like(id),false);assert.equal(h.render(ctx,[]).posts[0].likes.length,0)
 assert.equal(await state.service.like(id),true);assert.notEqual(keys[0],keys[1]);h.unmount()
})

test('repeated cursors and the page budget fail without publishing a truncated feed',async()=>{
 for(const endless of [false,true]){
  let calls=0;const h=await harness('serviceSocial.ts',async()=>{calls++;return json([makePost()],endless?'page-'+calls:'repeated')}),ctx=makeContext(),state=h.render(ctx,[])
  await state.service.refresh();assert.equal(h.render(ctx,[]).posts.length,0);assert.equal(calls,endless?100:2)
  if(endless)assert.match(h.render(ctx,[]).notice,/完整读取/)
  h.unmount()
 }
})

const props={user:{nick:'合成用户'},people:[],posts:[],onLike(){},onComment(){},onProfile(){},onWorld(){}}
test('removing the second attachment by its accessible name keeps the first and third images in order', async () => {
 const h=await harness('moments.tsx',undefined,new Map(),{photoReader:async file=>file.name})
 find(h.render(props),n=>n.type==='button'&&n.props['aria-label']==='moments.post').props.onClick()
 const open=composer(h.render(props))
 await open.props.onAddPhotos(['first','second','third'].map(name=>({name})))
 function controls(){
  const sheet=composer(h.render(props))
  return nodes(h.renderType(sheet.type,sheet.props))
 }
 const before=controls()
 assert.deepEqual(before.filter(n=>n.type==='img').map(n=>n.props.alt),['第 1 张配图','第 2 张配图','第 3 张配图'])
 before.find(n=>n.type==='button'&&n.props['aria-label']==='移除第 2 张照片').props.onClick()
 const after=controls()
 assert.deepEqual(after.filter(n=>n.type==='img').map(n=>[n.props.src,n.props.alt]),[['first','第 1 张配图'],['third','第 2 张配图']])
 assert(after.some(n=>n.props.role==='status'&&n.props.children==='照片 2 / 9 张'))
 assert(!after.some(n=>n.props['aria-label']==='移除第 3 张照片'))
 h.unmount()
})

test('the composer shows how many files exceeded the nine-photo limit and allows replacements',async()=>{
 const h=await harness('moments.tsx',undefined,new Map(),{photoReader:async file=>file.name})
 find(h.render(props),n=>n.type==='button'&&n.props['aria-label']==='moments.post').props.onClick()
 const form=()=>composer(h.render(props)).props
 const files=Array.from({length:10},(_,index)=>({name:String(index+1)}))
 await form().onAddPhotos(files.slice(0,8))
 await form().onAddPhotos(files.slice(8))
 assert.deepEqual(Array.from(form().imgs),files.slice(0,9).map(file=>file.name))
 const formElement=composer(h.render(props))
 assert(find(h.renderType(formElement.type,formElement.props),n=>n.props.role==='status'&&String(n.props.children).includes('最后选择的 1 张照片超出上限')))
 form().onRemovePhoto(1);await form().onAddPhotos(files.slice(9))
 assert.equal(form().postState.overLimit,0);assert.equal(form().imgs.at(-1),'10')
 h.unmount()
})

test('unsaved edits request confirmation on leaving without opting into device storage',async()=>{
 let record,writes=0
 const device={devicePostKey:()=> 'key',DraftChanged:class extends Error{},readDevicePost:async()=>record,
  writeDevicePost:async(_key,_expected,next)=>{writes++;return record={...next,revision:randomUUID()}}}
 const h=await harness('moments.tsx',undefined,new Map(),{device}),draft=h.sessionDraft('account.a','a','login')
 await settle();assert.equal(h.wouldBlockUnload(),false)
 draft.update({text:'未保存'});assert.equal(h.wouldBlockUnload(),true)
 await settle();assert.equal(writes,0)
 await draft.save();assert.equal(h.wouldBlockUnload(),false)
 draft.update({text:''});assert.equal(h.wouldBlockUnload(),true)
 await settle();assert.equal(writes,1);assert.equal(record.body.text,'未保存')
 draft.update({text:'未保存',images:['image']});assert.equal(h.wouldBlockUnload(),true)
 h.unmount();assert.equal(h.wouldBlockUnload(),false)
})

test('device drafts require explicit saves and an interrupted publication stays gated after reopening',async()=>{
 let record,blocked=false
 const device={devicePostKey:(a,s)=>a+'/'+s,DraftChanged:class extends Error{},
  readDevicePost:async()=>record,writeDevicePost:async(_key,expected,next,live)=>{
   assert(live());assert.equal(record?.revision,expected);record={...next,revision:randomUUID()};return record
  }}
 const options={device,localRead:()=>{if(blocked)throw Error('Device unavailable');return null}}
 const page=await harness('moments.tsx',undefined,new Map(),options),draft=page.sessionDraft('account.a','a','login')
 await settle();draft.update({text:'本机草稿',images:['data:image/jpeg;base64,eA==']});assert.equal(record,undefined)
 assert.equal(await draft.save(),true);assert.equal(record.body.text,'本机草稿')
 draft.update({posting:true});assert.equal(await draft.beforePosting(),true)
 const retry={fingerprint:'f'.repeat(64),key:randomUUID(),clientId:randomUUID(),mediaIds:[randomUUID()]}
 const journal=draft.retryJournal(draft.read().generation);assert.equal(await journal.remember(retry),true)
 assert.equal(record.sending,true);assert.equal(record.retry.key,retry.key);page.unmount()
 blocked=true
 const next=await harness('moments.tsx',undefined,new Map(),options),restored=next.sessionDraft('account.a','a','login')
 await settle();assert.equal(restored.read().device,'error');assert.equal(restored.read().text,'')
 blocked=false;await restored.refresh();assert.equal(restored.read().text,'本机草稿');assert.equal(restored.read().device,'uncertain')
 await restored.save();assert(!record.sending);restored.update({posting:true});await restored.beforePosting()
 assert.equal(restored.retryJournal(restored.read().generation).previous.key,retry.key)
 await restored.published();assert.equal(record.body,undefined);assert.equal(record.retry,undefined);assert.equal(restored.read().text,'');next.unmount()
})
test('an opted-in draft serializes late writes and keeps autosave through an empty rewrite until removal',async()=>{
 let record={revision:randomUUID(),body:{text:'旧手动稿',images:[]}},gate,writes=0
 const device={devicePostKey:()=> 'key',DraftChanged:class extends Error{},readDevicePost:async()=>record,
  writeDevicePost:async(_key,expected,next,live)=>{const wait=gate;gate=undefined;if(wait)await wait.promise
   assert(live());assert.equal(expected,record.revision);writes++;return record={...next,revision:randomUUID()}}}
 const h=await harness('moments.tsx',undefined,new Map(),{device,fakeTimers:true}),draft=h.sessionDraft('account.a','a','login')
 await settle();draft.update({text:'手动修改'});h.fireTimers(550);await settle();assert.equal(writes,0);assert.equal(record.body.text,'旧手动稿')
 await draft.enableAutoSave();assert.equal(record.autoSave,true)
 const delayed=defer();gate=delayed;draft.update({text:'较早输入'});h.fireTimers(550);await settle()
 draft.update({text:'最终输入',images:['data:image/jpeg;base64,AA==']});delayed.resolve();await settle()
 await draft.flushAutoSave();assert.equal(record.body.text,'最终输入');assert.equal(record.body.images.length,1)
 draft.update({text:'',images:[]});await draft.flushAutoSave();assert.equal(record.body.text,'');assert.equal(record.autoSave,true)
 draft.update({text:'从空白重写'});h.fireTimers(550);await settle();assert.equal(record.body.text,'从空白重写')
 draft.update({text:'撤销前'});await draft.forget();draft.update({text:'只留在编辑器'});h.fireTimers(550);await settle()
 assert.equal(record.body,undefined);assert.equal(draft.read().autoSave,false);assert.equal(draft.read().text,'只留在编辑器');h.unmount()
})
test('autosave pauses on unavailable storage, remote conflicts and unconfirmed submission',async()=>{
 let record,fail=false,writes=0
 class Changed extends Error {constructor(latest){super('conflict');this.latest=latest}}
 const device={devicePostKey:()=> 'key',DraftChanged:Changed,readDevicePost:async()=>record,
  writeDevicePost:async(_key,expected,next)=>{if(fail)throw Error('Quota');if(record?.revision!==expected)throw new Changed(record)
   writes++;return record={...next,revision:randomUUID()}}}
 const h=await harness('moments.tsx',undefined,new Map(),{device,fakeTimers:true}),draft=h.sessionDraft('account.a','a','login')
 await settle();draft.update({text:'第一次'});fail=true;assert.equal(await draft.enableAutoSave(),false);assert.equal(record,undefined)
 assert.equal(await draft.flushAutoSave(),false);fail=false;await draft.refresh();h.fireTimers(550);await settle();assert.equal(record.autoSave,true)
 fail=true;draft.update({text:'重试后应写入'});h.fireTimers(550);await settle();assert.equal(draft.read().device,'error');assert.equal(record.body.text,'第一次');assert.equal(await draft.flushAutoSave(),false)
 fail=false;await draft.refresh();h.fireTimers(550);await settle();assert.equal(record.body.text,'重试后应写入')
 draft.update({text:''});record={revision:randomUUID(),autoSave:true,body:{text:'另一页',images:[]}};await draft.refresh()
 assert.equal(draft.read().device,'conflict');assert.equal(draft.read().text,'');assert.equal(await draft.flushAutoSave(),false);h.fireTimers(550);await settle();assert.equal(record.body.text,'另一页')
 draft.adopt();draft.update({text:'准备发表',posting:true});await draft.beforePosting();assert.equal(record.body.text,'准备发表')
 const sentAt=writes;draft.update({posting:false,text:'结果未确认'});h.fireTimers(550);await settle();assert.equal(writes,sentAt);assert(record.sending)
 await draft.published();h.fireTimers(550);await settle();assert.equal(record.body,undefined);assert.equal(draft.read().autoSave,false);h.unmount()
})
test('the same login keeps an unpublished post across routes; erasure, sign-out and confirmed publication clear it',async()=>{
 const session=await harness('moments.tsx')
 const document=session.sessionDraft('account.a','a')
 const open=(view,input,label='moments.post')=>{
  find(view.render(input),node=>node.type==='button'&&node.props['aria-label']===label).props.onClick()
  return composer(view.render(input)).props
 }
 const input={...props,postDraft:document,onPost:async()=>false}
 const first=await harness('moments.tsx')
 const start=open(first,input)
 start.onText('待授权的草稿');await start.onAddPhotos([{name:'photo'}])
 composer(first.render(input)).props.onPost();await settle();first.unmount()
 const second=await harness('moments.tsx')
 const resumed=open(second,{...input,filter:'me'},'继续编辑动态')
 assert.equal(resumed.text,'待授权的草稿');assert.equal(resumed.imgs.length,1)
 session.dispatch('xijie:private-drafts-erased',{accountId:'b'})
 assert.equal(document.read().text,'待授权的草稿')
 const wait=defer(),accepted={...input,onPost:()=>wait.promise}
 composer(second.render(accepted)).props.onPost();second.unmount()
 wait.resolve(true);await settle()
 assert.equal(document.read().text,'');assert.equal(document.read().images.length,0)
 const original=defer(),third=await harness('moments.tsx',undefined,new Map(),{photoReader:()=>original.promise})
 const edit=open(third,input);edit.onText('删除前');const reading=edit.onAddPhotos([{name:'late'}])
 document.update({saved:{revision:'saved-version',body:{text:'已选保存的私密文字',images:['data:private']}}})
 session.dispatch('xijie:private-drafts-erased',{accountId:'a'});original.resolve('private-photo');await reading
 assert.equal(document.read().text,'');assert.equal(document.read().images.length,0)
 assert.equal(document.read().saved,undefined)
 composer(third.render(input)).props.onText('切换账号前')
 const other=session.sessionDraft('account.b','b')
 assert.notEqual(other,document);assert.equal(other.read().text,'');assert.equal(document.read().text,'')
 third.unmount();session.unmount()
})

test('the original composer keeps its draft while pending or rejected, then clears only an acknowledged success',async()=>{
 const waits=[defer(),defer()];let calls=0
 const h=await harness('moments.tsx'),input={...props,onPost:()=>waits[calls++].promise}
 let tree=h.render(input);find(tree,n=>n.type==='button'&&n.props['aria-label']==='moments.post').props.onClick()
 tree=h.render(input);composer(tree).props.onText('合成发布草稿');tree=h.render(input)
 composer(tree).props.onPost();tree=h.render(input);assert.equal(composer(tree).props.pending,true);assert.equal(composer(tree).props.text,'合成发布草稿')
 composer(tree).props.onPost();composer(tree).props.onClose();assert.equal(calls,1);assert(composer(h.render(input)))
 waits[0].resolve(false);await settle();tree=h.render(input);assert.equal(composer(tree).props.text,'合成发布草稿');assert.equal(h.haptics.length,0)
 composer(tree).props.onPost();waits[1].resolve(true);await settle();tree=h.render(input)
 assert(!nodes(tree).some(n=>typeof n.type==='function'&&n.type.name==='Composer'));assert.equal(h.haptics.length,1);h.unmount()
})

test('the original comment draft and closing state follow the actual asynchronous result',async()=>{
 const waits=[defer(),defer()];let calls=0
 const h=await harness('moments.tsx'),input={...props,posts:[{id:9,kind:'mine',author:'me',text:'帖子',images:[],at:Date.now(),likes:[],comments:[]}],onComment:()=>waits[calls++].promise}
 let tree=h.render(input);find(tree,n=>typeof n.type==='function'&&n.type.name==='PostItem').props.onComment()
 tree=h.render(input);find(tree,n=>n.type==='input'&&n.props['aria-label']==='moments.comment.ph').props.onChange({target:{value:'合成评论草稿'}})
 tree=h.render(input);find(tree,n=>n.type==='button'&&n.props.children==='talk.send').props.onClick()
 tree=h.render(input);assert.equal(find(tree,n=>n.type==='input'&&n.props['aria-label']==='moments.comment.ph').props.value,'合成评论草稿')
 assert.equal(find(tree,n=>n.type==='button'&&n.props.children==='talk.send').props.disabled,true)
 waits[0].resolve(false);await settle();tree=h.render(input);assert.equal(find(tree,n=>n.type==='input'&&n.props['aria-label']==='moments.comment.ph').props.value,'合成评论草稿')
 find(tree,n=>n.type==='button'&&n.props.children==='talk.send').props.onClick();waits[1].resolve(true);await settle();tree=h.render(input)
 assert(!nodes(tree).some(n=>n.type==='input'&&n.props['aria-label']==='moments.comment.ph'));assert.equal(h.haptics.length,1);h.unmount()
})

test('a late composer success after unmount cannot clear state or emit a success haptic',async()=>{
 const wait=defer(),h=await harness('moments.tsx'),input={...props,onPost:()=>wait.promise}
 let tree=h.render(input);find(tree,n=>n.type==='button'&&n.props['aria-label']==='moments.post').props.onClick();tree=h.render(input);composer(tree).props.onText('尚未确认');tree=h.render(input)
 composer(tree).props.onPost();h.unmount();wait.resolve(true);await settle();assert.equal(h.afterUnmount,0);assert.equal(h.haptics.length,0)
})

test('source-backed echoes and AI comments retain the owning persona, exact quote and historical world',async()=>{
 const f=echoFixture(),first=makeComment(f.item.id,{author:f.author,body:'合成人物回应一'}),second=makeComment(f.item.id,{author:f.author,body:'合成人物回应二'}),own=makeComment(f.item.id,{body:'手动回复第二条',replyToCommentId:second.id})
 f.item.commentCount=3;f.item.commentPreview=[first,second,own]
 const h=await harness('serviceSocial.ts',async route=>route.startsWith('/v1/feed?')?json([f.item]):json([first,second,own])),ctx=makeContext(),people=[f.person]
 let state=h.render(ctx,people);await state.service.refresh();state=h.render(ctx,people)
 const p=state.posts[0];assert.equal(p.kind,'echo');assert.equal(p.author,f.person.id);assert.equal(p.authorName,f.author.displayName);assert.equal(p.world,'tide')
 assert.equal(p.quote,f.excerpt);assert.equal(p.sourceMemoryId,f.item.sourceMemoryId);assert.equal(p.sourceMemoryVersion,4)
 assert.deepEqual(Array.from(p.comments,c=>c.author),[f.person.id,f.person.id,'me']);assert.equal(p.comments[1].ai,true);assert.equal(p.comments[2].to,f.person.id);assert.equal(p.comments[2].toName,f.author.displayName)
 const moved=[{...f.person,world:'isles'}];h.render(ctx,moved);state=h.render(ctx,moved);assert.equal(state.posts[0].world,'tide')
 h.unmount()
})

test('a quote waits for its confirmed original, and removed or revised originals hide old AI immediately',async()=>{
 const f=echoFixture(),h=await harness('serviceSocial.ts',async()=>json([f.item])),ctx=makeContext()
 let people=[{...f.person,memories:[]}],state=h.render(ctx,people);await state.service.refresh();state=h.render(ctx,people);assert.equal(state.posts.length,0)
 people=[f.person];h.render(ctx,people);state=h.render(ctx,people);assert.equal(state.posts[0].quote,f.excerpt)
 people=[{...f.person,memories:[{...f.person.memories[0],serverVersion:5}]}];h.render(ctx,people);state=h.render(ctx,people);assert.equal(state.posts.length,0)
 people=[{...f.person,memories:[{...f.person.memories[0],body:'与返回引用不一致的原文'}]}];h.render(ctx,people);state=h.render(ctx,people);assert.equal(state.posts.length,0)
 people=[];h.render(ctx,people);state=h.render(ctx,people);assert.equal(state.posts.length,0);h.unmount()
})

test('foreign persona comments and malformed echo provenance never fall back to the current user',async()=>{
 for(const mode of ['foreign-comment','foreign-post','mismatched-source','missing-world']){
  const f=echoFixture(),other=randomUUID()
  if(mode==='foreign-comment'){const c=makeComment(f.item.id,{author:{...f.author,personId:other}});f.item.commentCount=1;f.item.commentPreview=[c]}
  if(mode==='foreign-post')f.item.author={...f.author,personId:other}
  if(mode==='mismatched-source')f.item.sourceMemory.version=3
  if(mode==='missing-world')delete f.item.worldSnapshot
  const h=await harness('serviceSocial.ts',async()=>json([f.item])),ctx=makeContext(),people=[f.person]
  const state=h.render(ctx,people);await state.service.refresh();assert.equal(h.render(ctx,people).posts.length,0);h.unmount()
 }
})

test('reply intents bind the exact comment UUID, even when the same persona and text are repeated',async()=>{
 const f=echoFixture(),a=makeComment(f.item.id,{author:f.author,body:'人物甲评论'}),b=makeComment(f.item.id,{author:f.author,body:'人物乙评论'}),comments=[a,b],saved=new Map(),requests=[]
 f.item.commentCount=2;f.item.commentPreview=[a,b]
 const h=await harness('serviceSocial.ts',async(route,init)=>{
  if(route.startsWith('/v1/feed?'))return json([{...f.item,commentCount:comments.length,commentPreview:comments.slice(-3)}])
  if(init.method!=='POST')return json(comments)
  const body=JSON.parse(init.body);requests.push({body,key:init.headers.get('Idempotency-Key')})
  let result=saved.get(body.replyToCommentId)
  if(!result){result=makeComment(f.item.id,{body:body.body,replyToCommentId:body.replyToCommentId});saved.set(body.replyToCommentId,result);comments.push(result)}
  if(requests.length===1)throw Error('Lost exact-target acknowledgement')
  return json(result)
 }),ctx=makeContext(),people=[f.person]
 let state=h.render(ctx,people);await state.service.refresh();state=h.render(ctx,people);const id=state.posts[0].id
 assert.equal(await state.service.comment(id,'同一段手动文字',a.id),false)
 assert.equal(await state.service.comment(id,'同一段手动文字',b.id),true);await settle()
 assert.equal(await state.service.comment(id,'同一段手动文字',a.id),true);await settle()
 assert.equal(requests[0].body.replyToCommentId,a.id);assert.equal(requests[1].body.replyToCommentId,b.id)
 assert.notEqual(requests[0].key,requests[1].key);assert.notEqual(requests[0].body.clientCommentId,requests[1].body.clientCommentId)
 assert.equal(requests[0].key,requests[2].key);assert.equal(requests[0].body.clientCommentId,requests[2].body.clientCommentId)
 assert.equal(await state.service.comment(id,'不可猜测目标',randomUUID()),false);assert.equal(requests.length,3);h.unmount()
})

test('an older in-flight AI comment read cannot revive an echo after a newer source withdrawal read',async()=>{
 const f=echoFixture(),wait=defer(),entered=defer(),c=makeComment(f.item.id,{author:f.author});f.item.commentCount=1;f.item.commentPreview=[c]
 let visible=true
 const h=await harness('serviceSocial.ts',async route=>{
  if(route.startsWith('/v1/feed?'))return json(visible?[f.item]:[])
  entered.resolve();return wait.promise
 }),ctx=makeContext(),people=[f.person],state=h.render(ctx,people)
 const older=state.service.refresh();await entered.promise;visible=false;await state.service.refresh();assert.equal(h.render(ctx,people).posts.length,0)
 wait.resolve(json([c]));await older;assert.equal(h.render(ctx,people).posts.length,0);h.unmount()
})

test('render-time original withdrawal prevents a stale echo control from submitting even before effect cleanup',async()=>{
 const f=echoFixture(),ctx=makeContext();let posts=0
 const h=await harness('serviceSocial.ts',async(route,init)=>{
  if(init.method==='POST'){posts++;throw Error('A known withdrawn original must not submit')}
  return json([f.item])
 }),state=h.render(ctx,[f.person]);await state.service.refresh();const id=h.render(ctx,[f.person]).posts[0].id
 h.renderWithoutEffects(ctx,[{...f.person,memories:[]}]);assert.equal(await state.service.comment(id,'迟到点击'),false);assert.equal(posts,0);h.unmount()
})

function displayedEcho(index=0){
 const f=echoFixture(), person={...f.person,id:f.person.id+index,memoryReadState:'ready',
  memories:[{...f.person.memories[0],id:f.person.memories[0].id+index,personServerId:f.person.serverId}]}
 const post={id:42+index,serverId:f.item.id,kind:'echo',author:person.id,personServerId:person.serverId,text:'回响',quote:f.excerpt,
  sourceMemoryId:f.item.sourceMemoryId,sourceMemoryVersion:4,images:[],at:Date.now(),likes:[],comments:[]}
 return {person,post}
}

test('only a live echo with its matching owner and confirmed edition can open the source in place',async()=>{
 const {person,post}=displayedEcho()
 const h=await harness('moments.tsx'),input={...props,people:[person],posts:[post],memoryService:{}}
 const button=options=>{
  const element=nodes(h.render(options)).find(node=>node.type.name==='PostItem')
  return element&&nodes(h.renderType(element.type,element.props)).find(node=>node.type==='button'&&node.props['aria-haspopup']==='dialog')
 }
 const reader=options=>nodes(h.render(options)).find(node=>node.type==='MemoryReader')
 const open=()=>button(input).props.onClick({currentTarget:{focus(options){assert.equal(options.preventScroll,true)}}})
 open()
 const view=reader(input)
 assert.equal(view.props.memory,person.memories[0])
 assert.equal(view.props.service,input.memoryService)
 assert.equal(view.props.echoExcerpt,post.quote)
 assert.equal(view.props.personId,person.serverId)
 assert.equal(view.props.onWriteLetter,undefined)
 view.props.onClose()
 assert.equal(reader(input),undefined)
 const stale=h.renderWithoutEffects({...input,postDraft:h.sessionDraft('fixture'),people:[{...person,memories:[]}]})
 assert.equal(nodes(stale).some(n=>n.type.name==='PostItem'),false,'An invalidated echo cannot fall back to the cached excerpt')
 h.flushEffects()
 const preview={...input,memoryService:undefined,posts:[{...post,serverId:undefined,sourceMemoryId:undefined}]}
 assert.ok(find(h.render(preview),n=>n.type.name==='PostItem'))
 assert.equal(button(preview),undefined)
 for(const change of [{memoryService:undefined},{readStatus:'error'},{echoStatus:'error'},{echoStatus:'loading'},
    {people:[{...person,memories:[]}]},
    {people:[{...person,memoryReadState:'loading'}]},
    {people:[{...person,memories:[{...person.memories[0],personServerId:randomUUID()}]}]},
    ...[{kind:'mine'},{serverId:undefined},{sourceMemoryVersion:5},{personServerId:randomUUID()},
       {sourceMemoryId:undefined},{quote:'不属于此篇的引文'}].map(patch=>({posts:[{...post,...patch}]}))]){
  open()
  assert.equal(reader({...input,...change}),undefined)
  assert.equal(button({...input,...change}),undefined)
  assert.equal(reader(input),undefined)
 }
 open()
 assert.equal(reader({...input,memoryService:{}}),undefined)
 assert.equal(reader(input),undefined)
 open()
 assert.equal(reader({...input,posts:[]}),undefined)
 assert.equal(reader(input),undefined)
 h.unmount()
})

test('an unrelated memory failure keeps a verified echo open, while the affected owner immediately loses access',async()=>{
 const a=displayedEcho(),b=displayedEcho(1),h=await harness('moments.tsx')
 let attempts=0
 const input={...props,posts:[a.post,b.post],memoryService:{},echoStatus:'ready',onRetryRead:()=>{attempts++}}
 const partial=state=>({...input,readStatus:state,people:[a.person,{...b.person,memoryReadState:state}]})
 const rows=tree=>nodes(tree).filter(n=>n.type.name==='PostItem')
 const reader=tree=>nodes(tree).find(n=>n.type==='MemoryReader')
 const loading=h.render(partial('loading'))
 assert.deepEqual(rows(loading).map(n=>n.props.p.id),[a.post.id])
 rows(loading)[0].props.onReadEcho()
 assert.equal(reader(h.render(partial('loading'))).props.personId,a.person.serverId)
 const failed=h.render(partial('error'))
 assert.deepEqual(rows(failed).map(n=>n.props.p.id),[a.post.id])
 assert.equal(reader(failed).props.personId,a.person.serverId)
 const withdrawn=h.renderWithoutEffects({...input,postDraft:h.sessionDraft('fixture'),readStatus:'error',
  people:[{...a.person,memoryReadState:'error'},b.person]})
 assert.equal(reader(withdrawn),undefined)
 assert.deepEqual(rows(withdrawn).map(n=>n.props.p.id),[b.post.id])
 h.flushEffects()
 const recovered=h.render(partial('error'))
 assert.equal(reader(recovered),undefined)
 find(recovered,n=>n.type==='button'&&n.props.onClick===input.onRetryRead).props.onClick()
 assert.equal(attempts,1)
 const ready=h.render({...input,readStatus:'ready',people:[a.person,b.person]})
 assert.equal(rows(ready).length,2)
 assert.equal(nodes(ready).some(n=>n.props.onClick===input.onRetryRead),false)
 h.unmount()
})

test('clicking two comments by the same AI persona preserves separate original drafts and sends the exact target',async()=>{
 const f=echoFixture(),a=randomUUID(),b=randomUUID(),seen=[]
 const post={id:42,kind:'echo',author:f.person.id,text:'回响',quote:f.excerpt,images:[],at:Date.now(),world:'tide',likes:[],comments:[{id:71,serverId:a,author:f.person.id,authorName:'原称呼',text:'第一条回应',ai:true,at:Date.now()},{id:72,serverId:b,author:f.person.id,authorName:'原称呼',text:'第二条回应',ai:true,at:Date.now()}]}
 const h=await harness('moments.tsx'),input={...props,people:[f.person],posts:[post],onComment:(...args)=>{seen.push(args);return false}}
 const click=(body)=>{
  const tree=h.render(input),element=find(tree,n=>typeof n.type==='function'&&n.type.name==='PostItem'),row=h.renderType(element.type,element.props)
  find(row,n=>n.type==='button'&&nodes(n).some(child=>child.props.children?.includes?.(body))).props.onClick()
 }
 click('第一条回应');let tree=h.render(input)
 find(tree,n=>n.type==='input'&&n.props['aria-label']==='moments.reply.ph').props.onChange({target:{value:'给第一条的草稿'}})
 tree=h.render(input);find(tree,n=>n.type==='button'&&n.props['aria-label']==='common.close').props.onClick()
 click('第二条回应');tree=h.render(input);assert.equal(find(tree,n=>n.type==='input'&&n.props['aria-label']==='moments.reply.ph').props.value,'')
 find(tree,n=>n.type==='input'&&n.props['aria-label']==='moments.reply.ph').props.onChange({target:{value:'给第二条的草稿'}})
 tree=h.render(input);find(tree,n=>n.type==='button'&&n.props.children==='talk.send').props.onClick();await settle();assert.equal(seen[0][3],b)
 tree=h.render(input);find(tree,n=>n.type==='button'&&n.props['aria-label']==='common.close').props.onClick();click('第一条回应');tree=h.render(input)
 assert.equal(find(tree,n=>n.type==='input'&&n.props['aria-label']==='moments.reply.ph').props.value,'给第一条的草稿')
 find(tree,n=>n.type==='button'&&n.props.children==='talk.send').props.onClick();await settle();assert.equal(seen[1][3],a)
 const element=find(h.render(input),n=>typeof n.type==='function'&&n.type.name==='PostItem'),row=h.renderType(element.type,element.props)
 assert.equal(find(row,n=>n.type==='Lens').props.world,'tide','Historical echo lens must not follow the person current world')
 h.unmount()
})

test('generation failures prompt once, can reappear on entry, and stop offering retries after permission/source loss',async()=>{
 const id=randomUUID(),ctx=makeContext(),people=[];let allowed=true,gets=0
 const h=await harness('serviceSocial.ts',async route=>{
  assert(route.startsWith('/v1/feed?'));gets++
  return new Response(JSON.stringify({data:[],meta:{nextCursor:null,generationStatus:{pending:0,failed:allowed?1:0,retryableJobIds:allowed?[id]:[]}}}))
 },new Map(),{fakeTimers:true})
 let state=h.render(ctx,people);await state.service.refresh();state=h.render(ctx,people);assert(state.noticeAction);assert.equal(!!state.notice,true);const initialNoticeId=state.noticeId
 h.fireTimers(8000);state=h.render(ctx,people);assert.equal(state.notice,null)
 await state.service.refresh();state=h.render(ctx,people);assert.equal(state.notice,null,'Polling must not continually reopen the same notice')
 await state.service.refresh(true);state=h.render(ctx,people);assert(state.noticeAction);assert.notEqual(state.noticeId,initialNoticeId);const oldAction=state.noticeAction
 allowed=false;await state.service.refresh();state=h.render(ctx,people);assert.equal(state.noticeAction,undefined);assert.equal(state.notice,null)
 const before=gets;oldAction.onClick();await settle();assert.equal(gets,before);h.unmount()
})

test('the original failure action retries only current job versions, deduplicates taps and retains an unknown request key',async()=>{
 const id=randomUUID(),ctx=makeContext(),people=[],requests=[],wait=defer(),entered=defer();let accepted=false,jobGets=0
 const job={id,kind:'memory_echo',state:'failed',version:3,failure:{code:'MODEL_TIMEOUT',retryable:true},updatedAt:now}
 const h=await harness('serviceSocial.ts',async(route,init)=>{
  if(route.startsWith('/v1/feed?'))return new Response(JSON.stringify({data:[],meta:{generationStatus:{pending:accepted?1:0,failed:accepted?0:1,retryableJobIds:accepted?[]:[id]}}}))
  if(!init.method){jobGets++;if(jobGets===1){entered.resolve();await wait.promise}return json(job)}
  requests.push({key:init.headers.get('Idempotency-Key'),match:init.headers.get('If-Match'),body:JSON.parse(init.body)})
  if(requests.length===1)throw Error('Unknown retry result')
  accepted=true;return json({...job,state:'queued',version:4,failure:undefined})
 }),state=h.render(ctx,people)
 await state.service.refresh();const retry=state.service.retryFailed();await entered.promise
 assert.equal(h.render(ctx,people).noticeAction.disabled,true);await state.service.retryFailed();assert.equal(jobGets,1)
 wait.resolve();await retry;assert(h.render(ctx,people).noticeAction)
 await state.service.retryFailed();assert.equal(requests.length,2);assert.equal(requests[0].key,requests[1].key);assert.equal(requests[0].match,'"v3"');assert.deepEqual(requests[0].body,{})
 assert.equal(h.render(ctx,people).noticeAction,undefined);h.unmount()
})

test('a late first memory read reveals its echo without dismissing an active retry',async()=>{
 const f=echoFixture(),ctx=makeContext(),id=randomUUID()
 const h=await harness('serviceSocial.ts',async()=>new Response(JSON.stringify({data:[f.item],meta:{nextCursor:null,generationStatus:{pending:0,failed:1,retryableJobIds:[id]}}})))
 const waiting=[{...f.person,memories:[],memoryReadState:'loading'}],ready=[{...f.person,memoryReadState:'ready'}]
 await h.render(ctx,waiting).service.refresh(true)
 assert.ok(h.render(ctx,waiting).noticeAction)
 assert.equal(h.render(ctx,waiting).posts.length,0)
 const owners=h.render(ctx,waiting).echoOwners
 assert.deepEqual([...owners],[f.person.serverId])
 h.render(ctx,ready)
 assert.equal(h.render(ctx,ready).echoOwners,owners)
 assert.equal(h.render(ctx,ready).posts.length,1)
 assert.ok(h.render(ctx,ready).noticeAction)
 h.render(ctx,[])
 assert.equal(h.render(ctx,[]).echoOwners.length,0)
 h.unmount()
})

test('a source invalidation while the failure action reads its job prevents even the retry POST',async()=>{
 const f=echoFixture(),id=randomUUID(),ctx=makeContext(),wait=defer(),entered=defer();let allowed=true,posts=0
 const people=[f.person],h=await harness('serviceSocial.ts',async(route,init)=>{
  if(route.startsWith('/v1/feed?'))return new Response(JSON.stringify({data:[],meta:{generationStatus:{pending:0,failed:allowed?1:0,retryableJobIds:allowed?[id]:[]}}}))
  if(init.method==='POST'){posts++;throw Error('Invalidated source must not retry')}
  entered.resolve();return wait.promise
 })
 const state=h.render(ctx,people);await state.service.refresh();const retry=state.service.retryFailed();await entered.promise
 allowed=false;h.render(ctx,[{...f.person,memories:[]}]);wait.resolve(json({id,kind:'memory_echo',state:'failed',version:2,failure:{code:'MODEL_TIMEOUT',retryable:true},updatedAt:now}));await retry
 assert.equal(posts,0);h.unmount()
})

test('the existing Toast keeps its default rendering while an optional retry action remains visible and clickable',async()=>{
 const quiet=await harness('toast.tsx',undefined,undefined,{calm:true})
 assert.equal(quiet.render({text:'寄件成功',action:{label:'查看回执',onClick:()=>{}}}).props.style.animation,'none')
 quiet.unmount()
 const h=await harness('toast.tsx');let calls=0
 let tree=h.render({text:'普通消息',dark:false})
 assert.equal(tree.props.style,undefined);assert.equal(nodes(tree).filter(node=>node.type==='button').length,0);assert.equal(tree.props.children.props.children,'普通消息')
 tree=h.render({text:'回响未完成',action:{label:'重试',onClick:()=>calls++}})
 assert.equal(tree.props.style.animationDuration,'8s')
 const button=find(tree,node=>node.type==='button');assert.match(button.props.className,/pointer-events-auto/);assert.equal(button.props.children,'重试');button.props.onClick();assert.equal(calls,1)
 tree=h.render({text:'回响未完成',action:{label:'重试',onClick:()=>calls++,disabled:true}});assert.equal(find(tree,node=>node.type==='button').props.disabled,true);h.unmount()
})

test('a retry denied by the AI purpose directs the user to AI permission instead of text storage',async()=>{
 const id=randomUUID(),ctx=makeContext(),people=[];let allowed=true
 const h=await harness('serviceSocial.ts',async(route,init)=>{
  if(route.startsWith('/v1/feed?'))return new Response(JSON.stringify({data:[],meta:{generationStatus:{pending:0,failed:allowed?1:0,retryableJobIds:allowed?[id]:[]}}}))
  if(!init.method)return json({id,kind:'memory_echo',state:'failed',version:2,failure:{code:'MODEL_TIMEOUT',retryable:true},updatedAt:now})
  allowed=false;return denied(403,'AI_PERMISSION_REQUIRED')
 }),state=h.render(ctx,people)
 await state.service.refresh();await state.service.retryFailed();const current=h.render(ctx,people)
 assert.match(current.notice,/隐私与 AI 说明/);assert.match(current.notice,/AI 对话与记忆/);assert(!current.notice.includes('文字保存'));assert.equal(current.noticeAction,undefined);h.unmount()
})

const photoSource=label=>'data:image/jpeg;base64,'+Buffer.from('synthetic-jpeg-'+label).toString('base64')
const photoDescriptor=(id=randomUUID(),version=2)=>({id,version,mimeType:'image/webp',byteSize:4,width:640,height:480})
function photoWire(options={}){
 const calls=[],allocations=new Map(),resources=new Map(),savedPosts=new Map();let uploadFailure=!!options.failSecondUpload,postFailure=!!options.losePost
 const fetcher=async(route,init={})=>{
  const headers=new Headers(init.headers),body=typeof init.body==='string'?JSON.parse(init.body):init.body
  calls.push({route,method:init.method??'GET',key:headers.get('Idempotency-Key'),headers,body})
  if(route==='/v1/media'&&init.method==='POST'){
   let resource=allocations.get(headers.get('Idempotency-Key'))
   if(!resource){const id=randomUUID(),slot=randomUUID();resource={input:body,slot,id,status:'awaiting_upload',position:resources.size};resources.set(id,resource);allocations.set(headers.get('Idempotency-Key'),resource)}
   assert.equal(JSON.stringify(resource.input),JSON.stringify(body));return json({media:dto(resource),upload:{id:resource.slot,method:'PUT',url:'/v1/media/'+resource.id+'/uploads/'+resource.slot,requiredHeaders:{'Content-Type':body.mimeType},expiresAt:new Date(Date.now()+(options.expiredFirst&&resource.position===0?-60000:60000)).toISOString()}})
  }
  const match=/^\/v1\/media\/([a-f0-9-]+)(?:\/(.*))?$/.exec(route)
  if(match){const resource=resources.get(match[1]);assert(resource,'An upload must be allocated before it is used')
   if(match[2]?.startsWith('uploads/')){
    assert.equal(init.method,'PUT');assert(init.body instanceof Blob);assert.equal(headers.get('Content-Type'),resource.input.mimeType)
    if(options.authorizationChangedFirst&&resource.position===0)return denied(409,'AUTHORIZATION_CHANGED')
    const bytes=await init.body.arrayBuffer(),hash=Buffer.from(await crypto.subtle.digest('SHA-256',bytes)).toString('hex');assert.equal(hash,resource.input.sha256);assert.equal(bytes.byteLength,resource.input.byteSize)
    if(resource.position===1&&uploadFailure){uploadFailure=false;throw new TypeError('Synthetic interrupted upload')}
    resource.uploaded=true;return new Response(null,{status:204})
   }
   if(match[2]==='complete'){assert.equal(body.uploadSlotId,resource.slot);if(!resource.uploaded)return denied(409,'MEDIA_UPLOAD_NOT_COMPLETE');resource.status='ready';return json(dto(resource))}
   if(!match[2])return options.denyMediaAfterPost&&savedPosts.size?denied(403,'PHOTO_STORAGE_PERMISSION_REQUIRED'):json(dto(resource))
  }
  if(route==='/v1/posts'&&init.method==='POST'){
   assert(body.mediaIds.every(id=>resources.get(id)?.status==='ready'));let value=savedPosts.get(body.clientPostId)
   if(!value){value=makePost({body:body.body,mediaIds:body.mediaIds,media:body.mediaIds.map(id=>photoDescriptor(id))});savedPosts.set(body.clientPostId,value)}
   if(postFailure){postFailure=false;throw new TypeError('Synthetic lost publish acknowledgement')}
   return json(value)
  }
  if(route.startsWith('/v1/feed?'))return json([...savedPosts.values()])
  throw Error('Unexpected synthetic media route')
 }
 const dto=resource=>({id:resource.id,purpose:'post_attachment',status:resource.status,mimeType:resource.status==='ready'?'image/webp':resource.input.mimeType,byteSize:resource.status==='ready'?4:resource.input.byteSize,version:resource.status==='ready'?2:1,authorizationVersion:1,...(resource.status==='ready'?{width:640,height:480}:{}),createdAt:now,updatedAt:now})
 return {fetcher,calls,allocations,resources,savedPosts}
}

test('ordered photo upload uses actual bytes, pure-image posts and only owned metadata, without an AI request',async()=>{
 const wire=photoWire(),ctx=makeContext(),storage=new Map(),h=await harness('serviceSocial.ts',wire.fetcher,storage),state=h.render(ctx,[])
 assert.equal(await state.service.post('',[photoSource('one'),photoSource('two')]),true)
 const p=h.render(ctx,[]).posts[0],sent=wire.calls.find(call=>call.route==='/v1/posts').body
 assert.equal(p.text,'');assert.equal(p.media.length,2);assert.equal(JSON.stringify(p.media.map(photo=>photo.id)),JSON.stringify(sent.mediaIds));assert.equal(p.images.length,0)
 assert(wire.calls.every(call=>call.headers.get('X-Xijie-Expected-Session')===ctx.sessionId))
 assert.equal(wire.calls.filter(call=>call.method==='PUT').length,2);assert.equal(wire.calls.filter(call=>call.route==='/v1/posts').length,1)
 assert(!wire.calls.some(call=>/generation|conversations/.test(call.route)));assert.equal(storage.size,0);h.unmount()
})

test('a partial photo failure preserves completed uploads and the original keys, then posts exactly once',async()=>{
 const wire=photoWire({failSecondUpload:true}),ctx=makeContext(),h=await harness('serviceSocial.ts',wire.fetcher),state=h.render(ctx,[]),sources=[photoSource('one'),photoSource('two')]
 assert.equal(await state.service.post('保留图稿',sources),false);assert.equal(wire.savedPosts.size,0);assert.equal(wire.resources.size,2)
 assert.equal(await state.service.post('保留图稿',sources),true);assert.equal(wire.resources.size,2);assert.equal(wire.savedPosts.size,1)
 const puts=wire.calls.filter(call=>call.method==='PUT');assert.equal(puts.filter(call=>call.route.includes([...wire.resources.keys()][0])).length,1)
 assert.equal(puts[1].key,puts[2].key);assert.equal(puts[1].route,puts[2].route)
 const confirmations=wire.calls.filter(call=>call.route.endsWith('/complete')&&call.route.includes([...wire.resources.keys()][1]))
 assert.equal(confirmations.length,2)
 assert.equal(confirmations[0].key,confirmations[1].key)
 assert.ok(wire.calls.indexOf(confirmations[0])<wire.calls.indexOf(puts[2]))
 h.unmount()
})

test('pause and an upload timeout both keep the editor usable without sending until a deliberate retry',async t=>{
 for(const mode of ['pause','timeout'])await t.test(mode,async()=>{
  const ctx=makeContext(),wire=photoWire(),waiting=defer(),held=defer()
  let interrupted=false
  const api=await harness('serviceSocial.ts',async(path,init)=>{
   const result=await wire.fetcher(path,init)
   if(init.method==='PUT'&&!interrupted){
    interrupted=true
    waiting.resolve(init.signal)
    if(mode==='pause')await held.promise
    else await new Promise((_,reject)=>init.signal.addEventListener('abort',()=>reject(init.signal.reason),{once:true}))
   }
   return result
  },new Map(),{fakeTimers:true})
  const ui=await harness('moments.tsx',undefined,new Map(),{photoReader:async file=>photoSource(file.name)})
  const session=await harness('moments.tsx')
  const draft=session.sessionDraft('account.'+ctx.accountId,ctx.accountId)
  await settle()
  const input={...props,postDraft:draft,onPost:api.render(ctx,[]).service.post}
  const form=()=>composer(ui.render(input))
  const button=label=>{
   const page=form()
   return find(ui.renderType(page.type,page.props).props.footer,n=>n.type==='button'&&n.props.children===label).props
  }
  find(ui.render(input),node=>node.props['aria-label']==='moments.post').props.onClick()
  form().props.onText('两张照片')
  await form().props.onAddPhotos([{name:'one'},{name:'two'}])
  const originals=draft.read().images
  form().props.onPost()
  const signal=await waiting.promise
  assert.equal(draft.read().transfer.index,0)
  if(mode==='pause'){button('暂停').onClick();held.resolve()}
  else api.fireTimers(30000)
  assert.equal(signal.aborted,true)
  await settle()
  assert.equal(draft.read().posting,false)
  assert.equal(draft.read().text,'两张照片')
  assert.equal(draft.read().images,originals)
  assert.equal(wire.savedPosts.size,0)
  assert.equal(wire.calls.some(call=>call.route.endsWith('/complete')),false)
  assert.equal(api.render(ctx,[]).notice,null)
  api.dispatch('online');api.dispatch('focus');await settle()
  assert.equal(wire.savedPosts.size,0)
  const retry=button(mode==='pause'?'继续发表':'重试发表')
  assert.equal(retry.disabled,false)
  retry.onClick();retry.onClick()
  for(let i=0;i<200&&draft.read().posting;i++)await new Promise(resolve=>setTimeout(resolve,2))
  assert.equal(wire.savedPosts.size,1)
  assert.equal(wire.calls.filter(call=>call.method==='PUT').length,2)
  assert.equal(wire.calls.filter(call=>call.route==='/v1/posts').length,1)
  assert.deepEqual([...wire.savedPosts.values()][0].mediaIds,[...wire.resources.keys()])
  assert.equal(draft.read().images.length,0)
  ui.unmount();session.unmount();api.unmount()
 })
})

test('nine photos preserve all ordered identities and a tenth photo is rejected before any upload',async()=>{
 const wire=photoWire(),ctx=makeContext(),h=await harness('serviceSocial.ts',wire.fetcher),state=h.render(ctx,[]),sources=Array.from({length:9},(_,index)=>photoSource('photo-'+index))
 assert.equal(await state.service.post('',sources),true);assert.equal(wire.resources.size,9);assert.equal(h.render(ctx,[]).posts[0].media.length,9)
 const before=wire.calls.length;assert.equal(await state.service.post('',[...sources,photoSource('ten')]),false);assert.equal(wire.calls.length,before);h.unmount()
})

test('a confirmed expired upload allocates a fresh sub-intent on manual retry without changing its post target',async()=>{
 const wire=photoWire({expiredFirst:true}),ctx=makeContext(),h=await harness('serviceSocial.ts',wire.fetcher),state=h.render(ctx,[]),sources=[photoSource('slot-expiry')]
 assert.equal(await state.service.post('到期草稿',sources),false);assert.equal(wire.calls.filter(call=>call.method==='PUT').length,0)
 assert.equal(await state.service.post('到期草稿',sources),true)
 const allocations=wire.calls.filter(call=>call.route==='/v1/media');assert.equal(allocations.length,2);assert.notEqual(allocations[0].key,allocations[1].key)
 assert.equal(allocations[0].body.target.id,allocations[1].body.target.id);assert.equal(wire.savedPosts.size,1);h.unmount()
})

test('pre-submit authorization changes retire only the upload allocation and keep the parent post key and target',async()=>{
 const wire=photoWire({authorizationChangedFirst:true}),ctx=makeContext(),storage=new Map(),h=await harness('serviceSocial.ts',wire.fetcher,storage),state=h.render(ctx,[]),sources=[photoSource('reauthorized')]
 assert.equal(await state.service.post('照片再次允许后手动重试',sources),false);assert.equal(wire.savedPosts.size,0)
 const originalIntent=JSON.parse([...storage].find(([key])=>key.startsWith('xijie.social.intent.'))[1])
 assert.equal(await state.service.post('照片再次允许后手动重试',sources),true)
 const allocations=wire.calls.filter(call=>call.route==='/v1/media'),posted=wire.calls.find(call=>call.route==='/v1/posts')
 assert.equal(allocations.length,2);assert.notEqual(allocations[0].key,allocations[1].key);assert.equal(allocations[0].body.target.id,allocations[1].body.target.id)
 assert.equal(posted.body.clientPostId,originalIntent.clientId);assert.equal(posted.key,originalIntent.key);h.unmount()
})

test('lost photo publish acknowledgements reuse uploads across remount while changed captions create a new target',async()=>{
 const wire=photoWire({losePost:true,denyMediaAfterPost:true}),ctx=makeContext(),storage=new Map(),sources=[photoSource('one')]
 let h=await harness('serviceSocial.ts',wire.fetcher,storage),state=h.render(ctx,[])
 assert.equal(await state.service.post('原图文',sources),false);const original=wire.calls.find(call=>call.route==='/v1/posts')
 assert(![...storage].some(([key,value])=>key.includes('原图文')||value.includes('原图文')||value.includes(sources[0])||value.includes('readProof')))
 h.unmount();h=await harness('serviceSocial.ts',wire.fetcher,storage);state=h.render(ctx,[])
 assert.equal(await state.service.post('原图文',sources),true);assert.equal(wire.resources.size,1);assert.equal(wire.calls.filter(call=>call.method==='PUT').length,1)
 assert(!wire.calls.some(call=>call.method==='GET'&&call.route.startsWith('/v1/media/')),'Unknown post submission replays Social before any newly denied Media read')
 const same=wire.calls.filter(call=>call.route==='/v1/posts')[1];assert.equal(original.key,same.key);assert.equal(original.body.clientPostId,same.body.clientPostId)
 assert.equal(await state.service.post('新的文案',sources),true);assert.equal(wire.resources.size,2)
 const changed=wire.calls.filter(call=>call.route==='/v1/posts')[2];assert.notEqual(changed.body.clientPostId,original.body.clientPostId);assert.notEqual(changed.body.mediaIds[0],original.body.mediaIds[0]);h.unmount()
})

test('an opted-in photo draft replays its exact post from another tab after a lost receipt', async () => {
 const wire = photoWire({ losePost: true, denyMediaAfterPost: true })
 const context = makeContext(), photos = [photoSource('red'), photoSource('blue')], text = '保留两张照片的顺序'
 let remembered
 const remember = async identity => { remembered = structuredClone(identity); return true }
 const firstTab = await harness('serviceSocial.ts', wire.fetcher)
 const first = firstTab.render(context, []).service
 assert.equal(await first.post(text, photos, { remember }), false)
 assert.equal(wire.savedPosts.size, 1)
 assert.match(remembered.fingerprint, /^[0-9a-f]{64}$/)
 assert(!JSON.stringify(remembered).includes(text))
 const otherTab = await harness('serviceSocial.ts', wire.fetcher)
 assert.equal(await otherTab.render(context, []).service.post(text, photos, { previous: remembered, remember }), true)
 const posts = wire.calls.filter(call => call.route === '/v1/posts')
 assert.equal(posts[0].key, posts[1].key)
 assert.deepEqual(posts[0].body, posts[1].body)
 assert.equal(wire.calls.filter(call => call.method === 'PUT').length, 2)
 assert.equal(wire.savedPosts.size, 1)
 // Starting another draft in the original tab must remain a deliberate new post.
 assert.equal(await first.post(text, photos, { remember }), true)
 assert.equal(wire.savedPosts.size, 2)
 const previous = remembered
 assert.equal(await first.post(text, [...photos].reverse(), { previous, remember }), true)
 assert.notEqual(remembered.fingerprint, previous.fingerprint)
 assert.notEqual(remembered.clientId, previous.clientId)
 assert.equal(wire.savedPosts.size, 3)
 firstTab.unmount(); otherTab.unmount()
})

test('a local conflict before sending an opted-in post prevents any social submission', async () => {
 const wire = photoWire(), context = makeContext()
 const tab = await harness('serviceSocial.ts', wire.fetcher)
 const social = tab.render(context, []).service
 assert.equal(await social.post('冲突的本机草稿', [], { remember: async () => false }), false)
 assert(!wire.calls.some(call => call.route === '/v1/posts'))
 tab.unmount()
})

test('different image contents with the same caption have separate post identities',async()=>{
 const wire=photoWire(),ctx=makeContext(),h=await harness('serviceSocial.ts',wire.fetcher),state=h.render(ctx,[])
 assert.equal(await state.service.post('同一文案',[photoSource('first')]),true);assert.equal(await state.service.post('同一文案',[photoSource('second')]),true)
 const posts=wire.calls.filter(call=>call.route==='/v1/posts');assert.notEqual(posts[0].body.clientPostId,posts[1].body.clientPostId);assert.notEqual(posts[0].key,posts[1].key);h.unmount()
})

test('photo permission is independent: rejected upload keeps text posts and directs to private photo permission',async()=>{
 const item=makePost(),ctx=makeContext(),h=await harness('serviceSocial.ts',async(route)=>route.startsWith('/v1/feed?')?json([item]):denied(403,'PHOTO_STORAGE_PERMISSION_REQUIRED')),state=h.render(ctx,[])
 await state.service.refresh();assert.equal(await state.service.post('照片草稿',[photoSource('one')]),false)
 const after=h.render(ctx,[]);assert.equal(after.posts.length,1);assert.match(after.notice,/隐私与 AI 说明/);assert.match(after.notice,/私人动态照片/);assert(!after.notice.includes('AI 文字'));h.unmount()
})

test('media descriptor order, bounds and post ownership are validated before showing photos',async()=>{
 for(const mode of ['mismatched-order','too-many','invalid-size','non-user']){
  const a=photoDescriptor(),b=photoDescriptor(),item=makePost({mediaIds:[a.id,b.id],media:[a,b]})
  if(mode==='mismatched-order')item.media.reverse()
  if(mode==='too-many'){item.media=Array.from({length:10},()=>photoDescriptor());item.mediaIds=item.media.map(v=>v.id)}
  if(mode==='invalid-size')item.media[0].byteSize=1024*1024+1
  if(mode==='non-user')item.kind='world_notice'
  const ctx=makeContext(),h=await harness('serviceSocial.ts',async()=>json([item])),state=h.render(ctx,[]);await state.service.refresh();assert.equal(h.render(ctx,[]).posts.length,0);h.unmount()
 }
})

test('private reads exchange a fresh proof for exact owned bytes and reject off-origin content paths',async()=>{
 const descriptor=photoDescriptor(),ctx=makeContext(),post=makePost({body:'照片',mediaIds:[descriptor.id],media:[descriptor]}),proof='c3ludGhldGlj.'+'A'.repeat(43),calls=[];let external=false
 const h=await harness('serviceSocial.ts',async(route,init)=>{
  calls.push({route,init});if(route.startsWith('/v1/feed?'))return json([post])
  if(route.endsWith('/read-url')){assert.equal(JSON.parse(init.body).target.id,post.id);return json({mode:'authorized_stream',url:external?'https://untrusted.example/photo':'/v1/media/'+descriptor.id+'/content',expiresAt:new Date(Date.now()+60000).toISOString(),authorizationVersion:1,readProof:proof})}
  assert.equal(init.headers.get('X-Media-Read-Proof'),proof);return new Response(new Blob(['webp'],{type:'image/webp'}))
 }),state=h.render(ctx,[]);await state.service.refresh();const p=h.render(ctx,[]).posts[0]
 const blob=await state.service.readPhoto(p.id,p.media[0],new AbortController().signal);assert.equal(blob.size,4);assert.equal(blob.type,'image/webp')
 assert(calls.every(({init})=>init.credentials==='same-origin'&&init.cache==='no-store'&&init.headers.get('X-Xijie-Expected-Session')===ctx.sessionId))
 external=true;const before=calls.length;await assert.rejects(state.service.readPhoto(p.id,p.media[0],new AbortController().signal));assert.equal(calls.length,before+1);h.unmount()
})

test('an account change during media allocation cannot upload bytes, persist a receipt, or post for the new account',async()=>{
 const wait=defer(),entered=defer(),a=makeContext(),b=makeContext(),storage=new Map();let calls=0
 const h=await harness('serviceSocial.ts',async()=>{calls++;entered.resolve();return wait.promise},storage),state=h.render(a,[]),writing=state.service.post('旧账号图稿',[photoSource('one')])
 await entered.promise;h.renderWithoutEffects(b,[]);wait.resolve(denied(401,'UNAUTHENTICATED'));assert.equal(await writing,false);assert.equal(calls,1)
 assert.equal(h.render(b,[]).posts.length,0);assert(![...storage.values()].some(value=>value.includes('mediaId')));h.unmount()
})

test('delete acknowledgement loss retries the same post version and intent before removing the local photo',async()=>{
 const descriptor=photoDescriptor(),item=makePost({mediaIds:[descriptor.id],media:[descriptor]}),ctx=makeContext(),deletes=[]
 const h=await harness('serviceSocial.ts',async(route,init)=>{
  if(route.startsWith('/v1/feed?'))return json([item])
  assert.equal(init.method,'DELETE');deletes.push({key:init.headers.get('Idempotency-Key'),version:init.headers.get('If-Match')});if(deletes.length===1)throw Error('Lost deletion acknowledgement')
  return json({id:item.id,version:2,removedAt:now})
 }),state=h.render(ctx,[]);await state.service.refresh();const id=h.render(ctx,[]).posts[0].id
 assert.equal(await state.service.remove(id,1),false);assert.equal(h.render(ctx,[]).posts.length,1)
 assert.equal(await state.service.remove(id,1),true);assert.equal(h.render(ctx,[]).posts.length,0);assert.deepEqual(deletes[0],deletes[1]);h.unmount()
})

test('photo selection preserves order and a closed sheet draft, and cannot update after unmount',async()=>{
 const first=defer(),second=defer(),entered=defer();let calls=0
 const h=await harness('moments.tsx',undefined,new Map(),{photoReader:()=>{entered.resolve();return calls++===0?first.promise:second.promise}}),input={...props,onPost:async()=>false}
 let tree=h.render(input);find(tree,n=>n.type==='button'&&n.props['aria-label']==='moments.post').props.onClick();tree=h.render(input)
 const reading=composer(tree).props.onAddPhotos([{name:'first'},{name:'second'}]);await entered.promise
 composer(h.render(input)).props.onClose();first.resolve('data:first');second.resolve('data:second');await reading
 find(h.render(input),n=>n.type==='button'&&n.props['aria-label']==='继续编辑动态').props.onClick();tree=h.render(input)
 assert.equal(JSON.stringify(composer(tree).props.imgs),JSON.stringify(['data:first','data:second']))
 const late=defer(),h2=await harness('moments.tsx',undefined,new Map(),{photoReader:()=>late.promise});let next=h2.render(input);find(next,n=>n.type==='button'&&n.props['aria-label']==='moments.post').props.onClick();next=h2.render(input)
 const work=composer(next).props.onAddPhotos([{name:'late'}]);h2.unmount();late.resolve('data:late');await work;assert.equal(h2.afterUnmount,0);h.unmount()
})

test('the photo gallery uses the original Sheet and owned delete requires confirmation with the captured version',async()=>{
 const photos=[photoDescriptor(),photoDescriptor()],post={id:40,serverVersion:7,kind:'mine',author:'me',text:'图片',images:[],media:photos,likes:[],comments:[],at:Date.now()},seen=[]
 const h=await harness('moments.tsx'),input={...props,posts:[post],readPhoto:async()=>new Blob(),onRemove:async(...args)=>{seen.push(args);return false}}
 let tree=h.render(input),item=find(tree,node=>typeof node.type==='function'&&node.type.name==='PostItem');item.props.onPhoto(1);tree=h.render(input)
 const gallery=openGallery(h,tree,'照片 2 / 2');assert.equal(find(gallery,node=>node.type==='PrivatePhoto').props.photo.id,photos[1].id)
 gallery.props.onClose();tree=h.render(input);item=find(tree,node=>typeof node.type==='function'&&node.type.name==='PostItem');item.props.onRemove();tree=h.render(input);assert.equal(seen.length,0)
 const confirm=find(tree,node=>node.type==='Sheet'&&node.props.title==='删除这条动态？');find(confirm.props.footer,node=>node.type==='button'&&node.props.children==='del.confirm').props.onClick();await settle();assert.equal(JSON.stringify(seen),JSON.stringify([[40,7]]));h.unmount()
})

test('the feed and gallery use the same local day and night art only for a built-in local world photo',async()=>{
 for(const night of [false,true]){
  const h=await harness('moments.tsx',undefined,new Map(),{night})
  for(const [kind,serverId,src,expected] of [
   ['world',undefined,'stock-tide',night?'night-tide':'day-tide'],
   ['echo',undefined,'stock-tide',night?'night-tide':'day-tide'],
   ['echo',undefined,'uploaded-photo','uploaded-photo'],
   ['mine',undefined,'stock-tide','stock-tide'],
   ['world','server-post','stock-tide','stock-tide'],
  ]){
   const post={id:1,kind,serverId,world:'tide',author:'world:tide',text:'',images:[src],likes:[],comments:[],at:Date.now()}
   const input={...props,posts:[post]}
   const item=find(h.render(input),node=>node.type.name==='PostItem')
   const thumbnail=find(h.renderType(item.type,item.props),node=>node.props['aria-label']==='查看第 1 张照片')
   assert.equal(find(thumbnail,node=>node.type==='img').props.src,expected)
   thumbnail.props.onClick()
   const gallery=openGallery(h,h.render(input),'照片 1 / 1')
   assert.equal(find(gallery,node=>node.type==='img').props.src,expected)
   gallery.props.onClose()
  }
  h.unmount()
 }
})

test('private photo bytes are lazy, revoked on leaving view or consent change, and late downloads stay fenced',async()=>{
 const observers=[],reads=[],waits=[defer(),defer(),defer()]
 class Observer{constructor(callback){this.callback=callback;observers.push(this)}observe(){}disconnect(){}}
 const h=await harness('PrivatePhoto.tsx',undefined,new Map(),{observer:Observer}),input={postId:2,photo:photoDescriptor(),read:async(...args)=>{reads.push(args);return waits[reads.length-1].promise},className:'photo',label:'查看照片'}
 const tree=h.renderWithoutEffects(input);tree.props.ref.current={};h.flushEffects();assert.equal(reads.length,0)
 observers[0].callback([{isIntersecting:true}]);h.render(input);assert.equal(reads.length,1);waits[0].resolve(new Blob(['first']));await settle();h.render(input);assert.equal(h.objectURLs.length,1)
 observers[0].callback([{isIntersecting:false}]);h.render(input);assert(h.revokedURLs.includes(h.objectURLs[0].value));assert(reads[0][2].aborted)
 observers[0].callback([{isIntersecting:true}]);h.render(input);assert.equal(reads.length,2);h.dispatch('xijie:consents-changed');h.render(input);assert(reads[1][2].aborted);assert.equal(reads.length,3)
 waits[1].resolve(new Blob(['late permission result']));await settle();assert.equal(h.objectURLs.length,1)
 h.unmount();waits[2].resolve(new Blob(['late after unmount']));await settle();assert.equal(h.objectURLs.length,1);assert.equal(h.afterUnmount,0)
})


test('a full or blocked device storage keeps the complete prior account snapshot', async () => {
 const code = ts.transpileModule(await readFile(new URL('../src/previewAccountStorage.ts', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
 }).outputText
 const saved = new Map()
 let fault, calls = 0
 const module = new vm.SourceTextModule(code, { context: vm.createContext({ DOMException, localStorage: {
  setItem(key, value) { calls++; if (fault) throw new DOMException(fault, fault); saved.set(key, value) },
 } }) })
 await module.link(() => assert.fail('unexpected runtime import')); await module.evaluate()
 const write = module.namespace.savePreviewAccount
 const first = { people: [{photos:['data:album']}], posts: [{images:['data:old']}] }
 assert.equal(write('account.A', first), undefined)
 for (const [name, expected] of [['QuotaExceededError', 'storage-full'], ['SecurityError', 'storage-unavailable']]) {
  fault = name; const priorCalls = calls
  assert.equal(write('account.A', {...first, posts: [{images:['data:new']}, ...first.posts]}), expected)
  assert.equal(calls, priorCalls + 1); assert.deepEqual(JSON.parse(saved.get('account.A')), first)
 }
})

test('a partial selection names each missing slot, blocks accidental publication and replaces just that slot', async () => {
 let record, publications = 0
 const device = {devicePostKey: () => 'key', DraftChanged: class extends Error {}, readDevicePost: async () => record,
  writeDevicePost: async (_key, _prior, next) => record = {...next, revision: randomUUID()}}
 const options = {device, photoReader: async file => {
  if (file.broken) throw Error('unreadable')
  return file.name
 }}
 const h = await harness('moments.tsx', undefined, new Map(), options)
 const draft = h.sessionDraft('account.a', 'a', 'login'); await settle()
 const input = {...props, postDraft: draft, onPost: () => { publications++; return true }}
 find(h.render(input), node => node.props['aria-label'] === 'moments.post').props.onClick()
 const form = () => composer(h.render(input)).props
 await form().onAddPhotos([{name:'first'}, {name:'family.jpg', broken:true}, {name:'third'}, {name:'lost.jpg', broken:true}])
 form().onPost(); await settle(); assert.equal(publications, 0)
 assert.deepEqual(Array.from(form().imgs), ['first', 'third'])
 let sheet = composer(h.render(input)); const tree = h.renderType(sheet.type, sheet.props)
 assert(find(tree, node => node.props.children === 'family.jpg')); assert(find(tree, node => node.props['aria-label'] === '补选第 2 张照片'))
 assert(find(tree, node => node.props.children === 'lost.jpg')); assert(find(tree, node => node.props.children === '发表到私人空间').props.disabled)
 await draft.save(); assert.deepEqual(JSON.parse(JSON.stringify(record.body.missingPhotos)), [{slot:1, name:'family.jpg'}, {slot:3, name:'lost.jpg'}])
 h.unmount()
 const restored = await harness('moments.tsx', undefined, new Map(), options)
 const restoredDraft = restored.sessionDraft('account.a', 'a', 'login'); await settle()
 let posted
 const fresh = {...input, postDraft: restoredDraft, onPost: (_text, images) => { posted = [...images]; return true }}
 find(restored.render(fresh), node => node.props['aria-label'] === '继续编辑动态').props.onClick()
 const reopened = () => composer(restored.render(fresh)).props
 assert.equal(reopened().postState.missingPhotos[1].name, 'lost.jpg')
 reopened().onRemovePhoto(0)
 await reopened().onAddPhotos([{name:'second'}], 0)
 assert.deepEqual(Array.from(reopened().imgs), ['second', 'third'])
 assert.equal(reopened().postState.missingPhotos[0].slot, 2)
 reopened().onRemovePhoto(2); reopened().onPost(); await settle()
 assert.deepEqual(posted, ['second', 'third'])
 restored.unmount()
})

test('known local publication failure retains the opted-in draft and allows an edited retry', async () => {
 let record, result = 'storage-full', success
 const device = {devicePostKey: () => 'key', DraftChanged: class extends Error {}, readDevicePost: async () => record,
  writeDevicePost: async (_key, _prior, next) => record = {...next, revision: randomUUID()}}
 const h = await harness('moments.tsx', undefined, new Map(), {device, photoReader: async file => file.name})
 const draft = h.sessionDraft('account.a', 'a', 'login'); await settle()
 const input = {...props, postDraft:draft, onPost: (_text, images) => { if (result === true) success = [...images]; return result }}
 find(h.render(input), node => node.props['aria-label'] === 'moments.post').props.onClick()
 const form = () => composer(h.render(input)).props
 form().onText('album'); await form().onAddPhotos([{name:'one'}, {name:'two'}])
 await draft.enableAutoSave()
 form().onPost(); await settle()
 assert.equal(record.sending, undefined); assert.equal(record.autoSave, true)
 assert.deepEqual(Array.from(form().imgs), ['one','two']); assert.equal(form().text, 'album')
 const sheet = composer(h.render(input))
 assert.match(find(h.renderType(sheet.type, sheet.props), node => node.props.role === 'alert').props.children, /空间不足.*未发表/)
 assert.equal(h.haptics.length, 0)
 form().onRemovePhoto(0); result = true; form().onPost(); await settle()
 assert.deepEqual(success, ['two']); assert.equal(record.body, undefined); assert.equal(h.haptics.length, 1)
 h.unmount()
})

test('own-text records pin every feed page to the signed-in author, skip comments and ignore generation status', async () => {
 const first = makePost({commentCount: 2}), second = makePost()
 const calls = []
 const h = await harness('serviceSocial.ts', async (route, init) => {
  calls.push({route, init})
  assert.equal(new URL(route, 'https://test.invalid').searchParams.get('author'), 'self')
  return new Response(JSON.stringify({data:route.includes('cursor=') ? [second] : [first],
   meta:{nextCursor:route.includes('cursor=') ? null : 'second-page', generationStatus: {irrelevant:true}}}))
 })
 const ctx = makeContext(), people = []
 await h.render(ctx, people, 'own-text').service.refresh(true)
 const state = h.render(ctx, people, 'own-text')
 assert.equal(state.readStatus, 'ready')
 assert.equal(state.posts.length, 2); assert.equal(state.notice, null); assert.equal(state.noticeAction, undefined)
 assert.equal(calls.length, 2); assert(calls.every(call => call.route.startsWith('/v1/feed?author=self&') && call.init.headers.get('X-Xijie-Expected-Session') === ctx.sessionId))
 assert(state.posts.every(post => post.author === 'me' && post.comments.length === 0))
 const changes = h.render(makeContext(), people, 'own-text')
 assert.equal(changes.posts.length, 0); assert.equal(changes.readStatus, 'loading')
 h.unmount()
})

test('own-text records fail closed on an out-of-scope item and never fetch a comment or AI job', async () => {
 const own = makePost(), foreign = echoFixture().item
 let calls = 0
 const h = await harness('serviceSocial.ts', async route => {
  assert.match(route, /^\/v1\/feed\?author=self&/)
  return json([calls++ ? foreign : own])
 })
 const ctx = makeContext(), people = []
 await h.render(ctx, people, 'own-text').service.refresh()
 assert.equal(h.render(ctx, people, 'own-text').posts.length, 1)
 await h.render(ctx, people, 'own-text').service.refresh()
 const denied = h.render(ctx, people, 'own-text')
 assert.equal(denied.posts.length, 0); assert.equal(denied.readStatus, 'error'); assert.equal(calls, 2)
 h.unmount()
})

test('a private photo post waits for safety approval and keeps its original content and upload on review retries',async()=>{
 const wire=photoWire(),ctx=makeContext(),storage=new Map();let decision='MEDIA_REVIEW_PENDING'
 const fetcher=async(route,init={})=>{
  const result=await wire.fetcher(route,init)
  if(route.endsWith('/complete')||/^\/v1\/media\/[a-f0-9-]+$/.test(route)){
   const value=(await result.json()).data
   return decision?json({...value,status:decision==='CONTENT_REJECTED'?'rejected':'verifying',failureCode:decision}):json(value)
  }
  return result
 }
 const h=await harness('serviceSocial.ts',fetcher,storage),state=h.render(ctx,[]),photos=[photoSource('under-review')]
 assert.equal(await state.service.post('需要保留的动态',photos),false);assert.equal(wire.savedPosts.size,0);assert.match(h.render(ctx,[]).notice,/安全审核.*内容已保留/)
 decision='CONTENT_REJECTED';assert.equal(await state.service.post('需要保留的动态',photos),false);assert.match(h.render(ctx,[]).notice,/未通过/)
 assert.equal(wire.resources.size,1);assert.equal(wire.calls.filter(c=>c.method==='PUT').length,1);assert.equal(wire.savedPosts.size,0)
 decision=undefined;assert.equal(await state.service.post('需要保留的动态',photos),true);assert.equal(wire.savedPosts.size,1);assert.equal(wire.resources.size,1);h.unmount()
})

test('a saved draft recovers the same photo after losing session storage during review and after a lost publish response',async()=>{
 const wire=photoWire({losePost:true}),context=makeContext(),photos=[photoSource('same-photo')]
 let awaitingReview=true,upload,receipt
 const fetcher=async(route,init={})=>{
  const response=await wire.fetcher(route,init)
  if(awaitingReview && (route.endsWith('/complete') || /^\/v1\/media\/[a-f0-9-]+$/.test(route))){
   return json({...((await response.json()).data),status:'verifying',failureCode:'MEDIA_REVIEW_PENDING'})
  }
  return response
 }
 const journal={
  rememberUpload:async next=>{upload=structuredClone(next);return true},
  remember:async next=>{receipt=structuredClone(next);return true},
 }
 const first=await harness('serviceSocial.ts',fetcher,new Map())
 const service=first.render(context,[]).service
 assert.equal(await service.post('保留文字',photos,{...journal,rememberUpload:async()=>false}),false)
 assert.equal(wire.resources.size,0)
 assert.equal(await service.post('保留文字',photos,journal),false)
 assert.equal(receipt,undefined);assert.equal(wire.savedPosts.size,0)
 assert.deepEqual(Object.keys(upload).sort(),['clientId','fingerprint','key','keys'])
 assert(!JSON.stringify(upload).includes('保留文字'))
 assert.equal(upload.keys[0].allocateKey,wire.calls.find(call=>call.route==='/v1/media').key)
 first.unmount();awaitingReview=false
 const reopened=await harness('serviceSocial.ts',fetcher,new Map())
 assert.equal(await reopened.render(context,[]).service.post('保留文字',photos,{...journal,photoUpload:upload}),false)
 assert.equal(wire.savedPosts.size,1);assert.equal(receipt.key,upload.key)
 assert.equal(await reopened.render(context,[]).service.post('保留文字',photos,{...journal,previous:receipt}),true)
 assert.equal(wire.calls.filter(call=>call.method==='PUT').length,1)
 assert.equal(wire.resources.size,1);assert.equal(wire.savedPosts.size,1)
 reopened.unmount()
})

// Drive the actual composer, device journal, social adapter and media client together.
async function reviewingPost(options = {}) {
 const wire = photoWire(options), ctx = makeContext(), review = { status: 'pending' }
 const fetcher = async (path, init) => {
  const result = await wire.fetcher(path, init)
  if (!result.ok || !(path.endsWith('/complete') || /^\/v1\/media\/[a-f0-9-]+$/.test(path))) return result
  if (review.gate && !path.endsWith('/complete')) await review.gate.promise
  const value = (await result.json()).data
  if (review.status === 'approved' && !path.endsWith('/complete')) return json(value)
  return json({ ...value, status: review.status === 'rejected' ? 'rejected' : 'verifying',
   failureCode: review.status === 'rejected' ? 'CONTENT_REJECTED' : review.status === 'processing' ? undefined : 'MEDIA_REVIEW_PENDING' })
 }
 const api = await harness('serviceSocial.ts', fetcher, new Map(), {fakeTimers: true})
 let record
 const device = {devicePostKey: () => 'key', DraftChanged: class extends Error {}, readDevicePost: async () => record,
  writeDevicePost: async (_key, _prior, next) => record = {...next, revision: randomUUID()}}
 const ui = await harness('moments.tsx', undefined, new Map(), {device, photoReader: async file => photoSource(file.name)})
 const session = await harness('moments.tsx', undefined, new Map(), {device})
 const draft = session.sessionDraft('account.' + ctx.accountId, ctx.accountId, ctx.sessionId)
 await settle()
 const input = {...props, postDraft: draft, onPost: api.render(ctx, []).service.post}
 const form = () => composer(ui.render(input)).props
 const open = label => find(ui.render(input), node => node.props['aria-label'] === label).props.onClick()
 const until = async predicate => {
  for (let i = 0; i < 500 && !predicate(); i++) await new Promise(resolve => setTimeout(resolve, 2))
  assert(predicate(), 'The expected review transition did not occur')
 }
 open('moments.post')
 form().onText('我的配图')
 await form().onAddPhotos([{name:'first'}, {name:'second'}])
 await draft.enableAutoSave()
 const editor = form()
 editor.onPost()
 await until(() => draft.read().review === 'waiting')
 assert(!nodes(ui.render(input)).some(node => node.type?.name === 'Composer'))
 const action = label => find(ui.render(input), node => node.type === 'button' && node.props.children === label).props.onClick()
 const second = async () => {
  await until(() => wire.calls.filter(c => c.route.endsWith('/complete')).length === 2)
  await settle()
 }
 assert.equal(record.sending, undefined)
 const publish = () => wire.calls.filter(call => call.route === '/v1/posts')
 const close = () => { ui.unmount(); api.unmount(); session.unmount() }
 return { wire, review, api, ui, session, draft, form, input, editor, action, second, publish, until, open, close, record: () => record, device, ctx }
}

test('the editor checks the same attachment until approved and posts the ordered batch once without a second tap', async () => {
 const {wire, review, api, ui, draft, editor, second, input, publish, until, close, record} = await reviewingPost()
 assert.equal(wire.resources.size, 1)
 const first = [...wire.resources.keys()][0], count = wire.calls.length
 editor.onPost()
 api.fireTimers(1000); await settle()
 review.status = 'processing'; api.fireTimers(2000); await settle()
 assert(wire.calls.slice(count).every(call => call.method === 'GET' && call.route === '/v1/media/' + first))
 assert.equal(publish().length, 0); assert.equal(ui.haptics.length, 0)
 review.status = 'approved'; api.fireTimers(4000)
 await second()
 assert.equal(wire.resources.size, 2); assert.equal(publish().length, 0)
 api.fireTimers(1000); await until(() => !draft.read().posting)
 assert.equal(publish().length, 1); assert.equal(publish()[0].body.body, '我的配图')
 assert.deepEqual(publish()[0].body.mediaIds, [...wire.resources.keys()])
 assert.equal(wire.calls.filter(c => c.method === 'PUT').length, 2)
 assert.equal(record().body, undefined); assert.equal(ui.haptics.length, 1)
 assert(!nodes(ui.render(input)).some(node => node.type?.name === 'Composer'))
 close()
})

test('cancel, page exit, withdrawal, draft edits and session replacement fence late review approval before the next upload', async () => {
 for (const mode of ['cancel','exit','withdraw','edit','switch']) {
  const {wire, review, api, ui, session, action, draft, form, publish, until, close, record} = await reviewingPost()
  review.gate = defer(); review.status = 'approved'; api.fireTimers(1000)
  await until(() => wire.calls.some(c => c.method === 'GET'))
  if (mode === 'exit') session.dispatch('pagehide')
  if (mode === 'cancel') action('取消并编辑')
  if (mode === 'withdraw') session.dispatch('xijie:consents-changed')
  if (mode === 'edit') draft.update({text:'另一版'})
  if (mode === 'switch') api.render(makeContext(), [])
  review.gate.resolve(); await until(() => !draft.read().posting)
  api.fireTimers(2000); await settle()
  if (mode !== 'cancel') action('查看草稿')
  assert.equal(form().text, mode === 'edit' ? '另一版' : '我的配图')
  assert.equal(form().imgs.length, 2); assert.equal(record().sending, undefined)
  assert.equal(wire.resources.size, 1); assert.equal(publish().length, 0); assert.equal(ui.haptics.length, 0)
  form().onText('可以继续写'); assert.equal(form().text, '可以继续写')
  close()
 }
})

test('rejected photos are identified inline, keep the rest of the draft and require an explicit replacement', async () => {
 const {wire, review, api, ui, action, draft, form, input, publish, until, close, record} = await reviewingPost()
 review.status = 'rejected'; api.fireTimers(1000)
 await until(() => !draft.read().posting)
 action('查看草稿')
 const sheet = composer(ui.render(input))
 assert.match(find(ui.renderType(sheet.type, sheet.props), node => node.props.role === 'alert').props.children, /第 1 张照片未通过审核/)
 form().onPost(); await settle()
 assert.equal(record().sending, undefined); assert.equal(wire.resources.size, 1); assert.equal(publish().length, 0)
 form().onRemovePhoto(0); await form().onAddPhotos([{name:'replacement'}])
 assert.equal(form().text, '我的配图'); assert.equal(form().imgs.length, 2)
 assert.equal(wire.resources.size, 1); assert.equal(publish().length, 0)
 close()
})

test('a lost Social receipt after approval keeps the exact retry journal and never auto-posts again', async () => {
 const {review, api, ui, action, draft, form, publish, until, second, close, record} = await reviewingPost({losePost:true})
 review.status = 'approved'; api.fireTimers(1000)
 await second(); api.fireTimers(1000)
 await until(() => !draft.read().posting)
 for (const ms of [1000,2000,4000,8000,15000]) api.fireTimers(ms)
 await settle(); assert.equal(publish().length, 1)
 assert.equal(record().sending, true); assert.equal(record().retry.key, publish()[0].key)
 assert.deepEqual(Array.from(record().retry.mediaIds), publish()[0].body.mediaIds)
 assert.equal(draft.read().review, 'unknown'); action('查看草稿')
 assert.equal(ui.haptics.length, 0); assert.equal(form().text, '我的配图')
 close()
})

test('leaving the feed keeps a confirmed post in the signed-in draft and an approved batch publishes once across routes', async () => {
 const {review, api, ui, draft, input, publish, until, second, close} = await reviewingPost()
 ui.unmount()
 const next = await harness('moments.tsx')
 const list = () => next.render({...input, filter:'me'})
 assert(nodes(list()).some(node => node.props.children === '取消并编辑'))
 review.status = 'approved'; api.fireTimers(1000)
 await second(); api.fireTimers(1000)
 await until(() => !draft.read().posting)
 assert.equal(publish().length, 1); assert.equal(ui.afterUnmount, 0)
 assert.equal(draft.read().text, ''); assert(!nodes(list()).some(node => node.props.children === '取消并编辑'))
 next.unmount(); close()
})

test('a real page exit leaves a saved photo draft editable on restart, without approval to publish it in the new lifetime', async () => {
 const {session, api, device, ctx, publish, close} = await reviewingPost()
 session.dispatch('pagehide'); close(); await settle()
 const saved = await device.readDevicePost()
 assert.equal(saved.sending, undefined); assert.equal(saved.photoUpload.keys.length, 2)
 for (const keys of saved.photoUpload.keys) assert.deepEqual(Object.keys(keys).sort(), ['allocateKey', 'completeKey', 'uploadKey'])
 const restarted = await harness('moments.tsx', undefined, new Map(), {device})
 const draft = restarted.sessionDraft('account.' + ctx.accountId, ctx.accountId, ctx.sessionId)
 await settle(); api.fireTimers(1000); await settle()
 assert.equal(draft.read().text, '我的配图'); assert.equal(draft.read().images.length, 2)
 assert.equal(draft.read().device, 'idle'); assert.equal(draft.read().review, undefined)
 assert.equal(draft.read().posting, false); assert.equal(publish().length, 0)
 restarted.unmount()
})

test('a denied post upload requests in-editor photo permission without publishing or sending the user to settings',async()=>{
 const ctx=makeContext(),calls=[]
 const h=await harness('serviceSocial.ts',async route=>{ calls.push(route); return denied(403,'PHOTO_STORAGE_PERMISSION_REQUIRED') })
 const state=h.render(ctx,[])
 let requested=0
 const review={signal:new AbortController().signal,current:()=>true,permissionRequired(){ requested++ }}
 assert.equal(await state.service.post('照片草稿',[photoSource('one')],undefined,review),false)
 assert.equal(requested,1)
 assert.deepEqual(calls,['/v1/media'])
 assert(!h.render(ctx,[]).notice)
 h.unmount()
})

test('timeline polls pause on a storage denial and only read again after an actual change',async()=>{
 let status=403
 const requests=[],ctx=makeContext(),h=await harness('serviceSocial.ts',async(path,init)=>{
   requests.push([path,init.method??'GET'])
   return status===200?json([]):denied(status,status===403?'STORAGE_PERMISSION_REQUIRED':'TEMPORARY')
 })
 const service=h.render(ctx,[]).service
 await service.refresh(true,true,true)
 for(let i=0;i<8;i++)await service.refresh(false,false,true)
 assert.equal(requests.length,1)
 assert.equal(h.render(ctx,[]).readIssue,'permission')
 assert.equal(h.render(ctx,[]).notice,null)
 h.dispatch('xijie:consents-changed')
 status=503
 await service.refresh(false,false,true)
 assert.equal(h.render(ctx,[]).readIssue,'network')
 status=200
 await service.refresh(false,false,true)
 assert.equal(h.render(ctx,[]).readStatus,'ready')
 assert.equal(h.render(ctx,[]).readIssue,undefined)
 assert.deepEqual(requests.map(r=>r[1]),['GET','GET','GET'])
 h.unmount()
})

test('their space, my space and timeline identify their own scope and never auto-publish a blocked draft',async()=>{
 const review=[],writes=[]
 const h=await harness('moments.tsx',undefined,new Map(),{review:(...args)=>review.push(args),photoReader:async()=> 'synthetic-photo'})
 const blocked={...props,people:[{id:12,name:'Kai',world:'courtyard',memories:[]}],readIssue:'permission',readStatus:'error',onPost:()=>writes.push('post')}
 for(const [filter,title] of [[12,'TA 的空间'],['me','我的空间'],[undefined,'动态']]){
   const tree=h.render({...blocked,filter})
   const notice=find(tree,n=>n.props.role==='status'&&n.props.children?.includes(title))
   assert.ok(notice.props.children.join('').includes('文字保存范围'))
   assert.equal(nodes(tree).filter(n=>n.type==='button'&&n.props.children==='重新读取').length,0)
 }
 const tree=h.render(blocked)
 find(tree,n=>n.type==='button'&&n.props.children==='查看文字保存说明').props.onClick()
 assert.deepEqual(review,[['postAccess','review']])
 find(tree,n=>n.type==='button'&&n.props['aria-label']==='写草稿').props.onClick()
 composer(h.render(blocked)).props.onText('keep this')
 await composer(h.render(blocked)).props.onAddPhotos([{name:'first'}])
 const draft=composer(h.render(blocked))
 assert.ok(draft.props.blockedNotice)
 draft.props.onPost();await settle()
 const recovered=composer(h.render({...blocked,readStatus:'ready',readIssue:undefined}))
 assert.equal(recovered.props.blockedNotice,undefined)
 assert.equal(recovered.props.text,'keep this')
 assert.deepEqual([...recovered.props.imgs],['synthetic-photo'])
 assert.equal(writes.length,0)
 h.unmount()
})
