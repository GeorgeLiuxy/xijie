import { visibleCompanionText } from '../../../backend/runtime/companion-safety.mjs'
import type { Msg } from '../model'

type Owner = { accountId: string; sessionId: string }
type Identity = Owner & { personId: string; conversationId?: string }
type Line = { id: string; self: boolean; text: string; at: number }
export type LocalThread = Identity & { version: 1; savedAt: number; lines: Line[] }
type CacheBridge = {
  isNativePlatform(): boolean
  isPluginAvailable?(name: string): boolean
  getPlatform(): string
  nativePromise(name: string, method: string, payload: object): Promise<{ value?: string; token?: string }>
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
function bridge() {
  try {
    const cap = (window as Window & { Capacitor?: CacheBridge }).Capacitor
    if (!cap?.isNativePlatform() || typeof cap.nativePromise !== 'function') return
    const platform = cap.getPlatform(), available = cap.isPluginAvailable?.('OfflineCache')
    if (platform === 'android' && available !== false || platform === 'ios' && available === true) return cap
  } catch { /* No web storage fallback for private messages. */ }
}
function key({ accountId, sessionId, personId }: Identity) {
  return { accountId, sessionId, kind: 'thread', key: personId }
}
export function decodeThread(raw: string | undefined, expected: Identity): LocalThread | undefined {
  if (!raw || raw.length > 524288) return
  try {
    const row = JSON.parse(raw) as LocalThread
    if (row.version !== 1 || !uuid.test(row.accountId) || !uuid.test(row.sessionId) ||
        expected.accountId !== row.accountId || expected.sessionId !== row.sessionId ||
        expected.personId !== row.personId || !uuid.test(row.personId) || !uuid.test(row.conversationId ?? '') ||
        expected.conversationId && row.conversationId !== expected.conversationId ||
        !Number.isSafeInteger(row.savedAt) || row.savedAt > Date.now()+60000 || Date.now()-row.savedAt > 14*86400000 ||
        !Array.isArray(row.lines) || !row.lines.length || row.lines.length > 150) return
    const seen = new Set<string>()
    for (const item of row.lines) {
      if (!uuid.test(item.id) || seen.has(item.id) || typeof item.text !== 'string' || !item.text ||
          typeof item.self !== 'boolean' || !Number.isSafeInteger(item.at) || !Number.isFinite(new Date(item.at).getTime())) return
      if (!item.self) item.text = visibleCompanionText(item.text)
      seen.add(item.id)
    }
    return row
  } catch { return }
}
export async function readThread(expected: Identity) {
  const native = bridge()
  if (!native || !uuid.test(expected.personId)) return
  try {
    const saved = await native.nativePromise('OfflineCache', 'read', key(expected))
    return decodeThread(saved.value, expected)
  } catch { return }
}

// Only the server-confirmed, currently readable private text window. Replace
// it as a unit: merging unknown older rows could resurrect a removed message.
function project(owner: Owner, personId: string, conversationId: string, messages: Msg[]) {
  const lines: Line[] = []
  let remaining = 500000
  const encoder = new TextEncoder()
  for (let i = messages.length - 1; i >= 0 && lines.length < 150; i--) {
    const m = messages[i]
    if ((m.kind !== 'me' && m.kind !== 'him') || m.sourceDomain || m.generationKind || m.kind === 'me' && m.voice ||
        !m.text || !m.serverId || !uuid.test(m.serverId) || !Number.isSafeInteger(m.at)) continue
    const line = { id: m.serverId, self: m.kind === 'me', text: m.text, at: m.at! }
    remaining -= encoder.encode(JSON.stringify(line)).length + 1
    if (remaining < 0) break
    lines.push(line)
  }
  return lines.length ? JSON.stringify({ version: 1, ...owner, personId, conversationId, savedAt: Date.now(), lines: lines.reverse() }) : ''
}

// Keep a typed direct-chat draft out of the read-only transcript. It needs
// a fresh native session, expires after a day, and is never auto-submitted.
function typedDrafts(native: CacheBridge, owner: Owner) {
  const edits = new Map<string, string>(), touched = new Set<string>()
  let timer: number | undefined, epoch = 0, busy = false, wake = 0
  const args = (personId: string) => ({ ...owner, kind:'draft', key:personId })

  async function flush() {
    if (busy || !edits.size) return
    busy = true
    const attempt = wake
    try {
      for (const [personId, text] of [...edits]) {
        if (edits.get(personId) !== text) continue
        const revision = epoch
        const current = () => revision === epoch && edits.get(personId) === text
        const entry = args(personId)
        try {
          if (!text) await native.nativePromise('OfflineCache','remove',entry)
          else {
            const {token} = await native.nativePromise('OfflineCache','read',entry)
            if (!current() || !token) continue
            const value = JSON.stringify({ ...owner, personId, text })
            await native.nativePromise('OfflineCache','write',{ ...entry, token, value })
          }
          if (current()) edits.delete(personId)
        } catch { /* Retry only on a new edit or a confirmed binding. */ }
      }
    } finally {
      busy = false
      if (wake !== attempt) void flush()
    }
  }
  function resume() {
    if (timer !== undefined) window.clearTimeout(timer)
    timer = undefined
    wake++
    void flush()
  }
  function reset() {
    epoch++
    if (timer !== undefined) window.clearTimeout(timer)
    timer = undefined
    edits.clear()
    touched.clear()
  }
  function edit(personId: string, input: string) {
    if (!uuid.test(personId)) return
    touched.add(personId)
    // Clear a superseded copy if the new text is too long or was dictated.
    const text = input.trim() && input.length <= 8192 &&
      new TextEncoder().encode(JSON.stringify(input)).length <= 32_400 ? input : ''
    edits.delete(personId)
    if (edits.size >= 32) edits.delete(edits.keys().next().value!)
    edits.set(personId,text)
    if (!text) { resume(); return }
    if (timer === undefined) {
      timer = window.setTimeout(resume, 220)
      window.dispatchEvent(new Event('xijie:offline-cache-needed'))
    }
  }
  function restore(personId: string, apply: (text:string) => void) {
    if (!uuid.test(personId) || touched.has(personId)) return
    let active = true, busy = false, repeat = false
    const revision = epoch
    const current = () => active && revision === epoch && !touched.has(personId)
    function stop() {
      active = false
      window.removeEventListener('xijie:offline-home-saved', read)
    }
    async function read() {
      if (!current()) return
      if (busy) { repeat = true; return }
      busy = true
      try {
        const {value} = await native.nativePromise('OfflineCache','read',args(personId))
        if (!current()) return
        stop()
        if (!value || value.length > 32768) return
        const row = JSON.parse(value)
        if (row && Object.keys(row).length === 4 && row.sessionId === owner.sessionId &&
            row.accountId === owner.accountId && row.personId === personId &&
            typeof row.text === 'string' && row.text.trim() && row.text.length <= 8192) apply(row.text)
      } catch { /* The home binding may still be loading. */ }
      finally {
        busy = false
        if (repeat && current()) { repeat = false; void read() }
      }
    }
    window.addEventListener('xijie:offline-home-saved', read)
    window.dispatchEvent(new Event('xijie:offline-cache-needed'))
    void read()
    return stop
  }
  return {edit, restore, resume, reset}
}

export function threadWriter(accountId: string, sessionId: string) {
  const native = bridge()
  if (!native) return
  const owner = { accountId, sessionId }
  const drafts = typedDrafts(native,owner)
  const pending = new Map<string, string>()
  let busy = false, active = true, epoch = 0, wake = 0
  async function flush() {
    if (busy || !active) return
    busy = true
    const attempt = wake
    try {
      while (active && pending.size) {
        const [personId, value] = pending.entries().next().value!
        const entry = key({ ...owner, personId })
        const generation = epoch
        const current = () => active && generation === epoch && pending.get(personId) === value
        try {
          if (!value) await native!.nativePromise('OfflineCache', 'remove', entry)
          else {
            const { token } = await native!.nativePromise('OfflineCache', 'read', entry)
            if (!current()) continue
            if (!token) return
            await native!.nativePromise('OfflineCache', 'write', { ...entry, token, value })
          }
          if (current()) pending.delete(personId)
        } catch {
          // Initial online binding can finish after the chat read. Retry
          // only on a new confirmed home write or another fresh observation.
          if (current()) return
        }
      }
    } finally { busy = false; if (active && wake !== attempt) void flush() }
  }
  function resume() { wake++; void flush() }
  function cancel() { epoch++; pending.clear(); drafts.reset() }
  const background = () => { if (document.visibilityState === 'hidden') drafts.resume() }
  return {
    editDraft(personId: string, text: string, dictated: boolean) {
      if (active) drafts.edit(personId, dictated ? '' : text)
    },
    restoreDraft(personId: string, apply: (text:string) => void) {
      if (active) return drafts.restore(personId, apply)
    },
    save(personId: string, conversationId: string, messages: Msg[]) {
      if (!active || !uuid.test(personId) || !uuid.test(conversationId)) return
      window.dispatchEvent(new Event('xijie:offline-cache-needed'))
      pending.delete(personId)
      if (pending.size >= 8) pending.delete(pending.keys().next().value!)
      pending.set(personId, project(owner, personId, conversationId, messages))
      resume()
    },
    remove(personId: string) {
      pending.delete(personId)
      if (uuid.test(personId)) void native.nativePromise('OfflineCache','remove',key({ ...owner, personId })).catch(() => {})
    },
    cancel,
    start() {
      active = true
      const reset = ['xijie:private-drafts-erased','xijie:reported-message-hidden','xijie:consents-changed','xijie:offline-home-cleared']
      for (const event of reset) window.addEventListener(event, cancel)
      window.addEventListener('xijie:offline-home-saved', resume)
      window.addEventListener('xijie:offline-home-saved', drafts.resume)
      window.addEventListener('pagehide', drafts.resume)
      window.addEventListener('visibilitychange', background)
      return () => {
        active = false; cancel()
        for (const event of reset) window.removeEventListener(event, cancel)
        window.removeEventListener('xijie:offline-home-saved', resume)
        window.removeEventListener('xijie:offline-home-saved', drafts.resume)
        window.removeEventListener('pagehide', drafts.resume)
        window.removeEventListener('visibilitychange', background)
      }
    },
  }
}
export type ThreadWriter = NonNullable<ReturnType<typeof threadWriter>>
