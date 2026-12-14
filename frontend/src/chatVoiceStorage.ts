import { openDeviceJournal } from './guestJournal'

function ownerPrefix(owner: string) {
  if (!owner.trim() || owner === 'login.undefined') throw new Error('A preview account is required')
  return `chat-voice/${encodeURIComponent(owner)}/`
}

function audioKey(owner: string, id: string) {
  if (!id.trim()) throw new Error('A voice recording ID is required')
  return ownerPrefix(owner) + encodeURIComponent(id)
}

async function voiceTransaction<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>) {
  const database = await openDeviceJournal()
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction('journal', mode)
      const request = action(transaction.objectStore('journal'))
      transaction.oncomplete = () => resolve(request.result)
      transaction.onabort = () => reject(transaction.error ?? new Error('Voice storage transaction aborted'))
    })
  } finally {
    database.close()
  }
}

export async function savePreviewChatVoice(owner: string, id: string, audio: Blob): Promise<void> {
  if (!audio.size) throw new Error('The voice recording is empty')
  const key = audioKey(owner, id)
  await voiceTransaction('readwrite', store => store.add(audio, key))
}

export async function readPreviewChatVoice(owner: string, id: string): Promise<Blob | undefined> {
  const key = audioKey(owner, id)
  const audio: unknown = await voiceTransaction('readonly', store => store.get(key))
  if (audio !== undefined && !(audio instanceof Blob)) throw new Error('Unreadable voice recording')
  return audio
}

export async function removePreviewChatVoice(owner: string, id: string): Promise<void> {
  const key = audioKey(owner, id)
  await voiceTransaction('readwrite', store => store.delete(key))
}

export async function erasePreviewChatVoices(owner: string): Promise<void> {
  const prefix = ownerPrefix(owner)
  const owned = IDBKeyRange.bound(prefix, prefix + '\uffff')
  await voiceTransaction('readwrite', store => store.delete(owned))
}
