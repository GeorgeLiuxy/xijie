import type { Saved } from './model'

export type PreviewSaveFailure = 'storage-full' | 'storage-unavailable'

export function savePreviewAccount(key: string, snapshot: Saved): PreviewSaveFailure | undefined {
  try {
    // A single Web Storage write either replaces the complete snapshot or keeps its previous value.
    localStorage.setItem(key, JSON.stringify(snapshot))
  } catch (error) {
    return error instanceof DOMException && error.name === 'QuotaExceededError' ? 'storage-full' : 'storage-unavailable'
  }
}
