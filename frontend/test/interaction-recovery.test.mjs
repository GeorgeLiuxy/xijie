import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import vm from 'node:vm'
import ts from '../../node_modules/typescript/lib/typescript.js'

const compile = code => ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.React } }).outputText
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(resolve => setImmediate(resolve)) }
const text = node => typeof node === 'string' ? node : node && typeof node === 'object' ? (node.props?.children ?? []).flat(Infinity).map(text).join('') : ''
const nodes = node => !node || typeof node !== 'object' ? [] : [node, ...(node.props?.children ?? []).flat(Infinity).flatMap(nodes), ...nodes(node.props?.footer)]
const response = (data, meta) => new Response(JSON.stringify({ data, ...(meta ? { meta } : {}) }))
const actor = () => ({ accountId: randomUUID(), sessionId: randomUUID(), personId: randomUUID(), onUnauthorized() {} })

async function ui(file, name, { fetch, storage = new Map(), imports = {}, globals = {}, args = [], transform = code => code, lang = 'zh-CN' } = {}) {
  let si = 0, ri = 0, ei = 0, mi = 0, props, tree, rendering = false, changedDuringRender = false
  const states = [], refs = [], effects = [], memos = [], queued = []
  const context = vm.createContext({ React: { createElement: (type, props, ...children) => ({ type, props: { ...props, children } }) },
    fetch, Headers, URLSearchParams, URL, DOMException, AbortController, AbortSignal, crypto: globalThis.crypto,
    sessionStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) },
    document: { hidden: false, visibilityState: 'visible', addEventListener() {}, removeEventListener() {} },
    window: { setTimeout:()=>1, clearTimeout(){}, setInterval: () => 1, clearInterval() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() {} }, ...globals })
  const synthetic = values => new vm.SyntheticModule(Object.keys(values), function () { for (const [k, v] of Object.entries(values)) this.setExport(k, v) }, { context })
  const react = synthetic({
    createContext: value => ({ value, Provider: 'Provider' }), useContext: value => value.value,
    useState(value) { const n = si++; if (!(n in states)) states[n] = typeof value === 'function' ? value() : value; return [states[n], next => { states[n] = typeof next === 'function' ? next(states[n]) : next; if(rendering)changedDuringRender = true }] },
    useRef(value) { const n = ri++; return refs[n] ?? (refs[n] = { current: value }) },
    useMemo(fn, deps) { const n = mi++, old = memos[n]; if (!old || deps.some((v, i) => v !== old.deps[i])) memos[n] = { deps, value: fn() }; return memos[n].value },
    useEffect(fn, deps) { const n = ei++, old = effects[n]; if (!old || deps.some((v, i) => v !== old.deps[i])) queued.push(() => { old?.cleanup?.(); effects[n] = { deps, cleanup: fn() } }) },
  })
  const cache = new Map()
  async function load(path) {
    if (cache.has(path)) return cache.get(path)
    const source = await readFile(new URL('../src/' + path, import.meta.url), 'utf8')
    const module = new vm.SourceTextModule(compile(path === file ? transform(source) : source), { context }); cache.set(path, module)
    await module.link(async specifier => {
      if (specifier === 'react') return react
      if (specifier.endsWith('/i18n')) return synthetic({ LangProvider: 'LangProvider', useI18n: () => ({ lang }), isZh: () => lang.startsWith('zh'), fmtTime: () => '' })
      if (imports[specifier]) return synthetic(imports[specifier])
      if (specifier === '../auth/FeatureConsent') return synthetic({ useFeatureRequest: () => async feature => feature })
      if (specifier === './encounter-review') return synthetic({ EncounterControls() {}, EncounterReview() {} })
      if (specifier === './connectivity' || specifier.endsWith('/mobile/connectivity')) return load('mobile/connectivity.ts')
      if (specifier === '../sessionDrafts') return synthetic({useStoryTitleDraft:()=>{
        const [value,change]=react.namespace.useState()
        return {value,change}
      }})
      if (specifier === '../serviceReferrals') return load('serviceReferrals.ts')
      if (specifier.endsWith('serviceStoryControls')) return load('serviceStoryControls.ts')
      if (specifier.endsWith('serviceReports')) return load('serviceReports.ts')
      if (specifier === './mobile/callAudio') return load('mobile/callAudio.ts')
      if (specifier === './voiceCalls') return load('voiceCalls.ts')
      if (specifier.endsWith('/model')) return synthetic({ nid: () => 1 })
      throw Error('Unexpected import ' + specifier)
    })
    await module.evaluate(); return module
  }
  const module = await load(file)
  return {
    storage,
    render(next) { if (next) props = next; let passes=0; do { assert(++passes<8);si = ri = ei = mi = 0; changedDuringRender=false;const queuedBefore=queued.length;rendering=true;tree = module.namespace[name](props, ...args);rendering=false;if(changedDuringRender)queued.splice(queuedBefore) }while(changedDuringRender); while (queued.length) queued.shift()(); return tree },
    get tree() { return tree },
    find(label, type = 'button') {
      const elements = nodes(this.render())
      const wrappingLabel = elements.find(n => n.type === 'label' && text(n) === label)
      const found = elements.find(n => n.type === type && (text(n) === label || n.props['aria-label'] === label || nodes(wrappingLabel).includes(n)))
      assert(found, 'Missing ' + label)
      return found
    },
    unmount() { effects.forEach(effect => effect?.cleanup?.()) },
  }
}

const permissions = { TextStoragePermission() {}, AiTextPermission() {}, WorldActionPermission() {}, StoryBranchesPermission() {}, OfflineLifePermission() {} }
const offline = (a, enabled, version) => ({ personId: a.personId, enabled, timeZone: enabled ? 'Asia/Shanghai' : null, version, nextRunAt: enabled ? new Date().toISOString() : null, lastRunAt: null })

test('an unknown offline enable result offers its original action before a new pause can be requested', async () => {
  const a = actor(), key = randomUUID(), path = '/v1/persons/' + a.personId + '/offline-life', storage = new Map(), writes = []
  storage.set('xijie.story.controls.' + a.accountId + '.' + a.personId, JSON.stringify({ key, path, method: 'PUT', version: 1, body: { enabled: true, timeZone: 'Asia/Shanghai' } }))
  const h = await ui('world/StoryControls.tsx', 'StoryControls', { storage, imports: { '../auth/AiTextPermission': permissions }, fetch: async (url, init) => {
    if (init.method === 'PUT') { const body = JSON.parse(init.body); writes.push({ body, key: init.headers.get('Idempotency-Key'), version: init.headers.get('If-Match') }); return response(offline(a, body.enabled, body.enabled ? 2 : 3)) }
    return response(url.endsWith('/offline-life') ? offline(a, true, 2) : [])
  } })
  h.render({ context: a, name: 'TA', onOpen() {} }); await settle()
  assert.equal(h.find('暂停离线生活').props.disabled, true)
  assert.equal(writes.length, 0)
  h.find('继续开启离线生活').props.onClick(); await settle()
  assert.equal(writes[0].body.enabled, true); assert.equal(writes[0].key, key); assert.equal(writes[0].version, '"v1"')
  assert.equal(h.find('暂停离线生活').props.disabled, false)
  h.find('暂停离线生活').props.onClick(); await settle()
  assert.equal(writes[1].body.enabled, false); assert.notEqual(writes[1].key, key); assert.equal(writes[1].version, '"v2"'); h.unmount()
})

test('retrying a storyline after a lost response keeps its name and operation identity', async () => {
  const a = actor(), writes = [], opened = []
  const branch = { id: randomUUID(), personId: a.personId, conversationId: randomUUID(), name: '另一种可能', version: 1, createdAt: new Date().toISOString(), scene: { world: { id: randomUUID(), code: 'tide', displayName: '潮汐' }, worldVersion: 1 }, fork: { conversationId: randomUUID(), messageSequence: '1', eventRevision: '0' }, canSend: true }
  const h = await ui('world/StoryControls.tsx', 'StoryControls', { imports: { '../auth/AiTextPermission': permissions }, fetch: async (path, init) => {
    if (init.method === 'POST') { writes.push({ body: init.body, key: init.headers.get('Idempotency-Key') }); if (writes.length === 1) throw Error('Lost response'); return response(branch) }
    return response(path.endsWith('/offline-life') ? offline(a, false, 1) : [])
  } })
  h.render({ context: a, name: 'TA', onOpen: b => opened.push(b) }); await settle()
  nodes(h.render()).find(n => n.type === 'input').props.onChange({ target: { value: branch.name } }); h.find('另开一条故事线').props.onClick(); await settle()
  assert.equal(h.find('另开一条故事线').props.disabled, true); assert.equal(opened.length, 0)
  h.find('继续创建这条故事线').props.onClick(); await settle()
  assert.deepEqual(writes[0], writes[1]); assert.equal(opened.length, 1); assert.equal(h.storage.size, 0); h.unmount()
})

async function reports(fetch) {
  const h = await ui('ContentReports.tsx', 'ContentReports', { fetch, imports: { './ui': { Sheet() {} } } })
  h.render({ context: actor(), children: null }); return h
}
const reportRow = () => ({ id: randomUUID(), status: 'open', version: 1, createdAt: new Date().toISOString() })

test('changing accounts clears the previous report form and fences its delayed history without remounting children', async () => {
  let complete
  const h=await reports(()=>new Promise(resolve=>complete=resolve)), oldApi=h.tree.props.value
  oldApi.open({subjectType:'message',subjectId:randomUUID()});h.render()
  h.find('补充说明（选填）','textarea').props.onChange({target:{value:'Only the previous account should see this note'}});h.render()
  assert(h.find('补充说明（选填）','textarea').props.value.includes('previous account'))
  oldApi.history();const child={type:'main',props:{children:['current application']}}
  h.render({context:actor(),children:child});complete(response([reportRow()],{nextCursor:null}));await settle()
  const next=h.render();assert(!nodes(next).some(n=>n.type==='textarea'));assert(!text(next).includes('previous account'));assert(!text(next).includes('已收到'));assert(nodes(next).includes(child));h.unmount()
})

test('report pagination does not replace the separate refresh-progress action', async () => {
  const cursor = randomUUID(), first = reportRow(), second = reportRow(), urls = []
  const h = await reports(async url => { urls.push(url); return response([url.includes('&cursor=') ? second : first], { nextCursor: url.includes('&cursor=') ? null : cursor }) })
  h.tree.props.value.history(); await settle(); h.render()
  h.find('刷新进度').props.onClick(); await settle(); assert(!urls.at(-1).includes('&cursor='))
  h.find('查看更多记录').props.onClick(); await settle(); assert(urls.at(-1).endsWith('&cursor=' + cursor))
  const records = nodes(h.render()).filter(n => n.type === 'article')
  assert.equal(records.length, 2)
  for (const row of records) assert(nodes(row).some(n => n.type === 'span' && text(n) === '已收到'))
  h.unmount()
})

test('a rejected report can be edited while an unknown report retries the original body and key', async () => {
  for (const rejected of [true, false]) {
    const writes = [], h = await reports(async (path, init) => {
      writes.push({ body: init.body, key: init.headers['Idempotency-Key'] })
      if (writes.length === 1) { if (!rejected) throw Error('Lost response'); return new Response(JSON.stringify({ error: { code: 'INVALID_ARGUMENT' } }), { status: 400 }) }
      return response(reportRow())
    })
    h.tree.props.value.open({ subjectType: 'message', subjectId: randomUUID() }); h.render()
    const reasons = nodes(h.tree).filter(n => n.type === 'input' && n.props.name === 'report-reason')
    assert.equal(reasons.length, 5); assert(reasons.every(n => !n.props.checked))
    assert.equal(h.find('提交').props.disabled, true)
    h.find('提交').props.onClick(); assert.equal(writes.length, 0)
    h.find('隐私问题', 'input').props.onChange()
    assert.equal(h.find('提交').props.disabled, false)
    h.find('补充说明（选填）', 'textarea').props.onChange({ target: { value: '保留说明' } }); h.find('提交').props.onClick(); await settle()
    assert.equal(writes.length, 1); assert.equal(JSON.parse(writes[0].body).reason, 'privacy')
    assert.equal(h.find('隐私问题', 'input').props.checked, true)
    assert.equal(nodes(h.tree).find(n => n.type === 'fieldset').props.disabled, !rejected)
    const field = h.find('补充说明（选填）', 'textarea'); assert.equal(field.props.value, '保留说明'); assert.equal(field.props.disabled, !rejected)
    if (rejected) { field.props.onChange({ target: { value: '修改后的说明' } }); h.find('提交').props.onClick() }
    else h.find('重试这次提交').props.onClick()
    await settle()
    if (rejected) { assert.notEqual(writes[0].key, writes[1].key); assert.notEqual(writes[0].body, writes[1].body) }
    else assert.deepEqual(writes[0], writes[1])
    assert(h.find('查看处理进度')); h.unmount()
  }
})

test('call history idles, wakes when a call ends, and never revives records after access denial', async () => {
  const user = { ...actor(), conversationId: randomUUID() }
  const end = '2026-12-10T12:00:10Z', start = '2026-12-10T12:00:00Z'
  const item = { id: randomUUID(), personId: user.personId, conversationId: user.conversationId, mode: 'voice',
    state: 'connected', version: 1, createdAt: start, expiresAt: end, startedAt: start, endedAt: null, durationSeconds: null, voice: 'marin' }
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  const navigator = { onLine: true }, timers = new Map()
  const window = Object.assign(new EventTarget(), {
    setTimeout(fn, ms) { timers.set(fn, ms); return fn },
    clearTimeout(fn) { timers.delete(fn) },
  })
  let reads = 0, rows = [], denied = false
  const h = await ui('voiceCalls.ts', 'useVoiceCallRecords', {
    args: [user.conversationId],
    fetch: async () => {
      reads++
      return denied ? new Response('{}', { status: 403 }) : response(rows, { nextCursor: null })
    }, globals: { window, navigator, document },
  })
  h.render(user); await settle()
  assert.deepEqual([...timers.values()], [30000])
  document.visibilityState = 'hidden'; document.dispatchEvent(new Event('visibilitychange'))
  window.dispatchEvent(new Event('xijie:call-records-changed'))
  assert.equal(reads, 1); assert.equal(timers.size, 0)
  rows = [item]
  document.visibilityState = 'visible'; document.dispatchEvent(new Event('visibilitychange')); await settle()
  assert.deepEqual([...timers.values()], [3000])
  rows = [{ ...item, version: 2, state: 'ended', endedAt: end, durationSeconds: 10 }]
  window.dispatchEvent(new Event('xijie:call-records-changed')); await settle()
  assert.equal(h.render().messages[0].secs, 10)
  assert.deepEqual([...timers.values()], [30000])
  denied = true; window.dispatchEvent(new Event('xijie:call-records-changed')); await settle()
  assert.equal(h.render().messages.length, 0)
  navigator.onLine = false; window.dispatchEvent(new Event('offline'))
  assert.equal(timers.size, 0)
  rows = []; denied = false; navigator.onLine = true; window.dispatchEvent(new Event('online')); await settle()
  assert.equal(h.render().messages.length, 0); assert.equal(reads, 4)
  assert.equal(timers.size, 0)
  assert.doesNotMatch(h.render().error, /请稍后重试/)
  window.dispatchEvent(new Event('xijie:consents-changed')); await settle()
  assert.equal(reads, 5)
  assert.equal(h.render().error, '')
  h.unmount(); window.dispatchEvent(new Event('online'))
  assert.equal(reads, 5); assert.equal(timers.size, 0)
})

test('call history drops its old view before the same chat regains access',async t=>{
  const context={...actor(),conversationId:randomUUID()},args=[context.conversationId],globals=foregroundEvents()
  const item={id:randomUUID(),personId:context.personId,conversationId:context.conversationId,mode:'voice',
    state:'ended',version:2,createdAt:'2026-12-10T12:00:00Z',expiresAt:'2026-12-10T12:00:10Z',
    startedAt:'2026-12-10T12:00:00Z',endedAt:'2026-12-10T12:00:10Z',durationSeconds:10,voice:'marin'}
  let count=0
  const h=await ui('voiceCalls.ts','useVoiceCallRecords',{args,globals,fetch:async()=>response(++count===1?[item]:[],{nextCursor:null})})
  t.after(h.unmount)
  h.render(context);await settle()
  assert.equal(h.render().messages.length,1)
  args[0]=undefined
  assert.equal(h.render().messages.length,0)
  args[0]=context.conversationId
  assert.equal(h.render().messages.length,0)
  await settle()
  assert.equal(h.render().messages.length,0)
  assert.equal(count,2)
})

test('recovering call history respects a service deadline and never retries a rejected session', async t=>{
  const user={...actor(),conversationId:randomUUID()},globals=foregroundEvents(),timers=new Map()
  globals.navigator={onLine:true}
  globals.window.setTimeout=(fn,ms)=>{timers.set(fn,ms);return fn}
  globals.window.clearTimeout=fn=>timers.delete(fn)
  let reads=0,now=1000
  globals.Date=class extends Date {static now(){return now}}
  const h=await ui('voiceCalls.ts','useVoiceCallRecords',{globals,lang:'en-US',args:[user.conversationId],fetch:async(_,init)=>{
    reads++;assert.equal(init.method??'GET','GET')
    return new Response('{}',{status:reads===1?503:403,headers:{'Retry-After':'9'}})
  }})
  t.after(h.unmount)
  h.render(user);await settle()
  assert.deepEqual([...timers.values()],[9000])
  assert.match(h.render().error,/automatically/)
  now+=3000;globals.window.dispatchEvent(new Event('online'));await settle()
  assert.equal(reads,1);assert.deepEqual([...timers.values()],[6000])
  now+=6000;globals.window.dispatchEvent(new Event('online'));await settle()
  assert.equal(reads,2);assert.equal(timers.size,0)
  assert.doesNotMatch(h.render().error,/automatically|try again/i)
  globals.window.dispatchEvent(new Event('online'));await settle()
  assert.equal(reads,2)
})

const ready = { voice: 'ready', video: 'unavailable', maxSeconds: 60 }
const capabilityUrl = '/v1/call-sessions/capabilities'
function voiceGlobals(getUserMedia, overrides = {}) {
  return {
    Blob, CustomEvent, isSecureContext: true, location: { origin: 'https://example.test' },
    document: Object.assign(new EventTarget(), { visibilityState: 'visible' }),
    window: Object.assign(new EventTarget(), { setInterval: () => 1, clearInterval() {}, setTimeout: () => 2, clearTimeout() {} }),
    AudioContext: class { async resume() {} async close() {} },
    navigator: { mediaDevices: { getUserMedia } }, WebSocket: class {}, AudioWorkletNode: class {},
    ...overrides,
  }
}

test('voice and video sheets check availability without capture, and never present a simulated video session', async () => {
  for (const voice of ['ready', 'permission', 'unavailable', 'unsupported', 'offline', 'legacy']) {
    const actorContext = actor(), actions = [], requests = []
    const h = await ui('CallInterestSheet.tsx', 'CallInterestSheet', {
      imports: { './ui': { Sheet: 'Sheet' } },
      fetch: async (path, init) => {
        requests.push([path, init.method ?? 'GET', init.headers instanceof Headers ? init.headers.get('X-Xijie-Expected-Session') : init.headers['X-Xijie-Expected-Session']])
        if (path !== capabilityUrl) return response({ voice: null, video: null, version: 1 })
        if (voice === 'offline') throw new Error('unreachable')
        if (voice === 'legacy') return new Response(JSON.stringify({error:{code:'INVALID_ARGUMENT'}}), {status:400})
        return response({ ...ready, voice: voice === 'unsupported' ? 'ready' : voice })
      },
      globals: voiceGlobals(() => actions.push('mic'), { isSecureContext: voice !== 'unsupported' }),
    })
    const props = { context: actorContext, voiceService: actorContext, onOpenVoice: review => actions.push(review), onPhotoPreview: () => actions.push('photo') }
    h.render({ ...props, kind: 'video' }); await settle()
    assert.match(text(h.render()), /实时视频暂未开放/)
    h.find('查看动态照片').props.onClick()
    h.find('登记开通提醒')
    if (voice === 'ready') h.find('改用语音通话').props.onClick()
    h.render({ ...props, kind: 'voice' })
    if (voice === 'permission') h.find('查看语音授权').props.onClick()
    else if (voice === 'ready') h.find('准备语音通话')
    else if (voice === 'unsupported') assert.match(text(h.tree), /这台设备/)
    else if (voice === 'offline') h.find('重新读取状态')
    else h.find('登记开通提醒')
    assert.deepEqual(actions, voice === 'ready' ? ['photo', false] : voice === 'permission' ? ['photo', true] : ['photo'])
    assert.equal(requests.length, 2)
    assert(requests.every(([,method,id]) => method === 'GET' && id === actorContext.sessionId))
    h.unmount()
  }
})

test('a single read-only check recovers both call availability and reminder status', async () => {
  const context = actor(), requests = []
  let online = false
  const h = await ui('CallInterestSheet.tsx', 'CallInterestSheet', {
    imports: { './ui': { Sheet: 'Sheet' } },
    fetch: async (path, init) => {
      requests.push([path, init.method ?? 'GET'])
      if (!online) throw new Error('offline')
      return response(path === capabilityUrl ? ready : { voice: null, video: null, version: 1 })
    },
    globals: voiceGlobals(() => assert.fail('a status check must not access the microphone')),
  })
  h.render({ context, kind: 'voice', voiceService: context, onOpenVoice: () => assert.fail('unexpected call') })
  await settle()
  const retry = () => nodes(h.render()).filter(n => n.type === 'button' && text(n) === '重新读取状态')
  assert.equal(retry().length, 1)
  assert.match(text(h.tree), /语音服务和提醒状态/)
  online = true
  retry()[0].props.onClick()
  h.render()
  await settle()
  assert.equal(retry().length, 0)
  h.find('准备语音通话')
  assert.equal(requests.length, 4)
  assert.equal(requests.filter(([path]) => path === capabilityUrl).length, 2)
  assert(requests.every(([,method]) => method === 'GET'))
  h.unmount()
})

test('denial, revoked agreement, missing or malformed voice service cannot create calls', async () => {
  for (const result of [ready, { voice: 'permission', video: 'unavailable' }, { voice: 'unavailable', video: 'unavailable' }, { ...ready, maxSeconds: 0 }, null]) {
    const requests = []
    let permissionPrompts = 0, closed = 0
    const h = await ui('voiceCalls.ts', 'useVoiceCall', {
      fetch: async path => { requests.push(path); return response(result) },
      globals: voiceGlobals(async () => { permissionPrompts++; throw new DOMException('Denied', 'NotAllowedError') },
        { AudioContext: class { async resume() {} async close() { closed++ } } }),
    })
    h.render({ ...actor(), conversationId: randomUUID() }); await settle(); await h.tree.start(); const view = h.render()
    assert.deepEqual(requests, [capabilityUrl])
    assert.equal(view.phase, 'primer'); assert.equal(view.call, undefined); assert.equal(view.seconds, 0)
    assert.equal(closed, 1); assert.equal(permissionPrompts, result === ready ? 1 : 0)
    if (result === ready) assert.match(view.error, /麦克风/)
    if (result?.voice === 'permission') assert.match(view.error, /同意/)
    if (result?.voice === 'unavailable') assert.match(view.error, /暂时不可用/)
    h.unmount()
  }
})

test('a missing or interrupted microphone cannot start a call while audio output is being acquired', async () => {
  for (const mode of ['empty', 'ended', 'during-route', 'silent-end']) {
    let stopped = 0
    const methods = [], requests = []
    const track = { readyState: mode === 'ended' ? 'ended' : 'live', stop() { stopped++ } }
    const tracks = mode === 'empty' ? [] : [track]
    const globals = voiceGlobals(async () => ({getTracks: () => tracks, getAudioTracks: () => tracks}))
    globals.window.Capacitor = {
      getPlatform: () => 'ios', isNativePlatform: () => true, isPluginAvailable: () => true,
      nativePromise: async (_, method) => {
        methods.push(method)
        if (method === 'begin') {
          track.readyState = 'ended'
          if (mode === 'during-route') track.onended()
          return {route:'receiver', switchable:true}
        }
      },
    }
    const h = await ui('voiceCalls.ts', 'useVoiceCall', { globals, fetch: async path => { requests.push(path); return response(ready) } })
    h.render({ ...actor(), conversationId: randomUUID() })
    await h.tree.start()
    assert.equal(h.render().phase, 'primer')
    assert.equal(h.render().busy, false)
    assert.deepEqual(requests, [capabilityUrl])
    assert.equal(stopped, tracks.length)
    assert.deepEqual(methods, ['empty','ended'].includes(mode) ? [] : ['begin','end'])
    h.unmount()
  }
})

test('cancel, hide, connection loss, account change and unmount release a late microphone without creating a session', async () => {
  for (const operation of ['end', 'hide', 'offline', 'withdraw', 'switch', 'unmount']) {
    let finish, stopped = 0
    const requests = [], globals = voiceGlobals(() => new Promise(resolve => { finish = resolve }))
    const h = await ui('voiceCalls.ts', 'useVoiceCall', { globals, fetch: async path => { requests.push(path); return response(ready) } })
    const user = { ...actor(), conversationId: randomUUID() }
    h.render(user)
    const start = h.tree.start()
    await settle()
    if (operation === 'end') await h.tree.end()
    if (operation === 'hide') { globals.document.visibilityState = 'hidden'; globals.document.dispatchEvent(new Event('visibilitychange')) }
    if (operation === 'offline') globals.window.dispatchEvent(new Event('offline'))
    if (operation === 'withdraw') globals.window.dispatchEvent(Object.assign(new Event('xijie:consents-changed'), {stopCapture:true}))
    if (operation === 'switch') h.render({ ...user, sessionId: randomUUID() })
    if (operation === 'unmount') h.unmount()
    finish({ getTracks: () => [{ stop() { stopped++ } }] })
    await start
    assert.equal(stopped, 1, operation)
    assert.deepEqual(requests, [capabilityUrl])
    if (operation !== 'unmount') { assert.equal(h.render().busy, false); h.unmount() }
  }
})

test('verified voice checks grants and stops capture, playback and captions on interruption and safety signals', async () => {
  for (const operation of ['end', 'offline', 'withdraw', 'grant-expiry', 'grant-origin', 'support-zh', 'support-en', 'unavailable-zh', 'unavailable-en']) {
    const user = { ...actor(), conversationId: randomUUID() }, id = randomUUID(), requests = [], sent = []
    let micStops = 0, socket, capture, closed = 0, played = 0, stopped = 0
    const track = { stop() { micStops++ } }
    const created = { id, personId: user.personId, conversationId: user.conversationId, mode: 'voice', version: 1,
      state: 'created', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60000).toISOString(),
      startedAt: null, endedAt: null, durationSeconds: null, maxSeconds: 60, voice: 'marin' }
    const globals = voiceGlobals(async options => {
      assert.equal(options.video, false)
      return { getTracks: () => [track], getAudioTracks: () => [track] }
    }, {
      ArrayBuffer,
      AudioContext: class {
        async resume() {} async close() { closed++ }
        currentTime = 0
        audioWorklet = { async addModule() {} }
        createGain() { return { gain: {}, connect() {} } }
        createMediaStreamSource() { return { connect() {} } }
        createBuffer(_channels, size, rate) { return { duration: size / rate, getChannelData: () => new Float32Array(size) } }
        createBufferSource() { return { connect() {}, start() { played++ }, stop() { stopped++ } } }
      },
      AudioWorkletNode: class { constructor() { capture = this } port = {}; connect(target) { return target } disconnect() {} },
      WebSocket: class {
        static OPEN = 1
        constructor(url) { socket = this; this.url = url }
        readyState = 1; bufferedAmount = 0
        send(event) { sent.push(event) }
        close() { this.readyState = 3 }
      },
    })
    const lang = operation.endsWith('-en') ? 'en' : 'zh-CN'
    const h = await ui('voiceCalls.ts', 'useVoiceCall', { globals, lang, fetch: async (path, init) => {
      requests.push(path)
      if (path === capabilityUrl) return response(ready)
      if (path === '/v1/conversations/' + user.conversationId + '/call-sessions') return response(created)
      if (path.endsWith('/grants')) return response({ url: 'wss://' + (operation === 'grant-origin' ? 'other.test' : 'example.test') + '/v1/call-sessions/' + id + '/stream',
        token: 'a'.repeat(43), expiresAt: operation === 'grant-expiry' ? 'unknown' : created.expiresAt })
      if (path === '/v1/call-sessions/' + id + '/end' && init.keepalive) return response({ ...created, state: 'ending' })
      throw new Error(path)
    } })
    h.render(user); await h.tree.start()
    if (operation.startsWith('grant-')) {
      assert.equal(socket, undefined); assert(h.render().error)
    } else {
      assert.equal(h.render().phase, 'connecting')
      capture.port.onmessage({ data: 'before' })
      assert.equal(sent.length, 0)
      socket.onmessage({ data: JSON.stringify({ type: 'state', call: { ...created, state: 'connected', version: 2, startedAt: created.createdAt } }) })
      assert.equal(h.render().phase, 'listening')
      capture.port.onmessage({ data: 'audio' }); h.tree.mute()
      capture.port.onmessage({ data: 'muted' }); h.tree.interrupt()
      assert.deepEqual(sent, ['audio', JSON.stringify({type:'mute',muted:true}), JSON.stringify({type:'interrupt'})])
      globals.window.dispatchEvent(new Event('xijie:consents-changed'))
      assert.equal(socket.readyState, 1, 'unrelated permission updates do not interrupt a call')
      if (operation.startsWith('support-') || operation.startsWith('unavailable-')) {
        h.tree.mute()
        assert.equal(track.enabled, true)
        const needsSupport = operation.startsWith('support-')
        const code = needsSupport ? 'SELF_HARM_SUPPORT_REQUIRED' : 'VOICE_RESPONSE_UNAVAILABLE'
        const handle = socket.onmessage, send = capture.port.onmessage, connectionLost = socket.onclose
        const caption = { data: JSON.stringify({ type: 'caption', responseId: 'resp_demo', delta: 'transient caption' }) }
        handle(caption)
        handle({ data: new ArrayBuffer(16) })
        handle({ data: new ArrayBuffer(16) })
        assert.equal(h.render().phase, 'replying')
        assert.equal(h.tree.caption, 'transient caption')
        handle({ data: JSON.stringify({ type: 'error', code }) })
        assert.equal(micStops, 1)
        assert.equal(stopped, 2)
        assert.equal(closed, 1)
        // Already queued browser callbacks must not clear guidance or resume a stopped call.
        handle(caption); handle({ data: new ArrayBuffer(16) }); send({ data: 'late' }); connectionLost()
        await settle()
        const view = h.render()
        assert.equal(view.call, undefined)
        assert.equal(view.phase, 'primer')
        assert.equal(view.caption, '')
        assert.equal(view.busy, false)
        assert.equal(played, 2)
        assert(!sent.includes('late'))
        assert.doesNotMatch(view.error, /再试|重试|try again|retry|SELF_HARM|VOICE_RESPONSE/u)
        if (needsSupport) assert.match(view.error, lang === 'en' ? /emergency services now.*someone you trust/ : /当地急救服务.*信任的人/)
        else {
          assert.match(view.error, lang === 'en' ? /microphone is off.*text message/ : /麦克风已关闭.*文字消息/)
          assert.doesNotMatch(view.error, /emergency services|急救/)
        }
        assert.equal(h.storage.size, 0)
      }
      else if (operation === 'end') await h.tree.end()
      else if (operation === 'withdraw') globals.window.dispatchEvent(Object.assign(new Event('xijie:consents-changed'), {stopCapture:true}))
      else globals.window.dispatchEvent(new Event('offline'))
      assert.equal(socket.readyState, 3)
      assert.equal(capture.port.onmessage, null)
    }
    h.unmount(); await settle()
    assert.equal(micStops, 1)
    assert.equal(closed, 1)
    assert.deepEqual(requests, [capabilityUrl, '/v1/conversations/' + user.conversationId + '/call-sessions', '/v1/call-sessions/' + id + '/grants', '/v1/call-sessions/' + id + '/end'])
  }
})

test('the call overlay brings a new alert into view once without moving the user again on re-render', async () => {
  const scrolls = [], voice = { phase: 'primer', error: '' }
  const h = await ui('person.tsx', 'CallOverlay', {
    transform(source) {
      const ast = ts.createSourceFile('person.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
      const overlay = ast.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === 'CallOverlay')
      return "import {useRef,useState,useEffect,useContext} from 'react'\n" + overlay.getText(ast)
    },
    globals: {
      React: { createElement(type, props, ...children) {
        if (props?.role === 'alert' && props.ref) props.ref.current = { scrollIntoView: opts => scrolls.push(opts.behavior) }
        return { type, props: { ...props, children } }
      } },
      useI18n: () => ({ lang: 'en', t: key => key }), isZh: () => false, useVoiceCall: () => voice,
      NightCtx: { value: false }, callLines() {}, useStatusTone() {}, useNativeBack() {}, clearTimeout,
      I: {}, WorldScene: 'Scene', Lens: 'Lens', VoiceCallsPermission: 'Permission',
    },
  })
  h.render({ person: { name: 'Ari' }, mode: 'voice', serviceAccount: true, voiceService: actor() })
  assert.deepEqual(scrolls, [])
  voice.error = 'Synthetic support message'
  h.render(); h.render()
  assert.deepEqual(scrolls, ['instant'])
  h.unmount()
})

test('a paused scheduler blocks new choices while an opted-in owner can still pause and check for recovery', async () => {
  const a=actor(), writes=[]
  let available=false, enabled=true
  const h=await ui('world/encounter-review.tsx','EncounterControls',{
    imports:{'./encounter-passage':{encounterPassage(){}}},
    fetch:async (url, init)=>{
      assert.equal(url,'/v1/persons/'+a.personId+'/encounters')
      if(init.method==='PUT'){
        writes.push(JSON.parse(init.body))
        if(!available&&writes.at(-1).enabled)return new Response(JSON.stringify({error:{code:'ENCOUNTER_SCHEDULER_UNAVAILABLE'}}),{status:409})
        enabled=writes.at(-1).enabled
      }
      return response({personId:a.personId,version:writes.length+1,worldVersion:1,enabled,schedulingAvailable:available})
    },
  })
  h.render({context:a});await settle()
  assert.match(text(h.render()),/新偶遇暂时停了/)
  assert.equal(nodes(h.render()).find(n=>n.type==='select').props.disabled,true)
  const pause=h.find('暂停新偶遇')
  assert.equal(pause.props.disabled,false)
  await pause.props.onClick();await settle()
  assert.deepEqual(writes,[{enabled:false}])
  const enable=h.find('为 TA 开启偶遇')
  assert.equal(enable.props.disabled,true)
  enable.props.onClick();await settle();assert.equal(writes.length,1)
  available=true;h.find('重新查看').props.onClick();h.render();await settle()
  assert.equal(h.find('为 TA 开启偶遇').props.disabled,false)
  available=false;h.find('为 TA 开启偶遇').props.onClick();await settle()
  assert.equal(h.find('为 TA 开启偶遇').props.disabled,true)
  assert.match(text(h.render()),/仍可回顾或撤回/)
  assert.equal(writes.length,2);h.unmount()
})

test('a refused storyline keeps its title editable, with no daily-life error or unconfirmed action',async()=>{
  const a=actor()
  const h=await ui('world/StoryControls.tsx','StoryControls',{imports:{'../auth/AiTextPermission':permissions},fetch:async(path,init)=>{
    if(init.method==='POST')return new Response(JSON.stringify({error:{code:'MODEL_EXECUTION_UNAVAILABLE'}}),{status:409})
    return response(path.endsWith('/offline-life')?offline(a,false,1):[])
  }})
  h.render({context:a,name:'Kai',onOpen(){assert.fail('no new storyline')}});await settle()
  nodes(h.render()).find(n=>n.type==='input').props.onChange({target:{value:'好久不见'}})
  h.find('另开一条故事线').props.onClick();await settle()
  assert.match(text(h.render()),/暂时无法另开故事线/)
  assert.doesNotMatch(text(h.render()),/独立生活暂时无法|上次操作的结果还没确认/)
  const field=nodes(h.render()).find(n=>n.type==='input')
  assert.equal(field.props.value,'好久不见');assert.equal(field.props.disabled,false)
  assert.equal(h.storage.size,0);h.unmount()
})

test('declining a new storyline or life while away keeps the title and settings untouched',async()=>{
  const a=actor(),asks=[],written=[]
  const h=await ui('world/StoryControls.tsx','StoryControls',{imports:{'../auth/AiTextPermission':permissions,
   '../auth/FeatureConsent':{useFeatureRequest:()=>async feature=>{asks.push(feature)}}},fetch:async(path,init)=>{
    if(init.method==='POST'||init.method==='PUT')written.push(path)
    return response(path.endsWith('/offline-life')?offline(a,false,1):[])
  }})
  h.render({context:a,name:'Kai',onOpen(){assert.fail('no new storyline')}});await settle()
  nodes(h.render()).find(n=>n.type==='input').props.onChange({target:{value:'好久不见'}})
  assert.deepEqual(asks,[])
  h.find('另开一条故事线').props.onClick();await settle()
  h.find('开启离线生活').props.onClick();await settle()
  assert.deepEqual(asks,['storyBranch','offlineLife'])
  assert.deepEqual(written,[])
  assert.equal(nodes(h.render()).find(n=>n.type==='input').props.value,'好久不见')
  assert.equal(h.find('开启离线生活').props.disabled,false)
  h.unmount()
})

function foregroundEvents() {
  return {
    document:Object.assign(new EventTarget(),{visibilityState:'visible',hidden:false}),
    window:Object.assign(new EventTarget(),{setTimeout,clearTimeout,setInterval,clearInterval}),
  }
}

test('the on-demand encounter journal drops late private reads, honors the retry window and stops on a refusal', async t => {
  const globals = foregroundEvents(), context = actor(), requests = [], timers = new Map()
  let now = 1_000_000, release
  globals.Date = class extends Date { static now() { return now } }
  globals.window.setTimeout = (fn, ms) => { timers.set(fn, ms); return fn }
  globals.window.clearTimeout = fn => timers.delete(fn)
  const h = await ui('world/encounter-review.tsx', 'EncounterJournal', {
    transform: source => source.replace('function EncounterJournal(', 'export function EncounterJournal('),
    imports: { './encounter-passage': { encounterPassage() { return { scene:'PRIVATE_EVENT' } } } },
    globals, fetch: async (url, init) => {
      requests.push({ url, method:init.method ?? 'GET', signal:init.signal })
      if (requests.length === 1) return new Promise(resolve => { release = resolve })
      if (requests.length === 2) return new Response('{}', { status:403 })
      if (requests.length === 3) return new Response('{}', { status:429, headers:{ 'Retry-After':'7' } })
      return response([])
    },
  })
  t.after(h.unmount)
  const wake = name => globals.window.dispatchEvent(new Event(name))
  h.render({ context }); await settle()
  assert.equal(requests.length, 1)
  wake('xijie:consents-changed'); await settle()
  assert.equal(requests[0].signal.aborted, true)
  release(response([{ id:randomUUID(), world:'tide', role:'first', activity:'leaves', occurredAt:new Date().toISOString() }]))
  await settle()
  assert.doesNotMatch(text(h.render()), /PRIVATE_EVENT|自动重试/)
  assert.match(text(h.render()), /暂时无法查看/)
  wake('online'); wake('focus'); await settle()
  assert.equal(requests.length, 2); assert.equal(timers.size, 0)
  wake('xijie:consents-changed'); await settle()
  assert.match(text(h.render()), /自动重试/)
  assert.deepEqual([...timers.values()], [7000])
  now += 2500; wake('online'); await settle()
  assert.equal(requests.length, 3); assert.deepEqual([...timers.values()], [4500])
  now += 4500; wake('online'); wake('focus'); await settle()
  assert.equal(requests.length, 4)
  assert.match(text(h.render()), /最近 30 天/)
  assert.deepEqual([...timers.values()], [10000])
  assert(requests.every(item => item.url === '/v1/persons/' + context.personId + '/encounters/events' && item.method === 'GET'))
  h.unmount(); wake('xijie:encounter-withdrawn'); wake('online')
  assert.equal(timers.size, 0); assert.equal(requests.length, 4)
})

test('chat story review waits for history access and never polls a storage refusal', async t => {
  const globals=foregroundEvents(), context=actor(), requests=[], asks=[]
  let status=403
  const h=await ui('world/StoryControls.tsx','StoryReview',{globals,lang:'en-US',imports:{
    '../auth/AiTextPermission':permissions, '../auth/FeatureConsent':{useFeatureRequest:()=>async(...args)=>asks.push(args)}
  },fetch:async(path,init)=>{
    assert.equal(init.method??'GET','GET')
    assert.equal(init.headers.get('X-Xijie-Expected-Session'),context.sessionId)
    requests.push(path)
    if(status!==200)return Response.json({error:{code:'STORAGE_PERMISSION_REQUIRED'}},{status})
    return response([{id:randomUUID(),version:1,memory:'',summary:'A quiet walk',worldVersion:1,occurredAt:'2026-11-01T10:00:00Z'}])
  }})
  t.after(h.unmount)
  h.render({context,historyState:'checking'});await settle()
  const restricted=h.render({context,historyState:'permission'});await settle()
  assert.match(text(restricted),/Review storage in this chat/)
  assert.doesNotMatch(text(restricted),/Try again|A quiet walk/)
  globals.window.dispatchEvent(new Event('focus'));await settle()
  assert.equal(requests.length,0)
  h.render({context,historyState:'ready'});await settle()
  assert.equal(requests.length,1)
  globals.window.dispatchEvent(new Event('online'));await settle()
  assert.equal(requests.length,1)
  h.find('Review text storage').props.onClick();await settle()
  assert.deepEqual(asks,[['storyAccess','review']])
  status=200;globals.window.dispatchEvent(new Event('xijie:consents-changed'));await settle()
  assert.match(text(h.render()),/A quiet walk/)
  assert.equal(requests.length,2)
  for(const historyState of ['permission','restricted','reauth','unavailable']){
    assert.doesNotMatch(text(h.render({context,historyState})),/A quiet walk|Try again/)
    globals.window.dispatchEvent(new Event('focus'));await settle()
  }
  assert.equal(requests.length,2)
})

test('story review reconnects automatically and ignores a read finishing after permission loss', async t => {
  const globals=foregroundEvents(),context=actor()
  let reads=0,complete
  const h=await ui('world/StoryControls.tsx','StoryReview',{globals,imports:{'../auth/AiTextPermission':permissions},fetch:async(path,init)=>{
    reads++;assert.equal(init.method??'GET','GET')
    if(reads===1)throw new TypeError('network')
    return new Promise(resolve=>{complete=resolve})
  }})
  t.after(h.unmount)
  h.render({context,historyState:'ready'});await settle()
  assert.match(text(h.render()),/自动更新/)
  globals.window.dispatchEvent(new Event('online'));await settle()
  assert.equal(reads,2)
  h.render({context,historyState:'permission'})
  complete(response([{id:randomUUID(),version:1,memory:'',summary:'Stale',worldVersion:1,occurredAt:'2026-11-01T10:00:00Z'}]))
  await settle()
  assert.doesNotMatch(text(h.render()),/Stale|重试/)
  assert.equal(reads,2)
})

test('a storyline denial shows a scoped review with no control that can write, then restores the unsent title',async t=>{
  const globals=foregroundEvents(),a=actor(),writes=[],asks=[]
  let status=200,gets=0
  const h=await ui('world/StoryControls.tsx','StoryControls',{globals,imports:{'../auth/AiTextPermission':permissions,
    '../auth/FeatureConsent':{useFeatureRequest:()=>async(...args)=>asks.push(args)}},fetch:async(path,init)=>{
      if((init.method??'GET')!=='GET')writes.push(path)
      else gets++
      if(status!==200)return Response.json({error:{code:'STORAGE_PERMISSION_REQUIRED'}},{status})
      return response(path.endsWith('/offline-life')?offline(a,false,1):[])
    }})
  t.after(h.unmount)
  h.render({context:a,name:'Kai',onOpen(){assert.fail('No navigation on reload')}});await settle()
  nodes(h.render()).find(n=>n.type==='input').props.onChange({target:{value:'Summer'}})
  status=403
  globals.window.dispatchEvent(new Event('focus'));await settle()
  const denied=h.render()
  assert.equal(nodes(denied).some(n=>n.type==='input'),false)
  assert.doesNotMatch(text(denied),/开启离线生活|回到主线|重新打开设置/)
  const before=gets
  globals.window.dispatchEvent(new Event('focus'));await settle();assert.equal(gets,before)
  h.find('查看文字保存说明').props.onClick();await settle()
  assert.deepEqual(asks,[['storyAccess','review']])
  status=200;globals.window.dispatchEvent(new Event('xijie:consents-changed'));await settle()
  assert.equal(nodes(h.render()).find(n=>n.type==='input').props.value,'Summer')
  h.find('回到主线')
  assert.deepEqual(writes,[])
})

test('returning online refreshes story settings without opening a branch or scheduling an encounter',async t=>{
  const globals=foregroundEvents(),a=actor(),writes=[]
  let connected=false
  const h=await ui('world/StoryControls.tsx','StoryControls',{globals,imports:{'../auth/AiTextPermission':permissions},fetch:async(path,init)=>{
    if((init.method??'GET')!=='GET')writes.push(path)
    if(!connected)throw new TypeError('offline')
    return response(path.endsWith('/offline-life')?offline(a,true,2):[])
  }})
  t.after(h.unmount)
  h.render({context:a,name:'Kai',onOpen(){assert.fail()}});await settle()
  assert.match(text(h.render()),/自动更新设置/)
  connected=true;globals.window.dispatchEvent(new Event('online'));await settle()
  h.find('暂停离线生活')
  assert.deepEqual(writes,[])
})

test('call entries only probe capability and distinguish a closed service from a failed read',async()=>{
  for(const [voice,message] of [['unavailable','暂未开放'],['offline','查看状态'],['ready','语音可用'],['permission','查看授权']]){
    const calls=[],a=actor()
    const h=await ui('CallInterestSheet.tsx','CallEntry',{imports:{'./ui':{Sheet:'Sheet'}},
      globals:voiceGlobals(()=>assert.fail('no mic')),fetch:async(path,init)=>{
        calls.push([path,init.method??'GET'])
        if(voice==='offline')throw new TypeError('offline')
        return response({...ready,voice})
      }})
    h.render({service:a});await settle()
    assert.match(text(h.render()),new RegExp(message))
    assert.deepEqual(calls,[[capabilityUrl,'GET']])
    h.unmount()
  }
})

test('notification service, Android denial and transport errors have different recovery paths and preserve edits',async t=>{
  const globals=foregroundEvents(),actions=[]
  let state='closed'
  const push={
    read:async()=>{
      actions.push('read')
      if(state==='lost')throw new TypeError('offline')
      return {permission:state==='denied'?'denied':'granted',enabled:false,available:state!=='closed',
        quietHours:{start:'22:00',end:'08:00'},mutedPersonIds:[]}
    },
    enable:async()=>assert.fail(),save:async()=>assert.fail(),disable:async()=>assert.fail(),
  }
  const h=await ui('mobile/ChatPushPanel.tsx','ChatPushPanel',{globals,transform:s=>s.replaceAll('useLayoutEffect','useEffect'),
    imports:{'../ui':{Switch:'Switch',I:{}}}})
  t.after(h.unmount)
  h.render({push,zh:true,onBusy(){}});await settle()
  assert.match(text(h.render()),/服务暂未开放/)
  assert.doesNotMatch(text(h.tree),/Android|重试|开启消息通知/)
  const input=()=>nodes(h.render()).find(n=>n.type==='input')
  input().props.onChange({target:{value:'23:05'}})
  for(const [next,message] of [['lost',/恢复连接/],['denied',/Android 已阻止/],['ok',/开启消息通知/]]){
    state=next;globals.window.dispatchEvent(new Event('focus'));await settle()
    assert.match(text(h.render()),message)
    assert.equal(input().props.value,'23:05')
    assert.match(text(h.render()),/仅保留在本页/)
  }
  assert.deepEqual(actions,['read','read','read','read'])
})

for (const lang of ['en','zh-CN']) test('Play invitations only promise available records after a successful read · '+lang,async t=>{
  const zh=lang==='zh-CN'
  const historyHint=zh?/这里可查询已有邀请和奖励/:/Check existing invitations and rewards here/
  const noInvites=zh?/此版本不开放新邀请/:/New invitations are closed in this version/
  const loaded=zh?/上次同步/:/Last synced/
  const empty=zh?/还没有邀请记录/:/No invitations yet/
  const unavailable=tree=>{
    const message=text(tree)
    assert.match(message,noInvites)
    assert.doesNotMatch(message,historyHint)
    assert.doesNotMatch(message,empty)
    assert.doesNotMatch(message,loaded)
    assert.doesNotMatch(message,/Refresh|刷新/)
  }
  const globals=foregroundEvents(),a=actor(),requests=[]
  let status=503
  const free={isPlayRelease:()=>true}
  const h=await ui('gifts/InviteFriends.tsx','InviteFriends',{lang,globals,
    imports:{'../ui':{I:{Back:'back',Chevron:'next'},NightCtx:{value:false},useStatusTone(){}},
      '../commerce/freePlay':free,'./commerce/freePlay':free,'./goals.css':{},'./invite.css':{},'../worlds':{mediaRoot:'/'},
      './PublicGiftFrame':{PublicGiftFrame:'frame'},'../mobile/ContextSheet':{ContextSheet:'sheet'},
      '../deferredPage':{deferredPage:()=>null},'./client':{getPublicInvite:assert.fail,inviteStatus:assert.fail,inviteUrl:assert.fail,syncInviteRewards:assert.fail}},
    fetch:async(path,init)=>{
      requests.push([path,init.method,init.headers['X-Xijie-Expected-Session']])
      return status===200?response({link:null,records:[],receivedRewardCount:0})
        :Response.json({error:{code:status===404?'FEATURE_DISABLED':'UNAVAILABLE'}},{status})
    }})
  t.after(()=>h.unmount())
  const props={owner:a.accountId,serviceContext:a,onClose(){},onUseReward:assert.fail}
  unavailable(h.render(props));await settle()
  assert.match(text(h.render()),zh?/恢复后会自动更新邀请记录/:/will update when the connection returns/)
  unavailable(h.tree)
  status=200;globals.window.dispatchEvent(new Event('online'));await settle()
  assert.match(text(h.render()),loaded)
  assert.match(text(h.tree),empty)
  assert.match(text(h.tree),historyHint)
  status=404;globals.window.dispatchEvent(new Event('focus'));await settle()
  assert.match(text(h.render()),zh?/当前无法查询记录/:/service is closed/)
  unavailable(h.tree)
  globals.window.dispatchEvent(new Event('focus'));await settle()
  assert.equal(requests.length,3)
  status=403;const next=actor()
  h.render({...props,owner:next.accountId,serviceContext:next});await settle()
  assert.match(text(h.render()),zh?/当前账号暂时无法查看邀请记录/:/account can’t access/)
  unavailable(h.tree)
  assert.equal(requests.length,4)
  requests.forEach(([path,method,id],i)=>assert.deepEqual([path,method,id],['/v1/referrals','GET',i===3?next.sessionId:a.sessionId]))
})
