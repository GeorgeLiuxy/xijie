import { checkoutDeadline, OrderServiceError, type OrderServiceContext } from './serviceOrders'
import type { Store, StorePrice } from './playCatalog'

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i
const token = /^[A-Za-z0-9._~:+/=-]{1,4096}$/
const binding = /^[A-Za-z0-9_-]{22,64}$/
const statuses = ['created', 'verifying', 'pending', 'credited', 'consumed', 'cancelled', 'refunded', 'review'] as const
type Status = typeof statuses[number]
type Ref = { intentId?: string; purchaseId?: string }
type Progress = Ref & { status: Status; reviewResolved?: boolean; orderId?: string; productId?: string; obfuscatedAccountId?: string; currency?: string; amount?: number }
type Phase = Exclude<Status, 'created'> | 'idle' | 'clear' | 'opening' | 'retry' | 'unavailable' | 'limited' | 'changed' | 'mismatch'
export type PlayState = { phase: Phase; orderId?: string; purchaseId?: string; busy: boolean; retryAt?: number }
const product = { productId: 'postage_40' }
const invalid = () => new OrderServiceError(502, 'INVALID_RESPONSE')
const validId = (v: unknown): v is string => typeof v === 'string' && uuid.test(v)

function readProgress(raw: unknown, request: Ref): Progress {
  const item = raw as Progress
  if (!item || !statuses.includes(item.status)
    || item.intentId != null && !validId(item.intentId) || item.purchaseId != null && !validId(item.purchaseId)
    || item.orderId != null && !validId(item.orderId)
    || item.reviewResolved !== undefined && (typeof item.reviewResolved !== 'boolean'
      || item.reviewResolved && (item.status !== 'review' || !validId(item.purchaseId)))
    || request.intentId && item.intentId !== request.intentId || request.purchaseId && item.purchaseId !== request.purchaseId
    || item.status === 'created' && (item.orderId != null || item.purchaseId != null)
    || item.status !== 'created' && !validId(item.purchaseId)
    || ['credited', 'consumed'].includes(item.status) && !validId(item.orderId)) throw invalid()
  return item
}

function receipts(raw: unknown): string[] {
  const rows = (raw as { purchases?: unknown[] })?.purchases
  if (!Array.isArray(rows) || rows.length > 50) throw invalid()
  return [...new Set(rows.map(row => {
    const value = (row as { purchaseToken?: string })?.purchaseToken
    if (typeof value !== 'string' || !token.test(value) || value === '.' || value === '..') throw invalid()
    return value
  }))]
}

// A retry of the exact same receipt request has the same opaque UUID. The
// payment service separately deduplicates tokens across sessions and devices.
async function receiptKey(account: string, value: string, intentId?: string) {
  const data = new TextEncoder().encode(['play/v1', account, intentId ?? '', value].join('\0'))
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data), 0, 16)
  hash[6] = (hash[6] & 15) | 128
  hash[8] = (hash[8] & 63) | 128
  const hex = Array.from(hash, n => n.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

export function createPlayPayments(context: OrderServiceContext, store: Store, onChanged: () => void,
                                   storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>) {
  if (!validId(context.accountId) || !validId(context.sessionId) || !store.nativePromise) throw invalid()
  const key = 'xijie.play.progress.v1.' + context.accountId
  const erasedKey = 'xijie.private-drafts-erased.' + context.accountId
  let state: PlayState = { phase: 'idle', busy: false }
  let epoch = 0, active = false, locked = false, queued = false
  let ref: Ref = {}, intentKey: string | undefined
  let lastCredit = '', verifiedPurchase: string | undefined
  let purchaseRetryAt = 0
  const listeners = new Set<() => void>()
  const requests = new Set<AbortController>()
  function emit(phase: Phase, orderId?: string, retryAt?: number) {
    if (purchaseRetryAt > Date.now() && ['idle','clear','limited','consumed','cancelled','refunded'].includes(phase)) {
      if (phase === 'idle' || phase === 'clear') phase = 'limited'
      retryAt = purchaseRetryAt
    }
    // Only an account-scoped response from this session can supply the
    // support reference. Persisted progress is only a lookup hint.
    const show = !orderId && verifiedPurchase && verifiedPurchase === ref.purchaseId &&
      ['pending','review','verifying','retry'].includes(phase)
    state = { phase, busy: locked, ...(orderId ? { orderId } : {}), ...(show ? { purchaseId: verifiedPurchase } : {}), ...(retryAt ? { retryAt } : {}) }
    listeners.forEach(listener => listener())
  }
  // Only public progress identifiers are retained. Neither tokens nor account
  // bindings are placed in browser storage, history, React state or events.
  function remember(next: Ref) {
    ref = { purchaseId: next.purchaseId ?? undefined, intentId: next.intentId ?? undefined }
    try {
      const target = storage ?? localStorage
      if (ref.intentId || ref.purchaseId) target.setItem(key, JSON.stringify(ref))
      else target.removeItem(key)
    } catch { /* Play's unconsumed queue and server orders remain authoritative. */ }
  }
  function dispose() {
    active = false; epoch++; locked = false; queued = false
    verifiedPurchase = undefined
    state = {phase:'idle',busy:false}
    requests.forEach(controller => controller.abort())
    requests.clear()
  }
  function erase() {
    dispose()
    remember({})
    intentKey = undefined
    lastCredit = ''
    emit('unavailable')
  }
  function erased() {
    try { return (storage ?? localStorage).getItem(erasedKey) === '1' }
    catch { return false }
  }
  async function execute(price?: StorePrice, explicit = false, launchSignal?: AbortSignal, poll = false) {
    if (!active) return
    if (erased()) return erase()
    if (locked) { if (!price) queued = true; return }
    if (price && (purchaseRetryAt > Date.now() || !price.priceMicros || !/^[1-9]\d{0,15}$/.test(price.priceMicros)
      || price.currency !== 'SGD' || price.units !== 40 || ['review','pending','credited','verifying','mismatch','retry'].includes(state.phase))) return
    const owner = epoch
    const check = () => {
      // An erasure in a different WebView can beat the storage event.
      if (active && epoch === owner && erased()) erase()
      if (!active || epoch !== owner) throw new DOMException('Canceled', 'AbortError')
    }
    locked = true
    // A background check locks the same purchase button as an explicit one.
    emit(price ? 'opening' : state.phase, state.orderId)
    async function request(path: string, body?: object, id?: string) {
      check()
      const controller = new AbortController()
      const stop = checkoutDeadline(controller)
      requests.add(controller)
      try {
        const response = await fetch('/v1/play/' + path, {
          method: body ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', signal: controller.signal,
          headers: { 'X-Xijie-Expected-Session': context.sessionId,
            ...(body ? { 'Content-Type': 'application/json', 'Idempotency-Key': id! } : {}) },
          ...(body ? { body: JSON.stringify(body) } : {}),
        })
        check()
        const result = await response.json().catch(() => null)
        check()
        if (!response.ok) {
          if (response.status === 401) context.onUnauthorized()
          throw OrderServiceError.fromResponse(response, result?.error?.code)
        }
        return result?.data
      } finally { stop(); requests.delete(controller) }
    }
    function apply(result: Progress) {
      check()
      const { status, orderId } = result
      if (status === 'created') { emit('verifying'); return }
      remember(['cancelled','refunded','consumed'].includes(status) ? {} : result)
      verifiedPurchase = result.purchaseId
      emit(status, orderId)
      if (orderId && ['credited','consumed','refunded'].includes(status)) {
        const change = orderId + (status === 'refunded' ? '/refund' : '/credited')
        if (change !== lastCredit) { lastCredit = change; onChanged() }
      }
    }
    async function submit(value: string, intentId?: string) {
      check()
      verifiedPurchase = undefined
      emit('verifying')
      const id = await receiptKey(context.accountId, value, intentId)
      const result = readProgress(await request('purchases', { purchaseToken: value, ...(intentId ? { intentId } : {}) }, id), {})
      if (!result.purchaseId || result.status === 'created') throw invalid()
      if (intentId && result.intentId && result.intentId !== intentId) throw invalid()
      apply(result)
    }
    let found = false
    let confirmed = false, unresolvedLaunch = false
    let reviewed: Progress | undefined
    let preparing = false, launchRequested = false
    try {
      // Always re-query before charging. A dropped callback can leave a paid
      // item in Play even if the previous WebView never saved an intent ID.
      if (ref.purchaseId || ref.intentId) {
        const target = ref.purchaseId ? { purchaseId: ref.purchaseId } : { intentId: ref.intentId }
        const path = ref.purchaseId ? 'purchases/' + ref.purchaseId : 'intents/' + ref.intentId
        try {
          const progress = readProgress(await request(path), target)
          if (progress.reviewResolved) reviewed = progress
          else {
            // The intent is persisted immediately before launch. A missing callback
            // and a still-created server intent are not proof of cancellation.
            unresolvedLaunch = progress.status === 'created'
            apply(progress)
            confirmed = ['credited', 'consumed', 'refunded', 'cancelled'].includes(progress.status)
            // Regular polling only needs the accepted server receipt. On app
            // resume or reconnect, also check Play for updates or missing items.
            if (progress.status !== 'created' && (price || poll || progress.status === 'review')) return
          }
        } catch (error) {
          if (error instanceof OrderServiceError && error.status === 404) remember({})
          else throw error
        }
      }
      check()
      const owned = await store.nativePromise!('PlayCatalog', 'owned', product)
      const existing = receipts(owned)
      check()
      if (existing.length) {
        found = true
        for (const value of existing) await submit(value)
        return
      }
      if (unresolvedLaunch) { emit('retry'); return }
      // A resolved case can be a partial refund. Clear only after Play also
      // reports no outstanding receipts. A new purchase needs a fresh tap.
      if (reviewed) {
        remember({})
        emit(explicit ? 'clear' : 'idle', reviewed.orderId)
        if (reviewed.orderId) onChanged()
        return
      }
      if (!price || launchSignal?.aborted) {
        if (price) emit('idle')
        else if (!ref.purchaseId && !ref.intentId && ['retry', 'mismatch', 'unavailable', 'limited', 'changed', 'idle', 'clear'].includes(state.phase)) {
          emit(explicit ? 'clear' : 'idle')
        }
        return
      }
      intentKey ??= crypto.randomUUID()
      let intent: Progress
      try {
        intent = readProgress(await request('intents', { skuId: 'postage-40', version: 1 }, intentKey), {})
      } catch (error) {
        check()
        // This particular request can be declined before opening Play. A
        // receipt submission failure must keep its recovery reference instead.
        if (error instanceof OrderServiceError && error.checkoutLimited) {
          purchaseRetryAt = error.retryAt ?? 0
          emit('limited')
          return
        }
        throw error
      }
      check()
      if (!intent.intentId || intent.productId !== product.productId || typeof intent.obfuscatedAccountId !== 'string'
        || !binding.test(intent.obfuscatedAccountId)) throw invalid()
      intentKey = undefined
      if (intent.status !== 'created') { apply(intent); return }
      if (intent.currency !== 'SGD' || !Number.isSafeInteger(intent.amount) || String(Number(intent.amount) * 10_000) !== price.priceMicros) {
        remember({}); emit('changed'); return
      }
      const args = { ...product, priceMicros: price.priceMicros, obfuscatedAccountId: intent.obfuscatedAccountId }
      if (launchSignal?.aborted) { emit('idle'); return }
      // Older bridges perform the price check inside buy. New bridges prepare
      // without opening Play, allowing a closed sheet or a retired session to
      // stop here. Never fall back to a second buy after a failed preparation.
      let launchId: string | undefined
      if ((owned as { preparePurchase?: boolean }).preparePurchase === true) {
        preparing = true
        const prepared = await store.nativePromise!('PlayCatalog', 'prepare', args) as { launchId?: unknown }
        check()
        if (launchSignal?.aborted) { emit('idle'); return }
        if (!validId(prepared?.launchId)) throw invalid()
        // A revoked server session can still have the same local cookie.
        // Re-read this intent with the expected session before spending the
        // native permit. Never launch if another device already used it.
        const fresh = readProgress(await request('intents/' + intent.intentId), { intentId: intent.intentId })
        check()
        if (launchSignal?.aborted) { emit('idle'); return }
        if (fresh.productId !== intent.productId || fresh.obfuscatedAccountId !== intent.obfuscatedAccountId) throw invalid()
        if (fresh.status !== 'created') { apply(fresh); return }
        if (fresh.purchaseId || fresh.orderId) throw invalid()
        if (fresh.currency !== intent.currency || fresh.amount !== intent.amount) {
          remember({}); emit('changed'); return
        }
        launchId = prepared.launchId
      }
      remember(intent)
      launchRequested = true
      const purchased = receipts(await store.nativePromise!('PlayCatalog', 'buy', launchId ? { ...args, launchId } : args))
      check()
      if (purchased.length !== 1) throw invalid()
      found = true
      await submit(purchased[0], intent.intentId)
    } catch (error) {
      if (!active || epoch !== owner) return
      if (confirmed && !found) return
      const code = (error as { code?: string })?.code
      if (code === 'PLAY_CANCELLED') { remember({}); emit('cancelled') }
      else if (code === 'PLAY_PRICE_CHANGED') { remember({}); emit('changed') }
      else if (code === 'GOOGLE_PLAY_ACCOUNT_MISMATCH') { remember({}); emit('mismatch') }
      else if (code === 'PLAY_OWNED') { emit('retry'); queued = true }
      else if (code === 'PLAY_LAUNCH_UNAVAILABLE') { remember({}); emit('unavailable') }
      else if (!found && !launchRequested && (preparing || (code === 'PLAY_UNAVAILABLE' && !ref.intentId && !ref.purchaseId))) emit('unavailable')
      else if (!found && !launchRequested && !ref.purchaseId && !ref.intentId && (code === 'PURCHASE_UNAVAILABLE' || code === 'GOOGLE_PLAY_UNAVAILABLE')) emit('unavailable')
      else emit('retry', state.orderId, error instanceof OrderServiceError ? error.retryAt : undefined)
    } finally {
      if (active && epoch === owner) {
        locked = false
        emit(state.phase, state.orderId, state.retryAt)
        if (queued) { queued = false; void execute() }
      }
    }
  }
  return {
    snapshot: () => state,
    // Only clear the last completed banner. Pending receipts still need the
    // coordinator's timers, storage and recovery path.
    dismissCredit(orderId: string) {
      if (active && !locked && state.phase === 'consumed' && orderId === state.orderId) emit('idle')
    },
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    activate() {
      if (erased()) return erase()
      active = true
      try {
        const saved = JSON.parse((storage ?? localStorage).getItem(key) ?? '{}')
        ref = { intentId: validId(saved?.intentId) ? saved.intentId : undefined, purchaseId: validId(saved?.purchaseId) ? saved.purchaseId : undefined }
      } catch { ref = {} }
      if (ref.purchaseId || ref.intentId) emit('retry')
    },
    dispose,
    erase,
    buy: (price: StorePrice, launchSignal?: AbortSignal) => execute(price, false, launchSignal),
    sync: (explicit = false) => execute(undefined, explicit),
    poll: () => execute(undefined, false, undefined, true),
  }
}
export type PlayPayments = ReturnType<typeof createPlayPayments>
