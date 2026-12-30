import { strict as assert } from 'node:assert'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'

const source = await readFile(new URL('../src/mobile/chatPush.ts', import.meta.url), 'utf8')
const script = new vm.Script(ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText)
const copy = value => JSON.parse(JSON.stringify(value))
const settle = () => new Promise(resolve => setImmediate(resolve))
const root = '/v1/conversations/push/'
const prefs = () => ({ quietHours: { start: '23:15', end: '06:45' }, mutedPersonIds: [randomUUID()] })
const response = (data, status = 200) => Response.json({ data }, { status })
const target = () => ({ conversationId: randomUUID(), personId: randomUUID(), messageId: randomUUID() })

// Exercise the real TypeScript client with the ChatPushPlugin wire contract.
// This fake installation never uses the computer's cookies, network or storage.
function harness(options = {}) {
  const root = '/v1/conversations/push/' + (options.apple ? 'apns/'+options.apple+'/' : '')
  const owner = { accountId: randomUUID(), sessionId: randomUUID() }
  const installationId = randomUUID()
  const path = root + 'devices/' + installationId
  const window = new EventTarget(), document = new EventTarget(), api = {}
  document.visibilityState = 'visible'
  const calls = [], requests = [], targets = []
  const device = {
    permission: 'prompt', available: true, token: 'synthetic_' + randomUUID(),
    bindingId: undefined, pending: undefined, tokenChanged: false,
  }
  const service = { available: true, current: undefined, target: target(), denied: 0 }
  function enroll(saved = prefs()) {
    device.permission = 'granted'
    device.bindingId = randomUUID()
    service.current = { ...saved, bindingId: device.bindingId, enabled: true, configured: true, available: true }
    return { bindingId: device.bindingId, deliveryId: randomUUID() }
  }
  async function nativePromise(name, method, data) {
    calls.push({ name, method, data: copy(data) })
    if (method === 'status' || method === 'enable') {
      if (method === 'enable' && device.permission === 'prompt') device.permission = 'granted'
      const { permission, available, bindingId, token, tokenChanged } = device
      const granted = permission === 'granted' && available
      return {
        permission, available, bindingId, ...(options.apple ? {environment: options.apple} : {}),
        ...(bindingId || (method === 'enable' && granted) ? { installationId } : {}),
        ...(granted && (bindingId || method === 'enable') ? { token, tokenChanged } : {}),
      }
    }
    if (method === 'settings' && device.permission === 'denied') return {}
    if (method === 'consume') {
      const tap = device.pending
      device.pending = undefined
      return tap ?? {}
    }
    if (method === 'bind') {
      if (device.rejectBind || data.token !== device.token) throw new Error('Native token changed')
      device.bindingId = data.bindingId
      device.tokenChanged = false
      return {}
    }
    if (method === 'disable') {
      device.bindingId = device.pending = undefined
      return {}
    }
    throw new Error('Unexpected native method ' + method)
  }
  window.Capacitor = {
    nativePromise, isNativePlatform: () => true, getPlatform: () => options.apple ? 'ios' : 'android',
    isPluginAvailable: name => name === 'ChatPush', ...options.bridge,
  }
  if (options.web) delete window.Capacitor
  async function fetch(url, init) {
    const body = init.body && JSON.parse(init.body)
    const req = { url, ...init, headers: new Headers(init.headers), body }
    requests.push(req)
    const override = await service.intercept?.(req)
    if (override) return override
    if (url === root + 'availability' && init.method === 'GET') return response({ available: service.available })
    if (url === root + 'resolve' && init.method === 'POST') return response(service.target)
    if (url !== path) throw new Error('Unexpected endpoint ' + url)
    if (init.method === 'PUT') {
      const { quietHours, mutedPersonIds, expectedBindingId } = body
      if (expectedBindingId && expectedBindingId !== service.current?.bindingId) return response({}, 409)
      const bindingId = device.tokenChanged || !expectedBindingId ? randomUUID() : expectedBindingId
      service.current = { configured: true, enabled: true, available: true, bindingId, mutedPersonIds, quietHours }
    }
    if (init.method === 'DELETE') service.current = undefined
    return response(service.current ?? { configured: false, available: service.available })
  }
  script.runInNewContext({
    ...(options.ssr ? {} : { window }), document, exports: api, crypto: { randomUUID }, fetch,
    AbortController, setTimeout, clearTimeout,
  })
  const client = api.chatPushClient(owner, () => service.denied++)
  function verifyScope() {
    for (const { name, data } of calls) {
      assert.equal(name, 'ChatPush')
      assert.equal(data.accountId, owner.accountId)
      assert.equal(data.sessionId, owner.sessionId)
    }
    const keys = new Set()
    for (const req of requests) {
      assert.equal(req.headers.get('X-Xijie-Expected-Session'), owner.sessionId)
      assert.equal(req.credentials, 'same-origin')
      assert.equal(req.redirect, 'error')
      assert.equal(req.cache, 'no-store')
      assert.ok([path, root + 'availability', root + 'resolve'].includes(req.url))
      if (req.method !== 'GET') {
        const key = req.headers.get('Idempotency-Key')
        assert.match(key, /^[a-f0-9-]{36}$/)
        assert.equal(keys.has(key), false)
        keys.add(key)
      }
      if (req.body) assert.equal(req.headers.get('Content-Type'), 'application/json')
    }
  }
  const start = () => client.start(value => targets.push(copy(value)))
  const wake = async (name = 'xijie:push-changed') => {
    const surface = name === 'visibilitychange' ? document : window
    surface.dispatchEvent(new Event(name))
    await settle()
  }
  return { client, service, device, owner, requests, calls, targets, enroll, verifyScope, path, start, wake, document }
}

test('web, server rendering, iOS and Android builds without the plugin have no notification side effects', async () => {
  for (const options of [
    { ssr: true }, { web: true }, { bridge: { isNativePlatform: () => false } },
    { bridge: { getPlatform: () => 'ios', isPluginAvailable: () => false } }, { bridge: { isPluginAvailable: () => false } },
    { bridge: { nativePromise: undefined } }, { bridge: { isPluginAvailable: undefined } },
  ]) {
    const h = harness(options)
    assert.equal(h.client, undefined)
    await h.wake()
    assert.deepEqual(h.requests, [])
    assert.deepEqual(h.calls, [])
  }
})

test('launch never requests permission; opt-in, schedules, person muting and disable stay on this session', async () => {
  const h = harness(), stop = h.start()
  await settle()
  assert.deepEqual(h.calls.map(c => c.method), ['status'])
  assert.equal(h.requests.length, 0)
  assert.deepEqual(copy(await h.client.read()), {
    permission: 'prompt', available: true, enabled: false,
    quietHours: { start: '22:00', end: '08:00' }, mutedPersonIds: [],
  })
  assert.equal(h.calls.some(c => c.method === 'enable'), false)
  const desired = prefs()
  const state = await h.client.enable(desired)
  assert.deepEqual(copy(state), { enabled: true, available: true, permission: 'granted', ...desired })
  const put = h.requests.find(req => req.method === 'PUT')
  assert.equal(put.url, h.path)
  assert.deepEqual(put.body, {
    ...desired, token: h.device.token, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  })
  const bindingId = h.service.current.bindingId
  assert.deepEqual(h.calls.find(c => c.method === 'bind').data, { ...h.owner, bindingId, token: h.device.token })
  assert.deepEqual(copy(await h.client.read()), copy(state))
  const changed = { mutedPersonIds: [], quietHours: null }
  await h.client.save(changed)
  assert.deepEqual(h.requests.at(-1).body, { ...put.body, ...changed, expectedBindingId: bindingId })
  assert.equal(h.device.bindingId, bindingId)
  assert.equal((await h.client.disable()).enabled, false)
  assert.equal(h.device.bindingId, undefined)
  const deletion = h.requests.at(-1)
  assert.equal(deletion.method, 'DELETE')
  assert.equal(deletion.headers.get('If-Match'), '"' + bindingId + '"')
  await assert.rejects(h.client.save(desired))
  assert.equal(h.requests.at(-1), deletion)
  h.verifyScope()
  stop()
})

test('unavailable service never prompts; a denied Android permission never uploads or binds a token', async () => {
  const h = harness()
  h.service.available = false
  await assert.rejects(h.client.enable(prefs()))
  assert.equal(h.calls.length, 0)
  h.service.available = true
  h.device.permission = 'denied'
  await assert.rejects(h.client.enable(prefs()))
  assert.equal((await h.client.read()).permission, 'denied')
  assert.equal(h.requests.every(req => req.method === 'GET'), true)
  assert.equal(h.calls.some(c => c.method === 'bind'), false)
  h.verifyScope()
})

test('foreground refresh writes only a rotated token, matching the old binding and retaining remote preferences', async () => {
  const h = harness(), saved = prefs()
  const old = h.enroll(saved)
  const stop = h.start()
  await h.wake('online')
  await h.wake('visibilitychange')
  assert.deepEqual(h.requests, [])
  h.document.visibilityState = 'hidden'
  h.device.tokenChanged = true
  h.device.token = 'refreshed_' + randomUUID()
  await h.wake()
  assert.deepEqual(h.requests, [])
  h.document.visibilityState = 'visible'
  await Promise.all([h.wake('visibilitychange'), h.wake('online'), h.wake()])
  assert.deepEqual(h.requests.map(req => req.method), ['GET', 'PUT'])
  assert.deepEqual(h.requests[1].body, {
    ...saved, expectedBindingId: old.bindingId, token: h.device.token,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  })
  assert.notEqual(h.device.bindingId, old.bindingId)
  assert.equal(h.device.bindingId, h.service.current.bindingId)
  assert.equal(h.calls.some(c => c.method === 'enable'), false)
  h.verifyScope()
  stop()
})

test('background token renewal never re-enables a missing or replaced server binding', async () => {
  for (const replaced of [false, true]) {
    const h = harness()
    h.enroll()
    h.device.tokenChanged = true
    if (replaced) h.service.current.bindingId = randomUUID()
    else h.service.current = undefined
    const stop = h.start()
    await settle()
    assert.deepEqual(h.requests.map(req => req.method), ['GET'])
    assert.equal(h.calls.some(c => c.method === 'bind'), false)
    stop()
  }
})

test('only an authoritative missing device clears the stale binding, and registration is manual', async () => {
  const h = harness()
  const old = h.enroll()
  h.service.current = undefined
  h.service.available = false
  await h.client.read()
  assert.equal(h.device.bindingId, old.bindingId)
  h.service.available = true
  assert.equal((await h.client.read()).enabled, false)
  assert.equal(h.device.bindingId, undefined)
  assert.equal(h.requests.every(req => req.method === 'GET'), true)
  assert.equal((await h.client.enable(prefs())).enabled, true)
  assert.notEqual(h.device.bindingId, old.bindingId)
  assert.equal(h.requests.at(-1).body.expectedBindingId, undefined)
  h.verifyScope()
})

test('a tap consumes one matching notification once; stale IDs and malformed routes never navigate', async () => {
  const h = harness(), tap = h.enroll()
  h.device.pending = tap
  const stop = h.start()
  await Promise.all([h.wake(), h.wake('online'), h.wake('visibilitychange')])
  assert.deepEqual(h.targets, [h.service.target])
  assert.equal(h.requests.length, 1)
  assert.equal(h.requests[0].url, root + 'resolve')
  assert.equal(h.requests[0].method, 'POST')
  assert.deepEqual(h.requests[0].body, tap)
  h.device.pending = { ...tap, bindingId: randomUUID() }
  await h.wake()
  h.device.pending = { ...tap, deliveryId: 'not-an-id' }
  await h.wake()
  assert.equal(h.requests.length, 1)
  h.device.pending = { ...tap, deliveryId: randomUUID() }
  h.service.target = { ...target(), personId: 'missing' }
  await h.wake()
  assert.equal(h.targets.length, 1)
  assert.equal(h.requests.length, 2)
  h.verifyScope()
  stop()
  const calls = h.calls.length
  await h.wake()
  await h.wake('online')
  assert.equal(h.calls.length, calls)
})

test('temporary resolve failure retries on reconnect; stale session or deleted delivery cannot open a chat', async () => {
  for (const status of [503, 401, 404]) {
    const h = harness(), tap = h.enroll()
    h.device.pending = tap
    h.service.intercept = () => response({}, status)
    const stop = h.start()
    await settle()
    assert.deepEqual(h.targets, [])
    assert.equal(h.service.denied, status === 401 ? 1 : 0)
    h.service.intercept = undefined
    await h.wake('online')
    assert.deepEqual(h.targets, status === 503 ? [h.service.target] : [])
    assert.equal(h.requests.length, status === 503 ? 2 : 1)
    for (const req of h.requests) assert.deepEqual(req.body, tap)
    h.verifyScope()
    stop()
  }
})

test('logout aborts in-flight resolution, clears the local binding and rejects late replies without touching a new session', async () => {
  const h = harness(), tap = h.enroll()
  h.device.pending = tap
  let finish
  h.service.intercept = () => new Promise(resolve => { finish = resolve })
  const stop = h.start()
  await settle()
  assert.equal(h.requests.length, 1)
  await h.client.forget()
  assert.equal(h.requests[0].signal.aborted, true)
  assert.equal(h.device.bindingId, undefined)
  finish(response(h.service.target))
  await h.wake()
  await assert.rejects(h.client.read())
  assert.deepEqual(h.targets, [])
  assert.equal(h.requests.length, 1)
  h.verifyScope()
  stop()
})

test('if native token confirmation fails, a new remote binding is rolled back', async () => {
  const h = harness()
  h.device.rejectBind = true
  await assert.rejects(h.client.enable(prefs()))
  const bindingId = h.calls.find(c => c.method === 'bind').data.bindingId
  assert.equal(h.requests.at(-1).method, 'DELETE')
  assert.equal(h.requests.at(-1).headers.get('If-Match'), '"' + bindingId + '"')
  assert.equal(h.service.current, undefined)
  h.verifyScope()
})

test('a revoked OS permission still permits deletion without a token; an offline deletion retries on reconnect', async () => {
  const h = harness(), tap = h.enroll()
  h.device.permission = 'denied'
  const stop = h.start()
  await settle()
  const state = await h.client.read()
  assert.equal(state.permission, 'denied')
  assert.equal(state.enabled, true)
  h.service.intercept = req => req.method === 'DELETE' ? response({}, 503) : undefined
  await assert.rejects(h.client.disable())
  assert.equal(h.device.bindingId, undefined)
  h.service.intercept = undefined
  await h.wake('online')
  const deletions = h.requests.filter(req => req.method === 'DELETE')
  assert.equal(deletions.length, 2)
  for (const req of deletions) {
    assert.equal(req.headers.get('If-Match'), '"' + tap.bindingId + '"')
    assert.equal(req.body, undefined)
  }
  assert.equal(h.service.current, undefined)
  h.verifyScope()
  stop()
})

test('Android notification shortcut opens the blocked setting without opting in or disclosing a token',async()=>{
  const h=harness()
  h.device.permission='denied'
  assert.equal((await h.client.read()).permission,'denied')
  const before=h.requests.length
  await h.client.settings()
  assert.equal(h.requests.length,before)
  assert.equal(h.calls.at(-1).method,'settings')
  assert.deepEqual(Object.keys(h.calls.at(-1).data).sort(),['accountId','sessionId'])
  assert.equal(h.service.current,undefined)
  h.verifyScope()
})

for (const apple of ['sandbox','production']) {
  test('iOS '+apple+' keeps notifications optional, handles a tap once and isolates device routes', async () => {
    const h=harness({apple})
    h.device.token='ab'.repeat(32)
    const stop=h.start()
    await settle()
    assert.deepEqual(h.calls.map(c=>c.method),['status'])
    h.service.available=false
    await assert.rejects(h.client.enable(prefs()))
    assert.equal(h.calls.some(c=>c.method==='enable'),false)
    h.service.available=true
    const chosen=prefs()
    assert.equal((await h.client.enable(chosen)).enabled,true)
    const bindingId=h.device.bindingId
    h.device.pending={bindingId:randomUUID(), deliveryId:randomUUID()}
    await h.wake()
    assert.equal(h.targets.length,0)
    h.device.pending={bindingId,deliveryId:randomUUID()}
    await h.wake();await h.wake()
    assert.deepEqual(h.targets,[h.service.target])
    h.device.token='cd'.repeat(32);h.device.tokenChanged=true
    await h.wake()
    assert.notEqual(h.device.bindingId,bindingId)
    assert.deepEqual(h.service.current.mutedPersonIds,chosen.mutedPersonIds)
    await h.client.disable()
    assert.equal(h.service.current,undefined)
    h.device.permission='denied'
    const before=h.requests.length
    assert.equal((await h.client.read()).permission,'denied')
    await h.client.settings()
    assert.equal(h.requests.length,before+1)
    assert.equal(h.calls.at(-1).method,'settings')
    assert.ok(h.requests.every(req=>req.url.startsWith(root+'apns/'+apple+'/')))
    h.verifyScope()
    stop()
  })
}

test('older services or a missing APNs environment cannot route an Apple token to FCM', async () => {
  const old=harness({apple:'production'})
  old.service.intercept=()=>response({},404)
  assert.equal((await old.client.read()).available,false)
  await assert.rejects(old.client.enable(prefs()))
  assert.equal(old.calls.some(c=>c.method==='enable'),false)
  const missing=harness({bridge:{getPlatform:()=>'ios'}})
  await assert.rejects(missing.client.enable(prefs()))
  assert.equal(missing.requests.length,0)
})
