export type OrderServiceContext = { accountId: string; sessionId: string; onUnauthorized: () => void }
export type CheckoutLaunch = { type: 'redirect'; url: string; expiresAt: string }
type Price = { amount: number; currency: string }
export type OrderView = {
  appStoreStatus?: 'ready' | 'review' | 'refunded'
  playStatus?: 'ready' | 'confirming' | 'review' | 'partial' | 'refunded' | 'used'
  orderId: string
  productSnapshot: { id: string; version: number; name: string; units: number; assetType: 'postage'; assetId: 'postage'; price: Price; channel: string }
  pricingSource: 'server_quote'; price: Price; paidAmount: Price | null; channel: string
  status: 'awaiting_payment' | 'confirming' | 'fulfilled' | 'closed' | 'refunded'
  paymentState: 'awaiting_payment' | 'confirming' | 'paid' | 'closed'
  fulfillmentStatus: 'not_eligible' | 'fulfilled'; refundStatus: 'none' | 'requested' | 'pending' | 'refunded' | 'failed'
  attemptSummary: { attemptId: string; status: 'preparing' | 'pending' | 'succeeded' | 'failed' | 'closed'; launch?: CheckoutLaunch } | null
  refund: { refundId: string; status: 'reserved' | 'pending' | 'refunded' | 'failed' | 'review'; failureCode: string | null } | null
  createdAt: string; updatedAt: string; version: number
}
export function orderProductName(order: OrderView, zh: boolean) {
  const product = order.productSnapshot
  // Only translate the known, fixed mobile item. Keep all other historical
  // product names exactly as recorded by the seller.
  if (!zh && (order.channel === 'google-play' || order.channel === 'app-store') && product.id === 'postage-40'
    && product.version === 1 && product.units === 40 && product.name === '40 邮资') return '40 postage units'
  return product.name
}
export function playOrderNote(v: OrderView, copy: (cn: string, en: string) => string) {
  if (v.appStoreStatus === 'refunded') return copy('退款已确认', 'Refund confirmed')
  if (v.appStoreStatus === 'review') return copy('订单核对中', 'Order under review')
  switch(v.playStatus) {
    case 'partial': return copy('Google Play 已部分退款', 'Partially refunded by Google Play')
    case 'refunded': return copy('退款已确认', 'Refund confirmed')
    case 'review': return copy('订单核对中', 'Order under review')
    case 'confirming': return copy('邮资已到账，商店确认中', 'Postage added, awaiting Play confirmation')
  }
}
export type OrderPage = { data: OrderView[]; meta: { nextCursor: string | null } }
export class OrderServiceError extends Error {
  constructor(readonly status: number, readonly code: string, readonly retryAt?: number) { super(code) }
  get checkoutLimited() { return this.status === 429 && this.code === 'CHECKOUT_LIMITED' }
  static fromResponse(response: Response, code: unknown) {
    const seconds = response.status === 429 ? response.headers?.get('Retry-After') : null
    const retryAt = seconds && /^[1-9]\d{0,4}$/.test(seconds) && Number(seconds) <= 86400
      ? Date.now() + Number(seconds) * 1000 : undefined
    return new OrderServiceError(response.status, typeof code === 'string' ? code : 'UNAVAILABLE', retryAt)
  }
}
export function checkoutPause(zh: boolean, retryAt?: number) {
  const seconds = retryAt && Math.ceil((retryAt - Date.now()) / 1000)
  if (!seconds || seconds < 1) return zh ? '暂时无法新购，请稍后重试。已有订单仍可查询。' : 'Please try purchasing later. Existing orders are still available.'
  const [unit, divisor] = seconds < 60 ? [zh ? '秒' : 'second', 1] as const
    : seconds < 3600 ? [zh ? '分钟' : 'minute', 60] as const : [zh ? '小时' : 'hour', 3600] as const
  const count = Math.ceil(seconds / divisor)
  const time = `${count} ${unit}${!zh && count !== 1 ? 's' : ''}`
  return zh ? `请在约 ${time}后再试购买。已有订单仍可查询。` : `Try purchasing again in about ${time}. Existing orders are still available.`
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const positive = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) > 0
const text = (v: unknown): v is string => typeof v === 'string' && !!v.trim() && v.length <= 500 && !/\p{C}/u.test(v)
const time = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v))
const price = (v: Price | null | undefined): v is Price => !!v && positive(v.amount) && /^[A-Z]{3}$/.test(v.currency)
const invalid = () => new OrderServiceError(502, 'INVALID_RESPONSE')
export function validateCheckoutLaunch(value: CheckoutLaunch) {
  let url: URL
  if (typeof value?.url !== 'string' || !/^https?:\/\//i.test(value.url) || /[\\\s\p{C}]/u.test(value.url)) throw invalid()
  try { url = new URL(value?.url) } catch { throw invalid() }
  if (value.type !== 'redirect' || !time(value.expiresAt) || url.username || url.password || value.url.length > 4096
    || url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname) && (import.meta as ImportMeta & { env?: { PROD?: boolean } }).env?.PROD !== true)) throw invalid()
  return value
}
export function validateOrder(v: OrderView): OrderView {
  const p = v?.productSnapshot, paid = v?.paidAmount, a = v?.attemptSummary, r = v?.refund
  if (!v || !uuid.test(v.orderId) || !positive(v.version) || !time(v.createdAt) || !time(v.updatedAt) || v.pricingSource !== 'server_quote'
    || !p || !text(p.id) || !positive(p.version) || !text(p.name) || !positive(p.units) || p.assetType !== 'postage' || p.assetId !== 'postage'
    || !price(p.price) || !price(v.price) || p.price.amount !== v.price.amount || p.price.currency !== v.price.currency || !text(v.channel) || p.channel !== v.channel
    || !['awaiting_payment','confirming','paid','closed'].includes(v.paymentState) || !['not_eligible','fulfilled'].includes(v.fulfillmentStatus)
    || v.status !== (r?.status === 'refunded' ? 'refunded' : v.paymentState === 'paid' ? 'fulfilled' : v.paymentState)
    || (v.paymentState === 'paid' ? !price(paid) || paid.amount !== v.price.amount || paid.currency !== v.price.currency : paid !== null)
    || v.fulfillmentStatus === 'fulfilled' && v.paymentState !== 'paid'
    || a !== null && (!a || !uuid.test(a.attemptId) || !['preparing','pending','succeeded','failed','closed'].includes(a.status)
      || a.launch !== undefined && (v.paymentState !== 'confirming' || !['preparing','pending'].includes(a.status)))
    || r !== null && (!r || v.paymentState !== 'paid' || v.fulfillmentStatus !== 'fulfilled' || !uuid.test(r.refundId) || !['reserved','pending','refunded','failed','review'].includes(r.status) || r.failureCode !== null && !text(r.failureCode))
    || v.refundStatus !== (r ? r.status === 'reserved' || r.status === 'review' ? 'requested' : r.status : 'none')) throw invalid()
  if (v.channel === 'app-store' || v.appStoreStatus !== undefined) {
    if (v.channel !== 'app-store' || v.fulfillmentStatus !== 'fulfilled' || !v.appStoreStatus
      || !['ready','review','refunded'].includes(v.appStoreStatus) || r && v.appStoreStatus === 'ready'
      || p.id !== 'postage-40' || p.version !== 1 || p.units !== 40 || v.price.currency !== 'SGD'
      || a?.status !== 'succeeded' || a.launch !== undefined) throw invalid()
  }
  if (v.playStatus !== undefined && (v.channel !== 'google-play' || v.fulfillmentStatus !== 'fulfilled'
    || !['ready','confirming','review','partial','refunded','used'].includes(v.playStatus))) throw invalid()
  if (a?.launch !== undefined) {
    if (v.channel === 'google-play' || a.status !== 'pending') throw invalid()
    validateCheckoutLaunch(a.launch)
  }
  return v
}

// A stalled response must not trap the user in a non-dismissible sheet.
// Aborting transport is not a business rejection and never retires a write key.
export function checkoutDeadline(controller: AbortController) {
  const timer = setTimeout(() => controller.abort(new OrderServiceError(504, 'CHECKOUT_TIMEOUT')), 20_000)
  return () => clearTimeout(timer)
}

// Read-only and session-owned: no storage, quotation, order creation, payment,
// reconciliation or asset operation is exposed by this client.
export function createOrdersClient(context: OrderServiceContext) {
  const sessionId = context.sessionId
  if (!uuid.test(context.accountId) || !uuid.test(sessionId)) throw new OrderServiceError(400, 'INVALID_ARGUMENT')
  let active = true, epoch = 0
  const controllers = new Set<AbortController>()
  async function get(path: string, signal?: AbortSignal) {
    const captured = epoch, controller = new AbortController()
    const check = () => { if (!active || captured !== epoch || controller.signal.aborted || signal?.aborted) throw new DOMException('Canceled', 'AbortError') }
    const stopDeadline = checkoutDeadline(controller)
    const cancel = () => controller.abort()
    signal?.addEventListener('abort', cancel, { once: true }); controllers.add(controller)
    try {
      check()
      const response = await fetch(path, { method: 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', signal: controller.signal, headers: { 'X-Xijie-Expected-Session': sessionId } })
      check()
      let body
      try { body = await response.json() } catch { check(); if (response.ok) throw invalid() }
      check()
      if (!response.ok) { if (response.status === 401) context.onUnauthorized(); throw OrderServiceError.fromResponse(response, body?.error?.code) }
      if (body?.data === undefined) throw invalid()
      return body
    } catch (error) {
      if (controller.signal.reason instanceof OrderServiceError) throw controller.signal.reason
      throw error
    } finally { stopDeadline(); controllers.delete(controller); signal?.removeEventListener('abort', cancel) }
  }
  return {
    activate() { active = true },
    dispose() { active = false; epoch++; controllers.forEach(c => c.abort()); controllers.clear() },
    async playCatalog(signal: AbortSignal): Promise<unknown> {
      return (await get('/v1/play/products', signal)).data
    },
    async list(cursor?: string, signal?: AbortSignal): Promise<OrderPage> {
      if (cursor !== undefined && !uuid.test(cursor)) throw new OrderServiceError(400, 'INVALID_ARGUMENT')
      const result = await get('/v1/orders?' + new URLSearchParams({ limit: '20', ...(cursor ? { cursor } : {}) }), signal)
      if (!Array.isArray(result.data) || result.data.length > 20 || !result.meta || !(result.meta.nextCursor === null || typeof result.meta.nextCursor === 'string' && uuid.test(result.meta.nextCursor))) throw invalid()
      const data = result.data.map(validateOrder) as OrderView[], nextCursor = result.meta.nextCursor as string | null
      if (new Set(data.map(v => v.orderId)).size !== data.length || nextCursor !== null && (nextCursor === cursor || nextCursor !== data.at(-1)?.orderId)) throw invalid()
      return { data, meta: { nextCursor } }
    },
    async read(id: string, signal?: AbortSignal) {
      if (!uuid.test(id)) throw new OrderServiceError(400, 'INVALID_ARGUMENT')
      const result = validateOrder((await get('/v1/orders/' + id, signal)).data)
      if (result.orderId !== id) throw invalid()
      return result
    },
  }
}
