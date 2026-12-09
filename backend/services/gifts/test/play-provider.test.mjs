import { strict as assert } from 'node:assert'
import { generateKeyPairSync, sign, verify } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { readPlayConfig } from '../dist/play-config.js'
import { createPlayProvider, readPlayProviderConfig } from '../dist/play-provider.js'

const dir = mkdtempSync(join(tmpdir(), 'play-publisher-'))
after(() => rmSync(dir, { recursive: true, force: true }))
const signing = generateKeyPairSync('rsa', { modulusLength: 2048 })
const issuer = generateKeyPairSync('rsa', { modulusLength: 2048 })
const file = join(dir, 'publisher.json')
const serviceEmail = 'publisher@fixture.iam.gserviceaccount.com'
writeFileSync(file, JSON.stringify({
  type: 'service_account', client_email: serviceEmail, private_key_id: 'fixture-key',
  private_key: signing.privateKey.export({ format: 'pem', type: 'pkcs8' }),
  token_uri: 'https://untrusted.invalid/token',
}), { mode: 0o600 })
const env = {
  GIFTS_GOOGLE_PLAY_PACKAGE: 'app.elysium.xijie', GIFTS_GOOGLE_PLAY_PRODUCT_ID: 'postage_40',
  GIFTS_GOOGLE_PLAY_VERIFICATION_MODE: 'test', GIFTS_GOOGLE_PLAY_SERVICE_ACCOUNT_FILE: file,
  GIFTS_GOOGLE_PLAY_PUSH_AUDIENCE: 'https://example.test/v1/callbacks/payments/google-play',
  GIFTS_GOOGLE_PLAY_PUSH_EMAIL: 'push@fixture.iam.gserviceaccount.com',
  GIFTS_GOOGLE_PLAY_SUBSCRIPTION: 'projects/fixture/subscriptions/play',
}
const config = readPlayProviderConfig(env)
const { productId, packageName, pushEmail, pushAudience, subscription } = config
const orderId = 'GPA.0000-7777-8888-12345', receipt = 'purchase:private+/==', account = 'a'.repeat(43)
const total = { currencyCode: 'SGD', units: '2', nanos: 300000000 }
const purchase = {
  orderId, testPurchaseContext: { fopType: 'TEST' }, purchaseStateContext: { purchaseState: 'PURCHASED' },
  obfuscatedExternalAccountId: account, purchaseCompletionTime: new Date(Date.now() - 2000).toISOString(),
  productLineItem: [{ productId, productOfferDetails: {
    quantity: 1, refundableQuantity: 1, consumptionState: 'CONSUMPTION_STATE_YET_TO_BE_CONSUMED',
  } }],
}
const order = { orderId, purchaseToken: receipt, state: 'PROCESSED', total, lineItems: [{ productId, total, oneTimePurchaseDetails: {} }] }
const authUrl = 'https://oauth2.googleapis.com/token'
const root = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications/' + packageName
const tokenResponse = n => Response.json({ access_token: 'sensitive-' + n, expires_in: 3600, token_type: 'Bearer' })
function fixture(handler, credentials = config) {
  const calls = [], grants = []
  const provider = createPlayProvider(credentials, async (url, options) => {
    if (url === authUrl) {
      grants.push(options)
      return tokenResponse(grants.length)
    }
    calls.push([url, options])
    return handler(url, options)
  })
  return { calls, grants, provider }
}
const decode = data => JSON.parse(Buffer.from(data, 'base64url').toString())
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
const unavailable = { code: 'GOOGLE_PLAY_VERIFICATION_UNAVAILABLE' }
const denied = { code: 'GOOGLE_PLAY_PUSH_UNAUTHORIZED' }
const badPush = { code: 'GOOGLE_PLAY_NOTIFICATION_INVALID' }
const badEvidence = { code: 'GOOGLE_PLAY_EVIDENCE_INVALID' }

test('startup rejects wrong app, credentials, channel or unauthenticated delivery configuration', () => {
  const notAKey = join(dir, 'secret-do-not-log.json')
  writeFileSync(notAKey, 'malformed secret-do-not-log')
  for (const changes of [
    { PACKAGE: 'app.elysium.figma.dev' }, { PRODUCT_ID: 'postage_400' }, { VERIFICATION_MODE: 'anything' },
    { SERVICE_ACCOUNT_FILE: 'privkey.json' }, { SERVICE_ACCOUNT_FILE: notAKey }, { PUSH_AUDIENCE: 'http://site.test' },
    { PUSH_EMAIL: 'user@gmail.com' }, { PUSH_AUDIENCE: 'https://user:pwd@site.test' }, { SUBSCRIPTION: 'other' },
  ]) {
    const update = Object.fromEntries(Object.entries(changes).map(([k, v]) => ['GIFTS_GOOGLE_PLAY_' + k, v]))
    assert.throws(() => readPlayProviderConfig({ ...env, ...update }), err => err.code === 'GOOGLE_PLAY_CONFIGURATION_INVALID'
       && !String(err).includes('secret-do-not-log'))
  }
})

test('two simultaneous notifications share a short-lived signed OAuth grant, the binding comes from Google', async () => {
  const { calls, grants, provider } = fixture(url => Response.json(url.includes('/orders/') ? order : purchase))
  const values = await Promise.all([provider.inspect(receipt), provider.inspect(receipt)])
  assert.equal(grants.length, 1)
  assert.equal(grants[0].method, 'POST')
  assert.equal(grants[0].redirect, 'error')
  assert.equal(grants[0].body.get('grant_type'), 'urn:ietf:params:oauth:grant-type:jwt-bearer')
  const [header, payload, signature] = grants[0].body.get('assertion').split('.')
  assert.equal(verify('RSA-SHA256', Buffer.from(header + '.' + payload), signing.publicKey, Buffer.from(signature, 'base64url')), true)
  assert.deepEqual(decode(header), { alg: 'RS256', typ: 'JWT', kid: 'fixture-key' })
  const claims = decode(payload)
  assert.equal(claims.aud, authUrl)
  assert.equal(claims.iss, serviceEmail)
  assert.equal(claims.scope, 'https://www.googleapis.com/auth/androidpublisher')
  assert.equal(claims.exp - claims.iat, 600)
  assert.equal(calls.length, 4)
  assert.equal(calls[0][0], root + '/purchases/productsv2/tokens/' + encodeURIComponent(receipt))
  assert.equal(calls.at(-1)[0], root + '/orders/' + orderId)
  for (const [, options] of calls) {
    assert.equal(options.method, 'GET')
    assert.equal(options.headers.Authorization, 'Bearer sensitive-1')
    assert.equal(options.redirect, 'error')
    assert.ok(options.signal instanceof AbortSignal)
  }
  assert.deepEqual(values[0], values[1])
  assert.equal(values[0].obfuscatedAccountId, account)
  assert.equal(values[0].state, 'purchased')
  assert.deepEqual(values[0].totalPaid, total)
  assert.doesNotMatch(JSON.stringify(values), /sensitive|private|PRIVATE KEY/)
})

test('missing binding, conflicting order or unsupported offer cannot become an entitlement', async () => {
  for (const [patch, state] of [
    [{ obfuscatedExternalAccountId: undefined }, order],
    [purchase, { ...order, purchaseToken: 'other' }],
    [{ productLineItem: [{ productId, productOfferDetails: { ...purchase.productLineItem[0].productOfferDetails, offerId: 'discount' } }] }, order],
  ]) {
    const { provider } = fixture(url => Response.json(url.includes('/orders/') ? state : { ...purchase, ...patch }))
    await assert.rejects(provider.inspect(receipt), badEvidence)
  }
  const live = fixture(() => Response.json(purchase), { ...config, mode: 'live' })
  await assert.rejects(live.provider.inspect(receipt), { code: 'GOOGLE_PLAY_ENVIRONMENT_MISMATCH' })
})

test('consumption and refund have empty bodies, escaped paths and no write retries after ambiguous outcomes', async () => {
  let fail = true
  const { calls, grants, provider } = fixture(() => {
    if (fail) throw Error('private network payload')
    return new Response(null, { status: 204 })
  })
  await assert.rejects(provider.consume('..'), { code: 'VALIDATION_FAILED' })
  await assert.rejects(provider.refund('order?revoke=false'), { code: 'VALIDATION_FAILED' })
  assert.equal(grants.length, 0)
  await assert.rejects(provider.refund(orderId), e => e.code === unavailable.code && !String(e).includes('private'))
  assert.equal(calls.length, 1)
  fail = false
  await provider.consume(receipt)
  await provider.refund(orderId)
  assert.equal(calls.length, 3)
  assert.equal(calls[1][0], root + '/purchases/products/' + productId + '/tokens/' + encodeURIComponent(receipt) + ':consume')
  assert.equal(calls[2][0], root + '/orders/' + orderId + ':refund?revoke=true')
  const accepted = fixture(() => new Response(null, { status: 202 }))
  await assert.rejects(accepted.provider.consume(receipt), unavailable)
  assert.equal(accepted.calls.length,1)
  for (const [, options] of calls) {
    assert.equal(options.method, 'POST')
    assert.equal(options.body, undefined)
    assert.equal(options.headers.Authorization, 'Bearer sensitive-1')
    assert.equal(options.redirect, 'error')
  }
})

test('401 invalidates only the current OAuth token, next operation refreshes it, no replay', async () => {
  const f = fixture(() => new Response('secret payload', { status: 401 }))
  for (const op of [() => f.provider.inspect(receipt), () => f.provider.consume(receipt)]) await assert.rejects(op(), unavailable)
  assert.equal(f.grants.length, 2)
  assert.equal(f.calls.length, 2)
  assert.equal(f.calls.at(-1)[1].headers.Authorization, 'Bearer sensitive-2')
  const down = createPlayProvider(config, async () => Response.json({ access_token: 'do-not-log', expires_in: -1, token_type: 'Bearer' }))
  await assert.rejects(down.inspect(receipt), err => err.code === unavailable.code && !String(err).includes('do-not-log'))
})

test('an expiring OAuth grant refreshes proactively and picks up a rotated signing key', async t => {
  const rotated = join(dir, 'rotation.json')
  const replace = (privateKey, kid) => writeFileSync(rotated, JSON.stringify({
    type: 'service_account', client_email: serviceEmail, private_key_id: kid,
    private_key: privateKey.export({ format: 'pem', type: 'pkcs8' }),
  }), { mode: 0o600 })
  replace(signing.privateKey, 'first')
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const { provider, grants } = fixture(() => Response.json({}), { ...config, serviceAccountFile: rotated })
  const read = () => provider.voided(now - 1000, now)
  await read()
  replace(issuer.privateKey, 'second')
  now += 3300_000
  await read()
  assert.equal(grants.length, 1)
  now += 241_000
  await Promise.all([read(), read(), read()])
  assert.equal(grants.length, 2)
  const [head, payload, signature] = grants[1].body.get('assertion').split('.')
  assert.equal(decode(head).kid, 'second')
  assert.equal(verify('RSA-SHA256', Buffer.from(head + '.' + payload), issuer.publicKey, Buffer.from(signature, 'base64url')), true)
})

test('voided scans use opaque page cursors, request partial refunds, reject invalid records and looping pages', async () => {
  const end = Date.now(), start = end - 3600000, cursor = 'opaque+/=='
  const raw = { purchaseToken: receipt, orderId, voidedReason: '7', voidedSource: 0, voidedTimeMillis: String(start - 30000), voidedQuantity: 1 }
  let response = { tokenPagination: { nextPageToken: cursor }, voidedPurchases: [raw] }
  const { provider, calls } = fixture(() => Response.json(response))
  const page = await provider.voided(start, end)
  assert.deepEqual(page, { items: [{ purchaseToken: receipt, storeOrderId: orderId, reason: 7, source: 0, voidedAt: start - 30000, quantity: 1 }], nextPageToken: cursor })
  const query = new URL(calls[0][0]).searchParams
  assert.equal(query.get('includeQuantityBasedPartialRefund'), 'true')
  assert.equal(query.get('startTime'), String(start))
  assert.equal(query.get('endTime'), String(end))
  assert.equal(query.get('type'), '0')
  await assert.rejects(provider.voided(start, end, cursor), badEvidence)
  const page2 = new URL(calls[1][0]).searchParams
  assert.equal(page2.get('token'), cursor)
  assert.equal(page2.has('startTime'), false)
  response = { voidedPurchases: [{ ...raw, voidedReason: null }] }
  await assert.rejects(provider.voided(start, end), badEvidence)
  response = {}
  assert.deepEqual((await provider.voided(start, end, cursor)).items, [])
})

const idKey = { ...issuer.publicKey.export({ format: 'jwk' }), use: 'sig', alg: 'RS256', kid: 'google-key' }
function jwt(custom = {}, key = issuer.privateKey) {
  const now = Math.floor(Date.now() / 1000)
  const data = encode({ kid: idKey.kid, alg: 'RS256', typ: 'JWT' }) + '.' + encode({
    iss: 'https://accounts.google.com', email: pushEmail, email_verified: true, sub: '1234',
    aud: pushAudience, iat: now, exp: now + 3600, ...custom,
  })
  return 'Bearer ' + data + '.' + sign('RSA-SHA256', Buffer.from(data), key).toString('base64url')
}
const pushed = (event, extra = {}) => ({
  subscription, message: { messageId: '42', data: Buffer.from(JSON.stringify({
    packageName, version: '1.0', eventTimeMillis: String(Date.now() - 1000), ...event,
  })).toString('base64') }, ...extra,
})
const purchased = { version: '1.0', sku: productId, purchaseToken: receipt, notificationType: 1 }

test('OIDC verifies actual RSA signature, audience, issuer, expiry, email, subscription and package before acceptance', async () => {
  const { calls, provider, grants } = fixture(() => Response.json({ keys: [idKey] }))
  const good = pushed({ oneTimeProductNotification: purchased })
  for (const credential of [undefined, 'basic a', jwt({}, signing.privateKey), jwt({ email_verified: false }), jwt({ email: serviceEmail }),
    jwt({ aud: 'other' }), jwt({ iss: 'https://untrusted.test' }), jwt({ iat: 1, exp: 2 }), jwt({ exp: undefined })])
    await assert.rejects(provider.notification(credential, good), denied)
  const valid = jwt()
  await assert.rejects(provider.notification(valid, { ...good, subscription: 'bad' }), denied)
  await assert.rejects(provider.notification(valid, pushed({ packageName: 'foreign', oneTimeProductNotification: purchased })), badPush)
  await assert.rejects(provider.notification(valid, pushed({ oneTimeProductNotification: purchased, testNotification: {} })), badPush)
  await assert.rejects(provider.notification(valid, { ...good, message: { messageId: '42', data: '!malformed!' } }), badPush)
  const observed = await provider.notification(valid, good)
  assert.equal(observed.kind, 'purchased')
  assert.equal(observed.purchaseToken, receipt)
  assert.equal(observed.messageId, '42')
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], 'https://www.googleapis.com/oauth2/v3/certs')
  assert.equal(grants.length, 0)
})

test('authenticated events keep token types separate, including pending chargeback review and partial refunds', async () => {
  const { provider } = fixture(() => Response.json({ keys: [idKey] }))
  const token = jwt()
  const voided = { purchaseToken: receipt, orderId, productType: 2, refundType: 1 }
  for (const [event, kind] of [
    [{ oneTimeProductNotification: { ...purchased, notificationType: 2 } }, 'canceled'],
    [{ oneTimeProductNotification: { ...purchased, sku: 'other' } }, 'ignored'],
    [{ voidedPurchaseNotification: voided }, 'voided'],
    [{ voidedPurchaseNotification: { ...voided, refundType: 2 } }, 'partial'],
    [{ voidedPurchaseNotification: { ...voided, productType: 1 } }, 'ignored'],
    [{ testNotification: { version: '1.0' } }, 'test'],
    [{ pendingRefundReviewNotification: { orderId, pendingRefundToken: 'review', refundReason: 7 } }, 'refund_review'],
  ]) {
    const result = await provider.notification(token, pushed(event))
    assert.equal(result.kind, kind)
    if (kind === 'refund_review') {
      assert.equal(result.storeOrderId, orderId)
      assert.equal(result.pendingRefundToken, 'review')
      assert.equal(result.purchaseToken, undefined)
    }
  }
  const offline = createPlayProvider(config, async () => { throw new Error('private network error') })
  await assert.rejects(offline.notification(token, pushed({ testNotification: { version: '1.0' } })), unavailable)
})


test('Play checkout configuration requires protected keys, approved test accounts or explicit live activation',()=>{
 const fileKey=join(dir,'play-encryption.key')
 writeFileSync(fileKey,'1234567890abcdef'.repeat(4),{mode:0o600})
 const testAccount='89106f53-353c-4ecb-a466-8586cd547316'
 const settings={...env,GIFTS_FINANCIAL_RETENTION_POLICY_VERSION:'fixture',GIFTS_FINANCIAL_RETENTION_DAYS:'5',
  GIFTS_GOOGLE_PLAY_CATALOG_ENABLED:'true',GIFTS_GOOGLE_PLAY_PAYMENTS_ENABLED:'true',
  GIFTS_GOOGLE_PLAY_PRICE_MINOR:'299',GIFTS_GOOGLE_PLAY_ENCRYPTION_KEY_FILE:fileKey}
 assert.equal(readPlayConfig(settings).purchasesEnabled,false)
 const enabled={...settings,GIFTS_GOOGLE_PLAY_PURCHASES_ENABLED:'true'}
 assert.throws(()=>readPlayConfig(enabled),/account/)
 assert.ok(readPlayConfig({...enabled,GIFTS_GOOGLE_PLAY_TEST_ACCOUNTS:testAccount}).testAccounts.has(testAccount))
 const live={...enabled,GIFTS_GOOGLE_PLAY_VERIFICATION_MODE:'live'}
 assert.throws(()=>readPlayConfig(live),/approval/)
 assert.equal(readPlayConfig({...live,GIFTS_GOOGLE_PLAY_LIVE_APPROVED:'true'}).amount,299)
 assert.throws(()=>readPlayConfig({...settings,GIFTS_GOOGLE_PLAY_PRICE_MINOR:'2.99'}))
 assert.throws(()=>readPlayConfig({...settings,GIFTS_COMMERCE_ENABLED:'true'}))
})
