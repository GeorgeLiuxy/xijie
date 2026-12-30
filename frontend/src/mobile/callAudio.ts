type Bridge = {
  getPlatform?(): string
  isNativePlatform?(): boolean
  isPluginAvailable?(plugin: string): boolean
  nativePromise(plugin: string, method: string, args: object): Promise<unknown>
}
export type OutputRoute = {route:'receiver'|'speaker'|'external'; switchable:boolean}

function output(value: unknown) {
  const next = value as OutputRoute
  if (!next || !['receiver','speaker','external'].includes(next.route) || typeof next.switchable !== 'boolean')
    throw Error('Audio route unavailable')
  return {route: next.route, switchable: next.switchable && next.route !== 'external'}
}

// Called only after getUserMedia returns the requested microphone. Route
// changes never request a permission or start microphone capture themselves.
export function callAudio(signal: AbortSignal, update: (route: OutputRoute) => void, interrupt: () => void,
                          cap = (window as Window & {Capacitor?:Bridge}).Capacitor) {
  if (signal.aborted || !cap?.isNativePlatform?.() || !['android','ios'].includes(cap.getPlatform?.() ?? '')
    || !cap.isPluginAvailable?.('CallAudio') || typeof cap.nativePromise !== 'function') return
  const id = crypto.randomUUID()
  let closed = false, busy = false
  const native = (method: string, extras = {}) => cap.nativePromise('CallAudio', method, {id,...extras})
  function close() {
    if (closed) return
    closed = true
    window.removeEventListener('xijie:call-audio', changed)
    signal.removeEventListener('abort', close)
    void native('end').catch(() => {})
  }
  function changed(e: Event) {
    const detail = (e as CustomEvent<OutputRoute & {id:string; interrupted?:boolean}>).detail
    if (closed || !detail || id !== detail.id) return
    if (detail.interrupted) { close(); interrupt(); return }
    try { update(output(detail)) } catch { close(); interrupt() }
  }
  window.addEventListener('xijie:call-audio', changed)
  signal.addEventListener('abort', close, {once:true})
  async function apply(method: 'begin'|'select', speaker?: boolean) {
    if (closed || busy) return
    busy = true
    let timer: number | undefined
    try {
      const value = await Promise.race([
        native(method, speaker === undefined ? {} : {speaker}),
        new Promise<never>((_,reject) => { timer = window.setTimeout(() => reject(Error('Route timeout')), 4000) }),
      ])
      if (!closed) update(output(value))
    } catch {
      if (!closed) { close(); interrupt() }
    } finally {
      busy = false
      window.clearTimeout(timer)
    }
  }
  return {start: () => apply('begin'), speaker: (enabled:boolean) => apply('select',enabled), close}
}
