// Android can switch default routes without WebView updating navigator.onLine.
// A response to a scoped read is evidence of reachability only. It never
// grants access and we never dispatch a synthetic browser 'online' event.
export const routeChanged = 'xijie:network-change'
export const serviceReached = 'xijie:service-reached'
let reached = false
export function offlineHint() {
  return globalThis.navigator?.onLine === false && !reached
}
export function recordReachability() {
  const recover = offlineHint()
  reached = globalThis.navigator?.onLine === false
  if (recover) window.dispatchEvent(new Event(serviceReached))
}
export function watchNetworkHints() {
  const reset = () => { reached = false }
  window.addEventListener('offline', reset)
  window.addEventListener('online', reset)
  window.addEventListener(routeChanged, reset)
  return () => {
    window.removeEventListener('offline', reset)
    window.removeEventListener('online', reset)
    window.removeEventListener(routeChanged, reset)
    reset()
  }
}

export function readDelay(failures: number) {
  return Math.min(30000, 1000 * 2 ** Math.min(5, failures)) + Math.floor(Math.random() * 400)
}
export function transientRead(status: number) {
  return status === 0 || status === 408 || status === 429 || status >= 500 && status !== 501
}
export function readNotBefore(response: Response) {
  if (response.status !== 429 && response.status !== 503) return 0
  const raw = response.headers?.get('Retry-After')?.trim() ?? ''
  const now = Date.now()
  const delay = /^\d{1,10}$/.test(raw) ? Number(raw) * 1000
    : /^[A-Z][a-z]{2}, .{20,30} GMT$/.test(raw) ? Date.parse(raw) - now : NaN
  if (!Number.isFinite(delay)) return response.status === 429 ? now + 5000 : 0
  return now + Math.min(86400000, Math.max(1000, delay))
}

// Use only with idempotent reads. All wakes share one timer and one active
// read. A route change may bypass local backoff, never a server deadline.
export type ReadOutcome = 'done' | 'stop' | { retryAt?: number }
export function foregroundReads(
  read: (signal: AbortSignal) => Promise<ReadOutcome>,
  options: { initial?: boolean; offline?: boolean; onError?: (reason: unknown) => ReadOutcome } = {},
) {
  let timer: number | undefined
  let pending: AbortController | undefined
  let failures = 0
  let paused = false
  let disposed = false
  let notBefore = 0
  const visible = () => document.visibilityState !== 'hidden' && (options.offline || !offlineHint())
  const cancel = () => {
    window.clearTimeout(timer)
    pending?.abort()
    pending = undefined
  }
  const schedule = (delay = 0) => {
    window.clearTimeout(timer)
    if (disposed || paused || pending || !visible()) return
    const wait = Math.max(delay, notBefore - Date.now())
    if (wait > 0) timer = window.setTimeout(run, Math.min(2147483647, wait))
    else void run()
  }
  async function run() {
    if (disposed || paused || pending || !visible()) return
    if (notBefore > Date.now()) return schedule()
    const controller = new AbortController()
    pending = controller
    let result: ReadOutcome
    try { result = await read(controller.signal) }
    catch (error) {
      if (controller.signal.aborted) return
      result = options.onError?.(error) ?? 'stop'
    }
    if (disposed || controller.signal.aborted || pending !== controller) return
    pending = undefined
    if (result === 'stop') paused = true
    else if (result === 'done') { failures = 0; notBefore = 0 }
    else {
      notBefore = result.retryAt ?? 0
      schedule(readDelay(failures++))
    }
  }
  const wake = () => { if (!visible()) cancel(); else schedule() }
  const changed = () => {
    if (!visible()) { cancel(); return }
    // Retire a request attached to the previous network. Ignore its late result.
    cancel()
    schedule(180)
  }
  window.addEventListener(routeChanged, changed)
  window.addEventListener('online', wake)
  window.addEventListener('offline', changed)
  window.addEventListener('pageshow', wake)
  window.addEventListener('pagehide', cancel)
  window.addEventListener('focus', wake)
  if (!options.offline) window.addEventListener(serviceReached, wake)
  document.addEventListener('visibilitychange', wake)
  if (options.initial !== false) schedule()
  return {
    retry: () => { paused = false; schedule() },
    // An explicit change of authorization supersedes even a successful pending response.
    invalidate: () => { cancel(); paused = false; failures = 0; schedule() },
    stop() {
      disposed = true
      cancel()
      window.removeEventListener(routeChanged, changed)
      window.removeEventListener('online', wake)
      window.removeEventListener('offline', changed)
      window.removeEventListener('pageshow', wake)
      window.removeEventListener('pagehide', cancel)
      window.removeEventListener('focus', wake)
      if (!options.offline) window.removeEventListener(serviceReached, wake)
      document.removeEventListener('visibilitychange', wake)
    },
  }
}
