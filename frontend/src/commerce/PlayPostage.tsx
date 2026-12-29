import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { isZh, useI18n } from '../i18n'
import { checkoutPause, createOrdersClient, type OrderServiceContext } from './serviceOrders'
import { lookupPlayPrice, type StorePrice } from './playCatalog'
import { RecordHelp } from './RecordHelp'
import { usePlayBilling } from './PlayBilling'
import type { PlayState } from './playPayments'

export function playProgressMessage(phase: PlayState['phase'], zh: boolean, retryAt?: number) {
  return {
    idle: '',
    clear: zh ? '未查到待处理的购买，已完成的交易可在订单记录中查看。' : 'No outstanding purchases. Completed purchases are in Order history.',
    opening: zh ? '正在打开 Google Play…' : 'Opening Google Play…',
    verifying: zh ? '正在核对付款，请勿重复购买。' : 'Checking payment. Please don’t pay again.',
    pending: zh ? 'Google Play 正在等待付款，完成后邮资会自动到账。' : 'Payment is pending in Google Play. Postage will be added once confirmed.',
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

export function PlayPostage({ context, onOrder }: { context: OrderServiceContext; onOrder: (id: string) => void }) {
  const zh = isZh(useI18n().lang)
  const { client: billing, state } = usePlayBilling()
  const launch = useRef<AbortController | null>(null)
  useLayoutEffect(() => () => launch.current?.abort(), [billing])
  const [retry, setRetry] = useState(0)
  const [price, setPrice] = useState<StorePrice | 'loading' | 'error' | null>('loading')
  const latest = useRef(context)
  latest.current = context
  useEffect(() => {
    const client = createOrdersClient({ ...context, onUnauthorized: () => latest.current.onUnauthorized() })
    const controller = new AbortController()
    let active = true
    setPrice('loading')
    const timeout = window.setTimeout(() => {
      controller.abort()
      if (active) setPrice('error')
    }, 15000)
    void lookupPlayPrice(client.playCatalog, controller.signal)
      .then(value => { if (active && !controller.signal.aborted) setPrice(value) })
      .catch(() => { if (active) setPrice('error') })
      .finally(() => window.clearTimeout(timeout))
    return () => {
      active = false
      window.clearTimeout(timeout)
      controller.abort()
      client.dispose()
    }
  }, [context.accountId, context.sessionId, retry])

  const message = playProgressMessage(state.phase, zh, state.retryAt)
  const refresh = () => { setRetry(n => n + 1); void billing?.sync(true) }
  const paused = state.retryAt && ['consumed','cancelled','refunded'].includes(state.phase)
  const canBuy = !paused && billing && price && typeof price === 'object' && price.priceMicros
    && ['idle', 'clear', 'consumed', 'cancelled', 'refunded'].includes(state.phase)
  return <>
  {price === 'loading' ? <p role="status" className="checkout-empty">{zh ? '正在读取商店价格…' : 'Checking store prices…'}</p>
  : price === 'error' ? <div className="checkout-empty">
    <p role="status">{zh ? '暂时无法读取商店价格。' : 'Store prices are temporarily unavailable.'}</p>
    <button className="checkout-text-action" type="button" onClick={refresh}>{zh ? '重新读取' : 'Try again'}</button>
  </div>
  : !price ? <div className="checkout-empty" role="status">
    <h3>{zh ? '暂未开放购买' : 'Purchases are unavailable'}</h3>
    <p>{zh ? '已拥有的邮资仍可使用，也可以查看订单记录。' : 'You can still use your postage and review past orders.'}</p>
  </div>
  : <div className="checkout-product" role="status">
    <div><h3>{zh ? `${price.units} 邮资` : `${price.units} postage`}</h3>
      <p>{price.priceMicros ? (zh ? 'Google Play · 可用于寄送虚拟礼物' : 'Google Play · For sending virtual gifts')
        : (zh ? 'Google Play · 暂未开放购买' : 'Google Play · Not yet available to buy')}</p></div>
    <strong><bdi>{price.formattedPrice}</bdi></strong>
  </div>}
  {billing && <div className="play-checkout">
    {message && <p role="status">{message}</p>}
    {paused && <p role="status">{checkoutPause(zh, state.retryAt)}</p>}
    {canBuy && typeof price === 'object' && price && <button type="button" className="checkout-primary btn-dark" disabled={state.busy}
      onClick={() => {
        const controller = new AbortController()
        launch.current = controller
        void billing.buy(price, controller.signal)
      }}>{zh ? '通过 Google Play 购买' : 'Buy with Google Play'}</button>}
    <div>
      {state.orderId && <button type="button" className="checkout-text-action" onClick={() => onOrder(state.orderId!)}>{zh ? '查看订单' : 'View order'}</button>}
      {['changed','unavailable'].includes(state.phase) ? price !== 'error' &&
        <button className="checkout-text-action" type="button" disabled={state.busy} onClick={refresh}>{zh ? '重新读取' : 'Refresh'}</button>
        : <button className="checkout-text-action" type="button" disabled={state.busy} onClick={() => void billing.sync(true)}>
          {state.busy ? (zh ? '处理中…' : 'Checking…') : (zh ? '查询未完成的购买' : 'Check unfinished purchases')}
        </button>}
    </div>
    {state.purchaseId && <RecordHelp kind="purchase" id={state.purchaseId} zh={zh} context={context}/>}
  </div>}
  </>
}
