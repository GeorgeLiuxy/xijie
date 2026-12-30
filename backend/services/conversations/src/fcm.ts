import { createPrivateKey, sign, type KeyObject } from 'node:crypto'
import fs from 'node:fs/promises'
import { isAbsolute } from 'node:path'

type Outcome = 'sent' | 'revoked' | 'retry' | 'defer' | 'failed'
export type PushSender = (
  input: { token: string; bindingId: string; deliveryId: string }, signal?: AbortSignal,
) => Promise<Outcome>

const oauth = 'https://oauth2.googleapis.com/token'
const scope = 'https://www.googleapis.com/auth/firebase.messaging'
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i
const temporary = (status: number) => status === 408 || status === 429 || status >= 500
const segment = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
type Access = { value: string; issued: number; refreshAt: number }

// Only the push worker calls this factory. Never take an HTTP endpoint from
// environment overrides or from the service account's token_uri field.
export async function createFcmSender(env: NodeJS.ProcessEnv = process.env): Promise<PushSender | undefined> {
  if (env.FCM_ENABLED === undefined || env.FCM_ENABLED === 'false') return
  let key: KeyObject, project: string, email: string, kid: string
  try {
    const file = env.FCM_SERVICE_ACCOUNT_FILE
    if (env.FCM_ENABLED !== 'true' || !file || !isAbsolute(file)) throw new Error()
    const raw = await fs.readFile(file, 'utf8')
    if (raw.length > 65536) throw new Error()
    const account = JSON.parse(raw)
    if (account?.type !== 'service_account' ||
      typeof account.project_id !== 'string' || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(account.project_id) ||
      typeof account.client_email !== 'string' || !/^[a-z0-9._-]{1,128}@[a-z0-9.-]{1,128}\.gserviceaccount\.com$/i.test(account.client_email) ||
      typeof account.private_key_id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(account.private_key_id) ||
      typeof account.private_key !== 'string') throw new Error()
    key = createPrivateKey({ key: account.private_key, format: 'pem' })
    if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) throw new Error()
    project = account.project_id
    email = account.client_email
    kid = account.private_key_id
  } catch { throw new Error('Invalid FCM configuration') }

  const endpoint = 'https://fcm.googleapis.com/v1/projects/' + project + '/messages:send'
  let cached: Access | undefined
  async function exchange(signal: AbortSignal): Promise<Access | 'retry' | 'failed'> {
    const issued = Date.now(), iat = Math.floor(issued / 1000)
    const unsigned = segment({ alg: 'RS256', typ: 'JWT', kid }) + '.' +
      segment({ iss: email, scope, aud: oauth, iat, exp: iat + 300 })
    const assertion = unsigned + '.' + sign('RSA-SHA256', Buffer.from(unsigned), key).toString('base64url')
    const response = await fetch(oauth, {
      method: 'POST', redirect: 'error', cache: 'no-store', signal,
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
    })
    if (!response.ok) {
      await response.body?.cancel()
      return temporary(response.status) ? 'retry' : 'failed'
    }
    const grant = await response.json()
    if (typeof grant?.access_token !== 'string' || grant.access_token.length > 8192 || !/^[a-zA-Z0-9._~+\/-]+=*$/.test(grant.access_token) ||
      typeof grant.token_type !== 'string' || grant.token_type.toLowerCase() !== 'bearer' ||
      !Number.isSafeInteger(grant.expires_in) || grant.expires_in <= 0) return 'failed'
    signal.throwIfAborted()
    return cached = { value: grant.access_token, issued, refreshAt: issued + (Math.min(grant.expires_in, 3600) - 60) * 1000 }
  }

  // Concurrent deliveries share one exchange. An aborted lease stops waiting
  // immediately without canceling the exchange for any remaining callers.
  let pending: { controller: AbortController; task: ReturnType<typeof exchange>; callers: number } | undefined
  async function authorize(signal: AbortSignal) {
    const now = Date.now()
    if (cached && now >= cached.issued && now < cached.refreshAt) return cached
    if (!pending) {
      const controller = new AbortController()
      pending = { controller, task: exchange(controller.signal), callers: 0 }
    }
    const flight = pending
    flight.callers++
    let stop!: () => void
    const aborted = new Promise<'retry'>(resolve => { stop = () => resolve('retry') })
    signal.addEventListener('abort', stop, { once: true })
    try { return await Promise.race([flight.task, aborted]) }
    finally {
      signal.removeEventListener('abort', stop)
      if (--flight.callers === 0) { pending = undefined; flight.controller.abort() }
    }
  }

  return async ({ token, bindingId, deliveryId }, external) => {
    if (typeof token !== 'string' || !/^[!-~]{1,4096}$/.test(token) || typeof bindingId !== 'string' ||
      !uuid.test(bindingId) || typeof deliveryId !== 'string' || !uuid.test(deliveryId)) return 'failed'
    const deadline = AbortSignal.timeout(15_000)
    const signal = external ? AbortSignal.any([deadline, external]) : deadline
    const body = JSON.stringify({ message: {
      token, data: { bindingId, deliveryId }, android: { priority: 'HIGH', ttl: '60s' },
    } })
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        signal.throwIfAborted()
        const access = await authorize(signal)
        if (typeof access === 'string') return access
        signal.throwIfAborted()
        const response = await fetch(endpoint, {
          method: 'POST', signal, redirect: 'error', cache: 'no-store', body,
          headers: { Authorization: 'Bearer ' + access.value, 'Content-Type': 'application/json' },
        })
        if (response.status === 401) {
          if (cached === access) cached = undefined
          await response.body?.cancel()
          continue
        }
        if (response.ok) {
          const message = await response.json()
          return typeof message?.name === 'string' && /^projects\/[^/]+\/messages\/[^/]+$/.test(message.name) ? 'sent' : 'failed'
        }
        if (response.status === 404) {
          const details = (await response.json().catch(() => null))?.error?.details
          if (Array.isArray(details) && details.some(detail =>
            detail?.['@type'] === 'type.googleapis.com/google.firebase.fcm.v1.FcmError' && detail.errorCode === 'UNREGISTERED')) return 'revoked'
        } else await response.body?.cancel()
        return temporary(response.status) ? 'retry' : 'failed'
      }
      return 'failed'
    } catch { return 'retry' } // Never surface a token, response body or transport exception.
  }
}
