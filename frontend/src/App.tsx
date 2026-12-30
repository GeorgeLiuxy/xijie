import { SafetySupport } from './SafetySupport'
import { needsCurrentSelfHarmSupport } from '../../backend/runtime/companion-safety.mjs'
import { useOfflineReplies } from './mobile/useOfflineReplies'
import { manageReference, referenceKey, stopReading } from './mobile/offlineModels'
import { removePreviewChatVoice } from './chatVoiceStorage'
import { erasePendingChatVoice } from './chatVoiceOutbox'
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useAppearance } from './useAppearance'
import { LangProvider, useI18n, isZh, fmtTime, letterReply, buildReply, type WorldId } from './i18n'
import { accountOwner, accountStateKey, loadState, loadUser, withLocalIdentity, withPersonIdentity, nid, seedPosts, echoesFor, echoForMemory, STORE, USER_STORE, type Author, type Chats, type Msg, type Person, type Post, type Theme, type User } from './model'
import { I, Toast, ToneCtx, NightCtx, fxPrefs, Sheet, type BarTone } from './ui'
import { FeatureRequestContext, useFeaturePrompts } from './auth/FeatureConsent'
import { SessionDrafts, useMemoryDraft } from './sessionDrafts'
import { MemoryBookmarks } from './MemoryBookmarks'
import { ImportantDays } from './ImportantDays'
import { useImportantDays } from './useImportantDays'
import { TodaySuggestion } from './TodaySuggestion'
import { MemorySheet } from './MemorySheet'
import type { Memory } from './model'
import { StatusBar, ReturnSplash, SessionRecovery, AuthFlow, BottomNav, MePage, type EmbeddedAuthControls, type NavKey } from './shell'
import { chatPushClient, type PushTarget } from './mobile/chatPush'
import type { IdentitySession } from './auth/useIdentitySession'
import { useClientActivity } from './operations/activity'
import { platform } from './operations/platform'
import { DeletionProgress } from './auth/DataRights'
import { observeDeletionReceipt, readDeletionReceipt } from './auth/dataRightsClient'
import { Atlas, WorldView, type AtlasView, type WorldPlaceView, type Rect } from './home'
import { transitionAtlasWorld } from './atlas/worldTransition'
import { GuestWorlds } from './world/GuestWorlds'
import { PlayBilling } from './commerce/PlayBilling'
import { useWorldVisits, type WorldVisit } from './world/worldTheme'
import { contentZoomStyle, hasLegacyZoomBounds, LARGE_CONTENT_ZOOM } from './mobile/layout'
import { Home, ProductUpdates, type HomeRecommendation } from './Conversations'
import { deferredPage } from './deferredPage'
// Keep the existing route styles ready when a page opens. JavaScript can then
// be retried in place without depending on an earlier stylesheet preload.
import './gifts/gift-messages.css'
import './chat-theme.css'
import './gather-theme.css'
import './seek-theme.css'
import './seek-journey-theme.css'
import { usePersonPhotoMedia } from './servicePersonPhotos'
import { GiftServiceError, useServiceGifts, type GiftNotification } from './serviceGifts'
import { useServiceGiftPhotos } from './serviceGiftPhotos'
import { GiftServiceContext, giftNoticeText } from './gifts/giftServiceContext'
import { preparePhotos } from './serviceMedia'
import { Moments, useMomentsPostDraft } from './moments'
import { useMomentPositions } from './momentPosition'
import { savePreviewAccount } from './previewAccountStorage'
import { eraseDevicePosts } from './devicePostDraft'
import type { ServicePerson } from './auth/PeopleDraftExperience'
import { displayConfirmedPerson, PeopleReadError, PersonWriteError, readConfirmedPeople, readConversationWorlds, readPersonStory, usePersonManagement, type WorldCard } from './servicePeople'
import { ConversationError, RecentThreads, readConversationSummaries, type ConversationSummary } from './serviceConversations'
import type { ConversationAnchor } from './serviceConversationSearch'
import type {StoryBranch} from './serviceStoryControls'
import { useServiceLetters } from './serviceLetters'
import { useServiceMemories } from './serviceMemories'
import { useServiceSocial, type PostRetryJournal, type PostReview } from './serviceSocial'
import { clearConversationDraft, hasConversationDraft } from './conversationHistory'
import { usePreviewReplies } from './previewReplies'
import { inferAudience } from './gifts/catalog'
import { applyGiftReward, getGiftState, receiveGift, openReceivedGift, hasArrived, targetMatchesPerson, receiptMatchesPerson } from './gifts/store'
import { useGiftState, useArrivalClock } from './gifts/GiftLedger'
import { appendGiftMessages, personaReturn } from './gifts/messages'
import { recordPreviewLogin, recordPreviewMemory, syncInviteRewards } from './gifts/client'
import type { GiftOpenOptions, GiftReceipt } from './gifts/types'
import { GiftWishGlow } from './gifts/GiftWishGlow'
import { WingMark } from './brand/WingMark'
import { offlineHint, readDelay, routeChanged, serviceReached, transientRead } from './mobile/connectivity'
import { isNativeRuntime, useBrowserBackStep, useNativeBack } from './mobile/back'
import { canResumeHome, nativeSessionStep, retainsChatCache, sameHome, useOfflineHome, type HomeSnapshot, type HomeRow } from './mobile/offlineHome'
import { threadWriter } from './mobile/offlineThreads'
import { conversationEvents } from './conversationEvents'
import { finishNativeLaunch } from './mobile/launch'
import { ContextSheet } from './mobile/ContextSheet'
import { RecoveryReceipt } from './auth/AccountAccess'
import { isFreePlayRelease, isPlayRelease } from './commerce/freePlay'
import {createAccountProfileClient} from './auth/serviceAccountProfile'
import {useServiceReminders,reminderText} from './serviceReminders'
import {useMemoryImports} from './serviceMemoryImports'
import {ContentReports} from './ContentReports'
import {Governance} from './Governance'
import { ChatCaptureClient, chatCaptureAvailable, setChatCaptureIdentity, clearKnownChatCapture } from './mobile/chatCapture'
import { ChatCaptureRecovery } from './mobile/ChatCaptureRecovery'
import { GuestJourney, GuestTransfer, GuestTransferOffer, useGuestTransferAvailable } from './GuestJourney'
import { completeGuestPerson } from './guestJournal'

const playRelease = isPlayRelease()
const freePlay = isFreePlayRelease()

const loadPersonPage = () => import('./person')
const LetterComposer = deferredPage(() => loadPersonPage().then(module => module.LetterComposer))
const PersonSpace = deferredPage(() => loadPersonPage().then(module => module.PersonSpace))
const Gathering = deferredPage(() => loadPersonPage().then(module => module.Gathering))
const Profile = deferredPage(() => import('./profile').then(module => module.Profile))
const Seek = deferredPage(() => import('./seek').then(module => module.Seek))
function startConversationPageLoad() {
  void Promise.all([PersonSpace.preload(), Gathering.preload()]).catch(() => { /* Opening retries a failed preload. */ })
}
function prepareConversationPage() {
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection
  if (document.visibilityState !== 'visible') return
  // The installed Android Play entry and its hashed page modules come from
  // the same APK. Web clients still avoid preloading over constrained links.
  const bundled = playRelease && platform() === 'android' && location.pathname === '/'
  if (!bundled && (connection?.saveData || ['slow-2g', '2g', '3g'].includes(connection?.effectiveType ?? ''))) return
  startConversationPageLoad()
}
const GiftExperience = lazy(() => import('./gifts/GiftExperience').then(module => ({ default: module.GiftExperience })))
const AssetWallet = lazy(() => import('./gifts/AssetWallet').then(module => ({ default: module.AssetWallet })))
const CheckoutPreview = lazy(() => import('./commerce/CheckoutPreview').then(module => ({ default: module.CheckoutPreview })))
const SystemInbox = lazy(() => import('./gifts/SystemInbox').then(module => ({ default: module.SystemInbox })))
const ReceivedGiftDetail = lazy(() => import('./gifts/ReceivedGiftDetail').then(module => ({ default: module.ReceivedGiftDetail })))
const InviteFriends = lazy(() => import('./gifts/InviteFriends').then(module => ({ default: module.InviteFriends })))
const GIFT_RESUME = 'elysium.giftResume.v1'
const discoveryPreview = import.meta.env.DEV ? new URLSearchParams(location.search) : null
const initialRecommendation: HomeRecommendation | null = discoveryPreview?.get('preview') === 'discovery'
  ? discoveryPreview.get('notice') === 'invite' ? 'invite' : 'atlas'
  : null

/* ------------------------------------------------------------------ *
 * 西界 / Elynear — A world for the stories we share.
 *
 * 以记忆为坐标，在诸世界中找到 TA，确认关系后加入联系人，
 * 再像微信一样说话、通话、写信。一个账号 = 一个私人多元宇宙：
 *   此岸（相见 · 我）—— 界隙（启动 · 登录 · 寻找 · 星图 · 通话）—— 彼岸（各个世界）
 * 人物由 AI 依据用户提供的记忆呈现（明确标注），不表示本人复活或意识延续。
 * ------------------------------------------------------------------ */

type HomeRoute = { s: 'home'; query?: string }
type Route =
  | HomeRoute | { s: 'space' } | { s: 'atlas'; view?: AtlasView; searchOrigin?: HomeRoute } | { s: 'me' }
  | { s: 'seek'; clue?: string; name?: string; guestId?: string; from?: Route }
  | { s: 'person'; id: number; captureOperationId?: string; captureRequestId?: string; branch?:StoryBranch; origin?: Rect; landed?: boolean | 'connected'; focusMessageId?: number; anchor?: ConversationAnchor; memoryId?: number; backdrop?: string; call?: 'voice' | 'video'; from?: Route }
  | { s: 'profile'; id: number; letterId?: string; bookmarks?: boolean; time?: boolean; from?: Route }
  | { s: 'days'; from: Route }
  | { s: 'moments'; author: number; focusGiftId?: string; returnToGift?: { personId: number; options: GiftOpenOptions }; from?: Route }
  | { s: 'world'; world: WorldId; visit: WorldVisit; view?: WorldPlaceView; from?: Route; writingFor?: number }
  | { s: 'gather'; world: WorldId; worldId?: string; focusMessageId?: number; anchor?: ConversationAnchor; from?: Route }

function JournalWriter({ person, onSave, onClose }: {
  person: Person; onSave: (value: Memory) => Promise<boolean>; onClose: () => void
}) {
  const { lang } = useI18n()
  const draft = useMemoryDraft(person.serverId ?? person.id)
  return <MemorySheet title={isZh(lang) ? '写一段手记' : 'Write an entry'} editing
    note={isZh(lang) ? `珍藏后，可以在${person.name}的手记里重读。` : `Save this entry in the journal for ${person.name}.`}
    draft={draft.value ?? { id: 0, title: '', body: '' }} onDraftChange={draft.change} onClose={onClose}
    onConfirm={async value => {
      const saved = await onSave(value)
      if (saved) draft.complete()
      return saved
    }} />
}

function hasGiftReturn(route: Route): boolean {
  if (route.s === 'moments' && route.returnToGift) return true
  return 'from' in route && route.from ? hasGiftReturn(route.from) : false
}

function withoutGiftMessages(chats: Chats = {}): Chats {
  return Object.fromEntries(Object.entries(chats).map(([key, messages]) => [key, messages.filter(message => message.kind !== 'gift')]))
}

type HomeHandoff = { snapshot: HomeSnapshot; query?: string; detail?: HomeRow }

type ServiceStart = { identity: IdentitySession; deletionEntry: boolean; leaveDeletionEntry: () => void }

function ServiceApplication({ identity, deletionEntry, leaveDeletionEntry }: ServiceStart) {
  const [authMethod,setAuthMethod]=useState<'sms'|'password'>('sms'),[authMessage,setAuthMessage]=useState('')
  const sessionId = identity.view.kind === 'signed-in' ? identity.view.session.id : 'signed-out'
  // Only a projection may cross the identity key. Forms, live actions and
  // writable account state must still unmount when the session changes.
  const homeHandoff = useRef<HomeHandoff | undefined>(undefined)
  const lastDraftSession = useRef<{ owner: string; session: string } | undefined>(undefined)
  useEffect(() => {
    if (identity.view.kind !== 'signed-in' && identity.view.kind !== 'signed-out') return
    const next = identity.view.kind === 'signed-in' ? { owner: 'account.' + identity.view.account.id, session: identity.view.session.id } : undefined
    const previous = lastDraftSession.current
    if (previous && !next && deletionEntry) leaveDeletionEntry()
    if (previous && (previous.owner !== next?.owner || previous.session !== next.session)) void eraseDevicePosts(previous.owner, previous.session).catch(() => {})
    lastDraftSession.current = next
  }, [identity.view.kind, sessionId])
  useEffect(()=>{if(identity.view.kind==='signed-in'){setAuthMethod('sms');setAuthMessage('')}},[sessionId])
  useEffect(()=>{const token=new URLSearchParams(location.search).get('sharedAlbum');if(!deletionEntry&&identity.view.kind==='signed-in'&&token&&/^[A-Za-z0-9_-]{43}$/.test(token))location.assign(import.meta.env.BASE_URL+'gifts/'+token+'?claim=1')},[sessionId])
  const [receipt, setReceipt] = useState(readDeletionReceipt)
  const [dismissedReceipt, setDismissedReceipt] = useState<string>()
  useEffect(() => observeDeletionReceipt(() => setReceipt(readDeletionReceipt())), [])
  const showReceipt = receipt && receipt.receiptId !== dismissedReceipt && ['signed-out', 'unavailable'].includes(identity.view.kind)
  return <AppInner key={identity.view.kind === 'signed-in' ? JSON.stringify([identity.view.account.id, sessionId]) : sessionId} identity={identity}
    homeHandoff={homeHandoff} onLeaveDeletion={deletionEntry ? leaveDeletionEntry : undefined}
    onOpenReceipt={receipt && !showReceipt ? () => setDismissedReceipt(undefined) : undefined}
    authEntry={{method:authMethod,message:authMessage,setMethod:setAuthMethod,setMessage:setAuthMessage}}
    deletionOverlay={showReceipt ? <DeletionProgress key={receipt.receiptId} receipt={receipt} onClose={() => setDismissedReceipt(receipt.receiptId)} /> : undefined} />
}

export default function App({ service }: { service?: ServiceStart }) {
  if (import.meta.env.VITE_XIJIE_AUTH_MODE === 'service' && !service) throw new Error('Missing session owner')
  return <LangProvider>{service ? <ServiceApplication {...service} /> : <AppInner />}</LangProvider>
}

function ContextLoading({ label, onClose }: { label: string; onClose: () => void }) {
  const { t, lang } = useI18n()
  return <ContextSheet label={label} onClose={onClose}>
    <header className="flex min-h-12 shrink-0 items-center justify-between gap-3 px-5">
      <span className="font-serif text-[21px]">{label}</span>
      <button data-context-close onClick={onClose} aria-label={t('common.close')} className="flex h-11 w-11 items-center justify-center rounded-full text-ink-soft"><I.X className="h-5 w-5" /></button>
    </header>
    <div className="flex flex-1 items-center justify-center text-ink-soft" role="status">{isZh(lang) ? '正在打开…' : 'Opening…'}</div>
  </ContextSheet>
}

function AppInner({ identity, deletionOverlay, authEntry, onLeaveDeletion, onOpenReceipt, homeHandoff }: { homeHandoff?: React.MutableRefObject<HomeHandoff | undefined>; identity?: IdentitySession; deletionOverlay?: React.ReactNode; onLeaveDeletion?: () => void; onOpenReceipt?: () => void; authEntry?: {method:'sms'|'password';message:string;setMethod:(method:'sms'|'password')=>void;setMessage:(message:string)=>void} }) {
  const native = isNativeRuntime()
  const { lang, t } = useI18n()
  const serviceMode = import.meta.env.VITE_XIJIE_AUTH_MODE === 'service' || identity !== undefined
  const [offline, setOffline] = useState(() => serviceMode && offlineHint())
  const [routeRevision, setRouteRevision] = useState(0)
  useEffect(() => {
    if (!serviceMode) return
    let timer: number | undefined
    const update = () => setOffline(offlineHint())
    const changed = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        update()
        if (document.visibilityState !== 'hidden') setRouteRevision(value => value + 1)
      }, 300)
    }
    const events = ['online', 'offline', 'pageshow', serviceReached]
    for (const event of events) window.addEventListener(event, update)
    window.addEventListener(routeChanged, changed)
    document.addEventListener('visibilitychange', update)
    update()
    return () => {
      window.clearTimeout(timer)
      for (const event of events) window.removeEventListener(event, update)
      window.removeEventListener(routeChanged, changed)
      document.removeEventListener('visibilitychange', update)
    }
  }, [serviceMode])
  const verified = identity?.view.kind === 'signed-in' ? identity.view : null
  const captureIdentity = verified ? { accountId: verified.account.id, sessionId: verified.session.id } : undefined
  setChatCaptureIdentity(captureIdentity)
  const captureKey = captureIdentity ? JSON.stringify([captureIdentity.accountId, captureIdentity.sessionId]) : ''
  const captureScope = useRef(captureKey); captureScope.current = captureKey
  const captureClient = useMemo(() => captureIdentity && chatCaptureAvailable() ? new ChatCaptureClient(captureIdentity, () => captureScope.current === captureKey) : undefined, [captureKey])
  useEffect(() => { if (identity?.view.kind === 'signed-out') void clearKnownChatCapture().catch(() => {}) }, [identity?.view.kind])
  const canSeek = !serviceMode || verified?.account.capabilities?.privateStoryDrafts === true
  const [previewUser, setUser] = useState<User | null>(() => {
    const saved = serviceMode ? null : loadUser()
    return saved ? withLocalIdentity({ ...saved, postDraftSession: saved.postDraftSession ?? crypto.randomUUID() }) : null
  })
  const user: User | null = verified ? { phone: '', dial: '', nick: verified.account.displayName } : previewUser
  const [boot] = useState(() => loadState(lang, previewUser ? accountOwner(previewUser) : undefined, !!previewUser))
  const [peopleRecords, setPeople] = useState<Person[]>(boot?.people ?? [])
  const memoryStore = useServiceMemories(verified && identity ? {
    sessionId: verified.session.id, accountId: verified.account.id, onUnauthorized: identity.refresh,
  } : undefined)
  const personPhotoState = usePersonPhotoMedia(verified && identity ? { accountId: verified.account.id, sessionId: verified.session.id, onUnauthorized: identity.refresh } : undefined, peopleRecords.flatMap(person => person.photoTarget ? [{ target: person.photoTarget.id, media: person.photoMedia ?? [] }] : []))
  const people = useMemo(() => serviceMode ? peopleRecords.map(person => ({ ...person,
    avatar: person.photoMedia?.[0] ? personPhotoState.urls[person.photoMedia[0].id] ?? '' : '',
    photos: (person.photoMedia ?? []).map(photo => personPhotoState.urls[photo.id] ?? ''),
    memories: person.serverId ? memoryStore.records[person.serverId] ?? [] : [],
    memoryReadState: person.serverId ? memoryStore.status[person.serverId] ?? 'loading' : undefined,
  })) : peopleRecords, [serviceMode, peopleRecords, memoryStore.records, memoryStore.status, personPhotoState.urls])
  const memoryService = memoryStore.service
  const resume = native && canSeek && verified && identity?.arrival === 'return' && !onLeaveDeletion && !deletionOverlay &&
    homeHandoff?.current && sameHome(homeHandoff.current.snapshot, verified.session) &&
    homeHandoff.current.snapshot.expiresAt > Date.now() ? homeHandoff.current : undefined
  const [localDetail, setLocalDetail] = useState<HomeRow | undefined>(() => resume?.detail)
  const [route, setRoute] = useState<Route>(() => identity?.arrival === 'same-account' || (verified && onLeaveDeletion)
    ? { s: 'me' } : resume?.query ? { s: 'home', query: resume.query } : { s: 'home' })
  const [peopleReadState, setPeopleLoad] = useState<'loading' | 'ready' | 'error'>(serviceMode ? 'loading' : 'ready')
  const [peopleIncomplete, setPeopleIncomplete] = useState(false)
  const [accessDenied, setAccessDenied] = useState(false)
  // An unavailable People service is not an empty address book.
  const peopleLoad = verified && !canSeek ? 'error' : peopleReadState
  const dateOwner = { accountId: verified?.account.id, previewSession: !serviceMode ? previewUser?.postDraftSession : undefined }
  const calendar = useImportantDays(dateOwner, people, !!user && peopleLoad === 'ready', !peopleIncomplete)
  const peopleRead = useRef<AbortController | null>(null)
  const peopleIds = useRef(new Map<string, number>())
  const [conversationWorlds, setConversationWorlds] = useState<WorldCard[]>([])
  const serviceSessionId = canSeek ? verified?.session.id : undefined
  const refreshIdentity = identity?.refresh
  const pushClient = useMemo(() => verified && serviceSessionId && !accessDenied
    ? chatPushClient({ accountId: verified.account.id, sessionId: serviceSessionId }, () => { void refreshIdentity?.() })
    : undefined, [verified?.account.id, serviceSessionId, accessDenied, refreshIdentity])
  const [pushTarget, setPushTarget] = useState<PushTarget>()
  useEffect(() => {
    setPushTarget(undefined)
    return pushClient?.start(setPushTarget)
  }, [pushClient])
  const storyScope = useMemo(() => ({ sessionId: serviceSessionId, accountId: verified?.account.id }), [serviceSessionId, verified?.account.id])
  const personView = useCallback((person: ServicePerson, world: WorldId) => {
    let id = peopleIds.current.get(person.id)
    if (id === undefined) {
      id = nid()
      peopleIds.current.set(person.id, id)
    }
    return displayConfirmedPerson(person, world, id)
  }, [])
  const directoryRetry = useRef({ failures: 0, notBefore: 0, paused: false })
  const loadPeople = useCallback(async () => {
    if (!serviceSessionId || directoryRetry.current.notBefore > Date.now()) return
    directoryRetry.current.paused = false
    peopleRead.current?.abort()
    const controller = new AbortController()
    peopleRead.current = controller
    setPeopleLoad('loading')
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12000)])
      const { records, worlds, incomplete } = await readConfirmedPeople(serviceSessionId, signal)
      signal.throwIfAborted()
      if (!controller.signal.aborted) {
        directoryRetry.current = { failures: incomplete ? directoryRetry.current.failures + 1 : 0, notBefore: 0, paused: false }
        setPeople(records.map(({ person, world }) => personView(person, world)))
        setPeopleIncomplete(incomplete)
        setConversationWorlds(worlds)
        setAccessDenied(false)
        setPeopleLoad('ready')
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        controller.abort()
        directoryRetry.current.failures++
        directoryRetry.current.paused = error instanceof PeopleReadError && !transientRead(error.status)
        directoryRetry.current.notBefore = error instanceof PeopleReadError ? error.retryAt : 0
        setPeopleLoad('error')
        if (error instanceof PeopleReadError && [401, 403].includes(error.status)) {
          setAccessDenied(true)
          setPeopleIncomplete(false)
          setConversationWorlds([])
          setPeople([])
        }
        if (error instanceof PeopleReadError && error.status === 401) void refreshIdentity?.()
      }
    } finally {
      if (peopleRead.current === controller) peopleRead.current = null
    }
  }, [serviceSessionId, personView, refreshIdentity])
  const storyContext = useRef({ scope: storyScope, people, refreshIdentity, loadPeople })
  storyContext.current = { scope: storyScope, people, refreshIdentity, loadPeople }
  const readWorldStory = useCallback(async (person: Person, signal: AbortSignal) => {
    const owns = () => storyContext.current.scope === storyScope && storyContext.current.people.some(current =>
      current.id === person.id && current.serverId === person.serverId && current.world === person.world && current.serverVersion === person.serverVersion)
    if (!storyScope.sessionId || !person.serverId || !person.serverVersion) throw new PeopleReadError(403)
    try {
      return await readPersonStory(storyScope.sessionId, person.serverId, signal, owns,
        () => { void storyContext.current.refreshIdentity?.() }, person.serverVersion)
    } catch (error) {
      if (!signal.aborted && owns() && error instanceof PersonWriteError && (error.code === 'PERSON_CHANGED' || error.status === 404)) {
        void storyContext.current.loadPeople()
      }
      throw error
    }
  }, [storyScope])
  useEffect(() => {
    void loadPeople()
    return () => peopleRead.current?.abort()
  }, [loadPeople])
  useEffect(() => {
    if (!serviceSessionId || offline || accessDenied || directoryRetry.current.paused ||
        (peopleReadState !== 'error' && !peopleIncomplete) || peopleReadState === 'loading' ||
        (peopleIncomplete && route.s !== 'home')) return
    let timer: number | undefined
    const resume = () => {
      window.clearTimeout(timer)
      if (offlineHint() || document.visibilityState === 'hidden' || peopleRead.current) return
      const delay = directoryRetry.current.notBefore - Date.now()
      if (delay > 0) timer = window.setTimeout(resume, delay)
      else void loadPeople()
    }
    if (document.visibilityState !== 'hidden') timer = window.setTimeout(resume,
      Math.max(readDelay(Math.max(0, directoryRetry.current.failures - 1)), directoryRetry.current.notBefore - Date.now()))
    const events = ['online', 'focus', routeChanged, serviceReached]
    for (const event of events) window.addEventListener(event, resume)
    document.addEventListener('visibilitychange', resume)
    return () => {
      window.clearTimeout(timer)
      for (const event of events) window.removeEventListener(event, resume)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [loadPeople, serviceSessionId, peopleReadState, peopleIncomplete, route.s, offline, accessDenied])
  const previousRoute = useRef({ offline, routeRevision })
  useEffect(() => {
    const before = previousRoute.current
    previousRoute.current = { offline, routeRevision }
    if ((!before.offline && before.routeRevision === routeRevision) || offline || accessDenied ||
        directoryRetry.current.paused || document.visibilityState === 'hidden') return
    if (peopleReadState === 'error' || peopleIncomplete) void loadPeople()
  }, [offline, routeRevision, accessDenied, peopleReadState, peopleIncomplete, loadPeople])
  function retryPeople() {
    if (verified && !canSeek) void refreshIdentity?.()
    else void loadPeople()
  }
  const [chats, setChats] = useState<Chats>(() => withoutGiftMessages(boot?.chats))
  const [conversationSummaries, setConversationSummaries] = useState<ConversationSummary[]>([])
  const [summariesReady, setSummariesReady] = useState<boolean | 'contacts'>(false)
  const [summaryStatus, setSummaryStatus] = useState<'ready' | 'stale' | 'retrying' | 'permission' | 'restricted' | 'reauth' | 'limited' | 'unavailable'>('ready')
  const directoryReady = peopleLoad === 'ready' && !peopleIncomplete
  // Never carry previews across a refusal. An independently verified address
  // book can still be cached with no message, call, timestamp or thread link.
  const cacheState = directoryReady && (summariesReady === true ? true
    : summaryStatus === 'permission' ? 'directory'
    : summaryStatus === 'restricted' || summaryStatus === 'reauth' ? false : 'contacts')
  const home = useOfflineHome(identity?.view, canSeek && !accessDenied, cacheState,
    peopleRecords, conversationSummaries, conversationWorlds, resume?.snapshot)
  const ordinaryEntry = native && !onLeaveDeletion && !deletionOverlay && !identity?.pending
  const cachedHome = ordinaryEntry && home.snapshot && (!verified || peopleLoad !== 'ready' && !peopleRecords.length)
    ? home.snapshot : undefined
  // The directory can arrive before the inbox. A confirmed contact isn't
  // evidence that their conversation is empty. Keep the signed-in UI live.
  const pendingPreviews = ordinaryEntry && serviceSessionId && !accessDenied && peopleLoad === 'ready'
    && !['permission', 'restricted', 'reauth'].includes(summaryStatus) && summariesReady !== true && !conversationSummaries.length ? home.snapshot?.rows ?? [] : undefined
  const localHome = !!cachedHome || ordinaryEntry && canResumeHome(identity?.view, home)
  useLayoutEffect(() => {
    if (!homeHandoff) return
    homeHandoff.current = !verified && cachedHome && route.s === 'home'
      ? { snapshot: cachedHome, query: route.query, detail: localDetail } : undefined
  }, [homeHandoff, verified, cachedHome, route, localDetail])
  const summariesRead = useRef<AbortController | null>(null)
  const firstInbox = useRef<{
    controller: AbortController
    signal: AbortSignal
    rows: Promise<ConversationSummary[]>
    started: number
  } | undefined>(undefined)
  const discardFirstInbox = useCallback(() => {
    firstInbox.current?.controller.abort()
    firstInbox.current = undefined
  }, [])
  const [summaryAttempt, setSummaryAttempt] = useState(0)
  // AppInner is keyed by account and session. Also rotate on access changes,
  // language changes and directory reloads, even when the account stays put.
  const updates = useMemo(() => serviceSessionId && !accessDenied ? conversationEvents(serviceSessionId) : undefined, [serviceSessionId, accessDenied])
  const localThreads = useMemo(() => verified && serviceSessionId && !accessDenied
    ? threadWriter(verified.account.id, serviceSessionId) : undefined, [serviceSessionId, verified?.account.id, accessDenied])
  useEffect(() => localThreads?.start(), [localThreads])
  useEffect(() => updates?.start(() => {
    window.dispatchEvent(new Event('xijie:consents-changed'))
    void refreshIdentity?.()
  }), [updates, refreshIdentity])
  const recentThreads = useMemo(() => new RecentThreads(updates), [updates, storyScope, peopleLoad, lang, offline])
  const summaryClock = useMemo(() => ({ readAt: 0, retryAt: 0, notBefore: 0, failures: 0, snapshot: '', blocked: false }), [serviceSessionId])
  useEffect(() => {
    summaryClock.snapshot = ''
    summaryClock.readAt = 0
    summaryClock.retryAt = summaryClock.notBefore
  }, [recentThreads, routeRevision, summaryAttempt, summaryClock])
  useEffect(() => {
    const expire = () => {
      discardFirstInbox()
      recentThreads.clear()
      summaryClock.readAt = 0
      summaryClock.snapshot = ''
    }
    const hide = () => { if (document.visibilityState === 'hidden') expire() }
    const changed = (event: Event) => {
      if (retainsChatCache(event)) return
      expire()
      if (!serviceSessionId) return
      if (event.type === 'xijie:consents-changed') {
        summaryClock.blocked = false
        setSummaryStatus('retrying')
      }
      summariesRead.current?.abort()
      setChats({}); setConversationSummaries([]); setSummariesReady(false); home.clear()
    }
    const dirty = () => { discardFirstInbox(); summaryClock.readAt = 0; recentThreads.emptyChecks.clear() }
    window.addEventListener('xijie:consents-changed', changed)
    window.addEventListener('xijie:reported-message-hidden', changed)
    window.addEventListener('xijie:governance-change', expire)
    window.addEventListener('xijie:call-records-changed', dirty)
    const stop = updates?.listen(type => {
      if (type === 'reset') window.dispatchEvent(new Event('xijie:reported-message-hidden'))
      if (type === 'ready' || type === 'disconnected' || type === 'messages') {
        if (type !== 'ready') discardFirstInbox()
        summaryClock.readAt = 0
        recentThreads.clear()
      }
      if (type === 'letters') recentThreads.emptyChecks.clear()
      if (type === 'calls') {
        dirty()
        window.dispatchEvent(new Event('xijie:call-records-changed'))
      }
    })
    window.addEventListener('pagehide', expire)
    document.addEventListener('visibilitychange', hide)
    return () => {
      recentThreads.cancelOpening()
      window.removeEventListener('xijie:consents-changed', changed)
      window.removeEventListener('xijie:reported-message-hidden', changed)
      window.removeEventListener('xijie:governance-change', expire)
      stop?.()
      window.removeEventListener('xijie:call-records-changed', dirty)
      window.removeEventListener('pagehide', expire)
      document.removeEventListener('visibilitychange', hide)
    }
  }, [recentThreads, summaryClock, serviceSessionId, home.clear, discardFirstInbox])
  function forgetHome() {
    recentThreads.clear()
    summaryClock.readAt = 0; summaryClock.snapshot = ''
    home.clear()
    setSummariesReady(false)
    setConversationSummaries([])
  }
  function removeHomePreview(messageId: string) {
    recentThreads.clear()
    summaryClock.readAt = 0; summaryClock.snapshot = ''
    if (!conversationSummaries.some(row => row.lastMessage?.id === messageId)) return
    home.clear()
    setConversationSummaries(rows => rows.map(row => row.lastMessage?.id === messageId ? { ...row, lastMessage: null } : row))
  }
  const [posts, setPosts] = useState<Post[]>(boot?.posts ?? [])
  const socialStore = useServiceSocial(verified && identity && !accessDenied ? {
    sessionId: verified.session.id, accountId: verified.account.id, onUnauthorized: identity.refresh,
  } : undefined, people)
  const visiblePosts = serviceMode ? socialStore.posts : posts
  const socialService = socialStore.service
  const [large, setLarge] = useState(boot?.large ?? false)
  const [legacyZoomBounds] = useState(hasLegacyZoomBounds)
  const [readAloud, setReadAloud] = useState(boot?.readAloud ?? false)
  const [theme, setTheme] = useState<Theme>(boot?.theme ?? 'auto')
  const [calm, setCalm] = useState(boot?.calm ?? false)
  const [haptics, setHaptics] = useState(boot?.haptics ?? true)
  const [sound, setSound] = useState(boot?.sound ?? false)
  useEffect(() => {
    if (route.s !== 'person' || route.anchor || route.branch || route.captureOperationId) recentThreads.cancelOpening()
  }, [route, recentThreads])
  const [guestJourney, setGuestJourney] = useState(false)
  const [guestWorlds, setGuestWorlds] = useState(false)
  const [guestTransfer, setGuestTransfer] = useState(false)
  const [guestOffer, setGuestOffer] = useState(false)
  const offerPending = useRef(identity?.arrival === 'login' && !onLeaveDeletion)
  const guestTransferAvailable = useGuestTransferAvailable(verified?.account.id)
  const [switchingAccount, setSwitchingAccount] = useState(false)
  const retryProviders = identity?.retryProviders
  const guestWasOpen = useRef(false)
  useEffect(() => {
    if (switchingAccount || (guestWasOpen.current && !guestJourney && !guestWorlds)) retryProviders?.()
    guestWasOpen.current = guestJourney || guestWorlds
  }, [switchingAccount, guestJourney, guestWorlds, retryProviders])
  useClientActivity(switchingAccount || identity?.action || (identity && !verified && identity.view.kind !== 'signed-out')
    ? undefined : verified?.session.id ?? null, verified?.account.id)
  const [rightsReturn,setRightsReturn]=useState<{mode:'export'|'delete'|'devices';requestId:string}>()
  useEffect(()=>{
    if(!verified||!identity?.reauthenticated)return
    try{const key='xijie.identity.rights-return',value=JSON.parse(sessionStorage.getItem(key)??'null');sessionStorage.removeItem(key);if(value&&value.accountId===verified.account.id&&value.sessionId===verified.session.id&&['export','delete','devices'].includes(value.mode)){setRoute({s:'me'});setRightsReturn({mode:value.mode,requestId:crypto.randomUUID()})}}catch{/* No private input or credential is needed to reopen the settings panel. */}
  },[identity?.reauthenticated,verified?.session.id])
  const accountSwitchTrigger = useRef<HTMLButtonElement | null>(null)
  const returnedFromSwitch = identity?.returnedFromSwitch
  const clearReturnedFromSwitch = identity?.clearReturnedFromSwitch
  useEffect(() => {
    if (!returnedFromSwitch || !verified) return
    setRoute({ s: 'me' })
    setSwitchingAccount(true)
    clearReturnedFromSwitch?.()
  }, [returnedFromSwitch, verified, clearReturnedFromSwitch])
  const [recommendation, setRecommendation] = useState(serviceMode ? null : initialRecommendation)
  const dismissRecommendation = useCallback(() => setRecommendation(null), [])
  const [updatesOpen, setUpdatesOpen] = useState(false)
  const [gift, setGift] = useState<{ personId: number; options: GiftOpenOptions; session?: number } | null>(null)
  const [giftHub, setGiftHub] = useState(false)
  const [checkout, setCheckout] = useState<'purchase' | 'orders' | null>(null)
  const [systemInbox, setSystemInbox] = useState(false)
  const giftReturnSystem = useRef(false)
  const incomingReturnSystem = useRef(false)
  const [commentSupport, setCommentSupport] = useState(false)
  const [serviceNotice, setServiceNotice] = useState<string | null>(null)
  const serviceNoticeTimer = useRef(0)
  const notifiedPhotos = useRef(new Set<string>())
  useEffect(() => {
    const rejected = peopleRecords.filter(p => p.photoUpdate === 'rejected' && p.serverId)
    const next = new Set(rejected.map(p => p.serverId!))
    const changed = rejected.some(p => !notifiedPhotos.current.has(p.serverId!))
    notifiedPhotos.current = next
    if (!changed) return
    window.clearTimeout(serviceNoticeTimer.current)
    setServiceNotice(isZh(lang) ? '有照片违规，已拦截。可在人物设置中换图。' : 'A photo was blocked. Choose another in character settings.')
    serviceNoticeTimer.current = window.setTimeout(() => setServiceNotice(null), 4000)
  }, [peopleRecords, lang])
  useEffect(() => {
    if (offline || !serviceSessionId || peopleLoad !== 'ready' || !peopleRecords.some(p => p.photoUpdate === 'pending')) return
    const controller = new AbortController()
    const { signal } = controller
    let reading = false
    const refresh = async () => {
      if (reading || document.visibilityState === 'hidden') return
      reading = true
      try {
        const { records } = await readConfirmedPeople(serviceSessionId, signal)
        if (signal.aborted) return
        const replacements = new Map<number, Person>()
        for (const current of peopleRecords) {
          if (current.photoUpdate !== 'pending') continue
          const next = records.find(({ person }) => person.id === current.serverId)
          if (!next || next.person.photoUpdate === 'pending' || next.person.version < (current.serverVersion ?? 0)) continue
          replacements.set(current.id, personView(next.person, next.world))
        }
        if (!replacements.size) return
        setPeople(items => items.map(p => peopleRecords.includes(p) ? replacements.get(p.id) ?? p : p))
      } catch (error) {
        if (!signal.aborted && error instanceof PeopleReadError && error.status === 401) void refreshIdentity?.()
      } finally { reading = false }
    }
    const timer = window.setInterval(refresh, 30000)
    document.addEventListener('visibilitychange', refresh)
    return () => { controller.abort(); window.clearInterval(timer); document.removeEventListener('visibilitychange', refresh) }
  }, [peopleRecords, peopleLoad, serviceSessionId, personView, refreshIdentity, offline])
  useEffect(() => () => window.clearTimeout(serviceNoticeTimer.current), [])
  useEffect(() => discardFirstInbox, [serviceSessionId, route.s, offline, lang, accessDenied, discardFirstInbox])
  useEffect(() => {
    if (!serviceSessionId || peopleLoad === 'error' || route.s !== 'home' || accessDenied) {
      discardFirstInbox()
      return
    }
    const interval = 5000
    if (peopleLoad === 'loading') {
      // A returning user's session and account have already been checked.
      // Overlap just the inbox read with the directory. Nothing below can
      // publish, cache or attach rows before the directory is confirmed.
      if (summaryClock.blocked || summaryClock.notBefore > Date.now() || identity?.arrival !== 'return' || offline || document.visibilityState !== 'visible' ||
          !peopleRead.current || peopleRead.current.signal.aborted || firstInbox.current) return
      const controller = new AbortController()
      const signal = AbortSignal.any([controller.signal, peopleRead.current.signal, AbortSignal.timeout(12000)])
      const rows = readConversationSummaries(serviceSessionId, signal)
      void rows.catch(() => {}) // The directory may fail first. The original error is handled below.
      firstInbox.current = { controller, signal, rows, started: Date.now() }
      return
    }
    const age = firstInbox.current && Date.now() - firstInbox.current.started
    if (firstInbox.current?.signal.aborted || age !== undefined &&
        (age < 0 || age >= interval || document.visibilityState !== 'visible')) discardFirstInbox()
    let controller = firstInbox.current?.controller ?? new AbortController()
    let initial = firstInbox.current?.rows
    firstInbox.current = undefined
    summariesRead.current?.abort()
    summariesRead.current = controller
    let reading = false
    let queued = false
    let timer: number | undefined
    const schedule = () => {
      window.clearTimeout(timer)
      if (summaryClock.blocked || offline || reading || controller.signal.aborted || document.visibilityState === 'hidden') return
      const age = Date.now() - summaryClock.readAt
      const delay = recentThreads.updates?.connected && summaryClock.readAt ? 90000 : interval
      const normal = summaryClock.failures ? 0 : queued ? 75 : age >= 0 && age < delay ? delay - age : delay
      timer = window.setTimeout(refresh, Math.max(normal, summaryClock.retryAt - Date.now()))
    }
    const refresh = () => {
      if (summaryClock.blocked || offline || reading || controller.signal.aborted || document.visibilityState === 'hidden') return
      if (summaryClock.retryAt > Date.now()) { schedule(); return }
      reading = true
      queued = false
      window.clearTimeout(timer)
      const request = controller
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(12000)])
      const rows = initial ?? readConversationSummaries(serviceSessionId, signal)
      initial = undefined
      void rows.then(async records => {
        const gatheringIds = records.flatMap(record => record.kind === 'gather' && record.worldId ? [record.worldId] : [])
        let incomplete = false
        const worlds = gatheringIds.length ? await readConversationWorlds(serviceSessionId, signal, gatheringIds, () => { incomplete = true }) : undefined
        signal.throwIfAborted()
        if (request !== controller) return
        setSummaryStatus(incomplete ? 'stale' : 'ready')
        setSummariesReady(!incomplete)
        // Compare the actual preview and world data: moderation can change the
        // text of an existing message without changing its id.
        const snapshot = JSON.stringify([records, worlds])
        summaryClock.readAt = Date.now()
        summaryClock.notBefore = summaryClock.retryAt = 0
        summaryClock.failures = 0
        recentThreads.reconcile(records)
        if (snapshot === summaryClock.snapshot) return
        summaryClock.snapshot = snapshot
        setConversationSummaries(records)
        if (worlds) setConversationWorlds(worlds)
        const next: Chats = {}
        for (const record of records) {
          const id = record.personId ? peopleIds.current.get(record.personId) : undefined
          const message = record.lastMessage
          const call=record.lastCall
          if(id!==undefined&&call&&(!message||call.endedAt>message.createdAt)){next[String(id)]=[{id:nid(),serverId:call.id,kind:'call',mode:'voice',secs:call.durationSeconds,at:Date.parse(call.endedAt),time:fmtTime(lang,new Date(call.endedAt)),canSuggestMemory:false}];continue}
          if (id === undefined || !message) continue
          next[String(id)] = [message.kind === 'photo'
            ? { id: nid(), serverId: message.id, kind: 'photo', at: Date.parse(message.createdAt), time: fmtTime(lang, new Date(message.createdAt)) }
            : { id: nid(), serverId: message.id, kind: message.author?.kind === 'self' ? 'me' : 'him', text: message.preview, at: Date.parse(message.createdAt), time: fmtTime(lang, new Date(message.createdAt)) }]
        }
        setChats(next)
      }).catch(error => {
        if (request.signal.aborted || request !== controller) return
        summaryClock.readAt = 0
        const known = error instanceof ConversationError || error instanceof PeopleReadError
        const status = known ? error.status : 0
        const retry = transientRead(status)
        summaryClock.blocked = !retry
        if (retry) {
          summaryClock.notBefore = known ? error.retryAt : 0
          summaryClock.retryAt = Math.max(summaryClock.notBefore, Date.now() + readDelay(summaryClock.failures++))
          setSummaryStatus(status === 429 ? 'limited' : 'stale')
          setSummariesReady(previous => previous || 'contacts')
        } else if (status === 401 || status === 403) {
          const permission = status === 403 && error instanceof ConversationError && ['STORAGE_PERMISSION_REQUIRED', 'FORBIDDEN', 'STORY_PERMISSION_REQUIRED'].includes(error.code)
          setSummaryStatus(status === 401 ? 'reauth' : permission ? 'permission' : 'restricted')
          summaryClock.snapshot = ''; recentThreads.clear()
          setChats({}); setConversationSummaries([]); setSummariesReady(false); home.clear()
          if (status === 401) void refreshIdentity?.()
        } else {
          setSummaryStatus('unavailable')
          setSummariesReady(previous => previous || 'contacts')
        }
      }).finally(() => {
        if (request === controller) { reading = false; schedule() }
      })
    }
    const wake = (event?: Event) => {
      window.clearTimeout(timer)
      if (document.visibilityState === 'hidden') return
      if (event && summaryClock.failures) summaryClock.retryAt = summaryClock.notBefore
      const age = Date.now() - summaryClock.readAt
      if (age < 0 || age >= interval || !summaryClock.readAt) refresh()
      else schedule()
    }
    wake()
    const stop = recentThreads.updates?.listen(type => {
      if (!['ready', 'messages', 'calls', 'disconnected'].includes(type)) return
      queued = true
      if (!reading) schedule()
    })
    window.addEventListener('focus', wake)
    const changed = (event: Event) => {
      if (event.type === 'xijie:consents-changed') {
        summaryClock.blocked = false
        summaryClock.retryAt = summaryClock.notBefore
      }
      initial = undefined
      controller.abort(); controller = new AbortController(); summariesRead.current = controller
      reading = false; refresh()
    }
    window.addEventListener('xijie:consents-changed', changed)
    window.addEventListener('xijie:reported-message-hidden', changed)
    document.addEventListener('visibilitychange', wake)
    return () => {
      stop?.()
      controller.abort()
      window.clearTimeout(timer)
      window.removeEventListener('focus', wake)
      window.removeEventListener('xijie:consents-changed', changed)
      window.removeEventListener('xijie:reported-message-hidden', changed)
      document.removeEventListener('visibilitychange', wake)
    }
  }, [serviceSessionId, peopleLoad, route.s, lang, refreshIdentity, offline, summaryClock, recentThreads, home.clear,
    accessDenied, discardFirstInbox, identity?.arrival, summaryAttempt, routeRevision])
  function unavailable(feature?: string): false {
    window.clearTimeout(serviceNoticeTimer.current)
    setServiceNotice(isZh(lang) ? `${feature ?? '这项功能'}暂时无法使用，请稍后再试。` : 'This feature is unavailable right now. Please try again later.')
    serviceNoticeTimer.current = window.setTimeout(() => setServiceNotice(null), 2600)
    return false
  }
  const [walletReturnSystem, setWalletReturnSystem] = useState(false)
  const [incomingGiftId, setIncomingGiftId] = useState<string | null>(null)
  const [mySpaceOpen, setMySpaceOpen] = useState(false)
  // The inbox and settings do not consume private memory bodies.
  const memoryPerson = route.s === 'person' || route.s === 'profile' ? route.id : undefined
  const memoryWorld = route.s === 'world' ? route.world : undefined
  const spaceAuthor = route.s === 'moments' ? route.author : undefined
  const echoOwners = route.s === 'space' || route.s === 'moments' ? socialStore.echoOwners : undefined
  const feedMemoryIds = useMemo(() => {
    const owners = new Set(echoOwners)
    return peopleRecords.flatMap(person => (spaceAuthor === undefined || person.id === spaceAuthor)
      && person.serverId && owners.has(person.serverId) ? [person.serverId] : [])
  }, [peopleRecords, echoOwners, spaceAuthor])
  useEffect(() => {
    if (offline || !memoryService) return
    const selected = peopleRecords.filter(person => person.id === memoryPerson ||
      person.id === gift?.personId || (memoryWorld !== undefined && person.world === memoryWorld))
    const ids = [...feedMemoryIds, ...selected.flatMap(person => person.serverId ? [person.serverId] : [])]
    if (!ids.length) return
    let controller = new AbortController()
    let reading = false
    const refresh = (reuse = false) => {
      if (reading || document.visibilityState === 'hidden') return
      reading = true
      const active = controller
      void memoryService.refresh(ids, active.signal, reuse, true).finally(() => {
        if (active === controller) reading = false
      })
    }
    const wake = () => refresh()
    const changed = () => {
      controller.abort()
      controller = new AbortController()
      reading = false
      refresh()
    }
    refresh(true)
    const timer = window.setInterval(wake, 5000)
    window.addEventListener('focus', wake)
    window.addEventListener('xijie:consents-changed', changed)
    document.addEventListener('visibilitychange', wake)
    return () => {
      controller.abort(); clearInterval(timer)
      window.removeEventListener('focus', wake)
      window.removeEventListener('xijie:consents-changed', changed)
      document.removeEventListener('visibilitychange', wake)
    }
  }, [memoryService, peopleRecords, memoryPerson, memoryWorld, feedMemoryIds, gift?.personId, offline])
  useEffect(() => {
    if (offline || !socialService || peopleLoad !== 'ready' || !(mySpaceOpen || ['space', 'moments', 'profile'].includes(route.s))) return
    let stopped = false, reading = false, timer: number | undefined, epoch = 0
    const schedule = (delay: number | null) => {
      window.clearTimeout(timer)
      if (stopped || delay == null || document.visibilityState === 'hidden') return
      timer = window.setTimeout(() => refresh(), delay)
    }
    function refresh(reuse = false) {
      if (stopped || reading || document.visibilityState === 'hidden') return
      const turn = epoch
      reading = true
      void socialService!.refresh(reuse, reuse, true).finally(() => {
        if (stopped || turn !== epoch) return
        reading = false
        schedule(socialService!.nextRead())
      })
    }
    const wake = () => { if (!reading) schedule(120) }
    const changed = () => { epoch++; reading = false; schedule(0) }
    const events = ['online', 'focus', 'pageshow', routeChanged, serviceReached]
    for (const event of events) window.addEventListener(event, wake)
    window.addEventListener('xijie:consents-changed', changed)
    document.addEventListener('visibilitychange', wake)
    refresh(true)
    return () => {
      stopped = true
      window.clearTimeout(timer)
      for (const event of events) window.removeEventListener(event, wake)
      window.removeEventListener('xijie:consents-changed', changed)
      document.removeEventListener('visibilitychange', wake)
    }
  }, [socialService, peopleLoad, peopleRecords, route.s, mySpaceOpen, offline])
  const [mySpaceReturnGiftId, setMySpaceReturnGiftId] = useState<string | null>(null)
  const [deliveryError, setDeliveryError] = useState(false)
  const [deliveryRetry, setDeliveryRetry] = useState(0)
  const [invites, setInvites] = useState(false)
  const [giftResume, setGiftResume] = useState<GiftOpenOptions | null>(() => {
    if (serviceMode) return null
    try { return JSON.parse(sessionStorage.getItem(GIFT_RESUME) || 'null') } catch { return null }
  })
  const [rewardNotice, setRewardNotice] = useState('')
  const [pendingMemoryRewardOwner, setPendingMemoryRewardOwner] = useState<string | null>(null)
  const clearSyncedMemoryReward = useCallback((owner: string) => {
    setPendingMemoryRewardOwner(current => current === owner ? null : current)
  }, [])
  const [rewardRetry, setRewardRetry] = useState(0)
  const restoredSession = useRef(!!user)
  const giftTrigger = useRef<HTMLElement | null>(null)
  const giftSession = useRef(0)
  const inviteTrigger = useRef<HTMLElement | null>(null)
  const walletTrigger = useRef<HTMLElement | null>(null)
  const checkoutTrigger = useRef<HTMLElement | null>(null)
  const mySpaceTrigger = useRef<HTMLButtonElement | null>(null)
  const inviteFromUpdates = useRef(false)
  const giftReturnReceived = useRef<string | null>(null)
  const [quickReceipt, setQuickReceipt] = useState<{ owner: string; session: string; route: Route; id: string; personId: number }>()
  const [giftWish, setGiftWish] = useState<{ owner: string; receipt: GiftReceipt } | null>(null)
  const memoryRegistered = useRef(new Set<string>())
  const [iris, setIris] = useState<null | 'return' | 'login'>(() => {
    if (previewUser) return 'return'
    if (native && identity?.arrival === 'return') return null
    if (verified && (identity?.arrival === 'return' || identity?.arrival === 'login')) return identity.arrival
    return null
  })
  const [intro, setIntro] = useState(() => !native && !user && (identity?.playIntro ?? true))
  const frame = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const night = useAppearance(theme)
  const draftOwner = verified ? `account.${verified.account.id}` : user ? accountOwner(user) : 'login.undefined'
  useOfflineReplies(!serviceMode && user ? draftOwner : null, chats, people, lang, setChats)
  useEffect(() => () => {
    stopReading()
    window.dispatchEvent(new Event('xijie:voice-transcripts-cleared'))
  }, [draftOwner, serviceSessionId])
  usePreviewReplies(!serviceMode && user ? draftOwner : null, chats, setChats)
  const postDraft = useMomentsPostDraft(draftOwner, verified?.account.id, verified?.session.id ?? (previewUser ? previewUser.postDraftSession ?? 'preview' : undefined))
  const feedStatus = offline ? 'error' as const : socialStore.readStatus !== 'ready' || mySpaceOpen ? socialStore.readStatus
    : feedMemoryIds.some(id => memoryStore.status[id] === 'error') ? 'error' as const
    : feedMemoryIds.some(id => !memoryStore.status[id]) ? 'loading' as const : socialStore.readStatus
  const positions = useMomentPositions(draftOwner, serviceSessionId)
  const spaceProps = {
    postDraft, memoryService, positions,
    readIssue: serviceMode ? accessDenied ? 'restricted' as const : socialStore.readIssue ?? (offline ? 'network' as const : undefined) : undefined,
    echoStatus: serviceMode ? (offline ? 'error' as const : peopleLoad === 'ready' ? socialStore.readStatus : peopleLoad) : undefined,
    photoPermission: verified && identity ? { sessionId: verified.session.id, onUnauthorized: identity.refresh } : undefined,
    readStatus: serviceMode ? accessDenied ? 'error' as const : (peopleLoad === 'ready' ? feedStatus : peopleLoad) : undefined,
    onRetryRead: () => {
      if (peopleLoad === 'error') return retryPeople()
      if (!mySpaceOpen) void memoryService?.refresh(feedMemoryIds.filter(id => memoryStore.status[id] === 'error'))
      void socialService?.refresh(true)
    },
  }
  const giftContext = verified && identity ? { accountId: verified.account.id, sessionId: verified.session.id, onUnauthorized: identity.refresh } : undefined
  const personReminders=useServiceReminders(giftContext)
  const memoryImports=useMemoryImports(giftContext?{...giftContext,onChanged:id=>memoryService?.refresh([id])}:undefined)
  const accountProfile=useMemo(()=>verified&&identity?createAccountProfileClient({accountId:verified.account.id,sessionId:verified.session.id,onUnauthorized:identity.refresh}):undefined,[verified?.account.id,verified?.session.id])
  const profileScope=useRef(accountProfile);if(profileScope.current!==accountProfile){profileScope.current?.dispose();profileScope.current=accountProfile}
  useEffect(()=>{accountProfile?.activate();return()=>accountProfile?.dispose()},[accountProfile])
  // A direct chat publishes the latest row and an indication of any visible
  // gift, including gifts reached by paging. Plain chats need no gift ledger.
  const giftRecordsVisible = route.s === 'person'
    ? !!chats[String(route.id)]?.some(message => message.kind === 'gift')
    : route.s !== 'home'
  const baseGiftService = useServiceGifts(giftContext, people, gift ? people.find(person => person.id === gift.personId)?.serverId : undefined,
    route.s === 'me' || !!(gift || giftHub || checkout || invites),
    giftRecordsVisible || !!(systemInbox || incomingGiftId || mySpaceOpen))
  const giftPhotos = useServiceGiftPhotos(giftContext, !!(gift || giftHub))
  const giftService = baseGiftService ? { ...baseGiftService, photos: giftPhotos,
    state: { ...baseGiftService.state, receipts: baseGiftService.state.receipts.map(receipt => ({ ...receipt, deliveryPhoto: giftPhotos?.urls[receipt.id] })) } } : undefined
  const previewGiftLedger = useGiftState(draftOwner, !serviceMode)
  const giftLedger = giftService?.state ?? previewGiftLedger
  const visibleChats = useMemo(() => serviceMode ? chats : appendGiftMessages(chats, people, giftLedger, draftOwner, lang, t('talk.note')),
    [serviceMode, chats, people, giftLedger, draftOwner, lang, t])
  const arrivalNow = useArrivalClock(giftLedger.receipts)
  const pendingReplies = useRef(new Set<string>())
  const rewardOwner = useRef(draftOwner)
  rewardOwner.current = draftOwner
  const giftPerson = people.find(person => person.id === gift?.personId)
  const incoming = giftLedger.received?.find(item => item.id === incomingGiftId)
  const incomingPerson = incoming && people.find(person => targetMatchesPerson(incoming.from, person))

  useEffect(() => {
    if (serviceMode || !user) return
    for (const receipt of giftLedger.receipts) {
      const pendingKey = draftOwner + ':' + receipt.id
      if (!receipt.personaReply || !hasArrived(receipt, Date.now()) || pendingReplies.current.has(pendingKey)) continue
      if (!people.some(person => receiptMatchesPerson(receipt, person))) continue
      if ((giftLedger.received ?? []).some(item => item.replyTo === receipt.id)) continue
      const story = personaReturn(receipt, lang)
      pendingReplies.current.add(pendingKey)
      void receiveGift(draftOwner, { id: 'persona-reply:' + receipt.id, from: receipt.target, giftId: story.giftId,
        quantity: 1, note: story.note, createdAt: receipt.arriveAt, origin: 'persona', replyTo: receipt.id,
      }).catch(() => {
        if (rewardOwner.current === draftOwner && !(getGiftState(draftOwner).received ?? []).some(item => item.replyTo === receipt.id)) setDeliveryError(true)
      }).finally(() => pendingReplies.current.delete(pendingKey))
    }
  }, [serviceMode, giftLedger, arrivalNow, draftOwner, people, lang, user?.localLoginId, deliveryRetry])

  function showReceivedGift(id: string) {
    const gift = giftLedger.received?.find(item => item.id === id)
    if (!gift) return
    setIncomingGiftId(id)
    if (gift.openedAt != null) return
    void (giftService ? giftService.openReceived(id) : openReceivedGift(draftOwner, id)).catch(() => { /* The detail keeps the original retry action. */ })
  }
  function closeReceivedGift() {
    setIncomingGiftId(null)
    if (incomingReturnSystem.current) { incomingReturnSystem.current = false; setSystemInbox(true) }
  }
  const inboxReturn = useMemo<{ id?: string }>(() => ({}), [draftOwner, serviceSessionId])
  async function navigateGiftNotification(notification: GiftNotification, current: () => boolean) {
    if (!giftService) return
    if (notification.target.kind === 'received_gift') {
      const gift = await giftService.readReceived(notification.target.id)
      if (!current()) return
      inboxReturn.id = notification.id
      setSystemInbox(false); incomingReturnSystem.current = true; setIncomingGiftId(notification.target.id)
      if (gift.openedAt == null) void giftService.openReceived(notification.target.id).catch(() => {})
    } else {
      const receipt = await giftService.readDelivery(notification.target.id)
      const person = people.find(value => value.serverId === receipt.target.identity)
      if (!current()) return
      if (!person) throw new GiftServiceError(404, 'NOT_FOUND')
      inboxReturn.id = notification.id
      setSystemInbox(false); openGift(person.id, { tab: 'receipts', receiptId: receipt.id }); giftReturnSystem.current = true
    }
  }
  function openMySpace(trigger: HTMLButtonElement) {
    mySpaceTrigger.current = trigger
    setMySpaceReturnGiftId(null)
    setMySpaceOpen(true)
  }
  function visitMyGiftSpace() {
    if (!mySpaceOpen) {
      mySpaceTrigger.current = null
      setMySpaceReturnGiftId(incomingGiftId)
    }
    setIncomingGiftId(null)
    setMySpaceOpen(true)
  }
  function closeMySpace() {
    const trigger = mySpaceTrigger.current
    mySpaceTrigger.current = null
    setMySpaceOpen(false)
    setIncomingGiftId(mySpaceReturnGiftId)
    setMySpaceReturnGiftId(null)
    if (!mySpaceReturnGiftId && trigger) requestAnimationFrame(() => {
      if (trigger.isConnected && !trigger.closest('[hidden], [inert]')) trigger.focus({ preventScroll: true })
    })
  }
  async function refreshInviteRewards() {
    const before = getGiftState(draftOwner).usedRewards.length
    await syncInviteRewards(draftOwner)
    clearSyncedMemoryReward(draftOwner)
    if (rewardOwner.current === draftOwner && getGiftState(draftOwner).usedRewards.length > before) {
      setRewardNotice('系统通知：邀请回礼已到账，点这里查看赠礼券。')
    }
  }
  async function registerMemoryReward() {
    if (memoryRegistered.current.has(draftOwner)) return
    memoryRegistered.current.add(draftOwner)
    try {
      await recordPreviewMemory(draftOwner)
      await refreshInviteRewards()
    } catch {
      memoryRegistered.current.delete(draftOwner)
      if (rewardOwner.current === draftOwner) setPendingMemoryRewardOwner(draftOwner)
    }
  }
  function openGift(personId: number, options: GiftOpenOptions = {}, returnReceived?: string) {
    if (!people.some(person => person.id === personId)) return
    setQuickReceipt(undefined)
    giftTrigger.current = document.activeElement as HTMLElement | null
    giftReturnReceived.current = returnReceived ?? null
    giftReturnSystem.current = false
    const presentation = options.presentation ?? (options.goalId || options.receiptId || options.tab && options.tab !== 'catalog' ? 'full' : 'compact')
    setGift({ personId, options: { ...options, presentation }, session: ++giftSession.current })
  }
  function closeGift() {
    setGift(null)
    const returnId = giftReturnReceived.current
    giftReturnReceived.current = null
    if (returnId && (giftLedger.received ?? []).some(item => item.id === returnId)) setIncomingGiftId(returnId)
    else if (giftReturnSystem.current) setSystemInbox(true)
    giftReturnSystem.current = false
    requestAnimationFrame(() => {
      const trigger = giftTrigger.current
      if (trigger?.isConnected && !trigger.closest('[hidden], [inert]')) trigger.focus({ preventScroll: true })
    })
  }
  function finishQuickGift(receipt: GiftReceipt) {
    giftReturnReceived.current = null
    closeGift()
    // A confirmed quick send can precede the independently delivered chat
    // card. Offer the real receipt without inserting a local chat message.
    if (giftContext && giftPerson && receipt.status && receiptMatchesPerson(receipt, giftPerson)) {
      setQuickReceipt({ owner: draftOwner, session: giftContext.sessionId, route, id: receipt.id, personId: giftPerson.id })
    }
  }
  useEffect(() => {
    if (!quickReceipt) return
    if (quickReceipt.owner !== draftOwner || quickReceipt.session !== giftContext?.sessionId || quickReceipt.route !== route) {
      setQuickReceipt(undefined)
      return
    }
    const timer = window.setTimeout(() => setQuickReceipt(undefined), 8000)
    return () => window.clearTimeout(timer)
  }, [quickReceipt, draftOwner, giftContext?.sessionId, route])
  const quickPerson = quickReceipt && quickReceipt.route === route && quickReceipt.owner === draftOwner &&
    quickReceipt.session === giftContext?.sessionId ? people.find(person => person.id === quickReceipt.personId) : undefined
  const sentReceipt = quickPerson && giftService?.state.receipts.find(item =>
    item.id === quickReceipt?.id && receiptMatchesPerson(item, quickPerson))
  function seekForGift(options: GiftOpenOptions = {}) {
    if (!canSeek) return unavailable('寻找 TA')
    setGiftResume(options)
    setGiftHub(false)
    setRoute({ s: 'seek', from: route })
  }
  function openGiftHub(trigger?: HTMLElement) {
    walletTrigger.current = trigger instanceof HTMLElement ? trigger : null
    giftReturnReceived.current = null
    setGift(null)
    setInvites(false)
    setSystemInbox(false)
    setWalletReturnSystem(false)
    setGiftHub(true)
  }
  function openCheckout(view: 'purchase' | 'orders') {
    if (freePlay && view === 'purchase') return
    checkoutTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setCheckout(view)
  }
  function closeCheckout() {
    const trigger = checkoutTrigger.current
    checkoutTrigger.current = null
    setCheckout(null)
    requestAnimationFrame(() => {
      if (trigger?.isConnected && !trigger.closest('[hidden], [inert]') && !trigger.matches(':disabled')) {
        trigger.focus({ preventScroll: true })
      } else if (gift && document.activeElement === document.body) {
        frame.current?.querySelector<HTMLButtonElement>('.gift-experience .gs-primary:not(:disabled)')?.focus({ preventScroll: true })
      }
    })
  }
  function closeWallet() {
    setGiftHub(false)
    const trigger = walletTrigger.current
    walletTrigger.current = null
    if (walletReturnSystem) setSystemInbox(true)
    else if (trigger) requestAnimationFrame(() => {
      if (trigger.isConnected && !trigger.closest('[hidden], [inert]')) trigger.focus({ preventScroll: true })
    })
    setWalletReturnSystem(false)
  }
  function backToGiftChat() {
    if (!giftPerson) return
    giftReturnReceived.current = null
    giftReturnSystem.current = false; incomingReturnSystem.current = false
    setGift(null)
    if (route.s !== 'person' || route.id !== giftPerson.id) setRoute({ s: 'person', id: giftPerson.id, landed: true, from: route })
  }
  function openSystemInbox() { inboxReturn.id = undefined; setSystemInbox(true); setGiftHub(false); setInvites(false); setGift(null); setRewardNotice('') }
  function openInvites() {
    inviteTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    inviteFromUpdates.current = false
    if (recommendation === 'invite') dismissRecommendation()
    setGiftHub(false); setInvites(true)
  }
  function closeInvites() {
    setInvites(false)
    if (inviteFromUpdates.current) {
      inviteFromUpdates.current = false
      setUpdatesOpen(true)
      return
    }
    requestAnimationFrame(() => {
      const trigger = inviteTrigger.current
      if (trigger?.isConnected && !trigger.closest('[hidden], [inert]')) trigger.focus({ preventScroll: true })
    })
  }
  function openRecommendedFeature(kind: HomeRecommendation) {
    dismissRecommendation()
    setUpdatesOpen(false)
    if (kind === 'invite') {
      openInvites()
      inviteFromUpdates.current = updatesOpen
    } else setRoute({ s: 'atlas', view: { searchOpen: true } })
  }
  function visitGiftSpace(receipt?: GiftReceipt) {
    if (!gift || !giftPerson) return
    const receiptId = receipt?.id ?? gift.options.receiptId
    const returnToGift = { personId: gift.personId, options: { ...gift.options, tab: 'receipts' as const, receiptId } }
    setGift(null)
    setRoute({ s: 'moments', author: giftPerson.id, focusGiftId: receiptId, returnToGift, from: route })
  }
  function backFromPersonalSpace() {
    if (route.s !== 'moments') return
    setRoute(route.from ?? { s: 'home' })
    if (route.returnToGift) setGift(route.returnToGift)
  }

  useEffect(() => {
    if (serviceMode) return
    try {
      if (giftResume) sessionStorage.setItem(GIFT_RESUME, JSON.stringify(giftResume))
      else sessionStorage.removeItem(GIFT_RESUME)
    } catch { /* The current in-memory selection remains available. */ }
  }, [serviceMode, giftResume])

  useEffect(() => {
    if (serviceMode || !user) return
    let live = true
    let inviteId = ''
    try {
      inviteId = new URLSearchParams(location.search).get('invite') || sessionStorage.getItem('elysium.pendingInvite') || ''
      if (inviteId) sessionStorage.setItem('elysium.pendingInvite', inviteId)
    } catch { /* A URL can still carry the invitation. */ }
    void recordPreviewLogin(draftOwner, inviteId || undefined, restoredSession.current).then(async () => {
      if (inviteId) sessionStorage.removeItem('elysium.pendingInvite')
      await refreshInviteRewards()
    }).catch(() => { if (live && inviteId) setRewardNotice('邀请已为你保留，稍后可从「邀请朋友与回礼」继续。') })
    return () => { live = false }
  }, [serviceMode, draftOwner, user?.localLoginId])

  useEffect(() => {
    if (serviceMode || !user) return
    let token = ''
    try { token = new URLSearchParams(location.search).get('giftReward') || sessionStorage.getItem('elysium.giftReward') || '' } catch { return }
    if (!token) return
    let live = true
    void fetch(`/api/gifts/reward/${encodeURIComponent(token)}`, {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ owner: draftOwner }),
    }).then(async response => {
      if (!response.ok) throw new Error('reward-unavailable')
      await applyGiftReward(draftOwner, token)
      if (!live) return
      sessionStorage.removeItem('elysium.giftReward')
      const url = new URL(location.href)
      url.searchParams.delete('giftReward')
      history.replaceState(history.state, '', url)
      setRewardNotice('回程邮资已存入你的礼物包。')
      setGiftHub(true)
    }).catch(() => { if (live) setRewardNotice('回礼尚未领取成功，点击这里重新领取。') })
    return () => { live = false }
  }, [serviceMode, draftOwner, user?.localLoginId, rewardRetry])

  function finishSeeking(found: Person) {
    if (serviceMode) return
    const person = withPersonIdentity(found)
    setPeople(current => [...current, person])
    setPosts(current => [...echoesFor(person, lang, true), ...current])
    setRoute({ s: 'person', id: person.id, landed: 'connected', from: { s: 'home' } })
    if (giftResume) {
      setGift({ personId: person.id, options: giftResume })
      setGiftResume(null)
    }
  }
  function finishServiceSeeking(confirmed: ServicePerson, world: WorldId) {
    const person = personView(confirmed, world)
    setPeople(current => [person, ...current.filter(item => item.id !== person.id)])
    if (route.s === 'seek' && route.guestId && verified) {
      void completeGuestPerson(route.guestId, verified.account.id, confirmed.photoTarget?.id ?? confirmed.voiceTarget?.id).catch(() => {
        setServiceNotice(isZh(lang) ? 'TA 已经找到。访客草稿暂未标记完成，可选择已找到的人物继续。'
          : 'You found them. The guest draft could not be marked complete. You can choose the person you just found.')
      })
    }
    setRoute({ s: 'person', id: person.id, landed: 'connected', from: { s: 'home' } })
    void loadPeople()
  }
  function adoptSharedMemory(goalId: string, seat: number, text: string) {
    if (!giftPerson || giftPerson.memories.some(memory => memory.source?.kind === 'shared' && memory.source.goalId === goalId && memory.source.seat === seat)) return
    const memory = { id: nid(), title: lang.startsWith('zh') ? '一起留下的回忆' : 'A shared memory', body: text, source: { kind: 'shared' as const, goalId, seat } }
    setPeople(current => current.map(person => person.id === giftPerson.id ? { ...person, memories: [...person.memories, memory] } : person))
    setPosts(current => [echoForMemory(giftPerson, memory, lang), ...current])
  }

  // 动效偏好同步给命令式动效（触感、音效、仪式时间线）
  fxPrefs.haptics = haptics; fxPrefs.sound = sound
  fxPrefs.calm = calm || (typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)

  /* ------------------------------ 持久化 ------------------------------ */
  useEffect(() => {
    try {
      // Keep the original payload available for legacy ownership recovery.
      const legacy = JSON.parse(localStorage.getItem(STORE) || '{}')
      localStorage.setItem(STORE, JSON.stringify({ ...legacy, large, readAloud, theme, calm, haptics, sound }))
    } catch { /* Device preferences remain usable for this session. */ }
  }, [large, readAloud, theme, calm, haptics, sound])
  useEffect(() => {
    if (serviceMode || !user) return
    const data = { people, chats, posts, nickname: user.nick }
    const key = accountStateKey(draftOwner)
    const failure = savePreviewAccount(key, data)
    if (failure) {
      window.clearTimeout(serviceNoticeTimer.current)
      setServiceNotice(isZh(lang) ? '本次更改未保存到此设备。' : 'These changes could not be saved on this device.')
      serviceNoticeTimer.current = window.setTimeout(() => setServiceNotice(null), 4500)
      return
    }
    if (!memoryRegistered.current.has(draftOwner) && people.some(person => person.memories.some(memory => memory.body.trim()))) {
      void registerMemoryReward()
    }
  }, [serviceMode, people, chats, posts, draftOwner, user?.nick])
  useEffect(() => {
    if (serviceMode) return
    try { if (previewUser) localStorage.setItem(USER_STORE, JSON.stringify(previewUser)); else localStorage.removeItem(USER_STORE) } catch { /* 忽略 */ }
  }, [serviceMode, previewUser])

  /* -------------------- 状态栏明暗：最近挂载的界面决定 -------------------- */
  const [tones, setTones] = useState<{ id: number; tone: BarTone }[]>([])
  const toneSeq = useRef(0)
  const pushTone = useCallback((tone: BarTone) => {
    const id = ++toneSeq.current
    setTones((s) => [...s, { id, tone }])
    return () => setTones((s) => s.filter((x) => x.id !== id))
  }, [])
  const restoring = native && !deletionOverlay && !identity?.pending
    ? nativeSessionStep(identity?.view, home, localHome) : null
  const [slowRestore, setSlowRestore] = useState(false)
  useEffect(() => {
    if (restoring !== 'checking' && !(localHome && identity?.view.kind === 'checking')) { setSlowRestore(false); return }
    const timer = window.setTimeout(() => setSlowRestore(true), 2200)
    return () => window.clearTimeout(timer)
  }, [restoring, localHome, identity?.view.kind])
  const retrySession = restoring === 'reconnect' || (restoring === 'checking' && (slowRestore || (offline && !home.reading)))
  const checkingSession = native ? restoring === 'checking' && !retrySession : identity?.view.kind === 'checking'
  useLayoutEffect(() => {
    if (native && !checkingSession && frame.current) finishNativeLaunch(frame.current, calm)
  }, [native, checkingSession, calm, localHome, !!user])
  const barTone: BarTone = iris || checkingSession || !tones.length ? (night ? 'light' : 'dark') : tones[tones.length - 1].tone
  useEffect(() => {
    if (!native) return
    const bridge = (window as Window & { Capacitor?: { nativePromise?: (plugin: string, method: string, options: object) => Promise<unknown> } }).Capacitor
    if (!bridge?.nativePromise) return
    let active = true
    const syncBars = () => {
      const surface = barTone === 'light' && !night ? '--color-abyss' : '--color-canvas'
      const color = getComputedStyle(frame.current ?? document.documentElement).getPropertyValue(surface).trim()
      // The OS owns the clock and navigation buttons; its inset surface needs
      // a matching background when an older WebView uses native safe-area padding.
      void bridge.nativePromise!('SystemBars', 'setStyle', { style: barTone === 'light' ? 'DARK' : 'LIGHT' })
        .then(() => active ? bridge.nativePromise!('WindowSurface', 'setBackground', { color }) : undefined)
        .catch(() => {})
    }
    syncBars()
    window.addEventListener('resize', syncBars)
    return () => { active = false; window.removeEventListener('resize', syncBars) }
  }, [native, barTone, night])

  /* ----------------------- 开场：虹膜打开，进入此岸 ----------------------- */
  useLayoutEffect(() => {
    if (!iris || !content.current) return
    if (fxPrefs.calm || typeof content.current.animate !== 'function') { setIris(null); return }
    const a = content.current.animate(
      [{ clipPath: 'circle(0px at 50% 44%)' }, { clipPath: 'circle(150% at 50% 44%)' }],
      { duration: iris === 'return' ? 260 : 220, delay: iris === 'return' ? 60 : 0, easing: 'cubic-bezier(0.16,1,0.3,1)', fill: 'backwards' },
    )
    a.onfinish = a.oncancel = () => setIris(null)
    return () => { a.onfinish = a.oncancel = null; a.cancel() }
  }, [iris])

  /* --------------------- 信件慢递：到点后送达 AI 回信 --------------------- */
  useEffect(() => {
    if (serviceMode) return
    const tick = () => setPeople((ps) => {
      const now = Date.now(); let changed = false
      const next = ps.map((p) => {
        if (!p.letters?.some((l) => l.wantReply && !l.reply && (l.replyAt ?? 0) <= now)) return p
        changed = true
        return { ...p, letters: p.letters.map((l) => (l.wantReply && !l.reply && (l.replyAt ?? 0) <= now ? { ...l, reply: letterReply(lang, p.age), replyNew: true } : l)) }
      })
      return changed ? next : ps
    })
    tick()
    const id = window.setInterval(tick, 2000)
    return () => clearInterval(id)
  }, [serviceMode, lang])

  /* 倾斜视差：透镜高光随手机（或指针）移动 */
  useEffect(() => {
    let pending = 0
    let x = 0, y = 0
    const draw = () => {
      pending = 0
      const el = frame.current
      if (!el || fxPrefs.calm || document.hidden) return
      const tx = x.toFixed(2), ty = y.toFixed(2)
      if (el.style.getPropertyValue('--tx') !== tx) el.style.setProperty('--tx', tx)
      if (el.style.getPropertyValue('--ty') !== ty) el.style.setProperty('--ty', ty)
    }
    const onOrient = (e: DeviceOrientationEvent) => {
      if (fxPrefs.calm || document.hidden || e.gamma == null || e.beta == null) return
      x = Math.max(-1, Math.min(1, e.gamma / 35))
      y = Math.max(-1, Math.min(1, (e.beta - 45) / 35))
      if (!pending) pending = window.requestAnimationFrame(draw)
    }
    window.addEventListener('deviceorientation', onOrient)
    return () => {
      window.removeEventListener('deviceorientation', onOrient)
      if (pending) window.cancelAnimationFrame(pending)
    }
  }, [])
  const onTilt = (e: React.PointerEvent) => {
    const el = frame.current; if (!el || fxPrefs.calm || e.pointerType !== 'mouse') return
    const r = el.getBoundingClientRect()
    el.style.setProperty('--tx', (((e.clientX - r.left) / r.width) * 2 - 1).toFixed(3))
    el.style.setProperty('--ty', (((e.clientY - r.top) / r.height) * 2 - 1).toFixed(3))
  }

  /* ----------------- 空间：补齐回响 · 联系人的点赞与评论 ----------------- */
  useEffect(() => { if (!serviceMode) setPosts((ps) => seedPosts(ps, people, lang)) }, [serviceMode, people, lang])
  const reactTimers = useRef<number[]>([])
  useEffect(() => () => { reactTimers.current.forEach(clearTimeout); reactTimers.current = [] }, [draftOwner])
  const later = (ms: number, fn: () => void) => { reactTimers.current.push(window.setTimeout(fn, ms)) }
  const patchPost = (id: number, fn: (p: Post) => Post) => setPosts((ps) => ps.map((p) => (p.id === id ? fn(p) : p)))
  const addPost = (text: string, images: string[], journal?: PostRetryJournal, review?: PostReview, feedback?: (message: string) => void) => {
    if (serviceMode) return socialService?.post(text, images, journal, review, feedback) ?? unavailable('发布动态')
    const post: Post = { id: nid(), author: 'me', kind: 'mine', text, images, at: Date.now(), likes: [], comments: [] }
    if (!user) return false
    const failure = savePreviewAccount(accountStateKey(draftOwner), { people, chats, posts: [post, ...posts], nickname: user.nick })
    if (failure) return failure
    setPosts((ps) => [post, ...ps])
    // 联系人陆续来点赞、评论（AI 生成，评论带标注）
    ;[...people].sort(() => Math.random() - 0.5).slice(0, 2).forEach((p, i) => {
      later(1800 + i * 2400, () => patchPost(post.id, (x) => (x.likes.includes(p.id) ? x : { ...x, likes: [...x.likes, p.id] })))
      later(3200 + i * 2600, () => patchPost(post.id, (x) => ({ ...x, comments: [...x.comments, { id: nid(), author: p.id, text: buildReply(lang, p, text || '…').text, ai: true, at: Date.now() }] })))
    })
  }
  const removePost = serviceMode ? socialService?.remove : async (id: number) => {
    const keep = (post: Post) => post.id !== id || post.author !== 'me' || post.kind !== 'mine'
    if (!user || posts.every(keep)) return false
    const key = accountStateKey(draftOwner)
    const stored = localStorage.getItem(key)
    const snapshot = stored ? JSON.parse(stored) : { people, chats, posts, nickname: user.nick }
    localStorage.setItem(key, JSON.stringify({ ...snapshot, posts: (snapshot.posts ?? []).filter(keep) }))
    setPosts(current => current.filter(keep))
    return true
  }
  const toggleLike = (id: number) => {
    if (serviceMode) return socialService?.like(id) ?? unavailable('动态互动')
    patchPost(id, (x) => ({ ...x, likes: x.likes.includes('me') ? x.likes.filter((a) => a !== 'me') : [...x.likes, 'me'] }))
  }
  const addComment = (id: number, text: string, to?: Author, replyToCommentId?: string, feedback?: (message: string) => void) => {
    const needsSupport = needsCurrentSelfHarmSupport(text)
    if (needsSupport) setCommentSupport(true)
    if (serviceMode) return socialService?.comment(id, text, replyToCommentId, feedback) ?? unavailable('动态评论')
    const post = posts.find((p) => p.id === id); if (!post) return
    patchPost(id, (x) => ({ ...x, comments: [...x.comments, { id: nid(), author: 'me', text, to, at: Date.now() }] }))
    const replier = typeof to === 'number' ? people.find((p) => p.id === to) : typeof post.author === 'number' ? people.find((p) => p.id === post.author) : undefined
    if (replier && !needsSupport) later(2200, () => patchPost(id, (x) => ({ ...x, comments: [...x.comments, { id: nid(), author: replier.id, text: buildReply(lang, replier, text).text, to: 'me', ai: true, at: Date.now() }] })))
  }

  /* ------------------------------ 导航 ------------------------------ */
  const zoomed = !switchingAccount && large && ['home', 'space', 'atlas', 'me', 'person', 'profile', 'moments', 'world', 'gather'].includes(route.s)
  const openPerson = (id: number, focusMessageId?: number, anchor?: ConversationAnchor) => {
    startConversationPageLoad()
    // Only a confirmed tap on an existing direct thread can start network I/O.
    // Hover, focus and scrolling may warm the component, never private history.
    if (route.s === 'home' && !anchor && !focusMessageId && !switchingAccount && !offline &&
        verified && identity && serviceSessionId && peopleLoad === 'ready' && !accessDenied) {
      const personId = people.find(person => person.id === id)?.serverId
      const summary = personId && conversationSummaries.find(item => item.kind === 'direct' && item.personId === personId)
      if (personId && summary && summary.conversationId) recentThreads.beginOpening({
        accountId: verified.account.id, sessionId: serviceSessionId, personId,
        historyHint: summary.conversationId, expiresAt: Date.parse(verified.session.expiresAt),
        onUnauthorized: identity.refresh,
      }, lang)
    }
    setRoute({ s: 'person', id, focusMessageId, anchor, from: route })
  }
  // A tap in the local reader is an explicit navigation choice. Preserve
  // it only if the same account still owns this direct conversation.
  useLayoutEffect(() => {
    if (!localDetail || cachedHome) return
    setLocalDetail(undefined)
    if (!verified || !home.snapshot || !localDetail.personId || !localDetail.conversationId ||
      !sameHome(home.snapshot, verified.session) || document.hidden || switchingAccount || offline ||
      peopleLoad !== 'ready' || accessDenied || route.s !== 'home' || !ordinaryEntry) return
    const person = people.find(p => p.serverId === localDetail.personId)
    const info = conversationSummaries.find(s => s.kind === 'direct' && s.personId === localDetail.personId)
    if (person && (!info || info.conversationId === localDetail.conversationId)) openPerson(person.id)
  }, [localDetail, cachedHome, home.snapshot, verified, peopleLoad, accessDenied, route.s, ordinaryEntry, offline, switchingAccount])
  const startWorldVisit = useWorldVisits(verified?.session.id ?? draftOwner)
  const openWorld = (world: WorldId, personId?: number) => setRoute({ s: 'world', world, visit: startWorldVisit(world), view: personId === undefined ? undefined : { personId }, from: route })
  const openGather = (world: WorldId, focusMessageId?: number, anchor?: ConversationAnchor, worldId?: string) => {
    startConversationPageLoad()
    setRoute({ s: 'gather', world, worldId, focusMessageId, anchor, from: route })
  }
  const openProfile = (id: number) => setRoute({ s: 'profile', id, from: route })
  const openDays = () => setRoute({ s: 'days', from: route })
  // A composer belongs to the page that opened it. Never replay it from a saved route.
  const [letterEntry, setLetterEntry] = useState<{ source: Route; owner: string; session?: string; id: number; trigger: HTMLElement | null }>()
  const openLetter = (id: number) => setLetterEntry({
    source: route, owner: draftOwner, session: serviceSessionId, id,
    trigger: document.activeElement instanceof HTMLElement ? document.activeElement : null,
  })
  const letterPerson = letterEntry && letterEntry.source === route && letterEntry.owner === draftOwner &&
    letterEntry.session === serviceSessionId && !switchingAccount && !accessDenied && user
    ? people.find(person => person.id === letterEntry.id) : undefined
  const closeLetter = () => {
    setLetterEntry(undefined)
    const trigger = letterEntry?.trigger
    if (trigger) requestAnimationFrame(() => {
      if (trigger.isConnected && !trigger.closest('[inert], [hidden]')) trigger.focus({ preventScroll: true })
    })
  }
  useBrowserBackStep(!!letterPerson)
  useEffect(() => {
    if (letterEntry && !letterPerson) setLetterEntry(undefined)
  }, [letterEntry, letterPerson])
  const backFrom = (r: Route) => {
    const target: Route = ('from' in r && r.from) ? r.from : { s: 'home' }
    if (r.s === 'world' && target.s === 'atlas') {
      transitionAtlasWorld('out', () => setRoute(current => current === r ? target : current))
    } else setRoute(target)
  }
  const updatePerson = (id: number, patch: Partial<Person>) => {
    if (serviceMode) return unavailable('此项资料保存')
    setPeople((ps) => ps.map((p) => (p.id === id ? { ...p, ...patch } : p)))
  }
  const deletePerson = (id: number) => {
    const target = people.find(person => person.id === id)
    const personId = serviceMode ? target?.serverId : String(id)
    if (personId) void erasePendingChatVoice({mode: serviceMode ? 'service' : 'preview', owner: draftOwner, personId}).catch(() => {})
    if (!serviceMode) {
      const key = referenceKey(draftOwner, target?.localId)
      if (key) void manageReference(key, 'forget').catch(() => setServiceNotice(isZh(lang) ? '本机声音未能移除，请检查设备存储。' : 'Could not remove the voice from this device.'))
      for (const message of chats[String(id)] ?? []) {
        if (message.kind === 'voice') void removePreviewChatVoice(draftOwner, message.voiceId).catch(() => {})
      }
    }
    if (serviceMode) {
      if (personId) localThreads?.remove(personId)
      forgetHome()
    }
    if (gift?.personId === id) setGift(null)
    clearConversationDraft(draftOwner, serviceMode ? people.find(person => person.id === id)?.serverId ?? id : id)
    setPeople((ps) => ps.filter((p) => p.id !== id))
    setChats((c) => { const { [String(id)]: _drop, ...rest } = c; return rest })
    setPosts((ps) => ps.filter((x) => x.author !== id).map((x) => ({ ...x, likes: x.likes.filter((a) => a !== id), comments: x.comments.filter((c) => c.author !== id) })))
    setRoute({ s: 'home' })
  }
  const persistChat = (key: string, msgs: Msg[], saveNow?: boolean) => {
    if (serviceMode) return false
    const entries = msgs.filter(message => message.kind !== 'gift')
    if (saveNow && (!user || savePreviewAccount(accountStateKey(draftOwner), { people, chats: { ...chats, [key]: entries }, posts, nickname: user.nick }))) return false
    setChats((c) => ({ ...c, [key]: entries }))
    return true
  }
  function openAccountSwitch(trigger: HTMLButtonElement | null) {
    accountSwitchTrigger.current = trigger
    setSwitchingAccount(true)
  }
  function cancelAccountSwitch() {
    const trigger = accountSwitchTrigger.current
    accountSwitchTrigger.current = null
    setSwitchingAccount(false)
    requestAnimationFrame(() => {
      if (trigger?.isConnected && !trigger.closest('[hidden], [inert]')) trigger.focus({ preventScroll: true })
    })
  }
  async function cancelHostedSwitch() {
    if (!identity || identity.action) return
    if (identity.pending && !await identity.perform('cancel')) return
    cancelAccountSwitch()
  }
  function openSeek(clue?: string) {
    if (!canSeek) return unavailable('寻找 TA')
    setRoute({ s: 'seek', clue, from: route })
  }
  useEffect(() => {
    if (route.s === 'seek' && !canSeek) {
      setGiftResume(null)
      backFrom(route)
      unavailable('寻找 TA')
    }
  }, [route, canSeek])
  function clearPreviewSession(account: User) {
    const session = account.postDraftSession
    void eraseDevicePosts(accountOwner(account), session ?? 'preview').catch(() => {})
    if (!session) return
    for (const key of ['elysium.days.v1.' + session + '.settings', 'elysium.memory.bookmark.v1.' + session + '.items']) {
      try { localStorage.removeItem(key) } catch { /* Storage may have become unavailable. */ }
    }
  }
  const finishLogin = (signedIn: User) => {
    const account = withLocalIdentity(signedIn)
    const owner = accountOwner(account)
    if (switchingAccount && user && owner === accountOwner(user)) {
      cancelAccountSwitch()
      return
    }
    if (previewUser && owner !== accountOwner(previewUser)) clearPreviewSession(previewUser)
    const saved = loadState(lang, owner)
    accountSwitchTrigger.current = null
    setSwitchingAccount(false)
    setRewardNotice(''); setDeliveryError(false)
    restoredSession.current = false
    setPeople(saved?.people ?? [])
    setChats(withoutGiftMessages(saved?.chats))
    setPosts(saved?.posts ?? [])
    setUser({ ...account, nick: saved?.nickname ?? account.nick, postDraftSession: crypto.randomUUID() }); setIntro(false); setRoute({ s: 'home' }); setIris('login')
  }
  const logout = () => {
    if (identity) {
      void identity.perform('logout').then(signedOut => { if (signedOut) void pushClient?.forget() })
      return
    }
    if (previewUser) clearPreviewSession(previewUser)
    giftReturnReceived.current = null
    setGift(null); setGiftHub(false); setInvites(false); setGiftResume(null); setRewardNotice('')
    setIncomingGiftId(null); setMySpaceOpen(false); setMySpaceReturnGiftId(null); setSystemInbox(false); setDeliveryError(false)
    setPeople([]); setChats({}); setConversationSummaries([]); setConversationWorlds([]); setPosts([]); setCheckout(null); setUpdatesOpen(false)
    setUser(null); setRoute({ s: 'home' })
  }

  const current = route.s === 'person' || route.s === 'profile' ? people.find((p) => p.id === route.id) : undefined
  const writer = route.s === 'world' && route.writingFor !== undefined
    ? people.find(p => p.id === route.writingFor && p.world === route.world) : undefined
  const letterOwner = letterPerson ?? current
  const letterStore = useServiceLetters(verified && identity && letterOwner?.serverId ? {
    updates,
    accountId: verified.account.id, sessionId: verified.session.id, personId: letterOwner.serverId, onUnauthorized: identity.refresh,
  } : undefined)
  const currentWithLetters = current && serviceMode ? { ...current, letters: letterStore.letters(lang) } : current
  const managedPerson = usePersonManagement(serviceSessionId, current, {
    accountId:verified?.account.id,
    beforeWrite: () => { peopleRead.current?.abort(); setPeopleLoad('ready') },
    onUnauthorized: () => { void refreshIdentity?.() },
    onSaved: (saved, world) => {
      const updated = personView(saved, world)
      setPeople(previous => previous.map(person => person.id === updated.id &&
        (person.serverVersion ?? 0) <= saved.version ? updated : person))
    },
    onRemoved: deletePerson,
  }, { client: personPhotoState.client, prepare: preparePhotos })
  useEffect(() => { if ((route.s === 'person' || route.s === 'profile') && !current) setRoute({ s: 'home' }) }, [route, current])
  const navKey: NavKey | null = route.s === 'home' || route.s === 'space' || route.s === 'atlas' || route.s === 'me' ? route.s : null
  // Reading and browsing never request account-wide permissions. Only the
  // screen handling a concrete action can initiate a scoped request.
  const permissions = useFeaturePrompts(verified?.session.id, () => { void refreshIdentity?.() }, night)
  const overlayOpen = !!letterPerson || !!checkout || giftHub || systemInbox || invites || !!gift || !!incomingGiftId || mySpaceOpen || updatesOpen || guestJourney || guestWorlds || guestTransfer || guestOffer || !!permissions.sheet
  useEffect(() => {
    if (!pushTarget || !pushClient || offline || iris || overlayOpen || switchingAccount ||
        peopleLoad !== 'ready' || onLeaveDeletion) return
    const person = people.find(item => item.serverId === pushTarget.personId)
    setPushTarget(undefined)
    if (!person) return
    // Do not replace an editor or a flow the user started while the tap was resolving.
    if (document.activeElement?.matches('input, textarea, [contenteditable="true"]') ||
        document.querySelector('[role="dialog"][aria-modal="true"]')) return
    const anchor = { conversationId: pushTarget.conversationId, messageId: pushTarget.messageId }
    if (route.s === 'person') {
      if (route.branch || route.call || route.captureOperationId || !current?.serverId ||
          hasConversationDraft(draftOwner, current.serverId, true)) return
      if (route.id === person.id) {
        setRoute({ s: 'person', id: person.id, anchor, from: route.from })
        return
      }
    } else if (!navKey) return
    openPerson(person.id, undefined, anchor)
  }, [pushTarget, pushClient, offline, iris, overlayOpen, switchingAccount, peopleLoad, people, onLeaveDeletion, route, navKey, draftOwner, current])
  useEffect(() => {
    if (guestTransfer) offerPending.current = false
    if (!offerPending.current || !guestTransferAvailable || !memoryService || iris || overlayOpen || switchingAccount || route.s !== 'home') return
    offerPending.current = false
    setGuestOffer(true)
  }, [guestTransferAvailable, memoryService, iris, overlayOpen, switchingAccount, route.s, guestTransfer])
  const canShowRecommendation = !serviceMode && !iris && !overlayOpen && !rewardNotice && !deliveryError
  const embedded: EmbeddedAuthControls | undefined = identity && {
    offline,
    localEntry: native,
    state: identity.view.kind === 'unavailable' || identity.view.kind === 'checking' ? 'unavailable' : 'ready',
    providers:identity.providers,
    loginPolicy:identity.loginPolicy,
    providerState:identity.providerState,
    retryProviders:identity.retryProviders,
    googleNative:identity.googleNative,
    googleNeedsOtherApp:identity.googleNeedsOtherApp,
    startProvider:(provider,signal,acceptedTerms,useBrowser)=>identity.startProvider(provider,switchingAccount?'switch':'sign_in',signal,acceptedTerms,useBrowser),
    cancelProvider:identity.cancelProvider,
    requestCode: (dial, phone, signal, acceptedTerms) => identity.requestCode(switchingAccount ? 'switch' : 'sign_in', dial, phone, signal, acceptedTerms),
    verifyCode: identity.verifyCode,
    onComplete: identity.completeEmbedded,
    onRetry: () => { void identity.refresh(true) },
    password: identity.password,
    purpose: switchingAccount ? 'switch' : 'sign_in',
    onPasswordComplete: identity.completePassword,
    providerPending: !!identity.pending?.native,
    providerNotice: identity.notice,
    providerProgress: identity.providerProgress,
  }

  function needsConnection() {
    window.clearTimeout(serviceNoticeTimer.current)
    setServiceNotice(!offline && (identity?.view.kind === 'checking' || verified && peopleLoad === 'loading')
      ? isZh(lang) ? '正在连接，请稍后再试。' : 'Connecting. Please try again shortly.'
      : isZh(lang) ? '请联网后再试。' : 'Reconnect to continue.')
    serviceNoticeTimer.current = window.setTimeout(() => setServiceNotice(null), 2400)
  }

  useNativeBack(() => {
    if (checkout) { closeCheckout(); return true }
    if (invites) { closeInvites(); return true }
    if (incomingGiftId) { closeReceivedGift(); return true }
    if (mySpaceOpen) { closeMySpace(); return true }
    if (gift) { closeGift(); return true }
    if (giftHub) { closeWallet(); return true }
    if (systemInbox) { setSystemInbox(false); return true }
    if (letterPerson) { closeLetter(); return true }
    if (!user || route.s === 'home') return false
    if (route.s === 'moments') backFromPersonalSpace()
    else backFrom(route)
    return true
  })

  return (
    <FeatureRequestContext.Provider value={permissions.request}>
    <GiftServiceContext.Provider value={giftService}>
    <ToneCtx.Provider value={pushTone}>
      <NightCtx.Provider value={night}>
      {identity?.historyCheck && <SessionRecovery offline={offline} connecting={identity.historyCheck === 'checking'} onRetry={() => identity.refresh(true)} />}
      <div style={identity?.historyCheck ? { display: 'none' } : undefined} data-tone={night ? 'night' : 'day'} data-world-view={route.s === 'world' || undefined} className="app-shell min-h-screen w-full flex items-center justify-center py-0 sm:py-8">
        <div ref={frame} onPointerMove={onTilt}
          className={`app-device-frame ${night ? 'night' : ''} ${calm ? 'calm' : ''} relative w-full max-w-[393px] h-[852px] max-h-screen sm:max-h-[calc(100dvh-64px)] bg-abyss overflow-hidden shadow-[0_40px_100px_-30px_rgba(35,37,83,0.48)] ring-1 ring-black/10 sm:rounded-[46px] isolate`}>
          <PlayBilling context={giftContext} onChanged={() => void giftService?.refreshAfterPayment()}>
          <Governance context={giftContext}>
          <SessionDrafts owner={draftOwner} session={verified?.session.id ?? previewUser?.postDraftSession}>
          <MemoryBookmarks accountId={verified?.account.id} previewSession={!serviceMode ? previewUser?.postDraftSession : undefined}
            people={people} ready={peopleLoad === 'ready'} complete={!peopleIncomplete} service={memoryService}>
          <ContentReports context={giftContext} onRestricted={type => {
            if (type === 'post' || type === 'comment') socialService?.invalidateVisibility()
            if (type === 'contribution') window.dispatchEvent(new Event('xijie:reported-contribution-hidden'))
            if (type === 'message') {
              setChats({})
              setConversationSummaries([])
              setSummariesReady(false)
              window.dispatchEvent(new Event('xijie:reported-message-hidden'))
            }
          }}>
          {(iris || checkingSession) && <ReturnSplash checking={checkingSession && !iris} worlds={iris === 'return' ? [...new Set(people.map((p) => p.world))] : []} />}
          {route.s !== 'world' && <StatusBar tone={barTone} />}

          <div ref={content} inert={!!iris || !!permissions.sheet} className="absolute inset-0 z-10" style={contentZoomStyle(zoomed ? LARGE_CONTENT_ZOOM : 1, legacyZoomBounds)}>
            <div data-page-stack className="absolute inset-0" hidden={switchingAccount} inert={overlayOpen || switchingAccount}>
            {checkingSession && <p role="status" className="sr-only">{isZh(lang) ? '正在确认会话…' : 'Checking your session…'}</p>}
            {retrySession && identity && <SessionRecovery offline={offline} connecting={restoring === 'checking'}
              onRetry={() => identity.refresh(true)} />}
            {identity?.resetReceipt && <ContextSheet label={isZh(lang) ? '登录密码' : 'Sign-in password'} className="me-settings-sheet" closeDisabled onClose={() => {}}>
              <header className="me-panel-heading"><h2>{isZh(lang) ? '登录密码' : 'Sign-in password'}</h2></header>
              <div className="me-panel-content"><RecoveryReceipt zh={isZh(lang)} created={false} value={identity.resetReceipt} onDone={() => {
                authEntry?.setMethod('password')
                authEntry?.setMessage(isZh(lang) ? '密码已更新，请重新登录。' : 'Password updated. Please sign in again.')
                void identity.password.changed()
              }}/></div>
            </ContextSheet>}
            {!user && !identity?.resetReceipt && !checkingSession && !retrySession && !localHome && (embedded ? <AuthFlow key={identity?.loginRevision} intro={intro && !onLeaveDeletion} onTheme={setTheme} embedded={embedded} method={authEntry?.method} onMethodChange={method=>{authEntry?.setMethod(method);authEntry?.setMessage('')}} message={authEntry?.message}
              onCancelDeletion={onLeaveDeletion} onOpenReceipt={onOpenReceipt}
              onGuest={() => {onLeaveDeletion?.(); setGuestJourney(true)}} onExplore={() => {onLeaveDeletion?.(); setGuestWorlds(true)}} /> : <AuthFlow intro={intro} onTheme={setTheme} onDone={finishLogin} />)}
            {localHome && route.s === 'home' && <Home cached={cachedHome} people={[]} chats={{}} serviceAccount giftOwner={draftOwner}
              local={{ detail: cachedHome ? localDetail : undefined, select: setLocalDetail, slow: slowRestore }}
              query={route.query ?? ''} onQuery={query => setRoute({ s: 'home', query })}
              connection={offline ? 'offline' : identity?.view.kind === 'checking' || verified && peopleLoad === 'loading' ? 'connecting' : 'stale'}
              onRetrySummaries={() => verified ? retryPeople() : void identity?.refresh(true)}
              onOpen={needsConnection} onGather={needsConnection} onSeek={needsConnection} onLetter={needsConnection} onGiftActivity={needsConnection} />}
            {user && !localHome && route.s === 'home' && (
              <Home returnKey={route} people={people} chats={visibleChats} query={route.query ?? ''} serviceAccount={serviceMode} canSeek={canSeek}
                onVisit={openWorld}
                searchSession={verified && identity ? { accountId: verified.account.id, sessionId: verified.session.id, onUnauthorized: identity.refresh, emptyChecks: recentThreads.emptyChecks, updates, localExpiresAt: localThreads ? Date.parse(verified.session.expiresAt) : undefined } : undefined}
                peopleLoad={peopleLoad} peopleIncomplete={peopleIncomplete} onRetryPeople={retryPeople}
                pendingPreviews={pendingPreviews}
                connection={offline ? 'offline' : peopleLoad === 'ready' && summaryStatus !== 'ready' ? summaryStatus
                  : !summariesReady && serviceSessionId && peopleLoad === 'ready' ? 'connecting' : undefined}
                onRetrySummaries={() => {
                  if (summaryClock.notBefore > Date.now()) { setSummaryStatus('limited'); return }
                  if (summaryStatus === 'reauth') { void refreshIdentity?.(); return }
                  summaryClock.blocked = false
                  setSummaryStatus('retrying'); setSummaryAttempt(n => n + 1)
                }}
                giftOwner={draftOwner} onGifts={openGiftHub} onInvite={playRelease ? undefined : openInvites}
                onSystem={openSystemInbox} systemCount={giftService ? giftService.totalCount+personReminders.snapshot.notices.length : giftLedger.usedRewards.length}
                systemPreview={giftService ? personReminders.snapshot.notices[0]&&(!giftService.notifications[0]||Date.parse(personReminders.snapshot.notices[0].createdAt)>Date.parse(giftService.notifications[0].createdAt))?reminderText(personReminders.snapshot.notices[0],isZh(lang)):giftService.notifications[0] ? giftNoticeText(giftService.notifications[0].type, isZh(lang)) : isZh(lang) ? '查看通知' : 'View notices' : undefined}
                invitePromotion={initialRecommendation === 'invite' ? { unread: canShowRecommendation && recommendation === 'invite', onRead: dismissRecommendation } : undefined}
                onUpdates={initialRecommendation ? () => setUpdatesOpen(true) : undefined}
                onGiftActivity={(id, goalId, receiptId) => openGift(id, goalId ? { goalId } : receiptId ? { tab: 'receipts', receiptId } : {})}
                onQuery={(query) => setRoute({ s: 'home', query })}
                onSearchMemories={query => setRoute({ s: 'atlas', view: { searchOpen: true, query }, searchOrigin: route })}
                onOpen={openPerson} onGather={openGather} onSeek={() => openSeek()} conversationSummaries={conversationSummaries} conversationWorlds={conversationWorlds}
                onPrepareConversation={switchingAccount ? undefined : prepareConversationPage}
                onGuestTransfer={guestTransferAvailable && memoryService ? () => setGuestTransfer(true) : undefined}
                onLetter={openLetter}
                suggestion={recent => <TodaySuggestion state={calendar} recent={recent} onDays={openDays}
                  onBookmarks={id => setRoute({ s: 'profile', id, bookmarks: true, from: route })}
                  onLetter={openLetter} onWorld={person => openWorld(person.world, person.id)} />}
                onReadLetterReply={(id, letterId) => setRoute({ s: 'profile', id, letterId, from: route })} />
            )}
            {user && route.s === 'atlas' && (
              <Atlas people={people} memoryService={memoryService} onWorld={openWorld} onOpen={openProfile} startVisit={startWorldVisit}
                view={route.view ?? {}} onView={(view) => setRoute({ ...route, view })}
                onCloseSearch={route.searchOrigin ? () => setRoute(route.searchOrigin!) : undefined}
                onDiscoverSearch={canShowRecommendation && recommendation === 'atlas' ? dismissRecommendation : undefined}
                onSeek={openSeek} />
            )}
            {user && route.s === 'space' && (
              <Moments user={user} people={people} posts={visiblePosts} {...spaceProps} onMySpace={openMySpace} onPost={addPost} onRemove={removePost} readPhoto={serviceMode ? socialService?.readPhoto : undefined}
                onLike={toggleLike} onComment={addComment} onProfile={openProfile} onWorld={(w) => openWorld(w)} />
            )}
            {user && route.s === 'moments' && (
              <Moments user={user} people={people} posts={visiblePosts} {...spaceProps} filter={route.author} giftOwner={draftOwner} focusGiftId={route.focusGiftId}
                onGift={openGift} onBack={backFromPersonalSpace} onPost={addPost} onRemove={removePost} readPhoto={serviceMode ? socialService?.readPhoto : undefined} onLike={toggleLike} onComment={addComment} onProfile={openProfile} onWorld={(w) => openWorld(w)} />
            )}
            {user && route.s === 'days' && (
              <ImportantDays owner={dateOwner} sessionId={serviceSessionId} people={people} status={peopleLoad} state={calendar}
                onRetry={retryPeople} onBack={() => backFrom(route)} onSeek={() => openSeek()}
                onTime={id => setRoute({ s: 'profile', id, time: true, from: route })}
                onLetter={openLetter} onVisit={person => openWorld(person.world, person.id)} />
            )}
            {user && route.s === 'me' && (
              <MePage user={user} push={pushClient} pushPeople={people} postage={serviceMode && giftService?.status !== 'ready' ? undefined : giftLedger.credits} vouchers={serviceMode && giftService?.status !== 'ready' ? undefined : giftLedger.entitlements['return-stamp'] ?? 0}
                serviceAccount={serviceMode} accountBusy={!!identity?.action} accountNotice={identity?.notice}
                onDays={openDays}
                aiPermission={verified && identity ? { sessionId: verified.session.id, onUnauthorized: identity.refresh, onChanged: loadPeople } : undefined}
                dataRights={verified && identity ? { sessionId: verified.session.id, accountId: verified.account.id, onUnauthorized: identity.refresh } : undefined}
                authentication={verified&&identity?{service:{...identity.password,changed:async()=>{authEntry?.setMethod('password');authEntry?.setMessage(isZh(lang)?'密码已更新，请重新登录。':'Password updated. Please sign in again.');await identity.password.changed()}},providers:identity.reauthProviders,reauthenticate:(provider,signal)=>identity.startProvider(provider,'reauthenticate',signal),completed:identity.reauthenticated,
                  googleLink:identity.googleLinkAvailable ? {start:signal=>identity.startProvider('google','link_google',signal),cancel:identity.cancelProvider,pending:identity.pending?.purpose==='link_google',revision:identity.googleLinkRevision}:undefined}:undefined}
                onLeaveDeletion={onLeaveDeletion} rightsReturn={rightsReturn} onRightsReturnConsumed={id=>setRightsReturn(value=>value?.requestId===id?undefined:value)}
                onNick={serviceMode ? async nick=>{if(!accountProfile)return false;await accountProfile.update(nick);await identity?.refresh();return true} : (nick) => setUser({ ...user, nick })} onLogout={logout} onSwitchAccount={openAccountSwitch}
                onUnavailable={() => { unavailable('账号资料修改') }} onGifts={openGiftHub} onInvite={openInvites}
                large={large} onToggleLarge={() => setLarge((v) => !v)} readAloud={readAloud} onToggleRead={() => setReadAloud((v) => !v)}
                calm={calm} onToggleCalm={() => setCalm((v) => !v)} haptics={haptics} onToggleHaptics={() => setHaptics((v) => !v)}
                sound={sound} onToggleSound={() => setSound((v) => !v)} theme={theme} onTheme={setTheme} />
            )}
            {user && route.s === 'seek' && canSeek && (
              <Seek people={people} nick={user.nick} draftOwner={draftOwner} large={large} initialName={route.name} initialStory={route.clue} onClose={() => backFrom(route)}
                chatZoomStyle={contentZoomStyle(large ? LARGE_CONTENT_ZOOM : 1, legacyZoomBounds)}
                serviceDraft={verified && identity ? { accountId: verified.account.id, sessionId: verified.session.id, guestId: route.guestId, onUnauthorized: identity.refresh, onConfirmed: finishServiceSeeking } : undefined}
                onConnecting={startConversationPageLoad} onDone={finishSeeking} />
            )}
            {user && route.s === 'person' && current && (
              <PersonSpace returnKey={route} key={JSON.stringify([draftOwner, current.id,route.branch?.id])} serviceAccount={serviceMode} draftOwner={draftOwner} person={route.branch?{...currentWithLetters!,world:route.branch.scene.world.code}:currentWithLetters!} people={people} chat={route.branch?undefined:visibleChats[String(current.id)]}
                managed={managedPerson}
                letterService={letterStore.service}
                memoryService={memoryService}
                serviceConversation={verified && identity && current.serverId ? {
                  sessionId: verified.session.id, accountId: verified.account.id, personId: current.serverId,
                  historyHint: conversationSummaries.find(row => row.kind === 'direct' && row.personId === current.serverId)?.conversationId ?? undefined,
                  recentThreads: route.captureOperationId ? undefined : recentThreads,
                  localThreads, updates, expiresAt: Date.parse(verified.session.expiresAt),
                  chatCapture: captureClient,
                  onOpenSettings: () => setRoute({ s: 'me' }),
                  storyBranchId:route.branch?.id,storyBranchName:route.branch?.name,
                  anchor: route.anchor,
                  onUnauthorized: identity.refresh, onRemoved: removeHomePreview, onMissing: () => { forgetHome(); void loadPeople() },
                  onMessages: messages => {
                    if(route.branch)return
                    summariesRead.current?.abort()
                    const summary = conversationSummaries.find(row => row.kind === 'direct' && row.personId === current.serverId)
                    const last = messages.at(-1)
                    if (route.anchor || !summary?.conversationId || summary.firstUnreadReplyId ||
                        summary.lastMessage?.id !== last?.serverId || summary.lastCall ||
                        last && 'text' in last && summary.lastMessage?.preview !== [...last.text].slice(0,120).join('')) {
                      summaryClock.readAt = 0; summaryClock.snapshot = ''
                    }
                    // The inbox needs one preview, not another copy of every
                    // visited transcript. Keep the gift ledger active if needed.
                    const gift = messages.find(message => message.kind === 'gift')
                    const preview = last ? gift && gift !== last ? [gift, last] : [last] : []
                    setChats(previous => {
                      const old = previous[String(current.id)]
                      return old?.length === preview.length && old.every((row, i) => row === preview[i])
                        ? previous : { ...previous, [String(current.id)]: preview }
                    })
                  },
                } : undefined}
                onGift={(options) => openGift(current.id, options)} onReceivedGift={showReceivedGift}
                captureOperationId={route.captureOperationId} captureRequestId={route.captureRequestId} onCaptureConsumed={requestId => setRoute(previous => previous.s === 'person' && previous.captureRequestId === requestId ? { ...previous, captureOperationId: undefined, captureRequestId: undefined } : previous)}
                focusMessageId={route.focusMessageId} origin={route.origin} landed={route.landed} startCall={route.call} readAloud={readAloud}
                memoryContext={current.memories.find(memory => memory.id === route.memoryId)}
                backdrop={route.from?.s === 'world' && route.from.world === current.world ? route.backdrop : undefined}
                onDismissMemoryContext={() => setRoute({ ...route, memoryId: undefined })}
                onBack={() => backFrom(route)} onUpdate={(patch) => updatePerson(current.id, patch)}
                onPersistChat={(m, saveNow) => persistChat(String(current.id), m, saveNow)} onGather={() => openGather(current.world)}
                onProfile={() => (route.from?.s === 'profile' && route.from.id === current.id ? setRoute(route.from) : openProfile(current.id))}
                onEcho={(m) => { if (serviceMode) { unavailable('珍藏记忆'); return }; setPosts((ps) => [echoForMemory(current, m, lang), ...ps]) }} />
            )}
            {user && route.s === 'profile' && current && (
              <Profile key={current.id} person={currentWithLetters!} people={people} posts={visiblePosts} large={large} readAloud={readAloud} serviceAccount={serviceMode}
                initialBookmarks={route.bookmarks} initialTime={route.time}
                voiceService={verified && identity && current.serverId && !accessDenied ? {
                  accountId:verified.account.id, sessionId:verified.session.id, personId:current.serverId, onUnauthorized:identity.refresh
                } : undefined}
                reminderService={personReminders.client}
                memoryImports={memoryImports}
                letterService={letterStore.service} letterSnapshot={letterStore.snapshot} initialLetterId={route.letterId}
                memoryService={memoryService}
                giftOwner={draftOwner} onGift={(options) => openGift(current.id, options)}
                onBack={() => backFrom(route)}
                onChat={() => (route.from?.s === 'person' && route.from.id === current.id ? setRoute(route.from.origin ? { ...route.from, origin: undefined, landed: true } : route.from) : setRoute({ s: 'person', id: current.id, landed: true, from: route }))}
                onCall={(mode) => setRoute({ s: 'person', id: current.id, landed: true, call: mode, from: route })}
                onSpace={() => setRoute({ s: 'moments', author: current.id, from: route })} onWorld={() => openWorld(current.world, current.id)}
                onUpdate={(patch) => updatePerson(current.id, patch)} onDelete={() => deletePerson(current.id)} managed={managedPerson}
                onEcho={(m) => { if (serviceMode) { unavailable('珍藏记忆'); return }; setPosts((ps) => [echoForMemory(current, m, lang), ...ps]) }}
                onToggleLarge={() => setLarge((v) => !v)} onToggleRead={() => setReadAloud((v) => !v)} />
            )}
            {user && route.s === 'world' && (
              <div className="contents" inert={!!writer}>
              <WorldView key={route.world} world={route.world} visit={route.visit} people={people} memoryService={memoryService} calm={calm} serviceContext={giftContext}
                readPersonStory={serviceSessionId ? readWorldStory : undefined}
                onWriteMemory={id => setRoute({ ...route, writingFor: id })}
                giftOwner={draftOwner} onGiftReceipt={(personId, receiptId) => openGift(personId, { tab: 'receipts', receiptId })}
                onStory={(id,branch)=>setRoute({s:'person',id,branch,landed:true,from:route})}
                view={route.view} onView={view => setRoute({ ...route, view })}
                onSwitchWorld={world => setRoute({ s: 'world', world, visit: startWorldVisit(world), from: { s: 'atlas', view: { world } } })}
                onAtlas={() => {
                  const target: Route = route.from?.s === 'atlas' ? route.from : { s: 'atlas', view: { world: route.world } }
                  transitionAtlasWorld('out', () => setRoute(current => current === route ? target : current))
                }}
                onBack={() => backFrom(route)} backToAtlas={route.from?.s === 'atlas'} onOpen={openProfile}
                onTalk={(id, memoryId, backdrop) => setRoute({ s: 'person', id, memoryId, backdrop, from: {
                  ...route, view: { ...route.view, personId: id, ...(memoryId === undefined ? {} : { near: true, memoryId }) },
                } })} onGather={() => openGather(route.world)}
                onSeek={() => openSeek()} />
              </div>
            )}
            {user && route.s === 'world' && writer && <JournalWriter key={JSON.stringify([draftOwner, writer.id])} person={writer}
              onClose={() => setRoute(previous => previous === route ? { ...route, writingFor: undefined } : previous)}
              onSave={async value => {
                if (serviceMode) {
                  if (!memoryService || !writer.serverId) return unavailable('珍藏记忆')
                  return !!await memoryService.save(writer.serverId, value)
                }
                const item = { ...value, id: nid() }
                updatePerson(writer.id, { memories: [item, ...writer.memories] })
                setPosts(ps => [echoForMemory(writer, item, lang), ...ps])
                return true
              }} />}
            {user && route.s === 'gather' && (
              <Gathering key={JSON.stringify([draftOwner, route.world])} serviceAccount={serviceMode} draftOwner={draftOwner} focusMessageId={route.focusMessageId} world={route.world} people={people.filter((p) => p.world === route.world)} allPeople={people} chat={visibleChats[`g:${route.world}`]}
                serviceConversation={verified && identity && (route.worldId || conversationWorlds.some(world => world.code === route.world)) ? {
                  accountId: verified.account.id, sessionId: verified.session.id, target: { kind: 'gather', worldId: route.worldId ?? conversationWorlds.find(world => world.code === route.world)!.id },
                  anchor: route.anchor, updates, onUnauthorized: identity.refresh, onRemoved: removeHomePreview, onMissing: forgetHome,
                } : undefined}
                onPersist={(m) => persistChat(`g:${route.world}`, m)} onBack={() => backFrom(route)} onOpen={openProfile} />
            )}
            {captureClient && <ChatCaptureRecovery key={captureKey} client={captureClient} people={people} ready={peopleLoad === 'ready'} onContinue={capture => { const original = people.find(person => person.serverId === capture.owner.personId); if (original) setRoute({ s: 'person', id: original.id, captureOperationId: capture.operationId, captureRequestId: captureClient.operationId(), landed: true, from: { s: 'home' } }) }} />}
            {(user || localHome) && navKey && !iris && <BottomNav active={navKey} dark={navKey === 'atlas' && night}
              onGo={(s) => { if (localHome && s !== 'home') needsConnection(); else setRoute({ s }) }} />}
            </div>
            {letterPerson && <div inert={!!permissions.sheet} className="absolute inset-0 z-[90]">
              <LetterComposer key={draftOwner + '.' + letterPerson.id} person={letterPerson} draftOwner={draftOwner}
                serviceAccount={serviceMode} service={letterStore.service} onClose={closeLetter}
                onSent={letter => updatePerson(letterPerson.id, { letters: [letter, ...(letterPerson.letters ?? [])] })} />
            </div>}
            {user && switchingAccount && (embedded
              ? <AuthFlow intro={false} embedded={embedded!} method={authEntry?.method} onMethodChange={method=>{authEntry?.setMethod(method);authEntry?.setMessage('')}} message={authEntry?.message} onCancel={() => { void cancelHostedSwitch() }} />
              : <AuthFlow intro={false} onDone={finishLogin} onCancel={cancelAccountSwitch} />)}
            {user && !switchingAccount && updatesOpen && <ProductUpdates onClose={() => setUpdatesOpen(false)} onRecommendation={openRecommendedFeature} />}
            {user && !switchingAccount && route.s === 'home' && !overlayOpen && rewardNotice && !checkout && !gift && !giftHub && !invites && !systemInbox && <button className="absolute bottom-[96px] left-5 right-5 z-[91] rounded-2xl bg-paper px-4 py-3 text-sm text-ink shadow-lg" onClick={() => { setRewardRetry(value => value + 1); openSystemInbox() }}>{rewardNotice}</button>}
            {user && !switchingAccount && deliveryError && !checkout && <button className="absolute bottom-[96px] left-5 right-5 z-[115] rounded-2xl bg-paper px-4 py-3 text-sm text-ink shadow-lg" onClick={() => { setDeliveryError(false); setDeliveryRetry(value => value + 1) }}>{isZh(lang) ? '回礼暂未保存，点这里重试' : 'The return gift was not saved. Tap to retry.'}</button>}
            <Suspense fallback={<div className="absolute inset-0 z-[100] flex items-center justify-center bg-canvas text-ink-soft">正在打开…</div>}>
              <div hidden={hasGiftReturn(route)} inert={!!checkout}>
                {user && giftHub && <AssetWallet owner={draftOwner} onClose={closeWallet} onPurchase={freePlay ? undefined : () => openCheckout('purchase')} onOrders={() => openCheckout('orders')} />}
              </div>
              {user && systemInbox && <SystemInbox key={JSON.stringify([draftOwner, serviceSessionId])} owner={draftOwner} restore={inboxReturn.id} onClose={() => { inboxReturn.id = undefined; setSystemInbox(false) }} onAssets={() => { openGiftHub(); setWalletReturnSystem(true) }} onNavigate={giftService ? navigateGiftNotification : undefined} reminders={personReminders} onReminder={notice=>{const person=people.find(p=>p.serverId===notice.personId);if(person){setSystemInbox(false);openProfile(person.id)}}}/>}
              {user && invites && <Suspense fallback={<ContextLoading label={playRelease ? isZh(lang) ? '邀请与奖励' : 'Invitations & rewards' : isZh(lang) ? '邀请朋友' : 'Invite friends'} onClose={closeInvites} />}><InviteFriends key={JSON.stringify([draftOwner,serviceSessionId])} owner={draftOwner} onPreviewProgressSynced={clearSyncedMemoryReward} retryMemoryReward={!serviceMode && pendingMemoryRewardOwner === draftOwner ? registerMemoryReward : undefined} nickname={user.nick} onClose={closeInvites} presentation="sheet" serviceContext={giftContext}
                onUseReward={gift ? closeInvites : openGiftHub}
                rewardActionLabel={gift ? (isZh(lang) ? '返回继续赠礼' : 'Continue choosing a gift') : undefined} /></Suspense>}
              <div hidden={mySpaceOpen || invites || !!incomingGiftId} inert={!!incomingGiftId || invites || !!checkout}>
              {user && gift && giftPerson && <Suspense fallback={<ContextLoading label={isZh(lang) ? '送礼物' : 'Send a gift'} onClose={closeGift} />}>
              <GiftExperience key={`${gift.session ?? 'resumed'}:${giftPerson.localId}:${gift.options.goalId || ''}:${gift.options.receiptId || ''}`} owner={draftOwner} serviceContext={giftContext} onServiceAdopted={()=>{if(giftPerson.serverId)void memoryService?.refresh([giftPerson.serverId])}}
                target={{ id: giftPerson.id, identity: serviceMode ? giftPerson.serverId : giftPerson.localId, name: giftPerson.name, world: giftPerson.world, audience: serviceMode ? 'person' : inferAudience(giftPerson) }}
                initialTab={gift.options.tab} initialGoal={gift.options.goalId} initialReceipt={gift.options.receiptId} initialGift={gift.options.giftId} initialSource={gift.options.source}
                initialPresentation={gift.options.presentation} onQuickSent={finishQuickGift}
                onReceipt={receipt => {
                  giftReturnReceived.current = null
                  if (giftService && !needsCurrentSelfHarmSupport(receipt.note)) setGiftWish({ owner: draftOwner, receipt })
                }}
                large={large} onClose={closeGift} onInvite={playRelease ? undefined : openInvites} onPurchase={freePlay ? undefined : () => openCheckout('purchase')} onVisitSpace={visitGiftSpace} onBackToChat={backToGiftChat} onReceived={showReceivedGift}
                onAdopt={adoptSharedMemory} adopted={giftPerson.memories.flatMap(memory => memory.source?.kind === 'shared' ? [`${memory.source.goalId}:${memory.source.seat}`] : [])} /></Suspense>}
              </div>
              {user && mySpaceOpen && <div className="absolute inset-0 z-[106] bg-canvas" role="dialog" aria-modal="true" inert={!!incomingGiftId} aria-label={isZh(lang) ? '我的空间' : 'My space'}>
                <Moments user={user} people={people} posts={visiblePosts} {...spaceProps} filter="me" giftOwner={draftOwner} onReceivedGift={showReceivedGift}
                  onBack={closeMySpace} onPost={addPost} onRemove={removePost} readPhoto={serviceMode ? socialService?.readPhoto : undefined} onLike={toggleLike} onComment={addComment} onProfile={openProfile} onWorld={openWorld}/>
              </div>}
              {user && incomingGiftId && <Suspense fallback={<ContextLoading label={isZh(lang) ? '收到的礼物' : 'Received gift'} onClose={closeReceivedGift} />}><ReceivedGiftDetail key={incomingGiftId} owner={draftOwner} id={incomingGiftId}
                onClose={closeReceivedGift} onVisitSpace={visitMyGiftSpace}
                onReturnGift={incomingPerson ? () => { const returnId = incomingGiftId; setIncomingGiftId(null); setMySpaceOpen(false); setMySpaceReturnGiftId(null); openGift(incomingPerson.id, { presentation: 'compact' }, returnId) } : undefined}/></Suspense>}
              {user && checkout && <Suspense fallback={<ContextLoading label={checkout === 'orders' ? isZh(lang) ? '订单记录' : 'Order history' : isZh(lang) ? serviceMode ? '购买邮资' : '购买演示' : serviceMode ? 'Buy postage' : 'Purchase preview'} onClose={closeCheckout} />}>
                {serviceMode && !giftContext ? <ContextLoading label={isZh(lang) ? '订单记录' : 'Order history'} onClose={closeCheckout} /> : <CheckoutPreview owner={draftOwner} initialView={checkout} onClose={closeCheckout} serviceContext={giftContext} onChanged={() => void giftService?.refreshAfterPayment()} onUnavailable={() => unavailable('购买')} />}
              </Suspense>}
            </Suspense>
            {!user && embedded && guestWorlds && <GuestWorlds onBack={() => setGuestWorlds(false)} onSignIn={() => { setIntro(false); setGuestWorlds(false) }} />}
            {!user && embedded && <GuestJourney open={guestJourney} onClose={() => setGuestJourney(false)} onSignIn={() => { setIntro(false); setGuestJourney(false) }} />}
            {verified && guestOffer && <GuestTransferOffer accountId={verified.account.id} accountLabel={verified.account.displayName}
              onClose={() => setGuestOffer(false)} onReview={() => { setGuestOffer(false); setGuestTransfer(true) }} />}
            {verified && guestTransfer && memoryService && <GuestTransfer canSeek={canSeek} accountId={verified.account.id} accountLabel={user?.nick ?? verified.account.displayName}
              people={people} service={memoryService} onClose={() => setGuestTransfer(false)} onSeek={seed => {
                if (!canSeek) { unavailable('寻找 TA'); return }
                setGuestTransfer(false)
                setRoute({ s: 'seek', name: seed.name, clue: seed.story, guestId: seed.guestId, from: route })
              }} />}
            {deletionOverlay}
          </div>

          {sentReceipt && quickPerson && !overlayOpen && !serviceNotice && !memoryStore.notice && !socialStore.notice &&
            <Toast key={sentReceipt.id} dark={night}
              mark={sentReceipt.status !== 'delivery_failed' && <WingMark className="h-6 w-6 shrink-0"/>}
              text={sentReceipt.status === 'delivery_failed'
              ? isZh(lang) ? '投递未完成' : 'Delivery failed'
              : hasArrived(sentReceipt) ? isZh(lang) ? '礼物已抵达' : 'Gift delivered'
              : isZh(lang) ? '礼物已寄出，正在投递' : 'Gift sent and in transit'}
              action={{ label: isZh(lang) ? '查看回执' : 'View receipt',
                onClick: () => openGift(quickPerson.id, { tab: 'receipts', receiptId: sentReceipt.id }) }} />}
          <GiftWishGlow owner={draftOwner} receipt={giftWish?.owner === draftOwner ? giftWish.receipt : undefined} calm={calm} />
          {!native && route.s !== 'world' && <div data-preview-home-indicator className="absolute bottom-1.5 inset-x-0 z-[120] flex justify-center pointer-events-none">
            <div className={`h-1 w-32 rounded-full transition-colors duration-500 ${barTone === 'light' ? 'bg-pearl/45' : 'bg-ink/25'}`} />
          </div>}
          {permissions.sheet}
          {commentSupport && <SafetySupport lang={lang} onClose={() => setCommentSupport(false)} />}
          {!permissions.sheet && (serviceNotice || memoryStore.notice || socialStore.notice) && <div className="pointer-events-none absolute inset-0 z-[150]"><Toast key={!serviceNotice && !memoryStore.notice ? socialStore.noticeId : undefined} text={serviceNotice ?? memoryStore.notice ?? socialStore.notice!} dark={night} action={!serviceNotice && !memoryStore.notice ? socialStore.noticeAction : undefined} /></div>}
          </ContentReports>
          </MemoryBookmarks>
          </SessionDrafts>
          </Governance>
          </PlayBilling>
        </div>
      </div>
      </NightCtx.Provider>
    </ToneCtx.Provider>
    </GiftServiceContext.Provider>
    </FeatureRequestContext.Provider>
  )
}
