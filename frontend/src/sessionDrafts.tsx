import { createContext, useContext, useEffect, useMemo, useSyncExternalStore, type ReactNode } from 'react'
import type { CustomDay } from './importantDates'
import type { Memory } from './model'
import type { PausedSearch } from './auth/PeopleDraftExperience'

// Sensitive work in progress belongs to this signed-in session, never device storage.
function drafts<T>() {
  const entries = new Map<string, T>()
  const listeners = new Set<() => void>()
  const notify = () => listeners.forEach(listener => listener())
  return {
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    read: (key: string) => entries.get(key),
    write(key: string, value?: T) {
      if (value === undefined) entries.delete(key)
      else entries.set(key, value)
      notify()
    },
    clear() { entries.clear(); notify() },
  }
}

function createSession() {
  return { storyTitles: drafts<string>(), dates: drafts<{ base: CustomDay; item: CustomDay }>(), memory: drafts<Memory>(), comment: drafts<{ text: string }>(), search: drafts<PausedSearch>() }
}
const Drafts = createContext<ReturnType<typeof createSession> | null>(null)

export function SessionDrafts({ owner, session, children }: { owner: string; session?: string; children: ReactNode }) {
  const store = useMemo(createSession, [owner, session])
  useEffect(() => {
    const erase = (event: Event) => {
      if ('account.' + (event as CustomEvent).detail?.accountId !== owner) return
      store.storyTitles.clear()
      store.dates.clear()
      store.memory.clear()
      store.comment.clear()
      store.search.clear()
    }
    window.addEventListener('xijie:private-drafts-erased', erase)
    return () => window.removeEventListener('xijie:private-drafts-erased', erase)
  }, [owner, store])
  return <Drafts.Provider value={store}>{children}</Drafts.Provider>
}

function useDraft<T>(store: ReturnType<typeof drafts<T>> | undefined, key: string) {
  const fallback = useMemo(() => drafts<T>(), [])
  const source = store ?? fallback
  const value = useSyncExternalStore(source.subscribe, () => source.read(key))
  return {
    value,
    change: (next?: T) => source.write(key, next),
    // A late receipt must not clear edits made after leaving and reopening the form.
    complete: () => { if (source.read(key) === value) source.write(key) },
  }
}

export function useStoryTitleDraft(person: string) {
  return useDraft(useContext(Drafts)?.storyTitles, person)
}

export function useDateDraft(key: string) {
  return useDraft(useContext(Drafts)?.dates, key)
}

export function useMemoryDraft(person: string | number, branch?: string) {
  return useDraft(useContext(Drafts)?.memory, JSON.stringify([person, branch]))
}

export function useCommentDraft(key: string) {
  return useDraft(useContext(Drafts)?.comment, key)
}

export function useSearchDraft() {
  const store = useContext(Drafts)?.search
  const entry = useDraft(store, 'search')
  return store ? entry : undefined
}
