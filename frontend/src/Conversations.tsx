import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Bell, Eye, EyeSlash, Gift, MagnifyingGlass, PencilSimpleLine, Planet, Sparkle, Ticket, UserPlus, WifiSlash } from '@phosphor-icons/react'
import { conversationDate, conversationRows, serviceConversationRows, type ConversationRow } from './conversationList'
import { hasConversationDraft } from './conversationHistory'
import { atlasPlanets } from './atlas/AtlasCarousel'
import { useConversationSearch, type ConversationAnchor, type SearchSession } from './serviceConversationSearch'
import { useUnreadLetterReply, type ConversationSummary } from './serviceConversations'
import { readConversationWorlds, type WorldCard } from './servicePeople'
import { useHomeGiftActivity } from './gifts/GiftActivity'
import { Lens } from './fx'
import { useFeatureRequest } from './auth/FeatureConsent'
import { WORLD_IDS, isZh, useI18n, type WorldId } from './i18n'
import type { Chats, Person } from './model'
import { I, NightCtx, haptic, useStatusTone } from './ui'
import { useNativeBack } from './mobile/back'
import { ContextSheet } from './mobile/ContextSheet'
import type { HomeSnapshot, HomeRow } from './mobile/offlineHome'
import { OfflineTranscript } from './mobile/OfflineTranscript'
import { HomeCampaign } from './operations/HomeCampaign'
import { StandingNotice } from './Governance'
import './conversations.css'

export type HomeRecommendation = 'atlas' | 'invite'

const recommendations = {
  atlas: {
    Icon: Planet,
    zh: { category: '新功能', title: '星图可以搜记忆了', action: '去体验' },
    en: { category: 'New feature', title: 'Search memories in Discover', action: 'Try it' },
  },
  invite: {
    Icon: Ticket,
    zh: { category: '邀请有礼', title: '邀请朋友，双方得赠礼券', action: '去邀请' },
    en: { category: 'Invite & earn', title: 'A voucher for you both', action: 'Invite' },
  },
}

// The route object lives only for the current navigation stack. Do not persist
// names, searches or coordinates to device storage when leaving a conversation.
const homePositions = new WeakMap<object, { owner: string; top: number; memories: boolean }>()

type HomeProps = {
  suggestion?: (recent: Person) => React.ReactNode
  cached?: HomeSnapshot
  local?: { detail?: HomeRow; select: (row?: HomeRow) => void; slow: boolean }
  returnKey?: object
  people: Person[]
  chats: Chats
  serviceAccount?: boolean
  conversationSummaries?: ConversationSummary[]
  pendingPreviews?: readonly HomeRow[]
  conversationWorlds?: WorldCard[]
  searchSession?: SearchSession & { emptyChecks?: Map<string, number>; updates?: import('./conversationEvents').ChatEvents; localExpiresAt?: number }
  peopleLoad?: 'loading' | 'ready' | 'error'
  peopleIncomplete?: boolean
  onRetryPeople?: () => void
  connection?: 'offline' | 'stale' | 'retrying' | 'connecting' | 'permission' | 'restricted' | 'reauth' | 'limited' | 'unavailable'
  onRetrySummaries?: () => void
  canSeek?: boolean
  giftOwner: string
  query: string
  onSearchMemories?: (query: string) => void
  onQuery: (value: string) => void
  onOpen: (id: number, messageId?: number, anchor?: ConversationAnchor) => void
  onPrepareConversation?: () => void
  onGather: (world: WorldId, messageId?: number, anchor?: ConversationAnchor, worldId?: string) => void
  onSeek: () => void
  onVisit?: (world: WorldId, personId?: number) => void
  onLetter: (id: number) => void
  onReadLetterReply?: (personId: number, letterId: string) => void
  onGuestTransfer?: () => void
  onGiftActivity: (personId: number, goalId?: string, receiptId?: string) => void
  onGifts?: () => void
  onInvite?: () => void
  onSystem?: () => void
  systemCount?: number
  systemPreview?: string
  invitePromotion?: { unread: boolean; onRead: () => void }
  onUpdates?: () => void
}

function SearchField({ value, onChange, label, placeholder, clear, autoFocus = false }: {
  value: string; onChange: (value: string) => void; label: string; placeholder?: string; clear: string; autoFocus?: boolean
}) {
  const field = useRef<HTMLInputElement>(null)
  return <div className="meet-search">
    <MagnifyingGlass size={19} weight="regular" aria-hidden />
    <input type="search" ref={field} autoFocus={autoFocus} value={value} aria-label={label} enterKeyHint="search"
      placeholder={placeholder ?? label} onChange={e => onChange(e.currentTarget.value)} onKeyDown={event => {
        if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.keyCode !== 229) event.currentTarget.blur()
      }} />
    {value && <button className="meet-clear" aria-label={clear} onClick={() => { onChange(''); field.current?.focus() }}>
      <I.X />
    </button>}
  </div>
}

type Choice = 'message' | 'letter' | 'gather' | 'gift'

function matchText(text: string, query: string) {
  const needle = query.trim()
  if (!needle) return text
  const start = text.toLocaleLowerCase().indexOf(needle.toLocaleLowerCase())
  if (start < 0) return text
  const end = start + needle.length
  return <>{text.slice(0, start)}<mark>{text.slice(start, end)}</mark>{text.slice(end)}</>
}

function HomeGiftActivity({ giftOwner, people, chats, searching, onGiftActivity }: Pick<HomeProps, 'giftOwner' | 'people' | 'chats' | 'onGiftActivity'> & { searching: boolean }) {
  const activity = useHomeGiftActivity(giftOwner, people)
  if (searching || !activity) return null
  if (activity.receiptId && chats[String(activity.personId)]?.some(
    message => message.kind === 'gift' && message.direction === 'sent' && message.giftId === activity.receiptId,
  )) return null
  return <button className="meet-activity" onClick={() => onGiftActivity(activity.personId, activity.goalId, activity.receiptId)}>
    <Gift className="meet-activity-icon" aria-hidden /><span>{activity.detail}</span><I.Chevron className="meet-chevron" />
  </button>
}

function conversationKey(row: ConversationRow) {
  if (row.person?.serverId) return row.person.serverId
  return row.worldId ? 'g:' + row.worldId : row.key
}

// Only the order is held. Read content, permissions and membership from the
// latest response, even while the user's finger is down.
function useConversationPress(incoming: ConversationRow[]) {
  const [held, setHeld] = useState<Map<string, number>>()
  const rows = useMemo(() => {
    if (!held) return incoming
    const position = (row: ConversationRow) => held.get(conversationKey(row)) ?? held.size
    return [...incoming].sort((a, b) => position(a) - position(b))
  }, [incoming, held])

  function press(event: React.PointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary || event.button !== 0) return
    const { currentTarget: button, pointerId } = event
    const order = new Map(rows.map((row, index) => [conversationKey(row), index]))
    if (order.size) setHeld(order)

    // A removal or a session handoff can unmount the pressed button before
    // WebView dispatches the click. Do not activate its replacement.
    const controller = new AbortController()
    const options = { capture: true, signal: controller.signal }
    const finish = () => {
      controller.abort()
      window.clearTimeout(timeout)
      if (order.size) setHeld(current => current === order ? undefined : current)
    }
    let timeout = window.setTimeout(finish, 15000)
    window.addEventListener('pointerdown', e => { if (e.isPrimary) finish() }, options)
    window.addEventListener('blur', finish, { signal: controller.signal })
    window.addEventListener('pointercancel', e => { if (e.pointerId === pointerId) finish() }, options)
    window.addEventListener('pointerup', e => {
      if (e.pointerId !== pointerId) return
      window.clearTimeout(timeout)
      timeout = window.setTimeout(finish, 500)
    }, options)
    window.addEventListener('click', e => {
      if (!e.detail) return // Keyboard and assistive activation have no pointer target.
      if (!(e.target instanceof Node) || !button.contains(e.target)) {
        e.preventDefault()
        e.stopPropagation()
      }
      finish()
    }, options)
  }
  return { rows, press }
}

export function Home({ cached, local, returnKey, people, chats, serviceAccount = false, conversationSummaries = [], pendingPreviews, conversationWorlds = [], searchSession, peopleLoad = 'ready', peopleIncomplete = false, onRetryPeople, connection, onRetrySummaries, canSeek, giftOwner, query, onQuery, onSearchMemories, onOpen, onGather, onPrepareConversation, onLetter, onReadLetterReply, onGuestTransfer, onSeek, onVisit, onGiftActivity, onInvite, onSystem, systemCount = 0, systemPreview: serviceSystemPreview, invitePromotion, onUpdates, suggestion }: HomeProps) {
  const { t, lang } = useI18n()
  const zh = isZh(lang)
  const night = useContext(NightCtx)
  const invitation = invitePromotion
  const hasConversationHistory = conversationSummaries.some(row => row.conversationId && row.lastActivityAt)
  useEffect(() => {
    if (!hasConversationHistory || !onPrepareConversation || typeof window.requestIdleCallback !== 'function') return
    const idle = window.requestIdleCallback(onPrepareConversation)
    return () => window.cancelIdleCallback(idle)
  }, [hasConversationHistory, onPrepareConversation])
  useStatusTone(night ? 'light' : 'dark')
  const [hidePreviews, setHidePreviews] = useState(() => {
    try { return localStorage.getItem('xijie.home.hide-previews') === '1' } catch { return false }
  })
  const togglePreviews = () => {
    const next = !hidePreviews
    setHidePreviews(next)
    try { localStorage.setItem('xijie.home.hide-previews', next ? '1' : '0') } catch { /* Still applies while open. */ }
  }
  const [searchMode, setSearchMode] = useState<'closed' | 'open' | 'restored'>(() => query.trim() ? 'restored' : 'closed')
  const [actions, setActions] = useState(false)
  const [offlineDetail, setOfflineDetail] = useState<HomeRow>()
  const detail = local ? local.detail : offlineDetail
  const setDetail = local?.select ?? setOfflineDetail
  const owner = cached ?? (connection === 'offline' && searchSession?.localExpiresAt
    ? { ...searchSession, expiresAt: searchSession.localExpiresAt } : undefined)
  useEffect(() => {
    const close = () => setDetail(undefined)
    if (!owner) close()
    window.addEventListener('xijie:offline-home-cleared', close)
    return () => window.removeEventListener('xijie:offline-home-cleared', close)
  }, [owner?.accountId, owner?.sessionId, setDetail])
  const [choice, setChoice] = useState<Choice | null>(null)
  const [recipientQuery, setRecipientQuery] = useState('')
  const actionGroup = useRef<HTMLDivElement>(null)
  const nativeBackRoot = useRef<HTMLElement>(null)
  const homeList = useRef<HTMLDivElement>(null)
  const pendingTop = useRef<number | undefined>(undefined)
  const memoriesLink = useRef<HTMLButtonElement>(null)
  const leavingForMemories = useRef(false)
  const pendingMemoriesFocus = useRef(false)
  const opener = useRef<HTMLButtonElement>(null)
  const searchOpener = useRef<HTMLButtonElement>(null)
  const choiceFrame = useRef(0)
  const choosing = useRef(false)
  const requestFeature = useFeatureRequest(searchSession?.sessionId)
  const canReadHistory = !['offline', 'permission', 'restricted', 'reauth', 'limited', 'unavailable'].includes(connection ?? '')
  const search = useConversationSearch(canReadHistory ? searchSession : undefined, query, zh ? 'zh-CN' : 'en')
  const [searchWorlds, setSearchWorlds] = useState<{ key: string; worlds: WorldCard[]; failed?: boolean }>({ key: '', worlds: [] })
  const [worldRetry, setWorldRetry] = useState(0)
  const worldKey = JSON.stringify([searchSession?.accountId, searchSession?.sessionId, query, search.hits.filter(hit => hit.conversationKind === 'gather').map(hit => hit.worldId)])
  const missingWorlds = search.hits.flatMap(hit => hit.conversationKind === 'gather' && hit.worldId && !conversationWorlds.some(world => world.id === hit.worldId) ? [hit.worldId] : [])
  useEffect(() => {
    if (!searchSession || !missingWorlds.length) return
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12000)])
    void readConversationWorlds(searchSession.sessionId, signal, missingWorlds).then(worlds => {
      if (!controller.signal.aborted) setSearchWorlds({ key: worldKey, worlds })
    }).catch(() => { if (!controller.signal.aborted) setSearchWorlds({ key: worldKey, worlds: [], failed: true }) })
    return () => controller.abort()
  }, [worldKey, missingWorlds.join(','), worldRetry])
  const worldError = !!missingWorlds.length && searchWorlds.key === worldKey && searchWorlds.failed
  const worldsReady = !missingWorlds.length || searchWorlds.key === worldKey && !searchWorlds.failed
  const worlds = searchWorlds.key === worldKey ? [...conversationWorlds, ...searchWorlds.worlds.filter(world => !conversationWorlds.some(value => value.id === world.id))] : conversationWorlds
  const incoming = useMemo(() => serviceAccount
    ? serviceConversationRows(people, chats, query, search.hits, t, lang, conversationSummaries, worlds, pendingPreviews)
    : conversationRows(people, chats, query, t, lang), [serviceAccount, people, chats, query, search.hits, t, lang, conversationSummaries, worlds, pendingPreviews])
  const { rows, press } = useConversationPress(incoming)
  const circles = WORLD_IDS.filter(world => people.filter(p => p.world === world).length > 1)
  const searchOpen = searchMode !== 'closed'
  const searching = Boolean(query.trim())
  const recent = !cached && !searchOpen && !searching && !hidePreviews && peopleLoad === 'ready' && !connection
    ? rows.find(row => row.person)?.person : undefined
  const firstWorld = !serviceAccount || conversationWorlds.some(w => w.code === 'tide' && w.enabled)
    ? 'tide' : conversationWorlds.find(w => w.enabled)?.code
  const drafts = useMemo(() => {
    const ids = new Set<number>()
    if (!hidePreviews && !searchOpen) for (const p of people) {
      const thread = serviceAccount ? p.serverId : p.id
      if (thread !== undefined && hasConversationDraft(giftOwner, thread, serviceAccount)) ids.add(p.id)
    }
    return ids
  }, [people, giftOwner, serviceAccount, hidePreviews, searchOpen])
  const unreadLetter = useUnreadLetterReply(canReadHistory && serviceAccount && onReadLetterReply && peopleLoad === 'ready' && people.length ? searchSession?.sessionId : undefined, searchSession?.onUnauthorized, searchSession?.emptyChecks, searchSession?.updates)
  const letterWriter = unreadLetter ? people.find(person => person.serverId === unreadLetter.personId) : undefined
  const searchReady = !serviceAccount || !searching || canReadHistory && search.status === 'ready' && worldsReady
  const needsStorage = connection === 'permission' || ['STORAGE_PERMISSION_REQUIRED', 'FORBIDDEN', 'STORY_PERMISSION_REQUIRED'].includes(search.error ?? '')
  // Background reads should not move a chat out from under a tap. Keep the
  // full row for offline context, failures or a decision the user needs to make.
  const syncing = connection === 'connecting' || connection === 'retrying'
  const connectionNotice = needsStorage || (connection && !syncing && (!searching || !canReadHistory))
  const reviewStorage = () => { void requestFeature('storyAccess', 'review') }
  const titleFor = (row: HomeRow) => row.group ? t('gather.title', { world: t('world.' + row.world) }) : row.name
  const previewFor = (row: HomeRow) => row.preview
    ? (row.self ? (zh ? '我：' : 'You: ') : '') + row.preview : t('world.' + row.world)
  const localRows = cached?.rows.filter(row => !searching ||
    [titleFor(row), t('world.' + row.world), hidePreviews ? '' : row.preview].some(text =>
      text.toLocaleLowerCase(lang).includes(query.trim().toLocaleLowerCase(lang))))
  const systemTitle = zh ? '系统通知' : 'System notices'
  const systemPreview = serviceSystemPreview ?? (serviceAccount
    ? (zh ? '查看通知' : 'View notices')
    : (zh ? '基础赠礼券已到账' : 'A standard gift voucher was added'))
  const showSystem = Boolean(onSystem && systemCount > 0 && [systemTitle, systemPreview].some(value => value.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())))
  const rowCount = localRows?.length ?? rows.length + Number(showSystem)
  const write = zh ? '写消息' : 'Write a message'
  const clear = zh ? '清除搜索' : 'Clear search'
  const searchLabel = zh ? '搜索人物或消息' : 'Search people or messages'
  const searchFieldLabel = zh ? '搜索名字、关系、世界或消息' : 'Search names, relationships, worlds or messages'
  const moreLabel = zh ? '新建与更多操作' : 'New and more actions'
  const moreWithInvite = zh ? '新建与更多操作，有邀请奖励' : 'New and more actions, invitation rewards available'

  useEffect(() => {
    if (!actions) return
    function dismiss(event: PointerEvent) {
      if (!actionGroup.current?.contains(event.target as Node)) setActions(false)
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [actions])
  useEffect(() => () => cancelAnimationFrame(choiceFrame.current), [])
  useLayoutEffect(() => {
    const list = homeList.current
    if (!list) return
    const saved = returnKey && homePositions.get(returnKey)
    pendingTop.current = saved?.owner === giftOwner && saved.top > 0 ? saved.top : undefined
    pendingMemoriesFocus.current = saved?.owner === giftOwner && saved.memories
    leavingForMemories.current = false
    if (!pendingTop.current) list.scrollTop = 0
    return () => {
      if (returnKey) homePositions.set(returnKey, { owner: giftOwner, top: pendingTop.current ?? list.scrollTop, memories: leavingForMemories.current })
    }
  }, [returnKey, query, giftOwner])
  useLayoutEffect(() => {
    const list = homeList.current
    if (!list) return
    if (pendingMemoriesFocus.current && memoriesLink.current) {
      pendingMemoriesFocus.current = false
      if (pendingTop.current) list.scrollTop = pendingTop.current
      memoriesLink.current.focus({ preventScroll: true })
    }
    if (searchReady && peopleLoad !== 'loading') {
      if (pendingTop.current) list.scrollTop = pendingTop.current
      pendingTop.current = undefined
      // New remote hits may have arrived above the previously focused row.
      if (memoriesLink.current && document.activeElement === memoriesLink.current) {
        memoriesLink.current.scrollIntoView({ block: 'nearest' })
      }
    }
  }, [returnKey, query, giftOwner, searchReady, peopleLoad])

  function closeSearch() {
    setSearchMode('closed')
    if (query) onQuery('')
    requestAnimationFrame(() => searchOpener.current?.focus({ preventScroll: true }))
  }
  function choose(mode: Choice) {
    setRecipientQuery('')
    setActions(false)
    setChoice(mode)
  }
  function finishChoice(next?: () => void) {
    if (choosing.current) return
    choosing.current = true
    setChoice(null)
    choiceFrame.current = requestAnimationFrame(() => {
      choosing.current = false
      if (!nativeBackRoot.current?.isConnected || nativeBackRoot.current.closest('[hidden], [inert]')) return
      opener.current?.focus({ preventScroll: true })
      next?.()
    })
  }

  useNativeBack(() => {
    if (actions) {
      setActions(false)
      requestAnimationFrame(() => opener.current?.focus({ preventScroll: true }))
    } else if (searchOpen) closeSearch()
    else return false
    return true
  }, actions || searchOpen, 10, nativeBackRoot)

  let picker: React.ReactNode = null
  if (choice) {
    const needle = recipientQuery.trim().toLocaleLowerCase()
    const matches = (...terms: (string | undefined)[]) => terms.some(term => term?.toLocaleLowerCase().includes(needle))
    const recipients = choice === 'gather' ? [] : people.filter(p => matches(p.name, p.realName, p.relation, t(`world.${p.world}`)))
    const gatherings = choice === 'message' || choice === 'gather' ? circles.filter(w => matches(t('gather.title', { world: t(`world.${w}`) }))) : []
    const selectPerson = choice === 'gift' ? onGiftActivity : choice === 'letter' ? onLetter : onOpen
    const title = { message: write, letter: t('home.pick'), gather: t('home.pickWorld'), gift: zh ? '选择收件人' : 'Choose a recipient' }[choice]
    picker = <ContextSheet label={title} onClose={() => finishChoice()} className="meet-picker-sheet">
    <section className="meet-page meet-picker">
      <div className="meet-picker-head">
        <button className="meet-back glass-light" data-context-close onClick={() => finishChoice()} aria-label={t('common.back')}><I.Back /></button>
        <h1>{title}</h1>
      </div>
      <SearchField value={recipientQuery} onChange={setRecipientQuery} clear={clear}
        label={choice === 'gather' ? (zh ? '搜索世界' : 'Search worlds') : (zh ? '搜索名字、关系或世界' : 'Search names, relationships or worlds')} />
      <div className="meet-list scroll-quiet">
        {recipients.length > 0 && <h2 className="meet-label">{zh ? '联系人' : 'Contacts'}</h2>}
        {recipients.map(p => <button key={p.id} className="meet-row" onClick={() => finishChoice(() => selectPerson(p.id))}>
          <Lens world={p.world} name={p.name} avatar={p.avatar} size={46} />
          <span className="meet-copy"><b>{p.name}</b><small>{[p.relation, t(`world.${p.world}`)].filter(Boolean).join(' · ')}</small></span>
          <I.Chevron className="meet-chevron" />
        </button>)}
        {gatherings.length > 0 && <h2 className="meet-label">{t('home.menu.gather')}</h2>}
        {gatherings.map(world => <button key={world} className="meet-row" onClick={() => finishChoice(() => onGather(world))}>
          <span className="meet-circle"><I.Gather /></span>
          <span className="meet-copy"><b>{t(`world.${world}`)}</b></span><I.Chevron className="meet-chevron" />
        </button>)}
        {choice === 'gift' && !people.length ? <div className="meet-empty">
          <h2>{zh ? '还没有收件人' : 'No recipients yet'}</h2>
          <p>{zh ? '先找到想送礼的人，再回来挑选。' : 'Find someone first, then choose their gift.'}</p>
          <button className="meet-cta btn-dark" onClick={() => finishChoice(onSeek)}>{t('home.menu.seek')}<I.Chevron /></button>
        </div> : !recipients.length && !gatherings.length && <p className="meet-hint" role="status">{zh ? '没有找到匹配的结果。' : 'No matching results.'}</p>}
      </div>
    </section>
    </ContextSheet>
  }

  return <><section ref={nativeBackRoot} className="meet-page" inert={!!choice || !!detail} onKeyDown={event => {
    if (searchOpen && event.key === 'Escape' && !event.nativeEvent.isComposing && event.keyCode !== 229) {
      event.preventDefault()
      closeSearch()
    }
  }}>
    <header className="meet-hero">
      <div className="meet-wash" aria-hidden="true" />
      {searchOpen ? <div className="meet-search-bar" role="search" aria-label={searchLabel}>
        <SearchField value={query} onChange={onQuery} clear={clear} autoFocus={searchMode === 'open'}
          placeholder={searchLabel}
          label={searchFieldLabel} />
        <button className="meet-search-cancel" autoFocus={searchMode === 'restored'} onClick={closeSearch}>{t('common.cancel')}</button>
      </div> : <div className="meet-heading">
        <div className="meet-title flex items-center gap-x-2">
          <h1>{t('nav.meet')}</h1>
          {syncing && !needsStorage && <span role="status" className="@container min-w-0 flex-1 text-xs text-ink-soft">
            <span className="sr-only @min-[7.5em]:not-sr-only">
              {connection === 'connecting' ? (zh ? '正在连接…' : 'Connecting…') : (zh ? '同步中…' : 'Syncing…')}
            </span>
            <span aria-hidden="true" className="@min-[7.5em]:hidden">…</span>
          </span>}
        </div>
        <div className="meet-tools">
        <button type="button" className="meet-search-toggle" onClick={togglePreviews} aria-pressed={hidePreviews}
          aria-label={hidePreviews ? (zh ? '显示消息摘要' : 'Show message previews') : (zh ? '隐藏消息摘要' : 'Hide message previews')} title={hidePreviews ? (zh ? '显示消息摘要' : 'Show message previews') : (zh ? '隐藏消息摘要' : 'Hide message previews')}>
          {hidePreviews ? <EyeSlash size={22} aria-hidden /> : <Eye size={22} aria-hidden />}
        </button>
        <button ref={searchOpener} className="meet-search-toggle" aria-label={searchLabel} onClick={() => {
          setActions(false)
          setSearchMode('open')
        }}><MagnifyingGlass size={22} weight="regular" aria-hidden /></button>
        <div className="meet-actions" ref={actionGroup}
          onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setActions(false) }}
          onKeyDown={e => { if (actions && e.key === 'Escape') { setActions(false); opener.current?.focus() } }}>
          <button ref={opener} className="meet-add" aria-expanded={actions} aria-controls={actions ? 'meet-actions' : undefined}
            aria-label={invitation?.unread ? moreWithInvite : moreLabel} onClick={() => {
              if (local || cached) { onSeek(); return }
              if (!actions && invitation?.unread) invitation.onRead()
              haptic(6); setActions(!actions)
            }}><I.Plus />{invitation?.unread && <span className="meet-invite-dot" aria-hidden />}</button>
          {actions && <div id="meet-actions" className="meet-menu pop-in">
            {!!people.length && <button onClick={() => choose('message')}><I.Meet />{write}</button>}
            {!!people.length && <button onClick={() => choose('letter')}><I.Mail />{t('home.menu.letter')}</button>}
            {!!circles.length && <button onClick={() => choose('gather')}><I.Gather />{t('home.menu.gather')}</button>}
            <button onClick={() => { setActions(false); onSeek() }}><I.Beacon />{t('home.menu.seek')}</button>
            <button onClick={() => choose('gift')}><Gift aria-hidden />{zh ? '送礼物' : 'Send a gift'}</button>
            {onInvite && <button onClick={() => {
              setActions(false)
              opener.current?.focus({ preventScroll: true })
              haptic(6); onInvite()
            }}><UserPlus aria-hidden />{invitation ? (zh ? '邀请朋友' : 'Invite friends') : (zh ? '邀友领券' : 'Invite & earn')}
              {invitation && <span className="meet-invite-tag">{zh ? '有礼' : 'Rewards'}</span>}</button>}
            {onUpdates && <button aria-haspopup="dialog" onClick={() => {
              setActions(false)
              opener.current?.focus({ preventScroll: true })
              onUpdates()
            }}><Sparkle aria-hidden />{zh ? '产品动态' : 'What’s new'}</button>}
          </div>}
        </div>
        </div>
      </div>}
    </header>
    {connectionNotice &&
      <div className="meet-connection mx-5 mb-2 flex flex-wrap items-center gap-x-3 rounded-2xl bg-paper/75 px-3 text-[13px] leading-5 text-ink-soft">
        {connection === 'offline' && <WifiSlash size={18} className="shrink-0" aria-hidden />}
        <p role="status" className="min-w-[10rem] flex-1 py-2">
          {needsStorage
            ? searching ? (zh ? '正在匹配人物。查看历史消息前，请确认文字保存范围。' : 'Searching names. Review text storage to search messages.')
              : (zh ? '确认文字保存范围后，才能读取对话。' : 'Review private text storage to read conversations.')
            : connection === 'restricted' ? (zh ? '此账号目前无法读取对话。' : 'This account can’t access conversations right now.')
            : connection === 'reauth' ? (zh ? '需要重新核实登录状态。' : 'We need to check your sign-in again.')
            : connection === 'limited' ? (zh ? '服务繁忙，稍后会自动更新。' : 'The service is busy. Chats will refresh automatically.')
            : connection === 'unavailable' ? (zh ? '对话服务暂不可用。' : 'Conversation history is unavailable.')
            : connection === 'offline' ? searching
              ? (zh ? '离线时仅匹配本机可用的内容。' : 'Offline. Searching only what’s available here.')
              : cached?.rows.length ? (zh ? '离线浏览本机内容，联网后自动更新。' : 'Offline. Saved content will update when you reconnect.')
              : (zh ? '离线中，联网后会自动同步。' : 'Offline. Chats will sync when you reconnect.')
            : cached?.rows.length ? (zh ? '正在重新连接，暂时显示本机内容。' : 'Reconnecting. Showing saved content.')
            : (zh ? '暂时连不上，正在自动重试。' : 'Can’t connect yet. Retrying automatically.')}
        </p>
        {needsStorage && <button type="button" className="min-h-12 font-medium text-sky-deep" onClick={reviewStorage}>
          {zh ? '查看说明' : 'Review storage'}
        </button>}
        {!needsStorage && !searching && (connection === 'stale' || connection === 'reauth') && onRetrySummaries &&
          <button type="button" className="min-h-12 font-medium text-sky-deep" onClick={onRetrySummaries}>
            {connection === 'reauth' ? (zh ? '核实账号' : 'Check sign-in') : (zh ? '立即同步' : 'Sync now')}
          </button>}
      </div>}
    <div ref={homeList} className="meet-list meet-home-list scroll-quiet">
      {local && !cached?.rows.length && connection === 'connecting' && !searching && <div className="meet-empty">
        {local.slow && <button type="button" className="min-h-11 px-3 text-sm text-sky-deep" onClick={onRetrySummaries}>
          {zh ? '重试' : 'Try again'}
        </button>}
      </div>}
      {!searching && !local && !cached && <StandingNotice />}
      {searching && (searchReady || (canReadHistory && !needsStorage)) && (!serviceAccount || peopleLoad === 'ready' || people.length > 0) && <div className="meet-count" aria-live="polite" aria-atomic="true">
        <h2>{zh ? '搜索结果' : 'Search results'}</h2>
        <span aria-hidden="true" className="meet-rule" />
        {searchReady ? <span>{String(rowCount).padStart(2, '0')}</span>
          : search.status !== 'error' && !worldError && <span>
            <span aria-hidden="true">…</span><span className="sr-only">{zh ? '正在搜索对话…' : 'Searching conversations…'}</span>
          </span>}
      </div>}
      {!searching && unreadLetter && letterWriter && onReadLetterReply && <button className="meet-row" onClick={() => onReadLetterReply(letterWriter.id, unreadLetter.letterId)}>
        <span className="meet-circle"><I.Mail aria-hidden /></span>
        <span className="meet-copy"><b>{t('home.row.reply')}</b><small>{zh ? `${letterWriter.name} 的来信 · 打开信匣` : `From ${letterWriter.name} · Open letterbox`}</small></span>
        <span className="meet-time">{conversationDate(lang, new Date(unreadLetter.createdAt))}</span>
      </button>}
      {!searching && onGuestTransfer && <button type="button" className="meet-row" onClick={onGuestTransfer}>
        <span className="meet-circle"><I.Keep aria-hidden /></span>
        <span className="meet-copy"><b>{zh ? '找回访客时写的回忆' : 'Bring back your guest memory'}</b>
          <small>{zh ? '先查看，再决定是否保存到这里' : 'Review it before keeping it here'}</small></span>
      </button>}
      {!local && !cached && !searchOpen && !searching && <HomeCampaign zh={zh} />}
      {localRows?.map((row, index) => <button key={row.personId ?? JSON.stringify([index, row.group, row.world, row.name])}
        className="meet-row meet-conversation" onPointerDown={press} onClick={() => setDetail(row)}>
        {row.group ? <span className="meet-circle"><I.Gather /></span> :
          <span className="contents" aria-hidden><Lens world={row.world} avatar="" name={row.name} size={52} dark={night} /></span>}
        <span className="meet-copy"><b>{matchText(titleFor(row), query)}</b>
          {!hidePreviews && <small>{matchText(previewFor(row), query)}</small>}</span>
        {row.at && <span className="meet-time">{conversationDate(lang, new Date(row.at))}</span>}
      </button>)}
      {cached && connection !== 'connecting' && !searching && !cached.rows.length && <div className="meet-empty">
        <p>{zh ? '本机还没有保存对话，联网后会自动加载。' : 'No conversations saved on this device yet. They’ll load when connected.'}</p>
      </div>}
      {rows.map(row => <button key={conversationKey(row)} className="meet-row meet-conversation" data-unread={row.unread || undefined}
        onFocus={onPrepareConversation} onPointerDown={event => { press(event); onPrepareConversation?.() }}
        onPointerEnter={event => { if (event.pointerType === 'mouse') onPrepareConversation?.() }}
        onClick={() => {
          if (owner && row.person?.serverId && !row.anchor) {
            const personId = row.person.serverId
            const summary = conversationSummaries.find(item => item.kind === 'direct' && item.personId === personId)
            setDetail({ name: row.person.name, world: row.world, group: false, preview: summary?.lastMessage?.preview ?? '',
              personId, conversationId: summary?.conversationId ?? undefined })
          } else if (row.person) onOpen(row.person.id, row.messageId, row.anchor)
          else onGather(row.world, row.messageId, row.anchor, row.worldId)
        }}>
        {row.person ? <span className="contents" aria-hidden="true"><Lens world={row.world} avatar={row.person.avatar} name={row.person.name} size={52} dark={night} /></span>
          : <span className="meet-circle"><I.Gather /></span>}
        <span className="meet-copy"><b>{matchText(row.title, query)}</b>
          {hidePreviews ? row.unread && <small>{zh ? '有新回复' : 'New reply'}</small>
            : row.person && drafts.has(row.person.id) ? <small className="meet-has-draft"><PencilSimpleLine size={15} aria-hidden />{zh ? '有草稿' : 'Draft'}{row.unread && (zh ? ' · 有新回复' : ' · New reply')}</small>
            : <small>{matchText(row.preview, query)}</small>}</span>
        {(row.time || row.unread) && <span className="meet-time">{row.time}{row.unread && <span className="meet-unread" aria-label={zh ? '有新回复' : 'Unread reply'} role="img" />}</span>}
      </button>)}
      {showSystem && <button className="meet-row" onClick={() => onSystem?.()}>
        <span className="meet-circle"><Bell weight="duotone" aria-hidden /></span>
        <span className="meet-copy"><b>{matchText(systemTitle, query)}</b>{!hidePreviews && <small>{matchText(systemPreview, query)}</small>}</span>
        <I.Chevron className="meet-chevron" />
      </button>}
      {!serviceAccount && <HomeGiftActivity giftOwner={giftOwner} people={people} chats={chats} searching={searching} onGiftActivity={onGiftActivity} />}
      {recent && suggestion?.(recent)}
      {searching && onSearchMemories && <button ref={memoriesLink} type="button" className="meet-row" onClick={() => {
        leavingForMemories.current = true
        onSearchMemories(query.trim())
      }}>
        <span className="meet-circle"><I.Keep aria-hidden /></span>
        <span className="meet-copy"><b>{zh ? `用「${query.trim()}」搜珍藏` : `Search memories for “${query.trim()}”`}</b></span><I.Chevron className="meet-chevron" />
      </button>}
      {serviceAccount && canReadHistory && !needsStorage && searching && !searchReady && peopleLoad === 'ready' && (search.status === 'error' || worldError) && <div className="meet-empty">
        <p role="status">{search.error === 'INVALID_QUERY' ? (zh ? '搜索词最多 160 个字，请检查后重试。' : 'Use a search phrase of up to 160 characters.')
            : search.error === 'HISTORY_TOO_LARGE' ? (zh ? '历史记录较多，暂时无法完成搜索。' : 'This history is too large to search right now.')
              : search.blocked ? (zh ? '正在匹配人物，暂时无法搜索历史消息。' : 'Searching names. Message history is unavailable.')
              : (zh ? '已匹配人物，正在重试消息搜索。' : 'Names checked. Retrying message search.')
        }</p>
        {((search.status === 'error' && !search.blocked) || worldError) && <button className="meet-empty-link" onClick={() => { if (worldError) { setSearchWorlds({ key: '', worlds: [] }); setWorldRetry(value => value + 1) }; search.retry() }}>{zh ? '重新搜索消息' : 'Search messages again'}</button>}
      </div>}
      {serviceAccount && connection !== 'offline' && peopleLoad === 'loading' && !people.length && <div className="meet-empty">
        <p role="status">{zh ? '正在加载联系人…' : 'Loading contacts…'}</p>
      </div>}
      {serviceAccount && (peopleLoad === 'error' || peopleIncomplete && peopleLoad === 'ready') && connection !== 'offline' && <div className="meet-empty">
        <p role="status">{peopleIncomplete && peopleLoad === 'ready'
          ? (zh ? '有些联系人暂时无法显示。' : 'Some contacts are temporarily unavailable.')
          : (zh ? '暂时无法加载联系人。' : 'Contacts could not be loaded.')}</p>
        {onRetryPeople && <button className="meet-empty-link" onClick={onRetryPeople}>{zh ? '刷新人物' : 'Refresh contacts'}</button>}
      </div>}
      {searchReady && peopleLoad === 'ready' && !peopleIncomplete && searching && rowCount === 0 && <div className="meet-empty">
        <h2 role="status">{zh ? '没有找到匹配的会话' : 'No matching conversations'}</h2>
      </div>}
      {!local && !cached && !connection && peopleLoad === 'ready' && !peopleIncomplete && !searchOpen && !searching && !people.length && <div className="meet-empty meet-arrival">
        <span className="sr-only">{zh ? '还没有联系人' : 'No contacts yet'}</span>
        {firstWorld && onVisit && <button className="meet-horizon" onClick={() => onVisit(firstWorld)} aria-label={t(`world.${firstWorld}`)}>
          <img src={atlasPlanets[night ? 'night' : 'day'][firstWorld]} alt="" data-world={firstWorld} draggable={false} />
        </button>}
        <h2>{zh ? '今天，想见谁？' : 'Who’s on your mind?'}</h2>
        <p>{zh ? '写下一件还记得的小事，和 AI 呈现的 TA 聊聊。' : 'Start with a small memory. Talk with an AI portrayal of someone you remember.'}</p>
        <button className="meet-cta btn-dark" onClick={onSeek}>{t('home.menu.seek')}<I.Chevron /></button>
        {firstWorld && onVisit && <button className="meet-visit" onClick={() => onVisit(firstWorld)}>
          <Planet aria-hidden />{firstWorld === 'tide' ? (zh ? '先去渡口坐坐' : 'Sit by the water first') : (zh ? '先去看看风景' : 'Explore the scenery first')}
        </button>}
      </div>}
    </div>
  </section>
  {owner && detail && <ContextSheet label={titleFor(detail)} onClose={() => setDetail(undefined)}>
    <section className="meet-page meet-picker">
      <div className="meet-picker-head">
        <button className="meet-back glass-light" data-context-close onClick={() => setDetail(undefined)} aria-label={t('common.back')}><I.Back /></button>
        <h1>{titleFor(detail)}</h1>
      </div>
      <OfflineTranscript owner={owner} connecting={connection === 'connecting'} personId={!hidePreviews ? detail.personId : undefined} conversationId={detail.conversationId}>
       <div className="meet-list scroll-quiet px-6">
        {cached && <p className="py-3 text-sm text-ink-soft">{t('world.' + detail.world)} · {zh ? '上次更新' : 'Last updated'} {new Date(cached.savedAt).toLocaleString(lang)}</p>}
        {!hidePreviews && detail.preview && <p className="whitespace-pre-wrap text-ink [overflow-wrap:anywhere]">{previewFor(detail)}</p>}
        <p className="py-4 text-sm text-ink-soft">{connection === 'connecting' && detail.conversationId
          ? (zh ? '正在连接，稍后可查看完整对话。' : 'Connecting to the full conversation…')
          : (zh ? '联网后可查看完整对话并发送消息。' : 'Reconnect to open the full conversation and send messages.')}</p>
       </div>
      </OfflineTranscript>
    </section>
  </ContextSheet>}
  {picker}</>
}

export function ProductUpdates({ onClose, onRecommendation }: { onClose: () => void; onRecommendation: (kind: HomeRecommendation) => void }) {
  const { t, lang } = useI18n()
  const zh = isZh(lang)
  const title = zh ? '产品动态' : 'What’s new'
  return <ContextSheet label={title} onClose={onClose} className="meet-updates-sheet">
    <header className="flex min-h-12 shrink-0 items-center justify-between gap-3 px-5">
      <h2 className="font-serif text-[21px]">{title}</h2>
      <button data-context-close onClick={onClose} aria-label={t('common.close')} className="flex h-12 w-12 items-center justify-center rounded-full text-ink-soft"><I.X className="h-5 w-5" /></button>
    </header>
    <div className="px-5 pb-4">
      {(['atlas', 'invite'] as const).map(kind => {
        const { Icon } = recommendations[kind]
        const item = recommendations[kind][zh ? 'zh' : 'en']
        return <button key={kind} className="meet-row w-full" onClick={() => onRecommendation(kind)}>
          <span className="meet-circle"><Icon weight="duotone" aria-hidden /></span>
          <span className="meet-copy"><b>{item.title}</b><small>{item.category} · {item.action}</small></span>
          <I.Chevron className="meet-chevron" />
        </button>
      })}
    </div>
  </ContextSheet>
}
