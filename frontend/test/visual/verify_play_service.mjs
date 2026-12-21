// Build backend/services/gifts first. With XIJIE_TEST_DATABASE_URL set to a local test database:
// node --experimental-vm-modules --test frontend/test/visual/verify_play_service.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { randomBytes, randomUUID as uuid, webcrypto } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import vm from 'node:vm'
import ts from 'typescript'

const giftsRoot = new URL('../../../backend/services/gifts/', import.meta.url)
const require = createRequire(new URL('package.json', giftsRoot))
require('reflect-metadata')
const { Pool } = require('pg')
const load = name => import(new URL('dist/' + name + '.js', giftsRoot))
const [{ GiftsStore }, { CommerceStore }, { PlayStore }, { createGiftsApp }, { GiftsError, hash }, { PlayAdminStore }] =
  await Promise.all(['store', 'commerce', 'play-store', 'http', 'contracts', 'play-admin-store'].map(load))

async function frontend(fetch, bridge, storage) {
  const context = vm.createContext({
    crypto: webcrypto, AbortController, DOMException, setTimeout, clearTimeout, URL, URLSearchParams,
    TextEncoder, fetch, navigator: { userAgent: "Android ElynearMarket/global ElynearRelease/play-v1" }, window: { Capacitor: bridge }, localStorage: storage,
  })
  const modules = {}
  for (const name of ['freePlay', 'serviceOrders', 'serviceSupport', 'playCatalog', 'playPayments', 'serviceCheckout']) {
    const source = await readFile(new URL('../../src/commerce/' + name + '.ts', import.meta.url), 'utf8')
    const file = ts.transpileModule(source, { compilerOptions: {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext,
    } }).outputText
    const module = new vm.SourceTextModule(file, { context, initializeImportMeta: meta => { meta.env = { PROD: true } } })
    await module.link(specifier => modules[specifier.replace('./', '')])
    await module.evaluate()
    modules[name] = module
  }
  return Object.assign({}, ...Object.values(modules).map(m => m.namespace))
}

test('Play coordinator → Gifts HTTP → PostgreSQL → wallet/orders → approved refund', async t => {
  const connectionString = process.env.XIJIE_TEST_DATABASE_URL
  assert(connectionString, 'Use a disposable local XIJIE_TEST_DATABASE_URL')
  assert(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(connectionString).hostname), 'Local database only')
  const schema = 'play_client_' + uuid().replaceAll('-', '')
  const admin = new Pool({ connectionString })
  const pool = new Pool({ connectionString, options: '-c search_path=' + schema })
  let app, created = false
  t.after(async () => {
    try { await app?.close() } finally {
      await pool.end()
      try { if (created) await admin.query('DROP SCHEMA ' + schema + ' CASCADE') }
      finally { await admin.end() }
    }
  })
  await admin.query('CREATE SCHEMA ' + schema)
  created = true
  assert.equal((await pool.query('SELECT current_schema() AS name')).rows[0].name, schema)
  const db = new URL('db/', giftsRoot)
  for (const name of (await readdir(db)).filter(n => /^\d+.*\.sql$/.test(n)).sort()) {
    await pool.query(await readFile(new URL(name, db), 'utf8'))
  }

  const accountId = uuid(), sessionId = uuid(), webOrigin = 'https://shop.test'
  const auth = {
    async session(cookie, expected) {
      if (cookie !== 'fixture=yes' || expected !== sessionId) throw new GiftsError(401, 'UNAUTHORIZED')
      return { accountId, sessionId }
    },
    async account(id) {
      assert.equal(id, accountId)
      return { accountId, status: 'active', accessVersion: 1, giftStorage: { allowed: true, authorizationVersion: 1 } }
    },
  }
  const gifts = new GiftsStore(pool, auth, { financialRetention: { version: 'fixture-1', days: 10 } })
  await gifts.seedCatalog()
  const productId = 'postage_40', packageName = 'app.elysium.xijie'
  const token = 'fixture-' + uuid()
  const evidence = { state: 'pending', mode: 'test', productId, storeOrderId: 'GPA.' + uuid(),
    purchaseFingerprint: hash(packageName + '\0' + token), consumption: 'available',
    totalPaid: { currencyCode: 'SGD', units: '2', nanos: 990000000 } }
  let launches = 0, consumes = 0, refunds = 0, refreshes = 0
  const publisher = {
    async voided() { return { items: [] } },
    async inspect(value) { assert.equal(value, token); return { ...evidence } },
    async consume(value) { assert.equal(value, token); consumes++; evidence.consumption = 'consumed' },
    async refund(id) { assert.equal(id, evidence.storeOrderId); refunds++; evidence.state = 'refunded' },
    async notification(auth, body) {
      assert.equal(auth, 'fixture')
      return { kind: body.kind, subscription: 'fixture', messageId: uuid(), purchaseToken: token }
    },
  }
  const play = new PlayStore(gifts, { purchasesEnabled: true, supportEnabled: true, amount: 299, encryptionKey: randomBytes(32),
    provider: { packageName, productId, mode: 'test' } }, publisher)
  await play.initialize()
  await play.heartbeat()
  await play.scan()
  app = await createGiftsApp({ webOrigin, playCatalog: [{ id: 'postage-40', productId, units: 40,
    version: 1, purchasable: false }] }, gifts, new CommerceStore(gifts), play)
  await app.listen(0, '127.0.0.1')
  const origin = await app.getUrl()
  const paths = []
  async function transport(path, options) {
    assert.match(path, /^\/v1\/(play\/|orders|wallet)/)
    assert.equal(options.headers['X-Xijie-Expected-Session'], sessionId)
    assert.equal(options.credentials, 'same-origin')
    assert.equal(options.redirect, 'error')
    paths.push(path)
    return fetch(origin + path, { ...options, headers: { ...options.headers, origin: webOrigin, cookie: 'fixture=yes' } })
  }
  async function wallet() {
    const res = await fetch(origin + '/v1/wallet', { headers: { cookie: 'fixture=yes', 'X-Xijie-Expected-Session': sessionId } })
    assert.equal(res.status, 200)
    const { data } = await res.json()
    return data.balances.filter(b => b.source === 'paid' && b.assetType === 'postage').reduce((n, b) => n + b.availableUnits, 0)
  }
  const launchId = uuid()
  const bridge = {
    getPlatform: () => 'android', isNativePlatform: () => true, isPluginAvailable: p => p === 'PlayCatalog',
    async nativePromise(plugin, method, data) {
      assert.equal(plugin, 'PlayCatalog')
      assert.equal(data.productId, productId)
      if (method === 'lookup') return { productId, priceMicros: '2990000', formattedPrice: 'S$2.99', currency: 'SGD' }
      if (method === 'prepare') return { launchId }
      if (method === 'buy') {
        assert.equal(data.launchId, launchId)
        assert.match(paths.at(-1), /^\/v1\/play\/intents\/[a-f0-9-]{36}$/)
        assert.equal(data.priceMicros, '2990000')
        assert.notEqual(data.obfuscatedAccountId, accountId)
        evidence.obfuscatedAccountId = data.obfuscatedAccountId
        launches++
      } else assert.equal(method, 'owned')
      return { preparePurchase:true, purchases: launches && !consumes ? [{ purchaseToken: token, pending: evidence.state === 'pending' }] : [] }
    },
  }
  const values = new Map(), storage = { setItem: (key, value) => values.set(key, value),
    getItem: key => values.get(key) ?? null, removeItem: key => values.delete(key) }
  const client = await frontend(transport, bridge, storage)
  const context = { accountId, sessionId, onUnauthorized: assert.fail }
  const orders = client.createOrdersClient(context)
  const checkout = client.createCheckoutClient(context, storage)
  assert.equal(checkout.hostedCheckoutAvailable, false)
  const price = await client.lookupPlayPrice(orders.playCatalog, new AbortController().signal)
  assert.equal(price.priceMicros, '2990000')
  const start = () => {
    const coordinator = client.createPlayPayments(context, bridge, () => refreshes++, storage)
    coordinator.activate()
    return coordinator
  }
  const first = start()
  await Promise.all([first.buy(price), first.buy(price)])
  assert.equal(first.snapshot().phase, 'verifying')
  assert.equal(launches, 1)
  assert.equal(await wallet(), 0)
  assert(await play.tick())
  await first.poll()
  assert.equal(first.snapshot().phase, 'pending')
  assert.equal(await wallet(), 0)
  assert.equal(refreshes, 0)
  assert(!JSON.stringify([...values]).includes(token))
  const signal = new AbortController().signal
  const command = { key: uuid(), body: { version: 0, issue: 'missing' } }
  const pendingId = first.snapshot().purchaseId
  const filed = await client.supportCase(context, 'purchase', pendingId, signal, command)
  assert.equal(filed.item.status, 'received')
  assert.equal((await client.supportCase(context, 'purchase', pendingId, signal, command)).item.ticket, filed.item.ticket)
  assert.equal((await client.supportHistory(context, signal)).items[0].orderId, null)
  first.dispose()
  // Simulate losing all WebView state before Play finishes a pending purchase.
  values.clear()
  evidence.state = 'purchased'
  evidence.completedAt = new Date().toISOString()
  const recovered = start()
  await Promise.all([recovered.sync(), play.notification('fixture', { kind: 'purchased' })])
  assert(await play.tick())
  await recovered.poll()
  assert.equal(recovered.snapshot().phase, 'credited')
  assert.equal(await wallet(), 40)
  assert.equal(consumes, 0)
  assert(await play.tick())
  await recovered.poll()
  assert.equal(recovered.snapshot().phase, 'consumed')
  assert.equal(refreshes, 1)
  assert.equal(consumes, 1)
  assert.equal(launches, 1)
  const id = recovered.snapshot().orderId
  const order = await orders.read(id)
  assert.equal(order.channel, 'google-play')
  assert.equal(order.paidAmount.amount, 299)
  assert.equal(order.fulfillmentStatus, 'fulfilled')
  assert.equal((await orders.list()).data.length, 1)
  assert.equal((await client.supportCase(context, 'order', id, signal)).item.ticket, filed.item.ticket)
  assert.equal((await client.supportHistory(context, signal)).items[0].orderId, id)
  const support = new PlayAdminStore(play)
  const desk = { reviewer: 'desk-01', role: 'support' }, finance = { reviewer: 'test-reviewer', role: 'finance' }
  const [entry] = (await support.cases({ ticket: filed.item.ticket }, desk)).items
  assert.equal(entry.orderId, id)
  const purchaseId = entry.purchaseId
  const step = (operator, version, event, outcome) =>
    support.respond({ purchaseId, id: uuid(), event, version, ...(outcome ? {outcome} : {}) }, operator)
  await step(desk, 1, 'claim')
  await step(desk, 2, 'handoff')
  await step(finance, 3, 'claim')
  assert.equal((await client.supportCase(context, 'purchase', purchaseId, signal)).item.status, 'finance')
  const reasonCode = 'customer_request.' + filed.item.ticket
  await assert.rejects(play.operate({ id: uuid(), purchaseId, action: 'refund', reviewer: finance.reviewer,
    operatorRole: finance.role, reasonCode, expectedRequestedAt: null }), { code: 'SUPPORT_EVIDENCE_REQUIRED' })
  assert.equal(await wallet(), 40)
  assert.equal((await checkout.refund(id)).refund.status, 'reserved')
  assert.equal(await wallet(), 0)
  assert.equal(refunds, 0)
  const purchase = (await pool.query('SELECT id,refund_requested_at FROM play_purchases WHERE order_id=$1', [id])).rows[0]
  const approval = { id: uuid(), purchaseId: purchase.id, action: 'refund', reviewer: 'test-reviewer',
    operatorRole: finance.role, reasonCode, expectedRequestedAt: purchase.refund_requested_at.toISOString() }
  await play.operate(approval)
  await play.operate(approval)
  assert(await play.tick())
  await play.notification('fixture', { kind: 'voided' })
  await play.tick()
  assert.equal((await orders.read(id)).refund.status, 'refunded')
  await step(finance, 4, 'resolve', 'refunded')
  const history = await client.supportHistory(context, signal)
  assert.equal(history.items.length, 1)
  assert.equal(history.items[0].ticket, filed.item.ticket)
  assert.equal(history.items[0].outcome, 'refunded')
  assert.equal(history.items[0].orderId, id)
  assert.doesNotMatch(JSON.stringify(history), /desk-01|test-reviewer/)
  assert.equal(refunds, 1)
  assert.equal(await wallet(), 0)
  assert.equal((await pool.query('SELECT count(*)::int n FROM ledger_transactions')).rows[0].n, 2)
  assert.equal((await pool.query('SELECT count(*)::int n FROM commerce_orders')).rows[0].n, 1)
  assert.equal(paths.filter(p => p === '/v1/play/purchases').length, 2)
  assert(!JSON.stringify([...values]).includes(token))
  recovered.dispose(); orders.dispose(); checkout.dispose()
})
