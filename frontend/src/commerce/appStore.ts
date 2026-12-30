import type { PlayPayments, PlayState } from './playPayments'
import type { StorePrice } from './playCatalog'
import type { OrderServiceContext } from './serviceOrders'

type StoreBridge = {
  isNativePlatform?(): boolean
  getPlatform?(): string
  isPluginAvailable?(name: string): boolean
  nativePromise(plugin: string, method: string, data: Record<string, string | number>): Promise<unknown>
}
type Reply = { status?: string; orderId?: string; price?: string; amount?: number; changed?: boolean }
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i

export function appleStore(bridge?: StoreBridge) {
  try {
    const cap = bridge ?? (window as Window & { Capacitor?: StoreBridge }).Capacitor
    if (cap?.isNativePlatform?.() && cap.getPlatform?.() === 'ios' &&
      cap.isPluginAvailable?.('PostageStore') && typeof cap.nativePromise === 'function') return cap
  } catch { /* A missing native store never enables hosted payments. */ }
}

function request(store: StoreBridge, context: OrderServiceContext, method: string, fields = {}) {
  const {accountId, sessionId} = context
  return store.nativePromise('PostageStore', method, {accountId, sessionId, ...fields}) as Promise<Reply>
}

export async function appleOffer(context: OrderServiceContext, signal: AbortSignal, store = appleStore()): Promise<StorePrice | null> {
  if (!store || signal.aborted) return null
  const offer = await request(store, context, 'offer')
  if (signal.aborted || offer?.status === 'unavailable') return null
  const {price, amount} = offer ?? {}
  if (offer.status !== 'ready' || typeof price !== 'string' || !price.trim() || price.length > 80
    || /[\u0000-\u001f\u007f]/.test(price) || !amount || !Number.isSafeInteger(amount) || amount < 1 || amount > 99999999) {
    throw Error('Invalid App Store offer')
  }
  return {formattedPrice: price, currency: 'SGD', units: 40, priceMicros: String(amount * 10000)}
}

export async function appleRefund(context: OrderServiceContext, orderId: string, store = appleStore()) {
  if (!store || !uuid.test(orderId)) throw Error('App Store unavailable')
  const reply = await request(store, context, 'refund', {orderId})
  if (reply?.status === 'cancelled') return false
  if (reply?.status !== 'requested') throw Error('Refund request unavailable')
  return true
}

// The native layer owns StoreKit receipts and finishes only after settlement.
// The shared checkout observes the same progress states as on Android.
export function createApplePayments(context: OrderServiceContext, store: StoreBridge, changed: () => void): PlayPayments {
  let state: PlayState = {phase: 'idle', busy: false}
  const listeners = new Set<() => void>()
  let active = false, erased = false, generation = 0, queued = false, lastOrder = ''
  function publish(phase: PlayState['phase'], busy = false, orderId?: string) {
    state = {phase, busy, ...(orderId ? {orderId} : {})}
    listeners.forEach(listener => listener())
  }
  function dispose() {
    active = false
    generation++
    queued = false
    state = {phase: 'idle', busy: false}
  }
  async function execute(price?: StorePrice, explicit = false, signal?: AbortSignal) {
    if (!active || signal?.aborted) return
    if (state.busy) { if (!price) queued = true; return }
    const start = generation
    const launchId = price ? crypto.randomUUID() : ''
    const cancel = () => { if (launchId) void request(store, context, 'cancel', {launchId}).catch(() => {}) }
    const previous = state
    const amount = Number(price?.priceMicros) / 10000
    if (price && (!['idle','clear','refunded','cancelled'].includes(previous.phase) || price.units !== 40
      || price.currency !== 'SGD' || !Number.isSafeInteger(amount) || amount < 1 || amount > 99999999)) return
    publish(price ? 'opening' : previous.phase, true, previous.orderId)
    const live = () => active && start === generation
    try {
      signal?.addEventListener('abort', cancel, {once:true})
      const reply = await request(store, context, price ? 'buy' : 'sync', price ? {amount, launchId} : {})
      if (!live()) return
      if (reply?.changed === true) changed()
      switch (reply?.status) {
        case 'credited': {
          if (!reply.orderId || !uuid.test(reply.orderId)) throw Error('Missing order')
          if (lastOrder !== reply.orderId) {
            lastOrder = reply.orderId
            changed()
            publish('consumed', false, reply.orderId)
          } else publish(previous.phase, false, previous.orderId)
          break
        }
        case 'refunded': changed(); publish('refunded'); break
        case 'review': publish('review'); break
        case 'other': publish('mismatch'); break
        case 'cancelled': publish('idle'); break
        case 'pending': publish('pending'); break
        case 'priceChanged': publish('changed'); break
        case 'busy':
        case 'retry': publish('retry'); break
        case 'idle':
          if (price) throw Error('Missing result')
          if (previous.phase === 'consumed' || previous.phase === 'pending') publish(previous.phase, false, previous.orderId)
          else publish(explicit ? 'clear' : 'idle')
          break
        default: throw Error('Invalid App Store response')
      }
    } catch {
      if (live()) publish(price || previous.phase === 'retry' || previous.phase === 'pending' ? 'retry'
        : explicit ? 'unavailable' : previous.phase, false, previous.orderId)
    } finally {
      signal?.removeEventListener('abort', cancel)
      if (live() && queued) { queued = false; void execute() }
    }
  }
  return {
    snapshot: () => state,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    activate() { if (!erased) active = true },
    erase() { erased = true; dispose(); lastOrder = ''; publish('unavailable') },
    dispose,
    dismissCredit(orderId) {
      if (active && !state.busy && state.phase === 'consumed' && orderId === state.orderId) publish('idle')
    },
    buy: (price, signal) => execute(price, false, signal),
    sync: (explicit = false) => execute(undefined, explicit),
    poll: () => execute(),
  }
}
