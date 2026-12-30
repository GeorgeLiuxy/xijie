import { createPrivateKey, sign, type KeyObject } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { connect, sensitiveHeaders, type ClientHttp2Session } from 'node:http2'
import { isAbsolute } from 'node:path'
import type { PushSender } from './fcm.js'

type AppleReply = { status: number; reason?: string }
type Transport = (endpoint: string, headers: Record<string, string>, body: string, signal: AbortSignal) => Promise<AppleReply>
const id = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i
// APNs device tokens have a variable length. The iOS bridge sends lower-case hex.
export const isApnsToken = (token: string) => /^(?:[0-9a-f]{2}){1,1024}$/.test(token)
export type ApnsSender = PushSender & { close(): void }

function sessionPool() {
  let session: ClientHttp2Session | undefined
  function release(connection: ClientHttp2Session) {
    if (session === connection) session = undefined
  }
  const deliver: Transport = async (endpoint, headers, body, signal) => {
    signal.throwIfAborted()
    if (!session || session.closed || session.destroyed) {
      const connection = connect(endpoint)
      session = connection
      connection.on('error', () => { release(connection); connection.destroy() })
      connection.once('close', () => release(connection))
      connection.once('goaway', () => { release(connection); connection.close() })
      connection.setTimeout(90_000, () => { release(connection); connection.close() })
      connection.unref()
    }
    const stream = session.request({
      ...headers, [sensitiveHeaders]: ['authorization', ':path', 'apns-id'],
    }, { signal })
    let status = 0
    stream.on('response', h => { status = Number(h[':status']) })
    stream.end(body)
    let raw = ''
    for await (const piece of stream) {
      if (raw.length + piece.length > 4096) throw Error('Unexpected APNs response')
      raw += piece.toString('utf8')
    }
    if (!status || !stream.readableEnded || stream.rstCode) throw Error('Incomplete APNs response')
    const reason = raw ? JSON.parse(raw)?.reason : undefined
    return { status, reason }
  }
  return { deliver, close() { session?.destroy(); session = undefined } }
}

const part = (data: object) => Buffer.from(JSON.stringify(data)).toString('base64url')

// Only the worker reads the APNs credential. Neither a device nor the public
// API may choose a topic, endpoint, signing key or notification message.
export async function createApnsSender(
  env: NodeJS.ProcessEnv = process.env, transport?: Transport,
): Promise<ApnsSender | undefined> {
  if (env.APNS_ENABLED === undefined || env.APNS_ENABLED === 'false') return
  const {APNS_TEAM_ID:team, APNS_KEY_ID:kid, APNS_KEY_FILE:file, APNS_ENVIRONMENT:mode} = env
  let key: KeyObject
  try {
    if (env.APNS_ENABLED !== 'true' || !file || !isAbsolute(file) ||
        (mode !== 'sandbox' && mode !== 'production') ||
        !kid || !/^[A-Z0-9]{10}$/.test(kid) || !team || !/^[A-Z0-9]{10}$/.test(team)) throw Error()
    const pem = await readFile(file)
    if (pem.length > 16384) throw Error()
    key = createPrivateKey(pem)
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw Error()
  } catch { throw Error('Invalid APNs configuration') }
  const endpoint = mode === 'production' ? 'https://api.push.apple.com' : 'https://api.sandbox.push.apple.com'
  const pool = sessionPool(), deliver = transport ?? pool.deliver
  let provider: { value: string; at: number } | undefined
  function authorize() {
    const now = Math.floor(Date.now() / 1000)
    if (!provider || now < provider.at || now - provider.at >= 45 * 60) {
      const input = part({ alg: 'ES256', kid }) + '.' + part({ iss: team, iat: now })
      const signature = sign('sha256', Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' })
      provider = { at: now, value: 'bearer ' + input + '.' + signature.toString('base64url') }
    }
    return provider
  }
  const send: PushSender = async ({token, bindingId, deliveryId}, signal) => {
    if (!isApnsToken(token) || !id.test(bindingId) || !id.test(deliveryId)) return 'failed'
    if (signal?.aborted) return 'retry'
    const deadline = AbortSignal.timeout(8500)
    const auth = authorize()
    try {
      const {status, reason} = await deliver(endpoint, {
        ':method': 'POST', ':path': '/3/device/' + token, authorization: auth.value,
        'apns-topic': 'app.elysium.xijie', 'apns-push-type': 'alert',
        'apns-priority': '10', 'apns-expiration': '0', 'apns-id': deliveryId,
        'apns-collapse-id': deliveryId, 'content-type': 'application/json',
      }, JSON.stringify({
        aps: { alert: { 'loc-key': 'CHAT_REPLY' }, sound: 'default' },
        bindingId, deliveryId,
      }), signal ? AbortSignal.any([signal,deadline]) : deadline)
      if (status === 200) return 'sent'
      if (status === 410 && (reason === 'Unregistered' || reason === 'ExpiredToken')) return 'revoked'
      if (status === 403 && reason === 'ExpiredProviderToken') {
        if (provider === auth) provider = undefined
        return 'retry'
      }
      // Do not delete bindings for topic, credentials or environment errors.
      if (status >= 500) return 'defer'
      return status === 408 || status === 429 ? 'retry' : 'failed'
    } catch { return 'retry' }
  }
  return Object.assign(send, {close: pool.close})
}
