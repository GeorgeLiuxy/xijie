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
  const h = { refs, intent, progress, requests: [], native: [], states: [], changes: 0, signedOut: 0, owned: { purchases: [] },
    buy: () => receipt, post: () => ok(progress), create: () => ok(intent) }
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
      if (path === '/v1/play/intents/' + intent.intentId) return ok(intent)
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
