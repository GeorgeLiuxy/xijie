import { createContext, useContext, useSyncExternalStore } from 'react'
import type { PlayPayments, PlayState } from './playPayments'

export const Billing = createContext<PlayPayments | null>(null)
const empty: PlayState = { phase: 'idle', busy: false }
const inactive = () => empty
const ignore = () => () => {}

export function usePlayBilling() {
  const client = useContext(Billing)
  const state = useSyncExternalStore(client?.subscribe ?? ignore, client?.snapshot ?? inactive)
  return { client, state }
}

// The wallet, order history and gift picker must all expose the same action,
// even while the seller's catalogue is offline or closed.
export function paymentOutstanding(phase: PlayState['phase']) {
  return ['opening', 'pending', 'verifying', 'retry', 'review', 'mismatch', 'credited'].includes(phase)
}
