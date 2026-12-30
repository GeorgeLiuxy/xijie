import {loadConnectivity} from './load-connectivity.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import vm from 'node:vm'
import ts from '../../node_modules/typescript/lib/typescript.js'

const code = ts.transpileModule(await readFile(new URL('../src/auth/useIdentitySession.ts', import.meta.url), 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText
const privacyCode = ts.transpileModule(await readFile(new URL('../src/auth/privacySync.ts', import.meta.url), 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText
const passwordCode = ts.transpileModule(await readFile(new URL('../src/auth/password.ts', import.meta.url), 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText
const identifierPath = '../../../backend/services/identity/src/account-identifier.ts'
const identifierCode = ts.transpileModule(await readFile(new URL('../../backend/services/identity/src/account-identifier.ts', import.meta.url), 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText
const data = value => new Response(JSON.stringify({ data: value }))
const loginCode = ts.transpileModule(await readFile(new URL('../src/auth/loginPolicy.ts', import.meta.url), 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText
const denied = () => new Response(JSON.stringify({ error: { code: 'UNAUTHENTICATED' } }), { status: 401 })
const deferred = () => { let resolve; const promise = new Promise(r => resolve = r); return { promise, resolve } }
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(r => setImmediate(r)) }
const actor = () => ({ session: { id: randomUUID(), accountId: randomUUID(), expiresAt: '2099-01-01T00:00:00Z' }, account: { id: '', displayName: 'Synthetic' } })

async function harness({ onLine = true, deletionEntry = false, native = false, nativePlatform = 'android', timers, providerRead, userAgent = 'Mozilla/5.0', webMarket = 'global', uiLanguage = 'en', nativeHandler, loginPolicy, identityRead, providers = [{ id: 'apple', enabled: false }, { id: 'wechat', enabled: false }, { id: 'google', enabled: true }], fetcher = () => assert.fail('Unexpected request') } = {}) {
  let si = 0, ri = 0, ei = 0, ci = 0, currentActor, last
  const states = [], refs = [], effects = [], callbacks = [], queued = [], storage = new Map(), requests = [], nativeCalls = [], assigned = [], listeners = new Map()
  const markers = new Map(), changes = [], style = new Map()
  const dispatch = event => { for (const fn of listeners.get(event.type) ?? []) fn(event) }
  const context = vm.createContext({ Event, AbortController,
    localStorage: { setItem: (key, value) => { markers.set(key, value); changes.push([key,value]) } }, AbortSignal, DOMException, TextEncoder, URLSearchParams, URL, Date, crypto: globalThis.crypto,
    sessionStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) },
    location: { search: '', pathname: '/', assign: value => assigned.push(value) },
    navigator: { userAgent, onLine },
    history: { replaceState() {} },
    window: { dispatchEvent: dispatch, setTimeout: () => 1, clearTimeout() {},setInterval:()=>1,clearInterval(){}, addEventListener: (name, fn) => { const all = listeners.get(name) ?? new Set(); all.add(fn); listeners.set(name, all) }, removeEventListener: (name, fn) => listeners.get(name)?.delete(fn) },
    document:{getElementById:()=>({style:{setProperty:(k,v)=>style.set(k,v),removeProperty:k=>style.delete(k)}}),documentElement:{lang:uiLanguage},addEventListener(){},removeEventListener(){}},
    fetch: async (path, init = {}) => {
      requests.push({ path, init })
      if (path === '/v1/auth/providers') return providerRead ? providerRead() : Response.json({ data: providers, meta: { loginPolicy } })
      if (identityRead && ['/v1/sessions/current', '/v1/accounts/me'].includes(path)) return identityRead(path, init)
      if (path === '/v1/sessions/current') return currentActor ? data(currentActor.session) : denied()
      if (path === '/v1/accounts/me') return currentActor ? data(currentActor.account) : denied()
      return fetcher(path, init)
    },
  })
  if (timers) Object.assign(context.window, timers)
  const synthetic = values => new vm.SyntheticModule(Object.keys(values), function () { for (const [key, value] of Object.entries(values)) this.setExport(key, value) }, { context })
  const react = synthetic({
    useState(initial) { const i = si++; if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial; return [states[i], next => states[i] = typeof next === 'function' ? next(states[i]) : next] },
    useRef(initial) { const i = ri++; return refs[i] ?? (refs[i] = { current: initial }) },
    useCallback(fn, deps) { const i = ci++, old = callbacks[i]; if (!old || deps.some((v, j) => v !== old.deps[j])) callbacks[i] = { fn, deps }; return callbacks[i].fn },
    useEffect(fn, deps) { const i = ei++, old = effects[i]; if (!old || deps.some((v, j) => v !== old.deps[j])) queued.push(() => { old?.cleanup?.(); effects[i] = { deps, cleanup: fn() } }) },
  })
  const privacy = new vm.SourceTextModule(privacyCode, { context })
  await privacy.link(() => assert.fail('Unexpected privacy import'))
  await privacy.evaluate()
  const passwordModule=new vm.SourceTextModule(passwordCode,{context});await passwordModule.link(()=>assert.fail('Unexpected password import'));await passwordModule.evaluate()
  const imports = { './privacySync': privacy, react, './password':passwordModule, '../mobile/back': synthetic({ isNativeRuntime: () => native }), './nativeAuth': synthetic({ nativeAuth: async (...args) => { nativeCalls.push(args);if(nativeHandler)return nativeHandler(...args);throw Object.assign(Error('Legacy bridge method unavailable'),{code:'UNIMPLEMENTED'}) } }), '../mobile/chatCapture': synthetic({ clearKnownChatCapture: async () => {} }) }
  imports['../mobile/connectivity'] = await loadConnectivity(context)
  const loginModule = new vm.SourceTextModule(loginCode, { context })
  await loginModule.link(() => assert.fail('Unexpected login import')); await loginModule.evaluate()
  imports['./loginPolicy'] = loginModule
  const identifierModule=new vm.SourceTextModule(identifierCode,{context})
  await identifierModule.link(()=>assert.fail('Unexpected identifier import'));await identifierModule.evaluate()
  imports[identifierPath]=identifierModule
  imports['../operations/platform'] = synthetic({platform: () => native ? nativePlatform : 'web'})
  const module = new vm.SourceTextModule(code, { context, initializeImportMeta(meta) { meta.env = { VITE_XIJIE_MARKET:webMarket } } }); await module.link(name => imports[name] ?? assert.fail('Unexpected import: ' + name)); await module.evaluate()
  const render = () => { si = ri = ei = ci = 0; last = module.namespace.useIdentitySession(false, deletionEntry); while (queued.length) queued.shift()(); return last }
  render(); await settle(); render()
  return { render, storage, requests, nativeCalls, assigned, markers, changes, dispatch, style, listeners, get current() { return last },setServerActor(next){if(next)next.account.id=next.session.accountId;currentActor=next},async focus(){for(const fn of listeners.get('focus')??[])fn();await settle();render()}, async useActor(next) { next.account.id = next.session.accountId; currentActor = next; await last.refresh(); render() }, unmount() { effects.forEach(effect => effect?.cleanup?.()) } }
}

test('only transient startup failures may show a cached home, and a partially verified account constrains its owner', async () => {
  const { session } = actor()
  for (const [status, restore] of [[503, true], [403, false], [401, false], [200, false]]) {
    const h = await harness({ native: true, identityRead: path => path === '/v1/sessions/current' ? data(session)
      : status === 200 ? data({ id: randomUUID(), displayName: 'Another account' }) : Response.json({}, { status }) })
    const view = h.current.view
    assert.equal(view.kind, status === 401 ? 'signed-out' : 'unavailable')
    assert.equal(!!view.restoreHome, restore)
    if (restore) assert.equal(view.session.id, session.id)
    h.unmount()
  }
})

test('a failed recheck preserves only a recovery hint until the server confirms sign-out', async () => {
  const { session } = actor()
  let status = 200
  const h = await harness({ native: true, identityRead: path => status === 200
    ? data(path === '/v1/sessions/current' ? session : { id: session.accountId, displayName: 'Synthetic' })
    : Response.json({}, { status }) })
  assert.equal(h.current.view.kind, 'signed-in')
  for (status of [503, 503, 401]) {
    await h.current.refresh(true)
    const { view } = h.render()
    assert.equal(view.kind, status === 401 ? 'signed-out' : 'unavailable')
    assert.equal(!!view.wasSignedIn, status !== 401)
    assert.ok(!view.restoreHome && !view.account && !view.session)
  }
  h.unmount()
})

test('native logout retires the verified view on DELETE success without depending on a follow-up GET', async () => {
  const { session } = actor()
  let deleted = false
  const h = await harness({ native: true, identityRead: (path, init) => {
    if (init.method === 'DELETE') {
      assert.equal(init.headers['X-Xijie-Expected-Session'], session.id)
      deleted = true
      return new Response(null, { status: 204 })
    }
    assert.equal(deleted, false)
    return data(path === '/v1/sessions/current' ? session : { id: session.accountId, displayName: 'Synthetic' })
  } })
  assert.equal(h.current.view.kind, 'signed-in')
  assert.equal(await h.current.perform('logout'), true)
  assert.equal(h.render().view.kind, 'signed-out')
  assert.equal(deleted, true)
  assert.deepEqual(h.requests.filter(r => r.path === '/v1/sessions/current').map(r => r.init.method ?? 'GET'), ['GET', 'DELETE'])
  h.unmount()
})

test('the deletion page binds each authentication request to an existing account without changing ordinary sign-in',async()=>{
 for(const deletionEntry of [true,false]){
  const h=await harness({deletionEntry,fetcher:(path,init)=>{
   const body=JSON.parse(init.body)
   if(path==='/v1/auth/attempts'){
    assert.equal(body.returnRouteKey,deletionEntry?'account_deletion':'home')
    return data({attemptId:randomUUID(),expiresAt:'2099-01-01T00:00:00Z',authorizationUrl:'https://identity.example/auth'})
   }
   assert.equal(body.existingAccountOnly,deletionEntry?true:undefined)
   if(path==='/v1/auth/sms-challenges') return data({id:randomUUID(),expiresAt:'2099-01-01T00:00:00Z',resendAt:'2098-01-01T00:00:00Z'})
   assert.equal(path,'/v1/auth/password-attempts')
   return data({status:'verified'})
  }})
  const {signal}=new AbortController()
  await h.current.requestCode('sign_in','+1','6505550101',signal)
  await h.current.password.signIn({purpose:'sign_in',dial:'+1',phone:'6505550101',password:'test'},randomUUID(),signal)
  await h.current.startProvider('google','sign_in',signal)
  if(deletionEntry) for(const action of ['register','email-create','email-link'])
   await assert.rejects(h.current.password.account({action,body:{}},randomUUID(),signal),err=>err.code==='AUTH_EXISTING_ACCOUNT_REQUIRED')
  h.unmount()
 }
})

test('a deletion sign-in cannot start or resume an unrestricted native Google attempt',async()=>{
 const caps={version:1,browserProviders:['google'],googleNative:true,wechatNative:{configured:false,installed:false}}
 const h=await harness({native:true,deletionEntry:true,providers:[{id:'google',enabled:true,nativeHandoffEnabled:true,nativeSdkEnabled:true}],
  nativeHandler:method=>method==='getCapabilities'?caps:assert.fail(method)})
 assert.equal(h.current.providers.google,false)
 assert.equal(h.current.reauthProviders.google,true)
 await assert.rejects(h.current.startProvider('google','sign_in',new AbortController().signal),err=>err.code==='AUTH_PROVIDER_UNAVAILABLE')
 assert(!h.nativeCalls.some(([name])=>['prepare','getPending','launch'].includes(name)))
 h.unmount()
})

test('web capabilities accept Google without assuming exactly two providers and route the real attempt with its fixed selection', async () => {
  const attempt = randomUUID(), h = await harness({ fetcher: (path, init) => { assert.equal(path, '/v1/auth/attempts'); assert.equal(JSON.parse(init.body).provider, 'google'); assert.equal(init.redirect, 'error'); return data({ attemptId: attempt, expiresAt: '2099-01-01T00:00:00Z', authorizationUrl: 'https://identity.example/oidc/auth?direct_sign_in=social%3Agoogle' }) } })
  assert.equal(h.current.providers.google, true); assert.equal(h.current.providers.apple, false)
  await h.current.startProvider('google', 'sign_in', new AbortController().signal)
  assert.equal(h.assigned.length, 1); assert.equal(h.current.pending, null); assert.equal(JSON.parse(h.storage.get('xijie.identity.web.attempt')).attemptId, attempt)
  h.unmount()
})

test('a legacy two-provider response remains usable and a native bridge without Google capability cannot start Google', async () => {
  const old = await harness({ providers: [{ id: 'apple', enabled: true }, { id: 'wechat', enabled: false }] })
  assert.equal(old.current.providers.apple, true); assert.equal(old.current.providers.google, false); old.unmount()
  const native = await harness({ native: true }); assert.equal(native.current.providers.google, false)
  await assert.rejects(native.current.startProvider('google', 'sign_in', new AbortController().signal), error => error.code === 'AUTH_PROVIDER_UNAVAILABLE')
  assert(native.nativeCalls.every(call=>call[0]==='getCapabilities')); native.unmount()
})

test('published policy limits sign-in without removing bound reauthentication, including platform on every auth request', async () => {
  const loginPolicy = {revision:1,channels:['guest'],registration:'closed',preferred:'auto',resetEnabled:false,maintenance:true}
  const h = await harness({loginPolicy,providers:[{id:'google',enabled:false}],fetcher:()=>denied()})
  assert.equal(h.current.loginPolicy.maintenance,true)
  assert.equal(h.current.providers.google,false)
  assert.equal(h.current.reauthProviders.google,true)
  await assert.rejects(h.current.startProvider('google','sign_in',new AbortController().signal),err=>err.code==='AUTH_PROVIDER_UNAVAILABLE')
  await assert.rejects(h.current.password.policy(new AbortController().signal))
  assert.ok(h.requests.filter(r=>r.path.startsWith('/v1/auth/')).every(r=>r.init.headers['X-Xijie-Platform']==='web'))
  h.unmount()
  const native = await harness({native:true,loginPolicy,providers:[{id:'google',enabled:false,nativeHandoffEnabled:true}],
    nativeHandler:method=>method==='getCapabilities'?{version:1,browserProviders:['google'],wechatNative:{configured:false,installed:false}}:{pending:false}})
  assert.equal(native.current.providers.google,false)
  assert.equal(native.current.reauthProviders.google,true)
  assert.equal(native.requests.find(r=>r.path==='/v1/auth/providers').init.headers['X-Xijie-Platform'],'android')
  native.unmount()
})

test('native login uses the package market, web login uses its build and old native packages default to global', async () => {
  for (const [native, userAgent, webMarket, expected] of [
    [true, 'WebView ElynearMarket/mainland', 'global', 'mainland'],
    [true, 'WebView', 'mainland', 'global'],
    [false, 'ElynearMarket/mainland', 'global', 'global'],
    [false, 'Browser', 'mainland', 'mainland'],
  ]) {
    const h = await harness({native, userAgent, webMarket})
    assert.equal(h.requests.find(r=>r.path==='/v1/auth/providers').init.headers['X-Xijie-Market'], expected)
    h.unmount()
  }
})

const accountPolicy = { revision: 3, channels: ['account', 'google', 'guest'], preferred: 'account',
  registration: 'open', resetEnabled: true, maintenance: false }
const googleProvider = { id: 'google', enabled: true, nativeHandoffEnabled: true, nativeSdkEnabled: true }
const googleCaps = { version: 1, browserProviders: ['google'], googleNative: true, googleLink: true,
  wechatNative: { configured: false, installed: false } }
async function retryChannels(h) {
  h.current.retryProviders()
  h.render()
  await settle()
  h.render()
}

test('a side-by-side host without a return target never offers a false Google sign-in or starts an attempt', async () => {
  for (const published of [true, false]) {
    const channels = published ? accountPolicy.channels : ['account', 'guest']
    const h = await harness({ native: true, nativePlatform: 'android', loginPolicy: { ...accountPolicy, channels },
      providers: [googleProvider], nativeHandler(method) {
        assert.equal(method, 'getCapabilities')
        // Even an inconsistent host advertising an SDK must not override the missing return route.
        return { ...googleCaps, hasReturnTarget: false }
      } })
    assert.equal(h.current.providerState, 'ready')
    assert.equal(h.current.googleNeedsOtherApp, published)
    assert.equal(h.current.googleNative, false)
    assert.equal(h.current.googleLinkAvailable, false)
    assert.equal(h.current.reauthProviders.google, false)
    assert.equal(h.current.providers.google, false)
    assert.equal(h.current.loginPolicy.preferred, 'account')
    assert.ok(h.current.loginPolicy.channels.includes('guest'))
    const count = h.requests.length
    await assert.rejects(h.current.startProvider('google', 'sign_in', new AbortController().signal),
      error => error.code === 'AUTH_PROVIDER_UNAVAILABLE')
    assert.equal(h.requests.length, count)
    assert.equal(h.current.pending, null)
    h.unmount()
  }
})

test('temporary native errors keep account and guest available and Google can recover on retry', async () => {
  for (const invalid of [undefined, { ...googleCaps, googleNative: 'true' }, { ...googleCaps, hasReturnTarget: 'true' },
    { ...googleCaps, browserProviders: ['google', 'google'] }]) {
    let ready = false
    const h = await harness({ native: true, loginPolicy: accountPolicy, providers: [googleProvider],
      nativeHandler(method) {
        if (method === 'getPending') return { pending: false }
        assert.equal(method, 'getCapabilities')
        if (ready) return googleCaps
        if (!invalid) throw Error('Bridge interrupted')
        return invalid
      } })
    assert.equal(h.current.providerState, 'failed')
    assert.equal(h.current.loginPolicy.preferred, 'account')
    assert.ok(h.current.loginPolicy.channels.includes('guest'))
    assert.equal(h.current.providers.google, false)
    await assert.rejects(h.current.startProvider('google', 'sign_in', new AbortController().signal),
      e => e.code === 'AUTH_PROVIDER_UNAVAILABLE')
    ready = true
    await retryChannels(h)
    assert.equal(h.current.providerState, 'ready')
    assert.equal(h.current.providers.google, true)
    assert.equal(h.current.googleNative, true)
    assert.equal(h.current.googleLinkAvailable, true)
    assert.ok(h.nativeCalls.every(([name]) => ['getCapabilities', 'getPending'].includes(name)))
    h.unmount()
  }
})

test('a stalled capability read expires, clears its timer and cannot override a later result', async () => {
  const stalled = deferred(), scheduled = new Map()
  let tries = 0
  const h = await harness({ native: true, loginPolicy: accountPolicy, providers: [googleProvider],
    timers: {
      setTimeout(fn, ms) { scheduled.set(fn, ms); return fn },
      clearTimeout(fn) { scheduled.delete(fn) },
    },
    nativeHandler: method => method === 'getCapabilities'
      ? ++tries === 1 ? stalled.promise : googleCaps : { pending: false } })
  const timeout = [...scheduled].find(([, ms]) => ms === 6000)?.[0]
  assert.equal(typeof timeout, 'function')
  timeout()
  await settle()
  assert.equal(h.render().providerState, 'failed')
  assert.equal(scheduled.has(timeout), false)
  await retryChannels(h)
  stalled.resolve({ ...googleCaps, browserProviders: [] })
  await settle()
  assert.equal(h.render().providers.google, true)
  assert.equal([...scheduled.values()].includes(6000), false)
  h.unmount()
})

test('a rejected provider refresh retires old native sign-in, linking and reauthentication grants', async () => {
  let failed = false
  const h = await harness({ native: true, nativeHandler: method => method === 'getCapabilities' ? googleCaps : { pending: false },
    providerRead: () => failed ? new Response(null, { status: 503 }) : Response.json({ data: [googleProvider], meta: { loginPolicy: accountPolicy } }) })
  assert.equal(h.current.googleNative, true)
  failed = true
  await retryChannels(h)
  assert.equal(h.current.providerState, 'failed')
  assert.equal(h.current.googleNative, false)
  assert.equal(h.current.googleLinkAvailable, false)
  assert.equal(h.current.reauthProviders.google, false)
  assert.equal(h.current.providers.google, false)
  h.unmount()
})

test('a missing or disabled channel does not invite futile retries or an Android picker on iOS', async () => {
  for (const [nativePlatform, channels, caps, enabled] of [
    ['ios', ['account', 'guest'], null, false],
    ['ios', accountPolicy.channels, googleCaps, true],
    ['android', accountPolicy.channels, { ...googleCaps, browserProviders: [] }, false],
    ['android', ['account', 'guest'], null, false],
  ]) {
    const h = await harness({ native: true, nativePlatform, providers: [googleProvider],
      loginPolicy: { ...accountPolicy, channels }, nativeHandler: method => method === 'getCapabilities' ? caps : { pending: false } })
    assert.equal(h.requests.find(r => r.path === '/v1/auth/providers').init.headers['X-Xijie-Platform'], nativePlatform)
    assert.equal(h.current.providerState, 'ready')
    assert.equal(h.current.providers.google, enabled)
    assert.equal(h.current.googleNative, false)
    h.unmount()
  }
})

test('invalid channel lists and unsupported defaults never enable a provider', async () => {
  const policy = {revision:2,channels:['sms'],registration:'open',preferred:'auto',resetEnabled:true,maintenance:false}
  for (const invalid of [{preferred:'google'},{channels:['sms','sms']},{channels:['unknown']},{maintenance:true},{revision:-1},{registration:'unknown'}]) {
    const h = await harness({loginPolicy:{...policy,...invalid}})
    assert.equal(h.current.providerState,'failed')
    assert.equal(h.current.providers.google,false)
    h.unmount()
  }
})

test('a canceled SMS response cannot restore an attempt even when its transport ignores cancellation', async () => {
  const gate = deferred(), id = randomUUID(), h = await harness({ fetcher: () => gate.promise }), controller = new AbortController()
  const sending = h.current.requestCode('sign_in', '+86', '13800000000', controller.signal); controller.abort()
  gate.resolve(data({ id, expiresAt: '2099-01-01T00:00:00Z', resendAt: '2098-01-01T00:00:00Z' }))
  await assert.rejects(sending, error => error.name === 'AbortError'); assert.equal(h.storage.size, 0); assert.equal(h.render().pending, null); h.unmount()
})

test('a session change in another page retires a pending login before its late code arrives', async () => {
  const gate = deferred(), h = await harness({ fetcher: () => gate.promise })
  const old = h.current, signal = new AbortController().signal
  const sending = old.requestCode('sign_in', '+86', '13800000000', signal)
  h.dispatch({ type: 'storage', key:'xijie.privacy.v1.session', newValue: randomUUID() })
  gate.resolve(data({id:randomUUID(),expiresAt:'2099-01-01T00:00:00Z',resendAt:'2098-01-01T00:00:00Z'}))
  await assert.rejects(sending,{ name:'AbortError' })
  assert.equal(h.render().pending,null)
  assert.equal(h.current.loginRevision,old.loginRevision+1)
  assert.equal(h.storage.size,0)
  await assert.rejects(old.requestCode('sign_in','+86','13800000000',signal),{ name:'AbortError' })
  h.unmount()
})

test('switching the verified account fences both a late SMS response and an old callable before either writes pending state', async () => {
  const gate = deferred(), h = await harness({ fetcher: () => gate.promise }), first = actor(), second = actor()
  await h.useActor(first); const old = h.current, sending = old.requestCode('switch', '+86', '13800000000', new AbortController().signal)
  await settle(); await h.useActor(second)
  gate.resolve(data({ id: randomUUID(), expiresAt: '2099-01-01T00:00:00Z', resendAt: '2098-01-01T00:00:00Z' }))
  await assert.rejects(sending, error => error.name === 'AbortError'); assert.equal(h.storage.size, 0)
  const before = h.requests.length; await assert.rejects(old.requestCode('switch', '+86', '13900000000', new AbortController().signal), error => error.name === 'AbortError')
  assert.equal(h.requests.length, before); assert.equal(h.render().pending, null); h.unmount()
})

test('Android Google uses the system picker only on supported global devices and honors explicit browser fallback',async()=>{
  for (const [device,server,market,fallback,google,unavailable] of [
    [true,true,'global',false,true],[true,true,'global',true,false],[false,true,'global',false,false],
    [true,false,'global',false,false],[true,true,'mainland',false,false],[true,true,'global',false,true,true],
  ]){
    const id=randomUUID(), startKey=randomUUID(), nonce='n'.repeat(43), serverClientId='123-web.apps.googleusercontent.com'
    const journal={pending:true,provider:'google',purpose:'sign_in',startKey,redeemKey:randomUUID(),verifierChallenge:'a'.repeat(64),launchProof:'b'.repeat(43),expiresAt:Date.now()+250000}
    let pending={pending:false}
    const h=await harness({native:true,userAgent:'ElynearMarket/'+market,providers:[{id:'google',enabled:true,nativeHandoffEnabled:true,nativeSdkEnabled:server}],
      nativeHandler:(method,args)=>{
        if(method==='getCapabilities')return {version:1,googleNative:device,browserProviders:['google'],wechatNative:{configured:false,installed:false}}
        if(method==='getPending')return pending
        if(method==='prepare'){assert.equal(args.transport,google?'google_sdk':undefined);return journal}
        if(method==='launch'){
          assert.equal(args.transport,google?'google_sdk':undefined)
          assert.equal(args.nonce,google?nonce:undefined)
          assert.equal(args.serverClientId,google?serverClientId:undefined)
          pending={...journal,attemptId:id,transport:args.transport,failed:true,stage:'failed',failureCode:unavailable?'AUTH_PROVIDER_UNAVAILABLE':'AUTH_CANCELLED'}
          return {}
        }
        if(method==='clear'){pending={pending:false};return {}}
        assert.fail(method)
      },
      fetcher:(path,init)=>{
        assert.equal(path,'/v1/auth/native-attempts')
        assert.equal(JSON.parse(init.body).transport,google?'google_sdk':undefined)
        return data({attemptId:id,expiresAt:new Date(journal.expiresAt).toISOString(),...(google?{nonce,serverClientId}:{launchUrl:'https://app.example/launch'})})
      }})
    await h.current.startProvider('google','sign_in',new AbortController().signal,undefined,fallback)
    h.render()
    await h.focus()
    assert.equal(h.current.pending,null)
    if(google)assert.equal(h.current.notice,unavailable?'google-picker-unavailable':null)
    assert.equal(h.nativeCalls.filter(([method])=>method==='launch').length,1)
    assert.equal(h.assigned.length,0)
    h.unmount()
  }
})

test('modern native Google requires both server and bridge capability and launches the original first-party handoff',async()=>{
  const startKey=randomUUID(),id=randomUUID(),native={pending:true,provider:'google',purpose:'sign_in',startKey,redeemKey:randomUUID(),verifierChallenge:'a'.repeat(64),launchProof:'b'.repeat(43),expiresAt:Date.now()+300000},caps={version:1,browserProviders:['apple','google','wechat'],wechatNative:{configured:false,installed:false}}
  const h=await harness({native:true,providers:[{id:'google',enabled:true,nativeHandoffEnabled:true}],nativeHandler:(method)=>method==='getCapabilities'?caps:method==='getPending'?{pending:false}:method==='prepare'?native:method==='launch'?{}:assert.fail(method),fetcher:(path,init)=>{assert.equal(path,'/v1/auth/native-attempts');assert.equal(JSON.parse(init.body).provider,'google');assert.equal(init.headers['Idempotency-Key'],startKey);return data({attemptId:id,expiresAt:new Date(native.expiresAt).toISOString(),launchUrl:'https://app.example/v1/auth/native-launch/'+id})}})
  assert.equal(h.current.providers.google,true);await h.current.startProvider('google','sign_in',new AbortController().signal)
  const launch=h.nativeCalls.find(c=>c[0]==='launch')[1];assert.equal(launch.attemptId,id);assert.equal(launch.startKey,startKey);assert.equal(launch.expiresAt,native.expiresAt);h.unmount()
})

test('lost native starts reuse their edition-scoped server key until the user submits different terms',async()=>{
  const journal={startKey:randomUUID(),redeemKey:randomUUID(),verifierChallenge:'a'.repeat(64),launchProof:'b'.repeat(43),expiresAt:Date.now()+300000}
  const id=randomUUID(), starts=[]
  const h=await harness({native:true,providers:[{id:'google',enabled:true,nativeHandoffEnabled:true}],
    nativeHandler(method){if(method==='prepare')return journal;if(method==='getPending')return {pending:false};if(method==='launch')return {};return {version:1,browserProviders:['google'],wechatNative:{configured:false,installed:false}}},
    fetcher(path,init){assert.equal(path,'/v1/auth/native-attempts');starts.push({key:init.headers['Idempotency-Key'],digest:JSON.parse(init.body).acceptedTerms});if(starts.length<3)throw new Error('Start response lost');return data({attemptId:id,expiresAt:new Date(journal.expiresAt).toISOString(),launchUrl:'https://app.example/launch'})}})
  const start=terms=>h.current.startProvider('google','sign_in',new AbortController().signal,terms)
  await assert.rejects(start('a'.repeat(64)));await assert.rejects(start('a'.repeat(64)));await start('b'.repeat(64))
  assert.deepEqual(starts[0],starts[1]);assert.notEqual(starts[1].key,starts[2].key)
  assert.equal(starts[2].digest,'b'.repeat(64));assert.match(starts[2].key,/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.equal(h.nativeCalls.find(c=>c[0]==='launch')[1].startKey,journal.startKey);h.unmount()
})

test('WeChat SDK routing is enabled only by all server, configured-AppID and installed-app capabilities',async()=>{
  for(const [enabled,server,configured,installed]of [[false,true,true,true],[true,false,true,true],[true,true,false,true],[true,true,true,false],[true,true,true,true]]){
    const id=randomUUID(),startKey=randomUUID(),h=await harness({native:true,providers:[{id:'wechat',enabled,nativeHandoffEnabled:true,nativeSdkEnabled:server}],nativeHandler:(method)=>method==='getCapabilities'?{version:1,browserProviders:[],wechatNative:{configured,installed}}:method==='getPending'?{pending:false}:method==='prepare'?{pending:true,provider:'wechat',purpose:'sign_in',transport:'wechat_sdk',startKey,redeemKey:randomUUID(),verifierChallenge:'a'.repeat(64),launchProof:'b'.repeat(43),expiresAt:Date.now()+300000}:method==='launch'?{}:assert.fail(method),fetcher:(path,init)=>{assert.equal(path,'/v1/auth/native-attempts');assert.equal(JSON.parse(init.body).transport,'wechat_sdk');return data({attemptId:id,expiresAt:new Date(Date.now()+300000).toISOString()})}})
    assert.equal(h.current.providers.wechat,enabled&&server&&configured&&installed)
    if(enabled&&server&&configured&&installed){await h.current.startProvider('wechat','sign_in',new AbortController().signal);assert.equal(h.nativeCalls.find(c=>c[0]==='launch')[1].transport,'wechat_sdk')}
    else{await assert.rejects(h.current.startProvider('wechat','sign_in',new AbortController().signal),e=>e.code==='AUTH_PROVIDER_UNAVAILABLE');assert(!h.nativeCalls.some(c=>c[0]==='prepare'))}h.unmount()
  }
})

test('a pending native completion continues its original operation instead of deleting it and creating a second attempt',async()=>{
  const old={pending:true,provider:'wechat',purpose:'sign_in',transport:'wechat_sdk',stage:'completing',attemptId:randomUUID(),startKey:randomUUID(),redeemKey:randomUUID(),expiresAt:Date.now()+300000}
  const h=await harness({native:true,providers:[{id:'wechat',enabled:true,nativeHandoffEnabled:true,nativeSdkEnabled:true}],nativeHandler:method=>method==='getCapabilities'?{version:1,browserProviders:[],wechatNative:{configured:true,installed:true}}:method==='getPending'?old:method==='prepare'?old:assert.fail('No clear or launch: '+method)})
  await h.current.startProvider('wechat','sign_in',new AbortController().signal,'c'.repeat(64))
  assert(!h.requests.some(r=>r.path==='/v1/auth/native-attempts'||r.init.method==='DELETE'));assert(!h.nativeCalls.some(c=>c[0]==='clear'||c[0]==='launch'));assert.equal(h.render().pending.attemptId,old.attemptId);h.unmount()
})

test('password APIs preserve the exact password only in the request body, and sign-in refreshes the verified account',async()=>{
  const person=actor();let h;h=await harness({fetcher:(path,init)=>{assert.equal(path,'/v1/auth/password-attempts');assert.equal(init.redirect,'error');assert.equal(JSON.parse(init.body).password,'  private test password!  ');assert(!path.includes('private'));h.setServerActor(person);return data({status:'verified'})}})
  await h.current.password.signIn({dial:'+86',phone:'13800000000',password:'  private test password!  ',purpose:'sign_in'},randomUUID(),new AbortController().signal)
  assert.equal(h.current.view.kind,'signed-out');assert.equal(h.storage.size,0)
  assert.equal(await h.current.completePassword(),true)
  assert.equal(h.render().view.account.id,person.session.accountId);assert(![...h.storage.values()].some(v=>v.includes('password')));h.unmount()
})

test('the same password proof cannot be consumed twice and an unverified session releases the form', async () => {
  const h = await harness({ fetcher: path => {
    assert.equal(path, '/v1/auth/password-attempts')
    return data({ status: 'verified' })
  } })
  const login = () => h.current.password.signIn({ dial: '+86', phone: '13800000000', password: 'sample test password', purpose: 'sign_in' }, randomUUID(), new AbortController().signal)
  await login()
  const count = h.requests.length
  const first = h.current.completePassword()
  assert.equal(h.requests[count].path, '/v1/sessions/current')
  assert.equal(await h.current.completePassword(), false)
  assert.equal(await first, false)
  assert.equal(h.requests.length, count + 1)
  assert.equal(h.render().view.kind, 'signed-out')
  const person = actor()
  await login()
  h.setServerActor(person)
  assert.equal(await h.current.completePassword(), true)
  assert.equal(h.render().view.account.id, person.session.accountId)
  h.unmount()
})

test('email verification uses the interface language independently of the release market',async()=>{
  for (const [webMarket,uiLanguage,language] of [['global','zh-TW','zh-CN'],['mainland','en','en'],['global','ja','en']]) {
    const h=await harness({webMarket,uiLanguage,fetcher:(path,init)=>{
      assert.equal(path,'/v1/auth/account/email-code')
      assert.equal(init.headers['Accept-Language'],language)
      return data({status:'sent'})
    }})
    await h.current.password.account({action:'email-code',body:{identifier:'person@example.org',purpose:'login'}},randomUUID(),new AbortController().signal)
    h.unmount()
  }
})

test('account registration sends platform, terms and the exact password but persists neither password nor recovery code',async()=>{
  const person=actor(),key=randomUUID(),secret='  sample password  ',recoveryCode='1A23-4D56-7890-ABCD-0123-4567-89AB-CDEF'
  const loginPolicy={revision:1,channels:['account','email','guest'],preferred:'account',registration:'open',maintenance:false,resetEnabled:false}
  const body={identifier:'Somebody',password:secret,acceptedTerms:'a'.repeat(64)}
  const h=await harness({loginPolicy,fetcher:(path,init)=>{
    assert.equal(path,'/v1/auth/account/register')
    assert.equal(init.headers['Idempotency-Key'],key)
    assert.equal(init.headers['X-Xijie-Platform'],'web')
    assert.deepEqual(JSON.parse(init.body),body)
    h.setServerActor(person)
    return data({status:'verified',recoveryCode})
  }})
  assert.equal(h.requests.find(r=>r.path==='/v1/auth/providers').init.headers['X-Xijie-Login-Version'],'2')
  assert.equal(h.current.loginPolicy.preferred,'account')
  const result=await h.current.password.account({action:'register',body},key,new AbortController().signal)
  assert.equal(result.recoveryCode,recoveryCode)
  assert.equal(h.current.view.kind,'signed-out')
  assert.equal(await h.current.completePassword(),true)
  assert.equal(h.render().view.account.id,person.session.accountId)
  assert(![...h.storage.values()].some(value=>value.includes(secret)||value.includes(recoveryCode)))
  h.unmount()
})

test('a late account proof cannot authorize another session and invalid recovery responses cannot create a success',async()=>{
  const late=deferred(),first=actor()
  const h=await harness({fetcher:(path,init)=>{
    if(path.endsWith('/recover'))return data({status:'reset'})
    assert.equal(path,'/v1/auth/account/reauthenticate')
    assert.equal(init.headers['X-Xijie-Expected-Session'],first.session.id)
    return late.promise
  }})
  await assert.rejects(h.current.password.account({action:'recover',body:{}},randomUUID(),new AbortController().signal),{code:'INVALID_RESPONSE'})
  await h.useActor(first)
  const proof=h.current.password.account({action:'reauthenticate',body:{password:'example'}},randomUUID(),new AbortController().signal)
  await h.useActor(actor())
  late.resolve(data({status:'reauthenticated'}))
  await assert.rejects(proof)
  h.unmount()
})

test('implicit registration requires a usable Elynear ID before showing a new owner their receipt',async()=>{
  const body={password:'a new password',acceptedTerms:'a'.repeat(64)}
  const recoveryCode='1A23-4D56-7890-ABCD-0123-4567-89AB-CDEF'
  let assignedIdentifier
  const h=await harness({fetcher:(path,init)=>{
    assert.equal(path,'/v1/auth/account/register')
    assert.deepEqual(JSON.parse(init.body),body)
    return data({status:'verified',recoveryCode,assignedIdentifier})
  }})
  for (const unfit of [undefined,'contact@example.org']) {
    assignedIdentifier=unfit
    await assert.rejects(h.current.password.account({action:'register',body},randomUUID(),new AbortController().signal),{code:'INVALID_RESPONSE'})
  }
  assignedIdentifier='ely-141b-e351-3d42-e0f1'
  const receipt=await h.current.password.account({action:'register',body},randomUUID(),new AbortController().signal)
  assert.equal(receipt.assignedIdentifier,assignedIdentifier)
  h.unmount()
})

test('a late password challenge cannot enter a new account and the manage body never repeats or replaces its phone',async()=>{
  const gate=deferred();let body;const h=await harness({fetcher:(path,init)=>{assert.equal(path,'/v1/auth/password-challenges');body=JSON.parse(init.body);return gate.promise}}),first=actor(),second=actor();await h.useActor(first)
  const result=h.current.password.challenge({purpose:'manage'},randomUUID(),new AbortController().signal);await h.useActor(second);gate.resolve(data({id:randomUUID(),purpose:'manage',expiresAt:'2099-01-01T00:00:00Z',resendAt:'2098-01-01T00:00:00Z'}))
  await assert.rejects(result,e=>e.name==='AbortError');assert.deepEqual(body,{purpose:'manage'});assert.equal(h.storage.size,0);h.unmount()
})

test('native reauthentication accepts only its special result and the original verified account/session', async () => {
  for (const outcome of ['same-owner', 'login-result', 'different-session', 'changed-server-owner']) {
    const original = actor(), changed = actor(); let ready = false
    const pending = { pending: true, provider: 'google', purpose: 'reauthenticate', stage: 'verified', attemptId: randomUUID(), startKey: randomUUID(), redeemKey: randomUUID(), previousAccountId: original.session.accountId, expectedSessionId: original.session.id, expiresAt: Date.now() + 300000, verifier: 'v'.repeat(43), ticket: 't'.repeat(43) }
    const h = await harness({ native: true, providers: [{ id: 'google', enabled: true, nativeHandoffEnabled: true }], nativeHandler: method => method === 'getCapabilities' ? { version: 1, browserProviders: ['google'], wechatNative: { configured: false, installed: false } } : method === 'getPending' ? ready ? pending : { pending: false } : method === 'clear' ? (ready = false, {}) : assert.fail('Unexpected native ' + method), fetcher: (path, init) => {
      assert.equal(path, '/v1/auth/native-attempts/' + pending.attemptId + '/redeem'); assert.equal(init.headers['X-Xijie-Expected-Session'], original.session.id); assert.equal(init.headers['Idempotency-Key'], pending.redeemKey)
      return data({ status: outcome === 'login-result' ? 'verified' : 'reauthenticated', sessionId: outcome === 'different-session' ? changed.session.id : original.session.id, reauthenticatedAt: new Date().toISOString() })
    } })
    await h.useActor(original); ready = true
    if (outcome === 'changed-server-owner') h.setServerActor(changed)
    await h.focus(); await settle(); h.render()
    assert.equal(h.current.reauthenticated, outcome === 'same-owner' ? 1 : 0, outcome)
    assert.equal(h.current.view.session.id, original.session.id, outcome); assert.equal(h.current.view.account.id, original.session.accountId, outcome)
    assert(!h.requests.some(r => r.path === '/v1/auth/attempts' || r.path === '/v1/auth/native-attempts'), 'Reauthentication must not start a new sign-in')
    h.unmount()
  }
})

test('Google linking requires both a compatible native host and the enabled public capability', async () => {
  for (const [enabled, googleLink] of [[true,false],[false,true],[true,true]]) {
    const h = await harness({native:true, providers:[{id:'google',enabled,nativeHandoffEnabled:true}],
      nativeHandler:method=>method==='getCapabilities'
        ? {version:1,googleLink,browserProviders:['google'],wechatNative:{configured:false,installed:false}}
        : method==='getPending'?{pending:false}:assert.fail(method)})
    await h.useActor(actor())
    assert.equal(h.current.googleLinkAvailable,enabled && googleLink)
    if (!enabled || !googleLink) {
      await assert.rejects(h.current.startProvider('google','link_google',new AbortController().signal),cause=>cause.code==='AUTH_PROVIDER_UNAVAILABLE')
      assert(!h.requests.some(r=>r.path==='/v1/auth/native-attempts'))
    }
    h.unmount()
  }
})

test('Google link receipts must preserve owner and session, and distinct failures reach the user', async()=>{
  for(const outcome of ['linked','wrong-session','wrong-provider','login-receipt','conflict','trial']){
    const owner=actor()
    const attempt={pending:true,provider:'google',purpose:'link_google',stage:'verified',attemptId:randomUUID(),startKey:randomUUID(),redeemKey:randomUUID(),previousAccountId:owner.session.accountId,expectedSessionId:owner.session.id,expiresAt:Date.now()+300000,verifier:'v'.repeat(43),ticket:'t'.repeat(43)}
    let received=false
    const h=await harness({native:true,providers:[{id:'google',enabled:true,nativeHandoffEnabled:true}],
      nativeHandler:method=>method==='getCapabilities'?{version:1,googleLink:true,browserProviders:['google'],wechatNative:{configured:false,installed:false}}
        :method==='getPending'?(received?attempt:{pending:false}):method==='clear'?(received=false,{}):assert.fail(method),
      fetcher:(path,init)=>{
        assert.equal(path,'/v1/auth/native-attempts/'+attempt.attemptId+'/redeem')
        assert.equal(init.headers['X-Xijie-Expected-Session'],owner.session.id)
        if(outcome==='conflict')return Response.json({error:{code:'AUTH_GOOGLE_ALREADY_LINKED'}},{status:409})
        if(outcome==='trial')return Response.json({error:{code:'AUTH_GOOGLE_TRIAL_UNAVAILABLE'}},{status:403})
        return data({status:outcome==='login-receipt'?'verified':'linked',provider:outcome==='wrong-provider'?'apple':'google',sessionId:outcome==='wrong-session'?randomUUID():owner.session.id})
      }})
    await h.useActor(owner);received=true;await h.focus();await settle();h.render()
    assert.equal(h.current.googleLinkRevision,outcome==='linked'?1:0,outcome)
    assert.equal(h.current.view.session.id,owner.session.id)
    assert.equal(h.current.view.account.id,owner.session.accountId)
    if(outcome==='conflict')assert.equal(h.current.notice,'google-linked-elsewhere')
    if(outcome==='trial')assert.equal(h.current.notice,'google-trial-restricted')
    h.unmount()
  }
})

test('password challenge cancellation carries its required UUID operation key and cannot cross the original account scope', async () => {
  const id = randomUUID(), first = actor(), second = actor(), gate = deferred()
  let calls = 0
  const h = await harness({ fetcher: (path, init) => {
    assert.equal(path, '/v1/auth/password-challenges/' + id); assert.equal(init.method, 'DELETE')
    assert.match(init.headers['Idempotency-Key'] ?? '', /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
    assert.equal(init.headers['X-Xijie-Expected-Session'], first.session.id); assert.equal(init.body, undefined); assert.equal(init.credentials, 'same-origin'); assert.equal(init.redirect, 'error')
    return ++calls === 1 ? new Response(null, { status: 204 }) : gate.promise
  } })
  await h.useActor(first); const old = h.current
  await old.password.cancel(id, new AbortController().signal); assert.equal(calls, 1)
  const cancel = old.password.cancel(id, new AbortController().signal)
  await h.useActor(second); gate.resolve(new Response(null, { status: 204 }))
  await assert.rejects(cancel, error => error.name === 'AbortError')
  const before = h.requests.length; await assert.rejects(old.password.cancel(id, new AbortController().signal), error => error.name === 'AbortError')
  assert.equal(h.requests.length, before); assert.equal(h.current.view.account.id, second.session.accountId); h.unmount()
})

test('two session changes during an unfinished account read cannot restore the retired account', async () => {
  const old = actor(), newer = actor(), gate = deferred()
  old.account.id = old.session.accountId
  newer.account.id = newer.session.accountId
  let step = 0
  const h = await harness({ identityRead: path => {
    if (step === 2) return denied()
    if (path === '/v1/sessions/current') return data((step ? newer : old).session)
    return step ? gate.promise : data(old.account)
  } })
  assert.equal(h.current.view.kind, 'signed-in')
  step = 1
  const notify = () => h.dispatch({ type: 'storage', key: 'xijie.privacy.v1.session', newValue: randomUUID() })
  notify()
  await settle()
  assert.equal(h.render().view.kind, 'unavailable')
  assert.equal(h.current.view.restoreHome,false)
  const inflight = h.requests.at(-1)
  assert.equal(inflight.init.headers['X-Xijie-Expected-Session'], newer.session.id)
  step = 2
  notify()
  await settle()
  assert.equal(inflight.init.signal.aborted, true)
  assert.equal(h.render().view.kind, 'signed-out')
  gate.resolve(data(newer.account))
  await settle()
  assert.equal(h.render().view.kind, 'signed-out')
  assert.deepEqual(h.changes, [])
  h.unmount()
})

test('a consent indication only invalidates locally, never forwards a grant or creates a notification loop', async () => {
  const h = await harness()
  const owner = actor()
  await h.useActor(owner)
  let receipt
  h.listeners.get('xijie:consents-changed').add(event => { receipt = event })
  h.dispatch({ type: 'xijie:consents-changed', confirmedChange: true, featureGranted: 'private', account: owner.account.id })
  assert.equal(h.changes.length, 1)
  assert.equal(h.changes[0][0], 'xijie.privacy.v1.consent')
  assert.match(h.changes[0][1], /^[a-f0-9-]{36}$/)
  assert(!JSON.stringify(h.changes).includes(owner.session.id))
  assert(!JSON.stringify(h.changes).includes(owner.session.accountId))
  h.dispatch({ type: 'storage', key: 'xijie.privacy.v1.consent', newValue: randomUUID() })
  assert.equal(receipt.type, 'xijie:consents-changed')
  assert.equal(receipt.confirmedChange, undefined)
  assert.equal(receipt.featureGranted, undefined)
  assert.equal(receipt.retainChatCache, undefined)
  assert.equal(h.changes.length, 1)
  h.dispatch({type:'xijie:consents-changed',confirmedChange:true,stopCapture:true})
  assert.equal(h.changes[1][0],'xijie.privacy.v1.restrict')
  h.dispatch({type:'storage',key:h.changes[1][0],newValue:h.changes[1][1]})
  assert.equal(receipt.stopCapture,true)
  assert.equal(h.changes.length,2)
  assert.equal(h.render().view.account.id, owner.account.id)
  h.unmount()
})

test('expiry cannot retain the old page while session service hangs and same-session reconnect keeps the draft scope', async () => {
  const user = actor(), gate = deferred()
  user.account.id = user.session.accountId
  let hold = false, timer
  const h = await harness({
    timers: { setTimeout(fn) { timer = fn; return 1 } },
    identityRead: path => hold ? gate.promise : data(path === '/v1/sessions/current' ? user.session : user.account)
  })
  const scope = h.current.password.scopeKey
  await h.focus()
  assert.equal(h.current.password.scopeKey, scope)
  hold = true
  h.current.view.session.expiresAt = '2000-01-01T00:00:00Z'
  timer()
  assert.equal(h.render().view.kind, 'unavailable')
  assert.equal(h.current.view.restoreHome, false)
  gate.resolve(denied())
  await settle()
  assert.equal(h.render().view.kind, 'signed-out')
  h.unmount()
})

test('password rotation immediately retires private views and keeps only the volatile receipt through a focus change', async () => {
  const recoveryCode = '1A23-4D56-7890-ABCD-0123-4567-89AB-CDEF'
  for (const action of ['change','email-set-password']) {
    const h = await harness({ fetcher: () => data({ status:'reset', recoveryCode }) })
    await h.useActor(actor())
    const stale = h.current.password
    await stale.account({action, body:{}}, randomUUID(), new AbortController().signal)
    h.setServerActor(undefined)
    assert.equal(h.render().view.kind, 'signed-out')
    await h.focus()
    assert.equal(h.current.resetReceipt, recoveryCode)
    assert(!JSON.stringify([...h.storage, ...h.markers]).includes(recoveryCode))
    await assert.rejects(stale.authentication(new AbortController().signal), { name:'AbortError' })
    await h.current.password.changed()
    assert.equal(h.render().resetReceipt, undefined)
    h.unmount()
  }
})

test('a stale offline WebView flag cannot lock a native session or wait for a manual retry',async()=>{
 const timers=new Map(),active=actor()
 active.account.id=active.session.accountId
 let attempts=0
 const h=await harness({native:true,onLine:false,timers:{
   setTimeout(fn,ms){timers.set(fn,ms);return fn},clearTimeout(fn){timers.delete(fn)}
 },identityRead(path,init){
   assert.equal(init.method,undefined)
   if(path==='/v1/sessions/current') {
     if(++attempts<=2)throw new DOMException('Stalled route','TimeoutError')
     return data(active.session)
   }
   assert.equal(init.headers['X-Xijie-Expected-Session'],active.session.id)
   return data(active.account)
 }})
 assert.equal(h.current.view.kind,'unavailable')
 assert.equal(h.current.view.restoreHome,true)
 for (let step=0;step<2;step++) {
   const candidates=[...timers].filter(([,ms])=>ms>=1000*2**step&&ms<1000*2**step+400)
   assert.equal(candidates.length,1,'one bounded recovery timer')
   const [fn]=candidates[0]
   timers.delete(fn);fn();await settle();h.render()
 }
 assert.equal(h.current.view.kind,'signed-in')
 assert.equal(h.current.view.account.id,active.account.id)
 assert.equal(attempts,3)
 assert(!h.requests.some(({init})=>init.method==='POST'))
 h.unmount()
})

test('cold-start 429 respects Retry-After even across focus events',async()=>{
 let reads=0
 const h=await harness({native:true,identityRead(){reads++;return Response.json({error:{code:'TOO_MANY_REQUESTS'}},{status:429,headers:{'Retry-After':'24'}})}})
 assert.equal(h.current.view.kind,'unavailable')
 assert.equal(h.current.view.retryable,true)
 await h.focus();await h.focus()
 assert.equal(reads,1)
 h.unmount()
})

for (const provider of ['apple','google']) {
  test('iOS ' + provider + ' uses the configured browser, cancels quietly and redeems a matched return once', async () => {
    for (const cancel of [true, false]) {
      const id = randomUUID(), startKey = randomUUID(), login = actor()
      login.account.id = login.session.accountId
      const journal = { pending:true, provider, purpose:'sign_in', transport:'browser', startKey,
        redeemKey:randomUUID(), verifierChallenge:'a'.repeat(64), launchProof:'b'.repeat(43), expiresAt:Date.now()+220000 }
      let pending = {pending:false}, verified = false, redeems = 0, launches = 0
      const h = await harness({
        native:true, nativePlatform:'ios', userAgent:'ElynearMarket/global',
        providers:[{id:provider,enabled:true,nativeHandoffEnabled:true,nativeSdkEnabled:true}],
        nativeHandler(method,args) {
          if (method==='getCapabilities') return {version:1,googleNative:true,browserProviders:[provider],wechatNative:{configured:false,installed:false}}
          if (method==='getPending') return pending
          if (method==='prepare') { assert.equal(args.provider,provider);assert.equal(args.transport,undefined);return journal }
          if (method==='launch') {
            launches++
            assert.equal(args.transport,undefined)
            assert.equal(args.launchUrl,'https://app.example/launch')
            pending={...journal,attemptId:id,...(cancel?{stage:'failed',failed:true,failureCode:'AUTH_CANCELLED'}:
              {stage:'verified',ticket:'t'.repeat(43),verifier:'v'.repeat(43)})}
            return {}
          }
          if (method==='clear') {assert.equal(args.startKey,startKey);pending={pending:false};return {}}
          assert.fail(method)
        },
        identityRead:path=>verified?data(path==='/v1/sessions/current'?login.session:login.account):denied(),
        fetcher(path,init) {
          if (path==='/v1/auth/native-attempts') {
            assert.equal(JSON.parse(init.body).provider,provider)
            assert.equal(JSON.parse(init.body).transport,undefined)
            return data({attemptId:id,expiresAt:new Date(journal.expiresAt).toISOString(),launchUrl:'https://app.example/launch'})
          }
          assert.equal(path,'/v1/auth/native-attempts/'+id+'/redeem')
          assert.equal(init.headers['Idempotency-Key'],journal.redeemKey)
          assert.equal(JSON.parse(init.body).ticket,pending.ticket)
          redeems++;verified=true
          return data({status:'verified'})
        },
      })
      await h.current.startProvider(provider,'sign_in',new AbortController().signal)
      h.render()
      await h.focus()
      await h.focus()
      assert.equal(launches,1)
      assert.equal(redeems,cancel?0:1)
      assert.equal(h.current.pending,null)
      assert.equal(h.current.view.kind,cancel?'signed-out':'signed-in')
      if(cancel) assert.equal(h.current.notice,null)
      else assert.equal(h.current.view.account.id,login.account.id)
      h.unmount()
    }
  })
}
