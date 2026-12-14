import { useEffect } from 'react'
import { clientInfo, platform } from './platform'
import { dailyKey, observeConsent, permitted } from './consent'

type Issue = 'campaign_fetch' | 'campaign_image' | 'theme_fetch' | 'panorama_load' | 'runtime' | 'promise'
type Pending = { day: string; eventId: string; issue: Issue | null; attempts: number }
const day = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)
const interval = 15 * 60_000
let notify: ((issue: Issue) => void) | undefined

function instance(today: string, accountId?: string) {
  const key = dailyKey(accountId)
  let value = localStorage.getItem(key) || ''
  if (!value.startsWith(today + '/') || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value.slice(11))) {
    value = today + '/' + crypto.randomUUID()
    localStorage.setItem(key, value)
  }
  return value.slice(11)
}

export function reportIssue(issue: Issue) {
  notify?.(issue)
}

// undefined pauses reporting while identity is unresolved or being changed.
// null denotes a guest. A preview fixture never supplies an authenticated session.
export function useClientActivity(session: string | null | undefined, accountId?: string) {
  useEffect(() => {
    if (import.meta.env.VITE_XIJIE_OPERATIONS_STATS === '1' && session !== undefined) {
      if (!!accountId !== !!session) return
      let stop: (() => void) | undefined
      const sync = () => {
        if (permitted(accountId)) stop ??= startReporting(session, accountId)
        else {
          stop?.()
          stop = undefined
        }
      }
      const unobserve = observeConsent(sync)
      sync()
      return () => { unobserve(); stop?.() }
    }
  }, [session, accountId])
}

function startReporting(session: string | null, accountId?: string) {
  if (typeof window.crypto?.randomUUID !== 'function') return
  const name = platform()
  if (!name) return
  const info = clientInfo(name)
  const queue: Pending[] = []
  const recent = new Map<Issue, number>()
  let stopped = false
  let sending = false
  let active: AbortController | undefined
  let retry: number | undefined
  let lastDay = ''
  let lastTime = 0

  async function flush() {
    if (stopped || sending || document.hidden || !navigator.onLine || !queue.length) return
    clearTimeout(retry)
    sending = true
    const item = queue[0]
    let again = false
    let timeout: number | undefined
    try {
      const version = await info
      if (stopped || item.day !== day() || !permitted(accountId)) return
      if (document.hidden || !navigator.onLine) { again = true; return }
      const headers: Record<string, string> = { 'Content-Type': 'application/json' }
      if (session) headers['X-Xijie-Expected-Session'] = session
      active = new AbortController()
      timeout = window.setTimeout(() => active?.abort(), 5000)
      item.attempts++
      const response = await fetch('/v1/operations/activity', {
        method: 'POST', headers, credentials: session ? 'same-origin' : 'omit',
        mode: 'same-origin', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store', signal: active.signal,
        body: JSON.stringify({
          eventId: item.eventId, instance: instance(item.day, accountId), platform: name, ...version,
          webRevision: import.meta.env.VITE_XIJIE_WEB_REVISION, issue: item.issue,
        }),
      })
      again = response.status >= 500 || response.status === 408 || response.status === 429
    } catch { again = true }
    finally {
      clearTimeout(timeout)
      sending = false
      active = undefined
      if (!stopped) {
        if (again && item.attempts < 4 && item.day === day()) {
          retry = window.setTimeout(flush, 2000 * 4 ** Math.max(0, item.attempts - 1))
        } else {
          queue.shift()
          void flush()
        }
      }
    }
  }

  function observe(issue: Issue | null = null) {
    if (stopped || document.hidden) return
    const now = Date.now(), today = day()
    if (issue && now - (recent.get(issue) ?? 0) < 60_000) return
    if (queue.length < 12 && (issue || lastDay !== today || now - lastTime >= interval)) {
      if (issue) recent.set(issue, now)
      queue.push({ issue, day: today, attempts: 0, eventId: crypto.randomUUID() })
      lastDay = today
      lastTime = now
    }
    void flush()
  }
  const resume = () => observe()
  const error = () => observe('runtime')
  const rejection = () => observe('promise')
  notify = observe
  window.addEventListener('online', resume)
  window.addEventListener('pageshow', resume)
  window.addEventListener('error', error)
  window.addEventListener('unhandledrejection', rejection)
  document.addEventListener('visibilitychange', resume)
  const pulse = window.setInterval(resume, interval)
  resume()
  return () => {
    stopped = true
    notify = undefined
    clearInterval(pulse)
    clearTimeout(retry)
    active?.abort()
    window.removeEventListener('online', resume)
    window.removeEventListener('pageshow', resume)
    window.removeEventListener('error', error)
    window.removeEventListener('unhandledrejection', rejection)
    document.removeEventListener('visibilitychange', resume)
  }
}
