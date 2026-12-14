import { openDeviceJournal } from './guestJournal'
import type { PendingChatVoice } from './serviceChatVoices'

export type ChatVoiceOutboxScope = { mode: 'service' | 'preview'; owner: string; personId: string }

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i
const erased = new Set<string>()
const writes = new Map<string, Promise<PendingChatVoice | undefined>>()
const ownerPrefix = (owner: string) => `chat-voice-outbox/${encodeURIComponent(owner)}/`
const keyOf = ({ mode, owner, personId }: ChatVoiceOutboxScope) => {
  if (!owner.trim() || owner === 'login.undefined' || !personId.trim()
    || mode === 'service' && (!owner.startsWith('account.') || !uuid.test(owner.slice(8)) || !uuid.test(personId))) {
    throw new Error('Voice outbox scope unavailable')
  }
  return ownerPrefix(owner) + mode + '/' + encodeURIComponent(personId)
}

function wasErased(owner: string) {
  if (erased.has(owner)) return true
  if (!owner.startsWith('account.')) return false
  try { return localStorage.getItem('xijie.private-drafts-erased.' + owner.slice(8)) === '1' }
  catch { return false }
}

function readClip(value: unknown): PendingChatVoice | undefined {
  if (value === undefined) return
  const clip = value as PendingChatVoice
  if (!clip || !uuid.test(clip.id) || !(clip.audio instanceof Blob) || !clip.audio.size
    || !Number.isInteger(clip.durationMs) || clip.durationMs < 250 || clip.durationMs > 22_000) {
    throw new Error('Unreadable pending recording')
  }
  return clip
}

async function change(scope: ChatVoiceOutboxScope, update?: (current: PendingChatVoice | undefined) => PendingChatVoice | undefined) {
  const key = keyOf(scope)
  const database = await openDeviceJournal()
  try {
    if (wasErased(scope.owner)) return
    return await new Promise<PendingChatVoice | undefined>((resolve, reject) => {
      const transaction = database.transaction('journal', update ? 'readwrite' : 'readonly')
      const storage = transaction.objectStore('journal')
      const request = storage.get(key)
      let result: PendingChatVoice | undefined, failure: unknown
      transaction.oncomplete = () => resolve(result)
      transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('Voice outbox transaction aborted'))
      request.onsuccess = () => {
        try {
          if (wasErased(scope.owner)) return
          const current = readClip(request.result)
          result = update ? update(current) : current
          if (update && result !== current) {
            if (result) storage.put(result, key)
            else storage.delete(key)
          }
        } catch (error) { failure = error; transaction.abort() }
      }
    })
  } finally { database.close() }
}

function write(scope: ChatVoiceOutboxScope, update: (current: PendingChatVoice | undefined) => PendingChatVoice | undefined) {
  const key = keyOf(scope)
  const previous = writes.get(key)
  const pending = previous ? previous.catch(() => {}).then(() => change(scope, update)) : change(scope, update)
  writes.set(key, pending)
  const finished = () => { if (writes.get(key) === pending) writes.delete(key) }
  void pending.then(finished, finished)
  return pending
}

export async function readChatVoiceOutbox(scope: ChatVoiceOutboxScope) {
  await writes.get(keyOf(scope))?.catch(() => {})
  return change(scope)
}

export async function saveChatVoiceOutbox(scope: ChatVoiceOutboxScope, clip: PendingChatVoice) {
  readClip(clip)
  const saved = await write(scope, current => {
    if (current && current.id !== clip.id) throw new Error('Another recording is awaiting a decision')
    return current ?? clip
  })
  if (!saved || wasErased(scope.owner)) throw new Error('Voice outbox is unavailable')
}

export async function clearChatVoiceOutbox(scope: ChatVoiceOutboxScope, id: string) {
  await write(scope, current => current?.id === id ? undefined : current)
}

export async function erasePendingChatVoice(scope: ChatVoiceOutboxScope) {
  await write(scope, () => undefined)
}

async function eraseVoiceOutbox(owner: string) {
  const database = await openDeviceJournal()
  try {
    const prefix = ownerPrefix(owner)
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction('journal', 'readwrite')
      transaction.oncomplete = () => resolve()
      transaction.onabort = () => reject(transaction.error)
      transaction.objectStore('journal').delete(IDBKeyRange.bound(prefix, prefix + '\uffff'))
    })
  } finally { database.close() }
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('xijie:private-drafts-erased', event => {
    const accountId = (event as CustomEvent<{ accountId?: string }>).detail?.accountId
    if (typeof accountId !== 'string' || !uuid.test(accountId)) return
    const owner = 'account.' + accountId
    erased.add(owner)
    void eraseVoiceOutbox(owner).catch(() => {})
  })
}
