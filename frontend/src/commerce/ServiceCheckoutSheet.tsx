import { appleRefund, appleStore } from './appStore'
import { Check, Stamp, Wallet, WarningCircle, X } from '@phosphor-icons/react'
import { RecordHelp } from './RecordHelp'
import { orderIndicator, OrderStatusIcon } from './OrderStatusIcon'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { isZh, useI18n } from '../i18n'
import { ContextSheet } from '../mobile/ContextSheet'
import { ServiceOrderHistory } from './ServiceOrderHistory'
import { PlayPostage } from './PlayPostage'
import { usePlayBilling } from './PlayBilling'
import { useRefreshAfterCheckout } from './PurchaseEntry'
import { isFreePlayRelease } from './freePlay'
import { createCheckoutClient, type CheckoutProduct } from './serviceCheckout'
import { checkoutPause, orderProductName, playOrderNote, OrderServiceError, validateCheckoutLaunch, type OrderServiceContext, type OrderView } from './serviceOrders'

type View = { kind: 'purchase' | 'orders' } | { kind: 'detail'; id: string; fromOrders?: boolean }
export function ServiceCheckout({ context, initialView, onClose, onChanged }: { context: OrderServiceContext; initialView: 'purchase' | 'orders'; onClose: () => void; onChanged?: () => void }) {
  const { lang } = useI18n(), zh = isZh(lang), copy = (cn: string, en: string) => zh ? cn : en
  const latest = useRef({ context, onChanged }); latest.current = { context, onChanged }
  const { state: play, client: billing } = usePlayBilling()
  useRefreshAfterCheckout()
  const client = useMemo(() => createCheckoutClient({ ...context, onUnauthorized: () => latest.current.context.onUnauthorized() }), [context.accountId, context.sessionId])
  const freePlay = isFreePlayRelease()
  const [view, setView] = useState<View>({ kind: freePlay ? 'orders' : initialView }), [products, setProducts] = useState<CheckoutProduct[]>([]), [productId, setProductId] = useState('')
  const [enabled, setEnabled] = useState(false), [ready, setReady] = useState(false), [order, setOrder] = useState<OrderView | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [recoveryProduct, setRecoveryProduct] = useState<CheckoutProduct | undefined>(), [pending, setPending] = useState<string | undefined>()
  const [pendingId, setPendingId] = useState<string | undefined>()
  const [retry, setRetry] = useState(0)
  const [refundReview, setRefundReview] = useState<OrderView | null>(null)
  const [retryAt, setRetryAt] = useState(0)
  const opened = useRef<OrderView | null>(null)
  useEffect(() => {
    if (!retryAt) return
    const timer = window.setTimeout(() => setRetryAt(0), Math.max(0, retryAt - Date.now()))
    return () => window.clearTimeout(timer)
  }, [retryAt])
  const active = useRef(false), revision = useRef(0), lock = useRef<number | null>(null), scroll = useRef<HTMLDivElement>(null), heading = useRef<HTMLHeadingElement>(null)
  const detailId = view.kind === 'detail' ? view.id : null
  const product = client.hostedCheckoutAvailable && ready ? recoveryProduct ?? products.find(p => p.id === productId) ?? products[0] : undefined
  const pendingElsewhere = Boolean(pending && (pendingId && pendingId !== detailId || pending === 'quote' || pending === 'order'))
  const resume = pendingElsewhere ? undefined : pending
  const [requested, setRequested] = useState('')
  const appleSubmitted = order?.appStoreStatus === 'ready' && requested === order.orderId
  const canRefund = order && order.channel !== 'app-store' && !pending && (order.channel !== 'google-play' || order.playStatus === 'ready') && order.paymentState === 'paid'
    && order.fulfillmentStatus === 'fulfilled' && (!order.refund || order.refund.status === 'failed')
  const refundBusy = busy || !!order && play.orderId === order.orderId && play.phase === 'credited'
  useEffect(() => {
    if (order && (order.channel === 'google-play' || order.channel === 'app-store') && order.orderId === play.orderId && !play.busy &&
      (order.refund || order.status === 'refunded' || order.playStatus === 'refunded' || order.playStatus === 'partial')) {
      billing?.dismissCredit(order.orderId)
    }
  }, [billing, order, play.busy, play.orderId])
  const reviewing = !!order && order === refundReview && detailId === order.orderId && (canRefund || resume === 'refund')
  const message = (cause: unknown) => {
    const code = cause instanceof OrderServiceError ? cause.code : ''
    return code === 'PURCHASE_UNAVAILABLE' ? copy('购买暂未开放，请稍后再来。', 'Purchasing is not available yet. Please come back later.')
      : code === 'CHECKOUT_TIMEOUT' ? copy('连接超时，请重试。已有的付款和订单进度会保留。', 'The connection timed out. Retry to check your existing payment or order.')
      : code === 'PROVIDER_CONFIGURATION_CHANGED' ? copy('这笔订单的退款渠道暂时不可用，请保留订单编号并联系支持。', 'Refunds are unavailable for this order. Keep the order number and contact support.')
      : code === 'QUOTE_EXPIRED' ? copy('这份价格信息已过期，请重新下单查看最新价格。', 'This price has expired. Start the order again to see the current price.')
      : code === 'PRICE_CHANGED' ? copy('商品或价格刚刚更新，请查看新价格后再确认下单。', 'The item or price has changed. Review the updated price before placing your order.')
      : code === 'REFUND_REQUIRES_REVIEW' ? copy('退款申请正在审核，可在这笔订单里查看进度。', 'Your refund request is under review. Check its progress on this order.')
      : code === 'REFUND_RETRY_LIMITED' ? copy('这笔退款已多次未能完成，请稍后再试。你仍可查看订单或联系支持。', 'Several refund attempts failed. Try again later. You can still check the order or contact support.')
      : code === 'ORDER_NOT_REFUNDABLE' ? copy('这笔订单暂时不能申请退款，请稍后查看订单进度。', 'This order is not currently eligible for a refund. Check its status again later.')
      : code === 'RECOVERY_STORAGE_UNAVAILABLE' ? copy('当前设备暂时无法保存付款进度，请稍后重试。已有订单仍可在「订单记录」查看。', 'This device cannot save payment progress right now. Retry later; existing orders remain in Order history.')
      : code === 'CHECKOUT_PENDING' ? copy('上次付款还没有完成，请到「订单记录」打开那笔订单继续。', 'Your previous payment is not finished. Open that order in Order history to continue.')
      : copy('暂时无法查看最新结果，请重试。订单和付款进度会保留。', 'The latest result could not be loaded. Retry to continue the same order and payment.')
  }
  const rememberState = () => {
    const purchase = client.purchase
    setRecoveryProduct(purchase?.orderId ? undefined : purchase?.product)
    setPending(client.pending)
    setPendingId(client.pendingOrderId)
  }
  const perform = useCallback(async (operation: () => Promise<void>, quiet = false) => {
    if (!active.current || lock.current === revision.current) return
    const captured = revision.current; lock.current = captured
    setBusy(true); if (!quiet) setError('')
    const live = () => active.current && captured === revision.current
    try { await operation() }
    catch (cause) {
      if (!live() || cause instanceof DOMException && cause.name === 'AbortError') return
      if (cause instanceof OrderServiceError && cause.checkoutLimited) {
        if (cause.retryAt) setRetryAt(cause.retryAt)
        else setError(checkoutPause(zh))
        return
      }
      const privateReadFailed = cause instanceof OrderServiceError && [401, 403, 404].includes(cause.status)
      if (privateReadFailed) setOrder(null)
      if (privateReadFailed || cause instanceof OrderServiceError && cause.code === 'PURCHASE_UNAVAILABLE') {
        setProducts([]); setRecoveryProduct(undefined); setReady(false); setEnabled(false)
      }
      setError(message(cause))
    }
    finally { if (live()) { setBusy(false); try { rememberState() } catch { /* The original storage error remains visible. */ } }; if (lock.current === captured) lock.current = null }
  }, [client, zh])
  const refreshOrder = useCallback(async (id: string) => {
    const captured = revision.current, value = await client.read(id)
    if (!active.current || captured !== revision.current) return
    setOrder(value); setError('')
    if (value.paymentState === 'paid') latest.current.onChanged?.()
  }, [client])
  useLayoutEffect(() => { active.current = true; client.activate(); return () => { active.current = false; revision.current++; client.dispose() } }, [client])
  useEffect(() => {
    revision.current++; setError(''); setOrder(null); setReady(false); setRefundReview(null)
    if (view.kind === 'orders' || view.kind === 'purchase' && !client.hostedCheckoutAvailable) return
    const captured = revision.current
    void perform(async () => {
      if (view.kind === 'detail') { await refreshOrder(view.id); return }
      // The original order must be readable even if its catalogue disappeared.
      const original = client.pendingOrderId ?? client.purchase?.orderId
      if (original) { setView({ kind: 'detail', id: original }); return }
      // An accepted order can lose its response before its ID is available.
      // Keep the original quote and key reachable even with the catalog offline.
      const unfinished = client.pending === 'order' ? client.purchase : undefined
      if (unfinished) { setProducts([unfinished.product]); setEnabled(true); setReady(true); rememberState(); return }
      const hasProgress = !!client.pending || !!client.purchase
      const result = await client.products().catch(cause => {
        if (hasProgress || cause instanceof OrderServiceError && (cause.checkoutLimited || cause.code === 'PURCHASE_UNAVAILABLE' || [401,403].includes(cause.status))) throw cause
        if (active.current && captured === revision.current) {
          setError(copy('商品暂时无法加载，尚未发起购买。', 'Items couldn’t load. No purchase was started.'))
        }
        return null
      })
      if (!result || !active.current || captured !== revision.current) return
      setProducts(result.data); setEnabled(result.purchasingEnabled); setProductId(result.data[0]?.id ?? ''); setReady(true); rememberState()
    })
  }, [view.kind, detailId, client, perform, refreshOrder, retry])
  useEffect(() => {
    if (!detailId || !order || order.paymentState !== 'confirming' && order.playStatus !== 'confirming' && order.refund?.status !== 'reserved' && order.refund?.status !== 'pending' && order.refund?.status !== 'review') return
    const read = () => { if (document.visibilityState !== 'hidden' && navigator.onLine !== false) void perform(() => refreshOrder(detailId), true) }
    const timer = window.setInterval(read, 10000)
    window.addEventListener('online', read); window.addEventListener('focus', read); document.addEventListener('visibilitychange', read)
    return () => { window.clearInterval(timer); window.removeEventListener('online', read); window.removeEventListener('focus', read); document.removeEventListener('visibilitychange', read) }
  }, [detailId, order?.paymentState, order?.playStatus, order?.refund?.status, perform, refreshOrder])
  useLayoutEffect(() => { scroll.current?.scrollTo({ top: 0 }); heading.current?.focus({ preventScroll: true }) }, [view.kind, detailId, reviewing])
  const amount = (price: CheckoutProduct['price']) => { const format = new Intl.NumberFormat(lang, { style: 'currency', currency: price.currency }); return format.format(price.amount / 10 ** (format.resolvedOptions().maximumFractionDigits ?? 2)) }
  const cancelling = resume === 'close' && order?.paymentState === 'awaiting_payment'
  const label = (v: OrderView) => playOrderNote(v, copy) ?? (cancelling ? copy('取消待确认', 'Cancellation pending')
    : v.paymentState === 'awaiting_payment' && v.attemptSummary?.status === 'failed'
    ? copy('上次付款未完成', 'Payment not completed')
    : v.refund ? ({ reserved: copy('已申请退款','Refund requested'), pending: copy('退款处理中','Refund pending'), refunded: copy('退款已确认','Refund confirmed'), failed: copy('退款未完成','Refund not completed'), review: copy('退款审核中','Refund under review') })[v.refund.status]
    : ({ awaiting_payment: copy('待付款','Awaiting payment'), confirming: copy('待支付确认','Payment pending'), fulfilled: v.fulfillmentStatus === 'fulfilled' ? copy('邮资已到账','Postage added') : copy('付款已确认','Payment confirmed'), closed: copy('订单已关闭','Order closed'), refunded: copy('退款已确认','Refund confirmed') })[v.status])
  const detailMessage = (value: OrderView) => {
    if (cancelling) return copy('取消结果还没有确认。可以查询原订单，或继续上次取消。', 'Cancellation is unconfirmed. Check the order or retry the same cancellation.')
    if (value.channel === 'app-store') {
      if (value.appStoreStatus === 'review') return copy('正在核对这笔 App Store 订单。', 'This App Store order is under review.')
      if (value.appStoreStatus === 'refunded') return copy('退款详情可在 Apple 购买记录中查看。', 'See your Apple purchase history for details.')
      if (requested === value.orderId) return copy('已提交给 Apple 审核。', 'Your request was sent to Apple for review.')
      if (!appleStore()) return copy('如需退款，请在 iOS 上打开这笔订单。', 'To request a refund, open this order on iOS.')
    }
    if (value.playStatus === 'used') return copy('这笔订单的邮资已使用。如需帮助，可在 Google Play 订单记录中反馈。', 'Postage from this order has been used. For help, report the issue in Google Play order history.')
    if (value.playStatus === 'review' || value.playStatus === 'partial' || value.playStatus === 'refunded')
      return copy('可在 Google Play 订单记录中核对退款明细。', 'Review the refund details in Google Play order history.')
    if (value.refund) return copy('这里显示订单当前的退款进度。', 'The current refund status is shown here.')
    if (value.paymentState === 'confirming') return copy('付款结果待确认。离开后可在订单记录继续查询。', 'Payment is pending. You can check again in Order history.')
    if (value.paymentState === 'paid') return copy('可在资产与记录中查看实际到账。', 'Check Assets and records for posted credits.')
    if (value.paymentState === 'closed') return copy('这笔订单已关闭。', 'This order is closed.')
    if (pendingElsewhere) return copy('请先查看上次操作的结果。', 'Check your previous transaction first.')
    if (freePlay) return copy('你可以查看或取消这笔订单。', 'You can review or cancel this order.')
    if (!client.hostedCheckoutAvailable) return copy('当前设备购买暂未开放。仍可查看或取消这笔订单。', 'Purchases are unavailable on this device. You can still review or cancel this order.')
    if (resume === 'attempt') return copy('请继续核对上次付款，避免重复支付。', 'Check the previous payment before trying again.')
    return copy('请查看订单金额，再前往收银台选择付款方式。', 'Review the total, then choose a payment method at checkout.')
  }
  const accept = (value: OrderView) => {
    if (!active.current) return
    setOrder(value)
    setView(current => current.kind === 'detail' && current.id === value.orderId ? current : { kind: 'detail', id: value.orderId })
    if (value.paymentState === 'paid') latest.current.onChanged?.()
  }
  const update = (kind: 'attempt' | 'close' | 'refund') => {
    if (!detailId || !order || order.orderId !== detailId) return
    void perform(async () => {
      const expected = order.productSnapshot
      const value = await (kind === 'attempt' ? client.startPayment(detailId, expected) : kind === 'close' ? client.close(detailId, expected) : client.refund(detailId, expected))
      accept(value)
      if (kind === 'close' && value.paymentState !== 'closed') {
        setError(value.paymentState === 'paid'
          ? copy('付款已确认，订单未取消。', 'Payment was confirmed. The order was not cancelled.')
          : copy('付款结果还在确认，暂时不能取消这笔订单。', 'Payment is still being checked. This order cannot be cancelled yet.'))
      }
    })
  }
  const paymentLink = client.hostedCheckoutAvailable && !error && order?.channel !== 'google-play' ? order?.attemptSummary?.launch : undefined
  const launch = paymentLink && Date.parse(paymentLink.expiresAt) > Date.now() ? paymentLink : undefined
  const openPayment = () => {
    if (!launch || !order || order.paymentState !== 'confirming' || opened.current === order) return
    try {
      validateCheckoutLaunch(launch)
      if (Date.parse(launch.expiresAt) <= Date.now()) { setError(copy('付款入口已过期，请查询原订单的最新状态。','This payment link expired. Check the original order status.')); return }
      // Navigation occurs only on this explicit click. Returning from the
      // cashier never marks the order paid; the server remains authoritative.
      opened.current = order
      // Require another authoritative read before reopening this link, even
      // on a double tap or when the cashier closes without a callback.
      setOrder({ ...order, attemptSummary: { ...order.attemptSummary!, launch: undefined } })
      window.open(launch.url, '_blank', 'noopener,noreferrer')
    } catch { setError(copy('付款入口暂时无法打开，请查询原订单。','The payment page is unavailable. Check the original order.')) }
  }
  const title = reviewing ? copy('确认退款申请', 'Review refund request') : view.kind === 'detail' ? copy('订单详情','Order details')
    : billing && (play.phase === 'consumed' || play.phase === 'credited') ? copy('邮资到账', 'Postage added')
    : billing && ['pending', 'opening', 'verifying', 'review', 'retry', 'mismatch'].includes(play.phase) ? copy('付款进度', 'Payment progress')
    : copy('购买邮资','Buy postage')
  if (view.kind === 'orders') return <ServiceOrderHistory key={play.orderId} context={context} onClose={onClose} onUnavailable={() => setView({ kind: 'purchase' })} onSelect={v => setView({ kind: 'detail', id: v.orderId, fromOrders: true })} />
  if (reviewing && order && order.paidAmount) {
    const cancel = () => setRefundReview(null)
    const channel = order.channel === 'app-store' ? 'App Store' : order.channel === 'google-play' ? 'Google Play' : copy('原支付渠道', 'Original payment method')
    return <ContextSheet label={title} className="checkout-preview" onClose={cancel} closeDisabled={busy} backPriority={50}>
      <header className="checkout-header">
        <h2 ref={heading} tabIndex={-1}>{title}</h2>
        <button type="button" data-context-close className="checkout-close" aria-label={copy('关闭', 'Close')} disabled={busy} onClick={cancel}><X size={21} aria-hidden /></button>
      </header>
      <div ref={scroll} className="checkout-scroll scroll-quiet">
        <section className="checkout-status" data-status="cancelled">
          <span className="checkout-symbol"><WarningCircle weight="duotone" size={28} aria-hidden /></span>
          <div><h3>{orderProductName(order, zh)}</h3><p>{copy(
            `申请后，这笔订单的 ${order.productSnapshot.units} 邮资可能暂时无法使用。退款成功后将收回相应邮资。`,
            `The ${order.productSnapshot.units} postage units from this order may be held during review and will be removed if refunded.`
          )}</p></div>
        </section>
        <dl className="checkout-receipt">
          <div><dt>{copy('实付金额', 'Amount paid')}</dt><dd>{amount(order.paidAmount)}</dd></div>
          <div><dt>{copy('退款渠道', 'Refund via')}</dt><dd>{channel}</dd></div>
          <div><dt>{copy('订单编号', 'Order number')}</dt><dd className="checkout-reference">{order.orderId}</dd></div>
        </dl>
        {resume === 'refund' && <p role="status" className="checkout-error">{copy('上次申请的结果尚未确认，本次会继续同一笔申请。', 'Your previous request is unconfirmed. This will resume the same request.')}</p>}
      </div>
      <footer className="checkout-footer">
        <button className="checkout-primary btn-dark" disabled={refundBusy} onClick={() => { cancel(); update('refund') }}>{copy('确认申请退款', 'Submit refund request')}</button>
        <div className="checkout-secondary-actions"><button disabled={busy} onClick={cancel}>{copy('返回订单', 'Back to order')}</button></div>
      </footer>
    </ContextSheet>
  }
  const back = view.kind === 'detail' && view.fromOrders ? () => setView({ kind: 'orders' }) : onClose
  return <ContextSheet label={title} className="checkout-preview" onClose={back} closeDisabled={busy} backPriority={50}>
    <header className="checkout-header"><div><p className="checkout-kicker">{copy('当前账号','CURRENT ACCOUNT')}</p><h2 ref={heading} tabIndex={-1}>{title}</h2></div>
      <div className="checkout-header-actions"><button className="checkout-text-action" disabled={busy} onClick={() => setView({ kind: 'orders' })}>{copy('订单记录','Order history')}</button><button type="button" data-context-close className="checkout-close" aria-label={copy('关闭','Close')} disabled={busy} onClick={onClose}><X size={21} aria-hidden /></button></div></header>
    <div ref={scroll} className="checkout-scroll scroll-quiet" aria-busy={busy}>
      {error && <p className="checkout-error" role="alert">{error} <button className="checkout-text-action" disabled={busy} onClick={() => detailId ? void perform(() => refreshOrder(detailId)) : setRetry(n => n + 1)}>{detailId ? copy('查询原订单','Check original order') : copy('重新查询','Retry')}</button></p>}
      {!!retryAt && (view.kind === 'purchase' || order?.paymentState === 'awaiting_payment') &&
        <p className="checkout-error" role="status">{checkoutPause(zh, retryAt)}</p>}
      {view.kind === 'purchase' && !client.hostedCheckoutAvailable && <PlayPostage context={context} onDone={onClose} onOrder={id => setView({ kind: 'detail', id })} />}
      {view.kind === 'purchase' && product && <>
        <div className="checkout-product"><span className="checkout-symbol"><Stamp weight="duotone" size={30} aria-hidden /></span><div><h3>{product.name}</h3><p>{copy(`含 ${product.units} 邮资，可用于寄送虚拟礼物`, `${product.units} postage units for virtual gifts`)}</p></div><strong>{amount(product.price)}</strong></div>
        {!recoveryProduct && products.length > 1 && <fieldset className="grid gap-1 text-sm text-ink" disabled={busy}>
          <legend>{copy('商品','Item')}</legend>
          {products.map(item => <label key={item.id} className="flex min-h-12 items-center gap-3 border-b border-line">
            <input type="radio" name="postage-product" value={item.id} checked={item.id === product.id} className="size-5 shrink-0 accent-sky-deep" onChange={() => setProductId(item.id)} />
            <span className="flex-1">{item.name}</span><bdi>{amount(item.price)}</bdi>
          </label>)}
        </fieldset>}
        <fieldset className="checkout-methods"><legend>{copy('付款方式','Payment method')}</legend><button className="checkout-method" type="button" aria-pressed disabled><Wallet size={23} aria-hidden /><span>{copy('收银台支付','Checkout')}<small> · {copy('在收银台选择可用方式','Choose an available method at checkout')}</small></span><span className="checkout-method-marker" aria-hidden><Check size={12} weight="bold" /></span></button></fieldset>
        {pending && <p className="checkout-empty" role="status">{copy('上次订单还没有完成，可继续打开查看进度。','Your previous order is not finished. Continue to view its progress.')}</p>}
      </>}
      {view.kind === 'purchase' && client.hostedCheckoutAvailable && ready && !product && <div className="checkout-empty"><span className="checkout-symbol"><Stamp weight="duotone" size={28} aria-hidden /></span><h3>{copy('购买暂未开放','Purchasing is not available yet')}</h3><p>{copy('已有订单仍可在订单记录中查看。','Your existing orders remain available in order history.')}</p></div>}
      {view.kind === 'detail' && order && <>
        <section className="checkout-status" data-status={appleSubmitted ? 'pending' : orderIndicator(order)} role="status"><OrderStatusIcon order={order} pending={appleSubmitted} /><div><h3>{appleSubmitted ? copy('已提交退款申请','Refund requested') : label(order)}</h3><p>{detailMessage(order)}</p></div></section>
        <dl className="checkout-receipt">
          <div><dt>{copy('下单时间','Ordered')}</dt><dd>{new Date(order.createdAt).toLocaleString(zh ? 'zh-CN' : 'en', {dateStyle:'medium', timeStyle:'short'})}</dd></div>
          <div><dt>{copy('商品','Item')}</dt><dd>{orderProductName(order, zh)}</dd></div><div><dt>{copy('商品所含邮资','Postage included')}</dt><dd>{order.productSnapshot.units}</dd></div><div><dt>{copy('付款方式','Payment method')}</dt><dd>{order.channel === 'app-store' ? 'App Store' : order.channel === 'google-play' ? 'Google Play' : copy('收银台支付','Checkout')}</dd></div><div><dt>{copy('订单金额','Order total')}</dt><dd>{amount(order.price)}</dd></div>{order.paidAmount && <div><dt>{copy('实付金额','Amount paid')}</dt><dd>{amount(order.paidAmount)}</dd></div>}<div><dt>{copy('订单编号','Order number')}</dt><dd className="checkout-reference"><bdi>…{order.orderId.slice(-8)}</bdi></dd></div></dl>
        <RecordHelp kind="order" id={order.orderId} zh={zh} context={order.channel==='google-play'?context:undefined}/>
      </>}
      {view.kind === 'detail' && pendingElsewhere && <div className="checkout-error" role="status">
        {copy('另有一笔操作的结果还没有确认。', 'Another transaction still needs to be checked.')}
        <button className="checkout-text-action" disabled={busy} onClick={() => setView(pendingId ? { kind: 'detail', id: pendingId } : { kind: freePlay ? 'orders' : 'purchase' })}>
          {copy('查看上次操作', 'Review previous transaction')}
        </button>
      </div>}
      {busy && <p className="checkout-empty" role="status">{copy('正在查询…','Checking…')}</p>}
    </div>
    {view.kind === 'purchase' && product && <footer className="checkout-footer"><button className="checkout-primary btn-dark" disabled={busy || !!retryAt || !enabled && !recoveryProduct} onClick={() => void perform(async () => accept(await client.buy(product)))}>{busy ? copy('正在创建…','Creating…') : recoveryProduct ? copy('继续创建订单','Continue creating order') : copy('创建订单','Create order')}</button></footer>}
    {view.kind === 'detail' && order && <footer className="checkout-footer">
      {client.hostedCheckoutAvailable && order.channel !== 'google-play' && !pending && order.paymentState === 'awaiting_payment' && <button className="checkout-primary btn-dark" disabled={busy || !!retryAt} onClick={() => update('attempt')}>{copy('前往收银台付款','Continue to checkout')}</button>}
      {order.paymentState === 'confirming' && launch && <button className="checkout-primary btn-dark" disabled={busy} onClick={openPayment}>{copy('继续付款','Continue payment')}</button>}
      {order.paymentState === 'confirming' && !launch && <button className="checkout-primary btn-dark" disabled={busy} onClick={() => void perform(() => refreshOrder(order.orderId))}>{copy('查询支付结果','Check payment')}</button>}
      {['paid','closed'].includes(order.paymentState) && <button className="checkout-primary btn-dark" disabled={busy} onClick={() => void perform(async () => { await client.finishPurchase(order.orderId); if (active.current) onClose() })}>{copy('完成','Done')}</button>}
      <div className="checkout-secondary-actions">
        {cancelling && !error && <button disabled={busy} onClick={() => void perform(() => refreshOrder(order.orderId))}>{copy('查询原订单','Check original order')}</button>}
        {order.paymentState === 'confirming' && launch && <button disabled={busy} onClick={() => void perform(() => refreshOrder(order.orderId))}>{copy('查询支付结果','Check payment')}</button>}
        {!pending && order.paymentState === 'awaiting_payment' && <button disabled={busy} onClick={() => update('close')}>{copy('取消订单','Cancel order')}</button>}
        {order.appStoreStatus === 'ready' && appleStore() && !pending && (requested === order.orderId
          ? <button disabled={busy} onClick={() => void perform(() => refreshOrder(order.orderId))}>{copy('查询退款进度','Check refund status')}</button>
          : <button disabled={busy || play.busy} onClick={() => void perform(async () => {
            const submitted = await appleRefund(context, order.orderId)
            if (active.current && submitted) setRequested(order.orderId)
          })}>{copy('向 Apple 申请退款','Request a refund from Apple')}</button>)}
        {canRefund && <button disabled={refundBusy} onClick={() => setRefundReview(order)}>{copy('申请退款','Request refund')}</button>}
        {order.refund && <button disabled={busy} onClick={() => void perform(() => refreshOrder(order.orderId))}>{copy('查询退款进度','Check refund status')}</button>}
        {client.hostedCheckoutAvailable && resume === 'attempt' && !['paid','closed'].includes(order.paymentState) && <button disabled={busy} onClick={() => update('attempt')}>{copy('继续上次付款','Continue previous payment')}</button>}
        {cancelling && <button disabled={busy} onClick={() => update('close')}>{copy('继续取消订单','Continue cancellation')}</button>}
        {resume === 'refund' && (!order.refund || order.refund.status === 'failed') && order.playStatus !== 'refunded' && <button disabled={refundBusy} onClick={() => setRefundReview(order)}>{copy('继续申请退款','Continue refund request')}</button>}
      </div>
    </footer>}
  </ContextSheet>
}
