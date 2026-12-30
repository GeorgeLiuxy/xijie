import { visibleCompanionText } from '../../../backend/runtime/companion-safety.mjs'
import { useCallback, useEffect, useRef, useState } from 'react'
import { WORLD_IDS, type WorldId } from '../i18n'
import type { IdentitySession } from '../auth/useIdentitySession'
import type { ConversationSummary } from '../serviceConversations'
import type { Person } from '../model'
import type { WorldCard } from '../servicePeople'
import { isNativeRuntime } from './back'

// A display projection, never an IdentitySession, service Person, or writable chat.
export type HomeRow = { name: string; world: WorldId; group: boolean; preview: string; self?: true; at?: number; personId?: string; conversationId?: string }
type Owner = { accountId: string; sessionId: string; expiresAt: number }
export type HomeSnapshot = Owner & { version: 1; rows: HomeRow[]; savedAt: number }
type Session = { accountId: string; id: string; expiresAt: string }
type Bridge = { nativePromise(plugin: string, method: string, options: object): Promise<{ snapshot?: string; binding?: string; sessionPresent?: boolean }> }
const maxRows = 200
const id = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
async function native(method: 'read' | 'clear' | 'bind' | 'write', data: object = {}) {
  return (window as Window & { Capacitor?: Bridge }).Capacitor!.nativePromise('OfflineHome', method, data)
}

export function decodeHome(raw?: string): HomeSnapshot | null {
  if (!raw || raw.length > 524288) return null
  try {
    const v: HomeSnapshot = JSON.parse(raw)
    if (v.version !== 1 || typeof v.accountId !== 'string' || !id.test(v.accountId)
      || typeof v.sessionId !== 'string' || !id.test(v.sessionId) || !Number.isSafeInteger(v.expiresAt)
      || v.expiresAt <= Date.now() || !Number.isSafeInteger(v.savedAt) || v.savedAt > v.expiresAt || v.savedAt <= 0
      || !Array.isArray(v.rows) || v.rows.length > maxRows || !v.rows.every(row =>
        typeof row.name === 'string' && row.name.length <= 160 && WORLD_IDS.includes(row.world)
        && typeof row.group === 'boolean' && typeof row.preview === 'string' && row.preview.length <= 320
        && (row.self === undefined || row.self === true)
        && (row.personId === undefined || !row.group && typeof row.personId === 'string' && id.test(row.personId))
        && (row.conversationId === undefined || !!row.personId && typeof row.conversationId === 'string' && id.test(row.conversationId))
        && (row.at === undefined || Number.isSafeInteger(row.at) && Number.isFinite(new Date(row.at).getTime())))) return null
    for (const row of v.rows) if (!row.self) row.preview = visibleCompanionText(row.preview)
    return v
  } catch { return null }
}

export function sameHome(saved: HomeSnapshot, session: Session) {
  return saved.sessionId === session.id && saved.accountId === session.accountId
    && saved.expiresAt === Date.parse(session.expiresAt)
}

export function projectHome(people: Person[], summaries: ConversationSummary[], worlds: WorldCard[], linkThreads = false): HomeRow[] {
  const contacts = new Map(summaries.filter(s => s.kind === 'direct').map(s => [s.personId, s]))
  const places = new Map(worlds.map(w => [w.id, w.code]))
  function row(name: string, world: WorldId, group: boolean, summary?: ConversationSummary): HomeRow {
    const last = summary?.lastMessage
    const at = Date.parse(summary?.lastActivityAt ?? last?.createdAt ?? '')
    return { name: name.slice(0, 160), world, group,
      ...(last?.author?.kind === 'self' ? { self: true as const } : {}),
      preview: last && (!summary?.lastCall || last.createdAt >= summary.lastCall.endedAt) ? last.preview.slice(0, 320) : '',
      ...(Number.isFinite(at) ? { at } : {}) }
  }
  const rows = people.map(p => {
    const summary = contacts.get(p.serverId ?? null)
    const result = row(p.name, p.world, false, summary)
    if (linkThreads && p.serverId && id.test(p.serverId)) {
      result.personId = p.serverId
      if (summary?.conversationId && id.test(summary.conversationId)) result.conversationId = summary.conversationId
    }
    return result
  })
  for (const s of summaries) {
    const world = s.worldId && places.get(s.worldId)
    if (s.kind === 'gather' && s.conversationId && world) rows.push(row(s.title, world, true, s))
  }
  return rows.sort((a, b) => (b.at ?? 0) - (a.at ?? 0)).slice(0, maxRows)
}

// One writer per verified session. The native side separately checks the HttpOnly
// cookie, origin, owner and expiry. A late bind must never republish an erased view.
function writer(owner: Owner) {
  let binding: string | undefined, stopped = false, writing = false
  let pending: HomeRow[] | undefined
  let boundAt = 0, attemptedAt = 0
  async function bind() {
    attemptedAt = Date.now()
    binding = (await native('bind', owner)).binding
    if (binding) boundAt = Date.now()
  }
  function ready() {
    if (!stopped && binding && typeof Event === 'function') window.dispatchEvent(new Event('xijie:offline-home-saved'))
  }
  // The native write lease is 15 minutes. A long conversation can remain
  // open past it without another Home render. Renew on demand, never by poll.
  async function renew() {
    const now = Date.now()
    if (writing || stopped || now >= owner.expiresAt || now - attemptedAt < 30000 ||
        binding && now - boundAt < 14 * 60000) return
    writing = true
    try { await bind(); ready() }
    catch { binding = undefined }
    finally { writing = false; if (pending) void flush() }
  }
  async function flush() {
    if (writing || stopped) return
    writing = true
    try {
      while (pending && !stopped) {
        if (!binding) await bind()
        if (!binding || stopped) return
        const rows = pending
        pending = undefined
        const snapshot = JSON.stringify({ ...owner, version: 1, savedAt: Date.now(), rows })
        try { await native('write', { binding, snapshot }) }
        catch {
          // Bindings are short-lived. Recheck the cookie once, never loop on a failed write.
          if (stopped) return
          await bind()
          if (binding && !stopped && !pending) await native('write', { binding, snapshot })
          else continue
        }
        ready()
      }
    } catch { binding = undefined } // Device storage is optional. Never fall back to plaintext.
    finally { writing = false }
  }
  return { renew, save(rows: HomeRow[]) { pending = rows; void flush() }, stop() { stopped = true; pending = undefined } }
}

// An existing native cookie can bring up the navigation frame, never an
// account or personal data. Only the authenticated snapshot supplies rows.
export function canResumeHome(view: IdentitySession['view'] | undefined, local: { sessionPresent?: boolean }) {
  return local.sessionPresent === true && (view?.kind === 'checking' || view?.kind === 'unavailable' && view.restoreHome)
}

// A cold read can finish before either identity request. Neither an empty
// cache nor its 450 ms deadline means the user signed out. Only an explicit
// absence lets a new installation show its local entry while offline.
export function nativeSessionStep(view: IdentitySession['view'] | undefined,
  home: { reading: boolean; sessionPresent?: boolean }, showingHome: boolean) {
  if (!view || showingHome || view.kind === 'signed-in' || view.kind === 'signed-out') return null
  if (home.reading) return 'checking'
  if (view.kind === 'checking') return home.sessionPresent === false ? null : 'checking'
  if (view.session || view.wasSignedIn || (view.restoreHome && home.sessionPresent !== false)) return 'reconnect'
  return null
}

// Only an additive, locally verified grant can preserve an existing cache.
// Generic consent notifications and private-data resets always clear it.
export function retainsChatCache(event: Event & { retainChatCache?: boolean }) {
  return event.type === 'xijie:consents-changed' && event.retainChatCache === true
}

export function useOfflineHome(view: IdentitySession['view'] | undefined, enabled: boolean, ready: boolean | 'contacts' | 'directory',
  people: Person[], summaries: ConversationSummary[], worlds: WorldCard[], firstFrame?: HomeSnapshot) {
  const active = !!view && isNativeRuntime() && location.pathname === '/'
  // The app resets its writable state on verification. Retain the first
  // local frame only for that exact, still-live native session, then re-read.
  const [saved, setSaved] = useState<HomeSnapshot | null | undefined>(() =>
    active && enabled && firstFrame && view?.kind === 'signed-in' && sameHome(firstFrame, view.session)
      && firstFrame.expiresAt > Date.now() ? firstFrame : undefined)
  const [sessionPresent, setSessionPresent] = useState<boolean>()
  const generation = useRef(0)
  const empty = useRef(false)
  const invalidated = useRef<ConversationSummary[] | undefined>(undefined)
  const latest = useRef(summaries)
  latest.current = summaries
  const current = useRef<ReturnType<typeof writer> | undefined>(undefined)
  const clear = useCallback(() => {
    if (!active) return
    generation.current++
    invalidated.current = latest.current
    empty.current = false
    current.current?.stop()
    current.current = undefined
    setSaved(null)
    setSessionPresent(undefined)
    if (typeof Event === 'function') window.dispatchEvent(new Event('xijie:offline-home-cleared'))
    void native('clear').catch(() => {})
  }, [active])
  const session = view && view.kind !== 'signed-out' ? view.session : undefined
  const allowed = active && (view.kind === 'checking' || view.kind === 'unavailable' && view.restoreHome
    || view.kind === 'signed-in' && enabled)
  useEffect(() => {
    if (!active) return
    if (!allowed) { clear(); return }
    let mounted = true
    empty.current = false
    const read = ++generation.current
    // Bound the local read independently of the network. A late snapshot
    // must not displace a form the user has started to fill in.
    const events = ['pointerdown', 'focusin', 'keydown']
    function keepForm() {
      if (read === generation.current) generation.current++
      stopWaiting()
    }
    function stopWaiting() {
      window.clearTimeout(timer)
      for (const event of events) document.removeEventListener(event, keepForm, true)
    }
    const timer = window.setTimeout(() => {
      if (read !== generation.current) return
      setSaved(null)
      if (!session) for (const event of events) document.addEventListener(event, keepForm, true)
    }, 450)
    void native('read').then(({ snapshot, sessionPresent }) => {
      if (!mounted || read !== generation.current) return
      setSessionPresent(typeof sessionPresent === 'boolean' ? sessionPresent : undefined)
      const next = sessionPresent === false ? null : decodeHome(snapshot)
      if (next && session && !sameHome(next, session)) {
        if (view.kind !== 'signed-in') { clear(); return }
        // AppInner was mounted for this newly verified account and session.
        // Only the disk snapshot is foreign. A privacy reset here would
        // also blacklist the new user's already fetched, unchanged list.
        current.current?.stop()
        current.current = undefined
        empty.current = true
        setSaved(null)
        void native('clear').catch(() => {})
      }
      else {
        empty.current = !snapshot
        setSaved(next)
      }
    }).catch(() => { if (mounted && read === generation.current) setSaved(null) })
      .finally(stopWaiting)
    return () => {
      mounted = false
      stopWaiting()
      current.current?.stop()
      current.current = undefined
    }
  }, [allowed, active, clear, session?.id, session?.accountId, session?.expiresAt])

  useEffect(() => {
    if (!active) return
    const events = ['xijie:private-drafts-erased', 'xijie:consents-changed', 'xijie:reported-message-hidden']
    const reset = (event: Event) => { if (!retainsChatCache(event)) clear() }
    const renew = () => { void current.current?.renew() }
    window.addEventListener('xijie:offline-cache-needed', renew)
    for (const event of events) window.addEventListener(event, reset)
    return () => {
      window.removeEventListener('xijie:offline-cache-needed', renew)
      for (const event of events) window.removeEventListener(event, reset)
      current.current?.stop()
      current.current = undefined
    }
  }, [active, clear])

  useEffect(() => {
    if (!saved) return
    let timer: number
    const check = () => {
      window.clearTimeout(timer)
      const left = saved.expiresAt - Date.now()
      if (left <= 0) clear()
      else timer = window.setTimeout(check, Math.min(2147483647, left))
    }
    check()
    document.addEventListener('visibilitychange', check)
    return () => { window.clearTimeout(timer); document.removeEventListener('visibilitychange', check) }
  }, [saved, clear])

  useEffect(() => {
    if (!allowed || view.kind !== 'signed-in' || saved === undefined) return
    if (invalidated.current === summaries) return
    const { accountId, id: sessionId, expiresAt } = view.session
    if (!(Date.parse(expiresAt) > Date.now())) return
    // Opening a saved chat can leave Home before summaries return. Let a
    // verified conversation request its own lease without republishing an
    // old or incomplete inbox. Creating the writer performs no network I/O.
    current.current ??= writer({ accountId, sessionId, expiresAt: Date.parse(expiresAt) })
    if (!ready && (!empty.current || saved)) return
    if (ready === 'contacts' && saved?.rows.length) return
    empty.current = false
    const cap = (window as Window & { Capacitor?: { getPlatform?: () => string; isPluginAvailable?: (name: string) => boolean } }).Capacitor
    const platform = cap?.getPlatform?.(), available = cap?.isPluginAvailable?.('OfflineCache')
    const link = platform === 'android' && available !== false || platform === 'ios' && available === true
    current.current.save(ready ? projectHome(people, ready === true ? summaries : [], worlds, link && ready !== 'directory') : [])
  }, [allowed, view, saved, ready, people, summaries, worlds])

  const snapshot = allowed && saved && saved.expiresAt > Date.now() && (!session || sameHome(saved, session)) ? saved : null
  return { snapshot, reading: allowed && saved === undefined, sessionPresent: allowed ? sessionPresent : undefined, clear }
}
