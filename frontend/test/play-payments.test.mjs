import assert from 'node:assert/strict'
import { randomUUID, webcrypto } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'

const sources = new Map()
for (const name of ['playPayments', 'serviceOrders']) {
  const source = await readFile(new URL('../src/commerce/' + name + '.ts', import.meta.url), 'utf8')
  sources.set(name, ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext,
  } }).outputText)
}
const ok = data => Response.json({ data })
const denied = code => Response.json({ error: { code } }, { status: 409 })
const price = { units: 40, currency: 'SGD', formattedPrice: 'S$3.90', priceMicros: '3900000' }
const value = 'test-purchase-receipt'
const receipt = { purchases: [{ purchaseToken: value, pending: true }] }
async function harness() {
  const refs = new Map()
  const storage = { getItem: key => refs.get(key), setItem: (k, v) => refs.set(k, v), removeItem: k => refs.delete(k) }
  const accountId = randomUUID(), sessionId = randomUUID()
  const intent = { status: 'created', intentId: randomUUID(), productId: 'postage_40',
    obfuscatedAccountId: 'a'.repeat(43), amount: 390, currency: 'SGD' }
  const progress = { purchaseId: randomUUID(), status: 'verifying' }
  const h = { accountId, refs, intent, progress, requests: [], native: [], states: [], changes: 0, signedOut: 0, owned: { purchases: [] },
    buy: () => receipt, post: () => ok(progress), create: () => ok(intent), recheck: () => ok(intent) }
  const sandbox = vm.createContext({ AbortController, DOMException, URL, setTimeout, clearTimeout, TextEncoder, crypto: webcrypto,
    fetch: async (path, init) => {
      assert.equal(init.credentials, 'same-origin')
      assert.equal(init.redirect, 'error')
      assert.equal(init.cache, 'no-store')
      assert.equal(init.headers['X-Xijie-Expected-Session'], sessionId)
      assert(!path.includes(value))
      if (init.method === 'POST') assert.match(init.headers['Idempotency-Key'], /^[a-f0-9-]{36}$/)
      h.requests.push({ path, init })
      if (path === '/v1/play/intents') return h.create()
      if (path === '/v1/play/purchases') return h.post()
      if (path === '/v1/play/purchases/' + progress.purchaseId) return ok(progress)
      if (path === '/v1/play/intents/' + intent.intentId) return h.recheck()
      throw new Error('Unexpected path')
    } })
  const modules = new Map([...sources].map(([name, code]) => [name, new vm.SourceTextModule(code, { context: sandbox })]))
  const main = modules.get('playPayments')
  await main.link(name => modules.get(name.replace('./', '')))
  await main.evaluate()
  h.start = () => {
    const api = main.namespace.createPlayPayments({ accountId, sessionId, onUnauthorized() { h.signedOut++ } }, {
      nativePromise(plugin, method, args) {
        assert.equal(plugin, 'PlayCatalog')
        h.native.push({ method, args })
        if (method === 'owned') return h.owned
        if (method === 'prepare') return h.prepare()
        assert.equal(method, 'buy')
        return h.buy()
      },
    }, () => h.changes++, storage)
    api.subscribe(() => h.states.push(api.snapshot()))
    api.activate()
    return api
  }
  h.api = h.start()
  return h
}

test('single native purchase, server verification, pending, credit once, consume and process recovery', async () => {
  const h = await harness()
  await Promise.all([h.api.buy(price), h.api.buy(price)])
  assert.deepEqual(h.native.map(c => c.method), ['owned','buy'])
  assert.deepEqual({ ...h.native[1].args }, { productId: 'postage_40', priceMicros: price.priceMicros, obfuscatedAccountId: h.intent.obfuscatedAccountId })
  assert.deepEqual(JSON.parse(h.requests[0].init.body), { skuId: 'postage-40', version: 1 })
  assert.deepEqual(JSON.parse(h.requests[1].init.body), { purchaseToken: value, intentId: h.intent.intentId })
  assert.equal(h.api.snapshot().phase, 'verifying')
  h.progress.status = 'pending'
  await h.api.poll()
  await h.api.buy(price)
  assert.equal(h.api.snapshot().phase, 'pending')
  assert.equal(h.api.snapshot().purchaseId, h.progress.purchaseId)
  assert.equal(h.changes, 0)
  assert.equal(h.native.length, 2)
  assert.equal(h.refs.size, 1)
  assert(!JSON.stringify([...h.refs, ...h.states]).includes(value))
  assert(!JSON.stringify([...h.refs, ...h.states]).includes(h.intent.obfuscatedAccountId))
  h.api.dispose()
  const restarted = h.start()
  Object.assign(h.progress, { status: 'credited', orderId: randomUUID() })
  await restarted.sync()
  assert.equal(h.native.at(-1).method, 'owned')
  assert.equal(restarted.snapshot().orderId, h.progress.orderId)
  assert.equal(restarted.snapshot().purchaseId, undefined)
  assert.equal(h.changes, 1)
  h.progress.status = 'consumed'
  await restarted.poll()
  assert.equal(restarted.snapshot().phase, 'consumed')
  assert.equal(h.changes, 1)
  assert.equal(h.refs.size, 0)
  assert.equal(h.native.length, 3)
})
test('lost intent and timeout retry the same receipt, never open Play again or persist the token', async () => {
  const h = await harness()
  h.owned = receipt
  h.post = () => { throw new Error('network') }
  await h.api.buy(price)
  assert.equal(h.api.snapshot().phase, 'retry')
  h.api.dispose()
  const next = h.start()
  h.post = () => ok({ ...h.progress, status: 'consumed', orderId: randomUUID() })
  await next.sync()
  assert.equal(h.changes, 1)
  assert.deepEqual(h.native.map(c => c.method), ['owned','owned'])
  assert.deepEqual(h.requests.map(c => JSON.parse(c.init.body)), [{ purchaseToken: value }, { purchaseToken: value }])
  assert.equal(h.requests[0].init.headers['Idempotency-Key'], h.requests[1].init.headers['Idempotency-Key'])
  assert.equal(h.refs.size, 0)
})
test('cancellation and reprice are not payments and never cause an automatic purchase', async () => {
  for (const [code, phase] of [['PLAY_CANCELLED','cancelled'],['PLAY_PRICE_CHANGED','changed']]) {
    const h = await harness()
    h.buy = () => { throw { code } }
    await h.api.buy(price)
    assert.equal(h.api.snapshot().phase, phase)
    await h.api.sync()
    assert.equal(h.native.filter(c => c.method === 'buy').length, 1)
    assert.equal(h.requests.length, 1)
    assert.equal(h.changes, 0)
    assert.equal(h.refs.size, 0)
  }
})
test('intent replay, reprice, invalid account bindings and closed sheet cannot launch a second charge', async () => {
  for (const update of [{ status: 'pending', purchaseId: randomUUID() }, { status: 'consumed', orderId: randomUUID() },
    { amount: 391 }, { currency: 'USD' }, { productId: 'forged' }, { obfuscatedAccountId: 'personal@email' }]) {
    const h = await harness()
    Object.assign(h.intent, update)
    await h.api.buy(price)
    assert.equal(h.native.some(c => c.method === 'buy'), false)
  }
  const h = await harness(), controller = new AbortController()
  h.create = () => { controller.abort(); return ok(h.intent) }
  await h.api.buy(price, controller.signal)
  assert.deepEqual(h.native.map(c => c.method), ['owned'])
})
test('foreign, invalid, and unconfirmed purchases never update a balance or expose an order', async () => {
  for (const [body, phase] of [[denied('GOOGLE_PLAY_ACCOUNT_MISMATCH'), 'mismatch'],
    [ok({ status: 'credited', purchaseId: randomUUID() }), 'retry'], [ok({ status: 'review', purchaseId: randomUUID() }), 'review']]) {
    const h = await harness()
    h.owned = receipt
    h.post = () => body
    await h.api.sync()
    assert.equal(h.api.snapshot().phase, phase)
    assert.equal(h.changes, 0)
    assert.equal(h.api.snapshot().orderId, undefined)
    assert.equal(h.requests.length, 1)
  }
})
test('a reconciled review clears an old purchase or intent only after Play confirms an empty queue', async () => {
  for (const kind of ['purchaseId','intentId']) {
    const h = await harness(), key = 'xijie.play.progress.v1.' + h.accountId
    h.refs.set(key, JSON.stringify({ [kind]: kind === 'purchaseId' ? h.progress.purchaseId : h.intent.intentId }))
    const result = kind === 'purchaseId' ? h.progress : h.intent
    Object.assign(result, { status:'review', purchaseId:h.progress.purchaseId, orderId:randomUUID() })
    const client = h.start()
    result.reviewResolved = true
    h.owned = Promise.reject({ code:'PLAY_UNAVAILABLE' })
    await client.sync(true)
    assert.equal(client.snapshot().phase, 'retry')
    assert(h.refs.has(key))
    h.owned = { purchases:[] }
    await client.sync(true)
    assert.equal(client.snapshot().phase, 'clear')
    assert.equal(client.snapshot().orderId, result.orderId)
    assert.equal(h.refs.has(key), false)
    assert.deepEqual(h.native.map(c => c.method), ['owned','owned'])
    assert(!h.states.some(s => ['credited','consumed','refunded'].includes(s.phase)))
    assert.equal(h.changes, 1)
    // Only a fresh purchase gesture may start a second transaction.
    h.create = () => ok({ ...h.intent, intentId:randomUUID(), status:'created', reviewResolved:undefined,
      orderId:undefined, purchaseId:undefined })
    h.post = () => ok({ purchaseId:randomUUID(), status:'verifying' })
    await client.buy(price)
    assert.deepEqual(h.native.map(c => c.method), ['owned','owned','owned','buy'])
  }
})
test('pending reviews, invalid resolutions and outstanding Play receipts still prevent a new launch', async () => {
  const h = await harness()
  Object.assign(h.progress, { status:'review', orderId:randomUUID() })
  await h.api.buy(price)
  h.progress.reviewResolved = false
  await h.api.sync(true)
  assert.equal(h.api.snapshot().phase, 'review')
  h.progress.reviewResolved = 'true'
  await h.api.sync(true)
  assert.equal(h.api.snapshot().phase, 'retry')
  h.progress.reviewResolved = true
  h.owned = receipt
  await h.api.sync(true)
  assert.equal(h.api.snapshot().phase, 'review')
  assert.equal(h.refs.size, 1)
  assert.equal(h.changes, 0)
  assert.deepEqual(h.native.map(c => c.method), ['owned','buy','owned'])
  h.owned = { purchases:[] }
  await h.api.sync(true)
  assert.equal(h.api.snapshot().phase, 'clear')
  assert.equal(h.refs.size, 0)
})
test('session switch discards a late Billing callback before submitting its token', async () => {
  const h = await harness()
  let reply, launched
  const ready = new Promise(resolve => { launched = resolve })
  h.buy = () => new Promise(resolve => { reply = resolve; launched() })
  const old = h.api.buy(price)
  await ready
  h.api.dispose()
  reply(receipt)
  await old
  assert.equal(h.requests.length, 1)
  assert.equal(h.changes, 0)
  assert(!JSON.stringify([...h.refs]).includes(value))
})
test('a store outage cannot undo a settled response, and an externally refunded unfulfilled purchase needs no order', async () => {
  const h = await harness()
  await h.api.buy(price)
  Object.assign(h.progress, { status: 'consumed', orderId: randomUUID() })
  h.owned = null
  await h.api.sync()
  assert.equal(h.api.snapshot().phase, 'consumed')
  assert.equal(h.changes, 1)
  const other = await harness()
  other.owned = receipt
  other.progress.status = 'refunded'
  await other.api.sync()
  assert.equal(other.api.snapshot().phase, 'refunded')
  assert.equal(other.changes, 0)
  assert.equal(other.refs.size, 0)
})
test('turning off new purchases between catalog and intent never opens the store', async () => {
  const h = await harness()
  h.create = () => denied('GOOGLE_PLAY_UNAVAILABLE')
  await h.api.buy(price)
  assert.equal(h.api.snapshot().phase, 'unavailable')
  assert.deepEqual(h.native.map(c => c.method), ['owned'])
  await h.api.sync(true)
  assert.equal(h.api.snapshot().phase, 'clear')
  assert.equal(h.changes, 0)
})

test('a background query publishes the same lock as a manual query and never queues a purchase', async () => {
  const h = await harness()
  let finish
  h.owned = new Promise(resolve => { finish = resolve })
  const syncing = h.api.sync()
  assert.equal(h.api.snapshot().busy, true)
  assert.equal(h.states[0].busy, true)
  await h.api.buy(price)
  finish({ purchases: [] })
  await syncing
  assert.equal(h.api.snapshot().busy, false)
  assert.deepEqual(h.native.map(call => call.method), ['owned'])
  assert.equal(h.requests.length, 0)
})

test('store outages before opening Play differ from ambiguous responses after launch', async () => {
  const h = await harness()
  h.owned = Promise.reject({ code: 'PLAY_UNAVAILABLE' })
  await h.api.buy(price)
  assert.equal(h.api.snapshot().phase, 'unavailable')
  assert.equal(h.requests.length, 0)
  h.owned = { purchases: [] }
  await h.api.sync(true)
  h.buy = () => { throw { code: 'PLAY_UNAVAILABLE' } }
  await h.api.buy(price)
  assert.equal(h.api.snapshot().phase, 'retry')
  assert.equal(h.refs.size, 1)
  h.owned = Promise.reject({ code: 'PLAY_UNAVAILABLE' })
  await h.api.sync()
  assert.equal(h.api.snapshot().phase, 'retry')
  assert.equal(h.refs.size, 1)
})

test('only the live session and open sheet may launch after a delayed Play quote', async () => {
  for (const action of ['close', 'switch', 'erase', 'live']) {
    const h = await harness(), controller = new AbortController(), launchId = randomUUID()
    let quote, entered
    const started = new Promise(resolve => { entered = resolve })
    h.owned = { purchases: [], preparePurchase: true }
    h.prepare = () => new Promise(resolve => { quote = resolve; entered() })
    const task = h.api.buy(price, controller.signal)
    await started
    if (action === 'close') controller.abort()
    if (action === 'switch') { h.api.dispose(); h.api.activate() }
    if (action === 'erase') h.api.erase()
    quote({ launchId })
    await task
    if (action === 'live') {
      assert.deepEqual(h.native.map(call => call.method), ['owned', 'prepare', 'buy'])
      assert.equal(h.requests[1].path, '/v1/play/intents/' + h.intent.intentId)
      assert.equal(h.requests[1].init.method, 'GET')
      assert.equal(h.requests[1].init.body, undefined)
      assert.deepEqual({ ...h.native[2].args }, { ...h.native[1].args, launchId })
      assert.equal(h.api.snapshot().phase, 'verifying')
      assert(!JSON.stringify([...h.refs, ...h.states]).includes(launchId))
    } else {
      assert.deepEqual(h.native.map(call => call.method), ['owned', 'prepare'])
      assert.equal(h.requests.length, 1)
      assert.equal(h.refs.size, 0)
    }
    assert.equal(h.changes, 0)
  }
})

test('a prepared quote requires the same active server session, binding and unused intent', async () => {
  for (const [update, phase] of [
    [401, 'unavailable'], [503, 'unavailable'], [{ intentId:randomUUID() }, 'unavailable'],
    [{ obfuscatedAccountId:'b'.repeat(43) }, 'unavailable'], [{ productId:'another' }, 'unavailable'],
    [{ amount:391 }, 'changed'], [{ currency:'USD' }, 'changed'],
    [{ purchaseId:randomUUID() }, 'unavailable'], [{ orderId:randomUUID() }, 'unavailable'],
    [{ status:'pending', purchaseId:randomUUID() }, 'pending'],
    [{ status:'consumed', purchaseId:randomUUID(), orderId:randomUUID() }, 'consumed'],
  ]) {
    const h = await harness()
    h.owned = { purchases:[], preparePurchase:true }
    h.prepare = () => ({ launchId:randomUUID() })
    h.recheck = () => typeof update === 'number' ? Response.json({ error:{ code:'UNAVAILABLE' } }, { status:update })
      : ok({ ...h.intent, ...update })
    await h.api.buy(price)
    assert.equal(h.api.snapshot().phase, phase)
    assert.equal(h.signedOut, update === 401 ? 1 : 0)
    assert.deepEqual(h.native.map(call => call.method), ['owned','prepare'])
    assert.deepEqual(h.requests.map(r => r.init.method), ['POST','GET'])
    assert.equal(h.changes, phase === 'consumed' ? 1 : 0)
    assert.equal(h.refs.size, phase === 'pending' ? 1 : 0)
  }
})

test('closing the sheet, switching sessions or erasing during final intent validation prevents launch', async () => {
  for (const action of ['close','switch','erase']) {
    const h = await harness(), controller = new AbortController()
    let reply, entered
    const started = new Promise(resolve => { entered = resolve })
    h.owned = { purchases:[], preparePurchase:true }
    h.prepare = () => ({ launchId:randomUUID() })
    h.recheck = () => new Promise(resolve => { reply = resolve; entered() })
    const buying = h.api.buy(price, controller.signal)
    await started
    if (action === 'close') controller.abort()
    if (action === 'switch') { h.api.dispose(); h.api.activate() }
    if (action === 'erase') h.api.erase()
    reply(ok(h.intent))
    await buying
    assert.deepEqual(h.native.map(call => call.method), ['owned','prepare'])
    assert.equal(h.refs.size, 0)
    assert.equal(h.changes, 0)
  }
})

test('bad or expired quotes never retry with a legacy purchase', async () => {
  for (const action of ['malformed', 'offline', 'expired']) {
    const h = await harness()
    h.owned = { purchases: [], preparePurchase: true }
    h.prepare = () => {
      if (action === 'offline') throw { code: 'PLAY_UNAVAILABLE' }
      return { launchId: action === 'expired' ? randomUUID() : '' }
    }
    h.buy = () => { throw { code: 'PLAY_LAUNCH_UNAVAILABLE' } }
    await h.api.buy(price)
    assert.equal(h.api.snapshot().phase, 'unavailable')
    assert.equal(h.native.filter(call => call.method === 'buy').length, action === 'expired' ? 1 : 0)
    assert.equal(h.refs.size, 0)
  }
})

test('erasure while a receipt is being verified fences late progress and wallet updates', async () => {
  const h = await harness()
  let reply, entered
  const started = new Promise(resolve => { entered = resolve })
  h.post = () => new Promise(resolve => { reply = resolve; entered() })
  const task = h.api.buy(price)
  await started
  const key = 'xijie.play.progress.v1.' + h.accountId
  assert(h.refs.has(key))
  h.refs.set('xijie.private-drafts-erased.' + h.accountId, '1')
  reply(ok({ ...h.progress, status: 'credited', orderId: randomUUID() }))
  await task
  assert.equal(h.refs.has(key), false)
  assert.equal(h.changes, 0)
  assert.equal(h.api.snapshot().orderId, undefined)
  await h.start().buy(price)
  assert.equal(h.native.length, 2)
})

test('support only displays purchase numbers confirmed for this session and retires them on disposal or mismatch',async()=>{
  const h=await harness(),key='xijie.play.progress.v1.'+h.accountId,unverified=randomUUID()
  h.refs.set(key,JSON.stringify({purchaseId:unverified}))
  const client=h.start()
  await client.sync(true)
  assert.equal(client.snapshot().phase,'retry')
  assert.equal(client.snapshot().purchaseId,undefined)
  assert.equal(JSON.stringify(h.states).includes(unverified),false)
  h.refs.clear()
  const fresh=h.start()
  await fresh.buy(price)
  assert.equal(fresh.snapshot().purchaseId,h.progress.purchaseId)
  fresh.dispose()
  assert.equal(fresh.snapshot().purchaseId,undefined)
  h.progress.status='review'
  const reviewed=h.start()
  await reviewed.sync()
  assert.equal(reviewed.snapshot().purchaseId,h.progress.purchaseId)
  reviewed.erase()
  assert.equal(reviewed.snapshot().purchaseId,undefined)
  assert.equal(h.refs.size,0)
})

test('a new purchase limit pauses only launch while store receipt recovery continues',async()=>{
  const h=await harness(),before=Date.now()
  h.create=()=>Response.json({error:{code:'CHECKOUT_LIMITED'}},{status:429,headers:{'Retry-After':'90'}})
  await h.api.buy(price)
  assert.equal(h.api.snapshot().phase,'limited')
  assert(h.api.snapshot().retryAt>=before+90000)
  await h.api.sync(true)
  await h.api.buy(price)
  assert.equal(h.api.snapshot().phase,'limited')
  assert.deepEqual(h.requests.map(r=>r.path),['/v1/play/intents'])
  h.owned=receipt
  await h.api.sync()
  assert.equal(h.api.snapshot().phase,'verifying')
  assert.equal(h.api.snapshot().purchaseId,h.progress.purchaseId)
  assert.equal(h.requests[1].path,'/v1/play/purchases')
  assert(!h.native.some(c=>c.method==='buy'))
  assert(h.requests.every(r=>r.init.referrerPolicy==='no-referrer'))
})

test('a rate limit after Play launches preserves the receipt and never offers a new charge',async()=>{
  const h=await harness()
  h.post=()=>Response.json({error:{code:'CHECKOUT_LIMITED'}},{status:429,headers:{'Retry-After':'120'}})
  await h.api.buy(price)
  assert.equal(h.api.snapshot().phase,'retry')
  assert(h.api.snapshot().retryAt>Date.now())
  assert.equal(h.refs.size,1)
  await h.api.buy(price)
  assert.equal(h.native.filter(call=>call.method==='buy').length,1)
  h.owned=receipt
  h.post=()=>ok(h.progress)
  await h.api.sync()
  assert.equal(h.api.snapshot().phase,'verifying')
  assert.equal(h.changes,0)
})

test('a created intent carrying an existing order or purchase cannot enter an older Play bridge',async()=>{
  for(const extra of [{purchaseId:randomUUID()},{orderId:randomUUID()}]){
    const h=await harness()
    h.create=()=>ok({...h.intent,...extra})
    await h.api.buy(price)
    assert.equal(h.api.snapshot().phase,'retry')
    assert.equal(h.changes,0)
    assert.deepEqual(h.native.map(c=>c.method),['owned'])
  }
})

test('empty Play inventory after an interrupted launch cannot clear the original intent or offer a second purchase', async () => {
  const h = await harness()
  h.buy = () => { throw new Error('no launch result') }
  await h.api.buy(price)
  assert.equal(h.api.snapshot().phase, 'retry')
  h.api.dispose()
  const restored = h.start()
  assert.equal(restored.snapshot().phase, 'retry')
  await restored.sync(true)
  await restored.poll()
  await restored.buy(price)
  assert.equal(restored.snapshot().phase, 'retry')
  assert.equal(h.native.filter(call => call.method === 'buy').length, 1)
  assert.equal(h.requests.filter(call => call.init.method === 'POST').length, 1)
  assert.equal(h.refs.size, 1)
  assert.equal(h.changes, 0)
  const orderId = randomUUID()
  h.recheck = () => ok({ ...h.intent, purchaseId: h.progress.purchaseId, status: 'consumed', orderId })
  await restored.sync()
  assert.equal(restored.snapshot().phase, 'consumed')
  assert.equal(restored.snapshot().orderId, orderId)
  assert.equal(h.refs.size, 0)
  assert.equal(h.changes, 1)
  restored.dismissCredit(randomUUID())
  assert.equal(restored.snapshot().phase, 'consumed')
  restored.dismissCredit(orderId)
  assert.equal(restored.snapshot().phase, 'idle')
  assert.equal(h.native.filter(call => call.method === 'buy').length, 1)
})
