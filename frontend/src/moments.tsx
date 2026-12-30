import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useFeatureRequest } from './auth/FeatureConsent'
import type { FeedReadStatus, FeedReadIssue, PostRetryJournal, PostReview } from './serviceSocial'
import type { PreviewSaveFailure } from './previewAccountStorage'
import { MaterialGuidance } from './auth/MaterialGuidance'
import { PrivacyStatement } from './auth/PrivacyStatement'
import { devicePostKey, DraftChanged, readDevicePost, writeDevicePost, type DevicePostRecord, type MissingPhoto } from './devicePostDraft'
import {useContentReports} from './ContentReports'
import { useCommentDraft } from './sessionDrafts'
import { useI18n, isZh, type WorldId } from './i18n'
import { accountOwner, loadUser, USER_STORE, type Author, type Person, type Post, type User } from './model'
import { socialPhotoDataUrl } from './serviceMedia'
import { PrivatePhoto, type ReadPrivatePhoto } from './PrivatePhoto'
import { MemoryReader } from './MemoryReader'
import type { MemoryService } from './serviceMemories'
import { worldPreview, WORLDS, WorldScene } from './worlds'
import { DeepField, Lens } from './fx'
import { I, NightCtx, Sheet, Toast, haptic, useStatusTone } from './ui'
import { PersonalGiftScene } from './gifts/PersonalGiftScene'
import type { GiftOpenOptions } from './gifts/types'
import { ReceivedGiftsShelf } from './gifts/ReceivedGiftsShelf'
import { useBrowserBackStep, useNativeBack } from './mobile/back'
import { postPhotoSource } from './postPhotoSource'
import { MomentGallery } from './MomentGallery'
import { useMomentPosition, type useMomentPositions } from './momentPosition'
import './moments-theme.css'

/* ------------------------------------------------------------------ *
 * 空间：像微信朋友圈一样的「诸世界动态」
 *   · 记忆回响：联系人以自己的口吻引用你珍藏的记忆（明确标注 AI 生成）
 *   · 世界时令：各个世界的法则与时令
 *   · 你的动态：你发出的文字与照片，联系人会来点赞、评论
 * 从资料卡进入时，只看这一位的空间。
 * ------------------------------------------------------------------ */

type Commenting = { postId: number; serverId?: string; to?: Author; toName?: string; replyToCommentId?: string; localReplyId?: number }
const maxPostLength = 500
const maxPostPhotos = 9
const commentDraftKey = ({ postId, serverId, to, replyToCommentId, localReplyId }: Commenting) =>
  JSON.stringify([serverId ?? postId, replyToCommentId ?? localReplyId ?? to ?? null])

type DeviceState = 'idle' | 'loading' | 'working' | 'conflict' | 'error' | 'uncertain' | 'cleanup'
type PostDraft = { text: string; images: string[]; reading: boolean; posting: boolean; missingPhotos: MissingPhoto[]; publishFailure?: PreviewSaveFailure; rejectedPhoto?: number; review?: 'uploading' | 'waiting' | 'submitting' | 'paused' | 'unknown'; overLimit: number; generation: number; device: DeviceState; saved?: DevicePostRecord; autoSave: boolean
  transfer?: { index: number; state: 'processing' | 'paused' | 'interrupted' }
}
const emptyPostDraft = (generation = 0): PostDraft => ({ text: '', images: [], reading: false, posting: false, missingPhotos: [], publishFailure: undefined, rejectedPhoto: undefined, review: undefined, overLimit: 0, generation, device: 'idle', saved: undefined, autoSave: false })
type PhotoSlot = { image: string } | { name: string }
function selectedSlots(draft: PostDraft): PhotoSlot[] {
  let imageIndex = 0
  return Array.from({ length: draft.images.length + draft.missingPhotos.length }, (_, slot) => {
    const missing = draft.missingPhotos.find(item => item.slot === slot)
    return missing ? { name: missing.name } : { image: draft.images[imageIndex++] }
  })
}
function photoSelection(slots: PhotoSlot[]) {
  const images: string[] = [], missingPhotos: MissingPhoto[] = []
  slots.forEach((item, slot) => {
    if ('image' in item) images.push(item.image)
    else missingPhotos.push({ slot, name: item.name })
  })
  return { images, missingPhotos }
}
function draftBody(draft: PostDraft) {
  return { text: draft.text, images: draft.images, ...(draft.missingPhotos.length ? { missingPhotos: draft.missingPhotos } : {}) }
}
function matchesSaved(value: PostDraft) {
  const body = value.saved?.body
  const missing = body?.missingPhotos ?? []
  return !!body && missing.length === value.missingPhotos.length && missing.every((item, index) => item.slot === value.missingPhotos[index].slot && item.name === value.missingPhotos[index].name)
    && body.text === value.text && body.images.length === value.images.length && body.images.every((image, index) => image === value.images[index])
}
function unsavedWhilePaused(value: PostDraft) {
  return value.autoSave && (!matchesSaved(value) || !value.saved?.autoSave) && (['error', 'conflict', 'uncertain'].includes(value.device) || !!value.saved?.sending)
}

function createPostDraft(owner: string, session?: string, accountId?: string) {
  const key = session && devicePostKey(owner, session)
  let value = emptyPostDraft()
  if (key) value.device = 'loading'
  let active = false
  let readId = 0
  let transaction: Promise<boolean> | undefined
  let timer: number | undefined
  let firstEdit = 0
  const listeners = new Set<() => void>()
  let reviewController: AbortController | undefined
  const cancelReview = () => {
    // The final request may already have reached Social. Withdraw the preview, never retry it here.
    if (value.review === 'submitting') update({ review: 'unknown' })
    if (!reviewController) return false
    reviewController.abort()
    if (value.review === 'waiting' || value.review === 'uploading') update({ review: 'paused' })
    return true
  }
  const update = (patch: Partial<PostDraft>) => {
    if (patch.text !== undefined || patch.images !== undefined) value = { ...value, transfer: undefined }
    value = { ...value, ...patch }
    listeners.forEach(notify => notify())
  }
  function cancelAutoSave() {
    if (timer !== undefined) window.clearTimeout(timer)
    timer = undefined; firstEdit = 0
  }
  const clear = () => { cancelReview(); cancelAutoSave(); update(emptyPostDraft(value.generation + 1)) }
  const allowed = (generation: number) => {
    if (!active || value.generation !== generation) return false
    try {
      if (accountId) return localStorage.getItem('xijie.private-drafts-erased.' + accountId) !== '1'
      if (session) {
        const current = loadUser()
        return !!current && accountOwner(current) === owner && (current.postDraftSession ?? 'preview') === session
      }
    } catch { return false }
    return true
  }
  function adopt(saved?: DevicePostRecord) {
    cancelAutoSave()
    update({ ...emptyPostDraft(value.generation + 1), ...(saved?.body ?? {}), saved, autoSave: saved?.autoSave === true, device: saved?.sending ? 'uncertain' : 'idle' })
  }
  async function refresh() {
    if (!active || !key || transaction || value.posting || value.reading) return
    if (!allowed(value.generation)) { update({ device: 'error' }); return }
    const turn = ++readId, generation = value.generation
    const initial = !value.saved && !value.text && !value.images.length && !value.missingPhotos.length
    if (initial) update({ device: 'loading' })
    try {
      const saved = await readDevicePost(key)
      if (turn !== readId || !active || generation !== value.generation || transaction || value.posting) return
      if (!allowed(generation)) { update({ device: 'error' }); return }
      if (saved?.revision === value.saved?.revision) {
        if (value.device === 'loading' || value.device === 'error') {
          update({ device: value.saved?.sending ? 'uncertain' : 'idle' })
          scheduleAutoSave()
        }
        return
      }
      if (value.device !== 'conflict' && (matchesSaved(value) || (!value.saved?.body && !value.text && !value.images.length && !value.missingPhotos.length && !value.reading))) adopt(saved)
      else update({ saved, device: 'conflict' })
    } catch { if (turn === readId && active && generation === value.generation) update({ device: 'error' }) }
  }
  function change(next: Omit<DevicePostRecord, 'revision'>): Promise<boolean> {
    if (!key || transaction || !active) return Promise.resolve(false)
    cancelAutoSave()
    if (!allowed(value.generation)) { update({ device: 'error' }); return Promise.resolve(false) }
    const generation = value.generation
    ++readId; update({ device: 'working' })
    transaction = writeDevicePost(key, value.saved?.revision, next, () => allowed(generation)).then(saved => {
      if (!active || generation !== value.generation) return false
      if (!allowed(generation)) { update({ device: 'error' }); return false }
      update({ saved, autoSave: saved.autoSave === true, device: 'idle' })
      return true
    }).catch(error => {
      if (active && value.generation === generation) {
        if (error instanceof DraftChanged) update({ saved: error.latest, device: 'conflict' })
        else update({ device: 'error' })
      }
      return false
    }).finally(() => { transaction = undefined; scheduleAutoSave() })
    return transaction
  }
  function save(autoSave = value.autoSave) {
    return change({ body: draftBody(value), autoSave, retry: value.saved?.retry, photoUpload: value.saved?.photoUpload })
  }
  function canAutoSave() {
    return active && value.autoSave && value.device === 'idle' && !value.posting && !value.reading && !value.saved?.sending && (!matchesSaved(value) || !value.saved?.autoSave)
  }
  async function flushAutoSave() {
    cancelAutoSave()
    const generation = value.generation
    while (active && generation === value.generation) {
      if (transaction) { if (!await transaction) return false; continue }
      if (value.autoSave && value.reading) {
        await new Promise<void>(resolve => {
          const ready = () => {
            if (active && generation === value.generation && value.reading) return
            listeners.delete(ready); resolve()
          }
          listeners.add(ready)
        })
        continue
      }
      if (!canAutoSave()) break
      if (!await save(true)) return false
    }
    return !unsavedWhilePaused(value)
  }
  function scheduleAutoSave() {
    if (!canAutoSave() || transaction) return
    if (timer !== undefined) window.clearTimeout(timer)
    const now = Date.now()
    firstEdit ||= now
    timer = window.setTimeout(() => { void flushAutoSave() }, Math.max(0, Math.min(550, 2500 - (now - firstEdit))))
  }
  async function published() {
    const generation = value.generation
    if (!value.saved?.body) { adopt(value.saved); return }
    if (value.review) update({ review: undefined })
    if (await change({})) { adopt(value.saved); return }
    if (!allowed(generation)) return
    if (value.device === 'conflict') { adopt(value.saved); return }
    // The post was acknowledged. A failed local deletion must never enable a second publication.
    update({ ...emptyPostDraft(generation + 1), saved: value.saved, device: 'cleanup' })
  }
  return {
    read: () => value, update: (patch: Partial<PostDraft>) => { update(patch); scheduleAutoSave() },
    clear, key, serviceAccount: !!accountId, refresh, adopt: () => adopt(value.saved),
    activate: () => { active = true; void Promise.resolve().then(refresh) },
    stop: () => { active = false; ++readId; clear() },
    save: () => save(), enableAutoSave: () => { update({ autoSave: true }); return save(true) }, flushAutoSave,
    disableAutoSave: () => {
      cancelAutoSave(); update({ autoSave: false })
      if (!value.saved?.body) { update({ device: 'idle' }); return Promise.resolve(true) }
      return save(false)
    },
    forget: () => { cancelAutoSave(); update({ autoSave: false }); return change({}) },
    releaseUnpublished: () => value.saved?.body && value.saved.sending ? change({ body: value.saved.body, autoSave: value.autoSave, retry: value.saved.retry, photoUpload: value.saved.photoUpload }) : undefined,
    // Reviewed photos cannot reach Social until retryJournal.remember marks this exact post as sending.
    beforePosting: (deferSubmission = false) => value.saved?.body ? change({ body: value.autoSave ? draftBody(value) : value.saved.body, autoSave: value.autoSave, ...(!deferSubmission || value.saved.sending ? { sending: true } : {}), retry: value.saved.retry, photoUpload: value.saved.photoUpload }) : undefined,
    cancelReview,
    beginReview(before: PostDraft, onPreview: () => void) {
      if (!accountId || !before.images.length) return
      const controller = new AbortController()
      reviewController = controller
      let background = false, waited = false, submitted = false
      const preview = () => {
        if (background) return
        background = true
        onPreview()
      }
      const review: PostReview = {
        signal: controller.signal,
        current: () => allowed(before.generation) && value.posting && value.device !== 'conflict'
          && value.text === before.text && value.images === before.images && !value.missingPhotos.length,
        processing: index => {
          if (!background && !submitted && review.current() && !controller.signal.aborted) update({ transfer: { index, state: 'processing' } })
        },
        uploading: index => {
          // Keep the editor open if we cannot scope a cross-page preview to a session.
          if (!session || submitted || controller.signal.aborted || !review.current()) return
          update({ review: 'uploading', transfer: { index, state: 'processing' } })
          preview()
        },
        interrupted: () => {
          if (submitted || !value.transfer || !review.current()) return false
          update({ review: background ? 'paused' : undefined, transfer: { index: value.transfer.index, state: 'interrupted' } })
          return true
        },
        pending: () => {
          if (submitted || controller.signal.aborted || !review.current()) return
          waited = true
          update({ review: 'waiting', transfer: undefined })
          preview()
        },
        rejected: index => {
          if (review.current() && !controller.signal.aborted) update({ rejectedPhoto: index })
        },
        submitting: () => {
          submitted = true
          reviewController = undefined
          update({ review: background ? 'submitting' : undefined, transfer: undefined })
        },
      }
      return {
        review,
        get background() { return background },
        get waited() { return waited },
        get submitted() { return submitted },
        finish() {
          if (reviewController === controller) reviewController = undefined
          if (value.generation === before.generation && value.transfer?.state === 'processing') {
            update({ transfer: controller.signal.aborted ? { state: 'paused', index: value.transfer.index } : undefined })
          }
          if ((background || submitted) && value.generation === before.generation) update({ review: submitted ? 'unknown' : 'paused' })
        },
      }
    },
    retryJournal(generation: number): PostRetryJournal | undefined {
      if (!value.saved?.body || !value.posting || !allowed(generation)) return
      return {
        previous: value.saved.retry,
        photoUpload: value.saved.photoUpload,
        rememberUpload: photoUpload => {
          if (!value.posting || !value.saved?.body || !allowed(generation) || value.device === 'conflict') return Promise.resolve(false)
          return change({ body: value.saved.body, autoSave: value.autoSave, ...(value.saved.sending ? { sending: true } : {}), retry: value.saved.retry, photoUpload })
        },
        remember: intent => {
          if (!value.posting || !value.saved?.body || !allowed(generation) || value.device === 'conflict') return Promise.resolve(false)
          return change({ body: value.saved.body, autoSave: value.autoSave, sending: true, retry: intent })
        },
      }
    },
    published,
    subscribe: (notify: () => void) => { listeners.add(notify); return () => { listeners.delete(notify) } },
  }
}

// Keep private text and photo bytes in the active account's memory across its routes.
export function useMomentsPostDraft(owner: string, accountId?: string, session?: string) {
  const draft = useMemo(() => createPostDraft(owner, session, accountId), [owner, accountId, session])
  useEffect(() => {
    const retired = typeof BroadcastChannel === 'function' && session ? new BroadcastChannel('xijie-post-draft-session') : undefined
    if (retired) retired.onmessage = event => {
      if (event.data?.owner === owner && (event.data.session === undefined || event.data.session === session)) draft.stop()
    }
    const erased = (event: Event) => {
      if (accountId && (event as CustomEvent<{ accountId?: string }>).detail?.accountId === accountId) draft.stop()
    }
    const switched = (event: StorageEvent) => {
      if (!accountId && event.key === USER_STORE && event.oldValue !== event.newValue) {
        const user = loadUser()
        if (!user || accountOwner(user) !== owner || (user.postDraftSession ?? 'preview') !== session) draft.stop()
      }
    }
    draft.activate()
    const flushOnHide = () => { if (document.visibilityState === 'hidden') void draft.flushAutoSave() }
    let guardingClose = false
    const beforeUnload = (event: BeforeUnloadEvent) => {
      void draft.flushAutoSave()
      event.preventDefault()
      event.returnValue = ''
    }
    const updateGuard = () => {
      const value = draft.read()
      const hasDraft = !!(value.text || value.images.length || value.missingPhotos.length || value.saved?.body)
      const needed = value.device !== 'cleanup' && (value.reading || (hasDraft && !matchesSaved(value)))
      if (needed === guardingClose) return
      guardingClose = needed
      if (needed) window.addEventListener('beforeunload', beforeUnload)
      else window.removeEventListener('beforeunload', beforeUnload)
    }
    const unsubscribeGuard = draft.subscribe(updateGuard)
    updateGuard()
    window.addEventListener('storage', switched)
    window.addEventListener('focus', draft.refresh)
    window.addEventListener('pagehide', draft.flushAutoSave)
    window.addEventListener('pagehide', draft.cancelReview)
    window.addEventListener('xijie:consents-changed', draft.cancelReview)
    window.addEventListener('xijie:governance-change', draft.cancelReview)
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', flushOnHide)
    window.addEventListener('xijie:private-drafts-erased', erased)
    return () => {
      unsubscribeGuard(); window.removeEventListener('beforeunload', beforeUnload)
      retired?.close()
      window.removeEventListener('storage', switched); window.removeEventListener('focus', draft.refresh)
      window.removeEventListener('pagehide', draft.flushAutoSave)
      window.removeEventListener('pagehide', draft.cancelReview)
      window.removeEventListener('xijie:consents-changed', draft.cancelReview)
      window.removeEventListener('xijie:governance-change', draft.cancelReview)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', flushOnHide)
      window.removeEventListener('xijie:private-drafts-erased', erased); draft.stop()
    }
  }, [draft, accountId, owner, session])
  return draft
}

type EchoOpening = { service: MemoryService; postId: string; personId: string; memoryId: string; version: number; excerpt: string }

function echoSource(post: Post, person?: Person) {
  if (post.kind !== 'echo' || !post.serverId || !post.quote || !post.sourceMemoryId || !post.sourceMemoryVersion ||
    !person?.serverId || person.id !== post.author || person.serverId !== post.personServerId ||
    (person.memoryReadState && person.memoryReadState !== 'ready')) return
  return person.memories.find(memory => memory.personServerId === person.serverId &&
    memory.serverId === post.sourceMemoryId && memory.serverVersion === post.sourceMemoryVersion &&
    memory.body.startsWith(post.quote!))
}

export function Moments({ user, people, posts, positions, postDraft, photoPermission, memoryService, readIssue, readStatus = 'ready', echoStatus = readStatus, onRetryRead, filter, giftOwner, focusGiftId, onGift, onReceivedGift, onMySpace, onBack, onPost, onRemove, readPhoto, onLike, onComment, onProfile, onWorld }: {
  user: User; people: Person[]; posts: Post[]; positions: ReturnType<typeof useMomentPositions>; filter?: number | 'me'
  memoryService?: MemoryService
  photoPermission?: { sessionId: string; onUnauthorized: () => void }
  postDraft: ReturnType<typeof createPostDraft>; readIssue?: FeedReadIssue; readStatus?: FeedReadStatus; echoStatus?: FeedReadStatus; onRetryRead?: () => void
  onBack?: () => void; onPost?: (text: string, images: string[], journal?: PostRetryJournal, review?: PostReview, feedback?: (message: string) => void) => void | boolean | PreviewSaveFailure | Promise<boolean>; onLike: (postId: number) => void | boolean | Promise<boolean>
  onRemove?: (postId: number, expectedVersion?: number) => Promise<boolean>; readPhoto?: ReadPrivatePhoto
  onComment: (postId: number, text: string, to?: Author, replyToCommentId?: string, feedback?: (message: string) => void) => void | boolean | Promise<boolean>; onProfile: (id: number) => void; onWorld: (w: WorldId) => void
  giftOwner?: string; focusGiftId?: string; onGift?: (personId: number, options?: GiftOpenOptions) => void
  onReceivedGift?: (id: string) => void; onMySpace?: (trigger: HTMLButtonElement) => void
}) {
  const { t, lang } = useI18n()
  const [unavailableText, setUnavailableText] = useState('')
  useEffect(() => {
    if (!unavailableText) return
    const timer = window.setTimeout(() => setUnavailableText(''), 2500)
    return () => clearTimeout(timer)
  }, [unavailableText])
  const night = useContext(NightCtx)
  const [scrolled, setScrolled] = useState(false)
  const [compose, setCompose] = useState(false)
  const [photoRequest, setPhotoRequest] = useState<PostDraft>()
  useBrowserBackStep(compose)
  const postState = useSyncExternalStore(postDraft.subscribe, postDraft.read)
  const { text: composeText, images: composeImgs, reading: readingPhotos, posting, missingPhotos } = postState
  const [pending, setPending] = useState<'post' | 'comment' | 'remove' | null>(null)
  const operation = useRef<'post' | 'comment' | 'remove' | null>(null)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const [menu, setMenu] = useState<number | null>(null)
  const [commenting, setCommenting] = useState<Commenting | null>(null)
  const [commentIssue, setCommentIssue] = useState('')
  const [postIssue, setPostIssue] = useState('')
  useEffect(() => { setCommentIssue('') }, [commenting])
  useEffect(() => { setPostIssue('') }, [postState.generation, composeText, composeImgs])
  const [removing, setRemoving] = useState<Post | null>(null)
  const [viewing, setViewing] = useState<{ postId: number; index: number } | null>(null)
  const draftKey = commenting ? commentDraftKey(commenting) : null
  const commentDraft = useCommentDraft(draftKey ?? '')
  const draft = commentDraft.value?.text ?? ''
  const scRef = useRef<HTMLDivElement>(null)
  const nativeBackRoot = useRef<HTMLDivElement>(null)
  useNativeBack(() => {
    if (operation.current) return true
    if (commenting) setCommenting(null)
    else if (menu != null) setMenu(null)
    else return false
    return true
  }, commenting != null || menu != null, 30, nativeBackRoot)
  const isFeed = filter == null
  const self = filter === 'me'
  const zh = isZh(lang)
  const reviewAccess = useFeatureRequest(photoPermission?.sessionId)
  const blocked = !!readIssue || echoStatus !== 'ready' && postDraft.serviceAccount
  const subject = isFeed ? zh ? '动态' : 'Moments' : self ? zh ? '我的空间' : 'My space' : zh ? 'TA 的空间' : 'Their space'
  const reason = readIssue === 'permission' ? zh ? '查看和发表私人动态前，需要确认文字保存范围。' : 'Review text storage to read or share private posts.'
    : readIssue === 'reauth' ? zh ? '正在核实登录状态。' : 'Checking your sign-in.'
    : readIssue === 'restricted' ? zh ? '当前账号暂时无法访问动态。' : 'Posts aren’t available for this account.'
    : readIssue === 'limited' ? zh ? '服务繁忙，稍后自动更新。' : 'The service is busy. We’ll check again shortly.'
    : readIssue === 'unavailable' ? zh ? '暂时无法读取完整动态。' : 'The full timeline is unavailable.'
    : readIssue === 'network' ? zh ? '暂时连不上，连接恢复后将自动更新。' : 'Posts will update when the connection returns.'
    : readStatus === 'loading' ? zh ? '正在读取动态…' : 'Loading posts…'
    : echoStatus === 'ready' ? zh ? '部分回响暂时无法读取。' : 'Some echoes could not be loaded.'
    : zh ? '暂时无法读取动态。' : 'Posts are unavailable.'
  const status = <div className="break-words text-sm leading-relaxed text-ink-soft">
    <p role="status">{subject} · {reason}</p>
    {blocked && typeof filter !== 'number' && <p>{zh ? '可先写草稿。恢复后由你点发表。' : 'You can draft here. Choose Publish yourself when ready.'}</p>}
    {readIssue === 'permission' ? <button type="button" className="min-h-12 px-2 font-medium text-sky-deep"
      onClick={() => void reviewAccess('postAccess', 'review')}>{zh ? '查看文字保存说明' : 'Review text storage'}</button>
      : !readIssue && readStatus === 'error' && onRetryRead && <button type="button" className="min-h-12 px-2 text-sky-deep" onClick={onRetryRead}>
        {zh ? '重新读取' : 'Try again'}</button>}
  </div>
  const resumeLabel = posting && postState.review ? (zh ? '查看进度' : 'View progress')
    : composeText.trim() || composeImgs.length || missingPhotos.length || readingPhotos ? (zh ? '继续编辑动态' : 'Resume draft')
    : blocked ? (zh ? '写草稿' : 'Draft') : undefined
  const byPerson = useMemo(() => new Map(people.map(person => [person.id, person])), [people])
  const owner = typeof filter === 'number' ? byPerson.get(filter) : undefined
  const list = useMemo(() => posts.filter(p => {
    if (!(filter == null || p.author === filter || typeof filter === 'number' && p.relatedPersonId === filter)) return false
    // The social cache reconciles in an effect. Never paint a withdrawn echo as a static quote in between.
    // A failure to load another person's memories must not close this person's verified source.
    if (p.kind === 'echo' && p.serverId) return !!memoryService && echoStatus === 'ready' &&
      typeof p.author === 'number' && !!echoSource(p, byPerson.get(p.author))
    return true
  }).sort((a, b) => b.at - a.at), [posts, filter, memoryService, echoStatus, byPerson])
  const newPosts = useMomentPosition(scRef, positions, filter ?? 'feed', list, readStatus, readIssue)
  const viewed = viewing ? list.find(post => post.id === viewing.postId) : undefined
  const photoCount = viewed?.media?.length || viewed?.images.length || 0
  const galleryOpen = !!viewing && viewing.index < photoCount
  useStatusTone(night || galleryOpen ? 'light' : 'dark')
  useEffect(() => { if (viewing && !galleryOpen) setViewing(null) }, [viewing, galleryOpen])
  // Keep only the reference. The post, owner and exact edition must all remain visible.
  const [reading, setReading] = useState<EchoOpening>()
  const echo = reading && reading.service === memoryService && echoStatus === 'ready' ? list.find(post =>
    post.serverId === reading.postId && post.personServerId === reading.personId && post.quote === reading.excerpt &&
    post.sourceMemoryId === reading.memoryId && post.sourceMemoryVersion === reading.version) : undefined
  const author = typeof echo?.author === 'number' ? byPerson.get(echo.author) : undefined
  const source = echo && echoSource(echo, author)
  useBrowserBackStep(!!source)
  useEffect(() => { if (reading && !source) setReading(undefined) }, [reading, source])
  // A permission refresh can replace the entire article while its source is open.
  // Restore focus only to a currently rendered control. Never retain the quoted text here.
  const returnTo = useRef<{ id: number; photo?: number; deadline: number } | null>(null)
  useLayoutEffect(() => {
    const target = returnTo.current, sc = scRef.current
    if (!target || !sc || source || galleryOpen || sc.closest('[inert], [hidden]')) return
    const heading = sc.querySelector<HTMLElement>('h1, .moments-identity')
    if (document.activeElement !== document.body && document.activeElement !== heading && !sc.contains(document.activeElement)) return
    const row = sc.querySelector<HTMLElement>('[data-moment="' + target.id + '"]')
    const control = target.photo == null ? row?.querySelector<HTMLElement>('button.moments-quote')
      : row?.querySelectorAll<HTMLElement>('.moments-grid button, button.moments-post-photo, .moments-post-photo button')[target.photo]
    if (control || !heading || readIssue || Date.now() > target.deadline) returnTo.current = null
    if (document.activeElement === document.body || document.activeElement === heading) (control ?? heading)?.focus({ preventScroll: true })
  }, [source, galleryOpen, list, readStatus, readIssue])
  const openMenu = (id: number | null) => setMenu(id)
  useLayoutEffect(() => {
    const sc = scRef.current, box = sc?.querySelector<HTMLElement>('.moments-post-menu')
    if (!sc || !box) return
    const adjust = () => {
      const bounds = sc.getBoundingClientRect(), rect = box.getBoundingClientRect()
      const ratio = bounds.height / sc.offsetHeight || 1
      const top = sc.querySelector('header')?.getBoundingClientRect().bottom ?? bounds.top + 78 * ratio
      const bottom = bounds.bottom - (isFeed ? 106 : 8) * ratio
      if (rect.bottom > bottom) sc.scrollTop += (rect.bottom - bottom + 6) / ratio
      else if (rect.top < top) sc.scrollTop -= (top - rect.top + 6) / ratio
    }
    adjust()
    const observer = new ResizeObserver(adjust)
    observer.observe(box)
    return () => observer.disconnect()
  }, [menu, isFeed])

  const nameOf = (a: Author): string => (a === 'me' ? user.nick : typeof a === 'number' ? byPerson.get(a)?.name ?? '' : t(`world.${a.slice(6)}`))
  const ago = (ts: number) => {
    const d = Date.now() - ts
    if (d < 60e3) return t('ago.now')
    if (d < 3600e3) return t('ago.min', { n: Math.floor(d / 60e3) })
    if (d < 86400e3) return t('ago.hour', { n: Math.floor(d / 3600e3) })
    if (d < 172800e3) return t('ago.yesterday')
    return t('ago.day', { n: Math.floor(d / 86400e3) })
  }
  const sendComment = async () => {
    const tx = draft.trim(); if (!tx || !commenting || !draftKey || !posts.some((p) => p.id === commenting.postId)) return
    if (operation.current) return
    operation.current = 'comment'; setPending('comment'); setCommentIssue('')
    try {
      if (await onComment(commenting.postId, tx, commenting.to, commenting.replyToCommentId, message => { if (mounted.current) setCommentIssue(message) }) === false) return
      commentDraft.complete()
      if (!mounted.current) return
      setCommenting(null); haptic(6)
    } catch { if (mounted.current) setCommentIssue(zh ? '评论还未确认，内容已保留。' : 'Comment unconfirmed. Your text is here.') }
    finally { operation.current = null; if (mounted.current) setPending(null) }
  }
  const addPhotos = async (files: FileList | null, replaceSlot?: number) => {
    const before = postDraft.read()
    if (!files?.length || before.reading || before.posting) return
    const slots = selectedSlots(before)
    if (replaceSlot !== undefined && !before.missingPhotos.some(item => item.slot === replaceSlot)) return
    const selected = Array.from(files).slice(0, replaceSlot === undefined ? maxPostPhotos - slots.length : 1)
    postDraft.update({ reading: selected.length > 0, overLimit: files.length - selected.length })
    if (!selected.length) return
    for (const [index, file] of selected.entries()) {
      if (postDraft.read().generation !== before.generation) return
      const slot = replaceSlot ?? slots.length
      try { slots[slot] = { image: await socialPhotoDataUrl(file) } }
      catch { slots[slot] = { name: file.name } }
      if (postDraft.read().generation !== before.generation) return
      postDraft.update({ ...photoSelection(slots), reading: index < selected.length - 1, publishFailure: undefined })
    }
  }
  const removePhoto = (index: number) => {
    const current = postDraft.read()
    if (current.posting || current.reading) return
    const slots = selectedSlots(current)
    slots.splice(index, 1)
    const rejected = current.rejectedPhoto
    postDraft.update({ ...photoSelection(slots), overLimit: 0, publishFailure: undefined,
      rejectedPhoto: rejected === undefined || rejected === index ? undefined : rejected > index ? rejected - 1 : rejected })
  }
  const publishPost = async () => {
    if (blocked) return
    const before = postDraft.read()
    const text = before.text.trim()
    if (operation.current || before.reading || before.posting || before.rejectedPhoto !== undefined || before.missingPhotos.length || ['working', 'loading', 'uncertain', 'conflict', 'cleanup'].includes(before.device) || [...text].length > maxPostLength || (!text && !before.images.length)) return
    if (!onPost) {
      setPostIssue(zh ? '暂时无法发表，内容已保留，请稍后再试。' : 'Posting is unavailable right now. Your draft is kept; please try again later.')
      return
    }
    operation.current = 'post'; setPending('post')
    postDraft.update({ posting: true, publishFailure: undefined, review: undefined, transfer: undefined })
    const attempt = postDraft.beginReview(before, () => {
      operation.current = null
      if (mounted.current) {
        setPending(null); setCompose(false)
        scRef.current?.scrollTo({ top: 0 })
      }
    })
    if (attempt && photoPermission && !before.saved?.sending) {
      attempt.review.permissionRequired = () => {
        if (mounted.current && !attempt.submitted && attempt.review.current()) setPhotoRequest(before)
      }
    }
    try {
      const protecting = postDraft.beforePosting(!!attempt)
      if (protecting && !await protecting) return
      if (postDraft.read().generation !== before.generation) return
      const journal = postDraft.retryJournal(before.generation)
      if (before.saved?.body && !journal) return
      setPostIssue('')
      const accepted = await onPost(text, before.images, journal, attempt?.review, message => {
        if (mounted.current && postDraft.read().generation === before.generation) setPostIssue(message)
      })
      if (postDraft.read().generation !== before.generation) return
      if (accepted === 'storage-full' || accepted === 'storage-unavailable') {
        postDraft.update({ publishFailure: accepted })
        await postDraft.releaseUnpublished()
        return
      }
      if (accepted === false) return
      await postDraft.published()
      if (!mounted.current) return
      if (!attempt?.background) scRef.current?.scrollTo({ top: 0 })
      if (postDraft.read().device !== 'cleanup') setCompose(false)
      haptic([8, 30, 8])
    } catch {
      if (postDraft.read().generation === before.generation) {
        if (mounted.current) setPostIssue(zh ? '还没能确认是否保存成功，内容已保留，请重试。' : 'We could not confirm whether it was saved. Your draft is kept; please retry.')
      }
    }
    finally {
      if (attempt) {
        if (!attempt.submitted && !before.saved?.sending && postDraft.read().generation === before.generation && postDraft.read().device === 'idle') await postDraft.releaseUnpublished()
        attempt.finish()
      }
      if (postDraft.read().generation === before.generation) {
        postDraft.update({ posting: false })
        // Restore a failed upload in place. A late review result must not interrupt another interaction.
        if (attempt?.background && !attempt.waited && !attempt.review.signal.aborted && mounted.current &&
          !scRef.current?.closest('[hidden], [inert]')) setCompose(true)
      }
      if (!attempt?.background) { operation.current = null; if (mounted.current) setPending(null) }
    }
  }
  const openComposer = () => {
    if (postDraft.read().posting && postDraft.read().review) { scRef.current?.scrollTo({top: 0}); return }
    if (postDraft.read().review === 'paused' && postDraft.read().rejectedPhoto === undefined) postDraft.update({ review: undefined })
    setMenu(null); setCompose(true)
  }
  const closeComposer = () => {
    if (operation.current) return
    const draft = postDraft.read()
    if (!draft.autoSave && draft.device !== 'working') { setCompose(false); return }
    void postDraft.flushAutoSave().then(ok => { if (ok && mounted.current) setCompose(false) })
  }
  const removePost = async () => {
    if (!removing || !onRemove || operation.current) return
    operation.current = 'remove'; setPending('remove')
    try { if (await onRemove(removing.id, removing.serverVersion) && mounted.current) { setRemoving(null); haptic(6) } }
    catch { if (mounted.current) setUnavailableText(zh ? '还没能确认是否删除成功，请重试。' : 'We could not confirm whether it was deleted. Please retry.') }
    finally { operation.current = null; if (mounted.current) setPending(null) }
  }
  const modal = compose || !!commenting || !!removing || galleryOpen || !!source
  const showStatus = (isFeed || self) && !compose && !!postState.review
  const uploading = postState.review === 'uploading' ? postState.transfer : undefined
  const showPreview = showStatus && posting && postState.rejectedPhoto === undefined && (!!uploading || postState.review === 'waiting' || postState.review === 'submitting')
  const photoChoice = photoRequest && photoPermission && photoRequest.generation === postState.generation
    && photoRequest.images === postState.images && photoRequest.text === postState.text && !posting
  function resumePost(textOnly: boolean) {
    const draft = postDraft.read()
    if (!mounted.current || operation.current || !photoRequest || draft.posting || draft.reading
      || draft.generation !== photoRequest.generation || draft.images !== photoRequest.images || draft.text !== photoRequest.text
      || draft.saved?.sending || ['working', 'loading', 'uncertain', 'conflict', 'cleanup'].includes(draft.device)) return
    setPhotoRequest(undefined)
    if (textOnly) postDraft.update({ images: [], overLimit: 0 })
    void publishPost()
  }

  return (
    <div ref={nativeBackRoot} className="absolute inset-0 overflow-hidden bg-canvas">
      <div ref={scRef} inert={modal} onScroll={isFeed ? undefined : (e) => setScrolled(e.currentTarget.scrollTop > 230)} onClick={() => menu != null && setMenu(null)} onKeyDown={e => { if (e.key === 'Escape') setMenu(null) }} className="moments-scroll absolute inset-x-0 top-0 bottom-[var(--app-safe-bottom)] overflow-y-auto scroll-quiet">
        {isFeed ? <header className="moments-feed-header">
          <h1 tabIndex={-1}>{t('nav.space')}</h1>
          {newPosts && <button type="button" className="moments-new" onClick={() => scRef.current?.scrollTo({ top: 0 })}>{zh ? '↑ 新动态' : '↑ New posts'}</button>}
          <div className="moments-feed-actions">
            {onMySpace && <button className="moments-feed-own" onClick={event => onMySpace(event.currentTarget)}>{zh ? '我的空间' : 'My space'}</button>}
            <button className="moments-feed-publish btn-dark" onClick={openComposer} aria-label={resumeLabel ?? t('moments.post')}>
              <I.Camera aria-hidden /><span>{resumeLabel ?? (zh ? t('moments.post') : t('moments.post.publish'))}</span>
            </button>
          </div>
        </header> : <>
          <div className="moments-cover relative h-[318px] overflow-hidden">
            {owner ? <WorldScene world={owner.world} className="moments-world-art" /> : <DeepField variant="swirl" dim={0.22} className="moments-cosmos" />}
            {owner && giftOwner && onGift && <PersonalGiftScene owner={giftOwner} person={owner} focusReceiptId={focusGiftId}
              onOpen={(receiptId) => onGift(owner.id, { tab: 'receipts', receiptId })} />}
            {!owner && (
              <div className="moments-cover-title absolute left-5 right-auto max-w-[calc(100%-40px)] top-[calc(var(--app-status-height)+60px)] rounded-2xl px-4 py-3">
                <h1 className="font-serif text-[32px] leading-none tracking-[0.16em]">{self ? (zh ? '我的空间' : 'My space') : t('nav.space')}</h1>
                <div className="mt-2 font-mono text-[9.5px] tracking-[0.2em] text-ink-soft">{self ? 'PERSONAL SPACE' : `MOMENTS · ${t('moments.micro')}`}</div>
              </div>
            )}
          </div>
          <div tabIndex={-1} className="moments-identity pointer-events-none relative -mt-[48px] px-5 flex items-end justify-end gap-3" data-world={owner?.world}>
            <span className="mb-[54px] min-w-0 truncate rounded-full bg-paper px-3 py-0.5 font-serif text-[21px] text-ink">{owner ? owner.name : user.nick}</span>
            {owner ? <Lens world={owner.world} avatar={owner.avatar} name={owner.name} size={76} dark={night} glow /> : <MeAvatar nick={user.nick} size={76} />}
          </div>
        </>}

        <div className={isFeed ? 'pb-[140px]' : 'mt-2 pb-[140px]'}>
          {showStatus && <div className="mx-5 my-2 rounded-2xl bg-sky-tint px-4 py-2 text-sm text-ink">
            <div className="flex items-center gap-3">
              <div className="min-w-0 flex-1">
                {showPreview && <p className="text-[13px] font-semibold text-sky-deep">{zh ? '待发表 · 本机预览' : 'Local preview'}</p>}
                <p role="status">{postState.rejectedPhoto !== undefined
                  ? zh ? `第 ${postState.rejectedPhoto + 1} 张照片未通过审核，草稿已保留。` : `Photo ${postState.rejectedPhoto + 1} was not approved. Your draft is kept.`
                  : uploading ? zh ? `正在上传照片 ${uploading.index + 1} / ${composeImgs.length}` : `Uploading photo ${uploading.index + 1} of ${composeImgs.length}`
                  : postState.review === 'waiting' ? zh ? '配图审核中，通过后会自动发表。' : 'Photos in review. Your post will publish once approved.'
                  : postState.review === 'submitting' ? zh ? '正在发表动态…' : 'Publishing your post…'
                  : postState.review === 'unknown' ? zh ? '发表结果待确认，请先查看动态。' : 'Check your posts before retrying.'
                  : zh ? '发表已暂停，草稿已保留。' : 'Posting paused. Your draft is kept.'}</p>
              </div>
              {uploading || postState.review === 'waiting'
                ? <button className="min-h-11 min-w-11 shrink-0 text-sky-deep" onClick={() => { if (postDraft.cancelReview()) setCompose(true) }}>
                    {uploading ? zh ? '暂停' : 'Pause' : zh ? '取消并编辑' : 'Cancel and edit'}
                  </button>
                : !posting && <button className="min-h-11 shrink-0 text-sky-deep" onClick={openComposer}>{zh ? '查看草稿' : 'View draft'}</button>}
            </div>
            {showPreview && <LocalPostPreview text={composeText} images={composeImgs} zh={zh} />}
          </div>}
          {!owner && !compose && postState.device === 'error' && !composeText && !composeImgs.length && !missingPhotos.length && <div className="mx-5 py-3 text-[14px] text-ink-soft">
            <p role="status">{zh ? '暂时无法确认本机是否有已保存的草稿。' : 'Saved drafts on this device could not be checked.'}</p>
            <button className="min-h-11 text-sky-deep" onClick={() => { void postDraft.refresh() }}>{zh ? '重试读取本机草稿' : 'Retry loading device draft'}</button>
          </div>}
          {self && giftOwner && onReceivedGift && <ReceivedGiftsShelf owner={giftOwner} onOpen={onReceivedGift}/>}
          {!list.length && !showStatus && (readStatus !== 'ready' || blocked
            ? <div className="px-10 py-12 text-center text-sm text-ink-soft">{status}</div>
            : owner ? <p className="px-10 py-12 text-center text-sm text-muted">{t('moments.ofEmpty')}</p>
            : <div className={'moments-empty flex justify-center px-8 ' + (isFeed ? 'min-h-[48vh]' : 'py-8')}>
              <button type="button" onClick={openComposer} className="group my-auto flex min-h-11 flex-col items-center gap-3 rounded-2xl p-3 text-center text-[16px] leading-relaxed text-sky-deep active:bg-sky-tint">
                <I.Camera aria-hidden className="h-7 w-7" weight="duotone" />
                {resumeLabel ?? (zh ? '写下今天想记住的事' : 'Share a moment you want to remember')}
              </button>
            </div>)}
          {list.map((p) => (
            <PostItem key={p.id} p={p} person={typeof p.author === 'number' ? byPerson.get(p.author) : undefined} user={user} nameOf={nameOf} ago={ago} zh={zh} menuOpen={menu === p.id}
              onReadEcho={memoryService && p.kind === 'echo' && p.serverId ? () => {
                if (!p.serverId || !p.personServerId || !p.sourceMemoryId || !p.sourceMemoryVersion || !p.quote) return
                setMenu(null)
                returnTo.current = { id: p.id, deadline: Date.now() + 5000 }
                setReading({ service: memoryService, postId: p.serverId, personId: p.personServerId,
                  memoryId: p.sourceMemoryId, version: p.sourceMemoryVersion, excerpt: p.quote })
              } : undefined}
              readPhoto={readPhoto} onPhoto={(index) => { setMenu(null); returnTo.current = { id: p.id, photo: index, deadline: Date.now() + 5000 }; setViewing({ postId: p.id, index }) }} onRemove={onRemove && p.author === 'me' && p.kind === 'mine' ? () => { setMenu(null); setRemoving(p) } : undefined}
              onMenu={openMenu} onLike={() => onLike(p.id)} onComment={(to, replyToCommentId, toName, localReplyId) => setCommenting({ postId: p.id, serverId: p.serverId, to, replyToCommentId, localReplyId, toName: toName ?? (to != null ? nameOf(to) : undefined) })}
              onProfile={onProfile} onWorld={onWorld} />
          ))}
          {list.length > 0 && readStatus === 'error' && <div className="px-5 py-3">{status}</div>}
        </div>
      </div>

      {isFeed && <div aria-hidden className="moments-nav-shade pointer-events-none absolute inset-x-0 bottom-0 z-10 h-[calc(var(--app-safe-bottom)+104px)]" />}

      {!isFeed && <div inert={modal} className={`absolute inset-x-0 top-0 z-20 pt-[var(--app-status-height)] pb-2 px-4 flex items-center justify-between transition-colors duration-300 ${scrolled ? 'bg-canvas' : ''}`}>
        <div className="absolute inset-x-0 top-0 h-[var(--app-status-height)] bg-canvas pointer-events-none" aria-hidden />
        {onBack
          ? <button autoFocus={self} onClick={onBack} aria-label={t('common.back')} className="h-12 w-12 shrink-0 flex items-center justify-center rounded-full bg-paper text-ink active:bg-cloud"><I.Back className="h-5 w-5" /></button>
          : <span className="w-11 shrink-0" />}
        <span className={`min-w-0 truncate px-2 font-serif text-[18px] text-ink transition-opacity duration-300 ${scrolled ? 'opacity-100' : 'opacity-0'}`} aria-hidden={!scrolled}>{owner ? t('moments.of', { name: owner.name }) : self ? (zh ? '我的空间' : 'My space') : t('nav.space')}</span>
        {!owner
          ? <button onClick={openComposer} aria-label={resumeLabel ?? t('moments.post')} className={`h-11 shrink-0 flex items-center justify-center rounded-full bg-paper text-ink active:bg-cloud ${resumeLabel ? 'gap-1.5 px-3 text-[13px] font-semibold' : 'w-11'}`}><I.Camera aria-hidden className="h-[22px] w-[22px]" weight="fill" />{resumeLabel && <span>{resumeLabel}</span>}</button>
          : <span className="w-11 shrink-0" />}
      </div>}

      {commenting && (
        <div className="absolute inset-0 z-[90]">
          {/* 与 Sheet 同一套遮罩与不透明底：盖住底部导航，不让图标透出来 */}
          <div className="moments-comment-scrim absolute inset-0 animate-fade" onClick={() => { if (!operation.current) setCommenting(null) }} />
          <div role="dialog" aria-modal="true" aria-label={t('moments.comment')} className="app-composer absolute inset-x-0 bottom-0 bg-canvas shadow-2xl rounded-t-[24px] px-3 pt-3 pb-[30px] animate-sheet"
            onKeyDown={e => {
              if (e.key === 'Escape' && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.stopPropagation(); if (!operation.current) setCommenting(null) }
            }}>
            {commentIssue && <p role="status" className="mb-1 px-2 text-sm text-ink">{commentIssue}</p>}
            <div className="flex items-center gap-2">
              <button disabled={!!pending} onClick={() => setCommenting(null)} aria-label={t('common.close')} className="h-12 w-12 shrink-0 grid place-items-center rounded-full bg-cloud text-ink active:bg-sky-tint"><I.X className="h-4 w-4" /></button>
              <input autoFocus disabled={!!pending} value={draft} onChange={(e) => {
                setCommentIssue('')
                const value = e.target.value.slice(0, 200)
                if (draftKey) commentDraft.change(value ? { text: value } : undefined)
              }} onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); void sendComment() }
              }}
                aria-label={commenting.toName ? t('moments.reply.ph', { name: commenting.toName }) : t('moments.comment.ph')}
                placeholder={commenting.toName ? t('moments.reply.ph', { name: commenting.toName }) : t('moments.comment.ph')}
                className="min-w-0 flex-1 h-11 rounded-full bg-paper ring-1 ring-line px-4 text-[15.5px] text-ink outline-none placeholder:text-muted focus:ring-sky/40" />
              <button onClick={() => { void sendComment() }} disabled={!!pending || !draft.trim()} aria-busy={pending === 'comment'} className="h-11 shrink-0 px-5 rounded-full btn-dark text-[15px] font-medium active:scale-95 transition-transform disabled:opacity-60">{t('talk.send')}</button>
            </div>
          </div>
        </div>
      )}
      {compose && photoChoice && photoPermission ? <Sheet title={zh ? '保存私人动态配图' : 'Save private post photos'} onClose={() => setPhotoRequest(undefined)}>
        <PrivacyStatement key={photoPermission.sessionId} scope="postPhotos" {...photoPermission} onAgreed={() => resumePost(false)}
          onTextOnly={composeText.trim() ? () => resumePost(true) : undefined} />
        <button type="button" className="mt-1 min-h-11 w-full text-sm text-sky-deep" onClick={() => setPhotoRequest(undefined)}>{zh ? '返回编辑' : 'Back to editing'}</button>
      </Sheet> : compose && <Composer postIssue={postIssue} blockedNotice={blocked ? status : undefined} text={composeText} imgs={composeImgs} pending={posting} readingPhotos={readingPhotos} postDraft={postDraft} postState={postState}
        onText={text => { if (!postDraft.read().posting) postDraft.update({ text }) }}
        onRemovePhoto={removePhoto}
        onAddPhotos={addPhotos} onClose={closeComposer} onCloseWithoutSaving={() => setCompose(false)} onPost={() => { void publishPost() }} />}
      {removing && <Sheet title={zh ? '删除这条动态？' : 'Delete this post?'} onClose={() => { if (!operation.current) setRemoving(null) }}
        footer={<div className="flex gap-2.5"><button disabled={pending === 'remove'} onClick={() => setRemoving(null)} className="flex-1 rounded-full ring-1 ring-line py-3 text-[16px] text-ink disabled:opacity-50">{t('del.cancel')}</button><button disabled={pending === 'remove'} aria-busy={pending === 'remove'} onClick={() => { void removePost() }} className="rounded-full bg-coral text-white px-7 py-3 text-[15px] font-semibold disabled:opacity-50">{t('del.confirm')}</button></div>}>
        <p className="text-[14px] leading-relaxed text-ink-soft">{zh ? '动态、配图及其下的评论会一起删除。' : 'This post, its photos and comments will be removed.'}</p>
      </Sheet>}
      {viewed && viewing && galleryOpen && <MomentGallery post={viewed} index={viewing.index} count={photoCount} zh={zh}
        read={readPhoto} close={() => setViewing(null)} select={index => setViewing({ ...viewing, index })} />}
      {reading && echo && author && source && <MemoryReader memory={source} personName={echo.authorName ?? author.name}
        personId={reading.personId} service={reading.service} echoExcerpt={reading.excerpt} onClose={() => setReading(undefined)} />}
      {unavailableText && <Toast text={unavailableText} dark={night} />}
    </div>
  )
}

/* ------------------------------- 一条动态 ------------------------------- */
function PostItem({ p, person, user, nameOf, ago, zh, menuOpen, onMenu, onLike, onComment, onProfile, onWorld, readPhoto, onPhoto, onRemove, onReadEcho }: {
  p: Post; person?: Person; user: User; nameOf: (a: Author) => string; ago: (ts: number) => string; zh: boolean; menuOpen: boolean
  onMenu: (id: number | null, anchor?: HTMLElement) => void; onLike: () => void | boolean | Promise<boolean>; onComment: (to?: Author, replyToCommentId?: string, toName?: string, localReplyId?: number) => void; onProfile: (id: number) => void; onWorld: (w: WorldId) => void
  readPhoto?: ReadPrivatePhoto; onPhoto: (index: number) => void; onRemove?: () => void
  onReadEcho?: () => void
}) {
  const { t } = useI18n()
  const night = useContext(NightCtx)
  const reports=useContentReports()
  const liking = useRef(false), mounted = useRef(true)
  const [likePending, setLikePending] = useState(false)
  const [failedReaction, setFailedReaction] = useState<boolean>()
  const liked = p.likes.includes('me')
  useEffect(() => {
    if (failedReaction === undefined) return
    if (failedReaction === liked) { setFailedReaction(undefined); return }
    const timer = window.setTimeout(() => setFailedReaction(undefined), 5500)
    return () => clearTimeout(timer)
  }, [failedReaction, liked])
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const like = async () => {
    if (liking.current) return
    liking.current = true; setLikePending(true); setFailedReaction(undefined)
    try {
      const success = await onLike()
      if (!mounted.current) return
      if (success === false) { onMenu(null); setFailedReaction(!liked) }
      else { onMenu(null); haptic(6) }
    }
    catch { if (mounted.current) { onMenu(null); setFailedReaction(!liked) } }
    finally { liking.current = false; if (mounted.current) setLikePending(false) }
  }
  const world = typeof p.author === 'string' && p.author.startsWith('world:') ? (p.author.slice(6) as WorldId) : undefined
  const historicalWorld = p.world ?? person?.world ?? world
  const code = historicalWorld ? WORLDS[historicalWorld].code : ''
  const label = p.kind === 'movement' ? zh ? '迁居记录' : 'Relocation record' : p.kind === 'echo' || p.kind === 'status' ? t('moments.label.echo') : p.kind === 'world' ? t('moments.label.world') : ''
  const openAuthor = person ? () => onProfile(person.id) : world ? () => onWorld(world) : undefined
  const authorName = p.authorName ?? nameOf(p.author)
  const sep = zh ? '，' : ', '
  return (
    <article data-moment={p.id} className="moments-post flex gap-3 px-5 py-4 border-b border-line/70">
      {openAuthor ? <button onClick={openAuthor} className="shrink-0 h-fit rounded-full active:scale-95 transition-transform" aria-label={authorName}>
        {person ? <Lens world={historicalWorld ?? person.world} avatar={person.avatar} name={authorName} size={46} dark={night} /> : world && <WorldBadge world={world} />}
      </button> : <MeAvatar nick={authorName || user.nick} size={46} />}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2">
          {openAuthor ? <button onClick={openAuthor} className="min-w-0 text-left [overflow-wrap:anywhere] text-[15.5px] font-semibold text-sky-deep">{authorName}</button>
            : <span className="min-w-0 [overflow-wrap:anywhere] text-[15.5px] font-semibold text-sky-deep">{authorName}</span>}
          {code && <span className="shrink-0 font-mono text-[9.5px] tracking-[0.16em] text-muted">{code}</span>}
        </div>
        {p.kind === 'status'
          ? <p className="mt-1 font-serif text-[18px] leading-relaxed text-ink whitespace-pre-wrap [overflow-wrap:anywhere]">“{p.text}”</p>
          : <p className="mt-1 text-[15.5px] leading-relaxed text-ink whitespace-pre-wrap [overflow-wrap:anywhere]">{p.text}</p>}
        {p.quote && (onReadEcho ?
          <button type="button" aria-haspopup="dialog"
            onClick={event => { event.currentTarget.focus({ preventScroll: true }); onReadEcho() }}
            className="moments-quote mt-2 block min-h-11 w-full px-3.5 py-2.5 text-left active:opacity-75 focus-visible:outline-2 focus-visible:outline-sky-deep">
            <span className="flex flex-wrap items-center justify-between gap-x-2 text-[12px] text-ink-soft">
              <span>{zh ? '珍藏摘录' : 'Saved excerpt'}</span>
              <span className="inline-flex items-center gap-1 font-medium text-sky-deep">{zh ? '查看出处' : 'View source'}<I.Chevron className="h-3.5 w-3.5" /></span>
            </span>
            <span className="mt-1 line-clamp-2 whitespace-pre-wrap font-serif text-[15.5px] leading-relaxed text-ink [overflow-wrap:anywhere]">{p.quote}</span>
          </button> :
          <div className="moments-quote mt-2 rounded-xl px-3.5 py-2.5">
            <div className="font-mono text-[9.5px] tracking-[0.18em]">{t('moments.memory')}</div>
            <p className="mt-1 font-serif text-[15.5px] leading-relaxed text-ink [overflow-wrap:anywhere]">{p.quote}</p>
          </div>
        )}
        {p.media?.length && readPhoto ? p.media.length === 1
          ? <PrivatePhoto postId={p.id} photo={p.media[0]} read={readPhoto} label={zh ? '查看第 1 张照片' : 'View photo 1'} onOpen={() => onPhoto(0)} className="moments-post-photo mt-2.5 w-full rounded-2xl ring-1 ring-black/5" />
          : <div className="moments-grid mt-2.5 grid grid-cols-3 gap-1.5" data-count={p.media.length}>{p.media.slice(0, 9).map((photo, i) => <PrivatePhoto key={photo.id} postId={p.id} photo={photo} read={readPhoto} label={zh ? `查看第 ${i + 1} 张照片` : `View photo ${i + 1}`} onOpen={() => onPhoto(i)} className="aspect-square w-full rounded-lg" />)}</div>
          : <>{p.images.length === 1 && <button onClick={() => onPhoto(0)} aria-label={zh ? '查看第 1 张照片' : 'View photo 1'} className="moments-post-photo mt-2.5 block w-full overflow-hidden rounded-2xl ring-1 ring-black/5"><img src={postPhotoSource(p, p.images[0], night)} alt="" className="h-full w-full object-cover" /></button>}
            {p.images.length > 1 && <div className="moments-grid mt-2.5 grid grid-cols-3 gap-1.5" data-count={p.images.length}>{p.images.slice(0, 9).map((s, i) => <button key={i} onClick={() => onPhoto(i)} aria-label={zh ? `查看第 ${i + 1} 张照片` : `View photo ${i + 1}`} className="aspect-square w-full overflow-hidden rounded-lg"><img src={postPhotoSource(p, s, night)} alt="" className="h-full w-full object-cover" /></button>)}</div>}</>}

        <div className="moments-meta mt-2 flex items-center gap-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-[12px] text-muted">{ago(p.at)}</span>
          {label && <span className="moments-origin inline-flex min-w-0 items-center gap-1 text-[11.5px] leading-snug text-sky-deep"><I.Spark className="h-3 w-3 shrink-0" /><span>{label}</span></span>}
          </div>
          <div className="relative shrink-0">
            {menuOpen && (
              <div className="moments-post-menu absolute right-12 top-1/2 z-10 -translate-y-1/2 items-stretch rounded-xl bg-paper text-ink ring-1 ring-line shadow-lg" onClick={(e) => e.stopPropagation()}>
                <button disabled={likePending} aria-busy={likePending} aria-pressed={liked} onClick={() => { void like() }} className="min-h-11 flex items-center gap-1.5 whitespace-nowrap px-3 text-[13.5px] active:bg-cloud disabled:opacity-60"><I.Heart className={`h-[17px] w-[17px] ${liked ? 'text-coral' : 'text-sky-deep'}`} weight={liked ? 'fill' : 'duotone'} />{liked ? t('moments.unlike') : t('moments.like')}</button>
                <span className="h-5 w-px bg-line" />
                <button onClick={() => { onComment(); onMenu(null) }} className="min-h-11 flex items-center gap-1.5 whitespace-nowrap px-3 text-[13.5px] active:bg-cloud"><I.Comment className="h-[17px] w-[17px]" />{t('moments.comment')}</button>
                {onRemove && <><span className="h-5 w-px bg-line" /><button onClick={onRemove} className="min-h-11 whitespace-nowrap px-3 text-[13.5px] text-coral active:bg-cloud">{t('talk.delete')}</button></>}
                {reports&&p.serverId&&<><span className="h-5 w-px bg-line"/><button onClick={()=>{onMenu(null);reports.open({subjectType:'post',subjectId:p.serverId!}, {at:p.at, text:p.text, photo:!!(p.images.length || p.media?.length)})}} className="min-h-11 whitespace-nowrap px-3 text-[13.5px] text-ink active:bg-cloud">{zh?'举报':'Report'}</button></>}
              </div>
            )}
            <button onClick={(e) => { e.stopPropagation(); onMenu(menuOpen ? null : p.id, e.currentTarget) }} aria-label={zh ? '动态操作' : 'Post actions'} aria-expanded={menuOpen} className="-my-1.5 h-11 w-11 rounded-lg text-sky-deep flex items-center justify-center active:scale-95 transition-transform"><span className="h-7 w-10 rounded-lg bg-cloud grid place-items-center"><I.More className="h-5 w-5" /></span></button>
          </div>
        </div>

        {failedReaction !== undefined && failedReaction !== liked && <div role="status" className="flex items-center justify-end gap-3 text-[13px] text-ink-soft">
          <span>{zh ? '点赞状态待确认' : 'Reaction unconfirmed'}</span>
          <button type="button" className="min-h-11 text-sky-deep" onClick={() => { void like() }}>{zh ? '重试' : 'Retry'}</button>
        </div>}
        {(p.likes.length > 0 || p.comments.length > 0) && (
          <div className="moments-reactions mt-2 overflow-hidden rounded-xl bg-paper text-[14px]">
            {p.likes.length > 0 && <div className="flex items-start gap-1.5 px-3 py-2"><I.Heart className="mt-[3px] h-[15px] w-[15px] shrink-0 text-coral" weight="fill" /><span className="min-w-0 text-sky-deep leading-relaxed [overflow-wrap:anywhere]">{p.likes.map(nameOf).join(sep)}</span></div>}
            {p.likes.length > 0 && p.comments.length > 0 && <div className="h-px bg-line/80" />}
            {p.comments.length > 0 && (
              <div className="space-y-1 px-3 py-2">
                {p.comments.map((c) => {
                  const CommentLine = c.author === 'me' ? 'p' : 'button'
                  return <div key={c.id} className="flex items-start gap-1">
                    <CommentLine onClick={c.author === 'me' ? undefined : () => onComment(c.author, c.serverId, c.authorName, c.id)} className="block min-w-0 flex-1 text-left leading-relaxed [overflow-wrap:anywhere]">
                      <span className="font-medium text-sky-deep">{c.authorName ?? nameOf(c.author)}</span>
                      {c.to != null && <><span className="text-ink-soft"> {t('moments.replyTo')} </span><span className="font-medium text-sky-deep">{c.toName ?? nameOf(c.to)}</span></>}
                      <span className="text-ink">{zh ? '：' : ': '}{c.text}</span>
                      {c.ai && <span className="ml-1.5 rounded px-1 align-[1px] font-mono text-[9px] tracking-[0.1em] text-sky-deep ring-1 ring-sky/40">AI</span>}
                    </CommentLine>
                    {reports && c.serverId && <button type="button" aria-label={zh ? '举报这条评论' : 'Report this comment'}
                      className="grid min-h-8 w-9 shrink-0 place-items-center rounded-full text-ink-soft hover:bg-cloud"
                      onClick={() => reports.open({ subjectType: 'comment', subjectId: c.serverId! }, {at:c.at, text:c.text})}><I.More className="h-4 w-4" /></button>}
                  </div>
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </article>
  )
}

/* ------------------------------- 发动态 ------------------------------- */
// Only the active draft owns these bytes. Published posts always load their authorized media.
function LocalPostPreview({ text, images, zh }: { text: string; images: string[]; zh: boolean }) {
  return (
    <div className="moments-local-preview pb-2">
      {text.trim() && <p className="mt-2 line-clamp-3 whitespace-pre-wrap text-[15.5px] leading-relaxed text-ink [overflow-wrap:anywhere]">{text.trim()}</p>}
      <div className="moments-grid mt-2 grid grid-cols-3 gap-1.5" data-count={images.length}>
        {images.map((image, i) => <img key={i} src={image} alt={zh ? `待发表的第 ${i + 1} 张配图` : `Pending photo ${i + 1}`}
          className="aspect-square w-full rounded-lg object-cover only:col-span-full only:aspect-[4/3] only:max-h-60" />)}
      </div>
    </div>
  )
}

function Composer({ postIssue, blockedNotice, text, imgs, pending, readingPhotos, postDraft, postState, onText, onRemovePhoto, onAddPhotos, onClose, onCloseWithoutSaving, onPost }: {
  postIssue?: string; blockedNotice?: React.ReactNode
  text: string; imgs: string[]; pending: boolean; readingPhotos: boolean
  postDraft: ReturnType<typeof createPostDraft>; postState: PostDraft
  onText: (text: string) => void; onRemovePhoto: (index: number) => void; onAddPhotos: (files: FileList | null, replaceSlot?: number) => Promise<void>
  onClose: () => void; onCloseWithoutSaving: () => void; onPost: () => void
}) {
  const { t, lang } = useI18n()
  const input = useRef<HTMLInputElement>(null)
  const replacementSlot = useRef<number | undefined>(undefined)
  function choosePhotos(slot?: number) {
    if (!input.current) return
    replacementSlot.current = slot
    input.current.multiple = slot === undefined
    input.current.click()
  }
  const slots = selectedSlots(postState)
  const excess = [...text.trim()].length - maxPostLength
  const zh = isZh(lang)
  const state = postState.device
  const persisted = !!postState.saved?.body
  const busy = pending || readingPhotos || state === 'working' || state === 'loading'
  const needsReview = ['conflict', 'uncertain', 'cleanup'].includes(state)
  const automatic = postState.autoSave
  const [options, setOptions] = useState(false)
  const transfer = postState.transfer
  const action = pending ? (zh ? '正在发布…' : 'Publishing…')
    : transfer?.state === 'paused' ? (zh ? '继续发表' : 'Resume posting')
    : transfer?.state === 'interrupted' ? (zh ? '重试发表' : 'Retry posting')
    : zh ? '发表到私人空间' : 'Post to my private space'
  const localNote = state === 'working' ? (zh ? '正在更新本机副本…' : 'Updating the device copy…')
    : state === 'conflict' ? (zh ? '另一页已更改本机草稿。请选择保留哪一版。' : 'Another tab changed the saved draft. Choose which version to keep.')
    : state === 'uncertain' ? (zh ? '上次发表结果待确认，请先查看空间，再决定是否继续。' : 'Check Moments to see if your post was published before trying again.')
    : state === 'cleanup' ? (zh ? '动态已发表，本机副本暂未移除。请重试移除。' : 'The post was published. Retry removing its device copy.')
    : state === 'error' ? (zh ? '本机草稿暂未确认，请保留此页并重试。' : 'The device copy could not be confirmed. Keep this page open and retry.')
    : automatic && postState.saved?.sending ? (zh ? '发表结果待核对，自动保存已暂停。' : 'Autosave is paused while the publication result is unconfirmed.')
    : automatic && readingPhotos ? (zh ? '照片读取完成后会自动保存。' : 'Photos will be autosaved once they finish loading.')
    : automatic ? (matchesSaved(postState) ? (zh ? '已自动保存到此设备。' : 'Autosaved on this device.') : (zh ? '正在等待自动保存…' : 'Waiting to autosave…'))
    : persisted ? (matchesSaved(postState) ? (zh ? '文字和照片已保存在此设备。' : 'Your text and photos are saved on this device.') : (zh ? '当前修改尚未保存到此设备。' : 'Your latest changes have not been saved on this device.'))
    : (zh ? '本次会话中已暂存' : 'Draft kept for this session')
  return (
    <Sheet tall onClose={onClose} title={t('moments.post')}
      footer={<>
        {postState.review === 'unknown' && <p role="status" className="mb-2 text-[14px] leading-snug text-ink">{zh ? '发表结果待确认，请先查看动态。' : 'Check your posts before retrying.'}</p>}
        {postIssue && !blockedNotice && postState.review !== 'unknown' && !postState.publishFailure && postState.rejectedPhoto === undefined &&
          <p role="status" className="mb-2 text-sm leading-snug text-ink">{postIssue}</p>}
        {postState.publishFailure && <p role="alert" className="mb-2 text-[14px] leading-snug text-ink">
          {postState.publishFailure === 'storage-full'
            ? zh ? '本机空间不足，动态未发表。文字和配图仍在这里，可减少配图或腾出空间后重试。' : 'Device storage is full. Your post was not published. Your draft is here. Remove photos or free up space and try again.'
            : zh ? '本机暂时无法保存，动态未发表。请保留此页，检查浏览器的存储设置后重试。' : 'This device could not save the post. Keep this page open, check browser storage settings, and try again.'}
        </p>}
        {postState.rejectedPhoto !== undefined && <p role="alert" className="mb-2 text-[14px] leading-snug text-ink">
          {zh ? `第 ${postState.rejectedPhoto + 1} 张照片未通过审核。请移除或更换这张照片，其他内容已保留。` : `Photo ${postState.rejectedPhoto + 1} was not approved. Remove or replace it. The rest of your draft is kept.`}
        </p>}
        {transfer && <div className="flex items-center justify-between gap-3 mb-2 text-[14px] text-ink-soft">
          <span role="status">{transfer.state === 'processing'
            ? zh ? `正在处理照片 ${transfer.index + 1} / ${imgs.length}` : `Processing photo ${transfer.index + 1} of ${imgs.length}`
            : transfer.state === 'paused' ? zh ? '已暂停，文字和照片都在这里。' : 'Paused. Your text and photos are here.'
            : zh ? `第 ${transfer.index + 1} 张照片暂未处理完成，文字和照片已保留。` : `Photo ${transfer.index + 1} could not be confirmed. Your draft is here.`}</span>
          {transfer.state === 'processing' && <button type="button" className="min-h-11 min-w-11 shrink-0 text-sky-deep" onClick={() => postDraft.cancelReview()}>{zh ? '暂停' : 'Pause'}</button>}
        </div>}
        <button onClick={onPost} disabled={!!blockedNotice || busy || needsReview || postState.rejectedPhoto !== undefined || postState.missingPhotos.length > 0 || excess > 0 || (!text.trim() && !imgs.length)} aria-busy={pending} className="w-full h-13 py-3.5 rounded-full btn-dark text-[16px] font-semibold active:scale-[0.98] transition-transform disabled:opacity-60">{action}</button></>}>
      {blockedNotice}
      {postDraft.serviceAccount && <MaterialGuidance field="post" zh={zh} id="post-material-scope" />}
      <textarea autoFocus disabled={pending} value={text} onChange={(e) => onText(e.target.value)} rows={3} placeholder={t('moments.post.ph')} aria-label={t('moments.post.ph')} aria-invalid={excess > 0} aria-describedby={[postDraft.serviceAccount && 'post-material-scope', excess > 0 && 'post-length-feedback'].filter(Boolean).join(' ') || undefined} className="w-full resize-none bg-transparent outline-none text-[17px] leading-relaxed text-ink placeholder:text-muted" />
      {excess > 0 && <p id="post-length-feedback" role="status" className="text-[13px] text-coral">{zh ? `请再精简 ${excess} 个字，就可以发表。` : `Shorten your post by ${excess} more character${excess === 1 ? '' : 's'}.`}</p>}
      {postDraft.key && (text || slots.length > 0 || persisted || needsReview || state === 'error') && <div className="mt-1 border-t border-line">
        <div className="flex items-center justify-between gap-2">
          <p role="status" className="text-[13px] leading-relaxed text-ink-soft">{localNote}</p>
          {!needsReview && state !== 'error' && <button type="button" aria-expanded={options} onClick={() => setOptions(!options)}
            className="min-h-11 shrink-0 text-[14px] font-medium text-sky-deep">{zh ? '草稿选项' : 'Draft options'}</button>}
        </div>
        {(options || needsReview || state === 'error') && <>
        <p className="text-[13px] leading-relaxed text-ink-soft">
          {zh ? '保存到设备后，重开也能继续写。退出或切换账号、清除浏览数据或结束无痕浏览会移除本机副本。' : 'Device drafts survive a reload. Signing out, switching accounts, clearing browsing data or ending private browsing removes the device copy.'}
        </p>
        <div className="flex flex-wrap gap-x-4">
          {!needsReview && !postState.saved?.sending && <button type="button" disabled={busy || (!automatic && !text.trim() && !slots.length)} onClick={() => { void (automatic ? postDraft.disableAutoSave() : postDraft.enableAutoSave()) }} className="min-h-11 text-[14px] text-sky-deep disabled:opacity-50">{automatic ? (zh ? '改为手动保存' : 'Switch to manual save') : (zh ? '开启自动保存' : 'Enable autosave')}</button>}
          {state === 'error' && <button type="button" disabled={busy} onClick={() => { void postDraft.refresh() }} className="min-h-11 text-[14px] text-sky-deep">{zh ? '重试读取本机草稿' : 'Retry loading device draft'}</button>}
          {state !== 'cleanup' && <button type="button" disabled={busy || (!text.trim() && !slots.length && !automatic && !persisted && state !== 'conflict') || state === 'idle' && matchesSaved(postState) && !postState.saved?.sending} onClick={() => { void postDraft.save() }} className="min-h-11 text-[14px] text-sky-deep disabled:opacity-50">{state === 'conflict' ? (zh ? '保存当前编辑版' : 'Save this version') : state === 'uncertain' || postState.saved?.sending ? (zh ? '已核对，继续编辑' : 'I checked, continue editing') : automatic ? (zh ? '立即保存' : 'Save now') : persisted ? (zh ? '更新本机草稿' : 'Update device copy') : (zh ? '保存草稿到此设备' : 'Save draft on this device')}</button>}
          {state === 'conflict' && <button type="button" disabled={busy} onClick={postDraft.adopt} className="min-h-11 text-[14px] text-ink-soft">{zh ? '采用另一页的结果' : 'Use the other tab’s version'}</button>}
          {unsavedWhilePaused(postState) && <button type="button" disabled={busy} onClick={onCloseWithoutSaving} className="min-h-11 text-[14px] text-ink-soft">{zh ? '仅在当前页面保留并关闭编辑器' : 'Close editor and keep unsaved changes in this tab only'}</button>}
          {persisted && state !== 'conflict' && <button type="button" disabled={busy} onClick={() => { void postDraft.forget() }} className="min-h-11 text-[14px] text-ink-soft">{zh ? '移除本机副本' : 'Remove device copy'}</button>}
        </div>
        </>}
      </div>}
      <p role="status" className="mt-3 text-[13px] text-ink-soft">{zh ? `照片 ${imgs.length} / ${maxPostPhotos} 张` : `Photos: ${imgs.length} / ${maxPostPhotos}`}</p>
      {postState.overLimit > 0 && <p role="status" className="mt-1 text-[14px] text-ink">{zh ? `最后选择的 ${postState.overLimit} 张照片超出上限，未添加。可移除已选照片后重新选择。` : `The last ${postState.overLimit} selected exceeded the photo limit. Remove a photo to choose another.`}</p>}
      <div className="mt-2 grid grid-cols-3 gap-2">
        {slots.map((item, i) => 'image' in item ? (
          <div key={i} className="relative aspect-square overflow-hidden rounded-xl">
            <img src={item.image} alt={zh ? `第 ${i + 1} 张配图` : `Attached photo ${i + 1}`} className="h-full w-full object-cover" />
            <button type="button" disabled={pending || readingPhotos} onClick={() => onRemovePhoto(i)} aria-label={zh ? `移除第 ${i + 1} 张照片` : `Remove photo ${i + 1}`}
              className="group absolute right-0 top-0 flex h-11 w-11 items-start justify-end p-1 focus-visible:outline-none">
              <span className="grid h-6 w-6 place-items-center rounded-full bg-black/55 text-white group-focus-visible:ring-2 group-focus-visible:ring-white group-focus-visible:ring-offset-2 group-focus-visible:ring-offset-ink"><I.X className="h-3.5 w-3.5" /></span>
            </button>
          </div>
        ) : (
          <div key={i} className="flex min-w-0 flex-col rounded-xl border border-dashed border-line bg-paper p-2 text-center">
            <span className="text-[13px] font-semibold">{zh ? `第 ${i + 1} 张未读入` : `Photo ${i + 1} failed`}</span>
            {item.name && <span dir="auto" className="text-[12px] [overflow-wrap:anywhere]">{item.name}</span>}
            <button type="button" disabled={pending || readingPhotos} aria-label={zh ? `补选第 ${i + 1} 张照片` : `Replace photo ${i + 1}`}
              onClick={() => choosePhotos(i)} className="mt-auto min-h-11 text-[14px] font-semibold text-sky-deep">{zh ? '补选' : 'Replace'}</button>
            <button type="button" disabled={pending || readingPhotos} aria-label={zh ? `移除第 ${i + 1} 张照片` : `Remove photo ${i + 1}`}
              onClick={() => onRemovePhoto(i)} className="min-h-11 text-[13px] text-ink-soft">{zh ? '移除' : 'Remove'}</button>
          </div>
        ))}
        {slots.length < maxPostPhotos && (
          <button onClick={() => choosePhotos()} disabled={pending || readingPhotos} className="aspect-square rounded-xl border border-dashed border-line flex flex-col items-center justify-center gap-1 text-muted active:bg-black/[0.03] disabled:opacity-50">
            <I.Photos className="h-7 w-7" /><span className="text-[12px]">{t('moments.post.photos')}</span>
          </button>
        )}
      </div>
      {(readingPhotos || postState.missingPhotos.length > 0) && <p role="status" className="mt-3 text-[13px] leading-relaxed text-ink-soft">
        {readingPhotos ? (zh ? '正在读取照片…' : 'Reading photos…')
          : zh ? '请补选或移除未读入的照片，再发表。' : 'Replace or remove the unreadable photos before publishing.'}
      </p>}
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" multiple className="hidden" onChange={e => {
        void onAddPhotos(e.target.files, replacementSlot.current)
        replacementSlot.current = undefined; e.target.value = ''
      }} />
    </Sheet>
  )
}

/* ------------------------------- 头像 ------------------------------- */
function MeAvatar({ nick, size }: { nick: string; size: number }) {
  return (
    <span className="moments-initial flex shrink-0 items-center justify-center rounded-2xl font-serif" style={{ width: size, height: size, fontSize: size * 0.42 }}>{nick.slice(0, 1)}</span>
  )
}
function WorldBadge({ world }: { world: WorldId }) {
  const night = useContext(NightCtx)
  return (
    <span className="relative block h-[46px] w-[46px] overflow-hidden rounded-full" style={{ boxShadow: `0 0 0 1px var(--ely-stroke, var(--color-line)), 0 0 16px -2px ${WORLDS[world].glow}` }}>
      <img src={worldPreview(world, night)} alt="" className="h-full w-full object-cover" />
      <span className="absolute inset-0" style={{ background: 'radial-gradient(circle at 30% 25%, rgba(255,255,255,0.5), transparent 45%), radial-gradient(circle at 75% 80%, rgba(0,0,0,0.5), transparent 58%)' }} />
    </span>
  )
}
