import { checkoutDeadline, createOrdersClient, OrderServiceError, validateOrder, type OrderServiceContext, type OrderView } from './serviceOrders'
import { isPlayRelease } from './freePlay'

export type CheckoutProduct = OrderView['productSnapshot']
export type CheckoutQuote = { quoteId: string; productSnapshot: CheckoutProduct; quantity: 1; channel: string; pricingSource: 'server_quote'; price: CheckoutProduct['price']; createdAt: string; expiresAt: string }
type Command = { kind: 'quote' | 'order' | 'attempt' | 'close' | 'refund'; key: string; orderId?: string; body: Record<string, unknown> }
type Journal = { version: 1; accountId: string; purchase?: { product: CheckoutProduct; quote?: CheckoutQuote; orderId?: string }; command?: Command }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const positive = (v: unknown) => Number.isSafeInteger(v) && Number(v) > 0
const instant = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v))
const invalid = () => new OrderServiceError(502, 'INVALID_RESPONSE')
export function validateProduct(p: CheckoutProduct): CheckoutProduct {
  if (!p || typeof p.id !== 'string' || !/^[a-z0-9-]{1,80}$/.test(p.id) || !positive(p.version) || typeof p.name !== 'string' || !p.name.trim() || p.name.length > 500 || /\p{C}/u.test(p.name)
    || !positive(p.units) || p.assetType !== 'postage' || p.assetId !== 'postage' || !positive(p.price?.amount) || !/^[A-Z]{3}$/.test(p.price.currency) || typeof p.channel !== 'string' || !/^[a-z][a-z0-9_-]{0,39}$/.test(p.channel)) throw invalid()
  // Only the public item snapshot belongs in a durable checkout journal.
  return { id: p.id, version: p.version, name: p.name, units: p.units, assetType: p.assetType, assetId: p.assetId,
    price: { amount: p.price.amount, currency: p.price.currency }, channel: p.channel }
}
const sameProduct = (a: CheckoutProduct, b: CheckoutProduct) => a.id === b.id && a.version === b.version && a.name === b.name && a.units === b.units && a.assetType === b.assetType && a.assetId === b.assetId && a.channel === b.channel && a.price.amount === b.price.amount && a.price.currency === b.price.currency
function validQuote(v: CheckoutQuote): CheckoutQuote {
  if (!v || !uuid.test(v.quoteId) || v.quantity !== 1 || v.pricingSource !== 'server_quote' || !instant(v.createdAt) || !instant(v.expiresAt) || Date.parse(v.expiresAt) <= Date.parse(v.createdAt)) throw invalid()
  const p = validateProduct(v.productSnapshot)
  if (v.channel !== p.channel || v.price?.amount !== p.price.amount || v.price.currency !== p.price.currency) throw invalid()
  return { quoteId: v.quoteId, productSnapshot: p, quantity: 1, channel: p.channel, pricingSource: 'server_quote',
    price: p.price, createdAt: v.createdAt, expiresAt: v.expiresAt }
}
function quote(v: CheckoutQuote, product: CheckoutProduct) { validQuote(v); if (!sameProduct(v.productSnapshot, product)) throw invalid(); return v }
// Only a normal browser can enter hosted checkout. A partial or failing native
// bridge must never turn a store build into a browser checkout.
function checkoutPlatform() {
  // An unavailable WebView bridge must not turn a Play release into a web checkout.
  if (isPlayRelease()) return 'native'
  if (typeof window === 'undefined') return 'web'
  try {
    const bridge = (window as Window & { Capacitor?: { getPlatform?: () => string; isNativePlatform?: () => boolean } }).Capacitor
    if (!bridge) return 'web'
    const platform = bridge.getPlatform?.()
    if (platform === 'web' && !bridge.isNativePlatform?.()) return 'web'
    return platform === 'ios' ? 'ios' : 'native'
  } catch { return 'native' }
}

// These responses come after receipt lookup, before the server accepts a new
// operation. Timeouts, generic 503s and malformed responses remain recoverable.
const unavailable = (error: unknown) => error instanceof OrderServiceError && error.status === 503 && error.code === 'PURCHASE_UNAVAILABLE'
const declinedPurchase = (error: unknown) => unavailable(error) || error instanceof OrderServiceError && error.checkoutLimited
const hasRefund = (v: OrderView) => v.playStatus === 'refunded' || !!v.refund && v.refund.status !== 'failed'
const canRequestRefund = (v: OrderView) => v.paymentState === 'paid' && v.fulfillmentStatus === 'fulfilled'
  && v.channel !== 'app-store' && !hasRefund(v) && (v.channel !== 'google-play' || v.playStatus === 'ready')

export function createCheckoutClient(context: OrderServiceContext, storage?: Pick<Storage, 'getItem' | 'setItem'>) {
  if (!uuid.test(context.accountId) || !uuid.test(context.sessionId)) throw new OrderServiceError(400, 'INVALID_ARGUMENT')
  const platform = checkoutPlatform()
  const hostedCheckoutAvailable = platform === 'web'
  // Keep each host's order management separate from unfinished web purchases.
  const key = (hostedCheckoutAvailable ? 'xijie.checkout.v1.' : 'xijie.checkout.' + platform + '.v1.') + context.accountId
  const orders = createOrdersClient(context), controllers = new Set<AbortController>()
  let active = true, epoch = 0, busy = false
  function load(): Journal {
    try {
      const raw = (storage ?? localStorage).getItem(key)
      if (raw === null) return { version: 1, accountId: context.accountId }
      const j: Journal = JSON.parse(raw)
      if (j.version !== 1 || j.accountId !== context.accountId) throw Error()
      if (j.purchase) { validateProduct(j.purchase.product); if (j.purchase.quote) quote(j.purchase.quote, j.purchase.product); if (j.purchase.orderId && !uuid.test(j.purchase.orderId)) throw Error() }
      const c = j.command
      if (c && (!uuid.test(c.key) || !['quote','order','attempt','close','refund'].includes(c.kind) || !c.body || typeof c.body !== 'object' || c.orderId !== undefined && !uuid.test(c.orderId))) throw Error()
      if (c?.kind === 'quote' && (!j.purchase || JSON.stringify(c.body) !== JSON.stringify({ productId: j.purchase.product.id, quantity: 1, channel: j.purchase.product.channel }))) throw Error()
      if (c?.kind === 'order' && (!j.purchase?.quote || JSON.stringify(c.body) !== JSON.stringify({ quoteId: j.purchase.quote.quoteId }))) throw Error()
      if (c && ['attempt','close','refund'].includes(c.kind) && (!c.orderId || JSON.stringify(c.body) !== '{}')) throw Error()
      return j
    } catch { throw new OrderServiceError(503, 'RECOVERY_STORAGE_UNAVAILABLE') }
  }
  function save(j: Journal) {
    try { const store = storage ?? localStorage, value = JSON.stringify(j); store.setItem(key, value); if (store.getItem(key) !== value) throw Error() }
    catch { throw new OrderServiceError(503, 'RECOVERY_STORAGE_UNAVAILABLE') }
  }
  async function request(path: string, command?: Command) {
    const captured = epoch, controller = new AbortController(); controllers.add(controller)
    const stopDeadline = checkoutDeadline(controller)
    const check = () => { if (!active || captured !== epoch || controller.signal.aborted) throw new DOMException('Canceled', 'AbortError') }
    try {
      check()
      const response = await fetch(path, { method: command ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', signal: controller.signal,
        headers: { 'X-Xijie-Expected-Session': context.sessionId, ...(command ? { 'Content-Type': 'application/json', 'Idempotency-Key': command.key } : {}) }, ...(command ? { body: JSON.stringify(command.body) } : {}) })
      check(); let value; try { value = await response.json() } catch { check(); if (response.ok) throw invalid() }; check()
      if (!response.ok) { if (response.status === 401) context.onUnauthorized(); throw OrderServiceError.fromResponse(response, value?.error?.code) }
      if (value?.data === undefined) throw invalid()
      return value
    } catch (error) {
      if (controller.signal.reason instanceof OrderServiceError) throw controller.signal.reason
      throw error
    } finally { stopDeadline(); controllers.delete(controller) }
  }
  function command(j: Journal, kind: Command['kind'], body: Command['body'], orderId?: string) {
    if (j.command) { if (j.command.kind !== kind || j.command.orderId !== orderId || JSON.stringify(j.command.body) !== JSON.stringify(body)) throw new OrderServiceError(409, 'CHECKOUT_PENDING'); return j }
    const next = { ...j, command: { kind, key: crypto.randomUUID(), body, ...(orderId ? { orderId } : {}) } }; save(next); return next
  }
  async function locked<T>(fn: () => Promise<T>) {
    if (busy) throw new OrderServiceError(409, 'IN_PROGRESS')
    busy = true; const captured = epoch
    const run = () => { if (!active || captured !== epoch) throw new DOMException('Canceled', 'AbortError'); return fn() }
    try {
      // Where supported, two tabs share the same durable command rather than
      // racing to replace it. Server uniqueness remains authoritative.
      const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined
      return locks ? await locks.request('xijie.checkout.' + context.accountId, run) : await run()
    } finally { busy = false }
  }
  const assertOrder = (v: OrderView, id?: string, product?: CheckoutProduct) => { validateOrder(v); if (id && v.orderId !== id || product && !sameProduct(v.productSnapshot, product)) throw invalid(); return v }
  const action = (kind: 'attempt' | 'close' | 'refund', id: string, expected?: CheckoutProduct) => locked(async () => {
    if (kind === 'attempt' && !hostedCheckoutAvailable) throw new OrderServiceError(503, 'PURCHASE_UNAVAILABLE')
    if (!uuid.test(id)) throw new OrderServiceError(400, 'INVALID_ARGUMENT')
    let j = load()
    if (!j.command) {
      const current = assertOrder(await orders.read(id), id, expected)
      if (kind === 'attempt' && (current.channel === 'google-play' || current.channel === 'app-store')) throw new OrderServiceError(503, 'PURCHASE_UNAVAILABLE')
      if (kind === 'attempt' && (current.paymentState === 'confirming' || current.paymentState === 'paid' || current.paymentState === 'closed')) return current
      if (kind === 'close' && current.paymentState !== 'awaiting_payment') return current
      if (kind === 'refund' && !canRequestRefund(current)) return current
    }
    j = command(j, kind, {}, id)
    const endpoint = kind === 'attempt' ? 'payment-attempts' : kind === 'refund' ? 'refunds' : 'close'
    try {
      const value = assertOrder((await request('/v1/orders/' + id + '/' + endpoint, j.command)).data, id, expected)
      if (kind === 'refund' && !value.refund && !hasRefund(value) || kind === 'attempt' && !value.attemptSummary || kind === 'close' && value.paymentState !== 'closed') throw invalid()
      save({ ...j, command: undefined }); return value
    } catch (error) {
      if (kind === 'attempt' && declinedPurchase(error) || kind === 'refund' && unavailable(error)
        || kind === 'refund' && error instanceof OrderServiceError && error.status === 429 && error.code === 'REFUND_RETRY_LIMITED'
        || kind === 'refund' && error instanceof OrderServiceError && error.status === 503 && error.code === 'PROVIDER_CONFIGURATION_CHANGED') {
        save({ ...j, command: undefined })
        throw error
      }
      // Review is a durable, explicitly rejected automatic refund. Read its own
      // fact; an unknown response or malformed success keeps the original key.
      if (kind === 'refund' && error instanceof OrderServiceError && error.code === 'REFUND_REQUIRES_REVIEW') {
        const value = assertOrder(await orders.read(id), id, expected)
        if (value.refund?.status === 'review' || value.playStatus === 'used') { save({ ...j, command: undefined }); return value }
      }
      // These explicit business rejections follow permanent receipt lookup on
      // the server. Confirm the changed fact before releasing an unaccepted key.
      if (error instanceof OrderServiceError && (
        kind === 'attempt' && ['ORDER_NOT_PAYABLE','PAYMENT_ATTEMPT_PENDING'].includes(error.code)
        || kind === 'close' && ['ORDER_ALREADY_PAID','ORDER_ALREADY_CLOSED','PAYMENT_OUTCOME_UNKNOWN'].includes(error.code)
        || kind === 'refund' && ['ORDER_NOT_REFUNDABLE','REFUND_ALREADY_PENDING'].includes(error.code))) {
        const value = assertOrder(await orders.read(id), id, expected)
        // Play can decline a new request while the worker finishes consumption.
        // This explicit rejection follows command lookup. It is not a lost reply.
        if (kind === 'refund' && error.code === 'ORDER_NOT_REFUNDABLE' && value.channel === 'google-play' && !value.refund) {
          save({ ...j, command: undefined })
          throw error
        }
        if (kind === 'attempt' && value.paymentState !== 'awaiting_payment'
          || kind === 'close' && value.paymentState !== 'awaiting_payment'
          || kind === 'refund' && (value.paymentState !== 'paid' || value.fulfillmentStatus !== 'fulfilled' || value.refund && value.refund.status !== 'failed')) {
          save({ ...j, command: undefined }); return value
        }
      }
      throw error
    }
  })
  return {
    hostedCheckoutAvailable,
    activate() { active = true; orders.activate() },
    dispose() { active = false; epoch++; controllers.forEach(c => c.abort()); controllers.clear(); orders.dispose() },
    get pending() { return load().command?.kind },
    get pendingOrderId() { return load().command?.orderId },
    get purchase() { return load().purchase },
    async products() {
      if (!hostedCheckoutAvailable) return { data: [] as CheckoutProduct[], purchasingEnabled: false }
      const v = await request('/v1/products')
      if (!Array.isArray(v.data) || v.data.length > 100 || typeof v.meta?.purchasingEnabled !== 'boolean' || !v.meta.purchasingEnabled && v.data.length) throw invalid()
      const data = v.data.map(validateProduct) as CheckoutProduct[]
      if (new Set(data.map(p => p.id)).size !== data.length || v.meta.purchasingEnabled && !data.length) throw invalid()
      return { data, purchasingEnabled: v.meta.purchasingEnabled as boolean }
    },
    buy(product: CheckoutProduct) { return locked(async () => {
      if (!hostedCheckoutAvailable) throw new OrderServiceError(503, 'PURCHASE_UNAVAILABLE')
      product = validateProduct(product); let j = load()
      if (j.command && j.command.kind !== 'quote' && j.command.kind !== 'order') throw new OrderServiceError(409, 'CHECKOUT_PENDING')
      if (j.purchase && !sameProduct(j.purchase.product, product)) throw new OrderServiceError(409, 'CHECKOUT_PENDING')
      if (!j.purchase) { j = { ...j, purchase: { product: structuredClone(product) } }; save(j) }
      if (j.purchase!.orderId) return assertOrder(await orders.read(j.purchase!.orderId!), j.purchase!.orderId, j.purchase!.product)
      if (!j.purchase!.quote) {
        j = command(j, 'quote', { productId: product.id, quantity: 1, channel: product.channel })
        let value: CheckoutQuote
        try { value = validQuote((await request('/v1/purchase-quotes', j.command)).data) }
        catch (error) {
          if (declinedPurchase(error)) save({ version: 1, accountId: context.accountId })
          throw error
        }
        const original = j.purchase!.product
        if (!sameProduct(value.productSnapshot, original)) {
          const changed = value.productSnapshot
          if (changed.id !== original.id || changed.channel !== original.channel || changed.version <= original.version) throw invalid()
          // A newly published price/version needs a second deliberate click.
          // Store this accepted quote rather than requesting another one.
          save({ ...j, command: undefined, purchase: { product: changed, quote: value } })
          throw new OrderServiceError(409, 'PRICE_CHANGED')
        }
        j = { ...j, command: undefined, purchase: { ...j.purchase!, quote: value } }; save(j)
      }
      j = command(j, 'order', { quoteId: j.purchase!.quote!.quoteId })
      try {
        const value = assertOrder((await request('/v1/orders', j.command)).data, undefined, j.purchase!.product)
        save({ ...j, command: undefined, purchase: { ...j.purchase!, orderId: value.orderId } }); return value
      } catch (error) {
        // The server checks permanent receipts before expiry. QUOTE_EXPIRED
        // proves this order command was not accepted and can be replaced.
        if (declinedPurchase(error) || error instanceof OrderServiceError && error.status === 409 && error.code === 'QUOTE_EXPIRED') save({ version: 1, accountId: context.accountId })
        throw error
      }
    }) },
    startPayment: (id: string, expected?: CheckoutProduct) => action('attempt', id, expected),
    close: (id: string, expected?: CheckoutProduct) => action('close', id, expected),
    refund: (id: string, expected?: CheckoutProduct) => action('refund', id, expected),
    async read(id: string, signal?: AbortSignal) {
      let pending: Command | undefined
      try { pending = load().command } catch { /* Keep history readable without device storage. */ }
      const value = await orders.read(id, signal)
      // A lost refund response can already be reflected on this exact order.
      // A failed refund may predate the command, so keep that key for replay.
      if (pending?.kind === 'refund' && pending.orderId === id && hasRefund(value)) {
        try {
          await locked(async () => {
            const j = load()
            if (j.command?.orderId === id && j.command.kind === 'refund' && j.command.key === pending.key) save({ ...j, command: undefined })
          })
        } catch (error) {
          // Read-only history must also work on devices without writable storage.
          if (!(error instanceof OrderServiceError && ['RECOVERY_STORAGE_UNAVAILABLE', 'IN_PROGRESS'].includes(error.code))) throw error
        }
      }
      return value
    },
    list: orders.list,
    finishPurchase: (id: string) => locked(async () => {
      const current = await orders.read(id)
      if (!['paid','closed'].includes(current.paymentState)) throw new OrderServiceError(409, 'CHECKOUT_PENDING')
      // A payment or cancellation can lose its response. Only a fresh terminal
      // state for this exact order makes that operation safe to retire.
      const j = load()
      const settled = j.command?.orderId === id && (j.command.kind === 'attempt' || j.command.kind === 'close'
        || j.command.kind === 'refund' && hasRefund(current))
      const completed = j.purchase?.orderId === id
      if (settled || completed) save({ ...j, purchase: completed ? undefined : j.purchase, command: settled ? undefined : j.command })
      return current
    }),
  }
}
