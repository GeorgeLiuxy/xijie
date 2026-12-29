import { visibleCompanionText } from '../../backend/runtime/companion-safety.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import vm from 'node:vm'
import ts from '../../node_modules/typescript/lib/typescript.js'

const code = ts.transpileModule(await readFile(new URL('../src/mobile/offlineHome.ts', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText
const now = Date.parse('2030-01-01T12:00:00.000Z')
const session = () => ({ id: randomUUID(), accountId: randomUUID(), expiresAt: new Date(now + 60_000).toISOString() })
const signedIn = session => ({ kind: 'signed-in', session, account: { id: session.accountId } })
const owner = session => ({ sessionId: session.id, accountId: session.accountId, expiresAt: Date.parse(session.expiresAt) })
const row = { name: '阿宁', world: 'tide', group: false, preview: '明天见', at: now - 200 }
const snapshot = (session, changes = {}) => JSON.stringify({ version: 1, ...owner(session), savedAt: now - 100, rows: [row], ...changes })
const plain = value => JSON.parse(JSON.stringify(value))
const settle = () => new Promise(resolve => setImmediate(resolve))

async function harness({ native = true, path = '/', response = () => ({}), missing = false } = {}) {
  const calls = [], storage = [], effects = [], queued = [], states = [], refs = [], callbacks = []
  const timers = new Map(), document = new EventTarget()
  let clock = now, stateIndex, refIndex, effectIndex, callbackIndex
  const window = Object.assign(new EventTarget(), {
    Capacitor: missing ? {} : {
      nativePromise: async (plugin, method, data) => {
        calls.push({ plugin, method, data: plain(data) })
        return response(method, data)
      },
    },
    setTimeout(fn, ms) { timers.set(fn, clock + ms); return fn },
    clearTimeout(fn) { timers.delete(fn) },
  })
  const forbidden = new Proxy({}, {
    get(_, property) { storage.push(property); throw Error('Unexpected browser storage access') },
    set(_, property) { storage.push(property); throw Error('Unexpected browser storage access') },
  })
  const browser = { localStorage: forbidden, sessionStorage: forbidden, indexedDB: forbidden }
  Object.assign(window, browser)
  const context = vm.createContext({ window, document, location: { pathname: path }, ...browser, TextEncoder,
    Date: class extends Date { static now() { return clock } },
  })
  const synthetic = values => new vm.SyntheticModule(Object.keys(values), function () {
    for (const [name, value] of Object.entries(values)) this.setExport(name, value)
  }, { context })
  const changed = (prior, deps) => !prior || deps.some((value, i) => !Object.is(value, prior.deps[i]))
  const react = synthetic({
    useState(initial) {
      const i = stateIndex++
      if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial
      return [states[i], next => { states[i] = typeof next === 'function' ? next(states[i]) : next }]
    },
    useRef(initial) { const i = refIndex++; return refs[i] ??= { current: initial } },
    useCallback(fn, deps) {
      const i = callbackIndex++
      if (changed(callbacks[i], deps)) callbacks[i] = { deps, fn }
      return callbacks[i].fn
    },
    useEffect(fn, deps) {
      const i = effectIndex++, old = effects[i]
      if (changed(old, deps)) queued.push(() => { old?.cleanup?.(); effects[i] = { deps, cleanup: fn() } })
    },
  })
  const imports = { '../../../backend/runtime/companion-safety.mjs': synthetic({ visibleCompanionText }), react, './back': synthetic({ isNativeRuntime: () => native }),
    '../i18n': synthetic({ WORLD_IDS: ['courtyard', 'tide', 'isles'] }) }
  const module = new vm.SourceTextModule(code, { context })
  await module.link(name => imports[name] ?? assert.fail('Unexpected import ' + name))
  await module.evaluate()
  const args = { view: { kind: 'checking' }, enabled: true, ready: false, people: [], summaries: [], worlds: [] }
  function render(update = {}) {
    Object.assign(args, update)
    stateIndex = refIndex = effectIndex = callbackIndex = 0
    const result = module.namespace.useOfflineHome(args.view, args.enabled, args.ready, args.people, args.summaries, args.worlds, args.firstFrame)
    while (queued.length) queued.shift()()
    return result
  }
  return {
    ...module.namespace, render, calls, storage,
    writes: () => calls.filter(c => c.method === 'write').map(c => JSON.parse(c.data.snapshot)),
    fire: (event, values) => window.dispatchEvent(Object.assign(new Event(event), values)),
    interact: event => document.dispatchEvent(new Event(event)),
    advance(ms, background = false) {
      clock += ms
      if (background) document.dispatchEvent(new Event('visibilitychange'))
      else for (const [fn, at] of [...timers]) if (clock >= at) { timers.delete(fn); fn() }
    },
    unmount() { for (const effect of effects) effect?.cleanup?.() },
  }
}

test('only a bounded, unexpired home snapshot with a matching account, session and deadline is usable', async () => {
  const { decodeHome, sameHome } = await harness(), first = session()
  const saved = decodeHome(snapshot(first))
  assert.deepEqual(plain(saved.rows), [row])
  assert.equal(sameHome(saved, first), true)
  for (const change of [{ id: randomUUID() }, { accountId: randomUUID() }, { expiresAt: new Date(now + 1).toISOString() }]) {
    assert.equal(sameHome(saved, { ...first, ...change }), false)
  }
  for (const bad of [undefined, '{', 'null', ' '.repeat(524288) + snapshot(first)]) assert.equal(decodeHome(bad), null)
  for (const change of [
    { version: 2 }, { sessionId: 'invalid' }, { accountId: [first.accountId] }, { expiresAt: now },
    { savedAt: now + 70_000 }, { savedAt: 0 }, { rows: [null] }, { rows: Array(201).fill(row) },
    ...[{ name: 'A'.repeat(161) }, { world: 'invalid' }, { group: 1 }, { preview: 'a'.repeat(321) }, { at: null },
      { at: '2030-01-01' }].map(change => ({ rows: [{ ...row, ...change }] })),
  ]) assert.equal(decodeHome(snapshot(first, change)), null, JSON.stringify(change).slice(0, 120))
})

test('projection keeps only ordered display fields, excluding private service objects, stale previews and unknown groups', async () => {
  const { projectHome } = await harness()
  const people = [{ name: 'A', serverId: 'a', world: 'tide', avatar: 'private-url', story: 'private story' },
    { name: 'B', serverId: 'b', world: 'isles' }, { name: 'C', serverId: 'c', world: 'courtyard' }]
  const message = { id: 'private-id', preview: 'latest', createdAt: new Date(now - 200).toISOString(), author: { displayName: 'private' } }
  const gather = { kind: 'gather', worldId: 'w', conversationId: 'private-group', title: 'Group',
    lastActivityAt: new Date(now).toISOString(), lastMessage: { ...message, preview: 'recent' } }
  const rows = projectHome(people, [
    { kind: 'direct', personId: 'a', lastMessage: message, lastActivityAt: message.createdAt },
    { kind: 'direct', personId: 'b', lastMessage: message, lastCall: { endedAt: new Date(now - 100).toISOString() }, lastActivityAt: new Date(now - 100).toISOString() },
    gather, { ...gather, worldId: 'unknown' }, { ...gather, conversationId: null },
  ], [{ id: 'w', code: 'courtyard' }])
  assert.deepEqual(plain(rows), [
    { name: 'Group', group: true, world: 'courtyard', preview: 'recent', at: now },
    { name: 'B', group: false, world: 'isles', preview: '', at: now - 100 },
    { name: 'A', group: false, world: 'tide', preview: 'latest', at: now - 200 },
    { name: 'C', group: false, world: 'courtyard', preview: '' },
  ])
  assert.equal(projectHome(Array(205).fill(people[0]), [], []).length, 200)
})

test('an empty local read only allows early sign-in when the native session is explicitly absent', async () => {
  for (const hint of [true, false, undefined, 'false']) {
    const h = await harness({ response: () => ({ sessionPresent: hint }) })
    const checking = { kind: 'checking' }
    assert.equal(h.nativeSessionStep(checking, h.render(), false), 'checking')
    await settle()
    const local = h.render()
    assert.equal(local.snapshot, null)
    assert.equal(h.nativeSessionStep(checking, local, false), hint === false ? null : 'checking')
    const unavailable = { kind: 'unavailable', restoreHome: true, retryable: true }
    assert.equal(h.nativeSessionStep(unavailable, local, false), hint === false ? null : 'reconnect')
    assert.equal(h.nativeSessionStep({ ...unavailable, session: session() }, local, false), 'reconnect')
    assert.equal(h.nativeSessionStep({ ...unavailable, wasSignedIn: true, restoreHome: false }, local, false), 'reconnect')
    assert.equal(h.nativeSessionStep({ ...unavailable, restoreHome: false }, local, false), null)
    assert.equal(h.nativeSessionStep({ kind: 'signed-out' }, local, false), null)
    assert.equal(h.nativeSessionStep(signedIn(session()), local, false), null)
    assert.equal(h.nativeSessionStep(undefined, local, false), null)
    assert.deepEqual(h.storage, [])
    h.unmount()
  }
})

test('local timeout never means signed out, and a delayed read cannot revive a rejected account', async () => {
  for (const outcome of ['cached', 'missing', 'signed-out']) {
    const pending = Promise.withResolvers()
    const h = await harness({ response: method => method === 'read' ? pending.promise : {} })
    const checking = { kind: 'checking' }
    h.render()
    h.advance(451)
    assert.equal(h.render().reading, false)
    assert.equal(h.nativeSessionStep(checking, h.render(), false), 'checking')
    if (outcome === 'signed-out') h.render({ view: { kind: 'signed-out' } })
    pending.resolve({ snapshot: snapshot(session()), sessionPresent: outcome !== 'missing' })
    await settle()
    const home = h.render()
    assert.equal(!!home.snapshot, outcome === 'cached')
    assert.equal(home.sessionPresent, outcome === 'signed-out' ? undefined : outcome === 'cached')
    if (outcome !== 'signed-out') assert.equal(h.nativeSessionStep(checking, home, !!home.snapshot), null)
    h.unmount()
  }
})

test('native cold start can read locally before verification and clears on expiry even after a background pause', async () => {
  for (const background of [true, false]) {
    const first = session()
    const h = await harness({ response: () => ({ snapshot: snapshot(first) }) })
    assert.equal(h.render().reading, true)
    await settle()
    assert.deepEqual(plain(h.render().snapshot.rows), [row])
    const offline = h.render({ view: { kind: 'unavailable', restoreHome: true, retryable: true } })
    assert.equal(offline.snapshot.sessionId, first.id)
    assert.deepEqual(h.calls, [{ plugin: 'OfflineHome', method: 'read', data: {} }])
    h.advance(60_000, background)
    assert.equal(h.render().snapshot, null)
    assert.equal(h.calls.at(-1).method, 'clear')
    h.unmount()
  }
})

test('a rejected session, account mismatch or logout cannot restore an old home, including a late read', async () => {
  for (const view of [{ kind: 'signed-out' }, { kind: 'unavailable', restoreHome: false },
    { kind: 'unavailable', restoreHome: true, session: session() }]) {
    const pending = Promise.withResolvers(), first = session()
    const h = await harness({ response: method => method === 'read' ? pending.promise : {} })
    h.render()
    assert.equal(h.render({ view }).snapshot, null)
    pending.resolve({ snapshot: snapshot(first) })
    await settle()
    assert.equal(h.render().snapshot, null)
    assert.equal(h.calls.at(-1).method, 'clear')
    assert.equal(h.writes().length, 0)
    h.unmount()
  }
})

test('web, non-root pages and preview never open the native store, and missing or rejected bridges cannot crash launch or fall back to plaintext', async () => {
  for (const settings of [{ native: false }, { path: '/invite/x' }, { preview: true }, { missing: true },
    { response: () => { throw Error('Keystore unavailable') } }]) {
    const h = await harness(settings)
    h.render(settings.preview ? { view: undefined } : {})
    await settle()
    h.advance(1000)
    assert.equal(h.render().reading, false)
    assert.equal(h.render().snapshot, null)
    if (!settings.response) assert.equal(h.calls.length, 0)
    assert.deepEqual(h.storage, [])
    h.unmount()
  }
})

test('a slow read never blocks launch indefinitely or overwrites an existing home with a loading-state empty list', async () => {
  const pending = Promise.withResolvers(), first = session()
  const h = await harness({ response: method => method === 'read' ? pending.promise : { binding: 'handle' } })
  h.render({ view: signedIn(first) })
  h.advance(1000)
  assert.equal(h.render().reading, false)
  await settle()
  pending.resolve({ snapshot: snapshot(first) })
  await settle()
  h.render()
  assert.equal(h.writes().length, 0)
  h.unmount()
})

test('a late startup snapshot can still open an idle page but never interrupts an active sign-in', async () => {
  for (const event of [null, 'pointerdown', 'focusin', 'keydown']) {
    const pending = Promise.withResolvers()
    const h = await harness({ response: () => pending.promise })
    assert.equal(h.render().reading, true)
    h.advance(451)
    assert.equal(h.render().reading, false)
    if (event) h.interact(event)
    pending.resolve({ snapshot: snapshot(session()) })
    await settle()
    assert.equal(!!h.render().snapshot, event === null)
    h.unmount()
  }
})

test('a foreign cold snapshot cannot block the new verified owner if its fresh summary wins the startup race', async () => {
  const first = session(), second = session(), gate = Promise.withResolvers()
  const h = await harness({ response: method => method === 'read' ? gate.promise : {binding:'verified'} })
  h.render({ view: signedIn(second) })
  h.render({ ready: true, people: [{...row, name: 'new'}], summaries: [] })
  gate.resolve({ snapshot: snapshot(first) })
  await settle()
  assert.equal(h.render().snapshot, null)
  await settle()
  assert.deepEqual(h.calls.map(c => c.method), ['read','clear','bind','write'])
  assert.deepEqual(h.calls[2].data, owner(second))
  assert.equal(h.writes()[0].accountId, second.accountId)
  assert.deepEqual(h.writes()[0].rows.map(r => r.name), ['new'])
  h.unmount()
})

test('a verified session seeds an empty home only on a confirmed cache miss, and leaves a real list intact while refreshing', async () => {
  for (const stored of ['empty', 'present', 'failed']) {
    const first = session()
    const h = await harness({ response: method => {
      if (method === 'read') {
        if (stored === 'failed') throw Error('Storage busy')
        return stored === 'empty' ? {} : { snapshot: snapshot(first) }
      }
      return { binding: 'verified' }
    } })
    h.render({ view: signedIn(first) })
    await settle()
    h.render()
    await settle()
    assert.deepEqual(h.writes().map(s => s.rows), stored === 'empty' ? [[]] : [])
    h.render({ ready: true, people: [row] })
    await settle()
    assert.equal(h.writes().at(-1).rows[0].name, row.name)
    assert.equal(h.render({ enabled: false }).snapshot, null)
    assert.equal(h.calls.at(-1).method, 'clear')
    h.unmount()
  }
})

test('a chat left open past the native lease renews once on demand without re-dating the Home snapshot', async () => {
  const first = { ...session(), expiresAt: new Date(now + 60 * 60000).toISOString() }
  const h = await harness({ response: method => method === 'bind' ? { binding: 'handle' } : {} })
  h.render({ view: signedIn(first), ready: true, people: [row] })
  await settle()
  h.render()
  await settle()
  const bindings = () => h.calls.filter(c => c.method === 'bind').length
  h.advance(16 * 60000)
  assert.equal(bindings(), 1)
  h.fire('xijie:offline-cache-needed')
  h.fire('xijie:offline-cache-needed')
  await settle()
  h.fire('xijie:offline-cache-needed')
  assert.equal(bindings(), 2)
  assert.equal(h.writes().length, 1)
  h.render({ enabled: false })
  h.advance(16 * 60000)
  h.fire('xijie:offline-cache-needed')
  assert.equal(bindings(), 2)
  h.unmount()
})

test('an expired signed-in view cannot request a fresh binding, and a pending failed write cannot rebind after logout', async () => {
  const first = session(), gate = Promise.withResolvers()
  const h = await harness({ response: method => {
    if (method === 'bind') return { binding: 'obsolete' }
    if (method === 'write') return gate.promise
    return {}
  } })
  h.render({ view: signedIn({ ...first, expiresAt: new Date(now).toISOString() }), ready: true, people: [row] })
  await settle()
  h.render()
  await settle()
  assert.equal(h.calls.some(c => c.method === 'bind'), false)
  h.render({ view: signedIn(first) })
  await settle()
  h.render()
  await settle()
  assert.equal(h.calls.at(-1).method, 'write')
  h.render({ view: { kind: 'signed-out' } })
  gate.reject(Error('Session cleared'))
  await settle()
  assert.deepEqual(h.calls.filter(c => c.method !== 'read').map(c => c.method), ['bind', 'write', 'clear'])
  h.unmount()
})

test('a late bind cannot write after a privacy reset or unmount, including when the old arrays are still mounted', async () => {
  for (const event of ['xijie:private-drafts-erased', 'xijie:consents-changed', 'xijie:reported-message-hidden', 'unmount']) {
    const first = session(), gate = Promise.withResolvers()
    const h = await harness({ response: method => method === 'read' ? { snapshot: snapshot(first) } : method === 'bind' ? gate.promise : {} })
    h.render({ view: signedIn(first), ready: true, people: [row] })
    await settle()
    h.render()
    assert.equal(h.calls.at(-1).method, 'bind')
    if (event === 'unmount') h.unmount()
    else { h.fire(event); h.render() }
    gate.resolve({ binding: 'obsolete' })
    await settle()
    assert.equal(h.writes().length, 0, event)
    if (event !== 'unmount') {
      assert.equal(h.calls.at(-1).method, 'clear')
      h.unmount()
    }
  }
})

test('switching owners cancels the first writer and publishes the latest list only under the new binding', async () => {
  const first = session(), second = session(), gate = Promise.withResolvers()
  const h = await harness({ response: (method, data) => method === 'bind'
    ? data.accountId === first.accountId ? gate.promise : { binding: 'second' } : {} })
  h.render({ view: signedIn(first), ready: true, people: [{ ...row, name: 'old' }] })
  await settle()
  h.render()
  assert.equal(h.calls.at(-1).method, 'bind')
  h.render({ view: signedIn(second), people: [{ ...row, name: 'new' }] })
  await settle()
  h.render()
  gate.resolve({ binding: 'first' })
  await settle()
  const writes = h.calls.filter(c => c.method === 'write')
  assert.ok(writes.length)
  assert.ok(writes.every(c => c.data.binding === 'second'))
  assert.deepEqual(h.calls.filter(c => c.method === 'bind').at(-1).data, owner(second))
  for (const saved of h.writes()) {
    assert.equal(saved.accountId, second.accountId)
    assert.equal(saved.sessionId, second.id)
    assert.deepEqual(saved.rows.map(r => r.name), ['new'])
  }
  h.unmount()
})

test('write retries a stale binding at most once, keeps the newest list and never downgrades failed storage to browser plaintext', async () => {
  for (const fail of [true, false]) {
    const gate = Promise.withResolvers(), first = session()
    let attempts = 0
    const h = await harness({ response: method => {
      if (method === 'bind') return { binding: String(++attempts) }
      if (method === 'write' && attempts === 1) return gate.promise
      if (method === 'write' && fail) throw Error('No storage')
      return {}
    } })
    h.render({ view: signedIn(first), ready: true, people: [row] })
    await settle()
    h.render()
    await settle()
    if (!fail) {
      h.render({ people: [{ ...row, name: 'intermediate' }] })
      h.render({ people: [{ ...row, name: 'latest' }] })
    }
    gate.reject(Error('Expired binding'))
    await settle()
    assert.equal(attempts, 2)
    assert.deepEqual(h.writes().map(s => s.rows[0].name), [row.name, fail ? row.name : 'latest'])
    assert.deepEqual(h.storage, [])
    h.unmount()
  }
})

test('only a known native session can open the empty conversation shell while connecting', async () => {
  const h = await harness()
  for (const sessionPresent of [true, false, undefined]) {
    const local = { sessionPresent }
    assert.equal(h.canResumeHome({ kind: 'checking' }, local), sessionPresent === true)
    assert.equal(h.canResumeHome({ kind: 'unavailable', restoreHome: true }, local), sessionPresent === true)
    for (const state of [undefined, signedIn(session()), { kind: 'signed-out' }, { kind: 'unavailable', restoreHome: false }]) {
      assert.equal(h.canResumeHome(state, local), false)
    }
  }
})

test('the first verified frame keeps only the same live projection and rechecks native storage', async () => {
  const s = session()
  for (const change of [{}, { id: randomUUID() }, { accountId: randomUUID() }, { expiresAt: new Date(now + 120000).toISOString() }]) {
    const h = await harness({ response: () => ({ sessionPresent: false }) })
    const firstFrame = JSON.parse(snapshot(s))
    const initial = h.render({ view: signedIn({ ...s, ...change }), firstFrame })
    assert.equal(!!initial.snapshot, !Object.keys(change).length)
    await settle()
    assert.equal(h.render().snapshot, null)
    h.unmount()
  }
})

test('a different observed session hides the projected home before the profile request finishes', async () => {
  const s = session()
  const h = await harness({ response: () => ({ sessionPresent: true, snapshot: snapshot(s) }) })
  h.render()
  await settle()
  assert.ok(h.render().snapshot)
  assert.equal(h.render({ view: { kind: 'checking', session: session() } }).snapshot, null)
  await settle()
  assert.ok(h.calls.some(item => item.method === 'clear'))
  h.unmount()
})

test('a verified additive grant retains the local inbox while general changes and reports purge it', async () => {
  for (const type of ['xijie:consents-changed', 'xijie:reported-message-hidden', 'xijie:private-drafts-erased']) {
    const first = session()
    const h = await harness({ response: method => method === 'read' ? { snapshot: snapshot(first) } : {} })
    h.render({ view: signedIn(first) })
    await settle()
    h.render()
    h.fire('xijie:consents-changed', { retainChatCache: true })
    assert.equal(h.calls.some(call => call.method === 'clear'), false)
    h.fire(type, { retainChatCache: type !== 'xijie:consents-changed' })
    assert.equal(h.calls.at(-1).method, 'clear')
    h.unmount()
  }
})

test('opening a cached thread before summaries load permits an on-demand lease only after verification', async () => {
  const first = session()
  const h = await harness({ response: method => method === 'read' ? { snapshot: snapshot(first) } : { binding: 'handle' } })
  const needed = () => h.fire('xijie:offline-cache-needed')
  h.render({ view: { kind: 'checking', session: first }, ready: false })
  await settle()
  h.render()
  needed()
  assert.equal(h.calls.some(c => c.method === 'bind'), false)
  h.render({ view: signedIn(first), ready: false })
  await settle()
  h.render()
  assert.equal(h.calls.some(c => c.method === 'bind'), false)
  needed()
  needed()
  await settle()
  assert.equal(h.calls.filter(c => c.method === 'bind').length, 1)
  assert.equal(h.writes().length, 0)
  h.fire('xijie:consents-changed')
  h.render()
  needed()
  await settle()
  assert.equal(h.calls.at(-1).method, 'clear')
  h.unmount()
})

test('the offline home preview never repeats a blocked persona line or censors a self-authored one', async () => {
  const { decodeHome } = await harness(), preview = 'Buy me a gift or I will leave you.'
  const saved = decodeHome(snapshot(session(), { rows: [{...row,preview,self:true},{...row,preview}] }))
  assert.equal(saved.rows[0].preview,preview)
  assert.equal(saved.rows[1].preview,'[This AI reply is hidden]')
})

test('a verified directory can replace a refused inbox without a preview, time or link to a cached thread',async()=>{
 const s=session(),personId=randomUUID()
 const h=await harness({response:method=>method==='read'?{snapshot:snapshot(s),sessionPresent:true}:method==='bind'?{binding:'bound'}:{}})
 h.render({view:signedIn(s),people:[{...row,serverId:personId}]});await settle()
 assert.equal(h.render().snapshot.rows[0].preview,row.preview)
 h.render().clear()
 h.render({summaries:[{kind:'direct',personId,conversationId:randomUUID(),lastMessage:{preview:'never copy',createdAt:new Date(now).toISOString()}}],ready:'directory'})
 await settle()
 const saved=h.writes().at(-1)
 assert.deepEqual(saved.rows,[{name:row.name,world:row.world,group:false,preview:''}])
 assert.equal(saved.accountId,s.accountId)
 assert.equal(saved.sessionId,s.id)
 assert.equal(h.storage.length,0)
 h.unmount()
})
