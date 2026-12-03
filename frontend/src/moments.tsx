import { useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { PostPhotoReview, PostRetryJournal } from './serviceSocial'
import type { PreviewSaveFailure } from './previewAccountStorage'
import { devicePostKey, DraftChanged, readDevicePost, writeDevicePost, type DevicePostRecord, type MissingPhoto } from './devicePostDraft'
import {useContentReports} from './ContentReports'
import { useI18n, isZh, type WorldId } from './i18n'
import { accountOwner, loadUser, USER_STORE, type Author, type Person, type Post, type User } from './model'
import { socialPhotoDataUrl } from './serviceMedia'
import { PrivatePhoto, type ReadPrivatePhoto } from './PrivatePhoto'
import { WORLDS, WorldScene } from './worlds'
import { DeepField, Lens } from './fx'
import { I, NightCtx, Sheet, Toast, haptic, useStatusTone } from './ui'
import { PersonalGiftScene } from './gifts/PersonalGiftScene'
import type { GiftOpenOptions } from './gifts/types'
import { ReceivedGiftsShelf } from './gifts/ReceivedGiftsShelf'
import { useBrowserBackStep, useNativeBack } from './mobile/back'
import './moments-theme.css'

/* ------------------------------------------------------------------ *
 * 空间：像微信朋友圈一样的「诸世界动态」
 *   · 记忆回响：联系人以自己的口吻引用你珍藏的记忆（明确标注 AI 生成）
 *   · 世界时令：各个世界的法则与时令
 *   · 你的动态：你发出的文字与照片，联系人会来点赞、评论
 * 从资料卡进入时，只看这一位的空间。
 * ------------------------------------------------------------------ */

type Commenting = { postId: number; to?: Author; toName?: string; replyToCommentId?: string }
const maxPostLength = 500
const maxPostPhotos = 9
const commentDraftKey = ({ postId, to, replyToCommentId }: Commenting) => JSON.stringify([postId, to ?? null, replyToCommentId ?? null])

type DeviceState = 'idle' | 'loading' | 'working' | 'conflict' | 'error' | 'uncertain' | 'cleanup'
type PostDraft = { text: string; images: string[]; reading: boolean; posting: boolean; missingPhotos: MissingPhoto[]; publishFailure?: PreviewSaveFailure; photoReview?: PostPhotoReview; overLimit: number; generation: number; device: DeviceState; saved?: DevicePostRecord; autoSave: boolean }
const emptyPostDraft = (generation = 0): PostDraft => ({ text: '', images: [], reading: false, posting: false, missingPhotos: [], publishFailure: undefined, photoReview: undefined, overLimit: 0, generation, device: 'idle', saved: undefined, autoSave: false })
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
function awaitingPostConfirmation(saved?: DevicePostRecord) {
  return !!(saved?.sending && !saved.photoUpload)
}
function unsavedWhilePaused(value: PostDraft) {
  return value.autoSave && (!matchesSaved(value) || !value.saved?.autoSave) && (['error', 'conflict', 'uncertain'].includes(value.device) || awaitingPostConfirmation(value.saved))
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
  const update = (patch: Partial<PostDraft>) => {
    value = { ...value, ...patch }
    listeners.forEach(notify => notify())
  }
  function cancelAutoSave() {
    if (timer !== undefined) window.clearTimeout(timer)
    timer = undefined; firstEdit = 0
  }
  const clear = () => { cancelAutoSave(); update(emptyPostDraft(value.generation + 1)) }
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
    update({ ...emptyPostDraft(value.generation + 1), ...(saved?.body ?? {}), saved, autoSave: saved?.autoSave === true, device: awaitingPostConfirmation(saved) ? 'uncertain' : 'idle' })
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
          update({ device: awaitingPostConfirmation(value.saved) ? 'uncertain' : 'idle' })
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
    return active && value.autoSave && value.device === 'idle' && !value.posting && !value.reading && !awaitingPostConfirmation(value.saved) && (!matchesSaved(value) || !value.saved?.autoSave)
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
    if (await change({})) { adopt(value.saved); return }
    if (!allowed(generation)) return
    if (value.device === 'conflict') { adopt(value.saved); return }
    // The post was acknowledged. A failed local deletion must never enable a second publication.
    update({ ...emptyPostDraft(generation + 1), saved: value.saved, device: 'cleanup' })
  }
  return {
    read: () => value, update: (patch: Partial<PostDraft>) => { update(patch); scheduleAutoSave() },
    clear, key, refresh, adopt: () => adopt(value.saved),
    activate: () => { active = true; void Promise.resolve().then(refresh) },
    stop: () => { active = false; ++readId; clear() },
    save: () => save(), enableAutoSave: () => { update({ autoSave: true }); return save(true) }, flushAutoSave,
    disableAutoSave: () => {
      cancelAutoSave(); update({ autoSave: false })
      if (!value.saved?.body) { update({ device: 'idle' }); return Promise.resolve(true) }
      return save(false)
    },
    forget: () => { cancelAutoSave(); update({ autoSave: false }); return change({}) },
    releaseUnpublished: () => value.saved?.body && value.saved.sending
      ? change({ body: value.saved.body, autoSave: value.autoSave, retry: value.saved.retry, photoUpload: value.saved.photoUpload })
      : undefined,
    beforePosting: () => value.saved?.body
      ? change({ body: value.autoSave ? draftBody(value) : value.saved.body, autoSave: value.autoSave, sending: true, retry: value.saved.retry, photoUpload: value.saved.photoUpload })
      : undefined,
    retryJournal(generation: number): PostRetryJournal | undefined {
      if (!value.saved?.body || !value.posting || !allowed(generation)) return
      return {
        previous: value.saved.retry,
        photoUpload: value.saved.photoUpload,
        rememberUpload: photoUpload => {
          if (!value.posting || !value.saved?.body || !allowed(generation) || value.device === 'conflict') return Promise.resolve(false)
          return change({ body: value.saved.body, autoSave: value.autoSave, sending: true, retry: value.saved.retry, photoUpload })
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
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', flushOnHide)
    window.addEventListener('xijie:private-drafts-erased', erased)
    return () => {
      unsubscribeGuard(); window.removeEventListener('beforeunload', beforeUnload)
      retired?.close()
      window.removeEventListener('storage', switched); window.removeEventListener('focus', draft.refresh)
      window.removeEventListener('pagehide', draft.flushAutoSave)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', flushOnHide)
      window.removeEventListener('xijie:private-drafts-erased', erased); draft.stop()
    }
  }, [draft, accountId, owner, session])
  return draft
}

export function Moments({ user, people, posts, postDraft, filter, giftOwner, focusGiftId, onGift, onReceivedGift, onMySpace, onBack, onPost, onRemove, readPhoto, onLike, onComment, onProfile, onWorld }: {
  user: User; people: Person[]; posts: Post[]; filter?: number | 'me'
  postDraft: ReturnType<typeof createPostDraft>
  onBack?: () => void; onPost?: (text: string, images: string[], journal?: PostRetryJournal, onPhotoReview?: (feedback: PostPhotoReview) => void) => void | boolean | PreviewSaveFailure | Promise<boolean>; onLike: (postId: number) => void | boolean | Promise<boolean>
  onRemove?: (postId: number, expectedVersion?: number) => Promise<boolean>; readPhoto?: ReadPrivatePhoto
  onComment: (postId: number, text: string, to?: Author, replyToCommentId?: string) => void | boolean | Promise<boolean>; onProfile: (id: number) => void; onWorld: (w: WorldId) => void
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
  useStatusTone(night ? 'light' : 'dark')
  const [compose, setCompose] = useState(false)
  useBrowserBackStep(compose)
  const postState = useSyncExternalStore(postDraft.subscribe, postDraft.read)
  const { text: composeText, images: composeImgs, reading: readingPhotos, posting, missingPhotos } = postState
  const [pending, setPending] = useState<'post' | 'comment' | 'remove' | null>(null)
  const operation = useRef<'post' | 'comment' | 'remove' | null>(null)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const [menu, setMenu] = useState<number | null>(null)
  const [commenting, setCommenting] = useState<Commenting | null>(null)
  const [removing, setRemoving] = useState<Post | null>(null)
  const [viewing, setViewing] = useState<{ postId: number; index: number } | null>(null)
  const viewed = viewing ? posts.find(post => post.id === viewing.postId) : undefined
  const photoCount = viewed?.media?.length || viewed?.images.length || 0
  const [commentDrafts, setCommentDrafts] = useState<Record<string, string>>({})
  const draftKey = commenting ? commentDraftKey(commenting) : null
  const draft = draftKey ? commentDrafts[draftKey] ?? '' : ''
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
  const resumeLabel = composeText.trim() || composeImgs.length || missingPhotos.length || readingPhotos ? (zh ? '继续编辑动态' : 'Resume draft') : undefined
  const owner = typeof filter === 'number' ? people.find((p) => p.id === filter) : undefined
  const list = posts.filter((p) => isFeed || p.author === filter || typeof filter === 'number' && p.relatedPersonId === filter).sort((a, b) => b.at - a.at)
  /* 「赞 / 评论」菜单与按钮同高：若这一行贴近底部（全局空间有悬浮导航），先把它滚上来再展开 */
  const openMenu = (id: number | null, anchor?: HTMLElement) => {
    setMenu(id)
    const sc = scRef.current
    if (id == null || !anchor || !sc) return
    const over = anchor.getBoundingClientRect().bottom + (isFeed ? 128 : 28) - sc.getBoundingClientRect().bottom
    if (over > 0) sc.scrollBy({ top: over, behavior: 'smooth' })
  }

  const nameOf = (a: Author): string => (a === 'me' ? user.nick : typeof a === 'number' ? people.find((p) => p.id === a)?.name ?? '' : t(`world.${a.slice(6)}`))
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
    operation.current = 'comment'; setPending('comment')
    try {
      if (await onComment(commenting.postId, tx, commenting.to, commenting.replyToCommentId) === false || !mounted.current) return
      setCommentDrafts((current) => { const next = { ...current }; delete next[draftKey]; return next })
      setCommenting(null); haptic(6)
    } catch { if (mounted.current) setUnavailableText(zh ? '还没能确认是否保存成功，内容已保留，请重试。' : 'We could not confirm whether it was saved. Your draft is kept; please retry.') }
    finally { operation.current = null; if (mounted.current) setPending(null) }
  }
  const addPhotos = async (files: FileList | null, replaceSlot?: number) => {
    const before = postDraft.read()
    if (!files?.length || before.reading || before.posting) return
    const slots = selectedSlots(before)
    if (replaceSlot !== undefined && !before.missingPhotos.some(item => item.slot === replaceSlot)
      && !(before.photoReview?.rejected && before.photoReview.index === replaceSlot)) return
    const selected = Array.from(files).slice(0, replaceSlot === undefined ? maxPostPhotos - slots.length : 1)
    postDraft.update({ reading: selected.length > 0, overLimit: files.length - selected.length })
    if (!selected.length) return
    for (const file of selected) {
      if (postDraft.read().generation !== before.generation) return
      const slot = replaceSlot ?? slots.length
      try { slots[slot] = { image: await socialPhotoDataUrl(file) } }
      catch { slots[slot] = { name: file.name } }
    }
    if (postDraft.read().generation === before.generation) {
      const review = before.photoReview
      const photoReview = review?.rejected && review.index !== undefined && review.index !== replaceSlot ? review : undefined
      postDraft.update({ ...photoSelection(slots), reading: false, publishFailure: undefined, photoReview })
    }
  }
  const removePhoto = (index: number) => {
    const current = postDraft.read()
    if (current.posting || current.reading) return
    const slots = selectedSlots(current)
    slots.splice(index, 1)
    const review = current.photoReview
    const photoReview = review?.rejected && review.index !== undefined && review.index !== index
      ? { ...review, index: review.index > index ? review.index - 1 : review.index }
      : undefined
    postDraft.update({ ...photoSelection(slots), overLimit: 0, publishFailure: undefined, photoReview })
  }
  const publishPost = async () => {
    const before = postDraft.read()
    const text = before.text.trim()
    if (operation.current || before.reading || before.posting || before.missingPhotos.length || before.photoReview?.rejected && before.photoReview.index !== undefined
      || ['working', 'loading', 'uncertain', 'conflict', 'cleanup'].includes(before.device) || [...text].length > maxPostLength || (!text && !before.images.length)) return
    if (!onPost) {
      setUnavailableText(zh ? '暂时无法发表，内容已保留，请稍后再试。' : 'Posting is unavailable right now. Your draft is kept; please try again later.')
      return
    }
    operation.current = 'post'; setPending('post')
    postDraft.update({ posting: true, publishFailure: undefined, photoReview: undefined })
    try {
      const protecting = postDraft.beforePosting()
      if (protecting && !await protecting) return
      if (postDraft.read().generation !== before.generation) return
      const journal = postDraft.retryJournal(before.generation)
      if (before.saved?.body && !journal) return
      const accepted = await onPost(text, before.images, journal, photoReview => {
        if (postDraft.read().generation === before.generation) postDraft.update({ photoReview })
      })
      if (postDraft.read().generation !== before.generation) return
      if (accepted === 'storage-full' || accepted === 'storage-unavailable') {
        postDraft.update({ publishFailure: accepted })
        await postDraft.releaseUnpublished()
        return
      }
      if (accepted === false && postDraft.read().photoReview) await postDraft.releaseUnpublished()
      if (accepted === false) return
      await postDraft.published()
      if (!mounted.current) return
      if (postDraft.read().device !== 'cleanup') setCompose(false)
      haptic([8, 30, 8])
    } catch {
      if (postDraft.read().generation === before.generation) {
        if (mounted.current) setUnavailableText(zh ? '还没能确认是否保存成功，内容已保留，请重试。' : 'We could not confirm whether it was saved. Your draft is kept; please retry.')
      }
    }
    finally {
      if (postDraft.read().generation === before.generation) postDraft.update({ posting: false })
      operation.current = null; if (mounted.current) setPending(null)
    }
  }
  const openComposer = () => { setMenu(null); setCompose(true) }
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
  const modal = compose || !!commenting || !!removing || !!viewed

  return (
    <div ref={nativeBackRoot} className="absolute inset-0 overflow-hidden bg-canvas">
      <div ref={scRef} inert={modal} onScroll={isFeed ? undefined : (e) => setScrolled(e.currentTarget.scrollTop > 230)} onClick={() => menu != null && setMenu(null)} className="absolute inset-x-0 top-0 bottom-[var(--app-safe-bottom)] overflow-y-auto scroll-quiet">
        {isFeed ? <header className="moments-feed-header">
          <h1>{t('nav.space')}</h1>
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
          <div className="relative -mt-[48px] px-5 flex items-end justify-end gap-3">
            <span className="mb-[54px] min-w-0 truncate rounded-full bg-paper px-3 py-0.5 font-serif text-[21px] text-ink">{owner ? owner.name : user.nick}</span>
            {owner ? <Lens world={owner.world} avatar={owner.avatar} name={owner.name} size={76} dark={night} glow /> : <MeAvatar nick={user.nick} size={76} />}
          </div>
        </>}

        <div className={isFeed ? 'pb-[140px]' : 'mt-2 pb-[140px]'}>
          {!owner && !compose && postState.device === 'error' && !composeText && !composeImgs.length && !missingPhotos.length && <div className="mx-5 py-3 text-[14px] text-ink-soft">
            <p role="status">{zh ? '暂时无法确认本机是否有已保存的草稿。' : 'Saved drafts on this device could not be checked.'}</p>
            <button className="min-h-11 text-sky-deep" onClick={() => { void postDraft.refresh() }}>{zh ? '重试读取本机草稿' : 'Retry loading device draft'}</button>
          </div>}
          {self && giftOwner && onReceivedGift && <ReceivedGiftsShelf owner={giftOwner} onOpen={onReceivedGift}/>}
          {list.length === 0 && <p className="px-10 py-12 text-center text-[13.5px] leading-relaxed text-muted">{self ? (isZh(lang) ? '这里会留下你发布的日常，也可以陈列收到的心意。' : 'A place for your own moments and the gifts you choose to display.') : owner ? t('moments.ofEmpty') : t('moments.empty')}</p>}
          {list.map((p, i) => (
            <PostItem key={p.id} p={p} index={i} people={people} user={user} nameOf={nameOf} ago={ago} zh={zh} menuOpen={menu === p.id}
              readPhoto={readPhoto} onPhoto={(index) => { setMenu(null); setViewing({ postId: p.id, index }) }} onRemove={onRemove && p.author === 'me' && p.kind === 'mine' ? () => { setMenu(null); setRemoving(p) } : undefined}
              onMenu={openMenu} onLike={() => onLike(p.id)} onComment={(to, replyToCommentId, toName) => setCommenting({ postId: p.id, to, replyToCommentId, toName: toName ?? (to != null ? nameOf(to) : undefined) })}
              onProfile={onProfile} onWorld={onWorld} />
          ))}
        </div>
      </div>

      {isFeed && <div aria-hidden className="moments-nav-shade pointer-events-none absolute inset-x-0 bottom-0 z-10 h-[calc(var(--app-safe-bottom)+104px)]" />}

      {!isFeed && <div inert={modal} className={`absolute inset-x-0 top-0 z-20 pt-[var(--app-status-height)] pb-2 px-4 flex items-center justify-between transition-colors duration-300 ${scrolled ? 'bg-canvas' : ''}`}>
        <div className="absolute inset-x-0 top-0 h-[var(--app-status-height)] bg-canvas pointer-events-none" aria-hidden />
        {onBack
          ? <button autoFocus={self} onClick={onBack} aria-label={t('common.back')} className="h-11 w-11 shrink-0 flex items-center justify-center rounded-full bg-paper text-ink active:bg-cloud"><I.Back className="h-5 w-5" /></button>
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
            <div className="flex items-center gap-2">
              <button disabled={!!pending} onClick={() => setCommenting(null)} aria-label={t('common.close')} className="h-11 w-11 shrink-0 grid place-items-center rounded-full bg-cloud text-ink active:bg-sky-tint"><I.X className="h-4 w-4" /></button>
              <input autoFocus disabled={!!pending} value={draft} onChange={(e) => {
                const value = e.target.value.slice(0, 200)
                if (draftKey) setCommentDrafts((current) => ({ ...current, [draftKey]: value }))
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
      {compose && <Composer text={composeText} imgs={composeImgs} pending={posting} readingPhotos={readingPhotos} postDraft={postDraft} postState={postState}
        onText={text => { if (!postDraft.read().posting) postDraft.update({ text }) }}
        onRemovePhoto={removePhoto}
        onAddPhotos={addPhotos} onClose={closeComposer} onCloseWithoutSaving={() => setCompose(false)} onPost={() => { void publishPost() }} />}
      {removing && <Sheet title={zh ? '删除这条动态？' : 'Delete this post?'} onClose={() => { if (!operation.current) setRemoving(null) }}
        footer={<div className="flex gap-2.5"><button disabled={pending === 'remove'} onClick={() => setRemoving(null)} className="flex-1 rounded-full ring-1 ring-line py-3 text-[16px] text-ink disabled:opacity-50">{t('del.cancel')}</button><button disabled={pending === 'remove'} aria-busy={pending === 'remove'} onClick={() => { void removePost() }} className="rounded-full bg-coral text-white px-7 py-3 text-[15px] font-semibold disabled:opacity-50">{t('del.confirm')}</button></div>}>
        <p className="text-[14px] leading-relaxed text-ink-soft">{zh ? '动态、配图及其下的评论会一起删除。' : 'This post, its photos and comments will be removed.'}</p>
      </Sheet>}
      {viewed && viewing && photoCount > 0 && <Sheet tall title={zh ? `照片 ${viewing.index + 1} / ${photoCount}` : `Photo ${viewing.index + 1} / ${photoCount}`} onClose={() => setViewing(null)}>
        {viewed.media?.[viewing.index] && readPhoto ? <PrivatePhoto postId={viewed.id} photo={viewed.media[viewing.index]} read={readPhoto} contain label={zh ? '查看照片' : 'View photo'} className="h-[58vh] w-full rounded-xl" />
          : viewed.images[viewing.index] && <img src={viewed.images[viewing.index]} alt={zh ? '发布的照片' : 'Posted photo'} className="h-[58vh] w-full rounded-xl object-contain" />}
        {photoCount > 1 && <div className="mt-4 flex items-center justify-between gap-3"><button disabled={viewing.index === 0} onClick={() => setViewing({ ...viewing, index: viewing.index - 1 })} className="min-h-11 rounded-full bg-paper px-5 text-[14px] text-ink ring-1 ring-line disabled:opacity-40">{zh ? '上一张' : 'Previous'}</button><button disabled={viewing.index === photoCount - 1} onClick={() => setViewing({ ...viewing, index: viewing.index + 1 })} className="min-h-11 rounded-full bg-paper px-5 text-[14px] text-ink ring-1 ring-line disabled:opacity-40">{zh ? '下一张' : 'Next'}</button></div>}
      </Sheet>}
      {unavailableText && <Toast text={unavailableText} dark={night} />}
    </div>
  )
}

/* ------------------------------- 一条动态 ------------------------------- */
function PostItem({ p, index, people, user, nameOf, ago, zh, menuOpen, onMenu, onLike, onComment, onProfile, onWorld, readPhoto, onPhoto, onRemove }: {
  p: Post; index: number; people: Person[]; user: User; nameOf: (a: Author) => string; ago: (ts: number) => string; zh: boolean; menuOpen: boolean
  onMenu: (id: number | null, anchor?: HTMLElement) => void; onLike: () => void | boolean | Promise<boolean>; onComment: (to?: Author, replyToCommentId?: string, toName?: string) => void; onProfile: (id: number) => void; onWorld: (w: WorldId) => void
  readPhoto?: ReadPrivatePhoto; onPhoto: (index: number) => void; onRemove?: () => void
}) {
  const { t } = useI18n()
  const reports=useContentReports()
  const liking = useRef(false), mounted = useRef(true)
  const [likePending, setLikePending] = useState(false)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const like = async () => {
    if (liking.current) return
    liking.current = true; setLikePending(true)
    try { if (await onLike() !== false && mounted.current) { onMenu(null); haptic(6) } }
    catch { /* The service adapter retains and reports unknown results. */ }
    finally { liking.current = false; if (mounted.current) setLikePending(false) }
  }
  const person = typeof p.author === 'number' ? people.find((x) => x.id === p.author) : undefined
  const world = typeof p.author === 'string' && p.author.startsWith('world:') ? (p.author.slice(6) as WorldId) : undefined
  const historicalWorld = p.world ?? person?.world ?? world
  const code = historicalWorld ? WORLDS[historicalWorld].code : ''
  const liked = p.likes.includes('me')
  const label = p.kind === 'movement' ? zh ? '迁居记录' : 'Relocation record' : p.kind === 'echo' || p.kind === 'status' ? t('moments.label.echo') : p.kind === 'world' ? t('moments.label.world') : ''
  const openAuthor = person ? () => onProfile(person.id) : world ? () => onWorld(world) : undefined
  const authorName = p.authorName ?? nameOf(p.author)
  const sep = zh ? '，' : ', '
  return (
    <article className="flex gap-3 px-4 py-4 border-b border-line/70 rise-in" style={{ animationDelay: `${Math.min(index, 6) * 0.04}s` }}>
      {openAuthor ? <button onClick={openAuthor} className="shrink-0 h-fit rounded-full active:scale-95 transition-transform" aria-label={authorName}>
        {person ? <Lens world={historicalWorld ?? person.world} avatar={person.avatar} name={authorName} size={46} /> : world && <WorldBadge world={world} />}
      </button> : <MeAvatar nick={authorName || user.nick} size={46} />}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2">
          {openAuthor ? <button onClick={openAuthor} className="min-w-0 text-left [overflow-wrap:anywhere] text-[15.5px] font-semibold text-sky-deep">{authorName}</button>
            : <span className="min-w-0 [overflow-wrap:anywhere] text-[15.5px] font-semibold text-sky-deep">{authorName}</span>}
          {code && <span className="shrink-0 font-mono text-[9.5px] tracking-[0.16em] text-muted">{code}</span>}
        </div>
        {p.kind === 'status'
          ? <p className="mt-1 font-serif italic text-[19px] leading-relaxed text-ink [overflow-wrap:anywhere]">“{p.text}”</p>
          : <p className="mt-1 text-[15.5px] leading-relaxed text-ink whitespace-pre-wrap [overflow-wrap:anywhere]">{p.text}</p>}
        {p.quote && (
          <div className="mt-2 rounded-xl bg-sun-tint px-3.5 py-2.5">
            <div className="font-mono text-[9.5px] tracking-[0.18em] text-ink">{t('moments.memory')}</div>
            <p className="mt-1 font-serif text-[15.5px] leading-relaxed text-ink [overflow-wrap:anywhere]">{p.quote}</p>
          </div>
        )}
        {p.media?.length && readPhoto ? p.media.length === 1
          ? <PrivatePhoto postId={p.id} photo={p.media[0]} read={readPhoto} label={zh ? '查看第 1 张照片' : 'View photo 1'} onOpen={() => onPhoto(0)} className="mt-2.5 h-52 w-[74%] rounded-xl ring-1 ring-black/5" />
          : <div className="mt-2.5 grid w-[88%] grid-cols-3 gap-1.5">{p.media.slice(0, 9).map((photo, i) => <PrivatePhoto key={photo.id} postId={p.id} photo={photo} read={readPhoto} label={zh ? `查看第 ${i + 1} 张照片` : `View photo ${i + 1}`} onOpen={() => onPhoto(i)} className="aspect-square w-full rounded-lg" />)}</div>
          : <>{p.images.length === 1 && <button onClick={() => onPhoto(0)} aria-label={zh ? '查看第 1 张照片' : 'View photo 1'} className="mt-2.5 block h-52 w-[74%] overflow-hidden rounded-xl ring-1 ring-black/5"><img src={p.images[0]} alt="" className="h-full w-full object-cover" /></button>}
            {p.images.length > 1 && <div className="mt-2.5 grid w-[88%] grid-cols-3 gap-1.5">{p.images.slice(0, 9).map((s, i) => <button key={i} onClick={() => onPhoto(i)} aria-label={zh ? `查看第 ${i + 1} 张照片` : `View photo ${i + 1}`} className="aspect-square w-full overflow-hidden rounded-lg"><img src={s} alt="" className="h-full w-full object-cover" /></button>)}</div>}</>}

        <div className="mt-2.5 flex items-center gap-2">
          <span className="text-[12px] text-muted shrink-0">{ago(p.at)}</span>
          {label && <span className="inline-flex min-w-0 items-center gap-1 rounded-full bg-sky/10 px-2 py-[2px] text-[10.5px] text-sky-deep"><I.Spark className="h-3 w-3 shrink-0" /><span className="truncate">{label}</span></span>}
          <span className="flex-1" />
          <div className="relative shrink-0">
            {menuOpen && (
              <div className="absolute right-12 top-1/2 z-10 -translate-y-1/2 flex items-center rounded-xl bg-paper text-ink ring-1 ring-line shadow-lg overflow-hidden pop-in origin-right" onClick={(e) => e.stopPropagation()}>
                <button disabled={likePending} aria-busy={likePending} onClick={() => { void like() }} className="min-h-11 flex items-center gap-1.5 whitespace-nowrap px-3 text-[13.5px] active:bg-cloud disabled:opacity-60"><I.Heart className="h-[17px] w-[17px] text-sky-deep" weight={liked ? 'fill' : 'duotone'} />{liked ? t('moments.unlike') : t('moments.like')}</button>
                <span className="h-5 w-px bg-line" />
                <button onClick={() => { onComment(); onMenu(null) }} className="min-h-11 flex items-center gap-1.5 whitespace-nowrap px-3 text-[13.5px] active:bg-cloud"><I.Comment className="h-[17px] w-[17px]" />{t('moments.comment')}</button>
                {onRemove && <><span className="h-5 w-px bg-line" /><button onClick={onRemove} className="min-h-11 whitespace-nowrap px-3 text-[13.5px] text-coral active:bg-cloud">{t('talk.delete')}</button></>}
                {reports&&p.serverId&&<><span className="h-5 w-px bg-line"/><button onClick={()=>{onMenu(null);reports.open({subjectType:'post',subjectId:p.serverId!})}} className="min-h-11 whitespace-nowrap px-3 text-[13.5px] text-ink active:bg-cloud">{zh?'举报':'Report'}</button></>}
              </div>
            )}
            <button onClick={(e) => { e.stopPropagation(); onMenu(menuOpen ? null : p.id, e.currentTarget) }} aria-label={zh ? '动态操作' : 'Post actions'} aria-expanded={menuOpen} className="-my-1.5 h-11 w-11 rounded-lg text-sky-deep flex items-center justify-center active:scale-95 transition-transform"><span className="h-7 w-10 rounded-lg bg-cloud grid place-items-center"><I.More className="h-5 w-5" /></span></button>
          </div>
        </div>

        {(p.likes.length > 0 || p.comments.length > 0) && (
          <div className="mt-2.5 overflow-hidden rounded-xl bg-paper text-[14px]">
            {p.likes.length > 0 && <div className="flex items-start gap-1.5 px-3 py-2"><I.Heart className="mt-[3px] h-[15px] w-[15px] shrink-0 text-sky-deep" weight="fill" /><span className="min-w-0 text-sky-deep leading-relaxed [overflow-wrap:anywhere]">{p.likes.map(nameOf).join(sep)}</span></div>}
            {p.likes.length > 0 && p.comments.length > 0 && <div className="h-px bg-line/80" />}
            {p.comments.length > 0 && (
              <div className="space-y-1 px-3 py-2">
                {p.comments.map((c) => {
                  const CommentLine = c.author === 'me' ? 'p' : 'button'
                  return <div key={c.id} className="flex items-start gap-1">
                    <CommentLine onClick={c.author === 'me' ? undefined : () => onComment(c.author, c.serverId, c.authorName)} className="block min-w-0 flex-1 text-left leading-relaxed [overflow-wrap:anywhere]">
                      <span className="font-medium text-sky-deep">{c.authorName ?? nameOf(c.author)}</span>
                      {c.to != null && <><span className="text-ink-soft"> {t('moments.replyTo')} </span><span className="font-medium text-sky-deep">{c.toName ?? nameOf(c.to)}</span></>}
                      <span className="text-ink">{zh ? '：' : ': '}{c.text}</span>
                      {c.ai && <span className="ml-1.5 rounded px-1 align-[1px] font-mono text-[9px] tracking-[0.1em] text-sky-deep ring-1 ring-sky/40">AI</span>}
                    </CommentLine>
                    {reports && c.serverId && <button type="button" aria-label={zh ? '举报这条评论' : 'Report this comment'}
                      className="grid min-h-8 w-9 shrink-0 place-items-center rounded-full text-ink-soft hover:bg-cloud"
                      onClick={() => reports.open({ subjectType: 'comment', subjectId: c.serverId! })}><I.More className="h-4 w-4" /></button>}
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
function Composer({ text, imgs, pending, readingPhotos, postDraft, postState, onText, onRemovePhoto, onAddPhotos, onClose, onCloseWithoutSaving, onPost }: {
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
  const unconfirmed = awaitingPostConfirmation(postState.saved)
  const busy = pending || readingPhotos || state === 'working' || state === 'loading'
  const needsReview = ['conflict', 'uncertain', 'cleanup'].includes(state)
  const rejectedPhoto = postState.photoReview?.rejected ? postState.photoReview.index : undefined
  const automatic = postState.autoSave
  const localNote = state === 'working' ? (zh ? '正在更新本机副本…' : 'Updating the device copy…')
    : state === 'conflict' ? (zh ? '另一页已更改本机草稿。请选择保留哪一版。' : 'Another tab changed the saved draft. Choose which version to keep.')
    : state === 'uncertain' ? (zh ? '上次发表结果待确认，请先查看空间，再决定是否继续。' : 'Check your space to see whether the last post was published before continuing.')
    : state === 'cleanup' ? (zh ? '动态已发表，本机副本暂未移除。请重试移除。' : 'The post was published. Retry removing its device copy.')
    : state === 'error' ? (zh ? '本机草稿暂未确认，请保留此页并重试。' : 'The device copy could not be confirmed. Keep this page open and retry.')
    : automatic && unconfirmed ? (zh ? '发表结果待核对，自动保存已暂停。' : 'Autosave is paused while the publication result is unconfirmed.')
    : automatic && readingPhotos ? (zh ? '照片读取完成后会自动保存。' : 'Photos will be autosaved once they finish loading.')
    : automatic ? (matchesSaved(postState) ? (zh ? '已自动保存到此设备。' : 'Autosaved on this device.') : (zh ? '正在等待自动保存…' : 'Waiting to autosave…'))
    : persisted ? (matchesSaved(postState) ? (zh ? '文字和照片已保存在此设备。' : 'Your text and photos are saved on this device.') : (zh ? '当前修改尚未保存到此设备。' : 'Your latest changes have not been saved on this device.'))
    : (zh ? '关闭编辑器后可继续写。要在刷新或离开后找回，请先保存到此设备。退出或切换账号、清除浏览数据或结束无痕浏览会移除本机副本。' : 'You can close the editor and come back. Save on this device to keep the draft after reloading or leaving. Signing out, switching accounts, clearing browsing data or ending private browsing removes the device copy.')
  return (
    <Sheet tall onClose={onClose} title={t('moments.post')}
      footer={<>
        {postState.photoReview && <p role="status" className="mb-2 text-[14px] leading-snug text-ink">
          {zh ? '这条动态尚未发表。' : 'Your post has not been published. '}{postState.photoReview.message}
        </p>}
        {postState.publishFailure && <p role="alert" className="mb-2 text-[14px] leading-snug text-ink">
          {postState.publishFailure === 'storage-full'
            ? zh ? '本机空间不足，动态未发表。文字和配图仍在这里，可减少配图或腾出空间后重试。' : 'Device storage is full. Your post was not published. Your draft is here. Remove photos or free up space and try again.'
            : zh ? '本机暂时无法保存，动态未发表。请保留此页，检查浏览器的存储设置后重试。' : 'This device could not save the post. Keep this page open, check browser storage settings, and try again.'}
        </p>}
        <button onClick={onPost} disabled={busy || needsReview || rejectedPhoto !== undefined || postState.missingPhotos.length > 0 || excess > 0 || (!text.trim() && !imgs.length)} aria-busy={pending} className="w-full h-13 py-3.5 rounded-full btn-dark text-[16px] font-semibold active:scale-[0.98] transition-transform disabled:opacity-60">
          {pending ? (zh ? '正在发布…' : 'Publishing…')
            : postState.photoReview && !postState.photoReview.rejected ? (zh ? '查看审核并继续发表' : 'Check review and continue posting')
            : (zh ? '发表到私人空间' : 'Post to my private space')}
        </button></>}>
      <textarea autoFocus disabled={pending} value={text} onChange={(e) => onText(e.target.value)} rows={5} placeholder={t('moments.post.ph')} aria-label={t('moments.post.ph')} aria-invalid={excess > 0} aria-describedby={excess > 0 ? 'post-length-feedback' : undefined} className="w-full resize-none bg-transparent outline-none text-[17px] leading-relaxed text-ink placeholder:text-muted" />
      {excess > 0 && <p id="post-length-feedback" role="status" className="text-[13px] text-coral">{zh ? `请再精简 ${excess} 个字，就可以发表。` : `Shorten your post by ${excess} more character${excess === 1 ? '' : 's'}.`}</p>}
      <p role="status" className="mt-3 text-[13px] text-ink-soft">{zh ? `照片 ${imgs.length} / ${maxPostPhotos} 张` : `Photos: ${imgs.length} / ${maxPostPhotos}`}</p>
      {postState.overLimit > 0 && <p role="status" className="mt-1 text-[14px] text-ink">{zh ? `最后选择的 ${postState.overLimit} 张照片超出上限，未添加。可移除已选照片后重新选择。` : `The last ${postState.overLimit} selected exceeded the photo limit. Remove a photo to choose another.`}</p>}
      <div className="mt-2 grid grid-cols-3 gap-2">
        {slots.map((item, i) => 'image' in item ? (
          <div key={i} className="relative aspect-square overflow-hidden rounded-xl">
            {i === rejectedPhoto ? <div className="flex h-full flex-col items-center justify-center rounded-xl bg-paper px-2 text-center">
              <span className="text-[13px] text-coral">{zh ? `第 ${i + 1} 张未通过审核` : `Photo ${i + 1} did not pass review`}</span>
              <button type="button" disabled={pending || readingPhotos} onClick={() => choosePhotos(i)}
                aria-label={zh ? `更换第 ${i + 1} 张照片` : `Replace photo ${i + 1}`} className="min-h-11 text-[14px] font-semibold text-sky-deep">{zh ? '更换' : 'Replace'}</button>
            </div> : <img src={item.image} alt={zh ? `第 ${i + 1} 张配图` : `Attached photo ${i + 1}`} className="h-full w-full object-cover" />}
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
      {postDraft.key && (text || slots.length > 0 || persisted || needsReview || state === 'error') && <div className="mt-4 border-t border-line pt-3">
        <p role="status" className="text-[13px] leading-relaxed text-ink-soft">{localNote}</p>
        <div className="flex flex-wrap gap-x-4">
          {!needsReview && !unconfirmed && <button type="button" disabled={busy || (!automatic && !text.trim() && !slots.length)} onClick={() => { void (automatic ? postDraft.disableAutoSave() : postDraft.enableAutoSave()) }} className="min-h-11 text-[14px] text-sky-deep disabled:opacity-50">{automatic ? (zh ? '改为手动保存' : 'Switch to manual save') : (zh ? '开启自动保存' : 'Enable autosave')}</button>}
          {state === 'error' && <button type="button" disabled={busy} onClick={() => { void postDraft.refresh() }} className="min-h-11 text-[14px] text-sky-deep">{zh ? '重试读取本机草稿' : 'Retry loading device draft'}</button>}
          {state !== 'cleanup' && <button type="button" disabled={busy || (!text.trim() && !slots.length && !automatic && !persisted && state !== 'conflict') || state === 'idle' && matchesSaved(postState) && !unconfirmed} onClick={() => { void postDraft.save() }} className="min-h-11 text-[14px] text-sky-deep disabled:opacity-50">{state === 'conflict' ? (zh ? '保存当前编辑版' : 'Save this version') : state === 'uncertain' || unconfirmed ? (zh ? '已核对，继续编辑' : 'I checked, continue editing') : automatic ? (zh ? '立即保存' : 'Save now') : persisted ? (zh ? '更新本机草稿' : 'Update device copy') : (zh ? '保存草稿到此设备' : 'Save draft on this device')}</button>}
          {state === 'conflict' && <button type="button" disabled={busy} onClick={postDraft.adopt} className="min-h-11 text-[14px] text-ink-soft">{zh ? '采用另一页的结果' : 'Use the other tab’s version'}</button>}
          {unsavedWhilePaused(postState) && <button type="button" disabled={busy} onClick={onCloseWithoutSaving} className="min-h-11 text-[14px] text-ink-soft">{zh ? '仅在当前页面保留并关闭编辑器' : 'Close editor and keep unsaved changes in this tab only'}</button>}
          {persisted && state !== 'conflict' && <button type="button" disabled={busy} onClick={() => { void postDraft.forget() }} className="min-h-11 text-[14px] text-ink-soft">{zh ? '移除本机副本' : 'Remove device copy'}</button>}
        </div>
      </div>}
    </Sheet>
  )
}

/* ------------------------------- 头像 ------------------------------- */
function MeAvatar({ nick, size }: { nick: string; size: number }) {
  return (
    <span className="flex shrink-0 items-center justify-center rounded-2xl font-serif text-[#294542]" style={{ width: size, height: size, fontSize: size * 0.42, background: 'linear-gradient(145deg, #fff8ea 0%, #ecdcbc 100%)', boxShadow: 'inset 0 0 0 1px rgba(235,201,149,0.85), 0 12px 26px -14px rgba(0,0,0,0.55)' }}>{nick.slice(0, 1)}</span>
  )
}
function WorldBadge({ world }: { world: WorldId }) {
  return (
    <span className="relative block h-[46px] w-[46px] overflow-hidden rounded-full" style={{ boxShadow: `0 0 0 1px rgba(235,201,149,0.75), 0 0 16px -2px ${WORLDS[world].glow}` }}>
      <img src={WORLDS[world].thumb} alt="" className="h-full w-full object-cover" />
      <span className="absolute inset-0" style={{ background: 'radial-gradient(circle at 30% 25%, rgba(255,255,255,0.5), transparent 45%), radial-gradient(circle at 75% 80%, rgba(0,0,0,0.5), transparent 58%)' }} />
    </span>
  )
}
