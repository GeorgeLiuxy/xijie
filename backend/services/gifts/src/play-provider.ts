import { createPrivateKey } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { createRemoteJWKSet, customFetch, decodeProtectedHeader, jwtVerify, SignJWT } from 'jose'
import { GiftsError, invalid } from './contracts.js'
import {
  accessTokenPattern, inspectPlayEvidence, orderPattern, publisher, validPurchaseToken,
  type GooglePlayInspection, type GooglePlayVerificationConfig,
} from './google-play-verifier.js'

export type PlayProviderConfig = Pick<GooglePlayVerificationConfig, 'packageName' | 'productId' | 'mode'> & {
  serviceAccountFile: string
  pushAudience: string
  pushEmail: string
  subscription: string
}
export type PlayNotification = {
  subscription: string
  messageId: string
  eventTimeMs: number
  kind: 'test' | 'purchased' | 'canceled' | 'voided' | 'partial' | 'refund_review' | 'ignored'
  purchaseToken?: string
  storeOrderId?: string
  pendingRefundToken?: string
}
export type PlayVoided = {
  purchaseToken: string
  storeOrderId: string
  voidedAt: number
  reason: number
  source: number
  quantity?: number
}
export interface PlayProvider {
  inspect(purchaseToken: string): Promise<GooglePlayInspection & { obfuscatedAccountId: string }>
  consume(purchaseToken: string): Promise<void>
  refund(storeOrderId: string): Promise<void>
  voided(startMs: number, endMs: number, pageToken?: string): Promise<{ items: PlayVoided[]; nextPageToken?: string }>
  notification(authorization: string | undefined, body: unknown): Promise<PlayNotification>
}

const oauth = 'https://oauth2.googleapis.com/token'
const jwks = new URL('https://www.googleapis.com/oauth2/v3/certs')
const scope = 'https://www.googleapis.com/auth/androidpublisher'
const emailPattern = /^[a-z0-9][a-z0-9._-]{0,126}@[a-z0-9-]+\.iam\.gserviceaccount\.com$/
const unavailable = () => new GiftsError(503, 'GOOGLE_PLAY_VERIFICATION_UNAVAILABLE')
const unauthorized = () => new GiftsError(401, 'GOOGLE_PLAY_PUSH_UNAUTHORIZED')
const malformed = () => new GiftsError(400, 'GOOGLE_PLAY_NOTIFICATION_INVALID')
const invalidEvidence = () => new GiftsError(503, 'GOOGLE_PLAY_EVIDENCE_INVALID')

export function readPlayProviderConfig(env: NodeJS.ProcessEnv = process.env): PlayProviderConfig {
  const packageName = env.GIFTS_GOOGLE_PLAY_PACKAGE
  const productId = env.GIFTS_GOOGLE_PLAY_PRODUCT_ID
  const mode = env.GIFTS_GOOGLE_PLAY_VERIFICATION_MODE
  const serviceAccountFile = env.GIFTS_GOOGLE_PLAY_SERVICE_ACCOUNT_FILE
  const pushEmail = env.GIFTS_GOOGLE_PLAY_PUSH_EMAIL
  const pushAudience = env.GIFTS_GOOGLE_PLAY_PUSH_AUDIENCE
  const subscription = env.GIFTS_GOOGLE_PLAY_SUBSCRIPTION
  const audience = pushAudience && URL.parse(pushAudience)
  if (packageName !== 'app.elysium.xijie' || productId !== 'postage_40' || mode !== 'test' && mode !== 'live'
    || !serviceAccountFile || !isAbsolute(serviceAccountFile)
    || !pushAudience || !audience || audience.protocol !== 'https:' || audience.username || audience.password || audience.hash
    || !pushEmail || !emailPattern.test(pushEmail)
    || !subscription || !/^projects\/[a-z0-9-]+\/subscriptions\/[a-zA-Z][a-zA-Z0-9._~+%-]{2,254}$/.test(subscription))
    throw new GiftsError(503, 'GOOGLE_PLAY_CONFIGURATION_INVALID')
  try { signingKey(readFileSync(serviceAccountFile, 'utf8')) }
  catch { throw new GiftsError(503, 'GOOGLE_PLAY_CONFIGURATION_INVALID') }
  return { packageName, productId, mode, serviceAccountFile, pushAudience, pushEmail, subscription }
}

function record(value: unknown, failure = malformed): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw failure()
  return value as Record<string, unknown>
}

async function json(response: Response, limit = 65536) {
  if (!response.ok || !response.body) {
    void response.body?.cancel().catch(() => {})
    throw unavailable()
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > limit) throw unavailable()
      chunks.push(value)
    }
    return record(JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks, length))), unavailable)
  } catch {
    void reader.cancel().catch(() => {})
    throw unavailable()
  } finally { reader.releaseLock() }
}

function signingKey(content: string) {
  const credential = record(JSON.parse(content), unavailable)
  const { client_email: email, private_key_id: kid, private_key: pem } = credential
  if (credential.type !== 'service_account' || typeof email !== 'string' || !emailPattern.test(email)
    || typeof kid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(kid) || typeof pem !== 'string') throw unavailable()
  const key = createPrivateKey(pem)
  if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) throw unavailable()
  return { email, kid, key }
}

// Only the fixed Google token endpoint may receive the assertion. Never follow
// URLs from a credential file. Reload it on refresh to pick up key rotations.
async function exchange(file: string, send: typeof fetch) {
  try {
    const { email, kid, key } = signingKey(await readFile(file, 'utf8'))
    const iat = Math.floor(Date.now() / 1000)
    const assertion = await new SignJWT({ scope }).setProtectedHeader({ alg: 'RS256', typ: 'JWT', kid })
      .setIssuedAt(iat).setExpirationTime(iat + 600).setIssuer(email).setAudience(oauth).sign(key)
    const response = await send(oauth, {
      method: 'POST', signal: AbortSignal.timeout(6500), redirect: 'error', cache: 'no-store',
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
    })
    const { access_token: token, expires_in: seconds, token_type: type } = await json(response)
    if (type !== 'Bearer' || typeof token !== 'string' || !accessTokenPattern.test(token)
      || typeof seconds !== 'number' || !Number.isSafeInteger(seconds) || seconds <= 60) throw unavailable()
    return { token, refreshAt: (iat + Math.min(seconds, 3600) - 60) * 1000 }
  } catch { throw unavailable() }
}

function millis(value: unknown, failure: () => GiftsError) {
  if (typeof value === 'string' && /^\d{1,16}$/.test(value)) value = Number(value)
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > Date.now() + 60000) throw failure()
  return value
}

function parseNotification(body: unknown, config: PlayProviderConfig): PlayNotification {
  const { subscription, message } = record(body)
  if (subscription !== config.subscription) throw unauthorized()
  const { data, messageId, message_id: alternate } = record(message)
  if (typeof messageId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(messageId)
    || alternate !== undefined && alternate !== messageId || typeof data !== 'string' || data.length > 32768
    || !/^[a-zA-Z0-9+/]+={0,2}$/.test(data)) throw malformed()
  let event
  try {
    const bytes = Buffer.from(data, 'base64')
    if (bytes.toString('base64').replace(/=+$/, '') !== data.replace(/=+$/, '')) throw malformed()
    event = record(JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(bytes)))
  } catch { throw malformed() }
  if (event.packageName !== config.packageName || event.version !== '1.0') throw malformed()
  const common = { subscription, messageId, eventTimeMs: millis(event.eventTimeMillis, malformed) }
  const fields = Object.keys(event).filter(name => name.endsWith('Notification'))
  if (fields.length !== 1) throw malformed()
  const payload = record(event[fields[0]])
  const { purchaseToken, orderId, pendingRefundToken } = payload
  switch (fields[0]) {
    case 'testNotification':
      if (payload.version !== '1.0') throw malformed()
      return { ...common, kind: 'test' }
    case 'subscriptionNotification':
      return { ...common, kind: 'ignored' }
    case 'oneTimeProductNotification':
      if (typeof payload.sku !== 'string' || !validPurchaseToken(purchaseToken)
        || payload.notificationType !== 1 && payload.notificationType !== 2) throw malformed()
      if (payload.sku !== config.productId) return { ...common, kind: 'ignored' }
      return { ...common, kind: payload.notificationType === 1 ? 'purchased' : 'canceled', purchaseToken }
    case 'voidedPurchaseNotification':
      if (payload.productType === 1) return { ...common, kind: 'ignored' }
      if (payload.productType !== 2 || payload.refundType !== 1 && payload.refundType !== 2
        || !validPurchaseToken(purchaseToken) || typeof orderId !== 'string' || !orderPattern.test(orderId)) throw malformed()
      return { ...common, kind: payload.refundType === 1 ? 'voided' : 'partial', purchaseToken, storeOrderId: orderId }
    case 'pendingRefundReviewNotification':
      if (typeof orderId !== 'string' || !orderPattern.test(orderId) || !validPurchaseToken(pendingRefundToken)) throw malformed()
      return { ...common, kind: 'refund_review', storeOrderId: orderId, pendingRefundToken }
    default:
      throw malformed()
  }
}

function validPageToken(value: unknown): value is string {
  return typeof value === 'string' && /^[\x21-\x7e]{1,4096}$/.test(value)
}

function voidedItem(value: unknown): PlayVoided {
  // The REST schema uses numbers, the Voided Purchases API examples also
  // include decimal strings. Never coerce an omitted reason to "other".
  const item = record(value, invalidEvidence)
  const { purchaseToken, orderId, voidedTimeMillis, voidedQuantity: quantity } = item
  const integer = (v: unknown) => typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v
  const reason = integer(item.voidedReason), source = integer(item.voidedSource)
  if (!validPurchaseToken(purchaseToken) || typeof orderId !== 'string' || !orderPattern.test(orderId)
    || typeof reason !== 'number' || !Number.isSafeInteger(reason) || reason < 0
    || typeof source !== 'number' || !Number.isSafeInteger(source) || source < 0
    || quantity !== undefined && (typeof quantity !== 'number' || !Number.isSafeInteger(quantity) || quantity < 1)) throw invalidEvidence()
  return { purchaseToken, storeOrderId: orderId, voidedAt: millis(voidedTimeMillis, invalidEvidence), reason, source, quantity }
}

export function createPlayProvider(config: PlayProviderConfig, transport: typeof fetch = fetch): PlayProvider {
  const root = publisher + encodeURIComponent(config.packageName)
  let cached: Awaited<ReturnType<typeof exchange>> | undefined
  let refreshing: ReturnType<typeof exchange> | undefined
  async function bearer() {
    if (cached && cached.refreshAt > Date.now()) return cached.token
    refreshing ??= exchange(config.serviceAccountFile, transport)
      .then(value => cached = value).finally(() => { refreshing = undefined })
    return (await refreshing).token
  }
  const publisherFetch: typeof fetch = async (url, options) => {
    try {
      const response = await transport(url, options)
      if (response.status === 401 && cached && new Headers(options?.headers).get('Authorization') === 'Bearer ' + cached.token)
        cached = undefined
      return response
    } catch { throw unavailable() }
  }
  async function request(path: string, method: 'GET' | 'POST') {
    const token = await bearer()
    const response = await publisherFetch(root + path, {
      method, headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
      signal: AbortSignal.timeout(8000), redirect: 'error', cache: 'no-store',
    })
    if (!response.ok || method === 'POST') void response.body?.cancel().catch(() => {})
    if (response.status === 404) throw new GiftsError(404, 'GOOGLE_PLAY_EVIDENCE_NOT_FOUND')
    // An accepted or partially delivered response is not a durable consume.
    // A later inspection determines the outcome of an ambiguous write.
    if (response.status !== 200 && !(method === 'POST' && response.status === 204)) throw unavailable()
    return response
  }
  const keys = createRemoteJWKSet(jwks, {
    timeoutDuration: 5000, cacheMaxAge: 600000, cooldownDuration: 30000,
    [customFetch]: async (url, opts) => {
      try {
        const result = await json(await transport(url, { ...opts, redirect: 'error', cache: 'no-store' }))
        return Response.json(result)
      } catch { throw unavailable() }
    },
  })
  return {
    async inspect(purchaseToken) {
      if (!validPurchaseToken(purchaseToken)) throw invalid()
      return inspectPlayEvidence(config, await bearer(), purchaseToken, publisherFetch)
    },
    // Never blindly replay a timed-out write. The job owner re-inspects first.
    async consume(purchaseToken) {
      if (!validPurchaseToken(purchaseToken)) throw invalid()
      await request('/purchases/products/' + encodeURIComponent(config.productId)
        + '/tokens/' + encodeURIComponent(purchaseToken) + ':consume', 'POST')
    },
    async refund(storeOrderId) {
      if (typeof storeOrderId !== 'string' || !orderPattern.test(storeOrderId)) throw invalid()
      await request('/orders/' + encodeURIComponent(storeOrderId) + ':refund?revoke=true', 'POST')
    },
    async voided(startMs, endMs, pageToken) {
      if (!Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs) || startMs < 0 || startMs >= endMs
        || endMs > Date.now() + 60000 || pageToken !== undefined && !validPageToken(pageToken)) throw invalid()
      // Wire parameters as used by the Publisher API sample and client SDK.
      const query = new URLSearchParams({ maxResults: '100', type: '0', includeQuantityBasedPartialRefund: 'true' })
      if (pageToken) query.set('token', pageToken)
      else {
        query.set('startTime', String(startMs))
        query.set('endTime', String(endMs))
      }
      const page = await json(await request('/purchases/voidedpurchases?' + query, 'GET'), 1024 * 1024)
      const entries = page.voidedPurchases ?? []
      if (!Array.isArray(entries)) throw invalidEvidence()
      const next = page.tokenPagination === undefined ? undefined : record(page.tokenPagination, invalidEvidence).nextPageToken
      if (next != null && (!validPageToken(next) || next === pageToken)) throw invalidEvidence()
      return { items: entries.map(voidedItem), nextPageToken: next ?? undefined }
    },
    async notification(authorization, body) {
      if (typeof authorization !== 'string' || authorization.length > 8192
        || !/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/i.test(authorization)) throw unauthorized()
      const token = authorization.slice(7)
      try {
        const header = decodeProtectedHeader(token)
        if (header.alg !== 'RS256' || !header.kid || header.jku || header.jwk || header.x5u) throw unauthorized()
        const { payload } = await jwtVerify(token, keys, {
          algorithms: ['RS256'], issuer: ['accounts.google.com', 'https://accounts.google.com'],
          audience: config.pushAudience, requiredClaims: ['exp', 'iat', 'sub'], maxTokenAge: 3600, clockTolerance: 15,
        })
        if (payload.aud !== config.pushAudience || payload.email !== config.pushEmail || payload.email_verified !== true
          || typeof payload.sub !== 'string' || !payload.sub) throw unauthorized()
      } catch (error) {
        if (error instanceof GiftsError && error.status === 503) throw error
        throw unauthorized()
      }
      return parseNotification(body, config)
    },
  }
}
