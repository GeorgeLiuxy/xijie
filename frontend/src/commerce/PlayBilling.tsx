import { createContext, useContext, useLayoutEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from 'react'
import { playStore } from './playCatalog'
import { isFreePlayRelease } from './freePlay'
import { PurchaseProvider } from './PurchaseEntry'
import { createPlayPayments, type PlayPayments, type PlayState } from './playPayments'
import type { OrderServiceContext } from './serviceOrders'

const Billing = createContext<PlayPayments | null>(null)
const empty: PlayState = { phase: 'idle', busy: false }
const inactive = () => empty
const ignore = () => () => {}

// Owned by the verified sign-in session, not the lifetime of a checkout sheet.
export function PlayBilling({ context, onChanged, children }: {
  context?: OrderServiceContext; onChanged: () => void; children: ReactNode
}) {
  const latest = useRef({ context, onChanged })
  latest.current = { context, onChanged }
  const client = useMemo(() => {
    const store = context && !isFreePlayRelease() && playStore()
    if (!context || !store) return null
    return createPlayPayments({ ...context, onUnauthorized: () => latest.current.context?.onUnauthorized() },
      store, () => latest.current.onChanged())
  }, [context?.accountId, context?.sessionId])

  // Retire a session synchronously on replacement, before a prepared Play
  // purchase can resume from an asynchronous native response.
  useLayoutEffect(() => {
    if (!client) return
    client.activate()
    let timer: number | undefined
    let failures = 0
    function sync() {
      window.clearTimeout(timer)
      if (document.visibilityState !== 'hidden' && navigator.onLine !== false) void client?.sync()
    }
    function erased(event: Event) {
      if ((event as CustomEvent<{ accountId?: string }>).detail?.accountId === context?.accountId)
        client?.erase()
    }
    const unsubscribe = client.subscribe(() => {
      const { phase, busy, retryAt } = client.snapshot()
      window.clearTimeout(timer)
      if (busy) return
      failures = phase === 'retry' ? failures + 1 : 0
      // The worker owns fulfillment even when this WebView goes away.
      const delay = retryAt ? Math.max(1, retryAt - Date.now()) : 0
      const wait = phase === 'retry' ? Math.max(delay, Math.min(120000, 2000 * 2 ** Math.min(failures, 6)))
        : phase === 'verifying' || phase === 'credited' ? 4000 : phase === 'pending' ? 30000 : delay
      if (wait) timer = window.setTimeout(() => {
        if (document.visibilityState !== 'hidden' && navigator.onLine !== false) void client.poll()
      }, wait)
    })
    document.addEventListener('visibilitychange', sync)
    window.addEventListener('online', sync)
    window.addEventListener('elynearPlayChanged', sync)
    window.addEventListener('xijie:private-drafts-erased', erased)
    sync()
    return () => {
      unsubscribe()
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', sync)
      window.removeEventListener('online', sync)
      window.removeEventListener('elynearPlayChanged', sync)
      window.removeEventListener('xijie:private-drafts-erased', erased)
      client.dispose()
    }
  }, [client])
  return <Billing.Provider value={client}><PurchaseProvider context={context}>{children}</PurchaseProvider></Billing.Provider>
}

export function usePlayBilling() {
  const client = useContext(Billing)
  const state = useSyncExternalStore(client?.subscribe ?? ignore, client?.snapshot ?? inactive)
  return { client, state }
}
