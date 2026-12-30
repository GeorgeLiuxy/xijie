import type { PostPhoto } from './model'
import type { MediaContext, MediaPurpose } from './serviceMedia'

type Owner = Pick<MediaContext, 'accountId' | 'sessionId'>
type Key = Owner & { kind: 'image'; key: string }
type Entry = { binding: string; blob: Blob; at: number }
type Bridge = {
  isNativePlatform?: () => boolean
  isPluginAvailable?: (name: string) => boolean
  nativePromise: (name: string, method: string, data: object) => Promise<{ value?: string; token?: string }>
}
type Read = Owner & {
  photo: PostPhoto; purpose: MediaPurpose; targetId: string; conversationId?: string
  authorizationVersion: number; expires: number; thumbnail: boolean
}

// The browser has no persistent copy. The native caches additionally cap encrypted
// entries at 48 MiB / 256 items / 48 hours, under its verified session binding.
const memory = new Map<string, Entry>()
const active = new Set<{ id: string; canceled: boolean }>()
const pending = new Map<string, { id: string; task: Promise<Blob> }>()
const nativeLimit = 1024 * 1024, memoryLimit = 12 * nativeLimit, maxEdge = 768
let used = 0, current: Owner | undefined
const same = (a: Owner, b?: Owner) => a.accountId === b?.accountId && a.sessionId === b.sessionId
const photoKey = (id: string, thumb: boolean) => 'photo-v1:' + id + (thumb ? ':thumb' : ':full')

async function native(method: 'read' | 'write' | 'remove' | 'clear', data: Key | (Owner & {kind: 'image'}), extra?: { token: string; value: string }) {
  let timer: number | undefined
  try {
    const bridge = (window as Window & { Capacitor?: Bridge }).Capacitor
    if (!bridge?.isNativePlatform?.() || bridge.isPluginAvailable?.('OfflineCache') === false) return
    return await Promise.race([
      bridge.nativePromise('OfflineCache', method, { ...data, ...extra }),
      new Promise<undefined>(resolve => { timer = window.setTimeout(resolve, 400) }),
    ])
  } catch { return } finally { window.clearTimeout(timer) }
}

function forget(key: string) {
  const previous = memory.get(key)
  if (previous) { used -= previous.blob.size; memory.delete(key) }
}
function remember(key: string, entry: Entry) {
  forget(key)
  memory.set(key, entry); used += entry.blob.size
  while (memory.size > 48 || used > memoryLimit) forget(memory.keys().next().value!)
}

export function release(owner?: Owner) {
  if (owner && !same(owner, current)) return
  for (const item of active) item.canceled = true
  pending.clear()
  memory.clear(); used = 0
}
export async function evict(owner: Owner, id: string) {
  if (same(owner, current)) {
    for (const item of active) if (item.id === id) item.canceled = true
    for (const [binding, item] of pending) if (item.id === id) pending.delete(binding)
    forget(photoKey(id, false)); forget(photoKey(id, true))
  }
  await Promise.all([false, true].map(thumb => native('remove', {
    accountId: owner.accountId, sessionId: owner.sessionId, kind: 'image', key: photoKey(id, thumb),
  })))
}
function invalidate() {
  release()
  if (current) void native('clear', { ...current, kind: 'image' })
}
window.addEventListener('pagehide', () => release())
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') release() })
for (const event of ['xijie:consents-changed', 'xijie:governance-change', 'xijie:private-drafts-erased', 'xijie:reported-message-hidden'])
  window.addEventListener(event, invalidate)

// A digest over both the edition and bytes prevents using stale entries or
// confusing a thumbnail with its full image. No URL or proof is persisted.
async function digest(binding: string, bytes: Uint8Array) {
  const header = new TextEncoder().encode(binding)
  const data = new Uint8Array(header.length + bytes.length)
  data.set(header); data.set(bytes, header.length)
  return new Uint8Array(await crypto.subtle.digest('SHA-256', data))
}
async function encode(blob: Blob, binding: string) {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const hash = await digest(binding, bytes)
  let raw = String.fromCharCode(...hash)
  for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(raw)
}
async function decode(value: string, binding: string, size?: number) {
  if (value.length > Math.ceil(nativeLimit / 3) * 4) return
  const raw = atob(value)
  if (raw.length <= 32 || raw.length > nativeLimit || size !== undefined && raw.length !== size + 32) return
  const bytes = new Uint8Array(raw.length - 32)
  for (let i = 0; i < bytes.length; i++) bytes[i] = raw.charCodeAt(i + 32)
  const hash = await digest(binding, bytes)
  if (hash.every((byte, i) => byte === raw.charCodeAt(i))) return new Blob([bytes], { type: 'image/webp' })
}
async function thumbnail(blob: Blob, photo: PostPhoto) {
  const scale = maxEdge / Math.max(photo.width, photo.height)
  const width = Math.max(1, Math.round(photo.width * scale)), height = Math.max(1, Math.round(photo.height * scale))
  const canvas = new OffscreenCanvas(width, height), ctx = canvas.getContext('2d')
  if (!ctx) return
  const image = await createImageBitmap(blob, { resizeWidth: width, resizeHeight: height, resizeQuality: 'high' })
  try {
    ctx.drawImage(image, 0, 0, width, height)
    const small = await canvas.convertToBlob({type: 'image/webp', quality: .86})
    if (small.type === blob.type && small.size > 0 && small.size < blob.size) return small
  } finally { image.close() }
}

// Invoked only after /read-url has validated the current owner, purpose and
// source. Even a hot hit requires that fresh server response on every read.
export async function read(options: Read, check: () => void, download: () => Promise<Blob>) {
  check()
  const { accountId, sessionId, photo, purpose, conversationId, targetId, authorizationVersion } = options
  if (!same(options, current)) { release(); current = { accountId, sessionId } }
  const operation = { id: photo.id, canceled: false }
  active.add(operation)
  const valid = () => {
    check()
    if (operation.canceled || document.visibilityState === 'hidden' || Date.now() >= options.expires)
      throw new DOMException('Photo no longer available', 'AbortError')
  }
  async function load(thumb: boolean): Promise<Blob> {
    valid()
    const key = photoKey(photo.id, thumb)
    const binding = JSON.stringify([accountId, sessionId, key, purpose, conversationId, targetId, authorizationVersion,
      photo.version, photo.width, photo.height, photo.byteSize, photo.mimeType])
    const cached = memory.get(key)
    const now = Date.now()
    if (cached?.binding === binding && now >= cached.at && now - cached.at < 600_000) {
      remember(key, cached)
      return cached.blob
    }
    // Only coalesce work after each caller has obtained its own read proof.
    // The caller's authorization and lifetime are checked again on delivery.
    const existing = pending.get(binding)
    if (existing) {
      try {
        const result = await existing.task
        valid()
        return result
      } catch (error) {
        valid()
        // If the initiating view went away, an independent reader can still
        // fetch using its own proof. Never retry a denied server response.
        if ((error as Error)?.name !== 'AbortError') throw error
        return load(thumb)
      }
    }
    const task = populate(thumb, key, binding)
    pending.set(binding, { id: photo.id, task })
    try { return await task } finally {
      if (pending.get(binding)?.task === task) pending.delete(binding)
    }
  }
  async function populate(thumb: boolean, key: string, binding: string): Promise<Blob> {
    forget(key)
    const address: Key = { accountId, sessionId, key, kind: 'image' }
    const stored = await native('read', address)
    valid()
    if (!stored && typeof Event === 'function') window.dispatchEvent(new Event('xijie:offline-cache-needed'))
    if (stored?.value) {
      const hit = await decode(stored.value, binding, thumb ? undefined : photo.byteSize).catch(() => undefined)
      valid()
      if (hit) { remember(key, { binding, blob: hit, at: Date.now() }); return hit }
    }
    const original = thumb ? await load(false) : await download()
    valid()
    const blob = thumb ? await thumbnail(original, photo).catch(() => undefined) : original
    if (!blob) return original
    valid()
    remember(key, { binding, blob, at: Date.now() })
    if (stored?.token && blob.size + 32 <= nativeLimit) {
      const value = await encode(blob, binding).catch(() => undefined)
      valid()
      if (value) void native('write', address, { token: stored.token, value })
    }
    return blob
  }
  try {
    valid()
    const blob = await load(options.thumbnail && Math.max(photo.width, photo.height) > maxEdge &&
      typeof createImageBitmap === 'function' && typeof OffscreenCanvas === 'function')
    valid()
    return blob
  } finally { active.delete(operation) }
}
