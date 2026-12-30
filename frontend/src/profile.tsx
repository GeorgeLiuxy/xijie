import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { CallEntry } from './CallInterestSheet'
import type { VoiceCallContext } from './voiceCalls'
import { useI18n, fmtFullDate } from './i18n'
import { clarity, nid, type Memory, type Person, type Post } from './model'
import { worldPreview, WorldScene } from './worlds'
import { postPhotoSource } from './postPhotoSource'
import { Lens } from './fx'
import { I, Sheet, Switch, AiBadge, NightCtx, useStatusTone, Toast, type IP } from './ui'
import { EditProfile, GearSheet } from './PersonSettings'
import { LetterComposer, LetterCard, PersonStoryReader, Row, type PersonManagement } from './person'
import { MemorySheet } from './MemorySheet'
import { GiftProfile } from './gifts/GiftProfile'
import type { GiftOpenOptions } from './gifts/types'
import type { MemoryService } from './serviceMemories'
import { MemoryReader } from './MemoryReader'
import { useBookmarkedMemories } from './MemoryBookmarks'
import { useBrowserBackStep } from './mobile/back'
import { AutomaticMemoryControls } from './AutomaticMemoryControls'
import { MemoryAccess } from './MemoryAccess'
import { useFeatureRequest } from './auth/FeatureConsent'
import { letterMessage, unreadReplies, type LetterService, type LetterSnapshot } from './serviceLetters'
import type {ReminderService,ReminderSetting} from './serviceReminders'
import type {MemoryImportService} from './serviceMemoryImports'

function focusReply(list: HTMLElement | null, letterId: string) {
  const target = Array.from(list?.querySelectorAll<HTMLElement>('[data-letter-reply]') ?? [])
    .find(element => element.dataset.letterReply === letterId)
  if (!target) return false
  target.scrollIntoView({ block: 'start' })
  target.focus({ preventScroll: true })
  return true
}

// A letter's heading can be visible even when its answer is many screens away.
// Require the actual reply text to stay in the foreground through a short pause.
type UnreadReply = { letterId: string; id: string }
function watchReplyBodies(list: HTMLElement, unread: UnreadReply[], seen: ReadonlySet<string>, onSeen: (ids: string[]) => void) {
  const byLetter = new Map(unread.filter(reply => !seen.has(reply.id)).map(reply => [reply.letterId, reply.id]))
  if (!byLetter.size) return
  const candidates = new Map<HTMLElement, string>()
  for (const reply of list.querySelectorAll<HTMLElement>('[data-letter-reply]')) {
    const id = byLetter.get(reply.dataset.letterReply ?? '')
    const body = reply.querySelector<HTMLElement>('[data-reply-body]')
    if (id && body) candidates.set(body, id)
  }
  const visible = new Set<HTMLElement>()
  const since = new Map<HTMLElement, { top: number; time: number }>()
  const observer = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
    for (const entry of entries) {
      const body = entry.target as HTMLElement
      if (entry.isIntersecting) visible.add(body)
      else { visible.delete(body); since.delete(body) }
    }
  }) : undefined
  for (const body of candidates.keys()) {
    if (observer) observer.observe(body)
    else visible.add(body)
  }
  const reset = () => since.clear()
  // A long reply may stay intersecting throughout a swipe. Also check the
  // unclipped body position for layout shifts that don't fire a scroll event.
  const viewport = list.parentElement
  viewport?.addEventListener('scroll', reset, { passive: true })
  document.addEventListener('visibilitychange', reset)
  window.addEventListener('blur', reset)
  const timer = window.setInterval(() => {
    if (!viewport || !visible.size || document.visibilityState !== 'visible' || !document.hasFocus() || list.closest('[inert]')) return reset()
    const bounds = viewport.getBoundingClientRect()
    const ids: string[] = []
    const now = performance.now()
    for (const body of visible) {
      const rect = body.getBoundingClientRect()
      const top = Math.max(rect.top, bounds.top, 0)
      const bottom = Math.min(rect.bottom, bounds.bottom, window.innerHeight)
      if (bottom <= top || bottom - top < Math.min(64, rect.height * .8) ||
        !body.contains(document.elementFromPoint((rect.left + rect.right) / 2, (top + bottom) / 2))) {
        since.delete(body)
        continue
      }
      const start = since.get(body)
      if (!start || Math.abs(rect.top - start.top) > 1) since.set(body, { top: rect.top, time: now })
      else if (now - start.time >= 650) ids.push(candidates.get(body)!)
    }
    if (ids.length) onSeen(ids)
  }, 250)
  return () => {
    window.clearInterval(timer)
    observer?.disconnect()
    viewport?.removeEventListener('scroll', reset)
    window.removeEventListener('blur', reset)
    document.removeEventListener('visibilitychange', reset)
  }
}

function useLetterReading(open: boolean, covered: boolean, unread: UnreadReply[], service?: LetterService, snapshot?: LetterSnapshot, initialId?: string) {
  const list = useRef<HTMLDivElement>(null)
  const focused = useRef<string | undefined>(undefined)
  const [seen, setSeen] = useState<ReadonlySet<string>>(() => new Set())
  const next = unread.find(reply => !seen.has(reply.id))
  const active = open && !covered
  useEffect(() => {
    if (!open || snapshot?.status === 'error') setSeen(current => current.size ? new Set() : current)
  }, [open, snapshot?.status])
  useEffect(() => {
    if (!active || !initialId || focused.current === initialId) return
    const frame = requestAnimationFrame(() => {
      if (focusReply(list.current, initialId)) focused.current = initialId
    })
    return () => cancelAnimationFrame(frame)
  }, [active, initialId])
  useEffect(() => {
    if (!active || !list.current || !unread.length || (service && snapshot?.status !== 'ready')) return
    if (service && snapshot && seen.size) void service.markRead(snapshot, seen)
    return watchReplyBodies(list.current, unread, seen, ids => setSeen(previous => new Set([...previous, ...ids])))
  }, [active, service, snapshot, unread, seen])
  return {
    list, seen, next, count: unread.length,
    jump: () => { if (next) focusReply(list.current, next.letterId) },
    markAll: () => setSeen(new Set(unread.map(reply => reply.id))),
  }
}

/* ------------------------------------------------------------------ *
 * 资料卡：像微信的联系人页。会话之外的一切——TA 的空间、记忆、信匣、
 * 时光、所在世界与设置——都从这里进入。
 * ------------------------------------------------------------------ */

export function Profile({ person, people, posts, voiceService, large, readAloud, giftOwner, onGift, onBack, onChat, onCall, onSpace, onWorld, onUpdate, onDelete, onEcho, onToggleLarge, onToggleRead, serviceAccount = false, managed, memoryService, letterService, letterSnapshot, initialLetterId, initialBookmarks, initialTime, reminderService,memoryImports }: {
  person: Person; people: Person[]; posts: Post[]; voiceService?: VoiceCallContext; large: boolean; readAloud: boolean; serviceAccount?: boolean; managed?: PersonManagement; memoryService?: MemoryService
  giftOwner: string; onGift: (options?: GiftOpenOptions) => void
  letterService?: LetterService; letterSnapshot?: LetterSnapshot; initialLetterId?: string; initialBookmarks?: boolean; initialTime?: boolean
  reminderService?:ReminderService
  memoryImports?:MemoryImportService
  onBack: () => void; onChat: () => void; onCall: (mode: 'voice' | 'video') => void; onSpace: () => void; onWorld: () => void
  onUpdate: (p: Partial<Person>) => void; onDelete: () => void; onEcho: (m: Memory) => void; onToggleLarge: () => void; onToggleRead: () => void
}) {
  const { t, lang } = useI18n()
  const night = useContext(NightCtx)
  useStatusTone(night ? 'light' : 'dark')
  const [toast, setToast] = useState<string | null>(null)
  useEffect(() => { if (!toast) return; const timer = window.setTimeout(() => setToast(null), 2400); return () => clearTimeout(timer) }, [toast])
  const unavailable = () => setToast(lang.startsWith('zh') ? '这项功能暂时无法使用，资料未作修改。' : 'This feature is not connected yet. Your information has not changed.')
  const [sheet, setSheet] = useState<null | 'mem' | 'letters' | 'time' | 'editTime' | 'gear' | 'story'>(
    initialLetterId ? 'letters' : initialBookmarks ? 'mem' : initialTime ? 'time' : null)
  const [bookmarksOnly, setBookmarksOnly] = useState(!!initialBookmarks)
  const bookmarks = useBookmarkedMemories(person)
  const bookmarkFilter = useRef<HTMLButtonElement>(null)
  const zh = lang.startsWith('zh')
  const [keep, setKeep] = useState(false)
  const [readingMemoryId, setReadingMemoryId] = useState<number | null>(null)
  const readingMemory = person.memories.find(memory => memory.id === readingMemoryId)
  useBrowserBackStep(sheet === 'mem')
  useEffect(() => {
    // A deleted or withdrawn item must not reopen when a subsequent refresh succeeds.
    if (readingMemoryId !== null && !readingMemory) setReadingMemoryId(null)
  }, [readingMemoryId, readingMemory])
  const memoryStatus = person.memoryReadState && person.memoryReadState !== 'ready'
  const [letter, setLetter] = useState<boolean | Memory>(false)
  const writeLetter = useRef<HTMLButtonElement>(null)
  const mine = posts.filter((p) => p.author === person.id).sort((a, b) => b.at - a.at)
  const thumbs = [...new Set(mine.flatMap(p => p.images.map(src => postPhotoSource(p, src, night))))].slice(0, 4)
  const letters = person.letters ?? []
  const containsInitialLetter = !!initialLetterId && letters.some(value => value.serverId === initialLetterId && value.reply)
  const reply = letters.some((l) => l.replyNew)
  const unread = useMemo(() => sheet !== 'letters' ? [] : serviceAccount
    ? letterSnapshot ? unreadReplies(letterSnapshot) : []
    : letters.filter(l => l.replyNew && l.reply).map(l => ({ letterId: String(l.id), id: String(l.id) })),
    [sheet, serviceAccount, letterSnapshot, serviceAccount ? undefined : person.letters])
  const requestLetterAccess = useFeatureRequest(person.serverId)
  const blockedInbox = serviceAccount && sheet === 'letters' && letterSnapshot?.error === 'LETTER_STORAGE_PERMISSION_REQUIRED'
    ? letterService : undefined
  const [reviewInbox, setReviewInbox] = useState<LetterService>()
  useEffect(() => {
    setReviewInbox(undefined)
    if (!blockedInbox) return
    const controller = new AbortController()
    let current = true
    void blockedInbox.needsStorageReview(controller).then(needed => {
      if (needed && current) setReviewInbox(blockedInbox)
    })
    return () => { current = false; controller.abort() }
  }, [blockedInbox])
  const inbox = useLetterReading(sheet === 'letters', !!letter || !!readingMemory, unread, letterService, letterSnapshot,
    containsInitialLetter ? initialLetterId : undefined)
  const closeLetter = () => {
    setLetter(false)
    requestAnimationFrame(() => writeLetter.current?.focus({ preventScroll: true }))
  }

  useEffect(() => {
    if (!serviceAccount && unread.some(value => inbox.seen.has(value.id))) {
      onUpdate({ letters: letters.map(l => inbox.seen.has(String(l.id)) ? { ...l, replyNew: false } : l) })
    }
  }, [serviceAccount, unread, inbox.seen])

  return (
    <div className={`person-profile absolute inset-0 overflow-hidden wb-${person.world}`}>
      <div className="contents" inert={!!letter || !!readingMemory || sheet === 'story'}>
      <div className="absolute inset-0 overflow-y-auto scroll-quiet">
        {/* 封面：TA 所在的世界 */}
        <div className="profile-cover relative overflow-hidden">
          <div className="absolute inset-x-0 top-[var(--app-status-height)] bottom-0">
            <WorldScene world={person.world} />
          </div>
          <div className="absolute inset-x-0 bottom-0 h-48" style={{ background: 'linear-gradient(to bottom, transparent, var(--profile-base) 92%)' }} />
        </div>

        <div className="relative -mt-[104px] px-6 max-[350px]:px-4">
          <div className="flex items-end gap-4 max-[350px]:gap-3">
            <Lens world={person.world} avatar={person.avatar} name={person.name} size={96} arcs={clarity(person)} glow />
            <div className="@container min-w-0 flex-1 pb-2">
              <div className="flex flex-wrap items-center gap-2">
                <h1 dir="auto" className={`min-w-0 max-w-full font-serif leading-tight text-ink [overflow-wrap:anywhere] ${person.name.length > 7 ? 'text-[clamp(24px,16cqi,30px)]' : 'text-[30px]'}`}>{person.name}</h1>
                <span className="shrink-0 whitespace-nowrap rounded-full bg-paper/85 px-px"><AiBadge label={t('common.ai')} /></span>
              </div>
              <div dir="auto" className="mt-2 text-[13.5px] text-ink-soft [overflow-wrap:anywhere]">{[person.relation, person.realName, person.years].filter(Boolean).join(' · ')}</div>
            </div>
          </div>
          {person.foundAt && <div className="mt-3 font-mono text-[10px] tracking-[0.16em] text-muted">{t('profile.found', { date: fmtFullDate(lang, person.foundAt) })}</div>}
        </div>

        <div className="profile-rows px-5 mt-6 space-y-3 pb-[calc(120px+var(--app-safe-bottom))]">
          <button onClick={onSpace} className="w-full flex items-center gap-3 rounded-2xl glass-light px-4 py-3.5 text-left active:scale-[0.99] transition-transform">
            <span className="h-10 w-10 shrink-0 rounded-xl bg-sun/20 text-sun-deep flex items-center justify-center"><I.Space className="h-[22px] w-[22px]" /></span>
            <span className="flex-1 min-w-0 text-[15.5px] text-ink">{t('profile.space')}</span>
            <span className="flex min-w-0 max-w-[40%] shrink gap-1">{(thumbs.length ? thumbs : [worldPreview(person.world, night)]).map((src, i) => <img key={i} src={src} alt="" className="w-12 min-w-0 aspect-square rounded-lg object-cover ring-1 ring-black/5" />)}</span>
            <I.Chevron className="h-4 w-4 shrink-0 text-muted" />
          </button>
          <div className="rounded-2xl glass-light divide-y divide-line overflow-hidden">
            <PRow icon={I.Story} label={lang.startsWith('zh') ? '你写的人物故事' : 'Your original story'} value={lang.startsWith('zh') ? '原文' : ''} onClick={() => setSheet('story')} />
            <PRow icon={I.Keep} label={t('profile.memories')} value={memoryStatus ? '—' : String(person.memories.length)} onClick={() => setSheet('mem')} />
            <PRow icon={I.Mail} label={t('profile.letters')} value={reply ? t('profile.reply') : serviceAccount && letterSnapshot?.status !== 'ready' ? '—' : String(letters.length)} accent={reply} onClick={() => setSheet('letters')} />
            <GiftProfile owner={giftOwner} person={person} onOpen={onGift} enabled={!serviceAccount} />
            <PRow icon={I.Calendar} label={t('profile.time')} value={person.birthday ?? person.years ?? ''} onClick={() => setSheet('time')} />
            <PRow icon={I.Atlas} label={t('profile.world')} value={t(`world.${person.world}`)} onClick={onWorld} />
          </div>
          <div className="rounded-2xl glass-light overflow-hidden">
            <PRow icon={I.Gear} label={t('profile.more')} value="" onClick={() => setSheet('gear')} />
          </div>
        </div>
      </div>

      {/* 顶部操作 */}
      <div className="absolute inset-x-0 top-0 h-[var(--app-status-height)] pointer-events-none" style={{ background: 'var(--profile-base)' }} />
      <div className="absolute inset-x-0 top-0 pt-[calc(var(--app-status-height)+6px)] px-4 flex items-center justify-between text-ink pointer-events-none">
        <button onClick={onBack} aria-label={t('common.back')} className="pointer-events-auto h-12 w-12 flex items-center justify-center rounded-full bg-paper ring-1 ring-line active:scale-95 transition-transform"><I.Back className="h-5 w-5" /></button>
        <button onClick={() => setSheet('gear')} aria-label={t('profile.more')} className="pointer-events-auto h-11 w-11 flex items-center justify-center rounded-full bg-paper ring-1 ring-line active:scale-95 transition-transform"><I.More className="h-6 w-6" /></button>
      </div>

      {/* 底部：发消息 · 通话 */}
      <div className="profile-actions absolute inset-x-0 bottom-0 px-5 pt-6 flex gap-2.5" style={{ background: 'linear-gradient(to bottom, transparent, var(--profile-base) 36%)' }}>
        <button onClick={onChat} className="flex-1 h-14 rounded-full btn-dark text-[16.5px] font-semibold tracking-[0.08em] inline-flex items-center justify-center gap-2 active:scale-[0.98] transition-transform shadow-[0_16px_36px_-18px_rgba(52,66,122,0.7)]"><I.Meet className="h-[22px] w-[22px]" weight="fill" />{t('profile.message')}</button>
        <button onClick={() => onCall('voice')} aria-label={serviceAccount ? undefined : t('profile.call')} className="h-14 min-w-14 px-1 rounded-full glass-light text-ink flex flex-col items-center justify-center active:scale-95 transition-transform"><I.Phone className="h-6 w-6" />{serviceAccount && <span className="text-[11px]"><CallEntry service={voiceService} compact /></span>}</button>
        <button onClick={() => onCall('video')} aria-label={t(serviceAccount ? (person.avatar ? 'act.photoAndVideoReminder' : 'act.videoReminder') : 'profile.video')} className="h-14 min-w-14 px-1 rounded-full glass-light text-ink flex flex-col items-center justify-center active:scale-95 transition-transform"><I.Video className="h-6 w-6" />{serviceAccount && <span className="text-[11px]">{person.avatar ? (lang.startsWith('zh') ? '照片与提醒' : 'Photo / alert') : t('act.videoReminderShort')}</span>}</button>
      </div>

      {sheet === 'mem' && (
        <Sheet tall onClose={() => setSheet(null)} title={t('profile.memories')}>
          {(bookmarks.enabled || bookmarksOnly) && <div role="group" className="memory-filters" aria-label={zh ? '筛选记忆' : 'Filter memories'}>
            <button type="button" aria-pressed={!bookmarksOnly} onClick={() => setBookmarksOnly(false)}>
              {zh ? '全部' : 'All'}
            </button>
            <button ref={bookmarkFilter} type="button" aria-pressed={bookmarksOnly} onClick={() => setBookmarksOnly(true)}>
              <I.Keep weight={bookmarksOnly ? 'fill' : 'regular'} />{zh ? '本机书签' : 'Bookmarks'}
              {!memoryStatus && bookmarks.enabled && !bookmarks.unavailable && <span>{bookmarks.memories.length}</span>}
            </button>
          </div>}
          {memoryStatus && <MemoryAccess person={person} bookmarks={bookmarksOnly} count={bookmarks.savedCount} />}
          {!bookmarksOnly && (!memoryStatus || person.memoryReadState === 'error') && <button onClick={() => setKeep(true)} className="w-full h-12 rounded-2xl border border-dashed border-line text-[14.5px] text-ink-soft inline-flex items-center justify-center gap-2 active:bg-black/[0.03]"><I.Keep className="h-[18px] w-[18px] text-sun-deep" />{t('space.keep')}</button>}
          {!memoryStatus && !bookmarksOnly && memoryService && person.serverId && <div className="mt-3">
            <AutomaticMemoryControls personId={person.serverId} service={memoryService} />
          </div>}
          <div className="mt-3 space-y-3">
            {memoryStatus ? null : bookmarksOnly ? <p role="status" className="text-[13px] leading-relaxed text-ink-soft">
              {(!bookmarks.enabled || bookmarks.unavailable
                ? (zh ? '暂时无法读取本机书签。' : 'Device bookmarks are unavailable.')
                : bookmarks.memories.length
                  ? (zh ? '书签仅保存在这台设备上，最近标记的排在前面。' : 'Bookmarks stay on this device, newest first.')
                  : (zh ? '这里还没有书签。在「全部」中打开一段记忆，点「加书签」就能在这里找到它。'
                    : 'No bookmarks yet. Open a memory in All and tap Bookmark to find it here.'))}
            </p> : person.memories.length === 0 && <p role="status" className="py-3 text-center text-[13px] text-muted">{t('space.mem.empty')}</p>}
            {(bookmarksOnly ? bookmarks.memories : person.memories).map(m => (
              <button type="button" key={m.id} onClick={() => setReadingMemoryId(m.id)}
                className="memory-directory-entry w-full rounded-2xl glass-light px-4 py-3.5 text-left">
                <span className="flex gap-2 items-start">
                  <span className="min-w-0 flex-1 font-serif text-[18px] text-ink [overflow-wrap:anywhere]">{m.title}</span>
                  {bookmarks.memories.includes(m)
                    ? <span role="img" aria-label={zh ? '已加书签' : 'Bookmarked'}><I.Keep weight="fill" className="h-5 w-5 text-sky-deep" /></span>
                    : <I.Chevron className="mt-1 h-4 w-4 shrink-0 text-muted" />}
                </span>
                <span className={`mt-1 text-[14.5px] leading-relaxed text-ink-soft whitespace-pre-wrap [overflow-wrap:anywhere] ${bookmarksOnly ? 'line-clamp-3' : 'block'}`}>{m.body}</span>
              </button>
            ))}
          </div>
          {keep && <MemorySheet title={t('keep.title')} draft={{ id: 0, title: '', body: '' }} editing onClose={() => setKeep(false)}
            onConfirm={async (m) => {
              if (serviceAccount) {
                if (!memoryService || !person.serverId) { unavailable(); return false }
                const saved = await memoryService.save(person.serverId, m)
                if (saved) setReadingMemoryId(saved.id)
                return !!saved
              }
              const kept = { ...m, id: nid() }; onUpdate({ memories: [kept, ...person.memories] }); onEcho(kept); setKeep(false)
            }} />}
        </Sheet>
      )}
      {sheet === 'letters' && (
        <Sheet tall onClose={() => setSheet(null)}
          footer={letterSnapshot?.readError ? <p role="status" className="text-center text-[13px] text-ink-soft">{lang.startsWith('zh') ? '暂时无法确认已读状态，稍后会自动重试。' : 'The read status is not confirmed yet. It will retry automatically.'}</p> : undefined}
          title={<div className="flex items-center gap-3">
          {t('profile.letters')}
          {inbox.next && <button type="button" onClick={inbox.jump}
            aria-label={lang.startsWith('zh') ? `查看下一封未读回信，还有 ${inbox.count} 封未读` : `Go to next unread reply, ${inbox.count} unread`}
            className="inline-flex min-h-11 items-center gap-1 font-sans text-[13px] text-sky-deep">
            {inbox.seen.size ? (lang.startsWith('zh') ? '下一封未读' : 'Next unread')
              : lang.startsWith('zh') ? `${inbox.count} 封未读` : `${inbox.count} unread`}<I.Chevron className="h-3.5 w-3.5" />
          </button>}
        </div>}>
          <button ref={writeLetter} onClick={() => setLetter(true)} className="w-full h-12 rounded-full btn-dark text-[15.5px] font-medium inline-flex items-center justify-center gap-2 active:scale-[0.98] transition-transform"><I.Mail className="h-[19px] w-[19px]" weight="fill" />{t('space.write')}</button>
          {inbox.count > 1 && <button type="button" onClick={inbox.markAll} disabled={serviceAccount && (letterSnapshot?.status !== 'ready' || !!letterSnapshot.readError)}
            className="ml-auto block min-h-11 text-[13px] text-ink-soft disabled:opacity-50">
            {lang.startsWith('zh') ? '全部标为已读' : 'Mark all as read'}
          </button>}
          <div ref={inbox.list} className="mt-4 space-y-4">
            {serviceAccount && !letters.length && letterSnapshot?.status !== 'ready' && <p role="status" className="py-3 text-center text-[13px] text-muted">{letterSnapshot?.status === 'error' ? letterMessage(letterSnapshot.error, lang.startsWith('zh'), 'read') : lang.startsWith('zh') ? '正在读取信匣…' : 'Loading the letterbox…'}</p>}
            {blockedInbox && reviewInbox === blockedInbox &&
              <button type="button" className="min-h-11 w-full text-sm text-sky-deep" onClick={async () => {
                if (await requestLetterAccess('letterAccess', 'review')) await blockedInbox.refresh()
              }}>{lang.startsWith('zh') ? '查看以前的信' : 'Access earlier letters'}</button>}
            {(!serviceAccount || letterSnapshot?.status === 'ready') && letters.length === 0 && <p className="py-3 text-center text-[13px] text-muted">{t('space.letters.empty')}</p>}
            {initialLetterId && letterSnapshot?.status === 'ready' && !containsInitialLetter && <p role="status" className="py-2 text-center text-[13px] text-muted">{lang.startsWith('zh') ? '这封回信已无法打开。' : 'This reply is no longer available.'}</p>}
            {letters.map(l => {
              const binding = l.sourceMemory
              const source = memoryService && binding
                ? person.memories.find(memory => memory.serverId === binding.id && memory.serverVersion === binding.version)
                : undefined
              const onReadSource = source ? () => setReadingMemoryId(source.id) : undefined
              return initialLetterId && l.serverId === initialLetterId
                ? <div key={l.id} className="space-y-3">
                  <LetterCard l={l} person={person} onReadSource={onReadSource} />
                  <button type="button" onClick={onChat} className="w-full min-h-11 rounded-full glass-light text-[14px] text-ink">{lang.startsWith('zh') ? '继续聊聊' : 'Continue chatting'}</button>
                </div>
                : <LetterCard key={l.id} l={l} person={person} onReadSource={onReadSource} />
            })}
          </div>
        </Sheet>
      )}
      {sheet === 'time' && (
        <Sheet onClose={() => setSheet(null)} title={t('profile.time')}>
          <div className="rounded-2xl glass-light divide-y divide-line overflow-hidden">
            {person.foundAt && <Row k={t('profile.found', { date: '' }).trim()} v={fmtFullDate(lang, person.foundAt)} />}
            {person.birthday && <Row k={t('space.time.birthday')} v={person.birthday} />}
            {person.years && <Row k={t('space.time.years')} v={person.years} />}
            {person.place && <Row k={t('space.time.place')} v={person.place} />}
          </div>
          {(!serviceAccount || managed) && <button type="button" className="min-h-12 w-full text-sm font-medium text-sky-deep" onClick={() => setSheet('editTime')}>
            {zh ? '编辑时间与地点' : 'Edit dates and places'}
          </button>}
          {serviceAccount?<PersonReminder personId={person.serverId} service={reminderService}/>:<div className="mt-3 rounded-2xl glass-light overflow-hidden"><Switch on={!!person.remind} onToggle={() => onUpdate({ remind: !person.remind })} label={t('space.time.remind')} desc={t('space.time.remind.desc')} /></div>}
        </Sheet>
      )}
      {sheet === 'editTime' && (!serviceAccount || managed) && <EditProfile person={person} managed={serviceAccount ? managed : undefined}
        onBusyChange={() => {}} onClose={() => setSheet('time')}
        onSave={patch => { onUpdate(patch); setSheet('time'); setToast(t('gear.saved')) }}
        onSaved={() => { setSheet('time'); setToast(t('gear.saved')) }} />}
      {sheet === 'gear' && <GearSheet voiceOwner={giftOwner} managed={serviceAccount ? managed : undefined} serviceAccount={serviceAccount} memoryImports={memoryImports} person={person} people={people} large={large} readAloud={readAloud} onClose={() => setSheet(null)} onUpdate={onUpdate} onDelete={onDelete} onToggleLarge={onToggleLarge} onToggleRead={onToggleRead} />}
      </div>
      {sheet === 'story' && <PersonStoryReader person={person} managed={managed} serviceAccount={serviceAccount} onClose={() => setSheet(null)} />}
      {toast && <Toast text={toast} />}
      {readingMemory && <MemoryReader memory={readingMemory} personName={person.name} personId={person.serverId} service={memoryService} onClose={() => {
        setReadingMemoryId(null)
        if (bookmarksOnly && !bookmarks.memories.includes(readingMemory)) {
          requestAnimationFrame(() => bookmarkFilter.current?.focus({ preventScroll: true }))
        }
      }} onWriteLetter={letterService ? setLetter : undefined} />}
      {letter && <LetterComposer serviceAccount={serviceAccount} service={letterService} person={person} draftOwner={giftOwner} memory={typeof letter === 'object' ? letter : undefined} onClose={closeLetter} onSent={(l) => onUpdate({ letters: [l, ...letters] })} />}
    </div>
  )
}

function PersonReminder({personId,service}:{personId?:string;service?:ReminderService}){
 const {t,lang}=useI18n(),zh=lang.startsWith('zh')
 const [loaded,setLoaded]=useState<{service:ReminderService;value:ReminderSetting}>(),[busy,setBusy]=useState(false),[error,setError]=useState(''),[pending,setPending]=useState<boolean>()
 const binding=useRef({service,personId});binding.current={service,personId}
 const revision=useRef(0),active=useRef(true)
 const value=loaded&&loaded.service===service&&loaded.value.personId===personId?loaded.value:undefined
 const live=(generation:number)=>active.current&&revision.current===generation&&binding.current.service===service&&binding.current.personId===personId
 async function load(generation=revision.current){
  if(!service||!personId)return
  setBusy(true);setError('')
  try{const result=await service.setting(personId);if(live(generation))setLoaded({service,value:result})}
  catch{if(live(generation))setError(zh?'暂时无法加载提醒设置，请重试。':'Reminder settings could not be loaded. Please retry.')}
  finally{if(live(generation))setBusy(false)}
 }
 useEffect(()=>{active.current=true;const generation=++revision.current;setLoaded(undefined);setPending(undefined);void load(generation);return()=>{active.current=false;revision.current++}},[service,personId])
 async function toggle(enabled:boolean){
  if(!service||!value||busy)return
  const generation=revision.current;setBusy(true);setError('')
  try{const result=await service.set(value,enabled);if(live(generation)){setLoaded({service,value:result});setPending(undefined)}}
  catch(failure){
   if(!live(generation))return
   const problem=failure as {code?:string;pendingEnabled?:boolean}
   setPending(typeof problem.pendingEnabled==='boolean'?problem.pendingEnabled:undefined)
   if(problem.code==='VERSION_CONFLICT'){
    try{const result=await service.setting(value.personId);if(live(generation))setLoaded({service,value:result})}catch{/* Keep the last confirmed setting until it can be refreshed. */}
   }
   if(live(generation))setError(problem.code==='VERSION_CONFLICT'
    ?zh?'提醒设置已在另一处修改，请先刷新设置，再重新选择。':'Reminder settings changed elsewhere. Refresh them, then choose again.'
    :typeof problem.pendingEnabled==='boolean'
     ?zh?'还没能确认是否修改成功，请点击「重试保存」。':'We could not confirm whether the change was saved. Select Retry saving.'
     :zh?'这次修改未能完成，请刷新设置后再试。':'This change could not be completed. Refresh the settings and try again.')
  }finally{if(live(generation))setBusy(false)}
 }
 return <div className="mt-3 rounded-2xl glass-light overflow-hidden">
  {value?<div inert={busy||pending!==undefined}><Switch on={value.enabled} onToggle={()=>void toggle(!value.enabled)} label={t('space.time.remind')} desc={busy?(zh?'正在保存…':'Saving…'):t('space.time.remind.desc')}/></div>
   :<p role="status" className="px-4 py-3 text-[13px] text-ink-soft">{busy?zh?'正在加载提醒设置…':'Loading reminder settings…':zh?'提醒设置暂时不可用。':'Reminder settings are unavailable right now.'}</p>}
  {error&&<p role="status" className="px-4 pb-3 text-[13px] text-ink-soft">{error} <button disabled={busy} className="underline" onClick={()=>pending!==undefined?void toggle(pending):void load()}>{pending!==undefined?zh?'重试保存':'Retry saving':zh?'刷新设置':'Refresh settings'}</button></p>}
 </div>
}

function PRow({ icon: Icon, label, value, onClick, accent }: { icon: (p: IP) => React.ReactElement; label: string; value: string; onClick: () => void; accent?: boolean }) {
  return (
    <button type="button" onClick={onClick} className="w-full flex items-center gap-3 px-4 py-3.5 text-left active:bg-black/[0.03]">
      <span className="h-9 w-9 shrink-0 rounded-xl bg-sky/12 text-sky-deep flex items-center justify-center"><Icon className="h-5 w-5" /></span>
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere] text-[15.5px] text-ink">{label}</span>
      {value && <span className={`min-w-0 max-w-[46%] text-right [overflow-wrap:anywhere] text-[13.5px] ${accent ? 'text-sun-deep font-medium' : 'text-muted'}`}>{value}</span>}
      <I.Chevron className="h-4 w-4 shrink-0 text-muted" />
    </button>
  )
}
