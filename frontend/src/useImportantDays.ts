import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { dateStorageKey, localDay, occasions, parseDates, personKey, type DateOwner, type DaySettings } from './importantDates'
import type { Person } from './model'

const event = 'elynear:days-changed'

function dayStore(accountId?: string, previewSession?: string) {
  const key = dateStorageKey({ accountId, previewSession })
  const erased = 'xijie.private-drafts-erased.' + accountId
  function read() {
    try {
      if (!key || (accountId && localStorage.getItem(erased) === '1')) return
      return localStorage.getItem(key)
    } catch { return }
  }
  function subscribe(refresh: () => void) {
    function onStorage(e: StorageEvent) {
      if (!e.key || e.key === key || e.key === erased) refresh()
    }
    window.addEventListener('storage', onStorage)
    window.addEventListener('xijie:private-drafts-erased', refresh)
    window.addEventListener(event, refresh)
    window.addEventListener('pageshow', refresh)
    return () => {
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('xijie:private-drafts-erased', refresh)
      window.removeEventListener(event, refresh)
      window.removeEventListener('pageshow', refresh)
    }
  }
  function write(snapshot: string | null | undefined, next: DaySettings) {
    if (!key || snapshot === undefined || read() !== snapshot) return false
    try {
      const value = JSON.stringify(next)
      if (!parseDates(value)) return false
      localStorage.setItem(key, value)
      window.dispatchEvent(new Event(event))
      return true
    } catch { return false }
  }
  return { read, write, subscribe }
}

export function useImportantDays(owner: DateOwner, people: Person[], ready: boolean, complete = true) {
  const { accountId, previewSession } = owner
  const store = useMemo(() => dayStore(accountId, previewSession), [accountId, previewSession])
  const raw = useSyncExternalStore(store.subscribe, store.read)
  const settings = useMemo(() => raw === undefined ? undefined : parseDates(raw), [raw])
  const [today, setToday] = useState(() => new Date())
  useEffect(() => {
    let timer = 0
    function reset() {
      clearTimeout(timer)
      const now = new Date()
      setToday(now)
      timer = window.setTimeout(reset, new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime() - now.getTime() + 50)
    }
    reset()
    document.addEventListener('visibilitychange', reset)
    window.addEventListener('focus', reset)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', reset)
      window.removeEventListener('focus', reset)
    }
  }, [])
  const items = useMemo(() => ready ? occasions(people, { accountId, previewSession }, settings?.custom ?? [], today) : [],
    [people, settings, today, accountId, previewSession, ready])
  // Never prune on a failed or partial read. Only the confirmed directory can retire a person's dates.
  useEffect(() => {
    if (!ready || !complete || !settings?.custom.length) return
    const valid = new Set(people.map(p => personKey(p, { accountId, previewSession })))
    const custom = settings.custom.filter(date => valid.has(date.person))
    if (custom.length !== settings.custom.length) store.write(raw, { ...settings, custom })
  }, [accountId, previewSession, people, ready, complete, store, settings, raw])
  return { items, settings, complete, today: localDay(today), save: (next: DaySettings) => store.write(raw, next) }
}
export type CalendarState = ReturnType<typeof useImportantDays>
