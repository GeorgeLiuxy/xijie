import type { PostPhoto } from './model'

export type MediaContext = { accountId: string; sessionId: string; live: () => boolean; onUnauthorized: () => void }
export type PreparedPhoto = { blob: Blob; mimeType: string; byteSize: number; sha256: string }
export type PostPhotoReview = {
  signal: AbortSignal
  current: () => boolean
  processing?: (index: number) => void
  uploading?: (index: number) => void
  pending: (index: number) => void
  rejected: (index: number) => void
}
export type PhotoUploadMetadata = Omit<PreparedPhoto, 'blob'>
export type MediaPurpose = 'post_attachment' | 'person_photo' | 'gift_delivery_photo' | 'conversation_attachment'
export type MediaDTO = { id: string; purpose: MediaPurpose; status: 'awaiting_upload' | 'verifying' | 'ready' | 'rejected' | 'revoked' | 'deleted'; mimeType: string; byteSize: number; version: number; authorizationVersion: number; width?: number; height?: number; createdAt: string; updatedAt: string; failureCode?: string }
type Upload = { id: string; method: 'PUT'; url: string; requiredHeaders: Record<string, string>; expiresAt: string }
export type UploadIntent = { allocateKey: string; uploadKey: string; completeKey: string; mediaId?: string; uploadSlotId?: string; renewal?: { key: string; version: number; uploadKey: string; completeKey: string } }
export type MediaUploadKeys = Pick<UploadIntent, 'allocateKey' | 'uploadKey' | 'completeKey'>
export type PostMediaJournal = {
  keys: MediaUploadKeys[]
  replaceKey: (index: number, keys: MediaUploadKeys) => Promise<boolean>
}
const newUploadKeys = (): MediaUploadKeys => ({ allocateKey: crypto.randomUUID(), uploadKey: crypto.randomUUID(), completeKey: crypto.randomUUID() })
export type CaptureUploadJournal = { operationId: string; read: () => UploadIntent | undefined; write: (value: UploadIntent) => Promise<void>; key: (label: string) => Promise<string> }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const positive = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) > 0
const instant = (v: unknown): v is string => typeof v === 'string' && v.length <= 40 && Number.isFinite(Date.parse(v))
const inputTypes = ['image/jpeg', 'image/png', 'image/webp']
const MAX_INPUT = 10 * 1024 * 1024, MAX_OUTPUT = 1024 * 1024
export class MediaError extends Error { constructor(readonly status: number, readonly code: string, readonly reviewMediaId?: string) { super(code) } }
export function mediaReviewMessage(code: string | undefined, zh: boolean, writing = true): string | undefined {
  if (code === 'PUBLISHING_RESTRICTED' || code === 'ACCOUNT_SUSPENDED') return zh ? '这项操作已受限。请到「我 → 账号状态与申诉」查看原因。' : 'This action is restricted. See Me → Account status and appeals.'
  if (code === 'MEDIA_REVIEW_PENDING') return zh ? '照片正在安全审核，暂时无法使用。' + (writing ? '填写内容已保留，请稍后重试。' : '请稍后重新读取。') : 'The photo is under safety review and cannot be used yet. ' + (writing ? 'Your input is kept; please retry later.' : 'Please check again later.')
  if (code === 'MEDIA_REVIEW_UNAVAILABLE') return zh ? '照片安全审核暂时不可用。' + (writing ? '这次操作尚未完成，填写内容已保留，请稍后重试。' : '请稍后重新读取。') : 'Photo safety review is unavailable. ' + (writing ? 'This action is not complete. Your input is kept; please retry later.' : 'Please check again later.')
  if (code === 'CONTENT_REJECTED') return zh ? '有照片未通过安全审核，无法使用。' + (writing ? '填写内容已保留，请更换照片后重试。' : '') : 'A photo did not pass safety review and cannot be used.' + (writing ? ' Your input is kept; choose another photo and retry.' : '')
}
const invalid = () => new MediaError(502, 'INVALID_MEDIA_RESPONSE')
const canceled = () => new DOMException('Canceled', 'AbortError')
type PhotoOwner = Pick<MediaContext, 'accountId' | 'sessionId'>
type PhotoCache = typeof import('./privatePhotoCache')
let photos: Promise<PhotoCache | undefined> | undefined
function photoCache() {
  if (typeof document === 'undefined' || typeof window === 'undefined') return
  return photos ??= import('./privatePhotoCache').catch(() => undefined)
}
const reads = new Set<{ owner: PhotoOwner; id: string; controller: AbortController }>()
export async function evictPrivatePhoto(owner: PhotoOwner, id: string) {
  if (!uuid.test(id)) return
  for (const read of reads) if (read.id === id && read.owner.accountId === owner.accountId && read.owner.sessionId === owner.sessionId)
    read.controller.abort()
  await (await photoCache())?.evict(owner, id)
}
export function releasePrivatePhotoMemory(owner: PhotoOwner) {
  void photos?.then(cache => cache?.release(owner))
}
async function sha256(bytes: BufferSource) { return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(v => v.toString(16).padStart(2, '0')).join('') }
export function validatePostPhoto(value: PostPhoto): PostPhoto {
  if (!value || !uuid.test(value.id) || !positive(value.version) || value.mimeType !== 'image/webp' || !positive(value.byteSize) || value.byteSize > MAX_OUTPUT
    || !positive(value.width) || !positive(value.height) || Math.max(value.width, value.height) > 2048) throw invalid()
  return value
}
function media(value: MediaDTO, id?: string, purpose: MediaPurpose = 'post_attachment') {
  if (!value || !uuid.test(value.id) || id !== undefined && value.id !== id || value.purpose !== purpose
    || !['awaiting_upload', 'verifying', 'ready', 'rejected', 'revoked', 'deleted'].includes(value.status)
    || !inputTypes.includes(value.mimeType) || !positive(value.byteSize) || value.byteSize > MAX_INPUT || !positive(value.version) || !positive(value.authorizationVersion)
    || !instant(value.createdAt) || !instant(value.updatedAt)) throw invalid()
  if (value.status === 'ready') validatePostPhoto(value as PostPhoto)
  return value
}

// Service photo preflight. Prototype-only albums and chat retain their own helper.
export function socialPhotoDataUrl(file: File): Promise<string> {
  if (!inputTypes.includes(file.type) || !file.size || file.size > MAX_INPUT) return Promise.reject(new MediaError(400, 'INVALID_PHOTO_INPUT'))
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new MediaError(400, 'INVALID_PHOTO_INPUT'))
    reader.onload = () => {
      const image = new Image()
      image.onerror = () => reject(new MediaError(400, 'INVALID_PHOTO_INPUT'))
      image.onload = () => {
        try {
          if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth * image.naturalHeight > 32000000) throw new MediaError(400, 'INVALID_PHOTO_INPUT')
          const scale = Math.min(1, 2048 / Math.max(image.naturalWidth, image.naturalHeight)), canvas = document.createElement('canvas')
          canvas.width = Math.max(1, Math.round(image.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
          const drawing = canvas.getContext('2d'); if (!drawing) throw new MediaError(400, 'INVALID_PHOTO_INPUT')
          drawing.fillStyle = '#ffffff'; drawing.fillRect(0, 0, canvas.width, canvas.height); drawing.drawImage(image, 0, 0, canvas.width, canvas.height)
          resolve(canvas.toDataURL('image/jpeg', .86))
        } catch (error) { reject(error) }
      }
      image.src = String(reader.result)
    }
    reader.readAsDataURL(file)
  })
}

export async function preparePhotos(sources: string[]): Promise<PreparedPhoto[]> {
  if (sources.length > 9) throw new MediaError(400, 'INVALID_PHOTO_INPUT')
  const result: PreparedPhoto[] = []
  for (const source of sources) {
    if (typeof source !== 'string' || source.length > MAX_INPUT * 1.4 + 64) throw new MediaError(400, 'INVALID_PHOTO_INPUT')
    const parts = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(source)
    if (!parts) throw new MediaError(400, 'INVALID_PHOTO_INPUT')
    let bytes: Uint8Array<ArrayBuffer>
    try { bytes = Uint8Array.from(atob(parts[2]), c => c.charCodeAt(0)) } catch { throw new MediaError(400, 'INVALID_PHOTO_INPUT') }
    if (!bytes.length || bytes.length > MAX_INPUT) throw new MediaError(400, 'INVALID_PHOTO_INPUT')
    result.push({ blob: new Blob([bytes], { type: parts[1] }), mimeType: parts[1], byteSize: bytes.length, sha256: await sha256(bytes) })
  }
  return result
}

export class MediaClient {
  private requests = new Set<AbortController>()
  private intents = new Map<string, UploadIntent>()
  private keys = new Map<string, Set<string>>()
  constructor(readonly context: MediaContext, readonly purpose: MediaPurpose = 'post_attachment', readonly conversationId?: string, private capture?: CaptureUploadJournal) {
    if (capture && (purpose !== 'conversation_attachment' || !uuid.test(capture.operationId))) throw new MediaError(400, 'INVALID_PHOTO_INPUT')
  }
  private target(id: string, reading = false) {
    if (this.purpose === 'conversation_attachment') {
      if (!this.conversationId || !uuid.test(this.conversationId)) throw new MediaError(400, 'INVALID_PHOTO_INPUT')
      return { kind: 'conversation_message', id, conversationId: this.conversationId }
    }
    return { kind: this.purpose === 'gift_delivery_photo' ? 'gift_delivery' : this.purpose === 'person_photo' ? 'person_draft' : reading ? 'post' : 'post_intent', id }
  }
  dispose() { for (const request of this.requests) request.abort(); this.requests.clear() }
  private current() { if (!this.context.live()) throw canceled() }
  private async call<T>(path: string, init: RequestInit, consume: (response: Response) => Promise<T>, signal?: AbortSignal, timeout = 15000) {
    this.current()
    signal?.throwIfAborted()
    const controller = new AbortController(); this.requests.add(controller)
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; controller.abort() }, timeout)
    const check = () => { this.current(); signal?.throwIfAborted(); controller.signal.throwIfAborted() }
    try {
      const headers = new Headers(init.headers); headers.set('X-Xijie-Expected-Session', this.context.sessionId)
      const response = await fetch(path, { ...init, headers, credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: signal ? AbortSignal.any([controller.signal, signal]) : controller.signal })
      check()
      if (!response.ok) {
        const value = await response.json().catch(() => null); check()
        if (response.status === 401) this.context.onUnauthorized()
        if (response.status === 403 && ['PUBLISHING_RESTRICTED', 'ACCOUNT_SUSPENDED'].includes(value?.error?.code)) window.dispatchEvent(new CustomEvent('xijie:governance-change', {detail:this.context.sessionId}))
        throw new MediaError(response.status, value?.error?.code ?? 'MEDIA_REQUEST_FAILED')
      }
      const result = await consume(response); check(); return result
    } catch (error) {
      if (timedOut && !signal?.aborted && this.context.live()) throw new MediaError(408, 'MEDIA_REQUEST_TIMEOUT')
      throw error
    } finally { clearTimeout(timer); this.requests.delete(controller) }
  }
  private json<T>(path: string, init: RequestInit = {}, signal?: AbortSignal) {
    return this.call(path, init, async response => { const value = await response.json(); if (!value || value.data == null) throw invalid(); return value.data as T }, signal)
  }
  private async save(storageKey: string, value: UploadIntent) {
    this.current(); if (this.capture) { await this.capture.write(value); this.current() }; this.intents.set(storageKey, value)
    try { sessionStorage.setItem(storageKey, JSON.stringify(value)) } catch { /* The current scope retains operation identities. */ }
  }
  private async journalKey(clientPostId: string, index: number, photo: PhotoUploadMetadata, operationKey?: string) {
    const parts = [clientPostId, index, photo.sha256, photo.mimeType, photo.byteSize, ...(operationKey ? [operationKey] : [])]
    // Preserve existing space-post operation identities across this extension.
    const hash = await sha256(new TextEncoder().encode(JSON.stringify(this.purpose === 'post_attachment' ? parts : [this.purpose, ...parts])))
    this.current()
    return 'xijie.media.intent.' + this.context.accountId + '.' + hash
  }
  private async identity(clientPostId: string, index: number, photo: PhotoUploadMetadata, operationKey?: string, planned?: MediaUploadKeys) {
    if (this.capture && (clientPostId !== this.capture.operationId || operationKey !== this.capture.operationId || index !== 0)) throw new MediaError(409, 'PHOTO_INTENT_PENDING')
    const storageKey = await this.journalKey(clientPostId, index, photo, operationKey)
    let value = this.intents.get(storageKey)
    if (!value) {
      try {
        const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null') as UploadIntent | null
        if (saved && [saved.allocateKey, saved.uploadKey, saved.completeKey].every(k => uuid.test(k))
          && (saved.mediaId === undefined || uuid.test(saved.mediaId)) && (saved.uploadSlotId === undefined || uuid.test(saved.uploadSlotId))
          && (!saved.renewal || !!saved.mediaId && positive(saved.renewal.version) && [saved.renewal.key, saved.renewal.uploadKey, saved.renewal.completeKey].every(k => uuid.test(k)))) value = saved
      } catch { /* Corrupt metadata never grants access. */ }
      if (this.capture?.read()) value = this.capture.read()
      if (!value) value = this.capture ? { allocateKey: await this.capture.key('allocate'), uploadKey: await this.capture.key('upload'), completeKey: await this.capture.key('complete') }
        : (planned ?? newUploadKeys())
      await this.save(storageKey, value)
    }
    if (planned && (value.allocateKey !== planned.allocateKey || value.uploadKey !== planned.uploadKey || value.completeKey !== planned.completeKey)) {
      value = planned
      await this.save(storageKey, value)
    }
    const keys = this.keys.get(clientPostId) ?? new Set<string>(); keys.add(storageKey); this.keys.set(clientPostId, keys)
    return { storageKey, value }
  }
  // Local retirement of one stalled chat photo. Derivation never allocates an
  // upload identity or calls a service; the returned edits are synchronous so
  // the parent photo marker can be cleared or restored in the same turn.
  async conversationUploadJournal(photo: PhotoUploadMetadata, targetId: string, operationKey: string) {
    this.current()
    if (this.purpose !== 'conversation_attachment' || !uuid.test(this.context.accountId) || !uuid.test(targetId) || !uuid.test(operationKey)
      || !inputTypes.includes(photo.mimeType) || !positive(photo.byteSize) || photo.byteSize > MAX_INPUT || !/^[a-f0-9]{64}$/.test(photo.sha256)) throw new MediaError(400, 'INVALID_PHOTO_INPUT')
    this.target(targetId)
    const key = await this.journalKey(targetId, 0, photo, operationKey)
    const unavailable = () => new MediaError(503, 'PHOTO_RETRY_STORAGE_UNAVAILABLE')
    let previous: string | null
    try { previous = sessionStorage.getItem(key) } catch { throw unavailable() }
    const cached = this.intents.get(key)
    let mediaId = this.capture?.read()?.mediaId ?? cached?.mediaId
    if (!mediaId && previous) {
      try {
        const stored = JSON.parse(previous) as UploadIntent
        if (stored.mediaId && [stored.mediaId, stored.allocateKey, stored.uploadKey, stored.completeKey].every(id => uuid.test(id))) mediaId = stored.mediaId
      } catch { /* A corrupt upload journal cannot resume a photo. */ }
    }
    return {
      mediaId,
      remove: () => {
        this.current()
        try {
          if (sessionStorage.getItem(key) !== previous) throw new MediaError(409, 'PHOTO_RETRY_CHANGED')
          sessionStorage.removeItem(key)
          if (sessionStorage.getItem(key) !== null) throw unavailable()
          this.intents.delete(key); this.keys.get(targetId)?.delete(key)
        } catch (error) { throw error instanceof MediaError ? error : unavailable() }
      },
      restore: () => {
        this.current()
        try {
          const current = sessionStorage.getItem(key)
          if (current !== null && current !== previous) throw new MediaError(409, 'PHOTO_RETRY_CHANGED')
          if (previous !== null) sessionStorage.setItem(key, previous)
          if (sessionStorage.getItem(key) !== previous) throw unavailable()
          if (cached) this.intents.set(key, cached)
          if (previous !== null || cached) { const keys = this.keys.get(targetId) ?? new Set<string>(); keys.add(key); this.keys.set(targetId, keys) }
        } catch (error) { throw error instanceof MediaError ? error : unavailable() }
      },
    }
  }
  finish(clientPostId: string) {
    for (const key of this.keys.get(clientPostId) ?? []) { this.intents.delete(key); try { sessionStorage.removeItem(key) } catch { /* No raw photo content is stored. */ } }
    this.keys.delete(clientPostId)
  }
  async forgetUpload(photos: PhotoUploadMetadata[], targetId: string, operationKey: string) {
    for (const [index, photo] of photos.entries()) await this.identity(targetId, index, photo, operationKey)
    this.finish(targetId)
  }
  private checkReview(value: MediaDTO) {
    const code = value.failureCode
    if (code === 'MEDIA_REVIEW_PENDING' || code === 'MEDIA_REVIEW_UNAVAILABLE' || code === 'CONTENT_REJECTED') {
      throw new MediaError(code === 'MEDIA_REVIEW_UNAVAILABLE' ? 503 : code === 'MEDIA_REVIEW_PENDING' ? 423 : 409, code,
        code === 'MEDIA_REVIEW_PENDING' && value.status === 'verifying' ? value.id : undefined)
    }
  }
  private async ready(id: string, initial?: MediaDTO, signal?: AbortSignal) {
    const deadline = Date.now() + 90000
    let value = initial ?? media(await this.json<MediaDTO>('/v1/media/' + id, {}, signal), id, this.purpose)
    this.checkReview(value)
    while (value.status === 'verifying') {
      if (Date.now() >= deadline) throw new MediaError(408, 'MEDIA_PROCESSING_TIMEOUT')
      await new Promise(resolve => setTimeout(resolve, 750)); this.current(); signal?.throwIfAborted()
      value = media(await this.json<MediaDTO>('/v1/media/' + id, {}, signal), id, this.purpose)
      this.checkReview(value)
    }
    if (value.status !== 'ready') throw new MediaError(409, this.purpose === 'gift_delivery_photo' && ['rejected','revoked','deleted'].includes(value.status) ? 'PHOTO_NOT_READY' : value.failureCode ?? 'PHOTO_NOT_READY')
    return value.id
  }
  async upload(photos: PreparedPhoto[], clientPostId: string, operationKey?: string, onPersonReview?: (id:string)=>void) {
    try { return await this.uploadOrResume(photos, clientPostId, operationKey) }
    catch (error) {
      if (this.purpose !== 'person_photo' || photos.length !== 1 || !onPersonReview
        || !(error instanceof MediaError) || error.code !== 'MEDIA_REVIEW_PENDING' || !error.reviewMediaId) throw error
      onPersonReview(error.reviewMediaId)
      return []
    }
  }
  // Persist only the three request identities before a saved draft's first
  // allocation. Replaying allocation recovers the current resource on Media.
  async postUploadKeys(photos: PreparedPhoto[], clientId: string) {
    if (this.purpose !== 'post_attachment') throw new MediaError(400, 'INVALID_PHOTO_INPUT')
    const keys: MediaUploadKeys[] = []
    for (const [index, photo] of photos.entries()) {
      const { value: { allocateKey, uploadKey, completeKey } } = await this.identity(clientId, index, photo)
      keys.push({ allocateKey, uploadKey, completeKey })
    }
    return keys
  }
  private async replaceUploadKeys(storageKey: string, index: number, journal?: PostMediaJournal) {
    const keys = newUploadKeys()
    if (journal && !await journal.replaceKey(index, keys)) throw new MediaError(409, 'DEVICE_DRAFT_UNCONFIRMED')
    await this.save(storageKey, keys)
    return keys
  }
  async uploadPost(photos: PreparedPhoto[], clientPostId: string, review?: PostPhotoReview, journal?: PostMediaJournal) {
    if (this.purpose !== 'post_attachment') throw new MediaError(400, 'INVALID_PHOTO_INPUT')
    return this.uploadOrResume(photos, clientPostId, undefined, review, journal)
  }
  private async awaitPostReview(id: string, index: number, review: PostPhotoReview) {
    const { signal } = review
    const check = () => { this.current(); if (signal.aborted || !review.current()) throw canceled() }
    check()
    review.pending(index)
    for (let delay = 1000; ; delay = Math.min(delay * 2, 15000)) {
      check()
      await new Promise<void>((resolve, reject) => {
        const stop = () => { clearTimeout(timer); reject(canceled()) }
        const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve() }, delay)
        signal.addEventListener('abort', stop, { once: true })
      })
      check()
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') continue
      try {
        await this.describe(id, signal)
        check()
        if (typeof document === 'undefined' || document.visibilityState === 'visible') return
      } catch (error) {
        check()
        if (error instanceof MediaError && ['MEDIA_REVIEW_PENDING', 'MEDIA_PROCESSING'].includes(error.code)) continue
        if (error instanceof MediaError && error.code === 'CONTENT_REJECTED') review.rejected(index)
        throw error
      }
    }
  }
  // A refreshed gift journey can finish an upload/complete whose response was
  // lost without persisting the captured bytes or allocating another object.
  async resumeUpload(photos: PhotoUploadMetadata[], targetId: string, operationKey: string) {
    if (!['gift_delivery_photo', 'conversation_attachment'].includes(this.purpose)) throw new MediaError(400, 'INVALID_PHOTO_INPUT')
    return this.uploadOrResume(photos, targetId, operationKey)
  }
  private async complete(id: string, uploadSlotId: string, key: string, signal?: AbortSignal) {
    return media(await this.json<MediaDTO>('/v1/media/' + id + '/complete', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify({ uploadSlotId }),
    }, signal), id, this.purpose)
  }
  private async expireSlot(storageKey: string, intent: UploadIntent, version: number, hasBytes: boolean, index: number, journal?: PostMediaJournal) {
    if (this.purpose !== 'conversation_attachment') {
      if (hasBytes) await this.replaceUploadKeys(storageKey, index, journal)
      return
    }
    const key = (label: string) => this.capture ? this.capture.key(label + ':' + version) : crypto.randomUUID()
    await this.save(storageKey, { ...intent, renewal: {
      key: await key('renewal'), version, uploadKey: await key('renewal-upload'), completeKey: await key('renewal-complete'),
    } })
  }
  private async uploadOrResume(photos: (PhotoUploadMetadata & { blob?: Blob })[], clientPostId: string, operationKey?: string, review?: PostPhotoReview, journal?: PostMediaJournal) {
    if (!uuid.test(clientPostId) || photos.length < 1 || photos.length > (['gift_delivery_photo', 'conversation_attachment'].includes(this.purpose) ? 1 : this.purpose === 'person_photo' ? 6 : 9)
      || operationKey !== undefined && !uuid.test(operationKey)
      || journal && (this.purpose !== 'post_attachment' || journal.keys.length !== photos.length)
      || photos.some(photo => !inputTypes.includes(photo.mimeType) || !positive(photo.byteSize) || photo.byteSize > MAX_INPUT || !/^[a-f0-9]{64}$/.test(photo.sha256))) throw new MediaError(400, 'INVALID_PHOTO_INPUT')
    const ids: string[] = []
    let continuingReview = false
    const checkDraft = () => { if (review && (review.signal.aborted || !review.current())) throw canceled() }
    for (const [index, photo] of photos.entries()) {
      this.current(); checkDraft()
      review?.processing?.(index)
      const identity = await this.identity(clientPostId, index, photo, operationKey, journal?.keys[index])
      checkDraft()
      try {
      let intent = identity.value
      if (intent.mediaId) {
        let current: MediaDTO | undefined
        try { current = media(await this.json<MediaDTO>('/v1/media/' + intent.mediaId, {}, review?.signal), intent.mediaId, this.purpose) }
        catch (error) { if (!(this.purpose === 'person_photo' && error instanceof MediaError && error.status === 404)) throw error }
        // A retry checks the same review decision. A content rejection must not
        // turn into an automatic allocation of the same photo under a new ID.
        if (current) this.checkReview(current)
        if (current && (current.status === 'ready' || current.status === 'verifying')) { ids.push(await this.ready(current.id, current, review?.signal)); continue }
        // A successful PUT leaves Media in awaiting_upload until /complete. Verify
        // that exact slot first, even when the original PUT acknowledgement was lost.
        if (current?.status === 'awaiting_upload' && intent.uploadSlotId && !intent.renewal) {
          checkDraft()
          let accepted: MediaDTO | undefined
          try { accepted = await this.complete(current.id, intent.uploadSlotId, intent.completeKey, review?.signal) }
          catch (error) {
            checkDraft()
            if (error instanceof MediaError && error.code === 'UPLOAD_SLOT_EXPIRED') await this.expireSlot(identity.storageKey, intent, current.version, !!photo.blob, index, journal)
            if (!photo.blob || !(error instanceof MediaError) || error.code !== 'MEDIA_UPLOAD_NOT_COMPLETE') throw error
          }
          if (accepted) { ids.push(await this.ready(current.id, accepted, review?.signal)); continue }
        }
        if ((continuingReview || ['gift_delivery_photo', 'conversation_attachment'].includes(this.purpose)) && current && ['rejected', 'revoked', 'deleted'].includes(current.status)) throw new MediaError(409, 'PHOTO_NOT_READY')
        if (!current || ['rejected', 'revoked', 'deleted'].includes(current.status)) {
          if (this.capture) throw new MediaError(409, 'PHOTO_NOT_READY')
          intent = await this.replaceUploadKeys(identity.storageKey, index, journal)
        }
      }
      checkDraft()
      const renewal = this.purpose === 'conversation_attachment' ? intent.renewal : undefined
      const created = renewal ? await this.json<{ media: MediaDTO; upload: Upload }>('/v1/media/' + intent.mediaId + '/upload-slots', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': renewal.key, 'If-Match': '"v' + renewal.version + '"' }, body: '{}',
      }) : await this.json<{ media: MediaDTO; upload: Upload }>('/v1/media', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': intent.allocateKey }, body: JSON.stringify({ mimeType: photo.mimeType, byteSize: photo.byteSize, sha256: photo.sha256, purpose: this.purpose, target: this.target(clientPostId) }) }, review?.signal)
      const resource = media(created?.media, intent.mediaId, this.purpose), slot = created?.upload
      if (renewal) {
        if (resource.id !== intent.mediaId) throw invalid()
        if (this.capture && (!slot || !uuid.test(slot.id))) throw invalid()
        intent = { ...intent, uploadKey: renewal.uploadKey, completeKey: renewal.completeKey, renewal: undefined, ...(this.capture ? { uploadSlotId: slot.id } : {}) }; await this.save(identity.storageKey, intent)
      }
      if (resource.status !== 'awaiting_upload') {
        intent = { ...intent, mediaId: resource.id }; await this.save(identity.storageKey, intent)
        this.checkReview(resource)
      }
      if (resource.status === 'ready' || resource.status === 'verifying') { intent = { ...intent, mediaId: resource.id }; await this.save(identity.storageKey, intent); ids.push(await this.ready(resource.id, resource, review?.signal)); continue }
      if (resource.status !== 'awaiting_upload' || resource.mimeType !== photo.mimeType || resource.byteSize !== photo.byteSize || !slot || !uuid.test(slot.id)
        || slot.method !== 'PUT' || slot.url !== '/v1/media/' + resource.id + '/uploads/' + slot.id || !instant(slot.expiresAt)
        || !slot.requiredHeaders || Object.keys(slot.requiredHeaders).length !== 1 || slot.requiredHeaders['Content-Type'] !== photo.mimeType) throw invalid()
      intent = { ...intent, mediaId: resource.id, uploadSlotId: slot.id }; await this.save(identity.storageKey, intent)
      try {
        checkDraft()
        if (Date.parse(slot.expiresAt) <= Date.now()) throw new MediaError(409, 'UPLOAD_SLOT_EXPIRED')
        if (photo.blob) {
          review?.uploading?.(index)
          checkDraft()
          await this.call(slot.url, { method: 'PUT', headers: { ...slot.requiredHeaders, 'Idempotency-Key': intent.uploadKey }, body: photo.blob }, async () => undefined, review?.signal, 30000)
        }
        checkDraft()
        const accepted = await this.complete(resource.id, slot.id, intent.completeKey, review?.signal)
        ids.push(await this.ready(resource.id, accepted, review?.signal))
      } catch (error) {
        // A confirmed expired slot cannot accept this operation. Its next manual
        // attempt uses a fresh allocation, unlike an unknown transport result.
        if (error instanceof MediaError && error.code === 'UPLOAD_SLOT_EXPIRED') await this.expireSlot(identity.storageKey, intent, resource.version, !!photo.blob, index, journal)
        throw error
      }
      } catch (error) {
        checkDraft()
        if (review && error instanceof MediaError) {
          if (error.code === 'CONTENT_REJECTED') review.rejected(index)
          if (error.code === 'MEDIA_REVIEW_PENDING' && error.reviewMediaId) {
            // Resume inside this batch only. Earlier photos and their upload slots are never retried.
            await this.awaitPostReview(error.reviewMediaId, index, review)
            continuingReview = true
            ids.push(error.reviewMediaId)
            continue
          }
        }
        // This method is used only before Social submission. A confirmed
        // changed upload authorization retires this allocation, while keeping
        // its parent post identity. Submitted posts replay their fixed IDs.
        if (!['gift_delivery_photo', 'conversation_attachment'].includes(this.purpose) && error instanceof MediaError && error.code === 'AUTHORIZATION_CHANGED') await this.replaceUploadKeys(identity.storageKey, index, journal)
        throw error
      }
    }
    this.current(); return ids
  }
  async describe(id: string, signal?: AbortSignal) {
    const value = media(await this.json<MediaDTO>('/v1/media/' + id, {}, signal), id, this.purpose)
    this.checkReview(value)
    if (value.status === 'verifying' && !value.failureCode) throw new MediaError(423, 'MEDIA_PROCESSING')
    if (value.status !== 'ready') throw new MediaError(409, value.failureCode ?? 'PHOTO_NOT_READY')
    return validatePostPhoto(value as PostPhoto)
  }
  async read(photo: PostPhoto, postId: string, signal: AbortSignal, thumbnail = this.purpose === 'conversation_attachment') {
    validatePostPhoto(photo); if (!uuid.test(postId)) throw invalid()
    const pending = { owner: this.context, id: photo.id, controller: new AbortController() }
    this.requests.add(pending.controller); reads.add(pending)
    try {
      return await this.readAuthorized(photo, postId, AbortSignal.any([signal, pending.controller.signal]), thumbnail)
    } catch (error) {
      if (error instanceof MediaError && ([401, 403, 404, 410].includes(error.status) ||
        ['AUTHORIZATION_CHANGED', 'CONTENT_REJECTED', 'MEDIA_REVIEW_PENDING'].includes(error.code))) void evictPrivatePhoto(this.context, photo.id)
      throw error
    } finally { this.requests.delete(pending.controller); reads.delete(pending) }
  }
  private async readAuthorized(photo: PostPhoto, postId: string, signal: AbortSignal, thumbnail: boolean) {
    const cache = photoCache()
    const proof = await this.json<{ mode: string; url: string; expiresAt: string; authorizationVersion: number; readProof: string }>('/v1/media/' + photo.id + '/read-url', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify({ purpose: this.purpose, target: this.target(postId, true) }),
    }, signal)
    if (!proof || proof.mode !== 'authorized_stream' || proof.url !== '/v1/media/' + photo.id + '/content' || !instant(proof.expiresAt) || Date.parse(proof.expiresAt) <= Date.now()
      || !positive(proof.authorizationVersion) || typeof proof.readProof !== 'string' || proof.readProof.length > 2048 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(proof.readProof)) throw invalid()
    const download = () => this.call(proof.url, { headers: { 'X-Media-Read-Proof': proof.readProof } }, async response => {
      const blob = await response.blob()
      if (blob.type !== photo.mimeType || blob.size !== photo.byteSize || blob.size > MAX_OUTPUT) throw invalid()
      return blob
    }, signal)
    const store = await cache
    if (!store) return download()
    return store.read({
      accountId: this.context.accountId, sessionId: this.context.sessionId, photo, purpose: this.purpose,
      targetId: postId, conversationId: this.conversationId, authorizationVersion: proof.authorizationVersion,
      expires: Date.parse(proof.expiresAt), thumbnail,
    }, () => { this.current(); signal.throwIfAborted() }, download)
  }
}
