import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { Memory, Person } from './model'
import type { MemoryService } from './serviceMemories'
import { isZh, useI18n } from './i18n'
import { I } from './ui'

// Newest first. Persist only stable identifiers, never names, text, thumbnails or timestamps.
type Reference = [person: string, memory: string]
type Bookmark = { person: Person; memory?: Memory }
type Shelf = {
  counts: ReadonlyMap<string, number>
  unavailable: boolean
  items: Bookmark[]
  service?: MemoryService
  marked: (memory: Memory) => boolean | undefined
  change: (memory: Memory, add: boolean) => boolean
}
const ShelfContext = createContext<Shelf | null>(null)
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const prefix = 'xijie.memory.bookmark.v1.'

function storeFor(accountId?: string, previewSession?: string) {
  const remote = !!accountId
  const owner = accountId ?? previewSession
  if (!owner || !uuid.test(owner)) return
  const key = (remote ? prefix : 'elysium.memory.bookmark.v1.') + owner + '.items'
  const erased = 'xijie.private-drafts-erased.' + owner
  const changed = new EventTarget()
  const read = () => {
    try {
      if (remote && localStorage.getItem(erased) === '1') return null
      return localStorage.getItem(key) ?? '[]'
    } catch { return null }
  }
  function subscribe(refresh: () => void) {
    const storage = (event: StorageEvent) => {
      if (!event.key || event.key === key || (remote && event.key === erased)) refresh()
    }
    window.addEventListener('storage', storage)
    window.addEventListener('xijie:private-drafts-erased', refresh)
    window.addEventListener('elynear:days-changed', refresh)
    window.addEventListener('pageshow', refresh)
    changed.addEventListener('change', refresh)
    return () => {
      window.removeEventListener('storage', storage)
      window.removeEventListener('xijie:private-drafts-erased', refresh)
      window.removeEventListener('elynear:days-changed', refresh)
      window.removeEventListener('pageshow', refresh)
      changed.removeEventListener('change', refresh)
    }
  }
  function decode(raw: string | null): Reference[] {
    if (!raw) return []
    try {
      const values: unknown = JSON.parse(raw)
      if (!Array.isArray(values)) return []
      const seen = new Set<string>()
      return values.filter((item): item is Reference => {
        if (!Array.isArray(item) || item.length !== 2 || typeof item[0] !== 'string' || !uuid.test(item[0]) ||
          typeof item[1] !== 'string' || !(remote ? uuid.test(item[1]) : /^[1-9]\d*$/.test(item[1]))) return false
        const id = item.join('.')
        if (seen.has(id)) return false
        seen.add(id)
        return true
      })
    } catch { return [] }
  }
  function write(before: string | null, items: Reference[]) {
    if (before === null || read() !== before) return false
    try {
      if (items.length) localStorage.setItem(key, JSON.stringify(items))
      else localStorage.removeItem(key)
      changed.dispatchEvent(new Event('change'))
      return true
    } catch { return false }
  }
  return { remote, read, subscribe, decode, write }
}

const empty = () => null
const noEvents = () => () => {}

export function MemoryBookmarks({ accountId, previewSession, service, people, ready, complete = true, children }: {
  accountId?: string; previewSession?: string; service?: MemoryService; people: Person[]; ready: boolean; complete?: boolean; children: ReactNode
}) {
  const store = useMemo(() => storeFor(accountId, previewSession), [accountId, previewSession])
  const raw = useSyncExternalStore(store?.subscribe ?? noEvents, store?.read ?? empty)
  const current = useRef(store)
  current.current = store
  const view = useMemo(() => {
    if (!ready || !store || store.remote !== !!service) return
    const residents = new Map<string, Person>()
    const identities = new Map<Memory, Reference>()
    const memories = new Map<string, Memory>()
    for (const person of people) {
      const owner = store.remote ? person.serverId : !person.serverId ? person.localId : undefined
      if (!owner || !uuid.test(owner)) continue
      residents.set(owner, person)
      if (store.remote && person.memoryReadState && person.memoryReadState !== 'ready') continue
      for (const m of person.memories) {
        if (store.remote ? !m.serverId || !uuid.test(m.serverId) || m.personServerId !== owner || !m.serverVersion
          : m.serverId || m.personServerId || m.serverVersion !== undefined || !Number.isSafeInteger(m.id) || m.id <= 0) continue
        const id = m.serverId ?? String(m.id)
        identities.set(m, [owner, id])
        memories.set(owner + '.' + id, m)
      }
    }
    const refs = store.decode(raw)
    const items: Bookmark[] = []
    const live = refs.filter(([owner, id]) => {
      const person = residents.get(owner)
      if (!person) return !complete
      // A partial refresh or a denied read cannot prove that a memory was deleted.
      if (store.remote && person.memoryReadState !== 'ready') {
        if (person.memoryReadState === 'loading' || !person.memoryReadState) items.push({ person })
        return true
      }
      const memory = memories.get(owner + '.' + id)
      if (memory) items.push({ person, memory })
      return !!memory
    })
    // A fresh GET returns a distinct object even when the confirmed list stays unchanged.
    function reference(memory: Memory) {
      if (!store?.remote) return identities.get(memory)
      const item = memories.get(memory.personServerId + '.' + memory.serverId)
      return item && item.id === memory.id && item.serverVersion === memory.serverVersion
        ? identities.get(item) : undefined
    }
    function marked(memory: Memory) {
      const ref = reference(memory)
      return ref && live.some(([owner, id]) => owner === ref[0] && id === ref[1])
    }
    function change(memory: Memory, add: boolean) {
      if (!store || current.current !== store) return false
      const ref = reference(memory)
      if (!ref) return false
      // Merge with the latest local list, including changes from another tab.
      const before = store.read()
      const next = store.decode(before).filter(([owner, id]) => owner !== ref[0] || id !== ref[1])
      if (add) next.unshift(ref)
      return store.write(before, next)
    }
    const counts = new Map<string, number>()
    for (const [owner] of live) counts.set(owner, (counts.get(owner) ?? 0) + 1)
    return { shelf: { counts, items, change, marked, service, unavailable: raw === null }, stale: live.length !== refs.length ? live : undefined }
  }, [store, ready, complete, service, people, raw])
  useEffect(() => {
    if (store && view?.stale && current.current === store) store.write(raw, view.stale)
  }, [raw, store, view])
  return <ShelfContext.Provider value={view?.shelf ?? null}>{children}</ShelfContext.Provider>
}

/** The home screen can link to a person's shelf without requesting their memories. */
export function useLatestMemoryBookmark(): Bookmark | undefined {
  return useContext(ShelfContext)?.items[0]
}

export function useBookmarkedMemories(person: Person) {
  const shelf = useContext(ShelfContext)
  const memories = useMemo(() => shelf?.items.flatMap(item =>
    item.person.id === person.id && item.person.serverId === person.serverId && item.memory ? [item.memory] : []) ?? [],
  [shelf, person.id, person.serverId])
  const owner = person.serverId ?? person.localId
  const savedCount = owner && shelf && !shelf.unavailable ? shelf.counts.get(owner) ?? 0 : undefined
  return { memories, savedCount, unavailable: shelf?.unavailable, enabled: !!shelf }
}

export function MemoryBookmarkAction({ memory, service }: { memory: Memory; service?: MemoryService }) {
  const shelf = useContext(ShelfContext)
  const zh = isZh(useI18n().lang)
  const [failed, setFailed] = useState(false)
  if (!shelf || shelf.service !== service) return null
  const marked = shelf.marked(memory)
  if (marked === undefined) return null
  if (shelf.unavailable) return <small role="status">{zh ? '本机暂时无法读取书签。' : 'Device bookmarks unavailable.'}</small>
  return <div className="memory-bookmark-action">
    <button type="button" aria-pressed={marked} onClick={() => setFailed(!shelf.change(memory, !marked))}>
      <I.Keep weight={marked ? 'fill' : 'regular'} />
      {marked ? (zh ? '移除书签' : 'Remove bookmark') : (zh ? '加书签' : 'Bookmark')}
    </button>
    {failed && <small role="status">{zh ? '未能更新书签，请重试。' : 'Could not update. Try again.'}</small>}
  </div>
}
