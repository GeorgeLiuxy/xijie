import { openDeviceJournal } from './guestJournal'
import type { PostPhotoUpload, PostRetryIdentity } from './serviceSocial'

export type MissingPhoto = { slot: number; name: string }
type DraftBody = { text: string; images: string[]; missingPhotos?: MissingPhoto[] }
export type DevicePostRecord = { revision: string; body?: DraftBody; autoSave?: boolean; sending?: boolean; retry?: PostRetryIdentity; photoUpload?: PostPhotoUpload }
export class DraftChanged extends Error {
  constructor(readonly latest?: DevicePostRecord) { super('The saved draft changed') }
}
const prefix = (owner: string) => 'post-draft/' + encodeURIComponent(owner) + '/'
export const devicePostKey = (owner: string, session: string) => prefix(owner) + encodeURIComponent(session)
const cleanupPrefix = 'xijie.post-draft.cleanup.'
function cleanupPending(key: string) {
  const accountPrefix = key.substring(0, key.lastIndexOf('/') + 1)
  return localStorage.getItem(cleanupPrefix + key) === '1' || localStorage.getItem(cleanupPrefix + accountPrefix) === '1'
}
async function retirementKey(key: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))
  return 'post-session-ended/' + Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
}

async function recordTransaction<T>(write: boolean, work: (store: IDBObjectStore, finish: (result: T) => void, fail: (error: unknown) => void) => void) {
  const db = await openDeviceJournal()
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction('journal', write ? 'readwrite' : 'readonly')
      let result: T, failure: unknown
      tx.oncomplete = () => resolve(result)
      tx.onabort = () => reject(failure ?? tx.error)
      work(tx.objectStore('journal'), value => { result = value }, error => { failure = error; tx.abort() })
    })
  } finally { db.close() }
}

function checked(raw: unknown): DevicePostRecord | undefined {
  if (raw === undefined) return
  const row = raw as DevicePostRecord
  if (row?.autoSave !== undefined && (typeof row.autoSave !== 'boolean' || !row.body)) throw Error('Unreadable autosave preference')
  if (!row || typeof row.revision !== 'string' || (row.body !== undefined && (typeof row.body.text !== 'string'
    || !Array.isArray(row.body.images) || row.body.images.length > 9 || row.body.images.some(url => typeof url !== 'string' || !url.startsWith('data:image/jpeg;base64,'))))) throw Error('Unreadable saved draft')
  const missing = row.body?.missingPhotos
  if (missing !== undefined) {
    if (!Array.isArray(missing) || !row.body || row.body.images.length + missing.length > 9) throw Error('Unreadable photo selection')
    const slots = row.body.images.length + missing.length
    if (missing.some((item, index) => !item || !Number.isInteger(item.slot) || item.slot < 0 || item.slot >= slots
      || index > 0 && item.slot <= missing[index - 1].slot || typeof item.name !== 'string')) throw Error('Unreadable photo selection')
  }
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
  if (row.retry) {
    const ids = row.retry.mediaIds
    if (!row.body || !/^[0-9a-f]{64}$/i.test(row.retry.fingerprint) || !uuid.test(row.retry.key) || !uuid.test(row.retry.clientId)
      || !Array.isArray(ids) || ids.length > 9 || new Set(ids).size !== ids.length || ids.some(id => !uuid.test(id))) throw Error('Unreadable publication attempt')
  }
  if (row.photoUpload) {
    const { fingerprint, key, clientId, keys } = row.photoUpload
    if (!row.body || !/^[0-9a-f]{64}$/i.test(fingerprint) || !uuid.test(key) || !uuid.test(clientId)
      || !Array.isArray(keys) || keys.length < 1 || keys.length > 9
      || Array.from(keys).some(item => !item || Object.keys(item).length !== 3
        || ![item.allocateKey, item.uploadKey, item.completeKey].every(id => typeof id === 'string' && uuid.test(id)))
      || new Set(keys.flatMap(item => [item.allocateKey, item.uploadKey, item.completeKey])).size !== keys.length * 3) {
      throw Error('Unreadable photo upload attempt')
    }
  }
  return row
}

export function readDevicePost(key: string) {
  return recordTransaction<DevicePostRecord | undefined>(false, (store, finish, fail) => {
    const req = store.get(key)
    req.onsuccess = () => { try { finish(cleanupPending(key) ? undefined : checked(req.result)) } catch (error) { fail(error) } }
  })
}

// Compare and write in the same IndexedDB transaction across all tabs.
export async function writeDevicePost(key: string, expected: string | undefined, next: Omit<DevicePostRecord, 'revision'>, live: () => boolean) {
  const retiredKey = await retirementKey(key)
  return recordTransaction<DevicePostRecord>(true, (store, finish, fail) => {
    const retired = store.getKey(retiredKey)
    const req = store.get(key)
    req.onsuccess = () => {
      try {
        if (retired.result !== undefined || !live() || cleanupPending(key)) throw Error('The draft session ended')
        const current = checked(req.result)
        if (current?.revision !== expected) throw new DraftChanged(current)
        const record = checked({ ...next, revision: crypto.randomUUID() })!
        store.put(record, key)
        finish(record)
      } catch (error) { fail(error) }
    }
  })
}

async function clearTarget(target: string) {
  const retiredKey = target.endsWith('/') ? undefined : await retirementKey(target)
  await recordTransaction<void>(true, store => {
    if (!retiredKey) { store.delete(IDBKeyRange.bound(target, target + '\uffff')); return }
    store.delete(target)
    // Fence even a first save delayed in another tab; keep no account ID or private content here.
    store.put(true, retiredKey)
  })
  try { localStorage.removeItem(cleanupPrefix + target) } catch { /* An already completed erasure may safely retry. */ }
}

// Persist only a cleanup instruction when IndexedDB is temporarily unavailable.
export function eraseDevicePosts(owner: string, session?: string) {
  const target = session === undefined ? prefix(owner) : devicePostKey(owner, session)
  try { localStorage.setItem(cleanupPrefix + target, '1') } catch { /* IndexedDB may still be available. */ }
  if (typeof BroadcastChannel === 'function') {
    try { const channel = new BroadcastChannel('xijie-post-draft-session'); channel.postMessage({ owner, session }); channel.close() } catch { /* The database transaction also fences late writes. */ }
  }
  return clearTarget(target)
}

function retryCleanup() {
  try {
    for (const marker of Object.keys(localStorage)) {
      if (!marker.startsWith(cleanupPrefix)) continue
      const target = marker.slice(cleanupPrefix.length)
      if (/^post-draft\/[^/]+\/[^/]*$/.test(target) && localStorage.getItem(marker) === '1') void clearTarget(target).catch(() => {})
    }
  } catch { /* Retry on the next visit or focus once browser storage is available. */ }
}

if (typeof window !== 'undefined') {
  retryCleanup()
  window.addEventListener('focus', retryCleanup)
  window.addEventListener('xijie:private-drafts-erased', event => {
    const id = (event as CustomEvent<{ accountId?: string }>).detail?.accountId
    if (typeof id === 'string') void eraseDevicePosts('account.' + id).catch(() => {})
  })
}
