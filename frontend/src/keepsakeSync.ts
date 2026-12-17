import { dateStorageKey, parseDates, type CustomDay } from './importantDates'

type Pair = [string, string]
type Items = { custom: CustomDay[]; bookmarks: Pair[] }
export type SavedCopy = Items & { version: number; canSave: boolean }
const pairId = (pair: Pair) => pair.join('.')
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

// Rebuild each field explicitly. Device preferences, original memories and
// future additions to the local settings schema must never travel with a copy.
function items(custom: CustomDay[], bookmarks: Pair[]): Items {
  if (!parseDates(JSON.stringify({ custom, showToday: false })) || !Array.isArray(bookmarks) ||
      !bookmarks.every(pair => Array.isArray(pair) && pair.length === 2 && pair.every(v => typeof v === 'string' && uuid.test(v))) ||
      new Set(bookmarks.map(pairId)).size !== bookmarks.length) throw Error('invalid')
  return { custom: custom.map(({ id, label, monthDay, person }) => ({ id, label, monthDay, person })), bookmarks }
}

export function readDevice(accountId: string) {
  const dateKey = dateStorageKey({ accountId })
  const markKey = 'xijie.memory.bookmark.v1.' + accountId + '.items'
  const erased = 'xijie.private-drafts-erased.' + accountId
  if (!dateKey || localStorage.getItem(erased) === '1') throw Error('unavailable')
  const days = localStorage.getItem(dateKey), marks = localStorage.getItem(markKey)
  const settings = parseDates(days)
  if (!settings) throw Error('invalid')
  const data = items(settings.custom, JSON.parse(marks ?? '[]'))
  const current = () => localStorage.getItem(erased) !== '1' &&
    localStorage.getItem(dateKey) === days && localStorage.getItem(markKey) === marks
  const importCopy = (copy: Items, active: Set<string>) => {
    if (!current()) throw Error('changed')
    if (copy.custom.some(d => !active.has(d.person)) || copy.bookmarks.some(p => !active.has(p[0]))) throw Error('directory')
    // Import is additive. Dates already edited here keep their local values.
    const ids = new Set(data.custom.map(d => d.id)), pairs = new Set(data.bookmarks.map(pairId))
    const extra = copy.custom.filter(d => !ids.has(d.id))
    const more = copy.bookmarks.filter(p => !pairs.has(pairId(p)))
    const updated = JSON.stringify({ ...settings, custom: [...settings.custom, ...extra] })
    try {
      if (extra.length) localStorage.setItem(dateKey, updated)
      if (more.length) localStorage.setItem(markKey, JSON.stringify([...data.bookmarks, ...more]))
    } catch (error) {
      if (extra.length && localStorage.getItem(dateKey) === updated && localStorage.getItem(erased) !== '1') {
        if (days === null) localStorage.removeItem(dateKey)
        else localStorage.setItem(dateKey, days)
      }
      throw error
    } finally { window.dispatchEvent(new Event('elynear:days-changed')) }
    return extra.length + more.length
  }
  return { data, current, importCopy }
}

export async function accountCopy(sessionId: string, signal: AbortSignal, update?: { version: number; data: Items }): Promise<SavedCopy> {
  if (!uuid.test(sessionId)) throw Error('invalid')
  if (update && (update.data.custom.length > 256 || update.data.bookmarks.length > 1024)) throw Error('limit')
  const headers = new Headers({ 'X-Xijie-Expected-Session': sessionId })
  if (update) {
    headers.set('Idempotency-Key', crypto.randomUUID())
    headers.set('If-Match', '"v' + update.version + '"')
    headers.set('Content-Type', 'application/json')
  }
  const response = await fetch('/v1/person-reminders/keepsakes', {
    signal, method: update ? 'PUT' : 'GET', headers, credentials: 'same-origin', cache: 'no-store', redirect: 'error',
    body: update ? JSON.stringify(items(update.data.custom, update.data.bookmarks)) : undefined,
  })
  if (response.status === 409) throw Error('changed')
  if (!response.ok) throw Error('unavailable')
  const { data } = await response.json()
  if (!Number.isSafeInteger(data.version) || data.version < 1 || typeof data.canSave !== 'boolean' ||
    (update && data.version !== update.version + 1)) throw Error('invalid')
  const result = items(data.custom, data.bookmarks)
  if (update && JSON.stringify(result) !== JSON.stringify(update.data)) throw Error('invalid')
  return { ...result, version: data.version, canSave: data.canSave }
}
