import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import vm from 'node:vm'
import ts from '../../node_modules/typescript/lib/typescript.js'

const source = async name => ts.transpileModule(await readFile(new URL('../src/' + name + '.ts', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText
const [implementation, adapter] = await Promise.all([source('privatePhotoCache'), source('serviceMedia')])
const owner = () => ({accountId:randomUUID(),sessionId:randomUUID(),live:()=>true,onUnauthorized(){}})
const photo = () => ({id:randomUUID(),version:1,width:1200,height:600,mimeType:'image/webp',byteSize:12})
const proof = 'synthetic.' + 'a'.repeat(43)
const image = body => new Blob([body], {type:'image/webp'})

async function harness(storage = new Map(), native = true) {
  const events = new EventTarget(), document = Object.assign(events,{visibilityState:'visible'})
  const history = [], settings = {denied:false, version:1, offline:false, expired:false}
  const bridge = {
    isNativePlatform:()=>native,
    async nativePromise(plugin,method,input){
      history.push([method,input])
      assert.equal(plugin,'OfflineCache')
      assert.equal(input.kind,'image')
      assert.equal(Object.keys(input).length,method==='clear'?3:method==='write'?6:4)
      if(method==='write'){
        const raw=Buffer.from(input.value,'base64')
        assert.equal(raw.toString('base64'),input.value)
        assert(raw.length<=1024*1024)
      }
      if(settings.unavailable)throw Error('No active binding')
      const key=JSON.stringify([input.accountId,input.sessionId,input.key])
      if(method==='read')return settings.pending ?? {value:storage.get(key),token:'synthetic-write'}
      if(method==='write'&&input.token==='synthetic-write')storage.set(key,input.value)
      if(method==='remove')storage.delete(key)
      if(method==='clear')storage.clear()
      return {}
    },
  }
  const fetch = async(path, init)=>{
    const id=path.split('/')[3]
    if(path.endsWith('/read-url')){
      history.push(['authorize',id])
      if(settings.offline)throw new TypeError('Offline')
      if(settings.denied)return Response.json({error:{code:'FORBIDDEN'}},{status:403})
      return Response.json({data:{mode:'authorized_stream',url:'/v1/media/'+id+'/content',
        expiresAt:new Date(Date.now()+(settings.expired?-1:60000)).toISOString(),
        readProof:proof,authorizationVersion:settings.version}})
    }
    assert.equal(init.headers.get('X-Media-Read-Proof'),proof)
    history.push(['download',id])
    return new Response(image('sample-image'))
  }
  class OffscreenCanvas {
    constructor(w,h){history.push(['thumbnail',[w,h]])}
    getContext(){return {drawImage(){}}}
    async convertToBlob(){return image('small')}
  }
  const context=vm.createContext({window:Object.assign(new EventTarget(),{Capacitor:bridge,setTimeout,clearTimeout}),document,
    fetch, Blob, crypto:globalThis.crypto,Headers,Response,AbortController,AbortSignal,DOMException,TextEncoder,
    setTimeout,clearTimeout,btoa,atob,OffscreenCanvas,createImageBitmap:async()=>({close(){}})})
  const cache=new vm.SourceTextModule(implementation,{context})
  await cache.link(()=>{throw Error('Unexpected cache dependency')});await cache.evaluate()
  const module=new vm.SourceTextModule(adapter,{context,importModuleDynamically:async name=>{
    assert.equal(name,'./privatePhotoCache')
    return cache
  }})
  await module.link(()=>{throw Error('Unexpected dependency')});await module.evaluate()
  const service=module.namespace
  return {settings,history,service,storage,
    oldWebView:()=>{context.OffscreenCanvas=undefined;context.createImageBitmap=undefined;bridge.isPluginAvailable=()=>false},
    clear:()=>cache.namespace.release(),
    hide:()=>{document.visibilityState='hidden';document.dispatchEvent(new Event('visibilitychange'))},
    dispatch:name=>context.window.dispatchEvent(new Event(name)),
    count:name=>history.filter(([method])=>method===name).length,
    reader:(ctx,purpose='post_attachment',conversationId,thumbnail=false)=>{
      const client=new service.MediaClient(ctx,purpose,conversationId)
      return (picture,target,signal=new AbortController().signal)=>client.read(picture,target,signal,thumbnail)
    }}
}

test('simultaneous original and thumbnail views authorize separately and share one body and resize',async()=>{
  const h=await harness(),ctx=owner(),p=photo(),target=randomUUID()
  const full=h.reader(ctx),thumb=h.reader(ctx,'post_attachment',undefined,true)
  const result=await Promise.all([full(p,target),thumb(p,target),thumb(p,target),full(p,target)])
  assert.deepEqual(await Promise.all(result.map(blob=>blob.text())),['sample-image','small','small','sample-image'])
  assert.equal(h.count('authorize'),4)
  assert.equal(h.count('download'),1)
  assert.equal(h.count('thumbnail'),1)
  assert.equal(h.count('read'),2)
  assert.equal(h.count('write'),2)
})

test('a cancelled view cannot suppress its peer and eviction fences all in-flight readers',async()=>{
  for(const mode of ['cancel','delete','different']){
    const h=await harness(),ctx=owner(),p=photo(),target=randomUUID(),read=h.reader(ctx)
    const controller=new AbortController()
    let finish
    h.settings.pending=new Promise(resolve=>{finish=resolve})
    const first=read(p,target,controller.signal)
    await new Promise(resolve=>setImmediate(resolve))
    const second=read(p,mode==='different'?randomUUID():target)
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(h.count('read'),mode==='different'?2:1)
    if(mode==='cancel')controller.abort()
    if(mode==='delete')await h.service.evictPrivatePhoto(ctx,p.id)
    finish({token:'synthetic-write'})
    const results=await Promise.allSettled([first,second])
    assert.equal(results[0].status,mode==='different'?'fulfilled':'rejected')
    assert.equal(results[1].status,mode==='delete'?'rejected':'fulfilled')
    assert.equal(h.count('download'),mode==='delete'?0:mode==='different'?2:1)
  }
})

test('all four owner-only purposes authorize every display, including hot and cold cache hits',async()=>{
  for(const purpose of ['post_attachment','conversation_attachment','person_photo','gift_delivery_photo']){
    const h=await harness(),ctx=owner(),p=photo(),target=randomUUID(),conversation=randomUUID()
    const read=h.reader(ctx,purpose,conversation)
    assert.equal(await (await read(p,target)).text(),'sample-image')
    assert.equal(await (await read(p,target)).text(),'sample-image')
    assert.deepEqual(h.history.map(([name])=>name),['authorize','read','download','write','authorize'])
    assert(!JSON.stringify(h.history).includes(proof))
    assert(!JSON.stringify(h.history).includes('/content'))
    const restarted=await harness(h.storage)
    assert.equal(await (await restarted.reader(ctx,purpose,conversation)(p,target)).text(),'sample-image')
    assert.equal(restarted.count('download'),0)
    assert.equal(restarted.count('authorize'),1)
  }
})

test('cache binding includes session, target, purpose, media edition and authorization version',async()=>{
  const h=await harness(),ctx=owner(),p=photo(),target=randomUUID(),read=h.reader(ctx)
  await read(p,target);await read(p,randomUUID())
  await h.reader(ctx,'person_photo')(p,target)
  await read(p,target)
  h.settings.version++
  await read(p,target)
  p.version++
  await read(p,target)
  await h.reader({...ctx,sessionId:randomUUID()})(p,target)
  await h.reader(owner())(p,target)
  assert.equal(h.count('download'),8)
})

test('denial, expiry, offline and invalidation never serve a previous photo',async()=>{
  const h=await harness(),ctx=owner(),p=photo(),target=randomUUID(),read=h.reader(ctx)
  await read(p,target)
  for(const condition of ['expired','offline','denied']){
    h.settings[condition]=true
    await assert.rejects(read(p,target))
    h.settings[condition]=false
  }
  assert.equal(h.count('read'),1)
  assert.equal(h.storage.size,0)
  await read(p,target)
  h.dispatch('xijie:consents-changed')
  assert.equal(h.storage.size,0)
  await read(p,target)
  await h.service.evictPrivatePhoto(ctx,p.id)
  assert.equal(h.storage.size,0)
  assert.equal(h.count('download'),3)
  await read(p,target)
  h.dispatch('xijie:reported-message-hidden')
  assert.equal(h.storage.size,0)
})

test('resized previews do not replace the original, corrupted bytes and unavailable bridges fall back to the service',async()=>{
  const h=await harness(),ctx=owner(),p=photo(),target=randomUUID(),preview=h.reader(ctx,'post_attachment',undefined,true)
  assert.equal(await (await preview(p,target)).text(),'small')
  assert.deepEqual(h.history.find(([name])=>name==='thumbnail')[1],[768,384])
  h.clear()
  assert.equal(await (await preview(p,target)).text(),'small')
  assert.equal(await (await h.reader(ctx)(p,target)).text(),'sample-image')
  assert.equal(h.count('download'),1)
  assert.equal(h.count('thumbnail'),1)
  h.clear()
  for(const key of h.storage.keys()) h.storage.set(key,Buffer.alloc(44,21).toString('base64'))
  assert.equal(await (await h.reader(ctx)(p,target)).text(),'sample-image')
  h.clear();h.settings.unavailable=true
  await h.reader(ctx)(p,target)
  assert.equal(h.count('download'),3)
})

test('deletion and backgrounding fence pending native reads',async()=>{
  for(const mode of ['hide','delete']){
    const h=await harness(),ctx=owner(),p=photo(),target=randomUUID(),read=h.reader(ctx)
    await read(p,target);h.clear()
    const value=[...h.storage.values()][0]
    let resolve
    h.settings.pending=new Promise(done=>{resolve=done})
    const task=read(p,target)
    await new Promise(resolve=>setImmediate(resolve))
    if(mode==='hide')h.hide()
    else await h.service.evictPrivatePhoto(ctx,p.id)
    resolve({value})
    await assert.rejects(task,{name:'AbortError'})
    assert.equal(h.count('download'),1)
  }
})

test('older clients have a bounded in-memory LRU, no browser persistence',async()=>{
  const h=await harness(new Map(),false),read=h.reader(owner()),target=randomUUID()
  const list=Array.from({length:48},photo)
  for(const p of list)await read(p,target)
  await read(list[0],target)
  await read(photo(),target)
  await read(list[1],target)
  assert.equal(h.count('download'),50)
  assert.equal(h.storage.size,0)
  h.dispatch('pagehide')
  await read(list[0],target)
  assert.equal(h.count('download'),51)
})

test('a legacy WebView without native storage or image resizing uses the authorized original',async()=>{
  const h=await harness(),ctx=owner(),picture=photo(),target=randomUUID()
  h.oldWebView()
  const read=h.reader(ctx,'conversation_attachment',randomUUID(),true)
  assert.equal(await (await read(picture,target)).text(),'sample-image')
  assert.deepEqual(h.history.map(([name])=>name),['authorize','download'])
})
