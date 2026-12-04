import { useEffect, useRef, type RefObject } from 'react'

type BackHandler = () => boolean
type NativeWindow = Window & {
  Capacitor?: { isNativePlatform?: () => boolean }
  __xijieNativeBack?: BackHandler
}
type Entry = {
  order: number
  priority: number
  current: { handler: BackHandler; elementRef?: RefObject<HTMLElement | null> }
}

const entries = new Set<Entry>()
let order = 0

export function isNativeRuntime(): boolean {
  if (typeof window === 'undefined') return false
  try { return (window as NativeWindow).Capacitor?.isNativePlatform?.() === true } catch { return false }
}

function dispatch(): boolean {
  const stack = [...entries].sort((a, b) => b.priority - a.priority || b.order - a.order)
  for (const entry of stack) {
    if (!entries.has(entry)) continue
    const { handler, elementRef } = entry.current
    if (elementRef) {
      const element = elementRef.current
      if (!element?.isConnected || element.closest('[hidden], [inert]')) continue
    }
    try {
      if (handler()) return true
    } catch (error) {
      // Do not exit the app or close another layer after a handler failed.
      console.error('Native back handler failed', error)
      return true
    }
  }
  return false
}

// Opted-in editors share one same-document history entry, including nested sheets.
// No draft, phone number or other application data is written to browser history.
const stepKey = '__xijieEditStep'
const browserSteps = new Set<symbol>()
let stepArmed = false
let removingStep = false
let listening = false

function syncBrowserStep() {
  if (removingStep) return
  if (browserSteps.size) {
    if (!listening) {
      window.addEventListener('popstate', onBrowserBack)
      listening = true
    }
    if (!history.state?.[stepKey]) {
      history.pushState({ ...history.state, [stepKey]: true }, '')
    }
    stepArmed = true
  } else if (stepArmed && history.state?.[stepKey]) {
    // The user closed the editor with its on-screen control.
    removingStep = true
    history.back()
  } else if (listening) {
    window.removeEventListener('popstate', onBrowserBack)
    listening = false
    stepArmed = false
  }
}

function onBrowserBack(event: PopStateEvent) {
  if (event.state?.[stepKey]) return
  const handleBack = stepArmed && !removingStep && browserSteps.size > 0
  stepArmed = false
  removingStep = false
  if (handleBack) dispatch()
  // Let React apply the close/step change before deciding whether another
  // Back press belongs to this editor or to the preceding website.
  window.setTimeout(syncBrowserStep, 0)
}

export function useBrowserBackStep(enabled: boolean) {
  useEffect(() => {
    if (!enabled || isNativeRuntime()) return
    const step = Symbol()
    browserSteps.add(step)
    queueMicrotask(syncBrowserStep)
    return () => {
      browserSteps.delete(step)
      queueMicrotask(syncBrowserStep)
    }
  }, [enabled])
}

/** Active editors on the web and the native host both use the frontmost handler. */
export function useNativeBack(handler: BackHandler, enabled = true, priority = 0, elementRef?: RefObject<HTMLElement | null>) {
  const latest = useRef({ handler, elementRef })
  latest.current = { handler, elementRef }
  useEffect(() => {
    if (!enabled) return
    const entry: Entry = {
      order: ++order,
      priority,
      get current() { return latest.current },
    }
    entries.add(entry)
    const host = window as NativeWindow
    if (isNativeRuntime()) host.__xijieNativeBack = dispatch
    return () => {
      entries.delete(entry)
      if (!entries.size && host.__xijieNativeBack === dispatch) delete host.__xijieNativeBack
    }
  }, [enabled, priority])
}
