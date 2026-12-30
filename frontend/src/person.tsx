import { SafetySupport } from './SafetySupport'
import { needsCurrentSelfHarmSupport } from '../../backend/runtime/companion-safety.mjs'
import { useDirectVoice, serviceVoiceMessagesEnabled } from './useDirectVoice'
import { useServiceChatVoices } from './serviceChatVoices'
import { offlineModels, localChat, splitModels, stopReading, readOffline, referenceKey } from './mobile/offlineModels'
import { roleVoice, type VoiceProfile } from './mobile/roleVoice'
import { CHAT_AVATAR_SIZE, CHAT_BACK_SIZE } from './mobile/layout'
import { isChatRecording } from './mobile/audioFocus'
import { MemorySheet, type MemoryConfirmation } from './MemorySheet'
import { useMemoryDraft } from './sessionDrafts'
import { mediaReviewMessage } from './serviceMedia'
import {useContentReports} from './ContentReports'
import {browserRecognition,startVoiceInput,VoiceInputError} from './voiceInput'
import { PrivatePhoto, type ReadPrivatePhoto } from './PrivatePhoto'
import type { PhotoChoice } from './servicePersonPhotos'
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { Gift } from '@phosphor-icons/react'
import {
  useI18n, STORY_IMG, lg, fmtTime, fmtDate, fmtDuration, speechLang, quickReplies, buildReply, photoReply, callLines,
  isZh, type Lang, type WorldId,
} from './i18n'
import { nid, fileToDataUrl, nextMorning, isTomorrow, type Letter, type Memory, type Msg, type Person } from './model'
import { useConversationDraft, useConversationHistory } from './conversationHistory'
import { pendingPreviewReply } from './previewReplies'
import { useServiceConversation, type ServiceConversation } from './serviceConversations'
import {useVoiceCall,useVoiceCallRecords,type VoiceCallContext} from './voiceCalls'
import { OfflineTranscript } from './mobile/OfflineTranscript'
import {VoiceCallsPermission} from './auth/AiTextPermission'
import { PrivacyStatement } from './auth/PrivacyStatement'
import { useFeatureRequest } from './auth/FeatureConsent'
import { StoryReview } from './world/StoryControls'
import { EncounterReview } from './world/encounter-review'
import { ContextSheet } from './mobile/ContextSheet'
import {EncounterChatTurn, useEncounterChat} from './world/EncounterChat'
import { useThreadScroll } from './useThreadScroll'
import { replyParts, revealReply } from './chatReplyRhythm'
import { letterMessage, letterView, type LetterDraft, type LetterService } from './serviceLetters'
import { WORLDS, WorldScene, HorizonSignal, Arrival, LetterGlyph } from './worlds'
import { DeepField, Lens, ArcRing } from './fx'
import { I, Sheet, Toast, Switch, AiBadge, haptic, chime, fxPrefs, useStatusTone, NightCtx } from './ui'
import type { Rect } from './home'
import { GiftMessageCard } from './gifts/GiftMessageCard'
import type { GiftOpenOptions } from './gifts/types'
import { useNativeBack } from './mobile/back'
import { MemoryReader } from './MemoryReader'
import { CallEntry, CallInterestSheet } from './CallInterestSheet'
import { ChatReplySpeech } from './ChatReplySpeech'
import { MemoryCandidateError, type MemoryCandidateBinding, type MemoryService, type MemorySource } from './serviceMemories'
import './chat-theme.css'
import './gather-theme.css'

export { MemorySheet }

/* ------------------------------------------------------------------ *
 * 人物页：说话 / 空间 是同一个世界的两种镜头距离
 * ------------------------------------------------------------------ */

function ChatReadNotice({ remote, draft, review }: {
  remote: ReturnType<typeof useServiceConversation>
  draft: string
  review: ReturnType<typeof useFeatureRequest>
}) {
  const { lang } = useI18n()
  const zh = isZh(lang)
  const state = remote.historyState
  if (!remote.historyPaused && state !== 'reconnecting') return null
  const storage = state === 'permission'
  const message = storage ? (zh ? '对话暂不可读，请查看文字保存范围。' : 'Can’t read chats yet. Check private text storage.')
    : state === 'reauth' ? (zh ? '正在核实登录状态。' : 'Checking your sign-in.')
    : state === 'reconnecting' ? (zh ? '正在重新连接对话…' : 'Reconnecting to chat…')
    : (zh ? '这段对话目前不可用。' : 'This conversation is unavailable.')
  return <div id="chat-read-availability" className="flex flex-wrap items-center gap-x-2 px-2 text-[13px] leading-relaxed text-ink-soft">
    <p className="min-w-[9rem] flex-1 py-1" role="status">{message}
      {draft.trim() && !remote.retryText && (zh ? ' 输入保留在这里。' : ' Your draft is still here.')}</p>
    {storage && <button type="button" className="min-h-12 font-medium text-sky-deep" onClick={() => void review('storyAccess', 'review')}>
      {zh ? '查看说明' : 'Review storage'}
    </button>}
  </div>
}

export function speak(text: string, lang: Lang, profile?: VoiceProfile & { localId?: string }, onError?: () => void, owner?: string) {
  if (isChatRecording()) return
  if (offlineModels) return readOffline(text, speechLang(lang), onError, { ...roleVoice(profile), referenceKey: referenceKey(owner, profile?.localId) })
  try {
    const synth = window.speechSynthesis; if (!synth) return
    stopReading()
    const u = new SpeechSynthesisUtterance(text); u.lang = speechLang(lang); u.rate = 0.95
    synth.speak(u)
  } catch { /* 原型环境可能不支持 */ }
}
export function PersonSpace({ returnKey, person, people, chat, draftOwner, origin, landed, startCall, captureOperationId, captureRequestId, onCaptureConsumed, focusMessageId, memoryContext, backdrop, onDismissMemoryContext, readAloud, onBack, onUpdate, onPersistChat, onGather, onGift, onReceivedGift, onProfile, onEcho, serviceAccount = false, serviceConversation, memoryService, letterService, managed }: {
  returnKey?: object
  person: Person; people: Person[]; chat?: Msg[]; draftOwner: string; origin?: Rect; landed?: boolean | 'connected'; startCall?: 'voice' | 'video'; focusMessageId?: number; readAloud: boolean
  memoryContext?: Memory; onDismissMemoryContext?: () => void; serviceAccount?: boolean; serviceConversation?: ServiceConversation; memoryService?: MemoryService; letterService?: LetterService
  managed?: PersonManagement
  backdrop?: string
  captureOperationId?: string; captureRequestId?: string; onCaptureConsumed?: (requestId: string) => void
  onBack: () => void; onUpdate: (p: Partial<Person>) => void; onPersistChat: (m: Msg[], saveNow?: boolean) => boolean | void
  onGather: () => void; onGift: (options?: GiftOpenOptions) => void; onReceivedGift: (id: string) => void; onProfile: () => void; onEcho: (m: Memory) => void
}) {
  const { t, lang } = useI18n()
  const night = useContext(NightCtx)
  useStatusTone(night ? 'light' : 'dark')
  const w = WORLDS[person.world]
  const [letter, setLetter] = useState<boolean | Memory>(false)
  const [storyOpen, setStoryOpen] = useState(false)
  const [details, setDetails] = useState(false)
  const detailsTitle = isZh(lang) ? '聊天详情' : 'Chat details'
  const [failedBackdrop, setFailedBackdrop] = useState<string>()
  const self = useRef<HTMLDivElement>(null)
  const neighbors = people.filter((p) => p.world === person.world && p.id !== person.id)

  /* 透镜原地展开 */
  useLayoutEffect(() => {
    if (!origin || landed || !self.current || fxPrefs.calm || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    self.current.animate([{ clipPath: `circle(${origin.r}px at ${origin.x}px ${origin.y}px)` }, { clipPath: `circle(150% at ${origin.x}px ${origin.y}px)` }], { duration: 275, easing: 'cubic-bezier(0.16,1,0.3,1)' })
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const back = () => {
    window.speechSynthesis?.cancel()
    if (!origin || !self.current || fxPrefs.calm || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { onBack(); return }
    const a = self.current.animate([{ clipPath: `circle(150% at ${origin.x}px ${origin.y}px)` }, { clipPath: `circle(${origin.r}px at ${origin.x}px ${origin.y}px)` }], { duration: 205, easing: 'cubic-bezier(0.7,0,0.84,0)', fill: 'forwards' })
    a.onfinish = onBack
  }
  // The connecting lens is already at its final size. Keep that portrait
  // visible while the scenery and conversation behind it appear.
  const connected = landed === 'connected'
  const fadeIn = connected ? 'animate-fade' : ''
  const enter = origin && !landed ? 'rise-in' : landed === true ? 'animate-fade' : ''

  return (
    <div ref={self} className={`person-space absolute inset-0 overflow-hidden wb-${person.world} ${landed === true ? 'animate-fade' : ''}`} style={{ background: 'var(--chat-surface)' }}>
      {/* 世界远景：只作为会话的氛围 */}
      <div className={`chat-scene absolute inset-x-0 overflow-hidden ${fadeIn}`} aria-hidden>
        <div className="chat-scene-view absolute inset-0">
          {backdrop && failedBackdrop !== backdrop
            ? <img alt="" src={backdrop} className="h-full w-full object-cover" referrerPolicy="no-referrer" onError={() => setFailedBackdrop(backdrop)} />
            : <WorldScene world={person.world} />}
        </div>
        <div className="chat-scene-shade absolute inset-x-0 bottom-0" />
      </div>

      <header inert={!!letter || storyOpen || details} className={`chat-header direct-chat-header relative z-30 ${enter}`} style={{ animationDuration: '.18s' }}>
        <div className="chat-topbar direct-chat-row rounded-[22px]">
          <button onClick={back} aria-label={t('common.back')} className={`chat-header-action ${CHAT_BACK_SIZE} flex items-center justify-center rounded-full text-ink-soft`}><I.Back className="h-[22px] w-[22px]" /></button>
          <button onClick={onProfile} aria-label={t('profile.view')} aria-description={t('talk.note')} className="chat-profile-link flex min-w-0 min-h-11 flex-1 items-center gap-1.5 rounded-2xl pr-2 text-left">
            <Lens world={person.world} avatar={person.avatar} name={person.name} size={CHAT_AVATAR_SIZE} dark={night} />
            <span className="ml-1 min-w-0 flex-1">
              <span className="flex items-center gap-1.5"><span className="min-w-0 font-semibold text-[17px] leading-tight text-ink truncate">{person.name}</span><AiBadge label={t('common.aiBadge')} /></span>
              <span className="chat-world-label block text-ink-soft truncate">{t(`world.${person.world}`)} · {w.code}</span>
            </span>
          </button>
          {(serviceAccount || person.sourceStory?.trim()) && <button type="button" onClick={() => setStoryOpen(true)} aria-label={isZh(lang) ? '查看你写的人物故事原文' : 'Read your original story'} className="chat-header-action min-h-11 shrink-0 rounded-full px-2 text-[13px] text-ink-soft">{isZh(lang) ? '故事原文' : 'Original story'}</button>}
          <button onClick={event => { event.currentTarget.focus({ preventScroll: true }); setDetails(true) }} aria-label={detailsTitle} aria-haspopup="dialog" className="chat-header-action h-12 w-12 shrink-0 flex items-center justify-center rounded-full text-ink-soft"><I.More className="h-[22px] w-[22px]" /></button>
        </div>
      </header>

      <div inert={!!letter || storyOpen || details} className={`absolute inset-x-0 bottom-0 top-[calc(var(--app-status-height)+66px)] ${fadeIn}`}>
        <TalkTab voiceSuspended={!!letter || storyOpen || details} returnKey={returnKey} serviceAccount={serviceAccount} serviceConversation={serviceConversation} memoryService={memoryService} person={person} neighbors={neighbors} initial={chat} draftOwner={draftOwner} focusMessageId={focusMessageId} readAloud={readAloud} onUpdate={onUpdate} onPersist={onPersistChat} overlayRoot={self}
          memoryContext={memoryContext} onDismissMemoryContext={onDismissMemoryContext} captureOperationId={captureOperationId} captureRequestId={captureRequestId} onCaptureConsumed={onCaptureConsumed}
          onLetter={memory => setLetter(memory ?? true)} onGather={onGather} onGift={onGift} onReceivedGift={onReceivedGift} onProfile={onProfile} onEcho={onEcho} startCall={startCall} enter={enter} />
      </div>
      {details && <ContextSheet label={detailsTitle} className="chat-options-sheet" onClose={() => setDetails(false)}>
        <div className="px-5">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold">{detailsTitle}</h2>
            <button data-context-close className="grid size-11 place-items-center" aria-label={t('common.close')} onClick={() => setDetails(false)}><I.X /></button>
          </div>
          <button type="button" className="flex min-h-14 w-full items-center gap-3 text-left" onClick={() => { setDetails(false); onProfile() }}>
            <Lens world={person.world} avatar={person.avatar} name={person.name} size={36} />
            <span className="min-w-0 flex-1 truncate">{person.name}</span>
            <span className="text-sm text-ink-soft">{t('profile.view')}</span><I.Chevron className="size-4" />
          </button>
          <p className="my-3 text-sm leading-relaxed text-ink-soft">{t('talk.note')}</p>
          {serviceConversation && !serviceConversation.storyBranchId && person.serverId &&
            <EncounterReview context={{ accountId: serviceConversation.accountId, sessionId: serviceConversation.sessionId,
              personId: person.serverId, onUnauthorized: serviceConversation.onUnauthorized }} />}
        </div>
      </ContextSheet>}
      {storyOpen && <PersonStoryReader person={person} managed={managed} serviceAccount={serviceAccount} onClose={() => setStoryOpen(false)} />}
      {letter && <LetterComposer serviceAccount={serviceAccount} service={letterService} person={person} draftOwner={draftOwner} memory={typeof letter === 'object' ? letter : undefined} onClose={() => setLetter(false)} onSent={(l) => onUpdate({ letters: [l, ...(person.letters ?? [])] })} />}
    </div>
  )
}

/* ================================ 说话 ================================ */
type Fx = { id: number; x: number; h: number }

function MessageRow({ id, serverId, highlighted, children }: { id: number; serverId?: string; highlighted: boolean; children: React.ReactNode }) {
  return <div data-message-id={id} data-server-message-id={serverId} className={highlighted ? 'rounded-2xl bg-sun/20 outline-2 outline-sun/70' : undefined}>{children}</div>
}

const retryLabel = (zh: boolean) => zh ? '重试' : 'Retry'
const retryNotice = (zh: boolean, waiting = false) => waiting
  ? zh ? '服务暂时繁忙，原文已保留。稍后会自动核对是否发出。' : 'The service is busy. Your text is kept. We’ll check whether it was sent shortly.'
  : zh ? '还没确认是否发出。重试会沿用这条消息。' : 'Send not confirmed. Retry uses the same message.'

function TalkTab({ voiceSuspended, returnKey, person, neighbors, initial, draftOwner, focusMessageId, memoryContext, onDismissMemoryContext, readAloud, onUpdate, onPersist, onLetter, onGather, onGift, onReceivedGift, onProfile, onEcho, startCall, captureOperationId, captureRequestId, onCaptureConsumed, enter, overlayRoot, serviceAccount = false, serviceConversation, memoryService }: {
  returnKey?: object
  person: Person; neighbors: Person[]; initial?: Msg[]; draftOwner: string; focusMessageId?: number; readAloud: boolean; onUpdate: (p: Partial<Person>) => void; onPersist: (m: Msg[], saveNow?: boolean) => boolean | void
  onLetter: (memory?: Memory) => void; onGather: () => void; onGift: (options?: GiftOpenOptions) => void; onReceivedGift: (id: string) => void; onProfile: () => void; onEcho: (m: Memory) => void; startCall?: 'voice' | 'video'; enter: string
  voiceSuspended?: boolean
  overlayRoot: React.RefObject<HTMLDivElement | null>
  memoryContext?: Memory; onDismissMemoryContext?: () => void; serviceAccount?: boolean; serviceConversation?: ServiceConversation; memoryService?: MemoryService
  captureOperationId?: string; captureRequestId?: string; onCaptureConsumed?: (requestId: string) => void
}) {
  const { t, lang } = useI18n()
  const nowT = () => fmtTime(lang)
  const [demoThread, setThread] = useConversationHistory(serviceAccount ? undefined : initial, serviceAccount ? () => {} : onPersist, () => [
    { id: nid(), kind: 'note', text: t('talk.note') },
    ...(!serviceAccount && person.greeting?.trim() ? [{ id: nid(), kind: 'him', time: nowT(), text: person.greeting } as Msg] : []),
  ])
  const [draft, storeDraft, dictatedDraft] = useConversationDraft(draftOwner, serviceConversation?.storyBranchId?'story:'+serviceConversation.storyBranchId:serviceAccount ? person.serverId ?? person.id : person.id, serviceAccount)
  const device = serviceAccount && !serviceConversation?.storyBranchId && serviceConversation?.personId === person.serverId
    ? serviceConversation?.localThreads : undefined
  const arrivingReply = useRef<string | undefined>(undefined)
  const remote = useServiceConversation(serviceConversation, (message, liveTurn) => {
    arrivingReply.current = liveTurn ? message.serverId : undefined
    if (readAloud && !voiceSuspended && message.kind === 'him') speak(message.text, lang, person, undefined, draftOwner)
  }, text => {
    if (draft.trim() === text) {
      storeDraft('')
      if (person.serverId) device?.editDraft(person.serverId, '', false)
    }
  })
  const requestChatFeature = useFeatureRequest(remote.key)
  const encounterChat = useEncounterChat(serviceConversation, person.serverId, person.world)
  const consumedCaptures = useRef(new Set<string>())
  useEffect(() => {
    if (!captureOperationId || !captureRequestId || !serviceConversation?.chatCapture || serviceConversation.storyBranchId || !remote.conversationId || remote.loading || remote.sending || consumedCaptures.current.has(captureRequestId)) return
    consumedCaptures.current.add(captureRequestId); onCaptureConsumed?.(captureRequestId)
    void remote.resumeCapture(captureOperationId)
  }, [captureOperationId, captureRequestId, serviceConversation?.accountId, serviceConversation?.sessionId, serviceConversation?.personId, remote.conversationId, remote.loading, remote.sending])
  const voiceService=useMemo<VoiceCallContext|undefined>(()=>serviceConversation&&!serviceConversation.storyBranchId&&person.serverId?{accountId:serviceConversation.accountId,sessionId:serviceConversation.sessionId,personId:person.serverId,conversationId:remote.conversationId,onUnauthorized:serviceConversation.onUnauthorized,updates:serviceConversation.updates,emptyChecks:serviceConversation.recentThreads?.emptyChecks}:undefined,[serviceConversation?.accountId,serviceConversation?.sessionId,serviceConversation?.storyBranchId,serviceConversation?.recentThreads,serviceConversation?.updates,person.serverId,remote.conversationId])
  // A conversation id may come from an earlier visit. Let the current history
  // check finish before asking for secondary records or presenting their errors.
  const readHistory = remote.historyState === 'ready' || remote.historyState === 'reconnecting'
  const callHistory = useVoiceCallRecords(voiceService, readHistory ? remote.conversationId : undefined)
  const callRecords = callHistory.messages
  const voiceContext = serviceVoiceMessagesEnabled && voiceService && remote.conversationId ? { ...voiceService, conversationId: remote.conversationId } : undefined
  const voiceHistory = useServiceChatVoices(readHistory ? voiceContext : undefined, lang), voiceRecords = voiceHistory.messages
  const [note] = useState<Msg>(() => ({ id: nid(), kind: 'note', text: t('talk.note') }))
  const remoteEnabled = !!serviceConversation
  const thread = useMemo(() => {
    if (!remoteEnabled) return demoThread
    const timeline = [...remote.messages, ...callRecords, ...voiceRecords].sort((a, b) => (a.at ?? 0) - (b.at ?? 0))
    // Don't flash a new-chat introduction while a returning user's history is still loading.
    return !timeline.length && remote.historyState === 'ready' && !remote.loading ? [note] : timeline
  }, [remoteEnabled, note, remote.messages, remote.historyState, remote.loading, callRecords, voiceRecords, demoThread])
  const displayedDraft = serviceConversation ? remote.pendingText ?? draft : draft
  const branchPaused = !!serviceConversation?.storyBranchId && remote.canSend === false &&
    (remote.pendingText === undefined || !!remote.editRejectedText)
  const draftOnly = remote.historyPaused || branchPaused || (remote.replyNotice?.draftOnly(displayedDraft) &&
    !(remote.pendingText === undefined && encounterChat.canAsk(displayedDraft.trim())))
  const draftRevision = useRef(0)
  const readyForDraft = remote.historyState === 'ready' && !remote.loading && remote.pendingText === undefined
  useEffect(() => {
    if (!readyForDraft || !person.serverId || draft || draftRevision.current) return
    return device?.restoreDraft(person.serverId, saved => {
      if (!draftRevision.current) storeDraft(saved)
    })
  }, [device, person.serverId, readyForDraft, draft])
  const setDraft = (value: string, dictated = false) => {
    draftRevision.current++
    storeDraft(value, dictated)
    if (person.serverId) device?.editDraft(person.serverId, value, dictated)
  }
  const [demoTyping, setTyping] = useState(false)
  const expectedReplies = useRef(new Set<number>())
  const nextTyping = useMemo(() => {
    if (serviceAccount) return Infinity
    return demoThread.reduce((first, message) => {
      const reply = pendingPreviewReply(message)
      return reply ? Math.min(first, reply.at - 1150) : first
    }, Infinity)
  }, [demoThread, serviceAccount])
  useEffect(() => {
    setTyping(false)
    if (!Number.isFinite(nextTyping)) return
    const timer = window.setTimeout(() => setTyping(true), Math.max(0, nextTyping - Date.now()))
    return () => window.clearTimeout(timer)
  }, [nextTyping])
  useEffect(() => {
    if (serviceAccount) return
    const pendingIds = new Set<number>()
    for (const message of demoThread) {
      const pending = pendingPreviewReply(message)
      if (message.kind === 'me' && pending) pendingIds.add(pending.id)
      if (message.kind === 'him' && expectedReplies.current.has(message.id)) {
        haptic(6)
        if (readAloud && !voiceSuspended) speak(message.text, lang, person, undefined, draftOwner)
      }
    }
    expectedReplies.current = pendingIds
  }, [demoThread, serviceAccount, readAloud, lang])
  const typing = serviceConversation ? remote.typing : Number.isFinite(nextTyping) && demoTyping
  const replyLabel = serviceConversation && remote.replyProgress === 'offline'
    ? isZh(lang) ? '网络已断开，联网后自动查看回复' : 'Offline. Replies sync on reconnect.'
    : serviceConversation && remote.replyProgress === 'syncing'
      ? isZh(lang) ? '正在重新查看回复…' : 'Checking for a reply…'
      : serviceConversation && remote.replyProgress === 'waiting'
        ? isZh(lang) ? '等待回复…' : 'Waiting for a reply…'
        : typing ? t('talk.typing') : undefined
  const historyMask = replyLabel
    ? 'linear-gradient(to bottom, transparent 40px, #000 56px)'
    : 'linear-gradient(to bottom, transparent 0, #000 36px)'
  const [selected, setSelected] = useState<number | null>(null)
  const [panel, setPanel] = useState(false)
  const [voiceMode, setVoiceMode] = useState(false)
  const [speechNotice,setSpeechNotice]=useState(false),[speechAllowed,setSpeechAllowed]=useState(false),[voiceFinishing,setVoiceFinishing]=useState(false)
  const serviceVoice=useRef<ReturnType<typeof startVoiceInput>|null>(null),holdCanceled=useRef(false),holdStartY=useRef(0)
  type DictationInput = 'pointer' | 'keyboard' | 'toggle'
  const [hold, setHold] = useState<null | { input: DictationInput; cancel: boolean; text: string }>(null)
  const holdSession = useRef<{ input: DictationInput; pointerId?: number; finishing?: boolean } | null>(null)
  const canOpenCall = !serviceAccount || !!serviceConversation && !serviceConversation.storyBranchId
  const [call, setCall] = useState<null | 'voice' | 'video'>(canOpenCall ? startCall ?? null : null)
  const [voicePrimer, setVoicePrimer] = useState<{ service: VoiceCallContext; reviewPermission: boolean }>()
  const [previewCallPhoto, setPreviewCallPhoto] = useState(false)
  const [overlayTarget, setOverlayTarget] = useState<HTMLDivElement | null>(null)
  useEffect(() => { setOverlayTarget(overlayRoot.current) }, [overlayRoot])
  const [memDraft, setMemDraft] = useState<Memory | null>(null)
  const memoryBubble = useRef<HTMLButtonElement | null>(null)
  useLayoutEffect(() => {
    if (!memDraft || !overlayTarget) return
    const header = overlayTarget.querySelector<HTMLElement>(':scope > .chat-header')
    if (!header || header.hasAttribute('inert')) return
    header.setAttribute('inert', '')
    return () => header.removeAttribute('inert')
  }, [memDraft, overlayTarget])
  const memorySource = useRef<MemorySource | undefined>(undefined)
  const memoryOpening = useRef(0)
  const [keep, setKeep] = useState(false)
  const handwrittenDraft = useMemoryDraft(person.serverId ?? person.id, serviceConversation?.storyBranchId)
  const [savedMemoryId, setSavedMemoryId] = useState<number | null>(null)
  const [readingSaved, setReadingSaved] = useState(false)
  const savedMemory = person.memories.find(memory => memory.id === savedMemoryId)
  const savedMemoryOpener = useRef<HTMLButtonElement>(null)
  const originalSaves = useRef(new Set<number>())
  const [readingContext, setReadingContext] = useState(false)
  useEffect(() => setReadingContext(false), [memoryContext?.id])
  const [toast, setToast] = useState<string | null>(null)
  const [worldPrompt, setWorldPrompt] = useState<string>()
  const [composerFeedback, setComposerStatus] = useState<string | null>(null)
  const composerStatus = remote.retryText ? retryNotice(isZh(lang), remote.retryWaiting) : branchPaused
    ? isZh(lang) ? '这条故事线暂时不能发送。可以回看对话，继续写草稿。' : 'Sending is paused on this storyline. You can read it and keep writing a draft.'
    : composerFeedback
  const [streaks, setStreaks] = useState<Fx[]>([])
  const [arrivals, setArrivals] = useState<Fx[]>([])
  const timers = useRef<number[]>([])
  const after = (ms: number, fn: () => void) => { timers.current.push(window.setTimeout(fn, ms)) }
  const area = useRef<HTMLDivElement>(null)
  const { scroller, highlighted, following } = useThreadScroll(thread, typing,
    serviceConversation ? remote.focusServerId : focusMessageId, serviceConversation ? remote.markRepliesRead : undefined,
    returnKey && { key: returnKey, owner: draftOwner, person: person.id })
  const paging = useRef(false)
  useEffect(() => {
    const list = scroller.current
    if (!list || !serviceConversation) return
    const scroll = () => {
      if (remote.loading || callHistory.loading || voiceHistory.loading || paging.current) return
      const load = list.scrollTop <= 24 && (remote.hasOlder||callHistory.hasOlder||voiceHistory.hasOlder) ? ()=>Promise.all([remote.hasOlder?remote.loadOlder():Promise.resolve(),callHistory.hasOlder?callHistory.loadOlder():Promise.resolve(),voiceHistory.hasOlder?voiceHistory.loadOlder():Promise.resolve()]).then(()=>{})
        : list.scrollHeight - list.scrollTop - list.clientHeight < 90 && remote.hasNewer ? remote.loadNewer : undefined
      if (!load) return
      paging.current = true
      void load().finally(() => { paging.current = false })
    }
    list.addEventListener('scroll', scroll, { passive: true })
    return () => list.removeEventListener('scroll', scroll)
  }, [serviceConversation, voiceHistory.hasOlder, voiceHistory.loading, voiceHistory.loadOlder, remote.hasOlder,callHistory.hasOlder,callHistory.loading,callHistory.loadOlder,remote.hasNewer, remote.loading, remote.loadOlder, remote.loadNewer, scroller])
  const photoInput = useRef<HTMLInputElement>(null)
  const camInput = useRef<HTMLInputElement>(null)
  const entryInput = useRef<HTMLTextAreaElement>(null)
  const insertDraft = (text: string, dictated = false) => {
    if (!text.trim() || remote.sending || remote.pendingText !== undefined) return
    setComposerStatus(null)
    const prefix = draft && !/\s$/.test(draft) ? '\n' : ''
    setDraft(draft + prefix + text, dictated)
    setVoiceMode(false)
    requestAnimationFrame(() => {
      const input = entryInput.current
      if (!input || !input.isConnected) return
      input.focus({ preventScroll: true })
      input.setSelectionRange(input.value.length, input.value.length)
    })
  }
  const resizeEntry = () => {
    const input = entryInput.current
    // A new empty one-row editor already has its final height from CSS.
    if (!input || (!input.value && !input.style.height)) return
    const list = scroller.current
    const follow = !!list && list.scrollHeight - list.scrollTop - list.clientHeight < 90
    input.style.overflowY = 'hidden'
    if (input.value) {
      input.style.height = 'auto'
      const contentHeight = input.scrollHeight
      const height = Math.min(112, Math.max(44, contentHeight))
      input.style.height = `${height}px`
      if (contentHeight > height) input.style.overflowY = 'auto'
    } else {
      input.style.height = ''
      input.style.overflowY = ''
    }
    if (follow && focusMessageId === undefined && remote.focusServerId === undefined) list.scrollTop = list.scrollHeight
  }
  useLayoutEffect(resizeEntry, [displayedDraft, voiceMode])
  useLayoutEffect(() => {
    const input = entryInput.current
    if (!input) return
    let width: number | undefined
    if (typeof ResizeObserver !== 'function') return
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width === width) return
      width = entry.contentRect.width
      resizeEntry()
    })
    observer.observe(input)
    return () => observer.disconnect()
  }, [voiceMode])
  const nativeBackRoot = useRef<HTMLDivElement>(null)
  useNativeBack(() => {
    if (holdSession.current) cancelHold()
    else if (selected !== null) setSelected(null)
    else if (panel) setPanel(false)
    else return false
    return true
  }, !!hold || selected !== null || panel, 10, nativeBackRoot)
  useEffect(() => () => { holdSession.current = null; serviceVoice.current?.cancel(); timers.current.forEach(clearTimeout); window.speechSynthesis?.cancel() }, [])

  const flash = (m: string) => { setToast(m); after(2200, () => setToast(null)) }
  const unavailable = () => flash(isZh(lang) ? '这项功能暂时无法使用，输入内容已保留，请稍后再试。' : 'This feature is unavailable right now. Your input is kept; please try again later.')
  useEffect(() => {
    if (!remote.feedback) return
    setWorldPrompt(remote.feedback.action === 'worldAction' ? remote.feedback.text : undefined)
    if (remote.feedback.placement === 'composer') setComposerStatus(remote.feedback.text)
    else flash(remote.feedback.text)
    remote.clearFeedback()
  }, [remote.feedback, remote.clearFeedback])
  useEffect(() => { if (startCall && !canOpenCall) unavailable() }, [startCall, canOpenCall]) // eslint-disable-line react-hooks/exhaustive-deps
  const push = (m: Omit<Msg, 'id'>) => setThread((tt) => [...tt, { ...m, id: nid(), at: Date.now() } as Msg])
  const copy = async (text: string) => {
    setSelected(null)
    try {
      await navigator.clipboard.writeText(text)
      flash(t('talk.copied'))
    } catch {
      flash(isZh(lang) ? '复制失败，请重试' : 'Could not copy. Try again.')
    }
  }

  /* 发送：一道光掠向地平线，抵达时出现世界专属的效果 */
  const beam = () => {
    if (fxPrefs.calm) return
    const h = (area.current?.clientHeight ?? 400) - 30
    const x = (area.current?.clientWidth ?? 360) * 0.78
    const id = nid()
    setStreaks((s) => [...s, { id, x, h }])
    after(600, () => { setStreaks((s) => s.filter((f) => f.id !== id)); setArrivals((a) => [...a, { id, x, h }]) })
    after(1500, () => setArrivals((a) => a.filter((f) => f.id !== id)))
  }
  const previewReply = (text: string, delay: number, canRemember?: Memory) => {
    const at = Date.now() + delay
    return { id: nid(), at, time: fmtTime(lang, new Date(at)), text, canRemember }
  }
  const [localSupport, setLocalSupport] = useState(false)
  const send = (text: string) => {
    const tx = text.trim(); if (!tx) return
    if (draftOnly) return
    const needsSupport = needsCurrentSelfHarmSupport(tx)
    if (!serviceConversation && needsSupport) { setLocalSupport(true); return }
    if (serviceConversation) {
      if (remote.sending || !!remote.retryWaiting) return
      setComposerStatus(null)
      const inputMode = remote.pendingInputMode ?? (dictatedDraft ? 'transcribed' : 'typed')
      const submittedFromDraft = tx === draft.trim()
      const submittedRevision = draftRevision.current
      setPanel(false)
      if (!needsSupport && remote.pendingText === undefined) {
        const recall = encounterChat.ask(tx)
        if (recall !== 'pass') {
          if (recall === 'accepted') {
            if (submittedFromDraft) setDraft('')
            haptic(6)
          }
          return
        }
      }
      encounterChat.close()
      // Once submitted the existing idempotent send owns recovery. Never
      // restore an uncertain request as fresh input after a cold start.
      if (submittedFromDraft && person.serverId) device?.editDraft(person.serverId, '', false)
      void (remote.retryText ? remote.retryText() : remote.send(text,inputMode)).then(accepted => {
        if (!accepted) return
        if (submittedFromDraft && draftRevision.current === submittedRevision) setDraft('')
        beam(); haptic(6)
      })
      return
    }
    if (serviceAccount) { unavailable(); return }
    const voice = dictatedDraft
    setDraft(''); setPanel(false)
    if (localChat) {
      const pendingPreviewReply = { ...previewReply('', 0), localGeneration: true }
      push({ kind: 'me', time: nowT(), text: tx, voice, pendingPreviewReply } as Msg)
      beam(); haptic(6)
      return
    }
    if (splitModels) {
      push({ kind: 'me', time: nowT(), text: tx, voice } as Msg)
      flash(isZh(lang) ? '消息已保存在本机。离线回复包尚未安装。' : 'Saved on this device. The offline reply pack is not installed.')
      return
    }
    const res = buildReply(lang, person, tx)
    push({ kind: 'me', time: nowT(), text: tx, voice,
      pendingPreviewReply: previewReply(res.text, 1900, res.remember ? { id: 0, ...res.remember } : undefined) } as Msg)
    beam(); haptic(6)
  }
  const takePhoto = async () => {
    if (!remote.pendingPhoto && !await requestChatFeature('chatCamera')) return
    if (await remote.takePhoto()) { setPanel(false); beam() }
  }
  const sendPhoto = async (files: FileList | null) => {
    const file = files?.[0]
    if (!file) return
    setPanel(false)
    if (serviceConversation) {
      encounterChat.close()
      if (!remote.pendingPhoto && !await requestChatFeature('chatPhoto')) return
      if (await remote.sendPhoto(file)) beam()
      return
    }
    if (serviceAccount) { unavailable(); return }
    let src: string
    try { src = await fileToDataUrl(file, 720) }
    catch { flash(isZh(lang) ? '这张照片没能打开，请重新选择' : "Couldn't open photo. Try again."); return }
    push({ kind: 'photo', time: nowT(), src, pendingPreviewReply: previewReply(photoReply(lang), 1800) } as Msg); beam()
  }
  const cancelChatPermission = () => {
    if (remote.chatPermission?.finish(false) && remote.pendingText !== undefined) {
      setDraft(remote.pendingText, remote.pendingInputMode === 'transcribed')
    }
  }
  const confirmMemory = async (m: Memory, selection?: MemoryConfirmation) => {
    if (serviceAccount) {
      if (!memoryService || !person.serverId) { unavailable(); return false }
      const handwritten = selection && 'kind' in selection ? selection : undefined
      const source = handwritten ? undefined : (selection as MemoryCandidateBinding | undefined) ?? memorySource.current
      const kept = await memoryService.save(person.serverId, m, source, handwritten?.intentId)
      if (!kept) return false
      setSavedMemoryId(kept.id); haptic([8, 30, 8])
      requestAnimationFrame(() => savedMemoryOpener.current?.focus({ preventScroll: true }))
      return true
    }
    const kept = { ...m, id: nid() }
    onUpdate({ memories: [kept, ...person.memories] }); onEcho(kept)
    setSavedMemoryId(kept.id); haptic([8, 30, 8])
    requestAnimationFrame(() => savedMemoryOpener.current?.focus({ preventScroll: true }))
    return true
  }

  async function keepOriginal(message: Msg) {
    if (message.kind !== 'me' || message.sourceDomain || message.generationKind || originalSaves.current.has(message.id)) return
    const existing = person.memories.find(memory => message.serverId
      ? memory.source?.kind === 'message' && memory.source.messageId === message.serverId
      : memory.source?.kind === 'local_message' && memory.source.messageId === message.id)
    if (existing) { setSelected(null); setSavedMemoryId(existing.id); return }
    const text = message.text.trim()
    if (!text) return
    const title = Array.from(text.split(/\r?\n/, 1)[0]).slice(0, 32).join('')
    const original: Memory = { id: 0, title, body: text }
    originalSaves.current.add(message.id)
    try {
      let kept: Memory | undefined
      if (serviceAccount) {
        if (!memoryService || !person.serverId || !message.serverId || !message.serverVersion || !serviceConversation || serviceConversation.storyBranchId) { unavailable(); return }
        kept = await memoryService.save(person.serverId, original, { sourceMessageId: message.serverId, sourceMessageVersion: message.serverVersion })
      } else {
        kept = { ...original, id: nid(), origin: 'manual', confirmedAt: new Date().toISOString(), source: {kind: 'local_message', messageId: message.id, createdAt: message.at ? new Date(message.at).toISOString() : undefined} }
        onUpdate({ memories: [kept, ...person.memories] })
        onEcho(kept)
      }
      if (kept) {
        setSelected(current => current === message.id ? null : current)
        setSavedMemoryId(kept.id)
        haptic(6)
      }
    } catch (error) {
      if (!(error instanceof MemoryCandidateError)) unavailable()
    } finally { originalSaves.current.delete(message.id) }
  }

  /* 按住说话：同心信号环 + 实时转文字，上滑取消 */
  const speechFailure=(error:unknown)=>{const code=error instanceof VoiceInputError?error.code:String(error);setComposerStatus(code==='MICROPHONE_DENIED'?(isZh(lang)?'还没有麦克风使用权限。请在手机或浏览器设置中允许后重试，也可以直接打字。':'Allow microphone and voice input access, then try again. Nothing has been sent.'):code==='RECOGNITION_UNAVAILABLE'?(isZh(lang)?'这台设备暂时不能把语音转成文字，请先打字发送。':'Voice typing is unavailable right now. You can type instead.'):code==='RECOGNITION_NETWORK_ERROR'?(isZh(lang)?'语音识别服务暂时连不上，这次没有发送。可以稍后再试，或直接打字。':'The speech recognition service could not be reached. Nothing was sent. Try again later, or type your message.'):code==='NO_SPEECH'?(isZh(lang)?'没听清你刚才说的话，请再说一次，或直接打字。':'We could not make out your words. Please try again. Nothing has been sent.'):(isZh(lang)?'刚才的话没能转成文字，还没有发送，请重试或直接打字。':'Voice typing did not finish. Please try again. Nothing has been sent.'))}
  const toggleVoice = () => {
    if (holdSession.current) cancelHold()
    setComposerStatus(null)
    if (voiceMode) {
      // Focus during the user's tap so the mobile keyboard can open immediately.
      flushSync(() => { setVoiceMode(false); setPanel(false) })
      const input = entryInput.current
      if (input && !input.readOnly) {
        input.focus({ preventScroll: true })
        input.setSelectionRange(input.value.length, input.value.length)
      }
      return
    }
    if (!speechAllowed) {
      if (!browserRecognition()) { speechFailure(new VoiceInputError('RECOGNITION_UNAVAILABLE')); return }
      setSpeechNotice(true); return
    }
    setVoiceMode(true); setPanel(false)
  }
  const startHold = (input: DictationInput, event?: React.PointerEvent) => {
    if (serviceAccount && !serviceConversation) { unavailable(); return }
    if (!speechAllowed) { setSpeechNotice(true); return }
    if (holdSession.current || remote.sending || remote.pendingText !== undefined) return
    event?.currentTarget.setPointerCapture?.(event.pointerId)
    const session = { input, pointerId: event?.pointerId }
    setComposerStatus(null)
    holdSession.current = session; holdCanceled.current = false; holdStartY.current = event?.clientY ?? 0
    setHold({ input, cancel: false, text: '' }); haptic(10)
    const failed = (error: unknown) => {
      if (holdSession.current !== session) return
      holdSession.current = null; serviceVoice.current = null; setHold(null); setVoiceFinishing(false)
      speechFailure(error)
    }
    try {
      serviceVoice.current = startVoiceInput({
        Recognition: browserRecognition(), language: speechLang(lang),
        onInterim: text => { if (holdSession.current === session) setHold(h => h ? { ...h, text } : h) },
        onError: code => failed(new VoiceInputError(code)),
      })
    } catch (error) { failed(error) }
  }
  const moveHold = (e: React.PointerEvent) => {
    if (holdSession.current?.pointerId !== e.pointerId) return
    holdCanceled.current = holdStartY.current - e.clientY > 70
    setHold(h => h ? { ...h, cancel: holdCanceled.current } : h)
  }
  const cancelHold = () => {
    holdSession.current = null
    serviceVoice.current?.cancel(); serviceVoice.current = null
    setVoiceFinishing(false); setHold(null)
  }
  const endHold = () => {
    const session = holdSession.current, recognition = serviceVoice.current
    if (!session || session.finishing || !recognition) return
    if (holdCanceled.current) { cancelHold(); return }
    session.finishing = true
    setHold(null); setVoiceFinishing(true)
    void recognition.finish().then(text => {
      if (holdSession.current !== session) return
      holdSession.current = null; serviceVoice.current = null; setVoiceFinishing(false)
      insertDraft(text, true)
    }).catch(error => {
      if (holdSession.current !== session) return
      holdSession.current = null; serviceVoice.current = null; setVoiceFinishing(false)
      speechFailure(error)
    })
  }

  useEffect(() => {
    if (!voiceMode) return
    const interrupt = () => { if (holdSession.current) cancelHold() }
    const onVisibility = () => { if (document.hidden) interrupt() }
    window.addEventListener('blur', interrupt)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('blur', interrupt)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [voiceMode])

  const giftLabel = isZh(lang) ? '送礼物' : 'Send a gift'
  const openCall = (mode: 'voice' | 'video') => {
    if (!canOpenCall) { unavailable(); return }
    cancelHold()
    setPanel(false)
    setCall(mode)
  }
  const photoNeedsHelp = !!remote.photoReviewCode || remote.photoNeedsSelection || remote.photoCaptureMissing
  const canContinuePhoto = !!serviceConversation && !serviceConversation.storyBranchId && remote.pendingPhoto &&
    !remote.photoCaptureMissing && !remote.photoNeedsSelection && (!remote.photoReviewCode || remote.photoReviewCode === 'MEDIA_REVIEW_UNAVAILABLE')
  const showPhotoStatus = serviceConversation && !serviceConversation.storyBranchId &&
    (remote.photoSending || remote.pendingPhoto && (photoNeedsHelp || canContinuePhoto && (!remote.sending || !!remote.photoPreview)))
  const photoActionsBelow = remote.photoNeedsSelection || remote.photoCaptureMissing || remote.photoReviewCode === 'MEDIA_REVIEW_UNAVAILABLE'
  const continuePhoto = async () => {
    if (remote.sending || !canContinuePhoto) return
    setComposerStatus(null)
    if (await remote.sendPhoto()) { setPanel(false); beam() }
  }
  const directVoice = useDirectVoice({
    voiceHistory, voiceContext, serviceAccount, draftOwner, person, demoThread, setThread, remote, beam, setComposerStatus,
    voiceSuspended: !!(voiceSuspended || call || memDraft || voiceMode),
  })
  const directText = !!serviceConversation && !serviceConversation.storyBranchId
  const canPace = directText && !readAloud && !voiceSuspended && !voiceMode && !directVoice.active &&
    !panel && !call && !keep && !memDraft && !readingContext && !readingSaved && selected === null &&
    !displayedDraft && !remote.sending && !remote.focusServerId && !remote.pendingPhoto && !remote.safetySupport
  const tailId = thread.at(-1)?.serverId
  useLayoutEffect(() => {
    const id = arrivingReply.current
    arrivingReply.current = undefined
    if (id && id === tailId && canPace && following.current && scroller.current && !fxPrefs.calm)
      return revealReply(scroller.current, id)
  }, [tailId, canPace, following, scroller])
  const actions = [
    ...(!serviceAccount || voiceContext ? [{ key: 'voiceMessage', icon: I.Mic, run: () => {
      if (holdSession.current) cancelHold()
      setVoiceMode(false)
      setPanel(false)
      directVoice.open()
    } }] : []),
    { key: 'photo', icon: I.Photo, run: () => serviceConversation?.storyBranchId?unavailable():serviceConversation && remote.pendingPhoto && !remote.photoNeedsSelection ? void continuePhoto() : serviceConversation && remote.canChoosePhoto?.() === false ? undefined : serviceAccount && !serviceConversation ? unavailable() : photoInput.current?.click() },
    { key: 'camera', icon: I.Camera, run: () => serviceConversation?.storyBranchId?unavailable():serviceConversation && remote.pendingPhoto && !remote.photoNeedsSelection ? void continuePhoto() : serviceConversation && remote.canChoosePhoto?.() === false ? undefined : serviceConversation?.chatCapture ? void takePhoto() : serviceAccount && !serviceConversation ? unavailable() : camInput.current?.click() },
    { key: 'letter', icon: I.Mail, run: () => { if(serviceConversation?.storyBranchId){unavailable();return};setPanel(false); onLetter() } },
    { key: 'keep', icon: I.Keep, run: () => { setPanel(false); memorySource.current = undefined; setKeep(true) } },
    ...(neighbors.length ? [{ key: 'gather', icon: I.Gather, run: () => { setPanel(false); onGather() } }] : []),
    ...(serviceAccount ? (canOpenCall ? [{ key: 'calls', icon: I.Phone, run: () => openCall('voice') }] : []) : [
      { key: 'voice', icon: I.Phone, run: () => openCall('voice') },
      { key: 'video', icon: I.Video, run: () => openCall('video') },
    ]),
  ]
  // Invitation phrases belong to the first exchange. Don't push the last
  // reply up by a row as soon as the user clears the input or sends a message.
  const showOpeners = !thread.some(m => m.kind === 'me') &&
    (!serviceConversation || (remote.historyState === 'ready' && !remote.messages.length && !callRecords.length && !voiceRecords.length && !remote.loading && !remote.hasOlder && !remote.hasNewer &&
      !remote.replyNotice && !remote.retryText && !serviceConversation.anchor && !serviceConversation.storyBranchId))
  const showSend = Boolean(displayedDraft.trim() && !voiceMode && !draftOnly)
  const closeServiceCall = () => { setVoicePrimer(undefined); setPreviewCallPhoto(false); setCall(null) }
  const callOverlay = call && canOpenCall && (serviceAccount && serviceConversation
    ? call === 'voice' && voiceService && voicePrimer?.service.accountId === voiceService.accountId
      && voicePrimer.service.sessionId === voiceService.sessionId && voicePrimer.service.personId === voiceService.personId
      ? <CallOverlay person={person} mode="voice" serviceAccount voiceService={voiceService} reviewPermission={voicePrimer.reviewPermission}
          onSwitchVoice={() => {}} onClose={closeServiceCall} onEnd={() => {}} onServiceFeedback={flash} />
    : previewCallPhoto && !!person.avatar
      ? <CallOverlay person={person} mode="video" serviceAccount onSwitchVoice={() => { setPreviewCallPhoto(false); setCall('voice') }} onClose={() => setPreviewCallPhoto(false)} onEnd={() => {}} />
      : <CallInterestSheet kind={call} context={serviceConversation} onSelectKind={setCall} onClose={closeServiceCall}
          voiceService={voiceService} onOpenVoice={voiceService ? async reviewPermission => {
            if (reviewPermission && !await requestChatFeature('voiceCall', 'review')) return
            setVoicePrimer({ service: voiceService, reviewPermission: false })
            setCall('voice')
          } : undefined}
          onPhotoPreview={call === 'video' && !!person.avatar ? () => setPreviewCallPhoto(true) : undefined} />
    : <CallOverlay person={person} mode={call} onSwitchVoice={() => setCall('voice')} onClose={() => setCall(null)}
        onEnd={(secs) => { const mode = call; setCall(null); push({ kind: 'call', time: nowT(), mode, secs } as Msg); after(500, () => push({ kind: 'him', time: nowT(), text: callLines(lang).end } as Msg)) }} />)
  const writeFromMemory = serviceConversation && !serviceConversation.storyBranchId ? onLetter : undefined
  const canQuote = !displayedDraft && !voiceMode && !remote.sending && remote.pendingText === undefined &&
    (!serviceAccount || !!writeFromMemory)
  const memoryContextOverlay = readingContext && memoryContext && <MemoryReader memory={memoryContext} personName={person.name}
    personId={person.serverId} service={memoryService} onClose={() => setReadingContext(false)} onWriteLetter={writeFromMemory}
    onQuote={canQuote ? text => { setPanel(false); insertDraft(text) } : undefined} />
  const savedMemoryOverlay = readingSaved && savedMemory && <MemoryReader memory={savedMemory} personName={person.name} personId={person.serverId} service={memoryService} onClose={() => setReadingSaved(false)} onWriteLetter={writeFromMemory} />
  const memoryConfirmation = memDraft && <MemorySheet key={memoryOpening.current} title={t('mem.title')} note={t('mem.note', { name: person.name })} draft={memDraft}
    preparation={memoryService && person.serverId && memorySource.current ? { service: memoryService, personId: person.serverId, source: memorySource.current } : undefined}
    onConfirm={confirmMemory} onClose={() => {
      setMemDraft(null)
      const bubble = memoryBubble.current
      requestAnimationFrame(() => {
        if (document.activeElement === document.body && bubble?.isConnected) bubble.focus({ preventScroll: true })
      })
    }} />

  // Composer changes and arrival animations do not change history. Keep
  // current action handlers without rebuilding the transcript on every key.
  const rowActions = useRef({ copy, keepOriginal, remove: remote.remove })
  useLayoutEffect(() => { rowActions.current = { copy, keepOriginal, remove: remote.remove } })
  const historyRows = useMemo(() => thread.map((m, index) => m.kind === 'voice' ? m : (
    <MessageRow key={m.id} id={m.id} serverId={'serverId' in m ? m.serverId : undefined} highlighted={highlighted === m.id}>
      {m.kind === 'gift' ? <GiftMessageCard owner={draftOwner} person={person} direction={m.direction} giftId={m.giftId}
        onOpen={() => m.direction === 'received' ? onReceivedGift(m.giftId) : onGift({ tab: 'receipts', receiptId: m.giftId })} /> : <Bubble m={m} who={person} selected={selected === m.id} onAvatar={onProfile} readPhoto={serviceConversation ? remote.readPhoto : undefined}
        preceding={directText ? thread[index - 1] : undefined}
        onSelect={() => setSelected((s) => (s === m.id ? null : m.id))}
        onSpeak={(tx) => { setSelected(null); speak(tx, lang, person, () => flash(isZh(lang) ? '暂时无法朗读。' : 'Unable to read aloud.'), draftOwner) }}
        onCopy={value => rowActions.current.copy(value)}
        onKeepOriginal={serviceConversation?.storyBranchId ? undefined : value => rowActions.current.keepOriginal(value)}
        onRemember={(mem) => {
          memoryBubble.current = scroller.current?.querySelector<HTMLButtonElement>(`[data-message-id="${m.id}"] .chat-message-bubble`) ?? null
          memorySource.current = m.serverId && m.serverVersion ? { sourceMessageId: m.serverId, sourceMessageVersion: m.serverVersion } : undefined
          memoryOpening.current++
          setSelected(null); setMemDraft(mem)
        }}
        onDelete={(id) => {
          if (serviceConversation) {
            const message = remote.messages.find(item => item.id === id)
            if (message) void rowActions.current.remove(message).then(removed => { if (removed) setSelected(null) })
            return
          }
          if (serviceAccount) { unavailable(); return }; setSelected(null); setThread((tt) => tt.filter((x) => x.id !== id))
        }} />}
      {serviceConversation && !serviceConversation.storyBranchId && remote.conversationId
        && m.kind === 'him' && m.serverId && m.serverVersion && m.generationJobId
        && !m.generationKind && !m.sourceDomain && [...m.text].length <= 240
        && <ChatReplySpeech conversationId={remote.conversationId} messageId={m.serverId} messageVersion={m.serverVersion}
          sessionId={serviceConversation.sessionId} onUnauthorized={serviceConversation.onUnauthorized} />}
    </MessageRow>
  )), [thread, highlighted, selected, person, lang, draftOwner, directText, serviceAccount, serviceConversation,
    remote.conversationId, remote.readPhoto, onProfile, onGift, onReceivedGift, setThread])

  const history = <>
    {historyRows.map(row => 'kind' in row
      ? <MessageRow key={row.id} id={row.id} serverId={row.serverId} highlighted={highlighted === row.id}>{directVoice.render(row)}</MessageRow>
      : row)}
    <EncounterChatTurn chat={encounterChat}/>
  </>
  return (
    <div ref={nativeBackRoot} inert={!!(savedMemoryOverlay || memoryConfirmation) && !!overlayTarget} className="absolute inset-0 flex flex-col">
      {serviceConversation&&person.serverId&&<StoryReview key={JSON.stringify([serviceConversation.accountId,serviceConversation.sessionId,person.serverId,serviceConversation.storyBranchId])}
        historyState={remote.historyState ?? 'checking'} context={{accountId:serviceConversation.accountId,sessionId:serviceConversation.sessionId,personId:person.serverId,onUnauthorized:serviceConversation.onUnauthorized}} branchId={serviceConversation.storyBranchId} branchName={serviceConversation.storyBranchName}/>}
      {memoryContext && <aside className="chat-memory-reference">
        <button className="chat-memory-open" onClick={() => setReadingContext(true)}>
          <I.Keep className="h-4 w-4" /><span><small>{canQuote ? (isZh(lang) ? '读原文 · 可引用到草稿' : 'Read or quote in a draft') : (isZh(lang) ? '查看这页回忆' : 'Read this memory')}</small><strong>{memoryContext.title}</strong></span><I.Chevron className="h-4 w-4" />
        </button>
        {onDismissMemoryContext && <button className="chat-memory-dismiss" onClick={onDismissMemoryContext} aria-label={isZh(lang) ? '收起回忆提示' : 'Dismiss memory context'}><I.X className="h-4 w-4" /></button>}
      </aside>}
      <div ref={area} className="chat-thread-area relative flex-1 min-h-0">
        <div className="absolute inset-x-0 top-0 h-12 z-10 flex items-center justify-center pointer-events-none">
          {replyLabel && <HorizonSignal world={person.world} label={replyLabel} />}
          {arrivals.map((a) => <span key={a.id} className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2" style={{ left: a.x }}><Arrival world={person.world} /></span>)}
        </div>
        <div ref={scroller} aria-busy={!!serviceConversation && remote.loading} onClick={() => { setSelected(null); setSavedMemoryId(null) }} className="chat-history absolute inset-0 overflow-y-auto scroll-quiet px-4 pt-14 pb-4 space-y-3"
          style={{ maskImage: historyMask, WebkitMaskImage: historyMask }}>
          {remote.historyState === 'ready' && callHistory.error &&
            <p className="py-2 text-center text-[13px] text-ink-soft" role="status">{callHistory.error}</p>}
          {serviceConversation?.localThreads && serviceConversation.expiresAt && serviceConversation.historyHint &&
            !serviceConversation.storyBranchId && !serviceConversation.anchor && remote.loading &&
            !remote.messages.length && !callRecords.length && !voiceRecords.length
            ? <OfflineTranscript syncing owner={{ ...serviceConversation, expiresAt: serviceConversation.expiresAt }}
                personId={serviceConversation.personId} conversationId={serviceConversation.historyHint}>{history}</OfflineTranscript>
            : history}
        </div>
        {savedMemory && <div className="chat-save-feedback">
          <span role="status">{isZh(lang) ? '已珍藏' : 'Memory kept'}</span>
          <button ref={savedMemoryOpener} className="chat-save-view" aria-haspopup="dialog" onClick={event => {
            event.currentTarget.focus({ preventScroll: true })
            setReadingSaved(true)
          }}>{isZh(lang) ? '查看这篇' : 'View memory'}</button>
          <button className="chat-save-dismiss" aria-label={t('common.close')} onClick={() => setSavedMemoryId(null)}><I.X /></button>
        </div>}
        {streaks.map((s) => (
          <span key={s.id} className="absolute bottom-0 w-[2px] h-20 rounded-full streak-up pointer-events-none" style={{ left: s.x, ['--dy' as string]: `-${s.h}px`, background: 'linear-gradient(to top, rgba(235,201,149,0), #ebc995 60%, #fff3dc)', boxShadow: '0 0 12px rgba(235,201,149,0.9)' } as React.CSSProperties} />
        ))}
        {hold && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-end pb-6 animate-fade" style={{ background: 'linear-gradient(to bottom, transparent, var(--wb) 40%)' }}>
            <p className="mb-6 px-8 min-h-[3rem] text-center font-serif text-[20px] leading-relaxed text-ink">{hold.text}<span className="caret ml-0.5 inline-block h-[1em] w-px bg-ink/50 align-middle" /></p>
            <div className="relative h-24 w-24 flex items-center justify-center">
              {[0, 1, 2].map((i) => <span key={i} className={`absolute inset-0 rounded-full border fx ring-out ${hold.cancel ? 'border-coral/70' : 'border-sky/60'}`} style={{ animationDelay: `${i * 0.6}s`, animationDuration: '1.8s' }} />)}
              <span className={`relative h-16 w-16 rounded-full flex items-center justify-center text-pearl ${hold.cancel ? 'bg-coral' : 'bg-sky'}`}><I.Mic className="h-7 w-7" /></span>
            </div>
            <p className={`mt-4 text-[12.5px] ${hold.cancel ? 'text-coral' : 'text-ink-soft'}`}>{hold.input === 'toggle' ? (isZh(lang) ? '点「结束」后检查文字' : 'Select Finish to review your words') : hold.input === 'keyboard' ? (isZh(lang) ? '松开按键后检查文字' : 'Release the key to review your words') : hold.cancel ? t('talk.releaseCancel') : t('talk.slideCancel')}</p>
          </div>
        )}
      </div>

      {!panel && !voiceMode && !directVoice.active && showOpeners && !displayedDraft && !remote.sending && (
        <div className="chat-openers px-3 pb-2 flex gap-2 overflow-x-auto scroll-quiet">
          {quickReplies(lang).map((q) => <button key={q} onClick={() => insertDraft(q)} className="shrink-0 rounded-full glass-light text-ink-soft text-[13.5px] px-3.5 py-2 active:scale-95 transition-transform">{q}</button>)}
        </div>
      )}

      <div className={`app-composer chat-composer relative z-10 px-3 pt-2.5 pb-[30px] rounded-t-[26px] ${enter}`} style={{ animationDuration: '.18s' }}>
        <ChatReadNotice remote={remote} draft={displayedDraft} review={requestChatFeature} />
        {!remote.historyPaused && remote.historyState !== 'reconnecting' && remote.replyNotice && !remote.retryText && <div id="chat-reply-availability" className="flex items-center gap-2 px-2 text-[13px] leading-relaxed text-ink-soft">
          <span className="min-w-0 flex-1" role="status">{composerStatus || (remote.replyNotice.failed
            ? isZh(lang) ? '暂时无法确认回复状态，请稍后再试。' : 'Unable to check replies. Try again later.'
            : draftOnly && displayedDraft.trim()
            ? isZh(lang) ? '暂时无法发送，草稿已保留。' : 'Sending is paused. Your draft is kept.'
            : isZh(lang) ? 'AI 回复暂不可用，你可以先写下想说的话。' : 'AI replies are unavailable. You can still write a draft.')}</span>
          <button type="button" className="min-h-11 shrink-0 px-1 font-medium text-sky-deep" disabled={remote.replyNotice.checking}
            onClick={() => { setComposerStatus(null); void remote.replyNotice?.recheck() }}>
            {remote.replyNotice.checking ? (isZh(lang) ? '检查中…' : 'Checking…') : (isZh(lang) ? '重新检查' : 'Check again')}
          </button>
        </div>}
        {!remote.historyPaused && (!remote.replyNotice || remote.retryText) && composerStatus && <p id="chat-composer-status" role="status" className="px-2 pb-2 text-[12px] leading-relaxed text-ink-soft [overflow-wrap:anywhere]">{composerStatus}</p>}
        {worldPrompt && composerStatus === worldPrompt && !remote.replyNotice &&
          <button type="button" className="min-h-11 px-2 text-sm text-sky-deep" onClick={async () => {
            if (!await requestChatFeature('worldAction', 'review')) return
            setWorldPrompt(undefined)
            setComposerStatus(isZh(lang) ? '已开启世界行动。需要时可以重新发起，不会自动重发。'
              : 'World actions are on. Ask again when ready. Your message won’t be resent.')
          }}>{isZh(lang) ? '查看世界行动说明' : 'Review world actions'}</button>}
        {directVoice.status}
        {directVoice.control || <div className="chat-entry-row flex items-end gap-2" data-writing={showSend || undefined}>
          <button onClick={toggleVoice} disabled={!voiceMode && remote.pendingText !== undefined && !remote.editRejectedText} aria-label={voiceMode ? t('talk.keyboardMode') : t('talk.voiceMode')} className="h-11 w-11 shrink-0 flex items-center justify-center rounded-full ring-1 ring-line bg-paper/70 text-ink-soft active:scale-90 transition-transform disabled:opacity-50">
            {voiceMode ? <I.Keyboard className="h-[22px] w-[22px]" /> : <I.Mic className="h-[21px] w-[21px]" />}
          </button>
          <div className="chat-entry flex min-w-0 flex-1 items-end rounded-[22px] bg-paper/80 ring-1 ring-line focus-within:ring-sky/60">
          {voiceMode ? (
            <>
              <button type="button" disabled={voiceFinishing || remote.sending || hold?.input === 'toggle'} aria-busy={voiceFinishing}
                onPointerDown={event => { if (event.button === 0) startHold('pointer', event) }} onPointerMove={moveHold}
                onPointerUp={event => { if (holdSession.current?.pointerId === event.pointerId) endHold() }}
                onPointerCancel={event => { if (holdSession.current?.pointerId === event.pointerId) cancelHold() }}
                onKeyDown={event => {
                  if (event.key === 'Escape') { cancelHold(); return }
                  if (event.key !== ' ' && event.key !== 'Enter') return
                  event.preventDefault()
                  if (!event.repeat) startHold('keyboard')
                }}
                onKeyUp={event => { if ((event.key === ' ' || event.key === 'Enter') && holdSession.current?.input === 'keyboard') { event.preventDefault(); endHold() } }}
                onBlur={() => { if (holdSession.current?.input === 'keyboard' && !holdSession.current.finishing) cancelHold() }}
                className={`min-w-0 flex-1 min-h-11 rounded-[22px] text-sm font-medium select-none touch-none ${hold && hold.input !== 'toggle' ? 'bg-sky/15 text-sky-deep' : 'text-ink'}`}>
                {voiceFinishing ? (isZh(lang) ? '识别中…' : 'Transcribing…') : hold && hold.input !== 'toggle' ? t('talk.release') : t('talk.hold')}
              </button>
              <button type="button" disabled={voiceFinishing || remote.sending || !!hold && hold.input !== 'toggle'}
                aria-pressed={hold?.input === 'toggle'}
                onBlur={() => { if (holdSession.current?.input === 'toggle' && !holdSession.current.finishing) cancelHold() }}
                onClick={() => { if (holdSession.current?.input === 'toggle') endHold(); else startHold('toggle') }}
                onKeyDown={event => { if (event.key === 'Escape') cancelHold() }}
                className="min-w-0 flex-1 min-h-11 border-l border-line text-sm text-sky-deep">{hold?.input === 'toggle' ? (isZh(lang) ? '结束' : 'Finish') : (isZh(lang) ? '点按说话' : 'Tap to speak')}</button>
            </>
          ) : (
            <textarea ref={entryInput} value={displayedDraft} readOnly={!!serviceConversation && remote.pendingText !== undefined && !remote.editRejectedText} onChange={(e) => { remote.editRejectedText?.(); setComposerStatus(null); setDraft(e.target.value) }} rows={1} aria-label={t('talk.ph')} aria-describedby={remote.replyNotice && !remote.retryText ? 'chat-reply-availability' : composerStatus ? 'chat-composer-status' : undefined} onFocus={() => { setPanel(false); setSavedMemoryId(null) }}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229 && !window.matchMedia?.('(pointer: coarse)').matches) { e.preventDefault(); send(displayedDraft) } }}
              placeholder={t('talk.ph')} className="chat-entry-input min-w-0 flex-1 min-h-11 max-h-28 resize-none rounded-[22px] bg-transparent pl-3.5 pr-2 py-2.5 text-[16px] leading-6 text-ink outline-none placeholder:text-muted" />
          )}
          <button onClick={() => { if(serviceConversation?.storyBranchId){unavailable();return};setPanel(false); onGift() }} aria-label={giftLabel} title={giftLabel}
            className="chat-gift h-11 w-11 shrink-0 flex items-center justify-center rounded-full text-sky-deep active:bg-sky/10 focus-visible:outline-2 focus-visible:outline-sky-deep focus-visible:-outline-offset-4 transition-colors">
            <Gift className="h-[22px] w-[22px]" weight="duotone" aria-hidden />
          </button>
          </div>
          {showSend && <button onClick={() => send(displayedDraft)} disabled={!!serviceConversation && (remote.sending || !!remote.retryWaiting)} aria-busy={!!serviceConversation && (remote.sending || !!remote.retryWaiting)} aria-label={remote.retryText ? retryLabel(isZh(lang)) : t('talk.send')} className="chat-send h-11 min-w-11 shrink-0 flex items-center justify-center rounded-full btn-dark active:scale-90 transition-transform pop-in">{remote.retryText ? <span className="px-2 text-[14px]">{retryLabel(isZh(lang))}</span> : <I.Send className="h-5 w-5" />}</button>}
          <button onClick={() => { if (holdSession.current) cancelHold(); setPanel(v => !v); haptic(6) }} aria-label={t('talk.more')} aria-expanded={panel} aria-controls={panel ? 'chat-actions' : undefined} className="chat-more h-11 w-11 shrink-0 flex items-center justify-center rounded-full text-ink-soft active:scale-90"><I.Plus className="h-6 w-6" /></button>
        </div>}
        {directVoice.notice}
        {panel && (
          <div id="chat-actions" className="chat-action-grid relative mt-4 mb-1 grid grid-cols-4 gap-x-1 gap-y-3 animate-rise">
            {actions.map((a, i) => (
              <button key={a.key} onClick={a.run} disabled={['photo', 'camera'].includes(a.key) && (remote.sending || remote.photoSending || !!remote.photoReviewCode && remote.photoReviewCode !== 'MEDIA_REVIEW_UNAVAILABLE')} className="flex min-w-0 flex-col items-center gap-1.5 rounded-[20px] active:scale-95 transition-transform rise-in disabled:opacity-50" style={{ animationDelay: `${i * 0.024}s` }}>
                <span className="w-full max-w-[60px] aspect-square flex items-center justify-center rounded-[20px] bg-paper/80 ring-1 ring-paper text-ink shadow-[0_10px_24px_-16px_rgba(52,66,122,0.6)]"><a.icon className="h-[25px] w-[25px]" /></span>
                <span className="max-w-full [overflow-wrap:anywhere] text-[11.5px] text-ink-soft">{a.key === 'voiceMessage' ? t('talk.voiceMessage') : a.key === 'calls' ? <CallEntry service={voiceService} />
                  : t(`act.${a.key}`)}</span>
              </button>
            ))}
          </div>
        )}
        {showPhotoStatus && <div className="chat-photo-recovery" role="status">
          <div className="mt-2 flex flex-wrap items-center gap-x-2.5 px-1">
          {remote.photoPreview && <img key={remote.photoPreview} src={remote.photoPreview} draggable={false}
            alt={isZh(lang) ? '本机照片预览' : 'Local photo preview'}
            className="h-14 w-14 shrink-0 rounded-xl bg-cloud object-cover" onError={event => { event.currentTarget.hidden = true }} />}
          <p className="min-w-0 flex-1 text-[12px] leading-relaxed text-ink-soft">{remote.photoSending
            ? isZh(lang) ? '正在发送照片…' : 'Sending photo…'
            : remote.photoReviewCode === 'MEDIA_REVIEW_PENDING'
            ? isZh(lang) ? '照片审核通过后会在这里自动发送。' : 'Your photo will send here once approved.'
            : remote.photoReviewCode === 'MODEL_EXECUTION_UNAVAILABLE'
            ? isZh(lang) ? '照片回复暂未开放，照片没有发出。可以移除照片，继续写字。' : 'Photo replies are unavailable. Your photo was not sent. You can remove it and keep writing.'
            : remote.photoReviewCode === 'AUTHORIZATION_CHANGED'
            ? isZh(lang) ? '照片权限已变更，发送已暂停。请移除后重新选择。' : 'Photo access changed. Remove this photo and select it again.'
            : remote.photoReviewCode === 'CONTENT_REJECTED'
            ? isZh(lang) ? '这张照片未通过审核。移除后可以换一张。' : 'This photo was not approved. Remove it to choose another.'
            : remote.photoReviewCode ? mediaReviewMessage(remote.photoReviewCode, isZh(lang)) : remote.photoCaptureMissing ? isZh(lang) ? '这张照片的本机原图已无法恢复。可以停止这次本机重试，再选择新照片；已发送的照片仍会留在聊天里。' : 'This original can no longer be restored on this device. Stop this retry before choosing another photo. Any photo already sent stays in the chat.' : canContinuePhoto
            ? isZh(lang) ? '这张照片的发送结果还没确认。' : 'Sending this photo is still unconfirmed.'
            : isZh(lang) ? '这张照片需要重新选择原图才能继续。找不到原图时，可以停止本机重试；停止不会撤回可能已发送的照片，请先查看聊天记录。' : 'Choose the original photo to continue. If you cannot find it, you can stop retrying on this device. Stopping will not recall a photo that may already have been sent; check your chat first.'}</p>
          {!remote.photoSending && <div className={`flex text-[13px] text-sky-deep ${photoActionsBelow ? 'basis-full flex-wrap justify-between gap-x-3' : 'max-w-[42%]'}`}>
            {canContinuePhoto && <button disabled={remote.sending} onClick={continuePhoto} className="min-h-11 disabled:opacity-50">
              {remote.photoReviewCode ? isZh(lang) ? '查看审核并继续发送' : 'Check review and continue sending' : isZh(lang) ? '继续发送这张照片' : 'Continue sending this photo'}
            </button>}
            {remote.photoNeedsSelection && !remote.photoCaptureMissing && !remote.photoReviewCode && <button disabled={remote.sending} onClick={() => { if (!remote.sending) photoInput.current?.click() }} className="min-h-11 disabled:opacity-50">{isZh(lang) ? '重选原照片' : 'Choose original photo again'}</button>}
            {photoNeedsHelp && <button disabled={remote.sending} onClick={() => { if (!remote.sending) return remote.stopPhotoRetry() }} className="min-h-11 disabled:opacity-50">{remote.photoReviewCode === 'MEDIA_REVIEW_PENDING' ? isZh(lang) ? '取消发送' : 'Cancel sending'
              : remote.photoReviewCode === 'CONTENT_REJECTED' || remote.photoReviewCode === 'AUTHORIZATION_CHANGED' || remote.photoReviewCode === 'MODEL_EXECUTION_UNAVAILABLE' ? isZh(lang) ? '移除照片' : 'Remove photo'
              : isZh(lang) ? '停止重试这张照片' : 'Stop retrying this photo'}</button>}
          </div>}
          </div>
        </div>}
        <input key={'photo-' + remote.key} ref={photoInput} type="file" accept="image/*" className="hidden" onChange={(e) => { sendPhoto(e.target.files); e.target.value = '' }} />
        <input key={'camera-' + remote.key} ref={camInput} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => { sendPhoto(e.target.files); e.target.value = '' }} />
      </div>

      {speechNotice&&<Sheet title={isZh(lang)?'语音转文字':'Voice to text'} onClose={()=>setSpeechNotice(false)} footer={<button onClick={()=>{setSpeechAllowed(true);setSpeechNotice(false);setVoiceMode(true);setPanel(false)}} className="w-full rounded-full btn-dark py-3 text-paper">{isZh(lang)?'允许语音识别':'Allow speech recognition'}</button>}><p className="text-sm leading-relaxed text-ink-soft">{isZh(lang)?'浏览器可能把麦克风音频发送给其语音识别服务。结束录入后，请检查文字再点发送。按住说话时可以上滑取消。西界不保存这次录音。':'Your browser may send microphone audio to its speech recognition service. Finish dictating to review the text, then select Send. When holding to speak, slide up to cancel. Elynear does not save this recording.'}</p></Sheet>}
      {remote.chatPermission && serviceConversation && <Sheet key={remote.chatPermission.id}
        title={isZh(lang) ? '开始文字对话' : 'Start a text conversation'} onClose={cancelChatPermission}
        footer={<button type="button" onClick={cancelChatPermission} className="min-h-11 w-full text-[14px] text-ink-soft">
          {isZh(lang) ? '暂不继续，返回编辑' : 'Not now, return to editing'}
        </button>}>
        <PrivacyStatement scope="directChat" sessionId={serviceConversation.sessionId} onUnauthorized={serviceConversation.onUnauthorized}
          actionLabel={isZh(lang) ? '同意并发送这条消息' : 'Allow and send message'}
          continuedLabel={isZh(lang) ? '发送这条消息' : 'Send message'}
          onOpenSettings={serviceConversation.onOpenSettings} onAgreed={async () => {
            const message = remote.pendingText
            const revision = draftRevision.current
            if (!message || document.hidden || !remote.chatPermission?.finish(true, true)) return
            if (await remote.send(message, remote.pendingInputMode)) {
              if (revision === draftRevision.current && draft.trim() === message) setDraft('')
              beam(); haptic(6)
            }
          }} />
      </Sheet>}
      {(remote.safetySupport || localSupport) && <SafetySupport lang={lang} chat onClose={() => {
        setLocalSupport(false)
        remote.dismissSafetySupport()
      }} />}
      {callOverlay && (overlayTarget ? createPortal(callOverlay, overlayTarget) : callOverlay)}
      {memoryContextOverlay && (overlayTarget ? createPortal(memoryContextOverlay, overlayTarget) : memoryContextOverlay)}
      {savedMemoryOverlay && (overlayTarget ? createPortal(savedMemoryOverlay, overlayTarget) : savedMemoryOverlay)}
      {memoryConfirmation && (overlayTarget ? createPortal(memoryConfirmation, overlayTarget) : memoryConfirmation)}
      {keep && <MemorySheet title={t('keep.title')} draft={handwrittenDraft.value ?? { id: 0, title: '', body: '' }} editing
        onDraftChange={handwrittenDraft.change}
        onConfirm={async memory => {
          const saved = await confirmMemory(memory)
          if (saved) handwrittenDraft.complete()
          return saved
        }} onClose={() => setKeep(false)} />}
      {toast && <Toast text={toast} />}
    </div>
  )
}

/* ------------------------------- 气泡 ------------------------------- */
export function Bubble({ m, who, selected, onSelect, onSpeak, onCopy, onRemember, onKeepOriginal, onDelete, speaker, onAvatar, readPhoto, preceding }: {
  preceding?: Msg
  m: Msg; who?: Person; selected: boolean; onSelect: () => void; onSpeak: (t: string) => void; onCopy: (t: string) => void
  onRemember?: (mem: Memory) => void; onKeepOriginal?: (message: Msg) => void; onDelete: (id: number) => void; speaker?: Pick<Person, 'name' | 'world' | 'avatar'>; onAvatar?: () => void; readPhoto?: ReadPrivatePhoto
}) {
  const { t, lang } = useI18n()
  const reports=useContentReports()
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const hold = useRef<{ id: number; x: number; y: number; timer: number } | null>(null)
  const cancelPress = () => {
    if (hold.current) window.clearTimeout(hold.current.timer)
    hold.current = null
  }
  useEffect(() => {
    if (!selected) setConfirmingDelete(false)
    return cancelPress
  }, [selected, m.id])
  const openActions = () => {
    cancelPress()
    const button = trigger.current
    if (selected || !button?.isConnected || document.hidden || button.closest('[inert]')) return
    button.focus({ preventScroll: true })
    onSelect()
  }
  const deleteAction = <Act icon={I.Trash} label={t('talk.delete')} onClick={() => setConfirmingDelete(true)} danger />
  const deletePrompt = isZh(lang) ? '删除这条消息？' : 'Delete this message?'
  const confirmation = selected && confirmingDelete && <div role="group" aria-label={deletePrompt} className="mt-1 flex flex-wrap items-center gap-1 text-[13px]" onClick={e => e.stopPropagation()}>
    <span>{deletePrompt}</span>
    <button type="button" autoFocus onClick={event => {
      event.currentTarget.closest('.chat-message-actions')?.querySelector<HTMLButtonElement>('[data-context-close]')?.focus({ preventScroll: true })
      setConfirmingDelete(false)
    }} className="min-h-11 rounded-full px-3">{t('common.cancel')}</button>
    <button type="button" onClick={() => { setConfirmingDelete(false); onDelete(m.id) }} className="min-h-11 rounded-full px-3 text-coral">{t('talk.delete')}</button>
  </div>
  if (m.kind === 'note') return <p className="chat-system-note mx-auto max-w-[17rem] py-1 text-center text-[12px] leading-relaxed text-ink-soft/80 animate-fade">{m.text}</p>
  if (m.kind === 'call') return (
    <div className="flex justify-center animate-fade"><span className="inline-flex items-center gap-1.5 rounded-full glass-light px-3 py-1.5 text-[12px] text-ink-soft">{m.mode === 'voice' ? <I.Phone className="h-3.5 w-3.5" /> : <I.Video className="h-3.5 w-3.5" />}{t(m.mode === 'voice' ? 'talk.call.voice' : 'talk.call.video', { d: fmtDuration(m.secs) })}</span></div>
  )
  if (m.kind === 'voice') return null // Direct clips have their own player.
  if (m.kind === 'photo') return (
    <div className="flex flex-col items-end animate-rise" onClick={event => event.stopPropagation()}>
      {m.photo && readPhoto ? <PrivatePhoto postId={m.id} photo={m.photo} read={readPhoto} label={t('talk.photo')} onOpen={onSelect}
        permissionLabel={isZh(lang) ? '允许聊天照片保存后查看' : 'Allow chat photo storage to view'}
        className="rounded-[20px] rounded-br-md overflow-hidden ring-1 ring-white shadow-[0_12px_30px_-18px_rgba(52,66,122,0.6)] h-44 w-48" />
        : m.photo ? <span className="rounded-2xl bg-cloud px-4 py-3 text-sm text-ink-soft">{isZh(lang) ? '照片暂时无法查看' : 'Photo unavailable'}</span>
        : <button onClick={(e) => { e.stopPropagation(); onSelect() }} className="rounded-[20px] rounded-br-md overflow-hidden ring-1 ring-white shadow-[0_12px_30px_-18px_rgba(52,66,122,0.6)] h-44 w-48 bg-cloud"><img src={m.src ?? STORY_IMG} alt={t('talk.photo')} className="h-full w-full object-cover" /></button>}
      <span className="mt-1 pr-1 text-[10.5px] text-muted">{m.time}</span>
      {selected && !confirmingDelete && <div className="mt-1.5 flex gap-1.5 animate-rise">{deleteAction}{reports&&m.serverId&&<Act icon={I.Comment} label={isZh(lang)?'举报':'Report'} onClick={()=>reports.open({subjectType:'message',subjectId:m.serverId!}, {at:m.at, photo:true})}/>}</div>}
      {confirmation}
    </div>
  )
  const mine = m.kind === 'me'
  const parts = !mine && m.serverId && m.generationJobId && !m.generationKind && !m.sourceDomain &&
    preceding?.kind === 'me' && preceding.generationJobId === m.generationJobId ? replyParts(m.text, preceding.text) : undefined
  const host = selected && trigger.current?.closest('.app-device-frame')
  const actionLabel = isZh(lang) ? '消息操作' : 'Message actions'
  const sheet = selected && <ContextSheet guardOpeningPress label={actionLabel} className="chat-options-sheet" onClose={onSelect}>
    <div className="chat-message-actions px-5">
      <div className="flex items-center justify-between">
        <h2 className="font-semibold">{actionLabel}</h2>
        <button type="button" data-context-close aria-label={t('common.close')} onClick={onSelect} className="grid size-11 place-items-center"><I.X /></button>
      </div>
      <p className="mb-2 line-clamp-2 text-sm leading-relaxed text-ink-soft [overflow-wrap:anywhere]">{m.text}</p>
      {confirmingDelete ? confirmation : <div className="flex flex-col gap-1">
        {!mine && <Act icon={I.Speaker} label={t('talk.speak')} onClick={() => onSpeak(m.text)} />}
        <Act icon={I.Copy} label={t('talk.copy')} onClick={() => onCopy(m.text)} />
        {mine && !m.sourceDomain && !m.generationKind && onKeepOriginal && <Act icon={I.Keep} label={isZh(lang) ? '珍藏原话' : 'Keep my words'} onClick={() => onKeepOriginal(m)} />}
        {!mine && m.kind === 'him' && m.generationKind !== 'photo_reply' && m.sourceDomain === undefined && onRemember && <Act icon={I.Keep} label={t('talk.remember')} onClick={() => onRemember(m.canRemember ?? { id: 0, title: t('talk.mentioned'), body: m.text })} />}
        {reports && m.serverId && <div className="mt-1 border-t border-line pt-1">
          <Act icon={I.Comment} label={isZh(lang) ? '举报' : 'Report'} onClick={() => {
            onSelect()
            reports.open({ subjectType: 'message', subjectId: m.serverId! }, { at: m.at, text: m.text })
          }} />
        </div>}
        <div className="mt-1 border-t border-line pt-1">{deleteAction}</div>
      </div>}
    </div>
  </ContextSheet>
  const actions = host && sheet ? createPortal(sheet, host) : sheet
  const p = speaker ?? who
  const avatar = p && <Lens world={p.world} avatar={p.avatar} name={p.name} size={36} />
  return (
    <div className={`flex gap-2 ${parts ? 'items-start' : 'items-end'} ${mine ? 'justify-end animate-rise' : 'msg-in'}`}>
      {!mine && p && (onAvatar
        ? <button onClick={(e) => { e.stopPropagation(); onAvatar() }} aria-label={p.name} className="chat-avatar mb-5 shrink-0 rounded-full active:scale-95 transition-transform">{avatar}</button>
        : <span className="chat-avatar mb-5 shrink-0">{avatar}</span>)}
      <div className={`min-w-0 max-w-[76%] flex flex-col ${mine ? 'items-end' : 'items-start'}`}>
        {!mine && speaker && <span className="chat-speaker mb-1 pl-1 text-[11.5px] text-ink-soft">{speaker.name}</span>}
        <button ref={trigger} type="button" aria-haspopup="dialog" aria-expanded={selected}
          aria-keyshortcuts="Shift+F10" aria-description={isZh(lang) ? '长按或按回车键打开消息操作' : 'Press and hold or press Enter for message actions'}
          onPointerDown={event => {
            cancelPress()
            if (!event.isPrimary || event.button !== 0) return
            hold.current = { id: event.pointerId, x: event.clientX, y: event.clientY,
              timer: window.setTimeout(openActions, 480) }
          }}
          onPointerMove={event => {
            const start = hold.current
            if (start && (event.pointerId !== start.id || Math.hypot(event.clientX - start.x, event.clientY - start.y) > 9)) cancelPress()
          }}
          onPointerLeave={cancelPress} onPointerCancel={cancelPress} onPointerUp={cancelPress} onBlur={cancelPress}
          onContextMenu={event => { event.preventDefault(); event.stopPropagation(); openActions() }}
          onKeyDown={event => {
            if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
              event.preventDefault()
              openActions()
            }
          }}
          onClick={event => {
            // Enter, Space, switch control and screen reader activation have no pointer click count.
            event.stopPropagation()
            if (event.detail === 0) openActions()
          }}
          data-direction={mine ? 'outgoing' : 'incoming'} data-selected={selected}
          aria-label={parts ? m.text : undefined}
          className={parts ? 'chat-message-bubble chat-reply-parts flex max-w-full flex-col items-start gap-1.5 rounded-[20px] text-left text-[16px] leading-relaxed' : `chat-message-bubble max-w-full whitespace-pre-wrap [overflow-wrap:anywhere] text-left text-[16px] leading-relaxed px-4 py-2.5 transition-shadow ${mine ? 'btn-dark rounded-[20px] rounded-br-md shadow-[0_12px_28px_-18px_rgba(52,66,122,0.8)]' : 'glass-light text-ink rounded-[20px] rounded-bl-md'} ${selected ? 'ring-2 ring-sun/70' : ''}`}>
          {mine && m.voice && <span className="mr-1.5 inline-flex align-[-2px] opacity-60"><I.Mic className="h-3.5 w-3.5" /></span>}
          {parts ? parts.map((part, index) => (
            <span key={index} className="chat-reply-part max-w-full rounded-[20px] rounded-bl-md px-4 py-2.5 whitespace-pre-wrap [overflow-wrap:anywhere]">{part}</span>
          )) : m.text}
        </button>
        {actions}
        <span className={`chat-message-time mt-1 text-[10.5px] text-muted ${mine ? 'pr-1' : 'pl-1'}`}>{m.time}{mine && m.voice ? ` · ${t('talk.voiceMsg')}` : ''}</span>
      </div>
    </div>
  )
}
function Act({ icon: Icon, label, onClick, danger }: { icon: (p: { className?: string }) => React.ReactElement; label: string; onClick: () => void; danger?: boolean }) {
  return <button onClick={(e) => { e.stopPropagation(); onClick() }} className="inline-flex items-center gap-1.5 rounded-full glass-light px-3 py-1.5 text-[13px] text-ink"><Icon className={`h-3.5 w-3.5 ${danger ? 'text-coral' : 'text-sky-deep'}`} />{label}</button>
}

export function LetterCard({ l, person, onReadSource }: { l: Letter; person: Person; onReadSource?: () => void }) {
  const { t, lang } = useI18n()
  const reports = useContentReports()
  const zh = isZh(lang)
  // The server chose an instant using the time zone at submission. While
  // travelling, show that appointment and its local equivalent. A timer can
  // change a waiting label but cannot manufacture a reply.
  const [clockVersion, refreshClock] = useState(0)
  const appointment = l.serverId && l.timeZone && l.wantReply && !l.reply && (!l.replyState || l.replyState === 'queued') ? l.replyAt : undefined
  useEffect(() => {
    if (!appointment || appointment <= Date.now()) return
    const timer = window.setTimeout(() => refreshClock(n=>n+1), Math.min(86400000, appointment - Date.now() + 50))
    return () => clearTimeout(timer)
  }, [appointment, clockVersion])
  const scheduled = (at:number) => {
    const date = new Date(at)
    const format: Intl.DateTimeFormatOptions = { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' }
    const original = date.toLocaleString(lang, { ...format, timeZone: l.timeZone })
    const local = date.toLocaleString(lang, format)
    const planned = t('letter.pending', { when: original })
    return local === original ? planned : planned + (zh ? ' · 你这里是 ' : ' · Your time is ') + local
  }
  const servicePending = l.serverId && l.wantReply && !l.reply ? l.replyState === 'failed'
    ? (zh ? '回信暂未完成 · AI 撰写' : 'The reply could not be completed · Written by AI')
    : l.replyFailure?.code === 'SELF_HARM_SUPPORT_REQUIRED'
      ? (zh ? '原信已保存，这次不会生成 AI 回信。' : 'Your letter is saved. There will be no AI reply this time.')
    : l.replyFailure?.code === 'CONTENT_RESTRICTED'
      ? (zh ? '这封 AI 回信已隐藏，原信仍在。' : 'This AI reply is hidden. Your original letter is still here.')
    : l.replyState === 'blocked' || l.replyState === 'canceled'
      ? (zh ? '本次回信已停止 · AI 撰写' : 'This reply has stopped · Written by AI')
      : appointment && appointment > Date.now() ? scheduled(appointment)
      : l.replyState === 'running' ? (zh ? '正在处理回信 · AI 撰写' : 'Preparing the AI reply.')
      : (zh ? '正在等待回信 · AI 撰写' : 'Waiting for a reply · Written by AI')
    : undefined
  return (
    <div className="space-y-2.5">
      <div className="letter-paper rounded-2xl paper-fringe px-4 py-3.5 shadow-[0_12px_30px_-24px_rgba(52,66,122,0.6)]">
        <p className="font-mono text-[10px] tracking-[0.16em] text-ink-soft">{t('letter.mine', { date: l.date })}</p>
        <p className="mt-2 font-serif text-[16.5px] leading-[1.9] text-ink whitespace-pre-wrap [overflow-wrap:anywhere]">{l.text}</p>
        {onReadSource && <button type="button" onClick={onReadSource} className="mt-1 inline-flex min-h-11 items-center gap-1.5 text-[13px] text-sky-deep">
          <I.Keep className="h-4 w-4" />{zh ? '查看关联的回忆原文' : 'Read the linked original memory'}
        </button>}
      </div>
      {l.reply ? (
        <div data-letter-reply={l.serverId ?? l.id} tabIndex={-1} role="group" aria-label={t('letter.replyFrom', { name: person.name })}
          className={`ml-6 scroll-mt-3 rounded-2xl bg-sun-tint/70 ring-1 ring-sun/40 px-4 py-3.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-deep ${l.replyNew ? 'rise-in' : ''}`}>
          <div className="flex items-center gap-2 mb-1.5">
            <Lens world={person.world} avatar={person.avatar} name={person.name} size={24} />
            <span className="min-w-0 text-[13px] leading-relaxed text-sun-deep [overflow-wrap:anywhere]">{t('letter.replyFrom', { name: person.name })}</span>
            {reports && l.serverId && l.serverReplyId && <button type="button"
              className="ml-auto -my-2.5 min-h-11 shrink-0 px-1 text-[12px] text-ink-soft underline-offset-4 hover:underline"
              onClick={event=>{event.stopPropagation();reports.open({subjectType:'message',subjectId:l.serverReplyId!},{at:l.replyCreatedAt,text:l.reply})}}>
              {zh ? '举报回信' : 'Report reply'}
            </button>}
            {l.replyNew && <span className="ml-auto h-2 w-2 shrink-0 rounded-full bg-sky-deep" role="img" aria-label={zh ? '未读' : 'Unread'} />}
          </div>
          <p data-reply-body className="font-serif text-[16px] leading-[1.9] text-ink whitespace-pre-wrap [overflow-wrap:anywhere]">{l.reply}</p>
        </div>
      ) : servicePending ? <p className="ml-6 text-[13px] leading-relaxed text-ink-soft [overflow-wrap:anywhere]" role="status">{servicePending}</p> : l.wantReply && l.replyAt ? (
        <p className="ml-6 font-mono text-[10.5px] tracking-[0.12em] text-ink-soft">{t('letter.pending', { when: l.replyAt - Date.now() < 60000 ? t('letter.when.now') : t(isTomorrow(l.replyAt) ? 'letter.when.tomorrow' : 'letter.when.today') })}</p>
      ) : null}
    </div>
  )
}
export function Row({ k, v }: { k: string; v: string }) {
  return <div className="flex items-baseline justify-between gap-4 px-4 py-3.5"><span className="max-w-1/2 text-[14px] text-ink-soft [overflow-wrap:anywhere]">{k}</span><span className="min-w-0 text-[14.5px] text-ink text-right [overflow-wrap:anywhere]">{v}</span></div>
}

/* ================================ 写信 ================================ */
type LetterDraftRecord = { value: LetterDraft; version: object }
type LetterComposerProps = { person: Person; draftOwner: string; onClose: () => void; onSent: (l: Letter) => void; serviceAccount?: boolean; service?: LetterService; memory?: Memory }
const letterDrafts = new Map<string, LetterDraftRecord>()
if(typeof window!=='undefined'&&typeof window.addEventListener==='function')window.addEventListener('xijie:private-drafts-erased',event=>{const id=(event as CustomEvent<{accountId?:string}>).detail?.accountId;if(typeof id!=='string')return;for(const key of letterDrafts.keys()){try{if(JSON.parse(key)[0]==='account.'+id)letterDrafts.delete(key)}catch{/* Do not clear another identity based on a draft body. */}}})

export function LetterComposer(props: LetterComposerProps) {
  const { person, draftOwner, serviceAccount } = props
  const draftKey = JSON.stringify([draftOwner, serviceAccount && person.serverId ? ['server', person.serverId] : person.localId ? ['identity', person.localId] : ['legacy', person.id]])
  const requestPermission = useFeatureRequest(draftKey)
  return <LetterComposerView key={draftKey} {...props} draftKey={draftKey} requestPermission={requestPermission} />
}

function LetterComposerView({ person, onClose, onSent, draftKey, serviceAccount = false, service, memory, requestPermission }: LetterComposerProps & {
  draftKey: string; requestPermission: ReturnType<typeof useFeatureRequest>
}) {
  const { t, lang } = useI18n()
  const night = useContext(NightCtx)
  useStatusTone(night ? 'light' : 'dark')
  const [draft, setDraft] = useState<LetterDraftRecord>(() => {
    if (!service) return letterDrafts.get(draftKey)
      ?? { value: { text: '', wantReply: false, when: 'morning' }, version: {} }
    const value = service.draft()
    const awaitingPreferences = service.snapshot?.status !== 'ready' && !value.text && !value.sourceMemory && !service.pending()
    return { value: awaitingPreferences ? { ...value, wantReply: false } : value, version: {} }
  })
  const currentDraft = useRef(draft)
  currentDraft.current = draft
  const initialVersion = useRef(draft.version)
  const historyReady = service?.snapshot?.status === 'ready'
  const repliesPaused = service?.snapshot?.replyAvailable === false && !service.pending()
  useEffect(() => {
    const current = currentDraft.current
    if (!historyReady || !service || current.version !== initialVersion.current || current.value.text || current.value.sourceMemory || service.pending()) return
    const restored = service.draft()
    if (restored.wantReply !== current.value.wantReply) setDraft({ value: restored, version: current.version })
  }, [historyReady, service])
  const { text, wantReply, when } = draft.value
  const permissionNeeded = service?.snapshot?.replyPermissionRequired === true
  const needsStorage = service?.snapshot?.error === 'LETTER_STORAGE_PERMISSION_REQUIRED' && !service.pending()
  const hint = service && !wantReply
    ? (isZh(lang) ? '信件和已读记录私密保存在你的账号里，不会请 AI 回信。' : 'Your account keeps letters and read status private. No AI reply.')
    : needsStorage || permissionNeeded
    ? wantReply
      ? (isZh(lang) ? '寄出前会请你确认 AI 回信，也可以改为仅保存原信。' : 'Review AI replies before sending, or choose to save the letter only.')
      : (isZh(lang) ? '只保存原信，不会请 AI 回信。' : 'Save your letter without an AI reply.')
    : !repliesPaused
    ? !service || !wantReply ? t('letter.reply.ai') : when === 'morning'
      ? (isZh(lang) ? '按寄出时的时区，早上 8 点开始写 · AI 撰写' : 'AI starts at 8 AM in this time zone.')
      : (isZh(lang) ? '寄出后开始等候 AI 回信' : 'AI will start after you send.')
    : wantReply
        ? (isZh(lang) ? 'AI 回信暂不可用。关闭回信后，仍可将信存进信匣。' : 'AI replies are paused. Turn replies off to save your letter.')
        : (isZh(lang) ? 'AI 回信暂不可用，仍可保存原信。' : 'AI replies are paused. You can still save your letter.')
  const memoryCharacters = memory ? [...memory.body.trim()] : []
  const excerpt = memoryCharacters.slice(0, 600).join('')
  const includesExcerpt = !!excerpt && text.includes(excerpt)
  const source = memory?.serverId && memory.serverVersion ? { id: memory.serverId, version: memory.serverVersion } : undefined
  const alreadyLinked = source && source.id === draft.value.sourceMemory?.id && source.version === draft.value.sourceMemory?.version
  const canInclude = !!excerpt && (!includesExcerpt || !!source && !alreadyLinked)
  const sealing = useRef(false)
  const active = useRef(true)
  const [resumed] = useState(() => {
    const delivery = service?.inFlight?.()
    return delivery && { service, ...delivery }
  })
  const submitting = useRef(!!resumed)
  const [busy, setBusy] = useState(!!resumed)
  const locked = busy || !!service?.pending()
  const timers = useRef<number[]>([])
  const after = (ms: number, fn: () => void) => { timers.current.push(window.setTimeout(fn, ms)) }
  useEffect(() => { active.current = true; return () => { active.current = false; timers.current.forEach(clearTimeout) } }, [])
  const updateDraft = (patch: Partial<LetterDraft>) => {
    if (sealing.current || submitting.current || service?.pending()) return
    const next = { value: { ...currentDraft.current.value, ...patch }, version: {} }
    currentDraft.current = next
    if (service) service.saveDraft(next.value)
    else if (next.value.text.trim()) letterDrafts.set(draftKey, next)
    else letterDrafts.delete(draftKey)
    setDraft(next)
  }
  const [stage, setStage] = useState<'write' | 'fold' | 'fly' | 'done'>('write')
  const [letterSupport, setLetterSupport] = useState(false)
  const supportOpen = useRef(false)
  const closeAfterSupport = useRef(false)
  const finishLetter = () => {
    if (supportOpen.current) closeAfterSupport.current = true
    else onClose()
  }
  const uncertain = !!service?.pending() && !busy && stage === 'write'
  const [notice, setNotice] = useState<string | null>(null)
  useEffect(() => {
    if (!resumed) return
    const release = () => { submitting.current = false; setBusy(false) }
    if (resumed.service !== service) { release(); return }
    let present = true
    // Follow the original submission through a close/reopen. Never infer a
    // successful send from an empty pending slot or from matching text alone.
    void resumed.result.then(saved => {
      if (!present || !active.current) return
      if (saved.clientLetterId !== resumed.key || currentDraft.current.version !== initialVersion.current) { release(); return }
      sealing.current = true
      setStage('done')
      after(1400, finishLetter)
    }, error => {
      if (!present || !active.current) return
      release()
      setNotice(letterMessage(error, isZh(lang)))
      after(4000, () => setNotice(null))
    })
    return () => { present = false }
  }, [resumed, service])
  const letterBody = useRef<HTMLTextAreaElement>(null)
  const includeExcerpt = () => {
    if (!canInclude || locked) return
    const merged = includesExcerpt ? text : [currentDraft.current.value.text.trimEnd(), excerpt].filter(Boolean).join('\n\n')
    if ([...merged].length > 10000) {
      setNotice(isZh(lang) ? '这封信已接近一万字。请先腾出一些空间，再带入回忆。' : 'This letter is nearly 10,000 characters. Make some room before adding the memory.')
      return
    }
    setNotice(null)
    updateDraft({ text: merged, ...(source ? { sourceMemory: source } : {}) })
    letterBody.current?.focus({ preventScroll: true })
  }
  const close = () => { if (!sealing.current) onClose() }
  const nativeBackRoot = useRef<HTMLDivElement>(null)
  useNativeBack(() => {
    // Sealing already schedules delivery and dismissal; do not unmount it halfway.
    if (stage === 'write') close()
    return true
  }, true, 55, nativeBackRoot)
  const seal = async () => {
    if (sealing.current || submitting.current || (repliesPaused && !permissionNeeded && wantReply)) return
    const sentDraft = currentDraft.current
    const tx = sentDraft.value.text.trim(); if (!tx) return
    if (sentDraft.value.wantReply && needsCurrentSelfHarmSupport(tx)) {
      supportOpen.current = true
      setLetterSupport(true)
      if (!service) return
    }
    if (serviceAccount && !service) { setNotice(isZh(lang) ? '信件暂时无法寄出，内容已保留，请稍后重试。' : 'Your letter could not be sent right now. Its text is kept; please try again later.'); after(2400, () => setNotice(null)); return }
    let letter: Letter
    if (service) {
      submitting.current = true; setBusy(true); setNotice(null)
      try {
        if (!service.pending() && (needsStorage || (permissionNeeded && wantReply) || !historyReady)) {
          const allowed = await requestPermission(wantReply ? 'letterReply' : 'letter',
            !wantReply ? 'save' : needsStorage || permissionNeeded ? 'review' : 'check', () => {
              if (!active.current) return
              setNotice(isZh(lang) ? '暂时无法保存，原文已保留。请稍后再试。' : 'Unable to save right now. Your draft is here. Try again shortly.')
              after(4000, () => setNotice(null))
            })
          if (!allowed || !active.current || sentDraft !== currentDraft.current) return
          await service.refresh()
          if (!active.current || sentDraft !== currentDraft.current || service.pending()) return
          if (service.snapshot.status !== 'ready' || (wantReply && service.snapshot.replyAvailable === false)) {
            setNotice(isZh(lang) ? '这封信还没寄出，原文已保留。请检查回信选项或稍后重试。'
              : 'Your letter is still a draft. Check the reply option or try again later.')
            return
          }
        }
        letter = letterView(await service.send(sentDraft.value), nid(), lang)
      }
      catch (error) {
        if (active.current) { setNotice(letterMessage(error, isZh(lang))); after(4000, () => setNotice(null)) }
        return
      } finally { submitting.current = false; if (active.current) setBusy(false) }
      if (!active.current) return
    } else letter = { id: Date.now(), date: fmtDate(lang), text: tx, wantReply: sentDraft.value.wantReply, replyAt: sentDraft.value.wantReply ? (sentDraft.value.when === 'now' ? Date.now() + 2600 : nextMorning()) : undefined }
    sealing.current = true
    const deliver = () => {
      if (!service) { onSent(letter); if (letterDrafts.get(draftKey)?.version === sentDraft.version) letterDrafts.delete(draftKey) }
    }
    haptic([8, 40, 12])
    if (fxPrefs.calm) { deliver(); setStage('done'); after(1400, finishLetter); return }
    setStage('fold')
    after(650, () => setStage('fly'))
    after(1500, () => { setStage('done'); deliver(); chime('tick') })
    after(2900, finishLetter)
  }
  return (
    <div ref={nativeBackRoot} role="dialog" aria-modal="true" aria-label={t('letter.to', { name: person.name })} className="absolute inset-0 z-[90] overflow-hidden" style={{ background: 'var(--wb)' }}>
      {stage !== 'write' && <div className="absolute inset-x-0 top-[var(--app-status-height)] h-[42%] animate-fade-slow"><WorldScene world={person.world} /><div className="absolute inset-x-0 bottom-0 h-2/3" style={{ background: `linear-gradient(to bottom, transparent, var(--wb))` }} /></div>}
      {stage !== 'write' && (
        <div className="absolute left-1/2 top-[19%] -translate-x-1/2 -translate-y-1/2 flex flex-col items-center">
          {(stage === 'fly' || stage === 'done') && <span className="absolute"><Arrival world={person.world} /></span>}
          <span className={`h-14 w-14 rounded-full glass-light flex items-center justify-center text-ink transition-all duration-500 ${stage === 'done' ? 'ring-2 ring-sun scale-110' : 'opacity-80'}`}><LetterGlyph world={person.world} className="h-7 w-7" /></span>
        </div>
      )}

      <div inert={stage !== 'write'} className="letter-layout absolute inset-0 flex flex-col overflow-y-auto overscroll-contain scroll-quiet" style={{ perspective: 1200 }}>
        <div className={`sticky top-0 z-10 shrink-0 pt-[calc(var(--app-status-height)+6px)] px-5 flex items-center justify-between transition-opacity duration-300 ${stage === 'write' ? '' : 'opacity-0'}`} style={{ background: 'var(--wb)' }}>
          <button onClick={close} disabled={stage !== 'write'} aria-label={t('common.close')} className="h-12 w-12 flex items-center justify-center rounded-full glass-light text-ink-soft"><I.X className="h-5 w-5" /></button>
          <span className="font-mono text-[10px] tracking-[0.2em] text-muted">{fmtDate(lang)}</span>
        </div>
        <div className="letter-writing-area relative flex flex-col flex-[1_0_auto] mx-5 my-4">
          <div className="letter-paper relative flex flex-col flex-auto rounded-[24px] paper-fringe shadow-[0_30px_60px_-36px_rgba(52,66,122,0.6)] origin-center"
            style={{
              transition: 'transform .65s cubic-bezier(0.65,0,0.35,1), opacity .4s, border-radius .4s',
              transform: stage === 'write' ? 'none' : stage === 'fold' ? 'rotateX(58deg) scaleY(0.34) scaleX(0.82)' : 'translateY(-420px) scale(0.06)',
              opacity: stage === 'fly' || stage === 'done' ? 0 : 1,
              transitionDuration: stage === 'fly' ? '.8s, .8s, .4s' : undefined,
            }}>
            <div className={`flex-auto flex flex-col px-6 pt-6 pb-4 transition-opacity duration-200 ${stage === 'write' ? '' : 'opacity-0'}`}>
              <h2 className="font-serif text-[24px] text-ink [overflow-wrap:anywhere]">{t('letter.to', { name: person.name })}</h2>
              {memory && excerpt && <div className="mt-3 flex shrink-0 flex-wrap items-center gap-x-3 rounded-xl border border-line px-3 py-1">
                <div className="min-w-0 flex-1">
                  <p className="text-[11px] text-ink-soft">{isZh(lang) ? '这段回忆' : 'Memory'}</p>
                  <p className="truncate text-[13px] text-ink">{memory.title}</p>
                </div>
                <button type="button" onClick={includeExcerpt} disabled={locked || !canInclude} className="shrink-0 min-h-11 text-[13px] font-medium text-sky-deep disabled:text-ink-soft">
                  {includesExcerpt ? (canInclude ? (isZh(lang) ? '关联这段回忆' : 'Link this memory') : (isZh(lang) ? '已带入正文' : 'Added to the letter')) : memoryCharacters.length > 600
                    ? (isZh(lang) ? '带入开头 600 字' : 'Add first 600 characters')
                    : (isZh(lang) ? '带入正文' : 'Add to letter')}
                </button>
              </div>}
              {draft.value.sourceMemory && <div className="flex shrink-0 items-center justify-between gap-2">
                <p className="text-[12px] text-ink-soft">{isZh(lang) ? '信件与这段回忆关联' : 'Letter linked to this memory'}</p>
                <button type="button" disabled={locked} className="min-h-10 text-[12px] text-sky-deep" onClick={() => updateDraft({ sourceMemory: undefined })}>
                  {isZh(lang) ? '取消关联' : 'Unlink'}
                </button>
              </div>}
              <textarea ref={letterBody} autoFocus value={text} readOnly={locked} onChange={(e) => updateDraft({ text: e.target.value })} aria-label={t('letter.ph')} placeholder={t('letter.ph')} className="mt-3 min-h-[112px] flex-1 resize-none bg-transparent outline-none font-serif text-[18px] leading-[34px] text-ink placeholder:text-ink-soft caret-sky-deep focus-visible:outline-2 focus-visible:outline-sky-deep" />
            </div>
            {stage === 'fold' && <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 h-10 w-10 rounded-full pop-in" style={{ background: 'radial-gradient(circle, #f6dcae, #c99b56)', boxShadow: '0 0 24px rgba(235,201,149,0.9)' }} />}
          </div>
          {stage === 'fly' && <span className="absolute left-1/2 top-1/2 h-3 w-3 -ml-1.5 rounded-full dot-fly" style={{ background: '#fff7e6', boxShadow: '0 0 18px 6px rgba(235,201,149,0.85)', ['--dx' as string]: '0px', ['--dy' as string]: '-360px' } as React.CSSProperties} />}
        </div>
        <div className={`letter-controls shrink-0 px-5 pb-[max(36px,var(--app-safe-bottom))] transition-opacity duration-300 ${stage === 'write' ? '' : 'opacity-0 pointer-events-none'}`}>
          <fieldset disabled={locked} className="min-w-0" aria-describedby="letter-choice-detail">
            <legend className="sr-only">{isZh(lang) ? '这封信的处理方式' : 'For this letter'}</legend>
            <div className="grid grid-cols-2 gap-1.5 rounded-2xl glass-light p-1">
              {[false,true].map(reply => <label key={String(reply)} className={'flex min-h-12 items-center gap-2 rounded-xl px-2 py-2 text-[14px] leading-snug ' +
                (wantReply === reply ? 'bg-paper font-semibold text-ink shadow-sm' : 'text-ink-soft')}>
                <input type="radio" className="size-4 shrink-0 accent-sky-deep" name="letter-intent" value={reply ? 'reply' : 'save'}
                  checked={wantReply === reply} disabled={locked || (reply && repliesPaused && !permissionNeeded && !wantReply)}
                  onChange={() => { if (!locked) updateDraft({ wantReply:reply }) }} />
                <span>{reply ? isZh(lang) ? '请求 AI 回信' : 'Ask for an AI reply' : isZh(lang) ? '仅保存原信' : 'Save letter only'}</span>
              </label>)}
            </div>
            {!uncertain && <p id="letter-choice-detail" className="mt-2 text-center text-[13px] leading-relaxed text-ink-soft">
              {hint}
            </p>}
          </fieldset>
          {wantReply && (
            <div className="mt-2.5 flex gap-1 rounded-full bg-black/[0.04] p-1" role="group" aria-label={isZh(lang) ? '回信时间' : 'Reply time'}>
              {(['morning', 'now'] as const).map((k) => <button key={k} disabled={locked} onClick={() => updateDraft({ when: k })} aria-pressed={when === k} className={`flex-1 min-h-12 rounded-full px-1.5 py-1 text-[14px] transition-colors ${when === k ? 'bg-paper text-ink shadow-sm' : 'text-ink-soft'}`}>{t(k === 'morning' ? 'letter.when.morning' : 'letter.when.now')}</button>)}
            </div>
          )}
          {uncertain && <p id="letter-choice-detail" role="status" className="mt-2 text-center text-[13px] leading-relaxed text-ink-soft">
            {!wantReply
              ? (isZh(lang) ? '尚未确认。重试仍只保存到信匣。' : 'Not confirmed yet. Retry saves the letter only.')
              : when==='morning'
                ? (isZh(lang) ? '尚未确认。重试仍按原时区预约早上 8 点回信。' : 'Not confirmed yet. Retry keeps 8 AM in the original time zone.')
                : (isZh(lang) ? '尚未确认。重试仍会请 TA 现在回信。' : 'Not confirmed yet. Retry requests a reply now.')}
          </p>}
          {repliesPaused && !permissionNeeded && service && <button type="button" disabled={service.snapshot.status==='loading'}
            className="min-h-11 w-full text-sm text-sky-deep" onClick={()=>void service.refresh(true)}>
            {isZh(lang) ? '重新查询回信是否可用' : 'Check reply availability again'}
          </button>}
          {notice && !uncertain && stage === 'write' && <p role="status" className="mt-2 text-center text-sm text-ink">{notice}</p>}
          <button onClick={() => void seal()} disabled={!text.trim() || busy || stage !== 'write' || (repliesPaused && !permissionNeeded && wantReply)} aria-busy={busy} className="letter-seal mt-3 w-full min-h-14 rounded-full btn-dark px-3 text-[16px] font-semibold active:scale-[0.98] transition-all">
            {busy ? wantReply ? (isZh(lang) ? '正在确认…' : 'Checking…') : (isZh(lang) ? '正在保存…' : 'Saving…') : uncertain ? (isZh(lang) ? '按原选择重试' : 'Retry this letter')
              : wantReply ? (isZh(lang) ? '寄出并请 TA 回信' : 'Send and request a reply') : (isZh(lang) ? '只保存到信匣' : 'Save to letterbox only')}
          </button>
        </div>
      </div>
      {letterSupport && <SafetySupport lang={lang} onClose={() => {
        supportOpen.current = false
        setLetterSupport(false)
        if (closeAfterSupport.current) onClose()
      }} />}
      {stage === 'done' && <Toast text={t('letter.kept')} />}
    </div>
  )
}

/* ================================ 通话 ================================ */
type CallState = 'primer' | 'connecting' | 'listening' | 'thinking' | 'replying' | 'interrupted'
export function CallOverlay({ person, mode, onSwitchVoice, onClose, onEnd,serviceAccount=false,voiceService,onServiceFeedback,reviewPermission }: { serviceAccount?:boolean;voiceService?:VoiceCallContext;reviewPermission?:boolean;onServiceFeedback?:(message:string)=>void;person: Person; mode: 'voice' | 'video'; onSwitchVoice: () => void; onClose: () => void; onEnd: (secs: number) => void }) {
  const { t, lang } = useI18n()
  const night = useContext(NightCtx)
  useStatusTone(night ? 'light' : 'dark')
  const lines = callLines(lang)
  const video = mode === 'video'
  const preview=serviceAccount&&video,realVoice=serviceAccount&&!video&&!!voiceService,voice=useVoiceCall(realVoice?voiceService:undefined),zh=isZh(lang)
  const [prototypeState, setSt] = useState<CallState>(preview ? 'listening' : 'primer')
  const st:CallState=realVoice?voice.phase:prototypeState
  const [prototypeCaption,setCap]=useState('')
  const cap=realVoice?voice.caption:preview&&st!=='primer'?(zh?'资料照片的动态预览，不是实时视频。':'An animated profile photo preview, not live video.'):prototypeCaption
  const [prototypeSeconds,setSecs]=useState(0)
  const secs=realVoice?voice.seconds:prototypeSeconds
  const [prototypeMuted,setMuted]=useState(false)
  const muted=realVoice?voice.muted:prototypeMuted
  const [captions, setCaptions] = useState(true)
  const [prototypeLoud,setLoud]=useState(true)
  const loud=realVoice?voice.loud:prototypeLoud
  const live = !preview&&st !== 'primer' && st !== 'connecting'
  const closeCall = () => {
    window.speechSynthesis?.cancel()
    if(serviceAccount){if(realVoice)void voice.end().finally(onClose);else onClose();return}
    if (live) onEnd(secs)
    else onClose()
  }
  const lastVoiceFeedback=useRef('')
  const voiceAlert=useRef<HTMLParagraphElement>(null)
  useEffect(()=>{
    if(voice.error&&st==='primer')voiceAlert.current?.scrollIntoView({block:'center',behavior:'instant'})
  },[voice.error,st])
  useEffect(()=>{if(voice.error&&voice.error!==lastVoiceFeedback.current)onServiceFeedback?.(voice.error);lastVoiceFeedback.current=voice.error},[voice.error,onServiceFeedback])
  useEffect(()=>{if(realVoice&&voice.call&&['ended','failed','expired'].includes(voice.call.state))onClose()},[realVoice,voice.call?.state,onClose])
  const nativeBackRoot = useRef<HTMLDivElement>(null)
  useNativeBack(() => { closeCall(); return true }, true, 40, nativeBackRoot)
  const timers = useRef<number[]>([])
  const after = (ms: number, fn: () => void) => { timers.current.push(window.setTimeout(fn, ms)) }
  const clear = () => { timers.current.forEach(clearTimeout); timers.current = [] }
  useEffect(() => () => { clear(); window.speechSynthesis?.cancel() }, [])
  useEffect(() => { if (!live||realVoice||preview) return; const id = window.setInterval(() => setSecs((s) => s + 1), 1000); return () => clearInterval(id) }, [live,realVoice,preview])

  const type = (full: string, done?: () => void) => {
    setCap(''); let i = 0
    const tick = () => { i++; setCap(full.slice(0, i)); if (i < full.length) timers.current.push(window.setTimeout(tick, 42)); else done?.() }
    timers.current.push(window.setTimeout(tick, 120))
  }
  const say = (line: string) => { setSt('replying'); if ((person.hasVoice || video) && loud) speak(line, lang, person); type(line, () => after(500, () => setSt('listening'))) }
  const start = () => {
    if(preview){setSt('listening');return}
    if(serviceAccount){if(realVoice)void voice.start();else onServiceFeedback?.(zh?'语音通话暂时不可用。':'Voice calling is currently unavailable.');return}
    setSt('connecting'); haptic(8)
    after(fxPrefs.calm ? 200 : 1050, () => { haptic([10, 30, 10]); chime('connect'); say(video ? lines.openVideo : person.hasVoice ? lines.openVoice : lines.openNoVoice) })
  }
  const talk = () => { if(serviceAccount){if(realVoice)voice.listen();return};clear(); setSt('thinking'); after(900, () => say(lines.ack)) }
  const interrupt = () => { if(serviceAccount){if(realVoice)voice.interrupt();return};clear(); window.speechSynthesis?.cancel(); setSt('interrupted'); setCap(''); after(700, () => setSt('listening')) }
  const label: Record<CallState, string> = { primer: '', connecting: t('call.connecting'), listening: preview?(zh?'预览中':'Preview'):t('call.listening'), thinking: t('call.thinking'), replying: t('call.replying', { name: person.name }), interrupted: t('call.interrupted') }
  const speaking = st === 'replying'

  return (
    <div ref={nativeBackRoot} role="dialog" aria-modal="true" aria-label={preview?(zh?'动态照片预览':'Moving photo preview'):t(video ? 'call.video.label' : 'call.label')} className="call-shell absolute inset-0 z-[80] flex flex-col overflow-hidden" data-tone={night ? 'night' : 'day'}>
      {night && <DeepField />}
      <div className="call-scene absolute inset-x-0 top-[var(--app-status-height)] bottom-0" aria-hidden><WorldScene world={person.world} /></div>
      <div className="call-scrim absolute inset-0" aria-hidden />

      <div className="relative z-10 shrink-0 pt-[calc(var(--app-status-height)+6px)] px-5 flex items-center gap-3">
        <button autoFocus onClick={closeCall} aria-label={t('common.back')} className="call-surface h-12 w-12 shrink-0 flex items-center justify-center rounded-full glass-dim"><I.Back className="h-5 w-5" /></button>
        <div className="min-w-0 flex-1 text-center">
          <div title={person.name} className="truncate font-serif text-[22px] leading-tight tracking-[0.1em]">{person.name}</div>
          <div className="call-secondary call-kind mt-1 text-balance break-words font-mono text-[10.5px] leading-[1.35] tracking-[0.02em]">{preview?(zh?'动态照片预览':'Moving photo preview'):video ? t('call.video.label') : t('call.label')}</div>
        </div>
        <div className="call-secondary h-11 w-11 shrink-0 flex items-center justify-center font-mono text-[11px]">{live ? fmtDuration(secs) : ''}</div>
      </div>

      <div className="relative z-10 flex-1 min-h-0 overflow-y-auto scroll-quiet">
      <div className="min-h-full flex flex-col items-center justify-center px-6 py-4">
        <div className={`call-portrait relative shrink-0 flex items-center justify-center ${video ? 'call-portrait-video' : ''}`}>
          {speaking && [0, 1, 2].map((i) => <span key={i} className={`absolute ${video ? 'rounded-[110px]' : 'rounded-full'} border border-sun/60 fx ring-out`} style={{ inset: 26, animationDelay: `${i * 0.6}s`, animationDuration: '2.2s' }} />)}
          {st === 'listening' && !muted && [0, 1].map((i) => <span key={i} className={`absolute ${video ? 'rounded-[110px]' : 'rounded-full'} border border-lake/60 fx ring-out`} style={{ inset: 30, animationDelay: `${i * 0.9}s`, animationDuration: '2.6s' }} />)}
          {video && person.avatar ? (
            <span className="relative block h-[86%] w-[190px] max-w-[90%] rounded-[100px] overflow-hidden" style={{ boxShadow: '0 0 0 1px rgba(235,201,149,0.7), 0 30px 60px -30px rgba(0,0,0,0.9)' }}>
              <img src={lg(person.avatar)} alt="" className={`absolute inset-0 h-full w-full object-cover ${live || preview ? 'fx livecam' : ''}`} />
              <span className="absolute inset-0" style={{ background: 'radial-gradient(circle at 30% 18%, rgba(255,255,255,0.35), transparent 40%)' }} />
            </span>
          ) : <Lens world={person.world} avatar={person.avatar} name={person.name} size={168} dark={night} glow={speaking} />}
          {!video && (st === 'connecting' || live) && <ArcRing size={196} lit={6} seq={st === 'connecting'} step={150} className="absolute" />}
        </div>

        {st === 'primer' ? (
          <div className="mt-4 text-center rise-in">
            <h2 className="font-serif text-[24px] tracking-[0.08em]">{video ? t('call.primer.video') : t('call.primer')}</h2>
            <p className="call-secondary mt-2 text-[13.5px]">{preview?(zh?'仅预览资料照片，不使用麦克风或摄像头。':'Profile photo preview only. Microphone and camera are not used.'):realVoice?(zh?'连接后，OpenAI 会处理麦克风声音和必要的人物资料，用标准 AI 合成声音回应。不会开启摄像头。':'When connected, OpenAI processes your microphone audio and necessary character details to respond in a standard AI voice. Your camera stays off.'):t('call.primer.note')}</p>
            <button onClick={start} disabled={realVoice&&voice.busy} className="call-primary mt-5 min-h-14 px-9 py-2 rounded-full btn-light text-[16.5px] font-semibold tracking-[0.12em] active:scale-[0.98] transition-transform">{preview?(zh?'开始预览':'Start preview'):realVoice&&voice.busy?(zh?'正在准备…':'Preparing…'):t('call.connect')}</button>
            {realVoice&&voiceService&&<details open={reviewPermission} className="mt-3 text-left text-[12px]"><summary>{zh?'查看语音处理授权':'Voice processing permission'}</summary><VoiceCallsPermission sessionId={voiceService.sessionId} onUnauthorized={voiceService.onUnauthorized}/></details>}
            {realVoice&&voice.error&&<p ref={voiceAlert} role="alert" className="call-secondary mt-3 text-[13px]">{voice.error}</p>}
          </div>
        ) : (
          <div className="mt-4 w-full text-center">
            <div role="status" className="call-secondary font-mono text-[10.5px] tracking-[0.24em] uppercase">{label[st]}</div>
            {captions && <p className="call-caption mt-3 min-h-[4rem] font-serif text-[21px] leading-relaxed">{cap || (st === 'listening' ? t('call.idle') : '')}{speaking && <span className="caret ml-0.5 inline-block h-[1em] w-px bg-current opacity-70 align-middle" />}</p>}
          </div>
        )}
      </div>
      </div>

      {realVoice && voice.busy && !live && <div className="relative z-10 shrink-0 px-4 pb-6 text-center">
        <button type="button" onClick={closeCall} className="call-surface min-h-12 rounded-full px-8 glass-dim">
          {zh ? '取消连接' : 'Cancel call'}
        </button>
      </div>}
      {live && (
        <div className="relative z-10 shrink-0 px-4 pb-6 rise-in">
          <div className="flex justify-center mb-4">
            {st === 'replying' || st === 'thinking'
              ? <button onClick={interrupt} className="call-surface h-16 w-16 flex flex-col items-center justify-center rounded-full glass-dim active:scale-95 transition-transform"><I.Stop className="h-6 w-6" /><span className="mt-0.5 text-[10px]">{t('call.interrupt')}</span></button>
              : <button onClick={talk} disabled={muted||preview} className="call-primary relative h-16 w-16 flex items-center justify-center rounded-full btn-light active:scale-95 transition-transform"><I.Mic className="h-7 w-7" /><span className="sr-only">{t('call.talk')}</span></button>}
          </div>
          <div className="grid grid-cols-4 gap-2">
            <CallBtn icon={muted ? I.MicOff : I.Mic} label={t('call.mute')} on={muted} onClick={() => realVoice?voice.mute():setMuted((v) => !v)} disabled={preview} />
            <CallBtn icon={I.Captions} label={t('call.captions')} on={captions} onClick={() => setCaptions((v) => !v)} />
            <CallBtn icon={I.Speaker} label={realVoice && !voice.outputRoute ? (zh ? '声音' : 'Sound')
              : voice.outputRoute?.route === 'external' ? (zh ? '外接设备' : 'Audio device') : t('call.speaker')}
              on={loud} onClick={() => {if(realVoice)voice.speaker();else{setLoud((v) => !v);window.speechSynthesis?.cancel()}}}
              disabled={preview || realVoice && voice.outputRoute?.switchable === false} />
            <button onClick={closeCall} className="flex min-w-0 flex-col items-center gap-1.5"><span className="w-full max-w-14 aspect-square rounded-full bg-coral text-pearl flex items-center justify-center active:scale-95 transition-transform"><I.Hangup className="h-6 w-6" /></span><span className="call-secondary max-w-full text-[11.5px] [overflow-wrap:anywhere]">{t('call.hangup')}</span></button>
          </div>
          {video && <button onClick={onSwitchVoice} className="call-secondary mt-1 min-h-11 mx-auto block text-[12.5px] underline underline-offset-2">{t('call.toVoice')}</button>}
        </div>
      )}
    </div>
  )
}
function CallBtn({ icon: Icon, label, on, onClick,disabled=false }: { disabled?:boolean;icon: (p: { className?: string }) => React.ReactElement; label: string; on: boolean; onClick: () => void }) {
  return (
    <button onClick={onClick} disabled={disabled} aria-pressed={on} className="flex min-w-0 flex-col items-center gap-1.5">
      <span className={`w-full max-w-14 aspect-square rounded-full flex items-center justify-center transition-colors active:scale-95 ${on ? 'call-primary btn-light' : 'call-surface glass-dim'}`}><Icon className="h-6 w-6" /></span>
      <span className="call-secondary max-w-full text-[11.5px] [overflow-wrap:anywhere]">{label}</span>
    </button>
  )
}

/* ============================== 关于 TA =============================== */
export type PersonManagement = {
  voiceContext?:import('./model').PersonVoiceContext
  readStory: (signal: AbortSignal) => Promise<string>
  save: (patch: Partial<Person>) => Promise<void>
  replacePhotos: (selection: PhotoChoice[]) => Promise<void>
  move: (world: WorldId) => Promise<void>
  remove: () => Promise<void>
  reload: () => Promise<void>
}

export function PersonStoryReader({ person, managed, serviceAccount, onClose }: {
  person: Person; managed?: PersonManagement; serviceAccount: boolean; onClose: () => void
}) {
  const { lang } = useI18n()
  const zh = isZh(lang)
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ kind: 'loading' | 'unavailable' | 'denied' | 'expired' } | { kind: 'ready'; story?: string }>({ kind: 'loading' })
  const readingArea = useRef<HTMLElement>(null)
  const read = useRef(managed?.readStory)
  read.current = managed?.readStory
  const canRead = !!managed?.readStory
  useEffect(() => {
    if (!serviceAccount) return
    let controller: AbortController | undefined
    function refresh() {
      controller?.abort()
      setResult({ kind: 'loading' })
      if (document.hidden) return
      if (!read.current) { setResult({ kind: 'unavailable' }); return }
      const request = new AbortController()
      controller = request
      const timeout = window.setTimeout(() => {
        request.abort()
        setResult({ kind: 'unavailable' })
      }, 15_000)
      request.signal.addEventListener('abort', () => clearTimeout(timeout), { once: true })
      void read.current(request.signal).then(story => {
        if (!request.signal.aborted) setResult({ kind: 'ready', story })
      }).catch((error: { status?: number }) => {
        if (!request.signal.aborted) setResult({ kind: error?.status === 401 ? 'expired' : error?.status === 403 || error?.status === 404 ? 'denied' : 'unavailable' })
      }).finally(() => clearTimeout(timeout))
    }
    refresh()
    document.addEventListener('visibilitychange', refresh)
    return () => { controller?.abort(); document.removeEventListener('visibilitychange', refresh) }
  }, [serviceAccount, canRead, person.serverId, attempt])

  const visible = serviceAccount ? result : { kind: 'ready' as const, story: person.sourceStory }
  const author = zh ? `你为「${person.name}」写下的原文` : `Your original words about ${person.name}`
  return <Sheet tall title={zh ? '人物故事原文' : 'Original story'} onClose={onClose}>
    <section ref={readingArea} tabIndex={0} aria-label={author} className="rounded-xl focus-visible:outline-2 focus-visible:outline-sky-deep">
    {visible.kind === 'ready' ? visible.story?.trim()
      ? <article>
        <p className="py-2 text-[13px] text-ink-soft">{author}</p>
        <p dir="auto" className="whitespace-pre-wrap [overflow-wrap:anywhere] text-[16px] leading-relaxed text-ink">{visible.story}</p>
      </article>
      : <p role="status" className="py-3 text-sm text-ink-soft">{zh ? '这位人物还没有保存过故事原文。' : 'No original story has been saved for this person.'}</p>
      : <div role="status" className="py-3 text-sm text-ink-soft">
        {visible.kind === 'loading' ? zh ? '正在读取原文…' : 'Loading the original story…'
          : visible.kind === 'expired' ? zh ? '登录已失效，请重新登录后查看。' : 'Sign in again to read this story.'
          : visible.kind === 'denied' ? zh ? '这位人物已被移除，或当前账号无法查看。' : 'This person was removed or is unavailable to this account.'
          : zh ? '暂时无法读取原文。' : 'The original story could not be loaded.'}
        {visible.kind === 'unavailable' && <button type="button" className="ml-2 min-h-11 underline text-sky-deep" onClick={() => { readingArea.current?.focus(); setAttempt(n => n + 1) }}>{zh ? '重试' : 'Retry'}</button>}
      </div>}
    </section>
  </Sheet>
}

/* ================================ 围坐 ================================ */
export function Gathering({ world, people, allPeople = people, chat, draftOwner, focusMessageId, onPersist, onBack, onOpen, serviceAccount = false, serviceConversation }: { world: WorldId; people: Person[]; allPeople?: Person[]; chat?: Msg[]; draftOwner: string; focusMessageId?: number; onPersist: (m: Msg[]) => void; onBack: () => void; onOpen: (id: number) => void; serviceAccount?: boolean; serviceConversation?: ServiceConversation }) {
  const { t, lang } = useI18n()
  const night = useContext(NightCtx)
  useStatusTone(night ? 'light' : 'dark')
  const nowT = () => fmtTime(lang)
  const [demoThread, setThread] = useConversationHistory(serviceAccount ? undefined : chat, serviceAccount ? () => {} : onPersist, () => [{ id: nid(), kind: 'note', text: t('gather.note') }])
  const [draft, storeDraft] = useConversationDraft(draftOwner, `g:${world}`, serviceAccount)
  const remote = useServiceConversation(serviceConversation, undefined, text => {
    if (draft.trim() === text) storeDraft('')
  })
  const requestGathering = useFeatureRequest(remote.key)
  const [note] = useState<Msg>(() => ({ id: nid(), kind: 'note', text: t('gather.note') }))
  const thread = useMemo(() => serviceConversation ? [note, ...remote.messages] : demoThread, [serviceConversation, note, remote.messages, demoThread])
  const draftRevision = useRef(0)
  const setDraft = (value: string) => { draftRevision.current++; storeDraft(value) }
  const displayedDraft = serviceConversation ? remote.pendingText ?? draft : draft
  const [demoTyping, setTyping] = useState(false)
  const typing = serviceConversation ? remote.typing : demoTyping
  const [notice, setNotice] = useState<string | null>(null)
  const [composerFeedback, setComposerStatus] = useState<string | null>(null)
  const gatherPaused = remote.historyPaused || !!serviceConversation && remote.canSend === false &&
    (remote.pendingText === undefined || !!remote.editRejectedText)
  const composerStatus = remote.retryText ? retryNotice(isZh(lang), remote.retryWaiting) : gatherPaused
    ? people.length < 2
      ? isZh(lang) ? '围坐至少需要两位人物，暂时不能发送。可以回看对话，继续写草稿。' : 'A gathering needs at least two people. You can still read and write a draft.'
      : isZh(lang) ? '围坐暂时不能发送。可以回看对话，继续写草稿。' : 'Sending is paused. You can read the gathering and keep writing a draft.'
    : composerFeedback
  const unavailable = () => setNotice(isZh(lang) ? '暂时无法发送这段话，内容已保留，请稍后再试。' : 'Gathering messages cannot be sent right now. Your input is kept; please try again later.')
  useEffect(() => { if (!notice) return; const timer = window.setTimeout(() => setNotice(null), 2400); return () => clearTimeout(timer) }, [notice])
  useEffect(() => {
    if (!remote.feedback) return
    if (remote.feedback.placement === 'composer') setComposerStatus(remote.feedback.text)
    else setNotice(remote.feedback.text)
    remote.clearFeedback()
  }, [remote.feedback, remote.clearFeedback])
  const [selected, setSelected] = useState<number | null>(null)
  const timers = useRef<number[]>([])
  const { scroller, highlighted } = useThreadScroll(thread, typing, serviceConversation ? remote.focusServerId : focusMessageId, serviceConversation ? remote.markRepliesRead : undefined)
  const paging = useRef(false)
  useEffect(() => {
    const list = scroller.current
    if (!list || !serviceConversation) return
    const scroll = () => {
      if (remote.loading || paging.current) return
      const load = list.scrollTop <= 24 && remote.hasOlder ? remote.loadOlder
        : list.scrollHeight - list.scrollTop - list.clientHeight < 90 && remote.hasNewer ? remote.loadNewer : undefined
      if (!load) return
      paging.current = true; void load().finally(() => { paging.current = false })
    }
    list.addEventListener('scroll', scroll, { passive: true })
    return () => list.removeEventListener('scroll', scroll)
  }, [serviceConversation, remote.hasOlder, remote.hasNewer, remote.loading, remote.loadOlder, remote.loadNewer, scroller])
  const nativeBackRoot = useRef<HTMLDivElement>(null)
  useNativeBack(() => {
    if (selected === null) return false
    setSelected(null)
    return true
  }, selected !== null, 10, nativeBackRoot)
  useEffect(() => () => timers.current.forEach(clearTimeout), [])
  const [localSupport, setLocalSupport] = useState(false)
  const send = () => {
    const tx = displayedDraft.trim(); if (!tx || gatherPaused) return
    if (!serviceConversation && needsCurrentSelfHarmSupport(tx)) { setLocalSupport(true); return }
    if (serviceConversation) {
      if (remote.sending || !!remote.retryWaiting) return
      setComposerStatus(null)
      const revision = draftRevision.current
      const submit = async () => {
        if (remote.retryText) return remote.retryText()
        if (!await requestGathering('gather') || revision !== draftRevision.current) return false
        return remote.send(tx)
      }
      void submit().then(accepted => {
        if (!accepted) return
        if (revision === draftRevision.current && draft.trim() === tx) setDraft('')
        haptic(6)
      })
      return
    }
    if (serviceAccount) { unavailable(); return }
    setDraft(''); haptic(6)
    setThread((tt) => [...tt, { id: nid(), kind: 'me', time: nowT(), text: tx, at: Date.now() }])
    const order = [...people].sort(() => Math.random() - 0.5).slice(0, 3)
    order.forEach((p, i) => {
      timers.current.push(window.setTimeout(() => setTyping(true), 600 + i * 1500))
      timers.current.push(window.setTimeout(() => {
        const r = buildReply(lang, p, tx)
        setThread((tt) => [...tt, { id: nid(), kind: 'him', time: nowT(), text: r.text, who: p.id, at: Date.now() }])
        setTyping(i < order.length - 1)
      }, 1500 + i * 1500))
    })
  }
  return (
    <div ref={nativeBackRoot} className={`gathering absolute inset-0 flex flex-col overflow-hidden wb-${world}`} style={{ background: 'var(--chat-surface)' }}>
      <div className="absolute inset-x-0 top-[var(--app-status-height)] h-[34%] overflow-hidden" aria-hidden>
        <div className="absolute inset-0" style={{ filter: night ? 'blur(1.5px) brightness(.68)' : 'blur(1.5px)', transform: 'scale(1.06)' }}><WorldScene world={world} /></div>
        <div className="absolute inset-0" style={{ background: 'linear-gradient(to bottom, var(--color-canvas), transparent 42%, var(--chat-surface) 100%)' }} />
      </div>
      <header className="relative z-20 shrink-0 pt-[var(--app-status-height)] px-3">
        <div className="absolute inset-x-0 top-0 h-[var(--app-status-height)] bg-canvas" aria-hidden />
        <div className="chat-topbar flex items-center gap-2 rounded-[22px] bg-paper px-1.5 py-1.5">
          <button onClick={onBack} aria-label={t('common.back')} className="h-12 w-12 shrink-0 flex items-center justify-center rounded-full text-ink-soft active:bg-cloud"><I.Back className="h-6 w-6" /></button>
          <span className="flex shrink-0 gap-1">{people.slice(0, 3).map((p) => <button key={p.id} onClick={() => onOpen(p.id)} aria-label={p.name} className="h-11 w-11 grid place-items-center rounded-full active:bg-cloud"><Lens world={world} avatar={p.avatar} name={p.name} size={32} dark={night} /></button>)}</span>
          <div className="ml-1 min-w-0 flex-1">
            <h1 className="font-serif text-[18px] leading-tight text-ink truncate">{t('gather.title', { world: t(`world.${world}`) })}</h1>
            <div className="truncate font-mono text-[9.5px] tracking-[0.12em] text-ink-soft">{t('gather.sub')}</div>
          </div>
        </div>
      </header>
      <div className="relative flex-1 min-h-0">
        <div className="absolute inset-x-0 top-0 h-12 z-10 flex items-center justify-center pointer-events-none">{typing && <HorizonSignal world={world} label={t('talk.typing')} />}</div>
        <div ref={scroller} aria-busy={!!serviceConversation && remote.loading} onClick={() => setSelected(null)} className="chat-history absolute inset-0 overflow-y-auto scroll-quiet px-4 pt-14 pb-4 space-y-3" style={{ maskImage: 'linear-gradient(to bottom, transparent 0, #000 60px)', WebkitMaskImage: 'linear-gradient(to bottom, transparent 0, #000 60px)' }}>
          {thread.map((m) => {
            const linked = m.kind === 'him' ? serviceConversation ? allPeople.find(p => !!m.speakerPersonId && p.serverId === m.speakerPersonId) : people.find(p => p.id === m.who) : undefined
            const speaker = m.kind === 'him' && serviceConversation ? { name: m.speakerDisplayName ?? (isZh(lang) ? '成员' : 'Member'), world: linked?.world ?? world, avatar: linked?.avatar ?? '' } : linked
            return <MessageRow key={m.id} id={m.id} serverId={m.serverId} highlighted={highlighted === m.id}>
              <Bubble m={m} speaker={speaker} onAvatar={linked ? () => onOpen(linked.id) : undefined}
                selected={selected === m.id} onSelect={() => setSelected((s) => (s === m.id ? null : m.id))}
                onSpeak={(tx) => { setSelected(null); speak(tx, lang) }} onCopy={(tx) => { setSelected(null); void navigator.clipboard?.writeText(tx).catch(() => {}) }}
                onDelete={(id) => { if (serviceConversation) { const message = remote.messages.find(item => item.id === id); if (message) void remote.remove(message).then(removed => { if (removed) setSelected(null) }); return }; if (serviceAccount) { unavailable(); return }; setThread((tt) => tt.filter((x) => x.id !== id)); setSelected(null) }} />
            </MessageRow>
          })}
        </div>
      </div>
      {notice && <Toast text={notice} />}
      <div className="app-composer chat-composer relative z-10 shrink-0 border-t border-line bg-canvas rounded-t-[26px] px-3 pt-2.5 pb-[30px]">
        <ChatReadNotice remote={remote} draft={displayedDraft} review={requestGathering} />
        {!remote.historyPaused && composerStatus && <p id="gather-composer-status" role="status" className="px-2 pb-2 text-[12px] leading-relaxed text-ink-soft [overflow-wrap:anywhere]">{composerStatus}</p>}
        <div className="flex items-end gap-2">
          <textarea value={displayedDraft} readOnly={!!serviceConversation && (remote.sending || remote.pendingText !== undefined && !remote.editRejectedText)} onChange={(e) => { remote.editRejectedText?.(); setComposerStatus(null); setDraft(e.target.value) }} rows={1} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229 && !window.matchMedia?.('(pointer: coarse)').matches) { e.preventDefault(); send() } }} aria-label={t('talk.ph')} aria-describedby={composerStatus ? 'gather-composer-status' : undefined} placeholder={t('talk.ph')} className="min-w-0 flex-1 min-h-11 max-h-28 resize-none rounded-[22px] bg-paper ring-1 ring-line px-4 py-2.5 text-[16px] leading-6 text-ink outline-none placeholder:text-muted focus:ring-sky/40" />
          <button onClick={send} disabled={gatherPaused || !displayedDraft.trim() || !!serviceConversation && (remote.sending || !!remote.retryWaiting)} aria-busy={!!serviceConversation && (remote.sending || !!remote.retryWaiting)} aria-label={remote.retryText ? retryLabel(isZh(lang)) : t('talk.send')} className="chat-send h-11 min-w-11 shrink-0 flex items-center justify-center rounded-full btn-dark active:scale-90 transition-transform">{remote.retryText ? <span className="px-3 text-[14px]">{retryLabel(isZh(lang))}</span> : <I.Send className="h-5 w-5" />}</button>
        </div>
      </div>
      {(remote.safetySupport || localSupport) && <SafetySupport lang={lang} chat onClose={() => {
        setLocalSupport(false)
        remote.dismissSafetySupport()
      }} />}
    </div>
  )
}
