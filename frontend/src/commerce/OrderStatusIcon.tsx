import { Check, Clock, WarningCircle } from '@phosphor-icons/react'
import type { OrderView } from './serviceOrders'

// Payment can remain "paid" throughout the entire refund lifecycle.
export function orderIndicator(order: OrderView) {
  if (order.appStoreStatus === 'review' || order.playStatus === 'review' || order.playStatus === 'confirming') return 'pending'
  if (order.appStoreStatus === 'refunded' || order.playStatus === 'refunded' || order.playStatus === 'partial') return 'refunded'
  if (order.refund) {
    if (order.refund.status === 'failed' || order.refund.status === 'refunded') return order.refund.status
    return 'pending'
  }
  if (order.paymentState === 'closed') return 'cancelled'
  return order.paymentState === 'paid' ? 'fulfilled' : 'pending'
}

export function OrderStatusIcon({ order, pending }: { order: OrderView; pending?: boolean }) {
  const status = pending ? 'pending' : orderIndicator(order)
  return <span className="checkout-symbol">
    {status === 'pending' ? <Clock weight="duotone" size={28} aria-hidden />
      : status === 'cancelled' || status === 'failed' ? <WarningCircle weight="duotone" size={28} aria-hidden />
      : <Check size={28} weight="bold" aria-hidden />}
  </span>
}
