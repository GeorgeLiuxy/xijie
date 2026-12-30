import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { isZh, useI18n } from '../i18n'
import { checkoutPause, createOrdersClient, type OrderServiceContext } from './serviceOrders'
import { paymentOutstanding } from './playSession'
import { useGiftService } from '../gifts/giftServiceContext'
import { appleOffer, appleStore } from './appStore'
import { lookupPlayPrice, PriceChanged, type StorePrice } from './playCatalog'
import { RecordHelp } from './RecordHelp'
import { usePlayBilling } from './PlayBilling'
import type { PlayState } from './playPayments'

export function playProgressMessage(phase: PlayState['phase'], zh: boolean, retryAt?: number) {
  const store = appleStore() ? 'App Store' : 'Google Play'
  return {
    idle: '',
    clear: zh ? '未查到待处理的购买，已完成的交易可在订单记录中查看。' : 'No outstanding purchases. Completed purchases are in Order history.',
    opening: zh ? '正在打开 ' + store + '…' : 'Opening ' + store + '…',
    verifying: zh ? '正在核对付款，请勿重复购买。' : 'Checking payment. Please don’t pay again.',
    pending: store === 'App Store'
      ? zh ? '正在等待 Apple 确认。完成后邮资会自动到账。' : 'Waiting for Apple. Postage will be added once confirmed.'
      : zh ? 'Google Play 正在等待付款，完成后邮资会自动到账。' : 'Payment is pending in Google Play. Postage will be added once confirmed.',
    credited: zh ? '邮资已到账，正在完成商店确认。' : 'Postage added. Finishing confirmation with Google Play.',
    consumed: zh ? '邮资已到账。' : 'Postage added.',
    cancelled: zh ? '本次购买已取消。' : 'Purchase cancelled.',
    refunded: zh ? '退款已确认。' : 'Refund confirmed.',
    review: zh ? '这笔付款需要进一步核对，请勿重复购买。' : 'Your payment is under review. Please don’t pay again.',
    retry: zh ? '暂时无法确认付款结果，请先查询进度。' : 'Payment status is unavailable. Check before purchasing again.',
    limited: checkoutPause(zh, retryAt),
    unavailable: zh ? '暂时无法购买，请稍后重新读取商店信息。' : 'Purchasing is unavailable. Refresh store details later.',
    changed: zh ? '商店价格有变，请重新读取。' : 'The price changed. Refresh the store information.',
    mismatch: zh ? '这笔购买与当前账号不匹配，请切换到购买时的账号。' : 'This purchase belongs to another account. Sign in with the original account.',
  }[phase]
}

export function PlayPostage({ context, onOrder, onDone }: { context: OrderServiceContext; onOrder: (id: string) => void; onDone: () => void }) {
  const zh = isZh(useI18n().lang)
  const { client: billing, state } = usePlayBilling()
  const gifts = useGiftService()
  const apple = appleStore()
  const store = apple ? 'App Store' : 'Google Play'
  const settled = state.phase === 'credited' || state.phase === 'consumed'
  const progress = paymentOutstanding(state.phase) || settled
  const recordsOff = gifts?.status === 'error' && ['GIFT_STORAGE_PERMISSION_REQUIRED', 'GIFT_PERMISSION_REQUIRED'].includes(gifts.error ?? '')
  const launch = useRef<AbortController | null>(null)
  useLayoutEffect(() => () => launch.current?.abort(), [billing])
  const [retry, setRetry] = useState(0)
  const [price, setPrice] = useState<StorePrice | 'loading' | 'error' | 'changed' | null>('loading')
  const latest = useRef(context)
  latest.current = context
  useEffect(() => {
    if (progress) return
    const client = createOrdersClient({ ...context, onUnauthorized: () => latest.current.onUnauthorized() })
    const controller = new AbortController()
    let active = true
    setPrice('loading')
    const timeout = window.setTimeout(() => {
      controller.abort()
      if (active) setPrice('error')
    }, 15000)
    const offer = apple ? appleOffer(context, controller.signal, apple)
      : lookupPlayPrice(client.playCatalog, controller.signal, undefined, true)
    void offer
      .then(value => { if (active && !controller.signal.aborted) setPrice(value) })
      .catch(error => { if (active && !controller.signal.aborted) setPrice(error instanceof PriceChanged ? 'changed' : 'error') })
      .finally(() => window.clearTimeout(timeout))
    return () => {
      active = false
      window.clearTimeout(timeout)
      controller.abort()
      client.dispose()
    }
  }, [context.accountId, context.sessionId, retry, progress])
  useEffect(() => {
    if (price !== 'error' || progress) return
    const recover = () => { if (document.visibilityState !== 'hidden') setRetry(n => n + 1) }
    window.addEventListener('online', recover)
    document.addEventListener('visibilitychange', recover)
    return () => {
      window.removeEventListener('online', recover)
      document.removeEventListener('visibilitychange', recover)
    }
  }, [progress, price])

  const message = playProgressMessage(state.phase, zh, state.retryAt)
  const refresh = () => { setRetry(n => n + 1); void billing?.sync(true) }
  const finish = () => {
    if (state.phase === 'consumed' && state.orderId) billing?.dismissCredit(state.orderId)
    onDone()
  }
  const paused = state.retryAt && ['consumed','cancelled','refunded'].includes(state.phase)
  const canBuy = !paused && billing && price && typeof price === 'object' && price.priceMicros
    && ['idle', 'clear', 'cancelled', 'refunded'].includes(state.phase)
  return <>
  {progress || state.phase === 'changed' || state.phase === 'unavailable' ? null : price === 'loading' ? <p role="status" className="checkout-empty">{zh ? '正在读取商店价格…' : 'Checking store prices…'}</p>
  : price === 'changed' || price === 'error' ? <div className="checkout-empty">
    <p role="status">{price === 'changed' ? playProgressMessage('changed', zh) : zh ? '暂时无法读取商店价格。' : 'Store prices are temporarily unavailable.'}</p>
    <button className="checkout-text-action" type="button" onClick={refresh}>{zh ? '重新读取' : 'Try again'}</button>
  </div>
  : !price ? <div className="checkout-empty" role="status">
    <h3>{zh ? '暂未开放购买' : 'Purchases are unavailable'}</h3>
    <p>{zh ? '已拥有的邮资仍可使用，也可以查看订单记录。' : 'You can still use your postage and review past orders.'}</p>
  </div>
  : <div className="checkout-product" role="status">
    <div><h3>{zh ? `${price.units} 邮资` : `${price.units} postage`}</h3>
      <p>{store} · {price.priceMicros ? (zh ? '可用于寄送虚拟礼物' : 'For sending virtual gifts')
        : (zh ? '暂未开放购买' : 'Not yet available to buy')}</p></div>
    <strong><bdi>{price.formattedPrice}</bdi></strong>
  </div>}
  {billing && <div className="play-checkout">
    {message && state.phase !== 'consumed' && <p role="status">{message}</p>}
    {settled && <div className="my-4 rounded-2xl bg-cloud px-4 py-4 text-center">
      <strong role="status" className="block text-xl text-ink">{zh ? '+40 邮资' : '+40 postage'}</strong>
      {gifts?.status === 'ready' && <p className="mt-2 text-sm text-ink-soft">
        {zh ? '当前可用邮资 ' + gifts.state.credits : 'Available balance · ' + gifts.state.credits}</p>}
      {gifts && gifts.status !== 'ready' && <p className="mt-2 text-sm text-ink-soft">
        {recordsOff ? zh ? '可在订单查看收据。开启赠礼记录后即可查看余额、寄出礼物。' : 'Your receipt is in Order history. Enable gift records to see your balance and send gifts.'
          : zh ? '余额待更新，可先查看订单。' : 'Your balance is updating. You can check your receipt now.'}</p>}
    </div>}
    {settled && <button type="button" className="checkout-primary btn-dark" onClick={finish}>{zh ? '完成' : 'Done'}</button>}
    {canBuy && gifts && gifts.status !== 'ready' && <p className="text-sm text-ink-soft">
      {recordsOff ? zh ? '查看余额和寄礼需要开启赠礼记录。订单和收据始终可以单独查看。'
        : 'Gift records are off. You’ll need them to see your balance and send gifts. Orders and receipts are available separately.'
        : zh ? '当前无法显示余额。付款后可在订单记录查看收据。' : 'Your balance is unavailable. Receipts will appear in Order history.'}
    </p>}
    {paused && <p role="status">{checkoutPause(zh, state.retryAt)}</p>}
    {canBuy && typeof price === 'object' && price && <button type="button" className="checkout-primary btn-dark" disabled={state.busy}
      onClick={() => {
        const controller = new AbortController()
        launch.current = controller
        void billing.buy(price, controller.signal)
      }}>{zh ? '通过 ' + store + ' 购买' : apple ? 'Buy on the App Store' : 'Buy with Google Play'}</button>}
    <div>
      {state.orderId && <button type="button" className="checkout-text-action" onClick={() => onOrder(state.orderId!)}>{zh ? '查看订单' : 'View order'}</button>}
      {!settled && (['changed','unavailable'].includes(state.phase) ?
        <button className="checkout-text-action" type="button" disabled={state.busy} onClick={refresh}>{zh ? '重新读取' : 'Refresh'}</button>
        : <button className="checkout-text-action" type="button" disabled={state.busy} onClick={() => void billing.sync(true)}>
          {state.busy ? (zh ? '处理中…' : 'Checking…') : (zh ? '查询未完成的购买' : 'Check unfinished purchases')}
        </button>)}
    </div>
    {state.purchaseId && <RecordHelp kind="purchase" id={state.purchaseId} zh={zh} context={context}/>}
  </div>}
  </>
}
