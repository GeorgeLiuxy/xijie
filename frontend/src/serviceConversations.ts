import { useCallback, useEffect, useRef, useState } from 'react'
import { fmtTime, isZh, useI18n } from './i18n'
import { validateGiftDelivery, validateReceivedGift, type GiftDeliveryDTO, type ReceivedGiftDTO } from './serviceGifts'
import { nid, type Msg, type PostPhoto } from './model'
import { evictPrivatePhoto, MediaClient, MediaError, mediaReviewMessage, validatePostPhoto } from './serviceMedia'
import { offlineHint, routeChanged, serviceReached, transientRead } from './mobile/connectivity'
import { conversationRetryAt, type ChatEvents } from './conversationEvents'
import type { ThreadWriter } from './mobile/offlineThreads'
import { ChatPhotoUpload, readChatPhotoIntent, type ChatPhotoIntent } from './serviceChatPhotos'
import type { ReadPrivatePhoto } from './PrivatePhoto'
import { giftMessageText } from './gifts/messageText'
import type { ConversationAnchor } from './serviceConversationSearch'
import { needsCurrentSelfHarmSupport } from '../../backend/services/conversations/src/conversation-safety'
import type { ChatCaptureClient, CaptureRecord } from './mobile/chatCapture'

export type ConversationTarget = { kind: 'direct'; personId: string } | { kind: 'gather'; worldId: string }
export type ServiceConversation = {
  historyHint?: string
  recentThreads?: RecentThreads
  localThreads?: ThreadWriter
  expiresAt?: number
  updates?: ChatEvents
  chatCapture?: ChatCaptureClient
  storyBranchId?: string
  storyBranchName?: string
  sessionId: string
  accountId: string
  anchor?: ConversationAnchor
  onUnauthorized: () => void
  onOpenSettings?: () => void
  onMissing?: () => void
  onMessages?: (messages: Msg[]) => void
  onRemoved?: (messageId: string) => void
} & ({ personId: string; target?: never } | { target: ConversationTarget; personId?: never })
const targetOf = (service: ServiceConversation): ConversationTarget => service.target ?? { kind: 'direct', personId: service.personId! }
const targetKey = (service: ServiceConversation) => { const target = targetOf(service); return service.storyBranchId?'story:'+service.storyBranchId:target.kind + ':' + (target.kind === 'direct' ? target.personId : target.worldId) }
const conversationPath=(scope:Scope,id:string)=>scope.service.storyBranchId?'/v1/story-branches/'+scope.service.storyBranchId:'/v1/conversations/'+id
const gathering = (service: ServiceConversation) => targetOf(service).kind === 'gather'
export type ConversationSummary = {
  firstUnreadReplyId?: string
  kind: 'direct' | 'gather'
  conversationId: string | null
  personId: string | null
  worldId: string | null
  title: string
  lastCall?: {id:string;mode:'voice';endedAt:string;durationSeconds:number}
  lastMessage: {
    id: string; kind: string; preview: string; createdAt: string
    author?: { kind: 'self' } | { kind: 'persona'; personId?: string; displayName: string; aiGenerated: true }
  } | null
  lastActivityAt: string | null
}
type UnreadLetterReply = { personId: string; letterId: string; createdAt: string }
type Message = {
  unreadReply?: true
  inputMode?:'typed'|'transcribed'
  id: string; conversationId: string; sequence: string; kind: 'text' | 'gift' | 'photo'; text: string; photo?: Omit<PostPhoto, 'id'> & { mediaId: string }; gift?: (GiftDeliveryDTO & { deliveryId: string; direction?: 'sent' }) | (ReceivedGiftDTO & { direction: 'received'; receivedGiftId: string }); canSuggestMemory?: boolean
  author: { kind: 'self' } | { kind: 'persona'; personId?: string; displayName: string; aiGenerated: true }
  createdAt: string; version: number; clientMessageId?: string; generationJobId?: string; generationKind?: 'gather_reply' | 'photo_reply' | 'story_reply'; sourceDomain?: 'virtual_action' | 'virtual_context'
}
type Job = {
  id: string; state: 'queued' | 'running' | 'succeeded' | 'failed' | 'blocked' | 'canceled'
  version: number; failure?: { code: string; retryable: boolean }
  kind?: 'gather_reply' | 'photo_reply' | 'story_reply'; replyIds?: string[]
}
type Envelope<T> = { data: T; meta?: { nextCursor?: string | null; afterCursor?: string | null } }
type Detail = { id: string; kind?: 'direct' | 'gather'; worldId?: string; personId?: string | null; canSend?: boolean; version?: number }
const threadKey = (service: ServiceConversation, lang: string) =>
  JSON.stringify([service.accountId, targetKey(service), service.sessionId, lang, service.anchor])
const openRequest = (service: ServiceConversation, key: string) => ({
  method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
  body: JSON.stringify(targetOf(service)),
})
const firstPagePath = (id: string) => '/v1/conversations/' + id + '/messages?direction=older&limit=50'
type ReplyAvailability = {
  photoReplyModelAvailable?: boolean
  directChatModelAvailable?: boolean
  aiTextProcessing?: { allowed: boolean }
  directTextProcessing?: { allowed: boolean }
  requiresProductionModelConsent?: boolean
  productionModelExecution?: { allowed: boolean }
  storyStorage?: { allowed: boolean; authorizationVersion: number }
  chatPhotoStorage?: { allowed: boolean; authorizationVersion: number }
  chatImageReplies?: { allowed: boolean; authorizationVersion: number }
}
function photoAuthority(meta?: ReplyAvailability) {
  const grants = [meta?.storyStorage, meta?.chatPhotoStorage, meta?.chatImageReplies]
  if (grants.every(grant => grant?.allowed === true && Number.isSafeInteger(grant.authorizationVersion) && grant.authorizationVersion > 0))
    return grants.map(grant => grant!.authorizationVersion).join('.')
}
type Intent = { accountId: string; storyBranchId?:string; conversationId?: string; text: string; clientMessageId: string; key: string; target: ConversationTarget; body: { clientMessageId: string; kind: 'text'; text: string; inputMode: 'typed'|'transcribed' }; awaitingReceipt?: boolean; editable?: true; retryAt?: number }
export type HistoryState = 'checking' | 'ready' | 'reconnecting' | 'permission' | 'restricted' | 'reauth' | 'unavailable'
function accessPaused(state?: HistoryState) {
  return state === 'permission' || state === 'restricted' || state === 'reauth' || state === 'unavailable'
}
type ReplyProgress = 'waiting' | 'running' | 'syncing' | 'offline'
type Scope = {
  key: string; service: ServiceConversation; lifetime: AbortController; requests: Set<AbortController>
  conversation?: string; opening?: Promise<string>; openKey: string
  messages: Map<string, Message>; ids: Map<string, number>; removed: Set<string>
  verifiedAt?: number; syncedAt?: number; cacheEpoch?: number
  firstPage?: { oldest: string; cursor: string }
  archived?: Msg[]
  pages: number; older: string | null; after: string | null; readVersion: number; reading?: AbortController
  anchor?: string; olderPages: number; newerPages: number; authorityRevision: number; expanding: boolean
  jobs: Map<string, { terminal: boolean; progress?: ReplyProgress; checking?: boolean; notify: boolean; supportOnReceipt?: boolean; kind?: 'gather_reply' | 'photo_reply' | 'story_reply' }>; sending: boolean
  latestDirectJob?: string
  // Ephemeral presentation hint for a new, uninterrupted direct text turn.
  liveTextTurn?: { clientMessageId: string; sentAt: number }
  pollSoon?: (directTextJob?: string) => void
  historyState?: HistoryState; serverWait?: number
  retryAt: number; jobsRetryAt?: number; jobFailures?: number
  deleteKeys: Map<string, string>; deleting: Set<string>; polling: boolean; intent?: Intent; uiMessages?: Msg[]; inaccessible?: boolean
  replyBaseline?: string; noticedReplies: Set<string>
  editableIntent?: Intent
  replyCheck?: AbortController
  replyRead?: Promise<void>
  needsTextConsent?: boolean
  repliesPaused?: boolean
  photoRepliesPaused?: boolean
  cannotAcceptText?: boolean
  ordinaryTextPaused?: boolean
  photoAuthority?: string
  canSend?: boolean
  photoUpload?: ChatPhotoUpload; photoNeedsSelection?: boolean; photoCaptureMissing?: boolean; photoReviewCode?: string
  checkingReview?: boolean; photoSending?: boolean; reviewDelay?: number; nextReviewAt?: number
}
type View = { key: string; historyState?: HistoryState; messages: Msg[]; loading: boolean; sending: boolean; typing: boolean; replyProgress?: ReplyProgress; hasOlder: boolean; hasNewer: boolean; focusServerId?: string; canSend?: boolean; pendingText?: string; pendingInputMode?:'typed'|'transcribed'
  retryWaiting?: boolean
  pendingPhoto?: boolean; photoSending?: boolean; photoPreview?: string; photoNeedsSelection?: boolean; photoCaptureMissing?: boolean; photoReviewCode?: string
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const emptyView = (key = ''): View => ({ key, messages: [], loading: false, sending: false, typing: false, hasOlder: false, hasNewer: false })

// Owned by the authenticated AppInner. No transcript, grant, job, or cursor
// is written to device storage. Never restore a draft as an acknowledged row.
const pollMs = 5000
const reconcileMs = 30000
const pageSize = 50
type RecentThread = {
  id: string; messages: Message[]; visible: Msg[]; pages: number
  firstPage?: Scope['firstPage']
  older: string | null; after: string | null; verifiedAt: number; syncedAt: number
}
// A single explicit tap may precede the chat component by a code download.
// These requests have no right to publish. The mounted chat must take both,
// then verify the normal binding, revisions, and page before rendering a row.
type Opening = {
  key: string; hint: string; openKey: string; deadline: number; timer: number
  binding: AbortController; preview: AbortController
  detail: Promise<Envelope<Detail>>; page: Promise<Envelope<Message[]>>
}
export class RecentThreads {
  constructor(readonly updates?: ChatEvents) {}
  private windows = new Map<string, RecentThread>()
  private opening?: Opening
  // Only the time of a confirmed empty result. Never keep letter or call bodies.
  readonly emptyChecks = new Map<string, number>()
  epoch = 0
  clear() { this.cancelOpening(); this.windows.clear(); this.emptyChecks.clear(); this.epoch++ }
  cancelOpening() {
    const pending = this.opening
    if (!pending) return
    this.opening = undefined
    window.clearTimeout(pending.timer)
    pending.binding.abort()
    pending.preview.abort()
  }
  beginOpening(service: ServiceConversation, lang: string) {
    const key = threadKey(service, lang), hint = service.historyHint, target = targetOf(service)
    if (this.opening?.key === key && this.opening.hint === hint && Date.now() < this.opening.deadline) return
    this.cancelOpening()
    if (target.kind !== 'direct' || !hint || !uuid.test(hint) || !uuid.test(target.personId) ||
        service.anchor || service.storyBranchId || document.visibilityState !== 'visible' ||
        offlineHint() || !service.expiresAt || Date.now() >= service.expiresAt ||
        readIntent(service) || readChatPhotoIntent(service.accountId, target.personId) || this.get(key, service)) return
    const openKey = crypto.randomUUID(), binding = new AbortController(), preview = new AbortController()
    const timeout = AbortSignal.timeout(10_000)
    const detail = read<Detail>('/v1/conversations', service.sessionId, AbortSignal.any([binding.signal, timeout]), openRequest(service, openKey))
    const page = read<Message[]>(firstPagePath(hint), service.sessionId, AbortSignal.any([preview.signal, timeout]))
    // Observe rejections even if the user leaves before the component mounts.
    // The owner still awaits the original promises and handles each failure.
    void Promise.allSettled([detail, page])
    const timer = window.setTimeout(() => { if (this.opening?.openKey === openKey) this.cancelOpening() }, 2000)
    this.opening = { key, hint, openKey, deadline: Math.min(service.expiresAt, Date.now() + 2000), timer, binding, preview, detail, page }
  }
  takeOpening(key: string, service: ServiceConversation) {
    const pending = this.opening
    if (!pending) return
    if (pending.key !== key || pending.hint !== service.historyHint || Date.now() >= pending.deadline ||
        document.visibilityState !== 'visible' || offlineHint() ||
        service.anchor || service.storyBranchId || !service.personId ||
        readIntent(service) || readChatPhotoIntent(service.accountId, service.personId)) {
      this.cancelOpening()
      return
    }
    window.clearTimeout(pending.timer)
    this.opening = undefined
    return pending
  }
  drop(key: string) { this.windows.delete(key) }
  get(key: string, service: ServiceConversation) {
    const item = this.windows.get(key)
    if (!item || service.anchor || service.storyBranchId || gathering(service) ||
        document.visibilityState === 'hidden' || offlineHint() ||
        service.historyHint && service.historyHint !== item.id) return
    const age = Date.now() - item.verifiedAt
    if (age < 0 || age >= reconcileMs || readIntent(service)) return
    const target = targetOf(service)
    if (target.kind === 'direct' && !readChatPhotoIntent(service.accountId, target.personId)) return item
  }
  // A new preview, a changed excerpt under the same id, or a missing
  // conversation invalidates the whole window, not just its last bubble.
  reconcile(summaries: ConversationSummary[]) {
    const active = new Map(summaries.map(row => [row.conversationId, row]))
    for (const [key, item] of this.windows) {
      const row = active.get(item.id), last = item.visible.at(-1)
      if (!row || row.firstUnreadReplyId || row.lastMessage?.id !== last?.serverId ||
          last && 'text' in last && row.lastMessage?.preview !== [...last.text].slice(0,120).join(''))
        this.windows.delete(key)
    }
  }
  remember(scope: Scope) {
    const { conversation: id, verifiedAt, syncedAt, uiMessages: visible } = scope
    if (!id || !visible || !verifiedAt || !syncedAt || scope.cacheEpoch !== this.epoch ||
        scope.service.anchor || scope.service.storyBranchId || gathering(scope.service) ||
        scope.inaccessible || scope.sending || scope.intent || scope.deleting.size || scope.photoUpload ||
        scope.expanding ||
        [...scope.jobs.values()].some(job => !job.terminal) ||
        document.visibilityState === 'hidden' || offlineHint()) return
    // A long scroll should not evict the latest page. Keep the signed
    // boundary it was read with, even if newer messages have since arrived.
    const { firstPage } = scope
    const trim = scope.pages > 3 || scope.messages.size > 3 * pageSize
    if (trim && !firstPage) return
    const retained = trim && firstPage
      ? visible.filter(row => row.sequence && compareSequence(row.sequence, firstPage.oldest) >= 0)
      : visible
    if (retained.length > 3 * pageSize) return
    const messages: Message[] = []
    for (const row of retained) {
      const m = row.serverId && scope.messages.get(row.serverId)
      if (!m || m.kind !== 'text' || m.unreadReply || m.sourceDomain || m.generationKind) return
      messages.push(m)
    }
    this.windows.delete(scope.key)
    this.windows.set(scope.key, { id, messages, visible: retained, firstPage, pages: trim ? 1 : scope.pages,
      older: trim ? firstPage!.cursor : scope.older, after: scope.after, verifiedAt, syncedAt })
    if (this.windows.size > 12) this.windows.delete(this.windows.keys().next().value!)
  }
}

export class ConversationError extends Error {
  constructor(readonly status: number, readonly code: string, readonly retryAt = 0) { super('The conversation request could not be completed.') }
}
function compareSequence(a: string, b: string) { return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0) }
function validMessage(value: Message, conversation: string, isGather = false) {
  let giftValid = false, photoValid = false
  if (value?.kind === 'photo') { try {
    photoValid = !!value.photo && !!validatePostPhoto({ ...value.photo, id: value.photo.mediaId }) && value.author?.kind === 'self'
      && !!value.clientMessageId && uuid.test(value.clientMessageId) && value.generationKind === 'photo_reply' && value.canSuggestMemory === false
  } catch { return false } }
  if (value?.kind === 'gift') { try {
    const gift = value.gift
    giftValid = !!gift && gift.conversationId === conversation && !value.generationJobId && !value.clientMessageId && value.canSuggestMemory === false
      && (gift.direction === 'received'
        ? validateReceivedGift(gift).id === gift.receivedGiftId && value.author?.kind === 'persona' && value.author.personId === gift.personId && value.author.aiGenerated === true
        : validateGiftDelivery(gift).id === gift.deliveryId && value.author?.kind === 'self')
  } catch { return false } }
  return value && uuid.test(value.id) && value.conversationId === conversation && /^[1-9]\d*$/.test(value.sequence)
    && (!isGather || value.kind === 'text' && (!value.generationJobId || value.generationKind === 'gather_reply'))
    && (value.kind === 'text' && typeof value.text === 'string' && value.text.length > 0 || value.kind === 'gift' && giftValid && value.text === '' || value.kind === 'photo' && photoValid && value.text === '')
    && (value.author?.kind === 'self' || value.author?.kind === 'persona' && value.author.aiGenerated === true && typeof value.author.displayName === 'string'
      && (value.author.personId === undefined || uuid.test(value.author.personId)))
    && Number.isSafeInteger(value.version) && value.version > 0 && Number.isFinite(Date.parse(value.createdAt))
    && (value.generationJobId === undefined || uuid.test(value.generationJobId))
    && (value.sourceDomain === undefined || !isGather && value.kind === 'text' && value.canSuggestMemory === false
      && (value.sourceDomain === 'virtual_action' || value.sourceDomain === 'virtual_context'))
    && (value.generationKind === undefined || !!value.generationJobId && (value.generationKind === 'gather_reply' && value.kind === 'text'
      || value.generationKind === 'photo_reply' && (value.kind === 'photo' || value.kind === 'text' && value.author.kind === 'persona' && value.canSuggestMemory === false)
      || value.generationKind === 'story_reply' && value.kind==='text'&&value.canSuggestMemory===false))
}
async function read<T>(path: string, sessionId: string, signal: AbortSignal, init?: RequestInit): Promise<Envelope<T>> {
  const headers = new Headers(init?.headers)
  headers.set('X-Xijie-Expected-Session', sessionId)
  const response = await fetch(path, { ...init, headers, signal, credentials: 'same-origin', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' })
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: { code?: string } } | null
    if (response.status === 403 && !signal.aborted && body?.error?.code === 'ACCOUNT_SUSPENDED') window.dispatchEvent(new CustomEvent('xijie:governance-change', {detail:sessionId}))
    throw new ConversationError(response.status, body?.error?.code ?? 'REQUEST_FAILED', conversationRetryAt(response, body?.error?.code))
  }
  const body = await response.json() as Envelope<T>
  if (body.data == null) throw new ConversationError(502, 'INVALID_RESPONSE')
  return body
}
export async function readConversationSummaries(sessionId: string, signal: AbortSignal): Promise<ConversationSummary[]> {
  const all: ConversationSummary[] = [], seen = new Set<string>()
  let cursor: string | null = null
  do {
    const query = new URLSearchParams({ limit: '100' })
    if (cursor) query.set('cursor', cursor)
    const page = await read<ConversationSummary[]>('/v1/conversations?' + query, sessionId, signal)
    if (!Array.isArray(page.data)) throw new ConversationError(502, 'INVALID_RESPONSE')
    for (const item of page.data) {
      if (!(item.kind === 'direct' && typeof item.personId === 'string' && uuid.test(item.personId)
        || item.kind === 'gather' && item.personId === null && typeof item.worldId === 'string' && uuid.test(item.worldId) && typeof item.conversationId === 'string') || typeof item.title !== 'string'
        || item.conversationId !== null && !uuid.test(item.conversationId)
        || item.firstUnreadReplyId !== undefined && (!item.conversationId || !uuid.test(item.firstUnreadReplyId))
        || item.lastActivityAt !== null && !Number.isFinite(Date.parse(item.lastActivityAt))
        || item.lastCall!==undefined&&(item.kind!=='direct'||!uuid.test(item.lastCall.id)||item.lastCall.mode!=='voice'||!Number.isFinite(Date.parse(item.lastCall.endedAt))||!Number.isSafeInteger(item.lastCall.durationSeconds)||item.lastCall.durationSeconds<0)
        || item.lastMessage !== null && (typeof item.lastMessage?.preview !== 'string' || !uuid.test(item.lastMessage.id)
          || !Number.isFinite(Date.parse(item.lastMessage.createdAt)))) {
        throw new ConversationError(502, 'INVALID_RESPONSE')
      }
      all.push(item)
    }
    cursor = page.meta?.nextCursor ?? null
    if (cursor && seen.has(cursor)) throw new ConversationError(502, 'INVALID_RESPONSE')
    if (cursor) seen.add(cursor)
  } while (cursor)
  return all
}

export async function readUnreadLetterReply(sessionId: string, signal: AbortSignal): Promise<UnreadLetterReply | undefined> {
  const { data } = await read<UnreadLetterReply[]>('/v1/conversations/letters/unread', sessionId, signal)
  if (!Array.isArray(data) || data.length > 1) throw new ConversationError(502, 'INVALID_RESPONSE')
  if (!data.length) return undefined
  const item = data[0]
  if (!item || typeof item.personId !== 'string' || !uuid.test(item.personId) || typeof item.letterId !== 'string' || !uuid.test(item.letterId)
    || typeof item.createdAt !== 'string' || !Number.isFinite(Date.parse(item.createdAt))) throw new ConversationError(502, 'INVALID_RESPONSE')
  return { personId: item.personId, letterId: item.letterId, createdAt: item.createdAt }
}

export function useUnreadLetterReply(sessionId?: string, onUnauthorized?: () => void, emptyChecks?: Map<string, number>, updates?: ChatEvents) {
  const latest = useRef({ sessionId, scope: {}, onUnauthorized })
  const scope = latest.current.sessionId === sessionId ? latest.current.scope : {}
  latest.current = { sessionId, scope, onUnauthorized }
  const [view, setView] = useState<{ scope: object; item?: UnreadLetterReply }>()
  useEffect(() => {
    if (!sessionId) return
    let active = true
    let pending: AbortController | undefined
    const emptyKey = 'unread:' + sessionId
    let deferred: number | undefined
    let retryAt = 0, blocked = false
    const refresh = () => {
      if (blocked || !active || pending || latest.current.scope !== scope || document.visibilityState === 'hidden' || offlineHint()) return
      window.clearTimeout(deferred)
      if (retryAt > Date.now()) { deferred = window.setTimeout(refresh, retryAt - Date.now()); return }
      emptyChecks?.delete(emptyKey)
      const request = new AbortController()
      pending = request
      const current = () => active && !request.signal.aborted && pending === request && latest.current.scope === scope
      const timeout = window.setTimeout(() => {
        if (current()) setView({ scope })
        request.abort()
      }, 8000)
      void readUnreadLetterReply(sessionId, request.signal).then(item => {
        if (current()) {
          if (!item) emptyChecks?.set(emptyKey, Date.now())
          setView({ scope, item })
        }
      }).catch(error => {
        if (!current()) return
        setView({ scope })
        if (error instanceof ConversationError && error.retryAt) {
          retryAt = error.retryAt
          deferred = window.setTimeout(refresh, retryAt - Date.now())
        }
        if (error instanceof ConversationError && !transientRead(error.status)) blocked = true
        if (error instanceof ConversationError && error.status === 401) latest.current.onUnauthorized?.()
      }).finally(() => {
        window.clearTimeout(timeout)
        if (pending === request) pending = undefined
      })
    }
    const invalidate = (event?: Event) => {
      if (event?.type === 'xijie:consents-changed') blocked = false
      pending?.abort(); pending = undefined
      setView({ scope }); refresh()
    }
    const age = Date.now() - (emptyChecks?.get(emptyKey) ?? -Infinity)
    if (age >= 0 && age < 10000) deferred = window.setTimeout(refresh, 10000 - age)
    else refresh()
    const timer = window.setInterval(() => { if (!updates?.connected) refresh() }, 10000)
    const stop = updates?.listen(type => {
      if (type === 'letters' || type === 'ready' || type === 'disconnected') invalidate()
    })
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    window.addEventListener(serviceReached, refresh)
    window.addEventListener('xijie:consents-changed', invalidate)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      stop?.()
      active = false; pending?.abort(); window.clearInterval(timer); window.clearTimeout(deferred)
      window.removeEventListener('focus', refresh)
      window.removeEventListener('online', refresh)
      window.removeEventListener(serviceReached, refresh)
      window.removeEventListener('xijie:consents-changed', invalidate)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [sessionId, scope, emptyChecks, updates])
  return view?.scope === scope ? view?.item : undefined
}

const intentKey = (service: ServiceConversation) => 'xijie.chat.intent.' + service.accountId + '.' + (service.storyBranchId||gathering(service) ? targetKey(service) : (targetOf(service) as { personId: string }).personId)
// A blocked session store must not turn returning to a chat into a new POST.
// Null masks an obsolete copy when removal failed. This fallback is tab-local.
const volatileIntents = new Map<string, Intent | null>()
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('xijie:private-drafts-erased', event => {
    const account = (event as CustomEvent<{ accountId?: string }>).detail?.accountId
    if (typeof account !== 'string') return
    for (const key of volatileIntents.keys()) if (key.startsWith('xijie.chat.intent.' + account + '.')) volatileIntents.delete(key)
  })
}
function readIntent(service: ServiceConversation): Intent | undefined {
  const key = intentKey(service)
  if (volatileIntents.has(key)) return volatileIntents.get(key) ?? undefined
  try {
    const value = JSON.parse(sessionStorage.getItem(key) ?? 'null') as Intent | null
    if (!value || typeof value.text !== 'string' || !value.text.trim() || [...value.text].length > 4000 || !uuid.test(value.clientMessageId)
      || value.accountId !== undefined && value.accountId !== service.accountId
      || value.storyBranchId !== service.storyBranchId
      || value.conversationId !== undefined && !uuid.test(value.conversationId)) return
    // Older direct sends stored only text and clientMessageId. Keep that exact operation when upgrading.
    const legacyDirect = !service.storyBranchId && !gathering(service) && value.key === undefined && value.target === undefined && value.body === undefined
      && value.accountId === undefined && value.conversationId === undefined
    if (!legacyDirect && (value.key !== value.clientMessageId || JSON.stringify(value.target) !== JSON.stringify(targetOf(service))
      || value.body?.clientMessageId !== value.clientMessageId || value.body.kind !== 'text' || !['typed','transcribed'].includes(value.body.inputMode)
      || value.body.text !== value.text)) return
    if (value.awaitingReceipt === false || typeof value.retryAt !== 'number' || !Number.isSafeInteger(value.retryAt)
      || value.retryAt < 1 || value.retryAt > Date.now() + 86401000) delete value.retryAt
    return { ...value, awaitingReceipt: value.awaitingReceipt !== false, accountId: service.accountId, key: value.clientMessageId, target: targetOf(service),
      body: value.body ?? { clientMessageId: value.clientMessageId, kind: 'text', text: value.text, inputMode: 'typed' } }
  } catch { /* An unavailable browser store does not establish an identity. */ }
}
function saveIntent(scope: Scope, intent?: Intent) {
  if (scope.editableIntent !== intent) scope.editableIntent = undefined
  scope.intent = intent
  const key = intentKey(scope.service)
  try {
    if (intent) sessionStorage.setItem(key, JSON.stringify(intent))
    else sessionStorage.removeItem(key)
    volatileIntents.delete(key)
  } catch { volatileIntents.set(key, intent ?? null) }
}

// Only mark a command editable after a known refusal. An unconfirmed POST
// must retain its original body and key even if a later read fails.
function allowEditing(scope: Scope, intent: Intent) {
  if (scope.intent !== intent || intent.awaitingReceipt !== false) return
  intent.editable = true
  scope.editableIntent = intent
  saveIntent(scope, intent)
}

function confirmsText(scope: Scope, intent: Intent) {
  if (!intent.conversationId || scope.conversation !== intent.conversationId) return false
  const kind = scope.service.storyBranchId ? 'story_reply' : gathering(scope.service) ? 'gather_reply' : undefined
  return [...scope.messages.values()].some(message => message.conversationId === intent.conversationId
    && message.clientMessageId === intent.clientMessageId && message.author.kind === 'self' && message.kind === 'text'
    && message.text === intent.body.text && (message.inputMode ?? 'typed') === intent.body.inputMode
    && message.generationKind === kind && !scope.removed.has(message.id))
}

export function useServiceConversation(service?: ServiceConversation, onNewReply?: (message: Msg, liveTurn: boolean) => void, onRecoveredText?: (text: string) => void) {
  const { lang } = useI18n()
  const zh = isZh(lang)
  const key = service ? threadKey(service, lang) : ''
  const current = useRef<Scope | null>(null)
  const callbacks = useRef(service)
  callbacks.current = service
  const replyCallback = useRef(onNewReply)
  replyCallback.current = onNewReply
  const recovered = useRef(onRecoveredText)
  recovered.current = onRecoveredText
  const [view, setView] = useState<View>(() => {
    const saved = service?.recentThreads?.get(key, service)
    return saved ? { ...emptyView(key), historyState: 'ready', messages: saved.visible, hasOlder: !!saved.older } : emptyView(key)
  })
  const [feedback, setFeedback] = useState<{ id: number; text: string; placement: 'toast' | 'composer'; action?: 'worldAction' } | null>(null)
  const [support, setSupport] = useState<{ scopeKey: string; jobId: string } | null>(null)
  const [chatPermission, setChatPermission] = useState<{ scope: Scope; intent: Intent } | null>(null)
  const [replyNotice, setReplyNotice] = useState<{ scope: Scope; checking: boolean; failed: boolean } | null>(null)
  const feedbackId = useRef(0)
  const live = (scope: Scope) => current.current === scope && !scope.lifetime.signal.aborted
    && callbacks.current?.accountId === scope.service.accountId && targetKey(callbacks.current) === targetKey(scope.service)
    && callbacks.current?.sessionId === scope.service.sessionId
    && callbacks.current?.anchor?.messageId === scope.service.anchor?.messageId
    && callbacks.current?.anchor?.conversationId === scope.service.anchor?.conversationId
  const notify = (scope: Scope, text: string, placement: 'toast' | 'composer' = 'toast', action?: 'worldAction') => {
    if (live(scope)) setFeedback({ id: ++feedbackId.current, text, placement, ...(action ? { action } : {}) })
  }
  const clearFeedback = useCallback(() => setFeedback(null), [])

  function fail(scope: Scope, error: unknown, sending = false) {
    if (!live(scope)) return
    const report = (text: string) => notify(scope, text, sending ? 'composer' : 'toast')
    if (error instanceof MediaError) error = new ConversationError(error.status, error.code)
    if (error instanceof ConversationError && [401, 403, 404].includes(error.status)) {
      scope.verifiedAt = undefined
      if (scope.service.personId) scope.service.localThreads?.remove(scope.service.personId)
    }
    const review = error instanceof ConversationError ? mediaReviewMessage(error.code, zh, sending) : undefined
    if (review) { report(review); return }
    if (error instanceof ConversationError && error.status === 401) {
      callbacks.current?.onUnauthorized()
      report(zh ? '登录已失效，输入仍保留，请重新登录。' : 'Your session expired. Your input is kept; sign in again.')
    } else if (error instanceof ConversationError && error.status === 404) {
      report(zh ? '这位人物或消息已无法访问，请返回后重新打开。' : 'This person or message is no longer available. Reopen the conversation.')
    } else if (error instanceof ConversationError && ['CHAT_PHOTO_STORAGE_PERMISSION_REQUIRED', 'CHAT_IMAGE_REPLY_PERMISSION_REQUIRED'].includes(error.code)) {
      notify(scope, zh ? '照片发送暂未完成，文字已保留。请在「我 → 隐私与 AI 说明」查看「聊天照片保存」和「AI 看图回应」。' : 'Photo sending is not complete, and your text is kept. Check Chat photo storage and AI image replies in Me → Privacy & AI.')
    } else if (error instanceof ConversationError && error.code === 'PHOTO_INTENT_PENDING') {
      notify(scope, zh ? '上一张照片还没收到发送结果，请先重新选择那张照片，再试一次。' : 'Sending the previous photo has not been confirmed. Select that photo again to retry.')
    } else if (error instanceof ConversationError && error.code === 'GATHER_PERMISSION_REQUIRED') {
      report(zh ? '输入已保留。请在「我 → 隐私与 AI 说明」查看「围坐回应」。' : 'Your text is kept. Check Gathering replies in Me → Privacy & AI.')
    } else if (error instanceof ConversationError && error.code === 'GATHER_UNAVAILABLE') {
      report(zh ? '现在还不能围坐，输入已保留。请等这里至少有两位人物后再试。' : 'This gathering is not available. Your input is kept; try when at least two characters are here.')
    } else if (error instanceof ConversationError && error.code === 'AI_PERMISSION_REQUIRED') {
      report(zh ? '输入已保留。请在「我 → 隐私与 AI 说明」查看「AI 对话与记忆」。' : 'Your text is kept. Check AI conversations and memory in Me → Privacy & AI.')
    } else if (error instanceof ConversationError && error.code === 'WORLD_ACTION_PERMISSION_REQUIRED') {
      notify(scope, zh ? '消息已保存。确认世界行动后，你可以重新发起行动。' : 'Message saved. Review world actions before requesting this action again.', 'composer', 'worldAction')
    } else if (error instanceof ConversationError && error.code === 'WORLD_EVENT_CONTEXT_CHANGED') {
      notify(scope, zh ? '故事经历已更新，这次未生成回复，消息已保存。' : 'The story has changed. Your message is saved and no reply was generated.', 'composer')
    } else if (error instanceof ConversationError && error.code === 'STORAGE_PERMISSION_REQUIRED') {
      report(zh ? '输入已保留。请在「我 → 隐私与 AI 说明」查看「人物、对话与珍藏」。' : 'Your text is kept. Check Characters, conversations and treasures in Me → Privacy & AI.')
    } else if (error instanceof ConversationError && error.status === 403) {
      report(zh ? '这次操作暂时无法完成，请返回后重新打开对话。' : 'This action is unavailable. Go back and reopen the conversation.')
    } else if (sending && error instanceof ConversationError && error.status === 400) {
      report(zh ? '文字最多 4000 个字，请检查内容后重试。' : 'Messages can contain up to 4,000 characters. Check your text and retry.')
    } else {
      report(sending
        ? zh ? '发送结果尚未确认，输入已保留，请重试。' : 'Sending is not confirmed. Your input is kept; retry.'
        : zh ? '暂时无法读取对话，请稍后重试。' : 'The conversation could not be loaded. Try again shortly.')
    }
  }

  async function api<T>(scope: Scope, path: string, init?: RequestInit, external?: AbortController) {
    if (!live(scope)) throw new DOMException('Canceled', 'AbortError')
    const controller = external ?? new AbortController()
    scope.requests.add(controller)
    const timeout = window.setTimeout(() => controller.abort(new DOMException('Request timed out', 'TimeoutError')), 10_000)
    try { return await read<T>(path, scope.service.sessionId, controller.signal, init) }
    catch (error) {
      if (live(scope) && !controller.signal.aborted && error instanceof ConversationError && error.retryAt && !path.startsWith('/v1/accounts/')) {
        scope.serverWait = Math.max(scope.serverWait ?? 0, error.retryAt)
        scope.retryAt = Math.max(scope.retryAt, error.retryAt)
      }
      throw error
    }
    finally { window.clearTimeout(timeout); scope.requests.delete(controller) }
  }

  // An availability hint never establishes permission. Normal sends and ambiguous
  // retries still use the server's account, consent and message checks.
  function checkReplies(scope: Scope): Promise<void> {
    if (scope.replyCheck && scope.replyRead) return scope.replyRead
    const read = readReplyChoices(scope).finally(() => {
      if (scope.replyRead === read) scope.replyRead = undefined
    })
    scope.replyRead = read
    return read
  }

  async function readReplyChoices(scope: Scope) {
    if (!live(scope) || scope.inaccessible || gathering(scope.service) || scope.service.storyBranchId || scope.replyCheck) return
    const controller = new AbortController()
    scope.replyCheck = controller
    if (scope.repliesPaused) setReplyNotice({ scope, checking: true, failed: false })
    try {
      const result = await api<unknown[]>(scope, '/v1/accounts/me/consents?limit=1', undefined, controller)
      if (!live(scope) || scope.inaccessible || scope.replyCheck !== controller) return
      const meta = result.meta as ReplyAvailability | undefined
      scope.photoAuthority = Array.isArray(result.data) ? photoAuthority(meta) : undefined
      if (Array.isArray(result.data) && typeof meta?.photoReplyModelAvailable === 'boolean') {
        scope.photoRepliesPaused = !meta.photoReplyModelAvailable
      }
      if (!Array.isArray(result.data) || typeof meta?.directChatModelAvailable !== 'boolean') throw new ConversationError(502, 'INVALID_RESPONSE')
      scope.repliesPaused = !meta.directChatModelAvailable
      scope.needsTextConsent = !!meta.directChatModelAvailable && (meta.directTextProcessing?.allowed === false
        || meta.requiresProductionModelConsent === true && meta.productionModelExecution?.allowed === false)
      // Full text accounts may still save ordinary messages without a reply.
      // The direct-only path mirrors ConversationStore.requireAi.
      scope.ordinaryTextPaused = scope.repliesPaused && meta.aiTextProcessing?.allowed === false
      scope.cannotAcceptText = scope.repliesPaused && (meta.directTextProcessing?.allowed !== true ||
        meta.requiresProductionModelConsent === true && meta.productionModelExecution?.allowed !== true)
      setReplyNotice(scope.repliesPaused ? { scope, checking: false, failed: false } : null)
    } catch (error) {
      if (!live(scope) || scope.inaccessible || scope.replyCheck !== controller) return
      if (error instanceof ConversationError && error.status === 401) callbacks.current?.onUnauthorized()
      if (scope.repliesPaused) setReplyNotice({ scope, checking: false, failed: true })
    } finally {
      if (scope.replyCheck === controller) scope.replyCheck = undefined
    }
  }

  function publish(scope: Scope, loading = false) {
    if (!live(scope)) return
    const messages = [...scope.messages.values()].filter(message => !scope.removed.has(message.id))
      .sort((a, b) => compareSequence(a.sequence, b.sequence)).map<Msg>((message): Msg => {
        let id = scope.ids.get(message.id)
        if (id === undefined) { id = nid(); scope.ids.set(message.id, id) }
        if (message.kind === 'gift' && message.gift) return { id, kind: 'gift', owner: 'account.' + scope.service.accountId, direction: message.gift.direction === 'received' ? 'received' : 'sent', giftId: message.gift.direction === 'received' ? message.gift.receivedGiftId : message.gift.deliveryId,
          text: giftMessageText(message.gift.direction === 'received' ? 'received' : 'sent', message.gift.giftSnapshot, message.gift.quantity, message.gift.note, zh), time: fmtTime(lang, new Date(message.createdAt)), at: Date.parse(message.createdAt),
          serverId: message.id, serverVersion: message.version, sequence: message.sequence }
        if (message.kind === 'photo' && message.photo) return {
          id, kind: 'photo', photo: { ...message.photo, id: message.photo.mediaId }, time: fmtTime(lang, new Date(message.createdAt)), at: Date.parse(message.createdAt),
          serverId: message.id, serverVersion: message.version, sequence: message.sequence, generationJobId: message.generationJobId, generationKind: 'photo_reply', canSuggestMemory: false,
        }
        return {
          id, kind: message.author.kind === 'self' ? 'me' : 'him', text: message.text,
          ...(message.unreadReply === true && message.author.kind === 'persona' ? {unreadReply: true as const} : {}),
          ...(message.author.kind==='self'&&message.inputMode==='transcribed'?{voice:true}:{}),
          time: fmtTime(lang, new Date(message.createdAt)), at: Date.parse(message.createdAt),
          serverId: message.id, serverVersion: message.version, sequence: message.sequence, generationJobId: message.generationJobId,
          generationKind: message.generationKind, canSuggestMemory: message.canSuggestMemory, sourceDomain: message.sourceDomain,
          ...(gathering(scope.service) && message.author.kind === 'persona' ? { speakerDisplayName: message.author.displayName, speakerPersonId: message.author.personId } : {}),
        }
      })
    const previous = scope.uiMessages
    const same = previous && previous.length === messages.length && previous.every((message, index) =>
      message.serverId === messages[index].serverId && message.serverVersion === messages[index].serverVersion
      && message.kind === messages[index].kind && message.unreadReply === messages[index].unreadReply && message.generationKind === messages[index].generationKind && message.canSuggestMemory === messages[index].canSuggestMemory && message.sourceDomain === messages[index].sourceDomain
      && ('text' in message && 'text' in messages[index] && message.text === messages[index].text
        || message.kind === 'photo' && messages[index].kind === 'photo' && JSON.stringify(message.photo) === JSON.stringify(messages[index].photo)) && message.at === messages[index].at
      && (message.kind !== 'him' || messages[index].kind !== 'him' || message.speakerDisplayName === messages[index].speakerDisplayName && message.speakerPersonId === messages[index].speakerPersonId))
    const visible = same ? previous : messages
    scope.uiMessages = visible
    const direct = !gathering(scope.service) && !scope.service.storyBranchId
    scope.latestDirectJob = undefined
    if (direct && !scope.anchor) {
      for (let i = visible.length - 1; i >= 0; i--) {
        const message = visible[i]
        if (message.kind !== 'me' && message.kind !== 'photo') continue
        scope.latestDirectJob = message.generationJobId
        break
      }
    }
    const latest = scope.latestDirectJob && scope.jobs.get(scope.latestDirectJob)
    const replyProgress = latest && !latest.terminal && latest.progress
      ? offlineHint() ? 'offline' : latest.progress
      : undefined
    const typing = direct ? replyProgress === 'running' : [...scope.jobs.values()].some(job => !job.terminal && (job.progress === 'running' || job.progress === 'waiting'))
    const hasOlder = !!scope.older, hasNewer = !!scope.anchor && !!scope.after
    const target = targetOf(scope.service)
    const pendingPhoto = target.kind === 'direct' && !!(scope.photoUpload?.intent ?? readChatPhotoIntent(scope.service.accountId, target.personId))
    const photoSending = !scope.inaccessible && scope.photoSending
    const photoPreview = pendingPhoto && !scope.inaccessible ? scope.photoUpload?.preview : undefined
    const retryWaiting = !!scope.intent?.retryAt
    setView(previous => previous.key === scope.key && previous.messages === visible && previous.loading === loading
      && previous.sending === scope.sending && previous.typing === typing && previous.replyProgress === replyProgress && previous.hasOlder === hasOlder && previous.hasNewer === hasNewer && previous.focusServerId === scope.anchor
      && previous.canSend === scope.canSend && previous.pendingText === scope.intent?.text && previous.pendingInputMode===scope.intent?.body.inputMode
      && previous.historyState === scope.historyState && previous.retryWaiting === retryWaiting
      && previous.photoSending === photoSending && previous.photoPreview === photoPreview
      && previous.pendingPhoto === pendingPhoto && previous.photoNeedsSelection === scope.photoNeedsSelection && previous.photoCaptureMissing === scope.photoCaptureMissing && previous.photoReviewCode === scope.photoReviewCode
      ? previous : { key: scope.key, historyState: scope.historyState, messages: visible, loading, sending: scope.sending, typing, replyProgress, hasOlder, hasNewer, focusServerId: scope.anchor, canSend: scope.canSend, pendingText: scope.intent?.text, pendingInputMode:scope.intent?.body.inputMode,
        retryWaiting, pendingPhoto, photoSending, photoPreview, photoNeedsSelection: scope.photoNeedsSelection, photoCaptureMissing: scope.photoCaptureMissing, photoReviewCode: scope.photoReviewCode })
    if (!same) callbacks.current?.onMessages?.(visible)
    if (direct && scope.conversation && scope.service.personId && !scope.service.anchor &&
        scope.verifiedAt && !scope.inaccessible && scope.archived !== visible && !scope.deleting.size) {
      scope.archived = visible
      scope.service.localThreads?.save(scope.service.personId, scope.conversation, visible)
    }
    if (!scope.anchor && scope.replyBaseline !== undefined) for (const message of visible) {
      if (message.kind !== 'him' || !message.serverId || !message.sequence || !message.generationJobId
        || compareSequence(message.sequence, scope.replyBaseline) <= 0 || scope.noticedReplies.has(message.serverId)) continue
      scope.noticedReplies.add(message.serverId)
      const turn = scope.liveTextTurn
      const sent = visible.at(-2)
      const liveTurn = !!turn && visible.at(-1) === message && sent?.kind === 'me' && !!sent.serverId &&
        sent.generationJobId === message.generationJobId && scope.messages.get(sent.serverId)?.clientMessageId === turn.clientMessageId &&
        visible.at(-3)?.kind !== 'me' && Date.now() - turn.sentAt < 5000
      scope.liveTextTurn = undefined
      replyCallback.current?.(message, liveTurn)
    }
  }

  function hide(scope: Scope) {
    scope.photoUpload?.clearPreview()
    if (scope.service.personId) scope.service.localThreads?.remove(scope.service.personId)
    scope.messages.clear(); scope.jobs.clear(); scope.older = null; scope.inaccessible = true
    scope.editableIntent = undefined
    setChatPermission(previous => previous?.scope === scope ? null : previous)
    publish(scope)
    callbacks.current?.onMissing?.()
  }

  function recent(scope: Scope) {
    scope.anchor = undefined; scope.olderPages = 0; scope.newerPages = 0; scope.pages = 1
    scope.older = null; scope.after = null
  }

  function appendSent(scope: Scope, message: Message) {
    scope.verifiedAt = undefined
    if (message.kind !== 'text') scope.liveTextTurn = undefined
    scope.readVersion++
    scope.reading?.abort()
    if (scope.anchor) {
      // A search result can be pages away from the new message.
      scope.messages.clear()
      recent(scope)
    }
    scope.replyBaseline = message.sequence
    scope.messages.set(message.id, message)
  }

  function acceptDetail(scope: Scope, detail: Detail) {
    const target = targetOf(scope.service)
    if (!uuid.test(detail.id) || target.kind === 'direct' && (detail.kind !== 'direct' || detail.personId !== target.personId)
      || target.kind === 'gather' && (detail.kind !== 'gather' || detail.worldId !== target.worldId
      || detail.personId !== null || typeof detail.canSend !== 'boolean' || !Number.isSafeInteger(detail.version) || detail.version! < 1)) throw new ConversationError(502, 'INVALID_RESPONSE')
    scope.canSend = detail.canSend
  }
  async function branchDetail(scope: Scope) {
    const branchId = scope.service.storyBranchId
    if (!branchId || !uuid.test(branchId)) throw new ConversationError(400, 'INVALID_ARGUMENT')
    const { data } = await api<{ id: string; personId: string; conversationId: string; canSend: boolean }>(scope, conversationPath(scope, ''))
    const target = targetOf(scope.service)
    if (data.id !== branchId || target.kind !== 'direct' || data.personId !== target.personId ||
        !uuid.test(data.conversationId) || (scope.conversation && data.conversationId !== scope.conversation) ||
        typeof data.canSend !== 'boolean') throw new ConversationError(502, 'INVALID_RESPONSE')
    return data
  }
  async function conversation(scope: Scope, pending?: Opening): Promise<string> {
    if (scope.conversation) return scope.conversation
    if (scope.service.storyBranchId) {
      if (!scope.opening) scope.opening = branchDetail(scope).then(data => {
        scope.conversation = data.conversationId
        scope.canSend = data.canSend
        return data.conversationId
      }).finally(() => { scope.opening = undefined })
      return scope.opening
    }
    if (!scope.opening) scope.opening = (pending?.detail ?? api<Detail>(scope, '/v1/conversations', openRequest(scope.service, scope.openKey))).then(result => {
      acceptDetail(scope, result.data)
      scope.conversation = result.data.id
      if (scope.anchor && scope.service.anchor?.conversationId !== result.data.id) {
        recent(scope)
        notify(scope, zh ? '这条消息已无法访问，已返回当前会话。' : 'This message is no longer available. Showing the current conversation.')
      }
      return result.data.id
    }).finally(() => { scope.opening = undefined })
    return scope.opening
  }

  async function history(scope: Scope, loading = false) {
    const authority = scope.authorityRevision
    const epoch = scope.service.recentThreads?.epoch
    const beforeOpen = scope.readVersion
    // The summary can start a read, but only the verified binding may select its result.
    const hint = loading && !scope.conversation && !scope.intent && !scope.anchor &&
      !scope.service.storyBranchId && !gathering(scope.service) ? scope.service.historyHint : undefined
    const started = hint && !scope.opening ? scope.service.recentThreads?.takeOpening(scope.key, scope.service) : undefined
    if (started) {
      scope.openKey = started.openKey
      scope.requests.add(started.binding)
      scope.requests.add(started.preview)
    }
    const opening = conversation(scope, started)
    const preview = started?.preview ?? (hint && uuid.test(hint) ? new AbortController() : undefined)
    const firstPage = preview && hint && (started?.page ?? api<Message[]>(scope, firstPagePath(hint), undefined, preview))
      .then(page => ({ page }), (error: unknown) => ({ error }))
    let id: string
    try { id = await opening } catch (error) { preview?.abort(); throw error }
    if (gathering(scope.service)) {
      const detail = (await api<Detail>(scope, '/v1/conversations/' + id)).data
      if (detail.id !== id) throw new ConversationError(502, 'INVALID_RESPONSE')
      if (authority === scope.authorityRevision && beforeOpen === scope.readVersion) acceptDetail(scope, detail)
    } else if (scope.service.storyBranchId && !loading && scope.canSend === false) {
      const detail = await branchDetail(scope)
      if (authority === scope.authorityRevision && beforeOpen === scope.readVersion) scope.canSend = detail.canSend
    }
    if (!live(scope) || authority !== scope.authorityRevision || scope.inaccessible) { preview?.abort(); return }
    const reuse = hint === id && beforeOpen === scope.readVersion ? firstPage : undefined
    if (!reuse) preview?.abort()
    scope.reading?.abort()
    const controller = reuse && preview ? preview : new AbortController()
    scope.reading = controller
    const version = ++scope.readVersion
    if (loading) setView(previous => previous.key === scope.key ? { ...previous, loading: true } : { ...emptyView(scope.key), loading: true })
    const rows = new Map<string, Message>(), seen = new Set<string>()
    let firstPageEdge: Scope['firstPage']
    let cursor: string | null = null, after: string | null = null
    if (scope.anchor) {
      const anchor = scope.anchor
      let context: { anchorMessageId: string; items: Message[]; beforeCursor: string | null; afterCursor: string | null }
      try {
        context = (await api<typeof context>(scope, '/v1/conversations/' + id + '/messages/' + anchor + '/context?limit=50', undefined, controller)).data
      } catch (error) {
        if (!live(scope) || version !== scope.readVersion || controller.signal.aborted) return
        if (!(error instanceof ConversationError) || ![403, 404].includes(error.status)) throw error
        recent(scope)
        notify(scope, zh ? '这条消息已无法访问，已返回当前会话。' : 'This message is no longer available. Showing the current conversation.')
        await history(scope, loading)
        return
      }
      const validCursor = (value: unknown) => value === null || typeof value === 'string' && value.length > 0
      if (context.anchorMessageId !== anchor || !Array.isArray(context.items) || !context.items.some(message => message.id === anchor)
        || context.items.some(message => !validMessage(message, id, gathering(scope.service))) || !validCursor(context.beforeCursor) || !validCursor(context.afterCursor)) throw new ConversationError(502, 'INVALID_RESPONSE')
      context.items.forEach(message => { if (!scope.removed.has(message.id)) rows.set(message.id, message) })
      cursor = context.beforeCursor; after = context.afterCursor
      // Rebuild the same bounded window on poll. Expansions always continue the context's cursors.
      for (const direction of ['older', 'newer'] as const) {
        let edge = direction === 'older' ? cursor : after
        const count = direction === 'older' ? scope.olderPages : scope.newerPages
        for (let index = 0; edge && index < count; index++) {
          if (seen.has(edge)) throw new ConversationError(502, 'INVALID_RESPONSE')
          seen.add(edge)
          const query = new URLSearchParams({ direction, limit: '50', cursor: edge })
          const result = await api<Message[]>(scope, conversationPath(scope,id) + '/messages?' + query, undefined, controller)
          if (!Array.isArray(result.data) || result.data.some(message => !validMessage(message, id, gathering(scope.service)))) throw new ConversationError(502, 'INVALID_RESPONSE')
          result.data.forEach(message => { if (!scope.removed.has(message.id)) rows.set(message.id, message) })
          edge = result.meta?.nextCursor ?? null
        }
        if (direction === 'older') cursor = edge
        else after = edge
      }
    } else for (let index = 0; index < scope.pages; index++) {
      const query = new URLSearchParams({ direction: 'older', limit: '50' })
      if (cursor) query.set('cursor', cursor)
      let result: Envelope<Message[]>
      if (index === 0 && reuse) {
        const early = await reuse
        if (!live(scope) || version !== scope.readVersion) return
        if ('error' in early) throw early.error
        result = early.page
      } else result = await api<Message[]>(scope, conversationPath(scope,id) + '/messages?' + query, undefined, controller)
      if (!Array.isArray(result.data) || result.data.some(message => !validMessage(message, id, gathering(scope.service)))) throw new ConversationError(502, 'INVALID_RESPONSE')
      result.data.forEach(message => { if (!scope.removed.has(message.id)) rows.set(message.id, message) })
      if (index === 0) after = result.meta?.afterCursor ?? null
      cursor = result.meta?.nextCursor ?? null
      if (index === 0 && cursor && result.data.length) firstPageEdge = {
        cursor, oldest: result.data.reduce((min, row) => compareSequence(row.sequence, min) < 0 ? row.sequence : min, result.data[0].sequence),
      }
      if (!cursor) break
      if (seen.has(cursor)) throw new ConversationError(502, 'INVALID_RESPONSE')
      seen.add(cursor)
    }
    if (!live(scope) || version !== scope.readVersion || controller.signal.aborted) return
    scope.cacheEpoch = epoch
    scope.firstPage = firstPageEdge
    scope.historyState = 'ready'
    scope.verifiedAt = scope.syncedAt = Date.now()
    scope.messages = rows
    scope.older = cursor
    scope.after = after
    // A later authorized read can confirm a lost receipt, even after leaving
    // and reopening the thread. Never infer acceptance from the prose alone.
    const pending = scope.intent
    if (!scope.sending && pending?.awaitingReceipt && confirmsText(scope, pending)) {
      saveIntent(scope)
      recovered.current?.(pending.text)
    }
    trackJobs(scope)
    publish(scope)
  }

  function trackJobs(scope: Scope) {
    const ordered = [...scope.messages.values()].sort((a, b) => compareSequence(a.sequence, b.sequence))
    if (scope.replyBaseline === undefined) scope.replyBaseline = ordered[ordered.length - 1]?.sequence ?? '0'
    const latestSelf = [...ordered].reverse().find(message => message.author.kind === 'self')
    for (const message of ordered) {
      const id = message.generationJobId
      if (!id) continue
      // Ordinary direct text and photo replies commit atomically with their job.
      // Gatherings can have partial replies. World actions have separate failures.
      const status = scope.jobs.get(id)
      if (message.author.kind === 'persona' && !message.sourceDomain && !gathering(scope.service) && !scope.service.storyBranchId
        && (!message.generationKind || message.generationKind === 'photo_reply')) {
        if (status) status.terminal = true
        else scope.jobs.set(id, { terminal: true, notify: false, kind: message.generationKind })
      } else if (!status) {
        scope.jobs.set(id, { terminal: false, notify: message.id === latestSelf?.id, kind: message.generationKind })
      }
    }
  }

  async function newer(scope: Scope, jobFinished = false) {
    if (scope.anchor) { await history(scope); return }
    if (!scope.after) { await history(scope); return }
    const id = scope.conversation
    if (!id) return history(scope)
    scope.reading?.abort()
    const controller = new AbortController()
    scope.reading = controller
    const version = ++scope.readVersion
    let cursor: string | null = scope.after, after = scope.after
    const rows: Message[] = [], seen = new Set<string>()
    while (cursor) {
      if (seen.has(cursor)) throw new ConversationError(502, 'INVALID_RESPONSE')
      seen.add(cursor)
      const query: URLSearchParams = new URLSearchParams({ direction: 'newer', limit: '50', cursor })
      const result: Envelope<Message[]> = await api<Message[]>(scope, conversationPath(scope,id) + '/messages?' + query, undefined, controller)
      if (!Array.isArray(result.data) || result.data.some(message => !validMessage(message, id, gathering(scope.service)))) throw new ConversationError(502, 'INVALID_RESPONSE')
      rows.push(...result.data)
      after = result.meta?.afterCursor ?? after
      cursor = result.meta?.nextCursor ?? null
    }
    if (!live(scope) || version !== scope.readVersion || controller.signal.aborted) return
    for (const message of rows) if (!scope.removed.has(message.id)) scope.messages.set(message.id, message)
    scope.after = after
    scope.syncedAt = Date.now()
    if (rows.length) {
      trackJobs(scope)
    }
    if (rows.length || jobFinished) publish(scope)
  }

  async function jobs(scope: Scope) {
    const authority = scope.authorityRevision
    if ((scope.jobsRetryAt ?? 0) > Date.now()) return
    let committed = false, interrupted = false
    // Keep provider status requests bounded even when loading a long transcript for the first time.
    const pending = [...scope.jobs].filter(([, state]) => !state.terminal && !state.checking)
    if (!pending.length) return
    for (let offset = 0; offset < pending.length; offset += 4) {
      if (!live(scope) || authority !== scope.authorityRevision || document.visibilityState === 'hidden' || offlineHint()) return
      if (scope.retryAt > Date.now()) break
      await Promise.all(pending.slice(offset, offset + 4).map(async ([id, status]) => {
        if (status.terminal || status.checking || scope.jobs.get(id) !== status) return
        status.checking = true
        try {
          const kind = status.kind ?? (gathering(scope.service) ? 'gather_reply' : undefined)
          const result = await api<Job>(scope, scope.service.storyBranchId?'/v1/story-generation-jobs/'+id:'/v1/generation-jobs/' + id + (kind ? '?kind=' + kind : ''))
          if (!live(scope) || authority !== scope.authorityRevision || status.terminal || scope.jobs.get(id) !== status) return
          const job = result.data
          if (job.id !== id || !['queued', 'running', 'succeeded', 'failed', 'blocked', 'canceled'].includes(job.state)
            || kind === 'gather_reply' && (job.kind !== 'gather_reply' || !Array.isArray(job.replyIds) || job.replyIds.some(value => !uuid.test(value)))
            || kind === 'photo_reply' && job.kind !== 'photo_reply' || scope.service.storyBranchId&&job.kind!=='story_reply') throw new ConversationError(502, 'INVALID_RESPONSE')
          status.progress = job.state === 'queued' ? 'waiting' : job.state === 'running' ? 'running' : undefined
          if (!status.progress) {
            status.terminal = true
            if (job.state === 'succeeded') committed = true
            if (job.state === 'blocked' && job.failure?.code === 'SELF_HARM_SUPPORT_REQUIRED') {
              if (status.supportOnReceipt && status.notify) setSupport({ scopeKey: scope.key, jobId: id })
              return
            }
            const worldFailure = job.failure?.code === 'WORLD_ACTION_PERMISSION_REQUIRED' || job.failure?.code === 'WORLD_EVENT_CONTEXT_CHANGED'
            if (status.notify && worldFailure && (job.state === 'failed' || job.state === 'blocked')) {
              fail(scope, new ConversationError(409, job.failure!.code))
              return
            }
            // A previous turn can finish after the user has already sent another
            // message. Do not replace the current turn's feedback with its error.
            if (status.notify && (gathering(scope.service) || scope.service.storyBranchId || scope.latestDirectJob === id)
                && (job.state === 'failed' || job.state === 'blocked')) {
              const code = job.failure?.code
              notify(scope, ['AI_PERMISSION_REQUIRED','AUTHORIZATION_CHANGED','PRODUCTION_MODEL_PERMISSION_REQUIRED'].includes(code ?? '')
                ? zh ? '消息已保存，这次回复已停止。请到「我」里的「隐私与 AI 说明」确认同意状态，之后可重新开始对话。' : 'Your message is saved, but this reply stopped. Review your agreement in Me → Privacy & AI before starting a new exchange.'
                : ['MODEL_NOT_CONFIGURED','MODEL_EXECUTION_UNAVAILABLE'].includes(code ?? '')
                  ? zh ? '消息已保存，TA 暂时无法回复。' : 'Message saved. AI replies are currently unavailable.'
                  : code === 'MODEL_BUDGET_EXCEEDED'
                    ? zh ? '消息已保存，目前暂时无法继续 AI 对话，请稍后再试。' : 'Your message is saved. More AI exchanges cannot start right now; please try again later.'
                    : zh ? '消息已保存，但这次未能生成回复。稍后可以继续聊天。' : 'Your message is saved, but this reply could not be generated. You can continue chatting later.', 'composer')
            }
          }
        } catch (error) {
          if (!live(scope) || authority !== scope.authorityRevision) return
          if (status.progress) status.progress = 'syncing'
          if (error instanceof ConversationError && error.status === 404) status.terminal = true
          else if (error instanceof ConversationError && error.status === 401) fail(scope, error)
          else if (!(error instanceof ConversationError) || error.status >= 500 || error.status === 429) interrupted = true
        } finally { status.checking = false }
      }))
      if (interrupted) break
    }
    if (live(scope) && authority === scope.authorityRevision) {
      if (interrupted) {
        scope.jobFailures = Math.min((scope.jobFailures ?? 0) + 1, 6)
        scope.jobsRetryAt = Date.now() + Math.min(60000, 2000 * 2 ** (scope.jobFailures - 1)) + Math.floor(Math.random() * 500)
      } else scope.jobFailures = 0
      if (committed && scope.retryAt <= Date.now() && document.visibilityState !== 'hidden' && !offlineHint()) await newer(scope, true)
      else publish(scope)
    }
  }

  async function checkPhotoReview(scope: Scope) {
    const id = scope.conversation, target = targetOf(scope.service)
    if (!id || !live(scope) || scope.inaccessible || scope.sending || scope.checkingReview || scope.photoSending ||
      scope.service.storyBranchId || target.kind !== 'direct' || document.visibilityState === 'hidden') return
    const authority = scope.authorityRevision
    if (!scope.photoUpload) {
      const saved = readChatPhotoIntent(scope.service.accountId, target.personId)
      if (!saved || saved.conversationId !== id || saved.reviewSession !== scope.service.sessionId) return
      const valid = () => live(scope) && scope.authorityRevision === authority && !scope.inaccessible
      try {
        let transaction
        // A restored camera file still needs the existing explicit continuation.
        if (saved.key === saved.clientMessageId) {
          const client = scope.service.chatCapture, record = client?.pending()
          if (!client || !record || record.restored || record.operationId !== saved.key ||
            record.state !== 'ready' || !record.plan?.mediaIntent?.mediaId) return
          transaction = client.transaction(record, valid)
        }
        scope.photoUpload = new ChatPhotoUpload({ accountId: scope.service.accountId, sessionId: scope.service.sessionId,
          live: valid, onUnauthorized: scope.service.onUnauthorized }, target.personId, id, transaction)
      } catch { return }
      scope.photoReviewCode = 'MEDIA_REVIEW_PENDING'
      publish(scope)
    }
    const upload = scope.photoUpload, intent = upload.intent
    if (!intent || scope.photoReviewCode !== 'MEDIA_REVIEW_PENDING' || Date.now() < (scope.nextReviewAt ?? 0)) return
    const active = () => live(scope) && !scope.inaccessible && scope.authorityRevision === authority &&
      scope.photoUpload === upload && upload.intent === intent && scope.photoReviewCode === 'MEDIA_REVIEW_PENDING'
    scope.checkingReview = true
    try {
      const photo = await upload.reviewedPhoto()
      if (!active() || scope.sending) return
      // Approval of the image is separate from an account's current right to
      // send it. Re-read all three grants even when the chat was unmounted.
      const current = await api<unknown[]>(scope, '/v1/accounts/me/consents?limit=1')
      if (!active() || scope.sending) return
      const meta = current.meta as ReplyAvailability | undefined
      const grants = Array.isArray(current.data) ? photoAuthority(meta) : undefined
      if (!grants || (intent.reviewAuthority && grants !== intent.reviewAuthority)) throw new MediaError(409, 'AUTHORIZATION_CHANGED')
      if (meta?.photoReplyModelAvailable === false || (scope.photoRepliesPaused && meta?.photoReplyModelAvailable !== true)) {
        scope.photoRepliesPaused = true
        throw new MediaError(409, 'MODEL_EXECUTION_UNAVAILABLE')
      }
      const resume = () => sendPhoto(undefined, undefined, { upload, intent, photo })
      if (upload.capture && scope.service.chatCapture) await scope.service.chatCapture.run(intent.key, resume)
      else await resume()
    } catch (error) {
      if (!active() || scope.sending) return
      if (error instanceof MediaError || error instanceof ConversationError) {
        if (error.status === 401) callbacks.current?.onUnauthorized()
        if (error.code === 'MEDIA_REVIEW_PENDING' || error.code === 'MEDIA_PROCESSING' || error.status >= 500) return
        try { upload.markReview(false) } catch { /* The credential and target are rechecked by the server on every access. */ }
        scope.photoReviewCode = ['CONTENT_REJECTED', 'AUTHORIZATION_CHANGED', 'MODEL_EXECUTION_UNAVAILABLE'].includes(error.code) ? error.code : 'MEDIA_REVIEW_UNAVAILABLE'
        if (error.status === 401 || error.status === 403 || error.code === 'AUTHORIZATION_CHANGED') upload.clearPreview()
        publish(scope)
      }
    } finally {
      scope.checkingReview = false
      if (active()) {
        scope.reviewDelay = Math.min((scope.reviewDelay ?? 1500) * 2, 30000)
        scope.nextReviewAt = Date.now() + scope.reviewDelay
      }
    }
  }

  useEffect(() => {
    setSupport(null)
    if (!service) { current.current = null; setChatPermission(null); setView(emptyView()); return }
    const saved = service.recentThreads?.get(key, service)
    service.recentThreads?.drop(key)
    const scope: Scope = {
      key, service, lifetime: new AbortController(), requests: new Set(), openKey: crypto.randomUUID(),
      historyState: 'checking', messages: new Map(), ids: new Map(), removed: new Set(), pages: 1, older: null, after: null,
      anchor: service.anchor?.messageId, olderPages: 0, newerPages: 0, authorityRevision: 0, expanding: false,
      readVersion: 0, jobs: new Map(), sending: false, deleteKeys: new Map(), deleting: new Set(), polling: false,
      intent: readIntent(service), retryAt: 0,
      noticedReplies: new Set(),
    }
    if (scope.intent?.awaitingReceipt && scope.intent.retryAt) scope.retryAt = scope.intent.retryAt
    if (scope.intent?.editable === true && scope.intent.awaitingReceipt === false) {
      scope.editableIntent = scope.intent
    }
    current.current = scope
    setChatPermission(null)
    setReplyNotice(null)
    setFeedback(null)
    if (saved) {
      scope.conversation = saved.id
      scope.cacheEpoch = service.recentThreads?.epoch
      scope.messages = new Map(saved.messages.map(row => [row.id, row]))
      scope.ids = new Map(saved.visible.map(row => [row.serverId!, row.id]))
      scope.pages = saved.pages
      scope.firstPage = saved.firstPage
      scope.older = saved.older
      scope.after = saved.after
      scope.syncedAt = saved.syncedAt
      scope.historyState = 'ready'
      scope.verifiedAt = saved.verifiedAt
      scope.uiMessages = saved.visible
      scope.replyBaseline = saved.visible.at(-1)?.sequence ?? '0'
      for (const row of saved.messages) if (row.generationJobId)
        scope.jobs.set(row.generationJobId, { terminal: true, notify: false })
      setView({ ...emptyView(key), historyState: 'ready', messages: saved.visible, hasOlder: !!saved.older })
    } else setView({ ...emptyView(key), historyState: 'checking', loading: true, pendingText: scope.intent?.text,pendingInputMode:scope.intent?.body.inputMode, retryWaiting: !!scope.intent?.retryAt })
    let timer = 0, readFailed = false, expedite = false, failures = 0
    let recentTextJob: string | undefined, quickReads = 0
    let pushed: 'sync' | 'recheck' | undefined
    const visible = () => document.visibilityState !== 'hidden' && !offlineHint()
    function schedule(firstDelay?: number) {
      window.clearTimeout(timer)
      if (!live(scope) || scope.inaccessible || accessPaused(scope.historyState) || !visible() || scope.polling) return
      const pending = [...scope.jobs].filter(([, job]) => !job.terminal)
      const otherWork = readFailed || scope.expanding || scope.intent?.awaitingReceipt || gathering(scope.service) ||
        scope.photoReviewCode === 'MEDIA_REVIEW_PENDING'
      // After the first full refresh, use at most two small status reads for
      // the single newly sent text. jobs() fetches the new reply on success.
      const fast = !expedite && !otherWork && recentTextJob && quickReads < 2 &&
        scope.latestDirectJob === recentTextJob && pending.length === 1 && pending[0][0] === recentTextJob &&
        !pending[0][1].checking && ['waiting', 'running'].includes(pending[0][1].progress ?? '')
      // While the subscription is healthy, keep only a slow reconciliation
      // and the existing short progress checks for in-flight work.
      const delay = pushed ? scope.expanding ? 250 : 65 : expedite ? 750 : fast ? 450 :
        readFailed || scope.expanding || scope.intent?.awaitingReceipt || scope.photoReviewCode === 'MEDIA_REVIEW_PENDING' ? 2000 :
        service?.updates?.connected ? pending.length ? 6000 : 90000 :
        otherWork || pending.length ? 2000 : firstDelay ?? pollMs
      timer = window.setTimeout(() => {
        if (scope.expanding) { schedule(); return }
        const change = pushed
        pushed = undefined
        void tick(false, !change && !!fast, change !== 'recheck')
      }, Math.max(delay, scope.retryAt - Date.now()))
    }
    scope.pollSoon = id => { recentTextJob = id; quickReads = 0; expedite = true; schedule() }
    async function tick(initial = false, statusOnly = false, incremental = false) {
      if (!live(scope) || scope.polling || scope.inaccessible || accessPaused(scope.historyState)) return
      if (scope.retryAt > Date.now()) { schedule(); return }
      if (!initial && !visible()) return
      if (scope.expanding) { schedule(); return }
      expedite = false
      scope.polling = true
      const authority = scope.authorityRevision
      const waiting = scope.intent?.retryAt && !scope.sending ? scope.intent : undefined
      try {
        // Opening a new binding is an explicit navigation action. A lost
        // response may only be reconciled by GETs on a background retry.
        if (!initial && !scope.conversation && !scope.service.storyBranchId && !scope.opening) {
          const rows = await readConversationSummaries(scope.service.sessionId,
            AbortSignal.any([scope.lifetime.signal, AbortSignal.timeout(10000)]))
          if (!live(scope) || authority !== scope.authorityRevision || scope.opening || scope.conversation) return
          const target = targetOf(scope.service)
          const row = rows.find(row => row.kind === target.kind &&
            (target.kind === 'direct' ? row.personId === target.personId : row.worldId === target.worldId))
          if (!row?.conversationId) {
            if (scope.intent || scope.anchor || scope.messages.size) throw new ConversationError(503, 'HISTORY_UNCONFIRMED')
            scope.historyState = 'ready'
            readFailed = false; failures = 0
            publish(scope)
            return
          }
          const detail = (await api<Detail>(scope, '/v1/conversations/' + row.conversationId)).data
          if (!live(scope) || authority !== scope.authorityRevision || scope.opening || scope.conversation) return
          if (detail.id !== row.conversationId) throw new ConversationError(502, 'INVALID_RESPONSE')
          acceptDetail(scope, detail)
          scope.conversation = detail.id
        }
        if (statusOnly && recentTextJob && scope.latestDirectJob === recentTextJob) quickReads++
        // A newer cursor covers inserts only. Re-read the window on wake,
        // moderation/consent changes, failed reads and slow reconciliation.
        else if (incremental && !readFailed && !scope.intent && scope.after && scope.verifiedAt &&
            !scope.anchor && !scope.service.storyBranchId && !gathering(scope.service) &&
            Date.now() >= scope.verifiedAt && Date.now() - scope.verifiedAt < reconcileMs &&
            [...scope.messages.values()].every(m => m.kind === 'text' && !m.sourceDomain && !m.generationKind)) {
          try { await newer(scope) }
          catch (error) {
            if (!(error instanceof ConversationError) || error.status !== 400) throw error
            await history(scope)
          }
        } else await history(scope, initial)
        if (live(scope) && authority === scope.authorityRevision) {
          void checkPhotoReview(scope)
          await jobs(scope)
          readFailed = false
          failures = 0
        }
      }
      catch (error) { if (live(scope) && authority === scope.authorityRevision && !(error instanceof DOMException && error.name === 'AbortError')) {
        scope.verifiedAt = undefined
        for (const job of scope.jobs.values()) if (job.progress && !job.terminal) job.progress = 'syncing'
        if (error instanceof ConversationError && (error.status === 404 || error.status === 401)) hide(scope)
        else if (error instanceof ConversationError && error.status === 403) { scope.photoUpload?.clearPreview(); scope.messages.clear(); scope.jobs.clear(); scope.older = null; scope.after = null }
        const transient = !(error instanceof ConversationError) || transientRead(error.status)
        scope.historyState = transient ? 'reconnecting'
          : error.status === 401 ? 'reauth' : error.status === 403
            ? ['STORAGE_PERMISSION_REQUIRED', 'STORY_PERMISSION_REQUIRED', 'FORBIDDEN'].includes(error.code) ? 'permission' : 'restricted'
            : 'unavailable'
        if (error instanceof ConversationError && error.retryAt) {
          scope.serverWait = Math.max(scope.serverWait ?? 0, error.retryAt)
          scope.retryAt = Math.max(scope.retryAt, error.retryAt)
        }
        if (transient && ++failures > 1) {
          const delay = Math.min(60000, 2000 * 2 ** Math.min(failures - 1, 5))
          scope.retryAt = Math.max(scope.retryAt, Date.now() + delay + Math.floor(Math.random() * 500))
        }
        // Read failures have one persistent, contextual indication. They
        // must not masquerade as a rejected send or keep flashing toasts.
        if (error instanceof ConversationError && error.code === 'INVALID_RESPONSE' && !readFailed)
          notify(scope, zh ? '暂时无法核实这些消息，已隐藏未核实的内容。' : 'Unverified messages are hidden while we check the history.')
        else if (error instanceof ConversationError && (error.status === 401 || error.status === 404)) fail(scope, error)
        else if (error instanceof ConversationError && error.status === 403) {
          scope.service.recentThreads?.drop(scope.key)
          if (scope.service.personId) scope.service.localThreads?.remove(scope.service.personId)
          scope.replyCheck?.abort()
          setReplyNotice(null)
        }
        readFailed = transient
        publish(scope)
      } }
      finally {
        scope.polling = false
        // A busy send gets a read-only receipt check first. A missing record
        // unlocks an explicit same-key retry and never resubmits on a timer.
        if (waiting && live(scope) && authority === scope.authorityRevision && scope.intent === waiting && scope.retryAt <= Date.now()) {
          delete waiting.retryAt
          saveIntent(scope, waiting)
          publish(scope)
        }
        if (authority !== scope.authorityRevision) expedite = true
        schedule()
      }
    }
    const focus = () => {
      window.clearTimeout(timer)
      if (!visible()) scope.liveTextTurn = undefined
      if (offlineHint() && scope.latestDirectJob) {
        const job = scope.jobs.get(scope.latestDirectJob)
        if (job?.progress && !job.terminal) { job.progress = 'syncing'; publish(scope) }
      }
      if (!visible() || accessPaused(scope.historyState)) return
      if (readFailed && !scope.intent?.retryAt) scope.retryAt = scope.serverWait ?? 0
      scope.nextReviewAt = 0
      void tick()
      if (scope.repliesPaused || scope.photoRepliesPaused) void checkReplies(scope)
    }
    // Reopening does not restart the freshness clock. No replay of old
    // bubbles as live replies, and no unverified POST to reopen the binding.
    if (!saved) void tick(true)
    else {
      const age = Date.now() - saved.syncedAt
      if (age < 0 || age >= pollMs) void tick(false, false, true)
      else schedule(pollMs - age)
    }
    void checkReplies(scope)
    const stop = service.updates?.listen(type => {
      if (!live(scope) || !visible() || type === 'letters' || type === 'calls' || type === 'reset') return
      // A change while a read is running needs a trailing read, even if a
      // self-send or pagination cancels the current request.
      if (type === 'ready' || type === 'disconnected') pushed = 'recheck'
      else pushed ??= 'sync'
      schedule()
    })
    window.addEventListener('focus', focus)
    window.addEventListener('online', focus)
    window.addEventListener(serviceReached, focus)
    window.addEventListener(routeChanged, focus)
    window.addEventListener('offline', focus)
    const reloadVisibleMessages = () => {
      scope.liveTextTurn = undefined
      scope.photoUpload?.clearPreview()
      if (scope.photoUpload?.intent?.reviewSession && scope.photoReviewCode === 'MEDIA_REVIEW_PENDING') {
        scope.photoUpload.dispose(); scope.photoUpload = undefined
      }
      scope.verifiedAt = undefined
      scope.authorityRevision++; scope.readVersion++; scope.reading?.abort()
      scope.messages.clear(); scope.jobs.clear(); scope.older = null; scope.after = null
      publish(scope); focus()
    }
    const changed = (event: Event & { featureGranted?: string }) => {
      // Granting playback must not unmount the message that initiated it.
      if (event?.featureGranted === 'speech') return
      scope.historyState = 'checking'
      scope.replyCheck?.abort()
      scope.replyCheck = undefined
      void checkReplies(scope)
      try { scope.photoUpload?.markReview(false) } catch { /* Do not resume a stale operation in this view. */ }
      scope.photoUpload?.dispose(); scope.photoUpload = undefined; scope.photoNeedsSelection = false; scope.photoCaptureMissing = false; scope.photoReviewCode = undefined
      reloadVisibleMessages()
    }
    window.addEventListener('xijie:consents-changed', changed)
    window.addEventListener('xijie:reported-message-hidden', reloadVisibleMessages)
    document.addEventListener('visibilitychange', focus)
    return () => {
      stop?.()
      service.recentThreads?.remember(scope)
      scope.lifetime.abort()
      scope.photoUpload?.dispose()
      scope.requests.forEach(request => request.abort())
      window.clearTimeout(timer)
      window.removeEventListener('focus', focus)
      window.removeEventListener('online', focus)
      window.removeEventListener(serviceReached, focus)
      window.removeEventListener(routeChanged, focus)
      window.removeEventListener('offline', focus)
      window.removeEventListener('xijie:consents-changed', changed)
      window.removeEventListener('xijie:reported-message-hidden', reloadVisibleMessages)
      document.removeEventListener('visibilitychange', focus)
      if (current.current === scope) current.current = null
    }
  }, [key]) // The scope is owned by the verified account, person and session, never by callback identity.

  const readPhoto: ReadPrivatePhoto = useCallback(async (localId, photo, signal) => {
    const scope = current.current
    if (!scope || !live(scope) || gathering(scope.service)) throw new DOMException('Canceled', 'AbortError')
    const authority = scope.authorityRevision
    const message = [...scope.messages.values()].find(item => scope.ids.get(item.id) === localId)
    if (!message || message.kind !== 'photo' || message.photo?.mediaId !== photo.id || message.photo.version !== photo.version || !message.clientMessageId
      || scope.removed.has(message.id)) throw new MediaError(404, 'NOT_FOUND')
    const sourceLive = () => live(scope) && scope.authorityRevision === authority && !scope.removed.has(message.id) && scope.messages.get(message.id)?.version === message.version
    const reader = new MediaClient({ accountId: scope.service.accountId, sessionId: scope.service.sessionId, live: sourceLive, onUnauthorized: scope.service.onUnauthorized }, 'conversation_attachment', message.conversationId)
    try { return await reader.read(photo, message.clientMessageId, signal) } finally { reader.dispose() }
  }, [key])

  async function stopPhotoRetry(expected?: ChatPhotoIntent): Promise<boolean> {
    const scope = current.current, upload = scope?.photoUpload
    if (!expected || !scope || scope.key !== key || !live(scope) || scope.inaccessible || scope.sending || scope.photoSending || gathering(scope.service) || scope.service.storyBranchId
      || !upload || !(scope.photoReviewCode || scope.photoCaptureMissing || scope.photoNeedsSelection && upload.needsSelection) || upload.intent !== expected) return false
    const authority = scope.authorityRevision
    scope.sending = true; publish(scope)
    try {
      if (scope.photoReviewCode) await upload.stopReviewedRetry(expected.key)
      else if (scope.photoCaptureMissing) await upload.stopMissingCapture(expected.key)
      else await upload.stopRetry(expected.key)
      if (!live(scope) || authority !== scope.authorityRevision || scope.photoUpload !== upload) return false
      const review = scope.photoReviewCode
      scope.photoUpload = undefined; scope.photoNeedsSelection = false; scope.photoCaptureMissing = false; scope.photoReviewCode = undefined
      if (review === 'MEDIA_REVIEW_PENDING') notify(scope, zh ? '已取消发送这张照片。' : 'Photo sending canceled.')
      else if (review === 'CONTENT_REJECTED' || review === 'AUTHORIZATION_CHANGED') notify(scope, zh ? '已移除这张照片，可以换一张。' : 'Photo removed. You can choose another.')
      else notify(scope, zh ? '已停止在本机重试。若上次照片已发出，它仍会留在聊天里；现在可以选择新照片。' : 'Retrying has stopped on this device. If the photo was already sent, it stays in the chat. You can now choose a new photo.')
      return true
    } catch {
      if (live(scope) && authority === scope.authorityRevision) notify(scope, zh ? '暂时无法停止重试，请保留当前页面再试一次。' : 'Retrying could not be stopped. Keep this page open and try again.')
      return false
    } finally { if (live(scope)) { scope.sending = false; publish(scope) } }
  }

  async function resumeCapture(operationId: string): Promise<boolean> {
    const scope = current.current, client = scope?.service.chatCapture
    if (!scope || scope.key !== key || !live(scope) || scope.sending || !client || gathering(scope.service) || scope.service.storyBranchId) return false
    const originalTarget = targetOf(scope.service)
    const original = originalTarget.kind === 'direct' ? scope.photoUpload?.intent ?? readChatPhotoIntent(scope.service.accountId, originalTarget.personId) : undefined
    const missing = () => {
      if (!live(scope) || scope.sending || !original || original.key !== operationId || original.clientMessageId !== operationId || originalTarget.kind !== 'direct') return false
      const latest = scope.photoUpload?.intent ?? readChatPhotoIntent(scope.service.accountId, originalTarget.personId)
      if (!latest || latest.key !== original.key || latest.clientMessageId !== original.clientMessageId || latest.conversationId !== original.conversationId) return false
      if (!scope.photoUpload || scope.photoUpload.capture) {
        const holder = new ChatPhotoUpload({ accountId: scope.service.accountId, sessionId: scope.service.sessionId, live: () => live(scope), onUnauthorized: scope.service.onUnauthorized }, originalTarget.personId, original.conversationId)
        if (holder.intent && holder.intent.key !== original.key) return false
        holder.intent ??= latest
        scope.photoUpload?.dispose(); scope.photoUpload = holder
      }
      scope.photoCaptureMissing = true; scope.photoNeedsSelection = false; publish(scope)
      notify(scope, zh ? '这张照片的本机原图已无法恢复。可以停止这次本机重试，再选择新照片；已发送的照片仍会留在聊天里。' : 'This local original can no longer be restored. Stop this retry before choosing a new photo. Any photo already sent stays in the chat.')
      return true
    }
    try {
      return await client.run(operationId, async () => {
        const authority = scope.authorityRevision, pending = await client.refresh()
        if (!live(scope) || authority !== scope.authorityRevision) return false
        const target = targetOf(scope.service)
        if (!pending) { if (!missing() && live(scope)) notify(scope, zh ? '这张待发照片已无法恢复，可以重新拍摄；已发送的照片仍会留在聊天里。' : 'This pending photo cannot be restored. You can take another; any photo already sent stays in the chat.'); return false }
        if (pending.operationId !== operationId || target.kind !== 'direct' || pending.owner.personId !== target.personId) return false
        return sendPhoto(undefined, pending)
      })
    } catch (error) { const handled = ['CAPTURE_FILE_MISSING', 'CAPTURE_EXPIRED'].includes((error as { code?: string }).code ?? '') && missing(); if (!handled && live(scope)) notify(scope, client.failure(error, zh)); return false }
  }

  function canChoosePhoto() {
    const scope = current.current
    if (!scope || scope.key !== key || !live(scope) || scope.inaccessible || scope.sending) return false
    if (!scope.photoRepliesPaused) return true
    notify(scope, zh ? '照片回复暂未开放，你可以继续写字。' : 'Photo replies are unavailable. You can keep writing.')
    void checkReplies(scope)
    return false
  }

  async function takePhoto(): Promise<boolean> {
    const scope = current.current, client = scope?.service.chatCapture
    if (!scope || scope.key !== key || !live(scope) || scope.sending || !client || gathering(scope.service) || scope.service.storyBranchId) return false
    const target = targetOf(scope.service)
    if (target.kind !== 'direct') return false
    const previous = scope.photoUpload?.intent ?? readChatPhotoIntent(scope.service.accountId, target.personId)
    if (previous) return sendPhoto()
    if (!canChoosePhoto()) return false
    const authority = scope.authorityRevision, operationId = client.operationId()
    scope.sending = true; publish(scope)
    try {
      scope.photoCaptureMissing = false
      return await client.run(operationId, async () => {
        const conversationId = await conversation(scope)
        if (!live(scope) || authority !== scope.authorityRevision) return false
        if (scope.photoRepliesPaused) {
          notify(scope, zh ? '照片回复暂未开放，你可以继续写字。' : 'Photo replies are unavailable. You can keep writing.')
          return false
        }
        const pending = await client.launch({ accountId: scope.service.accountId, sessionId: scope.service.sessionId, personId: target.personId, conversationId }, operationId)
        if (!live(scope) || authority !== scope.authorityRevision) return false
        scope.sending = false
        return sendPhoto(undefined, pending)
      })
    } catch (error) {
      if (live(scope) && (error as { code?: string }).code !== 'CAPTURE_CANCELLED') notify(scope, client.failure(error, zh))
      return false
    } finally { if (live(scope)) { scope.sending = false; publish(scope) } }
  }

  async function sendPhoto(file?: File, captureRecord?: CaptureRecord, approved?: { upload: ChatPhotoUpload; intent: ChatPhotoIntent; photo: PostPhoto }): Promise<boolean> {
    const scope = current.current
    if (!scope || scope.key !== key || !live(scope) || scope.inaccessible || scope.sending || scope.photoSending || gathering(scope.service) || scope.service.storyBranchId) return false
    if (approved && (scope.photoUpload !== approved.upload || approved.upload.intent !== approved.intent ||
        scope.photoReviewCode !== 'MEDIA_REVIEW_PENDING' || document.visibilityState === 'hidden')) return false
    const authority = scope.authorityRevision, target = targetOf(scope.service)
    if (target.kind !== 'direct') return false
    const previous = scope.photoUpload?.intent ?? readChatPhotoIntent(scope.service.accountId, target.personId)
    if (!previous && !approved && !captureRecord && !canChoosePhoto()) return false
    if (!approved && !captureRecord && !file && scope.service.chatCapture && previous?.key === previous?.clientMessageId && previous) return resumeCapture(previous.key)
    scope.photoSending = true
    if (!approved) scope.sending = true
    publish(scope)
    try {
      const id = await conversation(scope)
      scope.photoCaptureMissing = false
      if (!live(scope) || authority !== scope.authorityRevision) return false
      if (captureRecord) {
        const client = scope.service.chatCapture
        if (!client || captureRecord.owner.accountId !== scope.service.accountId || captureRecord.owner.sessionId !== scope.service.sessionId || captureRecord.owner.personId !== target.personId || captureRecord.owner.conversationId !== id) throw new MediaError(409, 'PHOTO_TARGET_CHANGED')
        const native = client.transaction(captureRecord, () => live(scope) && authority === scope.authorityRevision)
        const restored = new ChatPhotoUpload({ accountId: scope.service.accountId, sessionId: scope.service.sessionId, live: () => live(scope) && authority === scope.authorityRevision, onUnauthorized: scope.service.onUnauthorized }, target.personId, id, native)
        scope.photoUpload?.dispose(); scope.photoUpload = restored
        await restored.selectPrepared(await native.read())
      }
      scope.photoUpload ??= new ChatPhotoUpload({ accountId: scope.service.accountId, sessionId: scope.service.sessionId,
        live: () => live(scope) && authority === scope.authorityRevision, onUnauthorized: scope.service.onUnauthorized }, target.personId, id)
      const upload = scope.photoUpload
      if (file) await upload.select(file)
      publish(scope)
      const intent = await upload.ready(approved?.photo)
      if (!live(scope) || authority !== scope.authorityRevision) return false
      scope.photoNeedsSelection = false; scope.photoReviewCode = undefined
      if (approved) publish(scope)
      await upload.capture?.beforeMessage()
      if (!live(scope) || authority !== scope.authorityRevision) return false
      scope.readVersion++; scope.reading?.abort()
      const result = await api<{ message: Message; generationJobId: string }>(scope, '/v1/conversations/' + id + '/messages', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': intent.key },
        body: JSON.stringify({ clientMessageId: intent.clientMessageId, kind: 'photo', media: { id: intent.media.id, version: intent.media.version } }),
      })
      if (!live(scope) || authority !== scope.authorityRevision) return false
      const message = result.data.message
      if (!validMessage(message, id) || message.kind !== 'photo' || message.clientMessageId !== intent.clientMessageId
        || message.photo?.mediaId !== intent.media.id || message.photo.version !== intent.media.version || !uuid.test(result.data.generationJobId)
        || message.generationJobId !== result.data.generationJobId) throw new ConversationError(502, 'INVALID_RESPONSE')
      appendSent(scope, message)
      scope.jobs.set(result.data.generationJobId, { terminal: false, notify: true, kind: 'photo_reply' })
      scope.pollSoon?.()
      await upload.capture?.sent({ messageId: message.id, conversationId: id, clientMessageId: intent.clientMessageId, mediaId: intent.media.id, mediaVersion: intent.media.version })
      await upload.finish()
      if (upload.capture && scope.photoUpload === upload) scope.photoUpload = undefined
      publish(scope)
      void history(scope).catch(error => fail(scope, error)); void jobs(scope).catch(error => fail(scope, error))
      return true
    } catch (error) {
      if (!live(scope) || authority !== scope.authorityRevision) return false
      if (captureRecord && ! (error instanceof MediaError) && ! (error instanceof ConversationError)) {
        scope.photoNeedsSelection = false; notify(scope, scope.service.chatCapture!.failure(error, zh)); return false
      }
      const code = error instanceof MediaError || error instanceof ConversationError ? error.code : ''
      if (code === 'AUTHORIZATION_CHANGED' || code.includes('PERMISSION_REQUIRED') ||
        (error instanceof MediaError || error instanceof ConversationError) && [401, 403].includes(error.status)) scope.photoUpload?.clearPreview()
      if (code === 'MODEL_EXECUTION_UNAVAILABLE' && error instanceof ConversationError && error.status === 409) {
        scope.photoRepliesPaused = true
        if (scope.photoUpload?.intent) scope.photoReviewCode = code
        else notify(scope, zh ? '照片回复暂未开放，照片没有发出。' : 'Photo replies are unavailable. Your photo was not sent.')
        return false
      }
      const review = mediaReviewMessage(code, zh)
      if (review) {
        if (!scope.photoUpload?.intent || !['MEDIA_REVIEW_PENDING', 'MEDIA_REVIEW_UNAVAILABLE', 'CONTENT_REJECTED'].includes(code)) {
          notify(scope, review, 'composer')
          return false
        }
        scope.photoReviewCode = code; scope.photoNeedsSelection = false
        if (code === 'MEDIA_REVIEW_PENDING') {
          scope.photoUpload?.markReview(true, scope.photoAuthority)
          scope.reviewDelay = approved ? Math.min(30000, (scope.reviewDelay ?? 1500) * 2) : 3000
          scope.nextReviewAt = Date.now() + scope.reviewDelay
          if (!approved) scope.pollSoon?.()
        }
        return false
      }
      if (error instanceof MediaError && code === 'AUTHORIZATION_CHANGED' && !scope.photoUpload?.intent?.media) {
        try { await scope.photoUpload?.finish() } catch { return false }
        if (!scope.photoUpload?.intent) { scope.photoUpload?.dispose(); scope.photoUpload = undefined }
        notify(scope, zh ? '照片授权已变更，请重新选择照片，文字已保留。' : 'Photo permission changed. Choose the photo again; your text is kept.')
        return false
      }
      if (['PHOTO_SELECTION_INVALID', 'PHOTO_NOT_READY', 'INVALID_ARGUMENT'].includes(code)) { try { await scope.photoUpload?.finish() } catch { return false }; if (!scope.photoUpload?.intent) { scope.photoUpload?.dispose(); scope.photoUpload = undefined } }
      if (code === 'PHOTO_SELECTION_INVALID' || code === 'PHOTO_NOT_READY') {
        notify(scope, zh ? '这张照片未能发出，请重新选择。' : 'This photo could not be sent. Please choose it again.')
        return false
      }
      if (code === 'INVALID_PHOTO_INPUT') notify(scope, zh ? '这张照片没能打开，请重新选择。' : "Couldn't open photo. Try again.")
      else if (code === 'PHOTO_INTENT_PENDING' || code.includes('PERMISSION_REQUIRED') || error instanceof MediaError && error.status === 401) fail(scope, error)
      else {
        scope.photoNeedsSelection = scope.photoUpload?.needsSelection ?? false
        notify(scope, scope.photoNeedsSelection
          ? zh ? '继续发送需要重新选择原照片。若已找不到原图，可以停止本机重试；文字已保留。' : 'Choose the original photo again to continue. If you cannot find it, you can stop retrying on this device. Your text is kept.'
          : zh ? '照片发送结果尚未确认，请再次点「照片」重试，文字已保留。' : 'Photo sending is not confirmed. Tap Photos again to retry. Your text is kept.')
      }
      return false
    } finally {
      if (live(scope)) {
        // Keep the same preview through the message POST, but never retain a
        // local image for a metadata-only retry after media was accepted.
        if (scope.photoUpload?.intent?.media) scope.photoUpload.clearPreview()
        scope.photoSending = false
        if (!approved) scope.sending = false
        publish(scope)
      }
    }
  }

  function draftOnly(scope: Scope, text: string) {
    if (scope.intent && scope.intent !== scope.editableIntent) return false
    return !!scope.cannotAcceptText || (!!scope.ordinaryTextPaused && !needsCurrentSelfHarmSupport(text.trim()))
  }

  async function send(text: string,inputMode:'typed'|'transcribed'='typed'): Promise<boolean> {
    const scope = current.current
    const value = scope?.intent ? scope.intent.text : text.trim()
    if (!scope || !live(scope) || scope.inaccessible || scope.sending || !value) return false
    // A current explicit submission can show help before consent/network
    // round trips. Never open it on a restored draft, history read or poll.
    const supportNow = needsCurrentSelfHarmSupport(value)
    if (supportNow) setSupport({ scopeKey: scope.key, jobId: 'local' })
    if (scope.intent?.retryAt) return false
    if (!scope.conversation && scope.retryAt > Date.now()) {
      notify(scope, zh ? '服务暂时繁忙，原文已保留，请稍后再试。' : 'The service is busy. Your draft is still here. Try again shortly.', 'composer')
      return false
    }
    const newSubmission = !scope.intent || scope.intent === scope.editableIntent
    const shared = gathering(scope.service) || !!scope.service.storyBranchId
    if (newSubmission && !shared && scope.replyRead) {
      // A very fast tap must not outrun the initial read or a change of account.
      const revision = scope.authorityRevision, pending = scope.intent
      scope.sending = true
      publish(scope)
      try { await scope.replyRead } finally { scope.sending = false; publish(scope) }
      if (!live(scope) || scope.inaccessible || revision !== scope.authorityRevision || scope.intent !== pending || document.hidden) return false
    }
    // Keep journal actions and already-submitted messages usable. An unavailable
    // model cannot be fixed by showing an unconsented account a grant dialog.
    if (draftOnly(scope, value)) {
      notify(scope, zh ? '暂时无法发送。原文已留在输入框里。' : 'Sending is unavailable. Your draft is still here.', 'composer')
      return false
    }
    if (shared && newSubmission && scope.canSend === false) {
      notify(scope, gathering(scope.service)
        ? zh ? '围坐至少需要两位人物，当前暂时不能发送。草稿已保留。' : 'Gatherings need at least two people. Sending is paused. Your draft is still here.'
        : zh ? '这条故事线暂时不能发送。草稿已保留。' : 'Sending is paused on this storyline. Your draft is still here.')
      return false
    }
    if ([...value].length > 4000) { fail(scope, new ConversationError(400, 'INVALID_ARGUMENT'), true); return false }
    scope.editableIntent = undefined
    scope.sending = true
    const authority = scope.authorityRevision
    publish(scope)
    const clientMessageId = crypto.randomUUID()
    scope.liveTextTurn = !scope.intent && !scope.anchor && !gathering(scope.service) && !scope.service.storyBranchId &&
      document.visibilityState === 'visible' ? { clientMessageId, sentAt: Date.now() } : undefined
    const intent: Intent = scope.intent ?? { text: value, clientMessageId, accountId: scope.service.accountId,storyBranchId:scope.service.storyBranchId,
      key: clientMessageId, target: targetOf(scope.service), body: { clientMessageId, kind: 'text', text: value, inputMode } }
    intent.awaitingReceipt = true
    delete intent.editable
    saveIntent(scope, intent)
    publish(scope)
    scope.readVersion++
    scope.reading?.abort()
    let submitted = false
    try {
      // Ask before transmitting new text when the initial account read
      // already knows a grant is missing. Keep uncertain retries intact.
      if (newSubmission && !shared && scope.needsTextConsent) {
        intent.awaitingReceipt = false
        saveIntent(scope, intent)
        setChatPermission({ scope, intent })
        return false
      }
      const id = await conversation(scope)
      if (!live(scope) || authority !== scope.authorityRevision) return false
      // Opening the conversation can finish after a very fast tap on Send.
      // The draft is still editable. An uncertain prior POST keeps its key.
      if (shared && newSubmission && scope.canSend === false) {
        intent.awaitingReceipt = false
        allowEditing(scope, intent)
        return false
      }
      if (intent.conversationId !== undefined && intent.conversationId !== id) throw new ConversationError(409, 'INTENT_TARGET_CHANGED')
      intent.conversationId = id
      saveIntent(scope, intent)
      submitted = true
      const result = await api<{ message: Message; generationJobId: string; generationKind?: 'gather_reply'|'story_reply' }>(scope, conversationPath(scope,id) + '/messages', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': intent.key },
        body: JSON.stringify(intent.body),
      })
      if (!live(scope) || authority !== scope.authorityRevision) return false
      if (!validMessage(result.data.message, id) || result.data.message.clientMessageId !== intent.clientMessageId || !uuid.test(result.data.generationJobId)
        || result.data.message.generationJobId !== result.data.generationJobId
        || result.data.message.kind !== 'text' || result.data.message.author.kind !== 'self' || result.data.message.text !== intent.body.text
        || intent.body.inputMode==='transcribed'&&result.data.message.inputMode!=='transcribed'
        || scope.service.storyBranchId&&(result.data.generationKind!=='story_reply'||result.data.message.generationKind!=='story_reply'||result.data.message.canSuggestMemory!==false)
        || gathering(scope.service) && (result.data.generationKind !== 'gather_reply' || result.data.message.generationKind !== 'gather_reply'
          || result.data.message.text !== value)) {
        throw new ConversationError(502, 'INVALID_RESPONSE')
      }
      appendSent(scope, result.data.message)
      scope.jobs.set(result.data.generationJobId, { terminal: false, notify: true, supportOnReceipt: !supportNow,
        progress: !gathering(scope.service) && !scope.service.storyBranchId ? 'waiting' : undefined })
      scope.pollSoon?.(!gathering(scope.service) && !scope.service.storyBranchId ? result.data.generationJobId : undefined)
      saveIntent(scope)
      publish(scope)
      void history(scope).catch(error => fail(scope, error))
      void jobs(scope).catch(error => fail(scope, error))
      return true
    } catch (error) {
      if (!live(scope) || authority !== scope.authorityRevision) return false
      if (!(error instanceof ConversationError) || error.status >= 500 || error.status === 408 || error.status === 429) {
        const deferReceipt = (problem: unknown) => {
          if (!(problem instanceof ConversationError) || !problem.retryAt || !live(scope)
            || authority !== scope.authorityRevision || scope.intent !== intent) return false
          scope.retryAt = Math.max(scope.retryAt, problem.retryAt)
          if (!submitted && newSubmission) {
            intent.awaitingReceipt = false
            allowEditing(scope, intent)
            notify(scope, zh ? '服务暂时繁忙，这条消息没有发送。可以继续编辑，稍后再试。'
              : 'The service is busy. Your message was not sent. Keep editing and try again later.', 'composer')
          } else {
            intent.retryAt = scope.retryAt
            saveIntent(scope, intent)
          }
          scope.pollSoon?.()
          return true
        }
        if (deferReceipt(error)) return false
        try {
          await history(scope)
          if (!live(scope) || authority !== scope.authorityRevision) return false
          if (confirmsText(scope, intent)) {
            saveIntent(scope)
            if (scope.anchor) {
              recent(scope)
              void history(scope).catch(problem => fail(scope, problem))
            }
            void jobs(scope).catch(problem => fail(scope, problem))
            return true
          }
        } catch (problem) {
          if (deferReceipt(problem)) return false
          // The original POST remains ambiguous even if the follow-up read is denied.
          if (live(scope) && authority === scope.authorityRevision && problem instanceof ConversationError && [401, 403, 404].includes(problem.status)) {
            if (problem.status === 403) {
              scope.messages.clear(); scope.jobs.clear(); scope.older = null; scope.after = null
            } else hide(scope)
            fail(scope, problem)
          }
        }
        return false
      } else if (intent.awaitingReceipt) {
        intent.awaitingReceipt = false
        saveIntent(scope, intent)
      }
      if (error instanceof ConversationError && error.code === 'INVALID_ARGUMENT') saveIntent(scope)
      if (error instanceof ConversationError && (error.status === 404 || error.status === 401)) hide(scope)
      if (error instanceof ConversationError && error.status === 403 && error.code === 'AI_PERMISSION_REQUIRED'
          && !gathering(scope.service) && !scope.service.storyBranchId) {
        // A very fast send may finish before the initial read. Recheck the
        // service before asking for a permission that cannot enable replies.
        if (!scope.repliesPaused) {
          scope.replyCheck?.abort()
          scope.replyCheck = undefined
          await checkReplies(scope)
          if (!live(scope) || scope.inaccessible || authority !== scope.authorityRevision || scope.intent !== intent) return false
        }
        if (scope.repliesPaused) {
          allowEditing(scope, intent)
          scope.cannotAcceptText = true
        } else setChatPermission({ scope, intent })
      } else if (error instanceof ConversationError && error.status === 409 && error.code === 'MODEL_EXECUTION_UNAVAILABLE' && shared) {
        allowEditing(scope, intent)
        scope.canSend = false
      } else if (error instanceof ConversationError && error.status === 409 && error.code === 'MODEL_EXECUTION_UNAVAILABLE') {
        allowEditing(scope, intent)
        scope.replyCheck?.abort()
        scope.replyCheck = undefined
        scope.repliesPaused = true
        scope.ordinaryTextPaused = true
        setReplyNotice({ scope, checking: false, failed: false })
        notify(scope, zh ? 'AI 回复暂未开放。这条消息没有发送。你可以继续编辑，稍后再试。'
          : 'AI replies are currently unavailable. Your message has not been sent. You can keep editing and try again later.', 'composer')
      } else {
        fail(scope, error, true)
      }
      return false
    } finally { if (live(scope)) { scope.sending = false; publish(scope) } }
  }

  async function remove(message: Msg): Promise<boolean> {
    const scope = current.current
    if (!scope || !live(scope) || !message.serverId || !message.serverVersion || scope.deleting.has(message.serverId)) return false
    const id = message.serverId
    scope.verifiedAt = undefined
    scope.deleting.add(id)
    const authority = scope.authorityRevision
    const signature = id + ':' + message.serverVersion
    const key = scope.deleteKeys.get(signature) ?? crypto.randomUUID()
    scope.deleteKeys.set(signature, key)
    scope.readVersion++
    scope.reading?.abort()
    try {
      const conversationId = await conversation(scope)
      const result = await api<{ id: string; removedAt: string; version: number }>(scope, conversationPath(scope,conversationId) + '/messages/' + id, {
        method: 'DELETE', headers: { 'Idempotency-Key': key, 'If-Match': '"v' + message.serverVersion + '"' },
      })
      if (!live(scope) || authority !== scope.authorityRevision) return false
      if (result.data.id !== id || !result.data.removedAt) throw new ConversationError(502, 'INVALID_RESPONSE')
      scope.readVersion++
      scope.reading?.abort()
      scope.removed.add(id)
      const removed = scope.messages.get(id)
      if (removed?.photo) void evictPrivatePhoto(scope.service, removed.photo.mediaId)
      if (scope.service.personId && !scope.service.storyBranchId) scope.service.localThreads?.remove(scope.service.personId)
      scope.messages.delete(id)
      if (!scope.service.storyBranchId) callbacks.current?.onRemoved?.(id)
      if (message.generationJobId) scope.jobs.delete(message.generationJobId)
      if (scope.anchor === id) { recent(scope); void history(scope).catch(error => fail(scope, error)) }
      publish(scope)
      return true
    } catch (error) { if (authority === scope.authorityRevision) fail(scope, error); return false }
    finally { scope.deleting.delete(id) }
  }

  // A signed edge already describes the next page. Preserve the other
  // edge (including the forward poll cursor) and never re-fetch the prefix.
  async function expand(direction: 'older' | 'newer') {
    const scope = current.current
    if (!scope || !live(scope) || !scope.conversation || scope.expanding || scope.sending) return
    const cursor = direction === 'older' ? scope.older : scope.anchor && scope.after
    if (!cursor) return
    scope.expanding = true
    scope.reading?.abort()
    const version = ++scope.readVersion
    const controller = new AbortController()
    scope.reading = controller
    const id = scope.conversation
    const currentRead = () => live(scope) && scope.readVersion === version && !controller.signal.aborted
    try {
      const query = new URLSearchParams({ direction, limit: String(pageSize), cursor })
      const result = await api<Message[]>(scope, conversationPath(scope, id) + '/messages?' + query, undefined, controller)
      if (!currentRead()) return
      const edge = result.meta?.nextCursor ?? null
      if (!Array.isArray(result.data) || result.data.length > pageSize ||
          result.data.some(row => !validMessage(row, id, gathering(scope.service))) ||
          edge !== null && (typeof edge !== 'string' || !edge || edge === cursor || !result.data.length))
        throw new ConversationError(502, 'INVALID_RESPONSE')
      for (const row of result.data) if (!scope.removed.has(row.id)) scope.messages.set(row.id, row)
      if (direction === 'older') {
        scope.older = edge
        if (scope.anchor) scope.olderPages++
        else scope.pages++
      } else { scope.after = edge; scope.newerPages++ }
      trackJobs(scope)
      publish(scope)
    } catch (error) {
      if (!live(scope) || scope.readVersion !== version) return
      if (error instanceof ConversationError && [401, 403, 404].includes(error.status)) {
        scope.messages.clear(); scope.jobs.clear(); scope.older = null; scope.after = null
        if (error.status !== 403) hide(scope)
        else publish(scope)
      }
      fail(scope, error)
    } finally { scope.expanding = false }
  }
  const loadOlder = () => expand('older')
  const loadNewer = () => expand('newer')
  const markRepliesRead = useCallback(async (ids: string[]) => {
    const scope = current.current
    if (!scope || scope.key !== key || !live(scope) || !scope.conversation || scope.service.storyBranchId) return
    const messageIds = ids.filter(id => scope.messages.get(id)?.unreadReply === true).slice(0, 50)
    if (!messageIds.length) return
    try {
      const result = await api<{read:boolean}>(scope, '/v1/conversations/' + scope.conversation + '/read-replies', {
        method: 'POST', headers: { 'Content-Type':'application/json', 'Idempotency-Key': crypto.randomUUID() },
        body: JSON.stringify({messageIds}),
      })
      if (!live(scope) || result.data.read !== true) return
      for (const id of messageIds) {
        const message = scope.messages.get(id)
        if (message) delete message.unreadReply
      }
      publish(scope)
    } catch { /* The next visible receipt retries. An unknown outcome never clears the badge locally. */ }
  }, [key])
  const displayed = view.key === key ? view : emptyView(key)
  const permission = chatPermission && live(chatPermission.scope) && chatPermission.scope.intent === chatPermission.intent ? chatPermission : null
  function finishChatPermission(agreed: boolean, sendNow = false) {
    if (!permission || !live(permission.scope) || permission.scope.inaccessible || permission.scope.intent !== permission.intent
      || permission.scope.sending || permission.intent.awaitingReceipt !== false || permission.intent.editable) return false
    setChatPermission(null)
    if (agreed) {
      permission.scope.needsTextConsent = undefined
      allowEditing(permission.scope, permission.intent)
      if (sendNow) return true
    } else {
      // An explicit permission refusal precedes acceptance. Release only this rejected command for editing.
      saveIntent(permission.scope)
      publish(permission.scope)
    }
    notify(permission.scope, agreed
      ? zh ? '已确认。检查好原文后，点发送即可。' : 'Your choice is saved. Review your message, then select Send.'
      : zh ? '这条消息没有发送。你可以继续编辑。' : 'Your message has not been sent. You can keep editing.', 'composer')
    return true
  }
  const scope = current.current
  const retry = scope && live(scope) && !scope.inaccessible && scope.intent?.awaitingReceipt && !scope.sending ? scope.intent : undefined
  function retryText() {
    if (!scope || !retry || !live(scope) || scope.intent !== retry || !retry.awaitingReceipt || scope.sending) return Promise.resolve(false)
    return send(retry.text, retry.body.inputMode)
  }
  const editable = scope && live(scope) && !scope.sending && scope.intent && scope.editableIntent === scope.intent ? scope.intent : undefined
  function editRejectedText() {
    if (!scope || !editable || !live(scope) || scope.sending || scope.editableIntent !== editable || scope.intent !== editable) return
    saveIntent(scope)
    publish(scope)
  }
  const retryPhoto = displayed.pendingPhoto && (displayed.photoReviewCode || displayed.photoNeedsSelection || displayed.photoCaptureMissing) && current.current?.key === key ? current.current.photoUpload?.intent : undefined
  return { ...displayed, historyPaused: accessPaused(displayed.historyState), conversationId:!accessPaused(displayed.historyState) && current.current?.key===key?current.current.conversation:undefined,feedback, clearFeedback,
    replyNotice: replyNotice && live(replyNotice.scope) && !replyNotice.scope.inaccessible ? {
      checking: replyNotice.checking, failed: replyNotice.failed,
      draftOnly: (text: string) => draftOnly(replyNotice.scope, text),
      recheck: () => checkReplies(replyNotice.scope),
    } : undefined,
    editRejectedText: editable ? editRejectedText : undefined,
    retryText: retry ? retryText : undefined,
    chatPermission: permission ? { id: permission.intent.clientMessageId, finish: finishChatPermission } : undefined,
    safetySupport: support?.scopeKey === key ? support.jobId : undefined,
    dismissSafetySupport: () => setSupport(null),
    send, canChoosePhoto, sendPhoto, takePhoto, resumeCapture, stopPhotoRetry: () => stopPhotoRetry(retryPhoto), readPhoto, remove, loadOlder, loadNewer, markRepliesRead }
}
