import { createContext, useContext, useEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from 'react'
import { isZh, useI18n } from '../i18n'
import { paymentOutstanding, usePlayBilling } from './playSession'
import { appleOffer, appleStore } from './appStore'
import { lookupPlayPrice, PriceChanged } from './playCatalog'
import { isFreePlayRelease } from './freePlay'
import { createCheckoutClient } from './serviceCheckout'
import { createOrdersClient, type OrderServiceContext } from './serviceOrders'

type Availability = 'checking' | 'open' | 'closed' | 'recover' | 'changed' | 'error'

// Only visible purchase entry points subscribe. A catalogue read never creates
// a quote, opens the store sheet or starts a payment.
function createAvailability(context: OrderServiceContext) {
  let state: Availability = 'checking'
  let cancel: (() => void) | undefined
  const observers = new Set<() => void>()
  function publish(value: Availability) {
    state = value
    observers.forEach(update => update())
  }
  function check() {
    if (cancel || !observers.size || document.visibilityState === 'hidden') return
    const client = createCheckoutClient(context)
    const orders = client.hostedCheckoutAvailable ? null : createOrdersClient(context)
    const controller = new AbortController()
    const timeout = window.setTimeout(() => finish('error'), 15000)
    cancel = () => {
      clearTimeout(timeout)
      controller.abort()
      client.dispose()
      orders?.dispose()
      cancel = undefined
    }
    function finish(value: Availability) {
      if (controller.signal.aborted) return
      cancel?.()
      publish(value)
    }
    async function read(): Promise<Availability> {
      if (orders && appleStore()) return await appleOffer(context, controller.signal) ? 'open' : 'closed'
      if (orders) {
        const price = await lookupPlayPrice(orders.playCatalog, controller.signal, undefined, true)
        return price?.priceMicros ? 'open' : 'closed'
      }
      if (client.purchase || client.pendingOrderId) return 'recover'
      return (await client.products()).purchasingEnabled ? 'open' : 'closed'
    }
    if (state === 'error' || state === 'changed') publish('checking')
    void read().then(finish, error => finish(error instanceof PriceChanged ? 'changed' : 'error'))
  }
  return {
    check,
    snapshot: () => state,
    subscribe(update: () => void) {
      observers.add(update)
      window.addEventListener('online', check)
      document.addEventListener('visibilitychange', check)
      check()
      return () => {
        observers.delete(update)
        if (observers.size) return
        cancel?.()
        state = 'checking'
        window.removeEventListener('online', check)
        document.removeEventListener('visibilitychange', check)
      }
    },
  }
}

const Catalog = createContext<ReturnType<typeof createAvailability> | null>(null)
const ignore = () => () => {}
const unavailable = () => 'closed' as const

export function PurchaseProvider({ context, children }: { context?: OrderServiceContext; children: ReactNode }) {
  const latest = useRef(context)
  latest.current = context
  const catalog = useMemo(() => context && !isFreePlayRelease() ? createAvailability({ ...context, onUnauthorized: () => latest.current?.onUnauthorized() }) : null,
    [context?.accountId, context?.sessionId])
  return <Catalog.Provider value={catalog ?? null}>{children}</Catalog.Provider>
}

export function usePurchaseEntry(enabled = true) {
  const provider = useContext(Catalog)
  const catalog = enabled ? provider : null
  const status = useSyncExternalStore(catalog?.subscribe ?? ignore, catalog?.snapshot ?? unavailable)
  const { client, state } = usePlayBilling()
  const payment = catalog && client && (paymentOutstanding(state.phase) || state.phase === 'consumed')
  const action = isFreePlayRelease() ? 'hidden' as const
    : payment ? 'progress' as const
    : client && state.busy ? 'checking' as const : status
  return { status: action, catalogStatus: status, retry: catalog?.check }
}

export function useRefreshAfterCheckout() {
  const catalog = useContext(Catalog)
  // The wallet stays mounted underneath the sheet. A finished order can
  // retire its recovery key, and the seller may have closed purchases.
  useEffect(() => () => catalog?.check(), [catalog])
}

export function PurchaseEntry({ onOpen, disabled, className, children }: {
  onOpen: () => void; className?: string; disabled?: boolean; children: ReactNode
}) {
  const zh = isZh(useI18n().lang)
  const { status, retry } = usePurchaseEntry()
  const { state } = usePlayBilling()
  if (status === 'hidden' || status === 'closed' || status === 'checking') return null
  function open() {
    if (status === 'changed' || status === 'error') { retry?.(); return }
    onOpen()
  }
  return <button type="button" className={className} disabled={disabled} onClick={open}>
    {status === 'changed' ? zh ? '价格有变，刷新价格' : 'Price changed · Refresh'
      : status === 'error' ? zh ? '重新查询邮资商品' : 'Retry loading postage'
      : status === 'progress' && (state.phase === 'credited' || state.phase === 'consumed') ? zh ? '查看到账记录' : 'View receipt'
      : status === 'progress' ? zh ? '查看付款进度' : 'View payment progress'
      : status === 'recover' ? zh ? '查看上次订单' : 'Review previous order' : children}
  </button>
}
