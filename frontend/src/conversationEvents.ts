// One connection per signed-in foreground app. Events are invalidations,
// never message data, permissions or acknowledgments of a user action.
export type ChatChange = 'ready' | 'disconnected' | 'messages' | 'jobs' | 'letters' | 'calls' | 'reset'
type Listener = (change: ChatChange) => void
export type ChatEvents = { readonly connected: boolean; listen: (fn: Listener) => () => void }

export function conversationEvents(sessionId: string) {
  let connected = false
  const listeners = new Set<Listener>()
  function emit(event: ChatChange) {
    for (const fn of [...listeners]) fn(event)
  }
  function start(revoked: () => void) {
    let stopped = false, attempt = 0, timer = 0
    let current: AbortController | undefined
    const visible = () => document.visibilityState !== 'hidden' && navigator.onLine !== false
    function stopStream() {
      window.clearTimeout(timer)
      const previous = current
      current = undefined
      previous?.abort()
      if (connected) { connected = false; if (!stopped) emit('disconnected') }
    }
    async function open() {
      if (current || stopped || !visible()) return
      window.clearTimeout(timer)
      const controller = new AbortController()
      current = controller
      const valid = () => !stopped && current === controller && !controller.signal.aborted
      let watchdog = 0
      const deadline = (ms: number) => {
        window.clearTimeout(watchdog)
        watchdog = window.setTimeout(() => controller.abort(), ms)
      }
      function deny() {
        stopped = true
        stopStream()
        revoked()
      }
      let unsupported = false
      try {
        deadline(12000)
        const response = await fetch('/v1/conversations/changes', {
          headers: { Accept: 'text/event-stream', 'X-Xijie-Expected-Session': sessionId },
          signal: controller.signal, redirect: 'error', credentials: 'same-origin', cache: 'no-store',
        })
        if (!valid()) return
        if (response.status === 401 || response.status === 403) { deny(); return }
        if (response.status !== 200 || !response.body || !/^text\/event-stream(?:;|$)/i.test(response.headers.get('Content-Type') ?? '')) {
          unsupported = [400,404,405,501].includes(response.status) || response.ok
          return
        }
        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        while (valid()) {
          const { value, done } = await reader.read()
          if (!valid() || done) break
          buffer += decoder.decode(value, { stream: true })
          const frames = buffer.split(/\r?\n\r?\n/)
          buffer = frames.pop()!
          if (buffer.length > 2048) break
          for (const frame of frames) {
            if (!valid() || frame.length > 2048) return
            const data = frame.split(/\r?\n/).find(line => line.startsWith('data:'))
            if (!data) continue
            const { type } = JSON.parse(data.slice(5))
            if (type === 'revoked') { deny(); return }
            if (type === 'ready' && !connected) {
              connected = true
              attempt = 0
              emit('ready') // close the read/subscribe gap, also on reconnect
            } else if (connected && ['messages','jobs','letters','reset','calls'].includes(type)) emit(type)
            else if (!connected || type !== 'ping') return
            deadline(50000)
          }
        }
      } catch { /* The existing read paths continue when a stream is unavailable. */ }
      finally {
        window.clearTimeout(watchdog)
        if (current === controller) {
          stopStream()
          if (!stopped && visible() && !unsupported) {
            const delay = Math.min(60000, 1500 * 2 ** Math.min(attempt++, 6))
            timer = window.setTimeout(open, delay + Math.floor(Math.random() * 500))
          }
        }
      }
    }
    const wake = () => { if (!visible()) stopStream(); else void open() }
    window.addEventListener('offline', stopStream)
    window.addEventListener('online', wake)
    window.addEventListener('pagehide', stopStream)
    window.addEventListener('pageshow', wake)
    document.addEventListener('visibilitychange', wake)
    void open()
    return () => {
      stopped = true
      stopStream()
      window.removeEventListener('offline', stopStream)
      window.removeEventListener('online', wake)
      window.removeEventListener('pagehide', stopStream)
      window.removeEventListener('pageshow', wake)
      document.removeEventListener('visibilitychange', wake)
    }
  }
  return {
    get connected() { return connected },
    listen(fn: Listener) { listeners.add(fn); return () => { listeners.delete(fn) } },
    start,
  }
}
