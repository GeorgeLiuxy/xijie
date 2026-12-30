import {loadConnectivity} from './load-connectivity.mjs'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {test} from 'node:test'
import vm from 'node:vm'
import ts from '../../node_modules/typescript/lib/typescript.js'

const json=(data,nextCursor=null)=>new Response(JSON.stringify({data,meta:{nextCursor}}),{headers:{'Content-Type':'application/json'}})
const denied=(status,code='REQUEST_FAILED')=>new Response(JSON.stringify({error:{code}}),{status})
const defer=()=>{let resolve;const promise=new Promise(r=>{resolve=r});return {promise,resolve}}
const makeContext=()=>({accountId:randomUUID(),sessionId:randomUUID(),onUnauthorized(){}})
const memory=(personId,extra={})=>({id:randomUUID(),personId,title:'合成记忆标题',body:'合成手写原文',origin:'manual',version:1,confirmedAt:'2026-11-16T01:00:00Z',...extra})
const readNotice='暂时无法读取记忆，请稍后重试。'
const writeNotice='还没能确认记忆是否保存，内容已保留，请重试。'
const code=ts.transpileModule(await readFile(new URL('../src/serviceMemories.ts',import.meta.url),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText

// Run the actual hook against controlled acknowledgements and notice timers.
// The transport and hook scheduler are isolated; real-device acceptance is separate.
async function harness(fetcher){
 let stateIndex=0,refIndex=0,memoIndex=0,effectIndex=0,uid=0,timerId=0
 const states=[],refs=[],memos=[],effects=[],pending=[],timers=new Map(),storage=new Map(),notices=[]
 const later=(fn,delay)=>{const id=++timerId;timers.set(id,{fn,delay});return id}
 const cancel=id=>timers.delete(id)
 const events=new EventTarget()
 const runtime=vm.createContext({fetch:(...args)=>fetcher(...args),crypto:globalThis.crypto,Headers,AbortController,DOMException,URLSearchParams,console,clearTimeout:cancel,
  window:Object.assign(events,{setTimeout:later,clearTimeout:cancel}),sessionStorage:{getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)}})
 const synthetic=values=>new vm.SyntheticModule(Object.keys(values),function(){for(const [name,value] of Object.entries(values))this.setExport(name,value)},{context:runtime})
 const imports={react:synthetic({
  useState(initial){const index=stateIndex++;if(!(index in states))states[index]=typeof initial==='function'?initial():initial;return [states[index],value=>{const next=typeof value==='function'?value(states[index]):value;if(!Object.is(next,states[index])&&typeof next==='string')notices.push(next);states[index]=next}]},
  useRef(initial){const index=refIndex++;return refs[index]??(refs[index]={current:initial})},
  useMemo(fn,deps){const index=memoIndex++,old=memos[index];if(!old||deps.some((value,i)=>value!==old.deps[i]))memos[index]={deps:[...deps],value:fn()};return memos[index].value},
  useEffect(fn,deps){const index=effectIndex++,old=effects[index];if(!old||deps.some((value,i)=>value!==old.deps[i]))pending.push(()=>{old?.cleanup?.();effects[index]={deps:[...deps],cleanup:fn()}})},
 }), './i18n':synthetic({isZh:()=>true,useI18n:()=>({lang:'zh-CN'})}),'./model':synthetic({nid:()=>++uid})}
 imports['./mobile/connectivity']=await loadConnectivity(runtime)
 const module=new vm.SourceTextModule(code,{context:runtime})
 await module.link(spec=>imports[spec]??Promise.reject(new Error('Unexpected import '+spec)));await module.evaluate()
 const h={notices,events,flush(){while(pending.length)pending.shift()()},render(context,flush=true){stateIndex=refIndex=memoIndex=effectIndex=0;const result=module.namespace.useServiceMemories(context);if(flush)h.flush();return result},
  dismiss(context){h.render(context);for(const [id,timer] of [...timers])if(timer.delay===3000){timers.delete(id);timer.fn()}assert.equal(h.render(context).notice,null)},
  unmount(){effects.forEach(effect=>effect?.cleanup?.())}}
 return h
}

test('recent confirmed memories can be reused on navigation, never for a forced read or after denied access', async()=>{
 const ctx=makeContext(),person=randomUUID(),visits=[]
 const h=await harness(path=>{visits.push(path);return visits.length===2?denied(403):json([memory(person)])})
 const {service}=h.render(ctx)
 await service.refresh([person],undefined,true)
 await service.refresh([person],undefined,true)
 assert.equal(visits.length,1)
 await service.refresh([person])
 assert.equal(h.render(ctx).records[person].length,0)
 await service.refresh([person],undefined,true)
 assert.equal(visits.length,3)
 h.unmount()
})

test('retrying the same save removes a stale failure without hiding an unrelated failure',async()=>{
 const ctx=makeContext(),person=randomUUID(),draft={id:0,title:'第一勺',body:'吃西瓜'}
 let failing=true
 const h=await harness((_url,init)=>{
  const {title,body}=JSON.parse(init.body)
  return failing?denied(503):json(memory(person,{title,body}))
 })
 const {service}=h.render(ctx)
 await service.save(person,draft)
 assert.equal(h.render(ctx).notice,writeNotice)
 failing=false
 await service.save(person,{...draft,title:'另一篇'})
 assert.equal(h.render(ctx).notice,writeNotice)
 await service.save(person,draft)
 assert.equal(h.render(ctx).notice,null)
 h.unmount()
})

test('a queued memory refresh yields to newer targeted reads and stops when leaving the screen',async()=>{
 const ctx=makeContext(),ids=Array.from({length:9},()=>randomUUID()),requests=[],hold=defer()
 const h=await harness(async(path,init)=>{
  const id=ids.find(id=>path.includes(id))
  requests.push({id,signal:init.signal})
  if(id===ids.at(-1))return json([memory(id)])
  await hold.promise
  return json([memory(id)])
 })
 const service=h.render(ctx).service,controller=new AbortController()
 const batch=service.refresh([...ids,ids[0]],controller.signal)
 assert.equal(requests.length,4)
 await service.refresh([ids.at(-1)])
 controller.abort()
 assert.ok(requests.slice(0,4).every(r=>r.signal.aborted))
 hold.resolve();await batch
 assert.equal(requests.length,5)
 assert.deepEqual(Object.keys(h.render(ctx).records),[ids.at(-1)])
 assert.equal(h.render(ctx).notice,null)
})

test('only a successful empty response can confirm an empty memory list',async()=>{
 const personId=randomUUID(),ctx=makeContext()
 let response=denied(503)
 const h=await harness(async()=>response)
 const service=h.render(ctx).service
 assert.equal(h.render(ctx).status[personId],undefined)
 await service.refresh([personId])
 assert.equal(h.render(ctx).status[personId],'error')
 response=json([])
 await service.refresh([personId])
 assert.equal(h.render(ctx).status[personId],'ready')
 assert.equal(h.render(ctx).records[personId].length,0)
 assert.equal(h.render(makeContext()).status[personId],undefined)
 h.unmount()
})

test('a delayed list never replaces a newer direct read of a queued person',async()=>{
 const ctx=makeContext(),ids=Array.from({length:5},()=>randomUUID()),hold=defer()
 let targeted=0
 const h=await harness(async path=>{
  if(path.includes(ids[4])) { targeted++; return json([memory(ids[4])]) }
  await hold.promise;return json([])
 })
 const service=h.render(ctx).service,batch=service.refresh(ids)
 await service.refresh([ids[4]])
 hold.resolve();await batch
 assert.equal(targeted,1)
 assert.equal(h.render(ctx).records[ids[4]].length,1)
})

test('continuing network and 503 polling failures notify once, keep retrying, and retain confirmed originals',async t=>{
 for(const failure of ['network',503])await t.test(String(failure),async()=>{
  const personId=randomUUID(),original=memory(personId),ctx=makeContext();let offline=false,calls=0
  const h=await harness(async()=>{calls++;if(!offline)return json([original]);if(failure==='network')throw new TypeError('Synthetic disconnected transport');return denied(503,'SERVICE_UNAVAILABLE')})
  const service=h.render(ctx).service;await service.refresh([personId]);const before=h.render(ctx).records[personId][0]
  offline=true
  for(let i=0;i<4;i++){
   await service.refresh([personId]);const shown=h.render(ctx)
   assert.equal(shown.notice,i===0?readNotice:null)
   assert.equal(shown.records[personId][0].body,original.body);assert.equal(shown.records[personId][0].id,before.id)
   h.dismiss(ctx)
  }
  assert.equal(calls,5);assert.deepEqual(h.notices,[readNotice]);h.unmount()
 })
})

test('a complete current success resets notification even when the list is unchanged; a partial page does not',async()=>{
 const personId=randomUUID(),original=memory(personId),ctx=makeContext();let mode='seed',calls=0
 const h=await harness(async route=>{calls++;if(mode==='outage')return denied(503,'SERVICE_UNAVAILABLE');if(mode==='partial')return new URL(route,'http://local').searchParams.has('cursor')?denied(503,'SERVICE_UNAVAILABLE'):json([original],'next');return json([original])})
 const service=h.render(ctx).service;await service.refresh([personId])
 mode='outage';await service.refresh([personId]);h.dismiss(ctx)
 mode='partial';await service.refresh([personId]);assert.equal(h.render(ctx).notice,null);assert.equal(h.render(ctx).records[personId].length,1)
 mode='recovered';await service.refresh([personId]);assert.equal(h.render(ctx).notice,null)
 mode='outage';await service.refresh([personId]);assert.equal(h.render(ctx).notice,readNotice)
 assert.equal(calls,6);assert.deepEqual(h.notices,[readNotice,readNotice]);h.unmount()
})

test('changed failures and another person or session still receive their first truthful error',async()=>{
 const a=randomUUID(),b=randomUUID(),ctx=makeContext();let mode='network'
 const h=await harness(async()=>{if(mode==='network')throw new TypeError('Synthetic offline');return denied(503,'SERVICE_UNAVAILABLE')})
 const service=h.render(ctx).service
 await service.refresh([a]);h.dismiss(ctx)
 mode='service';await service.refresh([a]);assert.equal(h.render(ctx).notice,readNotice);h.dismiss(ctx)
 await service.refresh([b]);assert.equal(h.render(ctx).notice,readNotice);h.dismiss(ctx)
 const next={...ctx,sessionId:randomUUID()};await h.render(next).service.refresh([a]);assert.equal(h.render(next).notice,readNotice)
 assert.equal(h.notices.length,4);h.unmount()
})

test('invalid responses never replace confirmed originals or count as successful recovery',async()=>{
 const personId=randomUUID(),original=memory(personId),ctx=makeContext();let invalid=false
 const h=await harness(async()=>json(invalid?[{...original,version:0}]:[original]))
 const service=h.render(ctx).service;await service.refresh([personId]);invalid=true
 for(let i=0;i<3;i++){await service.refresh([personId]);assert.equal(h.render(ctx).records[personId][0].serverVersion,1);h.dismiss(ctx)}
 assert.deepEqual(h.notices,[readNotice]);h.unmount()
})

test('late failed refreshes cannot toast or erase a newer confirmed save',async t=>{
 for(const status of [503,401,403,404])await t.test(String(status),async()=>{
  const personId=randomUUID(),original=memory(personId),updated={...original,body:'合成已确认的新正文',version:2},ctx=makeContext(),gate=defer();let delayed=false
  const h=await harness(async(_route,init)=>init.method==='PATCH'?json(updated):delayed?gate.promise:json([original]))
  const service=h.render(ctx).service;await service.refresh([personId]);const shown=h.render(ctx).records[personId][0]
  delayed=true;const reading=service.refresh([personId]);const saved=await service.update(personId,shown,{...shown,body:updated.body});assert.equal(saved.serverVersion,2)
  gate.resolve(denied(status));await reading
  const result=h.render(ctx);assert.equal(result.notice,null);assert.equal(result.records[personId][0].serverVersion,2);assert.equal(result.records[personId][0].body,updated.body)
  assert.deepEqual(h.notices,[]);h.unmount()
 })
})

test('a superseded successful refresh does not reset a newer failure or replace newer cache',async()=>{
 const personId=randomUUID(),original=memory(personId),ctx=makeContext(),gate=defer();let mode='seed'
 const h=await harness(async()=>mode==='seed'?json([original]):mode==='old'?gate.promise:denied(503,'SERVICE_UNAVAILABLE'))
 const service=h.render(ctx).service;await service.refresh([personId]);mode='old';const old=service.refresh([personId])
 mode='new';await service.refresh([personId]);h.dismiss(ctx)
 gate.resolve(json([]));await old
 await service.refresh([personId]);assert.equal(h.render(ctx).notice,null);assert.equal(h.render(ctx).records[personId][0].serverId,original.id)
 assert.deepEqual(h.notices,[readNotice]);h.unmount()
})

test('manual read, save, update and remove still report real failures during a continuing background outage',async()=>{
 const personId=randomUUID(),original=memory(personId),ctx=makeContext();let offline=false
 const h=await harness(async()=>offline?denied(503,'SERVICE_UNAVAILABLE'):json([original]))
 const service=h.render(ctx).service;await service.refresh([personId]);const shown=h.render(ctx).records[personId][0];offline=true
 await service.refresh([personId]);h.dismiss(ctx)
 await service.refresh([personId]);assert.equal(h.render(ctx).notice,null)
 assert.equal(await service.read(personId,shown),undefined);assert.equal(h.render(ctx).notice,readNotice);h.dismiss(ctx)
 assert.equal(await service.save(personId,{id:500,title:'合成新标题',body:'合成新正文'}),undefined);assert.equal(h.render(ctx).notice,writeNotice);h.dismiss(ctx)
 assert.equal(await service.update(personId,shown,{...shown,body:'合成修改正文'}),undefined);assert.equal(h.render(ctx).notice,writeNotice);h.dismiss(ctx)
 assert.equal(await service.remove(personId,shown),false);assert.equal(h.render(ctx).notice,writeNotice)
 assert.equal(h.render(ctx).records[personId][0].body,original.body);assert.deepEqual(h.notices,[readNotice,readNotice,writeNotice,writeNotice,writeNotice]);h.unmount()
})

test('editing a kept chat message only sends its title while handwritten text stays editable', async () => {
  const personId = randomUUID()
  const own = memory(personId, {
    source: { kind: 'message', messageId: randomUUID(), authorKind: 'self', createdAt: '2026-11-16T01:00:00Z' },
    body: '周六去看海',
  })
  const handwritten = memory(personId)
  const writes = []
  const ctx = makeContext()
  const h = await harness(async (route, init) => {
    if (init.method !== 'PATCH') return json([own, handwritten])
    const current = route.endsWith(own.id) ? own : handwritten
    const input = JSON.parse(init.body)
    writes.push(input)
    return json({ ...current, ...input, version: 2 })
  })
  const service = h.render(ctx).service
  await service.refresh([personId])
  const shown = h.render(ctx).records[personId]
  const quoted = shown.find(item => item.serverId === own.id)
  const manual = shown.find(item => item.serverId === handwritten.id)
  const kept = await service.update(personId, quoted, { ...quoted, title: '海边', body: '改写过的正文' })
  const edited = await service.update(personId, manual, { ...manual, title: '手写标题', body: '修正后的手写正文' })
  assert.deepEqual(writes, [{ title: '海边' }, { title: '手写标题', body: '修正后的手写正文' }])
  assert.equal(kept.body, '周六去看海')
  assert.equal(edited.body, '修正后的手写正文')
  h.unmount()
})

test('current 401, 403 and 404 responses preserve their authority and cache invalidation behavior',async t=>{
 for(const status of [401,403,404])await t.test(String(status),async()=>{
  const personId=randomUUID(),original=memory(personId);let unauthorized=0,mode='seed'
  const ctx={...makeContext(),onUnauthorized:()=>unauthorized++}
  const h=await harness(async()=>mode==='seed'?json([original]):mode==='network'?Promise.reject(new TypeError('Synthetic offline')):denied(status))
  const service=h.render(ctx).service;await service.refresh([personId]);mode='network';await service.refresh([personId]);h.dismiss(ctx)
  mode='authority';await service.refresh([personId]);const shown=h.render(ctx)
  assert.equal(shown.records[personId].length,0);assert.equal(unauthorized,status===401?1:0)
  assert.equal(shown.notice,status===404?null:status===403?'暂时无法查看或保存记忆，请到「我」的「隐私与 AI 说明」查看同意状态。':readNotice);h.unmount()
 })
})

test('old-session refresh failures cannot notify or invalidate the newly rendered session',async()=>{
 const personId=randomUUID(),ctx=makeContext(),gate=defer();let unauthorized=0
 ctx.onUnauthorized=()=>unauthorized++
 const h=await harness(()=>gate.promise),old=h.render(ctx).service.refresh([personId])
 const next={...ctx,accountId:randomUUID(),sessionId:randomUUID()};h.render(next,false)
 gate.resolve(denied(401));await old
 assert.equal(unauthorized,0);assert.equal(h.render(next).notice,null);assert.deepEqual(h.notices,[]);h.unmount()
})

const consentPath = '/v1/accounts/me/consents?limit=1'
const permissions = (scope, overrides = {}) => new Response(JSON.stringify({data: [], meta: {
  currentAuthorizationVersions: { ai_text_processing: 3 },
  currentDecisions: { ai_text_processing: scope === 'off' ? 'revoke' : 'grant' },
  aiTextProcessing: { authorizationVersion: 3, allowed: scope === 'full', automaticMemoryAllowed: scope === 'full' },
  directTextProcessing: { authorizationVersion: 3, allowed: scope !== 'off' },
  storyStorage: { allowed: true },
  ...overrides,
}}))

test('chat-only and withdrawn permissions do not read automatic notes, even when the model is available', async () => {
  const ctx = makeContext(), personId = randomUUID(), signal = new AbortController().signal
  let access = 'chat', extra = { directChatModelAvailable: true }, calls = 0
  const h = await harness(async (path, init) => {
    assert.equal(path, consentPath)
    assert.equal(init.headers.get('X-Xijie-Expected-Session'), ctx.sessionId)
    assert.equal(init.method, undefined)
    calls++
    return permissions(access, extra)
  })
  const service = h.render(ctx).service
  const open = () => service.listAutomatic(personId, null, signal)
  assert.equal((await open()).access, 'chat')
  access = 'off'
  assert.equal((await open()).access, 'off')
  access = 'full'
  extra = { aiTextProcessing: { authorizationVersion: 3, allowed: true } }
  assert.equal((await open()).access, 'off')
  extra = { directTextProcessing: { authorizationVersion: 2, allowed: true } }
  await assert.rejects(open(), { code: 'INVALID_RESPONSE' })
  assert.equal(calls, 4)
  h.unmount()
})

test('an obsolete or aborted consent response cannot open a note list', async () => {
  for (const change of ['account', 'abort']) {
    const pending = defer(), controller = new AbortController(), ctx = makeContext(), calls = []
    const h = await harness(async path => { calls.push(path); return pending.promise })
    const read = h.render(ctx).service.listAutomatic(randomUUID(), null, controller.signal)
    if (change === 'account') h.render(makeContext())
    else controller.abort()
    pending.resolve(permissions('full'))
    await assert.rejects(read, { name: 'AbortError' })
    assert.deepEqual(calls, [consentPath])
    h.unmount()
  }
})

test('reviewing, correcting and turning off a note retain person, session, version and operation identity', async () => {
  const ctx = makeContext(), personId = randomUUID(), signal = new AbortController().signal
  const base = '/v1/persons/' + personId + '/memories/automatic'
  const item = { id: randomUUID(), personId, topic: '见面', body: '东门', version: 3, userCorrected: false,
    source: { kind: 'message', excerpt: '东门见', createdAt: '2026-12-11T09:00:00Z' } }
  const calls = []
  const h = await harness(async (path, init) => {
    assert.equal(init.headers.get('X-Xijie-Expected-Session'), ctx.sessionId)
    if (path === consentPath) return permissions('full', { directChatModelAvailable: false })
    if (path === base + '?limit=12') return json([item])
    assert.equal(path, base + '/' + item.id)
    calls.push([init.method, init.headers.get('If-Match'), init.headers.get('Idempotency-Key')])
    if (init.method === 'PATCH') {
      const correction = JSON.parse(init.body)
      item.topic = correction.title; item.body = correction.body; item.userCorrected = true
    } else assert.equal(init.body, undefined)
    return json({ id: item.id, personId, version: ++item.version, state: init.method === 'PATCH' ? 'active' : 'withdrawn' })
  })
  const service = h.render(ctx).service, edit = randomUUID(), stop = randomUUID()
  const page = await service.listAutomatic(personId, null, signal)
  assert.equal(page.access, 'review')
  await service.controlAutomatic(page.items[0], edit, { title: '改地点', body: '西门' }, signal)
  const updated = (await service.listAutomatic(personId, null, signal)).items[0]
  assert.equal(updated.body, '西门')
  assert.equal(updated.source.excerpt, '东门见')
  await service.controlAutomatic(updated, stop, undefined, signal)
  assert.deepEqual(calls, [['PATCH', '"v3"', edit], ['DELETE', '"v4"', stop]])
  h.unmount()
})

test('explicit memory deletion requires the erase receipt and preserves a stable operation identity', async () => {
  const ctx = makeContext(), personId = randomUUID(), id = randomUUID(), key = randomUUID()
  const signal = new AbortController().signal, note = { id, personId, version: 9 }
  let calls = 0
  const h = await harness(async (path, init) => {
    assert.equal(path, '/v1/persons/' + personId + '/memories/automatic/' + id + '?erase=1')
    assert.equal(init.method, 'DELETE')
    assert.equal(init.body, undefined)
    assert.equal(init.headers.get('X-Xijie-Expected-Session'), ctx.sessionId)
    assert.equal(init.headers.get('If-Match'), '"v9"')
    assert.equal(init.headers.get('Idempotency-Key'), key)
    return json({ id, personId, version: 10, state: 'withdrawn', ...(calls++ ? { erased: true } : {}) })
  })
  const service = h.render(ctx).service
  await assert.rejects(service.controlAutomatic(note, key, { title: 'x', body: 'y' }, signal, true), { code: 'INVALID_ARGUMENT' })
  await assert.rejects(service.controlAutomatic(note, key, undefined, signal, true), { code: 'INVALID_RESPONSE' })
  await service.controlAutomatic(note, key, undefined, signal, true)
  assert.equal(calls, 2)
  h.unmount()
})

test('inactive notes are separated from active notes and can only be erased', async () => {
  const ctx = makeContext(), personId = randomUUID(), id = randomUUID(), signal = new AbortController().signal
  const base = '/v1/persons/' + personId + '/memories/automatic'
  const note = { id, personId, topic: '约定', body: '海边', version: 4, stopped: true, userCorrected: false,
    source: { kind: 'message', excerpt: '海边见', createdAt: '2026-12-11T09:00:00Z' } }
  const h = await harness(async (path, init) => {
    if (path === consentPath) return permissions('full')
    if (path === base + '?limit=12' || path === base + '?limit=12&view=stopped') return json([note])
    assert.equal(path, base + '/' + id + '?erase=1')
    assert.equal(init.method, 'DELETE')
    return json({ id, personId, version: 5, state: 'withdrawn', erased: true })
  })
  const service = h.render(ctx).service
  await assert.rejects(service.listAutomatic(personId, null, signal), { code: 'INVALID_RESPONSE' })
  const [inactive] = (await service.listAutomatic(personId, null, signal, true)).items
  assert.equal(inactive.stopped, true)
  await assert.rejects(service.controlAutomatic(inactive, randomUUID(), undefined, signal), { code: 'INVALID_ARGUMENT' })
  await service.controlAutomatic(inactive, randomUUID(), undefined, signal, true)
  h.unmount()
})

test('background memory reads stay quiet on a blocked profile, keep bookmark references and resume after a choice',async()=>{
 const personId=randomUUID(),ctx=makeContext()
 let calls=0
 const h=await harness(()=>++calls===1?denied(403,'FORBIDDEN'):json([memory(personId)]))
 const service=h.render(ctx).service
 for (let i=0;i<13;i++) await service.refresh([personId],undefined,false,true)
 assert.equal(calls,1)
 assert.equal(h.render(ctx).status[personId],'permission')
 assert.equal(h.render(ctx).records[personId].length,0)
 assert.deepEqual(h.notices,[])
 h.events.dispatchEvent(new Event('xijie:consents-changed'))
 await service.refresh([personId],undefined,false,true)
 assert.equal(calls,2)
 assert.equal(h.render(ctx).status[personId],'ready')
 const late=h.render(ctx).records[personId][0]
 assert(late.body)
 h.events.dispatchEvent(new Event('xijie:consents-changed'))
 assert.equal(h.render(ctx).records[personId],undefined)
 h.unmount()
})

test('a late source response cannot publish or remove anything after a change of permission', async () => {
  for (const status of [200, 404]) {
    const personId = randomUUID(), ctx = makeContext(), stale = defer(), fresh = defer()
    const item = memory(personId)
    let calls = 0
    const h = await harness(() => [json([item]), stale.promise, fresh.promise][calls++])
    const service = h.render(ctx).service
    await service.refresh([personId])
    const reading = service.read(personId, h.render(ctx).records[personId][0])
    h.events.dispatchEvent(new Event('xijie:consents-changed'))
    const loading = service.refresh([personId])
    stale.resolve(status === 200 ? json(item) : denied(status))
    assert.equal(await reading, undefined)
    assert.equal(h.render(ctx).records[personId], undefined)
    fresh.resolve(json([{ ...item, body: '新内容', version: 2 }]))
    await loading
    assert.equal(h.render(ctx).records[personId][0].body, '新内容')
    assert.equal(calls, 3)
    assert.deepEqual(h.notices, [])
    h.unmount()
  }
})
