import "reflect-metadata"
import { test } from "node:test"
import assert from "node:assert/strict"
import { randomBytes, randomUUID as uuid } from "node:crypto"
import { readFile, readdir } from "node:fs/promises"
import pg from "pg"
import { GiftsStore } from "../dist/store.js"
import { GiftsDataRights } from "../dist/data-rights.js"
import { CommerceStore } from "../dist/commerce.js"
import { createGiftsApp } from "../dist/http.js"
import { GiftsError, hash } from "../dist/contracts.js"
import { PlayAdminStore } from "../dist/play-admin-store.js"
import { PlayStore } from "../dist/play-store.js"
import { sgdMinor } from "../dist/play-ledger.js"
import { validateGiftCommerceReferences } from "../../../../deploy/recovery/gifts-commerce.mjs"
import { readPlayConfig } from "../dist/play-config.js"
import { financialSnapshotDigest } from "../dist/financial-rights.js"
import { verifyFinancialOperations } from "../../../../deploy/recovery/financial-operations.mjs"

const sku = { skuId: "postage-40", version: 1 }
const action = (
  purchaseId,
  action = "refund",
  reasonCode = "customer_request.PAY-101",
) => ({
  id: uuid(),
  purchaseId,
  action,
  expectedRequestedAt: null,
  reviewer: "operator-1",
  reasonCode,
})
async function fixture(t, { legacy = false } = {}) {
  const connectionString = process.env.XIJIE_TEST_DATABASE_URL
  assert(connectionString)
  const schema = "gift_play_" + uuid().replaceAll("-", ""),
    admin = new pg.Pool({ connectionString }),
    pool = new pg.Pool({
      connectionString,
      options: "-c search_path=" + schema,
      max: 10,
    })
  await admin.query("CREATE SCHEMA " + schema)
  t.after(async () => {
    await pool.end()
    await admin.query("DROP SCHEMA " + schema + " CASCADE")
    await admin.end()
  })
  for (const name of (await readdir(new URL("../db/", import.meta.url)))
    .filter((n) => /^\d+.*\.sql$/.test(n))
    .filter((n) => !legacy || Number(n.split("_")[0]) <= 9)
    .sort())
    await pool.query(
      await readFile(new URL("../db/" + name, import.meta.url), "utf8"),
    )
  const account = uuid(),
    other = uuid(),
    sid = uuid(),
    personId = uuid(),
    worldId = uuid(),
    requestId = uuid()
  const deps = {
    async account(id) {
      return {
        accountId: id,
        status: "active",
        accessVersion: 1,
        giftStorage: { allowed: true, authorizationVersion: 1 },
      }
    },
    async session(cookie, expected) {
      if (cookie !== "fixture=yes" || (expected && expected !== sid))
        throw new GiftsError(401, "UNAUTHORIZED")
      return { accountId: account, sessionId: sid }
    },
    async dataRequest() {
      return {
        accountId: account,
        requestId,
        kind: "delete_account",
        scope: "account_data",
        status: "processing",
        accountStatus: "deletion_pending",
      }
    },
    async person(a, id) {
      return {
        id,
        accountId: a,
        displayName: "Fixture",
        worldId,
        version: 1,
        worldVersion: 1,
        accessVersion: 1,
        status: "active",
        audience: "person",
      }
    },
    async ensure(a, id) {
      return { id: uuid(), personId: id }
    },
  }
  const gifts = new GiftsStore(pool, deps, {
    financialRetention: { version: "fixture-1", days: 10 },
  })
  await gifts.seedCatalog()
  const config = {
    purchasesEnabled: true,
    amount: 299,
    encryptionKey: randomBytes(32),
    provider: {
      packageName: "app.elysium.xijie",
      productId: "postage_40",
      mode: "test",
    },
  }
  const states = new Map(),
    calls = { consume: 0, refund: 0 }
  const provider = {
    async inspect(token) {
      return { ...states.get(token) }
    },
    async consume(token) {
      calls.consume++
      states.get(token).consumption = "consumed"
    },
    async refund(order) {
      calls.refund++
      ;[...states.values()].find((e) => e.storeOrderId === order).state =
        "refunded"
    },
    async notification(auth, body) {
      if (auth !== "fixture") throw new GiftsError(401, "PUSH_REJECTED")
      return body
    },
    async voided() {
      return { items: [] }
    },
  }
  const play = new PlayStore(gifts, config, provider)
  await play.initialize()
  await play.heartbeat()
  await play.scan()
  const intent = async () => play.intent(account, uuid(), sku)
  const evidence = (i, extra = {}) => {
    const token = "synthetic-token-" + uuid()
    const e = {
      state: "purchased",
      obfuscatedAccountId: i.obfuscatedAccountId,
      mode: "test",
      storeOrderId: "GPA." + uuid(),
      productId: "postage_40",
      purchaseFingerprint: hash(config.provider.packageName + "\0" + token),
      completedAt: new Date().toISOString(),
      consumption: "available",
      totalPaid: { currencyCode: "SGD", units: "2", nanos: 990000000 },
      ...extra,
    }
    states.set(token, e)
    return { token, e }
  }
  const submit = async (extra = {}) => {
    const i = await intent(),
      { token, e } = evidence(i, extra)
    const { purchaseId } = await play.purchase(account, uuid(), {
      intentId: i.intentId,
      purchaseToken: token,
    })
    return { i, token, e, purchaseId }
  }
  const read = async (id) =>
    (await pool.query("SELECT * FROM play_purchases WHERE id=$1", [id])).rows[0]
  const tick = async (id) => {
    assert(await play.tick())
    return read(id)
  }
  const pay = async () => {
    const v = await submit()
    assert.equal((await tick(v.purchaseId)).status, "credited")
    const p = await tick(v.purchaseId)
    assert.equal(p.status, "consumed")
    return { ...v, p }
  }
  const due = async (id) =>
    pool.query(
      "UPDATE play_purchases SET next_at=clock_timestamp() WHERE id=$1",
      [id],
    )
  const count = async (table) =>
    (await pool.query("SELECT count(*)::int n FROM " + table)).rows[0].n
  const balance = async () =>
    (await gifts.wallet(account)).balances.reduce(
      (n, b) => n + b.availableUnits,
      0,
    )
  const notify = (token, kind = "purchased", messageId = uuid()) =>
    play.notification("fixture", {
      purchaseToken: token,
      kind,
      subscription: "fixture",
      messageId,
    })
  const send = (giftId = "flowers", quantity = 1) =>
    gifts.send(account, uuid(), {
      personId,
      giftId,
      catalogVersion: 1,
      quantity,
      source: "trial",
      note: "Test",
    })
  const verify = (intercept = (_sql, rows) => rows) =>
    validateGiftCommerceReferences(
      {
        query: async (_target, sql) => {
          if (_target.domain === "identity")
            return [
              {
                id: requestId,
                account_id: account,
                kind: "delete_account",
                scope: "account_data",
              },
            ]
          const scoped = sql
            .replaceAll(
              "table_schema='public'",
              "table_schema='" + schema + "'",
            )
            .replaceAll("public.", schema + ".")
          return intercept(sql, JSON.parse(JSON.stringify((await pool.query(scoped)).rows)))
        },
      },
      [{ domain: "gifts" }, { domain: "identity" }],
    )
  return {
    verify,
    play,
    provider,
    account,
    other,
    sid,
    gifts,
    config,
    pool,
    intent,
    evidence,
    submit,
    read,
    tick,
    pay,
    due,
    count,
    balance,
    notify,
    calls,
    send,
    requestId,
  }
}
test("Play off by default, rejects unsafe switches and fractional cents", () => {
  assert.equal(readPlayConfig({}), undefined)
  assert.throws(() =>
    readPlayConfig({ GIFTS_GOOGLE_PLAY_PURCHASES_ENABLED: "true" }),
  )
  assert.throws(() =>
    readPlayConfig({ GIFTS_GOOGLE_PLAY_PAYMENTS_ENABLED: "yes" }),
  )
  assert.equal(
    sgdMinor({ currencyCode: "SGD", units: "1", nanos: 10000000 }),
    101,
  )
  for (const money of [
    { currencyCode: "USD", units: "1", nanos: 0 },
    { currencyCode: "SGD", units: "1", nanos: 1 },
    { currencyCode: "SGD", units: "0", nanos: 0 },
  ])
    assert.equal(sgdMinor(money), null)
})
test("Play HTTP binds session, enforces origin/idempotency and handles racing RTDN, duplicate purchase and owner isolation", async (t) => {
  const f = await fixture(t),
    { play, account, other, gifts } = f
  const app = await createGiftsApp(
    {
      webOrigin: "https://shop.test",
      playCatalog: [
        {
          id: "postage-40",
          productId: "postage_40",
          units: 40,
          version: 1,
          purchasable: false,
        },
      ],
    },
    gifts,
    new CommerceStore(gifts),
    play,
  )
  t.after(() => app.close())
  await app.listen(0, "127.0.0.1")
  const base = (await app.getUrl()) + "/v1/",
    key = uuid()
  const call = async (path, body, headers = {}) =>
    fetch(base + path, {
      method: body ? "POST" : "GET",
      headers: {
        cookie: "fixture=yes",
        origin: "https://shop.test",
        "X-Xijie-Expected-Session": f.sid,
        "content-type": "application/json",
        "Idempotency-Key": uuid(),
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    })
  assert.equal(
    (await call("play/intents", sku, { origin: "https://attacker.test" }))
      .status,
    403,
  )
  assert.equal(
    (await call("play/intents", sku, { "X-Xijie-Expected-Session": uuid() }))
      .status,
    401,
  )
  assert.equal(
    (await call("play/intents", { ...sku, units: 4000 })).status,
    422,
  )
  const catalog = (await (await call("play/products")).json()).data
  assert.equal(catalog[0].purchasable, true)
  assert.equal(catalog[0].amount, 299)
  const i = (
    await (await call("play/intents", sku, { "Idempotency-Key": key })).json()
  ).data
  assert.equal(i.amount, 299)
  assert.notEqual(i.obfuscatedAccountId, account)
  assert.equal((await f.intent()).intentId, i.intentId)
  const { token } = f.evidence(i),
    body = { intentId: i.intentId, purchaseToken: token }
  assert.equal(
    (await call("play/purchases", body, { "Idempotency-Key": key })).status,
    409,
  )
  assert.equal((await call("callbacks/payments/google-play", {})).status, 401)
  const msg = uuid()
  await Promise.all([
    f.notify(token, "purchased", msg),
    f.notify(token, "purchased", msg),
    play.purchase(other, uuid(), { purchaseToken: token }),
  ])
  const r = (await (await call("play/purchases", body)).json()).data
  assert.equal(r.status, "verifying")
  const p = await f.read(r.purchaseId)
  assert.ok(!JSON.stringify(p).includes(token))
  assert.equal(p.account_id, null)
  assert.equal(await f.count("play_messages"), 1)
  await Promise.all([play.tick(), play.tick(), play.tick()])
  const verified = await f.read(p.id)
  assert.ok(
    verified.order_id,
    JSON.stringify({ status: verified.status, error: verified.last_error }),
  )
  if (verified.status === "credited") await play.tick()
  assert.equal(await f.balance(), 40)
  assert.equal(await f.count("commerce_orders"), 1)
  assert.equal((await play.readIntent(account, i.intentId)).status, "consumed")
  await assert.rejects(play.readPurchase(other, p.id), {
    code: "GOOGLE_PLAY_ACCOUNT_MISMATCH",
  })
  await assert.rejects(play.readIntent(other, i.intentId), {
    code: "NOT_FOUND",
  })
  await assert.rejects(play.purchase(other, uuid(), { purchaseToken: token }), {
    code: "GOOGLE_PLAY_ACCOUNT_MISMATCH",
  })
  const duplicate = (
    await (await call("play/purchases", { purchaseToken: token })).json()
  ).data
  assert.equal(duplicate.orderId, verified.order_id)
  const order = (await (await call("orders/" + duplicate.orderId)).json()).data
  assert.equal(order.channel, "google-play")
  assert.equal(order.paidAmount.amount, 299)
  const refund = await call("orders/" + duplicate.orderId + "/refunds", {})
  assert.equal(refund.status, 201)
  assert.equal((await refund.json()).data.refund.status, "reserved")
  assert.equal(await f.balance(), 0)
  assert.equal(f.calls.refund, 0)
})
test("Play pending, cancelled, consumed elsewhere, altered amount and store identity never grant", async (t) => {
  const f = await fixture(t)
  for (const [extra, status] of [
    [{ state: "pending" }, "pending"],
    [{ consumption: "consumed" }, "review"],
    [{ totalPaid: { currencyCode: "SGD", units: "5", nanos: 0 } }, "review"],
    [{ productId: "other" }, "review"],
    [{ mode: "live" }, "review"],
    [{ obfuscatedAccountId: "not-local" }, "review"],
  ]) {
    const { purchaseId, e } = await f.submit(extra)
    assert.equal((await f.tick(purchaseId)).status, status)
    if (status === "pending") {
      e.state = "canceled"
      await f.due(purchaseId)
      assert.equal((await f.tick(purchaseId)).status, "cancelled")
    }
  }
  assert.equal(await f.count("ledger_transactions"), 0)
  assert.equal(f.calls.consume, 0)
})

test("Play expired lease, lost consume response, closed purchase switch and duplicate delivery stay exactly once", async (t) => {
  const f = await fixture(t),
    { play, pool, config } = f
  const { purchaseId, token, e } = await f.submit({ state: "pending" })
  assert.equal((await f.tick(purchaseId)).status, "pending")
  config.purchasesEnabled = false
  await assert.rejects(f.intent(), { code: "GOOGLE_PLAY_UNAVAILABLE" })
  e.state = "purchased"
  await f.notify(token)
  const old = await play.claim()
  await pool.query(
    "UPDATE play_purchases SET lease_until=clock_timestamp()-interval '1 second'",
  )
  const newer = await play.claim()
  assert.notEqual(old.lease_id, newer.lease_id)
  await play.run(old)
  assert.equal(await f.count("commerce_orders"), 0)
  await play.run(newer)
  assert.equal(await f.balance(), 40)
  const consume = f.provider.consume
  f.provider.consume = async (token) => {
    await consume(token)
    throw new Error("connection reset")
  }
  assert.equal((await f.tick(purchaseId)).status, "credited")
  await f.notify(token)
  assert.equal((await f.tick(purchaseId)).status, "consumed")
  assert.equal(f.calls.consume, 1)
  await f.notify(token)
  assert.equal((await f.tick(purchaseId)).status, "consumed")
  assert.equal(await f.count("ledger_transactions"), 1)
  await assert.rejects(
    new PlayStore(
      f.gifts,
      { ...config, encryptionKey: randomBytes(32) },
      f.provider,
    ).initialize(),
    /mismatch/,
  )
  await pool.query("UPDATE play_environment SET recovery_blocked=true")
  await assert.rejects(play.initialize(), /mismatch/)
})
test("Play refund review, stale approval, replay, lost provider response and repeated notification", async (t) => {
  const f = await fixture(t),
    { play, account } = f,
    { p, token } = await f.pay()
  const key = uuid()
  await play.requestRefund(account, p.order_id, key)
  await play.requestRefund(account, p.order_id, key)
  const stamp = (await f.read(p.id)).refund_requested_at.toISOString()
  const approve = { ...action(p.id), expectedRequestedAt: stamp }
  assert.equal(await f.balance(), 0)
  await play.operate({
    ...action(p.id, "reject", "not_eligible.PAY-10"),
    expectedRequestedAt: stamp,
  })
  assert.equal(await f.balance(), 40)
  await assert.rejects(play.operate(approve), { code: "PLAY_STATE_CHANGED" })
  const command = action(p.id)
  await play.operate(command)
  await play.operate(command)
  await assert.rejects(play.operate({ ...command, reasonCode: "changed" }), {
    code: "IDEMPOTENCY_CONFLICT",
  })
  const refund = f.provider.refund
  f.provider.refund = async (order) => {
    await refund(order)
    throw new Error("response lost")
  }
  await f.tick(p.id)
  await f.due(p.id)
  assert.equal((await f.tick(p.id)).status, "refunded")
  await f.notify(token, "voided")
  assert.equal(await play.tick(), false)
  assert.equal(f.calls.refund, 1)
  assert.equal(await f.balance(), 0)
  assert.equal(await f.count("commerce_verified_evidence"), 2)
  assert.equal(await f.count("ledger_transactions"), 2)
  assert.equal(await f.count("play_actions"), 2)
  assert.equal((await f.verify()).playOrderCount, 1)
})
test("Play RTDN-first, voided overlap, spent lot and review cannot take unrelated funds", async (t) => {
  const f = await fixture(t),
    { play } = f
  const i = await f.intent(),
    { token, e } = f.evidence(i)
  await f.notify(token)
  await play.tick()
  await play.tick()
  const { purchaseId } = await play.readIntent(f.account, i.intentId)
  assert.equal(await f.balance(), 40)
  await f.send()
  const left = await f.balance()
  assert.ok(left > 0 && left < 40)
  await f.pay()
  assert.equal(await f.balance(), 40 + left)
  await assert.rejects(play.operate(action(purchaseId)), {
    code: "REFUND_REQUIRES_REVIEW",
  })
  e.state = "refunded"
  const calls = []
  f.provider.voided = async (a, b, page) => {
    calls.push([a, b, page])
    return {
      items: [
        {
          purchaseToken: token,
          storeOrderId: e.storeOrderId,
          reason: 7,
          source: 1,
          voidedAt: 1234,
        },
      ],
      nextPageToken: page ? undefined : "page-2",
    }
  }
  await f.pool.query("UPDATE play_scan SET next_at=clock_timestamp()")
  await play.scan()
  assert.equal(calls.length, 2)
  const r = await f.tick(purchaseId)
  assert.equal(r.status, "review")
  assert.equal(r.last_error, "REFUND_SHORTFALL")
  assert.equal(r.shortfall_units, 40 - left)
  assert.equal(await f.balance(), 40)
  assert.equal(f.calls.refund, 0)
  await play.operate({ ...action(r.id, "resolve", "chargeback_shortfall_reconciled.PAY-20"), expectedShortfall: r.shortfall_units })
  assert.equal(await f.balance(), 40)
  await f.pool.query("UPDATE play_scan SET next_at=clock_timestamp()")
  await play.scan()
  assert.equal(await play.tick(), false)
  assert.equal(await f.count("commerce_refunds"), 1)
  assert.equal((await f.verify()).playShortfallUnits, 40 - left)
})
test("Play price drift is reviewable and refundable without creating credit or duplicate outward refund", async (t) => {
  const f = await fixture(t),
    { play } = f
  const v = await f.submit({
    totalPaid: { currencyCode: "SGD", units: "5", nanos: 0 },
  })
  assert.equal((await f.tick(v.purchaseId)).last_error, "PRICE_MISMATCH")
  await play.operate(action(v.purchaseId, "refund", "fulfillment_failed.PAY-3"))
  await f.tick(v.purchaseId)
  await f.due(v.purchaseId)
  assert.equal((await f.tick(v.purchaseId)).status, "refunded")
  assert.equal(await f.count("commerce_orders"), 0)
  assert.equal(f.calls.refund, 1)
})
test("Play pending deletion stops at reconciliation; erasure strips secrets, late RTDN cannot revive wallet", async (t) => {
  const f = await fixture(t),
    { play, account, pool, requestId } = f
  const { purchaseId, token } = await f.submit(),
    rights = new GiftsDataRights(f.gifts)
  await assert.rejects(rights.preflight(account, requestId), {
    code: "FINANCIAL_RECONCILIATION_REQUIRED",
  })
  await play.tick()
  await play.tick()
  const snapshot = await rights.snapshot(account)
  assert.ok(!JSON.stringify(snapshot).includes(token))
  await rights.erase(account, requestId)
  const p = await f.read(purchaseId)
  assert.equal(p.encrypted_token, null)
  assert.equal(p.account_id, null)
  assert.equal(p.store_order_id, null)
  assert.equal(await f.count("play_accounts"), 0)
  assert.equal(await f.count("ledger_transactions"), 0)
  await f.notify(token, "voided")
  assert.equal(await play.tick(), false)
  assert.equal(await f.count("financial_retention_records"), 1)
  const archive = (
    await pool.query("SELECT payload FROM financial_retention_records")
  ).rows[0].payload
  assert.ok(!JSON.stringify(archive).includes(token))
  assert.equal((await f.verify()).playOrderCount, 0)
})

test("Play gates new checkout on complete scans and timely settlement, without blocking recovery", async (t) => {
  const f = await fixture(t)
  const { pool, play, account } = f
  const { purchaseId } = await f.submit()
  await pool.query("UPDATE play_scan SET through_at=NULL,next_at=now()")
  await play.heartbeat()
  await assert.rejects(f.intent(), { code: "GOOGLE_PLAY_UNAVAILABLE" })
  await play.scan()
  assert.equal(await play.available(account), true)
  await pool.query("UPDATE play_scan SET through_at=now()-interval '21 minutes',next_at=now()")
  assert.equal(await play.available(account), false)
  await play.scan()
  await pool.query("UPDATE play_purchases SET next_at=now()-interval '3 minutes' WHERE id=$1", [purchaseId])
  await play.heartbeat()
  await assert.rejects(f.intent(), { code: "GOOGLE_PLAY_UNAVAILABLE" })
  assert.equal((await f.tick(purchaseId)).status, "credited")
  assert.equal((await f.tick(purchaseId)).status, "consumed")
  assert.equal(await play.available(account), true)
})
test("Play repeated consume failures stop new orders during backoff and review until recovery", async (t) => {
  const f = await fixture(t)
  const { play, account, provider, pool } = f
  const { purchaseId } = await f.submit()
  assert.equal((await f.tick(purchaseId)).status, "credited")
  const consume = provider.consume
  provider.consume = async () => { throw Error("offline") }
  for (let attempt = 1; attempt <= 3; attempt++) {
    await f.due(purchaseId)
    const p = await f.tick(purchaseId)
    assert.equal(p.status, "credited")
    assert.equal(await play.available(account), attempt < 3)
  }
  await pool.query("UPDATE play_purchases SET attempts=15,next_at=now() WHERE id=$1", [purchaseId])
  const held = await f.tick(purchaseId)
  assert.equal(held.status, "review")
  assert.equal(held.next_at, null)
  await assert.rejects(f.intent(), { code: "GOOGLE_PLAY_UNAVAILABLE" })
  provider.consume = consume
  await play.operate(action(purchaseId, "retry", "provider_recheck.PAY-102"))
  assert.equal((await f.tick(purchaseId)).status, "consumed")
  assert.equal(await play.available(account), true)
  assert.equal(await f.balance(), 40)
})

test("Play keeps an unreconciled void history gap visible across failed and healthy scans", async (t) => {
  const { pool, play, provider, account } = await fixture(t)
  const due = () => pool.query("UPDATE play_scan SET next_at=now()")
  await pool.query("UPDATE play_scan SET through_at=now()-interval '31 days',next_at=now()")
  await play.scan()
  assert.equal(await play.available(account), false)
  const voided = provider.voided
  provider.voided = async () => { throw Error("offline") }
  await due()
  await assert.rejects(play.scan(), { code: "GOOGLE_PLAY_UNAVAILABLE" })
  provider.voided = voided
  await due()
  await play.scan()
  assert.equal((await pool.query("SELECT last_error FROM play_scan")).rows[0].last_error, "SCAN_GAP")
  assert.equal(await play.available(account), false)
  await pool.query("UPDATE play_scan SET last_error='SCAN_RECHECK_REQUIRED',next_at=now() WHERE last_error='SCAN_GAP' AND lease_id IS NULL")
  assert.equal(await play.available(account), false)
  await play.scan()
  assert.equal(await play.available(account), true)
})

test("Play declines new checkout without a worker or approved test account and still reconciles earlier tokens", async (t) => {
  const f = await fixture(t),
    { play, pool, config, account } = f
  const { purchaseId } = await f.submit()
  await pool.query(
    "UPDATE play_scan SET worker_at=clock_timestamp()-interval '3 minutes'",
  )
  assert.equal(await play.available(account), false)
  await assert.rejects(f.intent(), { code: "GOOGLE_PLAY_UNAVAILABLE" })
  await play.heartbeat()
  config.testAccounts = new Set([f.other])
  await assert.rejects(f.intent(), { code: "GOOGLE_PLAY_UNAVAILABLE" })
  assert.equal((await f.tick(purchaseId)).status, "credited")
  await f.tick(purchaseId)
  assert.equal(await f.balance(), 40)
})
test("Play refund with unknown dispatch is never blindly resent; explicit second reviewer and fresh evidence allow release", async (t) => {
  const f = await fixture(t),
    { play, pool } = f,
    { p } = await f.pay()
  f.provider.refund = async () => {
    f.calls.refund++
    throw Error("timeout")
  }
  await play.operate(action(p.id))
  await f.tick(p.id)
  assert.equal(await f.balance(), 0)
  await pool.query(
    "UPDATE play_purchases SET refund_sent_at=clock_timestamp()-interval '2 hours',next_at=clock_timestamp()",
  )
  assert.equal((await f.tick(p.id)).last_error, "REFUND_CHECK_REQUIRED")
  const clear = action(p.id, "clear_review", "platform_declined.PAY-77")
  await assert.rejects(play.operate(clear), {
    code: "SECOND_REVIEWER_REQUIRED",
  })
  await play.operate({ ...clear, reviewer: "operator-2" })
  assert.equal(await f.balance(), 0)
  assert.equal((await f.tick(p.id)).status, "consumed")
  assert.equal(await f.balance(), 40)
  assert.equal(f.calls.refund, 1)
  assert.equal((await f.verify()).playOrderCount, 1)
})
test("Play partial review superseded by a full reversal reopens a new shortfall case", async (t) => {
  const f = await fixture(t),
    { play } = f,
    { p, e, token } = await f.pay()
  await play.requestRefund(f.account, p.order_id, uuid())
  e.state = "partially_refunded"
  await f.notify(token, "partial")
  assert.equal((await f.tick(p.id)).last_error, "PARTIAL_REFUND")
  await play.operate(action(p.id, "resolve", "partial_reconciled.PAY-4"))
  const progress = () => play.readPurchase(f.account, p.id)
  assert.equal((await progress()).reviewResolved, undefined)
  assert.equal(await f.balance(), 0)
  assert.equal(
    (await f.tick(p.id)).review_resolution,
    "partial_reconciled.PAY-4",
  )
  assert.equal(await f.balance(), 40)
  const reviewed = await progress()
  assert.deepEqual(reviewed, {
    purchaseId:p.id, intentId:p.intent_id, orderId:p.order_id,
    status:"review", reviewResolved:true,
  })
  assert.equal((await play.readIntent(f.account, p.intent_id)).reviewResolved, true)
  assert.deepEqual(await play.purchase(f.account, uuid(), { purchaseToken:token }), reviewed)
  await f.send()
  e.state = "refunded"
  await f.notify(token, "voided")
  // Even before the worker observes the new outcome, a notification has
  // re-opened the case and the previous resolution can no longer clear it.
  assert.equal((await progress()).reviewResolved, undefined)
  assert.equal((await play.readIntent(f.account, p.intent_id)).reviewResolved, undefined)
  const updated = await f.tick(p.id)
  assert.equal(updated.last_error, "REFUND_SHORTFALL")
  assert.equal(updated.review_resolution, null)
  assert.equal(await f.balance(), 0)
  assert.equal((await f.verify()).playShortfallUnits, updated.shortfall_units)
})
test("Play delayed chargeback after ordinary void preserves the stronger reason without a second reversal", async (t) => {
  const f = await fixture(t),
    { p, token, e } = await f.pay()
  e.state = "refunded"
  await f.notify(token, "voided")
  assert.equal((await f.tick(p.id)).status, "refunded")
  f.provider.voided = async () => ({
    items: [
      {
        purchaseToken: token,
        storeOrderId: e.storeOrderId,
        voidedAt: 4321,
        reason: 7,
        source: 1,
      },
    ],
  })
  await f.pool.query("UPDATE play_scan SET next_at=clock_timestamp()")
  await f.play.scan()
  await f.notify(token, "voided")
  const r = await f.tick(p.id)
  assert.equal(r.status, "review")
  assert.equal(r.last_error, "CHARGEBACK")
  await f.play.notification("fixture", {
    subscription: "fixture", messageId: uuid(), kind: "refund_review",
    storeOrderId: e.storeOrderId, pendingRefundToken: "late-review",
  })
  const late = await f.tick(p.id)
  assert.equal(late.status, "review")
  assert.equal(late.last_error, "CHARGEBACK")
  assert.equal(late.void_hint, "chargeback")
  await f.play.operate(action(p.id, "resolve", "chargeback_reconciled.PAY-32"))
  assert.equal((await f.play.readPurchase(f.account, p.id)).reviewResolved, true)
  assert.equal(await f.count("ledger_transactions"), 2)
})
test("Play worker cannot publish a partial credit on an injected asset or outbox failure", async (t) => {
  const f = await fixture(t),
    { purchaseId } = await f.submit(),
    event = f.gifts.event.bind(f.gifts)
  f.gifts.event = async () => {
    throw Error("outbox unavailable")
  }
  assert.equal((await f.tick(purchaseId)).status, "verifying")
  for (const table of [
    "commerce_orders",
    "commerce_quotes",
    "commerce_verified_evidence",
    "ledger_transactions",
    "asset_lots",
  ])
    assert.equal(await f.count(table), 0)
  assert.equal(f.calls.consume, 0)
  f.gifts.event = event
  await f.due(purchaseId)
  await f.tick(purchaseId)
  await f.tick(purchaseId)
  assert.equal(await f.balance(), 40)
  assert.equal(f.calls.consume, 1)
})

test("Play closed account stays bound for an audited refund without issuing a new credit", async (t) => {
  const f = await fixture(t),
    { purchaseId } = await f.submit()
  f.gifts.dependencies.account = async () => {
    throw new GiftsError(404, "NOT_FOUND")
  }
  const p = await f.tick(purchaseId)
  assert.equal(p.last_error, "ACCOUNT_CLOSED")
  assert.equal(p.account_id, f.account)
  const command = action(p.id, "refund", "fulfillment_failed.FIN-1")
  await f.play.operate(command)
  await f.tick(p.id)
  await f.due(p.id)
  assert.equal((await f.tick(p.id)).status, "refunded")
  assert.equal(f.calls.refund, 1)
  assert.equal(await f.count("asset_lots"), 0)
})

async function dueDeliveries(f) {
  await f.pool.query("UPDATE gift_deliveries SET scheduled_arrival_at=created_at")
  await f.pool.query(`UPDATE gifts_jobs SET retry_at=CASE WHEN kind='deliver' THEN clock_timestamp()-interval '1 second'
    ELSE clock_timestamp()+interval '1 hour' END`)
}

test("Migration refuses an existing refunded lot with a spendable balance", async t => {
  const f = await fixture(t, { legacy: true })
  const { p, e, token } = await f.pay()
  await f.send()
  e.state = "refunded"
  await f.notify(token, "voided")
  await f.tick(p.id)
  await f.pool.query("UPDATE asset_lots SET balance_units=3")
  const migration = await readFile(new URL("../db/010_play_retention.sql", import.meta.url), "utf8")
  await assert.rejects(f.pool.query(migration), {code:"23514"})
  assert.equal(await f.count("commerce_verified_evidence"), 2)
})

test("Legacy immutable archive with a stale digest cannot erase newer Play evidence", async t => {
  const f = await fixture(t)
  const { p, e, token } = await f.pay()
  const rights = new GiftsDataRights(f.gifts)
  const previous = {schemaVersion:1}
  await f.pool.query(`INSERT INTO financial_retention_records
    (id,account_id,request_id,policy_version,retention_days,retain_until,payload,payload_hash)
    VALUES($1,$2,$3,'legacy',10,clock_timestamp()+interval '10 days',$4,$5)`,
    [uuid(),f.account,f.requestId,previous,financialSnapshotDigest(previous)])
  e.state = "refunded"
  await f.notify(token,"voided")
  await f.tick(p.id)
  await assert.rejects(rights.preflight(f.account,f.requestId), {code:"FINANCIAL_RECONCILIATION_REQUIRED"})
  await assert.rejects(rights.erase(f.account,f.requestId), {code:"FINANCIAL_RECONCILIATION_REQUIRED"})
  assert.equal(await f.count("commerce_verified_evidence"), 2)
  assert.equal(await f.count("gifts_erase_receipts"), 0)
  assert.deepEqual((await f.pool.query("SELECT payload FROM financial_retention_records")).rows[0].payload, previous)
})

for (const refundFirst of [true, false]) {
  test(`Delivery failure ${refundFirst ? "after" : "before"} a full Play refund never revives postage`, async t => {
    const f = await fixture(t)
    const { p, token, e } = await f.pay()
    await f.send()
    await dueDeliveries(f)
    const job = await f.gifts.claim()
    assert.equal(job.kind, "deliver")
    assert.equal(await f.balance(), 37)
    const refund = async () => {
      e.state = "refunded"
      const message = uuid()
      await Promise.all([f.notify(token, "voided", message), f.notify(token, "voided", message)])
      await f.tick(p.id)
      assert.equal(await f.balance(), 0)
    }
    if (refundFirst) await refund()
    f.gifts.dependencies.person = async () => { throw new GiftsError(404, "NOT_FOUND") }
    await Promise.all([f.gifts.run(job), f.gifts.run(job)])
    assert.equal((await f.pool.query("SELECT status FROM gift_deliveries")).rows[0].status, "delivery_failed")
    assert.equal(await f.balance(), refundFirst ? 0 : 40)
    if (!refundFirst) await refund()
    await f.notify(token, "voided")
    await f.play.tick()
    assert.equal((await f.read(p.id)).status, "refunded")
    assert.equal(await f.balance(), 0)
    const reversal = (await f.gifts.ledger(f.account,20)).find(t => t.reason === "gift_reversal")
    assert.equal(reversal.entries[0].recapturedUnits,refundFirst ? 3 : 0)
    const lookup = () => new PlayAdminStore(f.play).delivery({id:job.delivery_id},{role:"support",reviewer:"agent-1"})
    const trace = await lookup()
    assert.equal(trace.funding[0].purchaseId,p.id)
    assert.equal(trace.funding[0].returned,3)
    assert.equal(trace.funding[0].recaptured,refundFirst ? 3 : 0)
    assert.equal(await f.count("commerce_refunds"), 1)
    assert.equal(await f.count("commerce_verified_evidence"), 2)
    assert.equal((await f.verify()).playShortfallUnits, 0)
    const rights = new GiftsDataRights(f.gifts)
    await rights.erase(f.account, f.requestId)
    assert.equal((await f.verify()).financialOperations.retainedFinancialArchiveCount, 1)
    await assert.rejects(lookup(),{code:"DELIVERY_NOT_FOUND"})
    if (refundFirst) {
      const record = (await f.pool.query("SELECT * FROM financial_retention_records")).rows[0]
      const tx = record.payload.transactions.find(r => r.policy_version === "play-refund-recapture-v1")
      assert.ok(tx)
      record.payload.entries.find(row => row.transaction_id === tx.id).units++
      record.payload_hash = financialSnapshotDigest(record.payload)
      assert.throws(() => verifyFinancialOperations({ financial_retention_records:[record] }), /differs/)
    }
  })
}

test("Concurrent failures recover a fully spent Play refund only once without touching a second lot", async t => {
  const f = await fixture(t)
  const { p, token, e } = await f.pay()
  await f.send("star-lamp", 15)
  await f.send("star-lamp", 5)
  assert.equal(await f.balance(), 0)
  await f.pay()
  e.state = "refunded"
  await f.notify(token, "voided")
  assert.equal((await f.tick(p.id)).shortfall_units, 40)
  await dueDeliveries(f)
  const jobs = await Promise.all([f.gifts.claim(),f.gifts.claim()])
  await Promise.all(jobs.map(j => f.gifts.settle(j,true)))
  await f.notify(token, "voided")
  assert.equal((await f.tick(p.id)).status, "refunded")
  assert.equal(await f.balance(), 40)
  assert.equal(await f.count("commerce_refunds"), 1)
  assert.equal(await f.count("commerce_verified_evidence"), 3)
  assert.equal((await f.verify()).playShortfallUnits, 0)
  assert.equal(f.calls.refund, 0)
})

test("Concurrent spend and failed delivery cannot reuse fully refunded postage", async t => {
  const f = await fixture(t)
  const { p, token, e } = await f.pay()
  await f.send()
  e.state = "refunded"
  await f.notify(token, "voided")
  await f.tick(p.id)
  await dueDeliveries(f)
  const job = await f.gifts.claim()
  await Promise.all([
    f.gifts.settle(job, true),
    assert.rejects(f.send(), {code:"INSUFFICIENT_ASSET"}),
  ])
  await assert.rejects(f.send(), {code:"INSUFFICIENT_ASSET"})
  assert.equal(await f.balance(), 0)
  assert.equal((await f.verify()).playShortfallUnits, 0)
})

test("A smaller shortfall revokes an old resolution and requires a refreshed review", async t => {
  const f = await fixture(t)
  const {p,token,e} = await f.pay()
  await f.send()
  await f.send()
  await dueDeliveries(f)
  e.state = "refunded"
  await f.notify(token,"voided")
  const previous = await f.tick(p.id)
  const resolve = { ...action(p.id,"resolve","shortfall_reconciled.PAY-15"),expectedShortfall:previous.shortfall_units }
  assert.equal(resolve.expectedShortfall,6)
  await f.play.operate(resolve)
  assert.equal((await f.play.readPurchase(f.account, p.id)).reviewResolved, true)
  await f.gifts.settle(await f.gifts.claim(),true)
  assert.equal((await f.play.readPurchase(f.account, p.id)).reviewResolved, undefined)
  const current = await f.read(p.id)
  assert.equal(current.review_resolution,null)
  assert.equal(current.shortfall_units,3)
  await assert.rejects(f.play.operate({...resolve,id:uuid()}),{code:"PLAY_STATE_CHANGED"})
  await f.play.operate({...resolve,id:uuid(),expectedShortfall:3})
  assert.equal((await f.verify()).playShortfallUnits,3)
  f.provider.voided = async () => ({
    items: [{purchaseToken:token,storeOrderId:p.store_order_id,voidedAt:1234,reason:7,source:1}],
  })
  await f.pool.query("UPDATE play_scan SET next_at=clock_timestamp()")
  await f.play.scan()
  const reopened = await f.tick(p.id)
  assert.equal(reopened.review_resolution,null)
  assert.equal(reopened.void_hint,"chargeback")
  const approval = { ...resolve,id:uuid(),expectedShortfall:3 }
  await assert.rejects(f.play.operate(approval),{code:"PLAY_STATE_CHANGED"})
  await f.play.operate({...approval,reasonCode:"chargeback_shortfall_reconciled.PAY-17"})
  assert.equal((await f.verify()).playShortfallUnits,3)
})

for (const preflightFirst of [true, false]) {
  test(`Refund ${preflightFirst ? "after" : "before"} preflight survives deletion and policy changes`, async t => {
    const f = await fixture(t)
    const { p, token, e } = await f.pay()
    const rights = new GiftsDataRights(f.gifts)
    const preflight = () => rights.preflight(f.account, f.requestId)
    const before = preflightFirst ? await preflight() : null
    e.state = "refunded"
    await f.notify(token,"voided")
    await assert.rejects(rights.erase(f.account,f.requestId), {code:"FINANCIAL_RECONCILIATION_REQUIRED"})
    assert.equal((await f.tick(p.id)).status, "refunded")
    const plan = (await preflight()).financialRetention
    if (before) assert.deepEqual(before.financialRetention,plan)
    await assert.rejects(f.pool.query("UPDATE play_accounts SET retention_days=100"), {code:"42501"})
    f.gifts.options.financialRetention = undefined
    const receipts = await Promise.all([rights.erase(f.account,f.requestId),rights.erase(f.account,f.requestId)])
    assert.ok(receipts.some(r => r.alreadyErased))
    for (const result of receipts) assert.deepEqual(result.financialRetention, plan)
    assert.equal(await f.count("commerce_verified_evidence"), 0)
    const archive = (await f.pool.query("SELECT * FROM financial_retention_records")).rows[0]
    assert.equal(archive.payload_hash, financialSnapshotDigest(archive.payload))
    assert.equal(archive.id,plan.archiveId)
    assert.equal(archive.retain_until.toISOString(),plan.retainUntil)
    assert.deepEqual(archive.payload.evidence.map(x => x.outcome).sort(),["paid","refunded"])
    assert.equal(archive.payload.refunds.length, 1)
    assert.equal(archive.payload.lots[0].balance_units, 0)
    assert.equal((await f.verify()).financialOperations.retainedFinancialArchiveCount, 1)
    await assert.rejects(f.verify((sql, rows) => {
      if (sql.endsWith("FROM public.financial_retention_records")) {
        const [record] = rows
        const data = record.payload
        const debit = data.refunds[0].debit_transaction_id
        data.refunds = []
        data.evidence = data.evidence.filter(e => e.outcome === "paid")
        data.transactions = data.transactions.filter(t => t.id !== debit)
        data.entries = data.entries.filter(e => e.transaction_id !== debit)
        data.lots[0].balance_units = 40
        record.payload_hash = financialSnapshotDigest(data)
      }
      return rows
    }), /differs/)
  })
}

test('authenticated support follows the paid order across sessions, exports the customer record and erases the case',async t=>{
  const f=await fixture(t),{p}=await f.pay()
  const app=await createGiftsApp({webOrigin:'https://shop.test'},f.gifts,new CommerceStore(f.gifts),f.play)
  t.after(()=>app.close())
  await app.listen(0,'127.0.0.1')
  const base=(await app.getUrl())+'/v1/',purchase='play/purchases/'+p.id+'/support',order='orders/'+p.order_id+'/support'
  const call=(path,body,extra={})=>fetch(base+path,{method:body?'POST':'GET',headers:{
    cookie:'fixture=yes',origin:'https://shop.test','X-Xijie-Expected-Session':f.sid,
    'Idempotency-Key':uuid(),'content-type':'application/json',...extra},body:body?JSON.stringify(body):undefined})
  const data=async path=>{
    const response=await call(path)
    assert.equal(response.status,200)
    return (await response.json()).data
  }
  const request={version:0,issue:'balance'}
  assert.equal((await data(order)).enabled,false)
  assert.equal((await call(purchase,request)).status,409)
  f.config.supportEnabled=true
  assert.equal((await call(order,request,{origin:'https://wrong.test'})).status,403)
  assert.equal((await call(order,request,{'X-Xijie-Expected-Session':uuid()})).status,401)
  assert.equal((await call(order,undefined,{'X-Xijie-Expected-Session':''})).status,422)
  assert.equal((await call(order,request,{'Idempotency-Key':''})).status,422)
  assert.equal((await call(order,{...request,contact:'not allowed'})).status,422)
  assert.equal((await call(order,request)).status,201)
  const {item}=await data(purchase)
  assert.equal((await data(order)).item.ticket,item.ticket)
  assert.equal((await data('play/purchases/support/history')).items[0].ticket,item.ticket)
  const staff=new PlayAdminStore(f.play)
  const reviewer={role:'support',reviewer:'desk-private'}
  await staff.respond({event:'claim',version:1,purchaseId:p.id,id:uuid()},reviewer)
  assert.equal((await data(order)).item.status,'checking')
  await staff.respond({event:'resolve',version:2,purchaseId:p.id,id:uuid(),outcome:'credited'},reviewer)
  f.config.supportEnabled=false
  const status=await data(order)
  assert.equal(status.enabled,false)
  assert.equal(status.item.outcome,'credited')
  assert.equal(status.item.version,3)
  assert.doesNotMatch(JSON.stringify(status),/desk-private|assignee|command|reviewer|fingerprint/)
  const rights=new GiftsDataRights(f.gifts)
  const personal=(await rights.snapshot(f.account)).paymentSupport
  assert.equal(personal.length,3)
  assert.equal(personal[2].ticket,item.ticket)
  assert.doesNotMatch(JSON.stringify(personal),/desk-private|actor|command|request_hash/)
  assert.deepEqual((await rights.snapshot(f.other)).paymentSupport,[])
  await rights.erase(f.account,f.requestId)
  assert.equal(await f.count('play_support_cases'),0)
  assert.equal(await f.count('play_support_events'),0)
  assert.equal((await call(order)).status,404)
  assert.deepEqual((await data('play/purchases/support/history')).items,[])
  assert.equal(JSON.stringify((await f.pool.query("SELECT payload FROM financial_retention_records")).rows).includes(item.ticket),false)
})
