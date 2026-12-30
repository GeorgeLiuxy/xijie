import { GiftRecordAction } from './GiftRecordAction'
import { needsCurrentSelfHarmSupport, SELF_HARM_SUPPORT_REQUIRED } from '../../../backend/runtime/companion-safety.mjs'
import { SafetySupport } from '../SafetySupport'
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { RecordHelp } from '../commerce/RecordHelp'
import { MaterialGuidance } from '../auth/MaterialGuidance'
import {
  ArrowLeftIcon, ArrowUpRightIcon, BackpackIcon, CheckCircleIcon,
  CircleNotchIcon, GiftIcon as PresentIcon, HouseSimpleIcon,
  ImageIcon, MagnifyingGlassIcon, PackageIcon, PaperPlaneTiltIcon, WarningCircleIcon,
  SparkleIcon, TicketIcon,
} from '@phosphor-icons/react'
import { isZh, useI18n } from '../i18n'
import { worldPreview } from '../worlds'
import { NightCtx, chime, haptic, useStatusTone } from '../ui'
import { categoryLabels, getGift, giftCatalog } from './catalog'
import { acceptsPostage, hasArrived, receiptMatchesPerson, sendGift, targetMatchesPerson } from './store'
import type { GiftCategory, GiftDefinition, GiftReceipt, GiftSendInput, GiftTarget, GoalKind } from './types'
import { GiftIcon } from './GiftIcon'
import { WingMark } from '../brand/WingMark'
import { giftPlacementLabel } from './PersonalGiftScene'
import { getGiftDraft, useGiftDraft } from './giftDraft'
import { useGiftState } from './GiftLedger'
import { giftPhotoMessage, giftServiceMessage, useGiftService } from './giftServiceContext'
import { PurchaseEntry, usePurchaseEntry } from '../commerce/PurchaseEntry'
import { isFreePlayRelease, isPlayRelease } from '../commerce/freePlay'
import { GiftServiceError, type GiftService } from '../serviceGifts'
import { foregroundReads, transientRead } from '../mobile/connectivity'
import { useNativeBack } from '../mobile/back'
import './gifts.css'
import './gift-messages.css'

type StudioTab = 'catalog' | 'bag' | 'goals' | 'receipts' | 'received'
type Filter = 'all' | 'free' | 'owned'
type Category = 'recommended' | 'all' | GiftCategory

export type GiftStudioProps = {
  serviceGoals?:import('./types').GiftGoalLink[]
  owner: string
  target: GiftTarget
  onClose: () => void
  onVisitSpace?: (receipt?: GiftReceipt) => void
  onBackToChat?: () => void
  onInvite?: () => void
  onPurchase?: () => void
  onGoal: (kind: GoalKind) => void
  onOpenGoal?: (id: string) => void
  onWatch: (receipt: GiftReceipt) => void
  watchBusy?: boolean
  capture?: { id: string; src: string }
  onReceived?: (id: string) => void
  initialTab?: StudioTab
  initialGift?: string
  initialSource?: GiftSendInput['source']
  initialReceipt?: string
  onReceipt?: (receipt: GiftReceipt) => void
  compact?: boolean
  inContext?: boolean
  onExpand?: () => void
  onBusyChange?: (busy: boolean) => void
  large?: boolean
}

const makeId = () => crypto.randomUUID()
const categories: GiftCategory[] = ['emotion', 'care', 'pet', 'home', 'collection', 'scenery', 'experience', 'journey']

// Receipts and unfinished sends use their original snapshot, independent of
// whether the current account can fund another gift.
function giftsWithExistingAssets(catalog: GiftService['catalog'], state: GiftService['state'], canBuyPostage = false) {
  return catalog.filter(item => item.available && item.effect !== 'build' && item.effect !== 'fuel'
    && ((!item.availableSources || item.availableSources.includes('trial')) && (canBuyPostage || item.cost <= state.credits)
      || (!item.availableSources || item.availableSources.includes('inventory')) && (state.inventory[item.id] ?? 0) > 0
      || (!item.availableSources || item.availableSources.includes('voucher')) && item.acceptsVoucher && (state.entitlements['return-stamp'] ?? 0) > 0))
}

// Reversing a delivery debit and crediting spendable postage are different
// events. A store refund can reclaim some or all of the returned postage.
function failureBill(receipt: GiftReceipt, zh: boolean): string | undefined {
  if (receipt.status !== 'delivery_failed') return
  if (receipt.source === 'trial' && !receipt.cost && !receipt.debitTransactionId)
    return zh ? '免费心意，未扣邮资' : 'Free gift. No postage used.'
  if (!receipt.debitTransactionId || !receipt.reversalTransactionId || receipt.debitTransactionId === receipt.reversalTransactionId)
    return zh ? '还未确认扣减是否撤销，请查看资产明细。' : 'Reversal unconfirmed. Check your wallet history.'
  if (receipt.source === 'inventory') return zh ? '本次背包扣减已撤销' : 'The bag deduction was reversed.'
  if (receipt.source === 'reward') return zh ? '本次赠礼券扣减已撤销' : 'The voucher deduction was reversed.'
  return zh ? `本次 ${receipt.cost} 邮资扣减已撤销。可用数额请看资产明细。`
    : `The ${receipt.cost} postage debit was reversed. Check your wallet for the available amount.`
}

export function GiftStudio({ owner, target, onClose, onVisitSpace, onBackToChat, onInvite, onPurchase, onGoal, onOpenGoal, onWatch, watchBusy = false, capture, onReceived, initialTab = 'catalog', initialGift, initialSource, initialReceipt, onReceipt, compact = false, inContext = false, onExpand, onBusyChange, large = false,serviceGoals }: GiftStudioProps) {
  const { lang, t } = useI18n()
  const zh = isZh(lang)
  const text = (cn: string, en: string) => zh ? cn : en
  const night = useContext(NightCtx)
  useStatusTone(night ? 'light' : 'dark')
  const service = useGiftService()
  const state = useGiftState(owner)
  const pendingIntent = service?.pending(target.identity)
  const playRelease = isPlayRelease()
  const { status: purchaseStatus, catalogStatus } = usePurchaseEntry(!isFreePlayRelease() && !!service && !!onPurchase)
  const canBuyPostage = catalogStatus === 'open'
  const checkingPayment = purchaseStatus === 'progress' || purchaseStatus === 'recover'
  const [draft, updateDraft, clearDraft] = useGiftDraft(owner, target)
  const selectedId = pendingIntent?.body.giftId ?? draft.giftId
  const quantity = pendingIntent?.body.quantity ?? draft.quantity
  const note = pendingIntent?.body.note ?? draft.note
  const preferred = pendingIntent ? pendingIntent.body.source === 'voucher' ? 'reward' : pendingIntent.body.source : draft.source
  const [tab, setTab] = useState<StudioTab>(playRelease && initialTab === 'goals' ? 'catalog' : initialTab)
  const [category, setCategory] = useState<Category>(() => getGift((!initialReceipt && initialGift) || selectedId || '')?.category ?? 'recommended')
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [compactStep, setCompactStep] = useState<'choose' | 'confirm'>(() => initialGift || selectedId ? 'confirm' : 'choose')
  const [compactSource, setCompactSource] = useState<'for-them' | 'free' | 'bag'>(() => (initialSource ?? preferred) === 'inventory' ? 'bag' : 'for-them')
  const [error, setError] = useState('')
  const [showSupport, setShowSupport] = useState(false)
  const support = useRef<{ receipt?: GiftReceipt } | null>(null)
  const openSupport = () => {
    support.current ??= {}
    setShowSupport(true)
  }
  const closeSupport = () => {
    const receipt = support.current?.receipt
    support.current = null
    setShowSupport(false)
    if (receipt) onReceipt?.(receipt)
  }
  const [permissionError, setPermissionError] = useState<string>()
  const [confirmedId, setConfirmedId] = useState<string | null>(initialReceipt ?? null)
  const [now, setNow] = useState(Date.now)
  const root = useRef<HTMLDivElement>(null)
  const previousFocus = useRef<HTMLElement | null>(null)
  const wasCompact = useRef(compact)
  const lock = useRef(false)

  useLayoutEffect(() => {
    if (initialReceipt) return
    if (initialGift && getGift(initialGift)) {
      updateDraft({ giftId: initialGift, quantity: 1, source: initialSource ?? null })
    } else if (initialSource) updateDraft({ source: initialSource })
  }, [initialGift, initialSource, initialReceipt, updateDraft])

  // Only an open picker may ask for the non-personal catalogue. This
  // response never supplies spendable assets or a sendable service state.
  const needsRecords = service?.status === 'error' &&
    (service.error === 'GIFT_STORAGE_PERMISSION_REQUIRED' || service.error === 'GIFT_PERMISSION_REQUIRED')
  const freeSource = needsRecords && !pendingIntent && !confirmedId && tab === 'catalog' &&
    (!compact || compactSource !== 'bag') ? service?.previewFree : undefined
  const [sample, setSample] = useState<{
    source: GiftService['previewFree']; items: GiftDefinition[]
    issue?: 'unavailable' | 'interrupted' | 'limited'
  }>()
  useEffect(() => {
    if (!freeSource) return
    // Only retry the non-personal, read-only list while this picker is active.
    // Unsupported servers and invalid replies are terminal, even after a focus event.
    const reads = foregroundReads(async signal => {
      try {
        const items = await freeSource(signal)
        if (!signal.aborted) setSample({ source: freeSource, items })
        return 'stop'
      } catch (error) {
        if (signal.aborted) return 'stop'
        const failure = error instanceof GiftServiceError ? error : undefined
        const temporary = !failure || (failure.code !== 'INVALID_GIFT_RESPONSE' && transientRead(failure.status))
        const issue = !temporary ? 'unavailable' : failure?.status === 429 ? 'limited' : 'interrupted'
        setSample({ source: freeSource, items: [], issue })
        return temporary ? { retryAt: failure?.retryAt } : 'stop'
      }
    }, { offline: true })
    return reads.stop
  }, [freeSource])
  const checkingFree = !!freeSource && freeSource !== sample?.source
  const freeItems = useMemo(() => freeSource && sample?.source === freeSource
    ? sample.items.filter(item => item.audience.includes(target.audience)) : [], [freeSource, sample, target.audience])
  const browsingFree = freeItems.length > 0
  const locked = needsRecords && !pendingIntent && !confirmedId && !browsingFree
  const showGuide = locked && tab === 'catalog' && (!compact || compactSource !== 'bag')
  const browseCatalog = useMemo(() => {
    if (freeItems.length) return freeItems
    if (playRelease && service) {
      const eligible = giftsWithExistingAssets(service.catalog, state, canBuyPostage)
      // Only preserve a previously selected, still listed gift. Never insert a fabricated
      // product or offer a disabled sale if the store closes while the note is being edited.
      const chosen = selectedId && service.catalog.find(item => item.id === selectedId && item.available
        && item.effect !== 'fuel' && item.effect !== 'build' && (!item.availableSources || item.availableSources.includes('trial')))
      if (chosen && !eligible.includes(chosen)) eligible.push(chosen)
      return eligible
    }
    return (service ? service.catalog : giftCatalog).filter(item => item.effect !== 'fuel' && (!playRelease || item.effect !== 'build'))
  }, [freeItems, service?.catalog, playRelease, canBuyPostage, selectedId, state.credits, state.inventory, state.entitlements])
  const items = useMemo(() => {
    const directGift = service ? browseCatalog.find(item => item.id === ((!initialReceipt && initialGift) || selectedId)) : getGift((!initialReceipt && initialGift) || selectedId || '')
    // Legacy flight links can still open their explicit supply; normal browsing hides fuel.
    let result = !playRelease && directGift?.effect === 'fuel' ? [...browseCatalog, directGift] : browseCatalog
    // Compact browsing only limits the display below. Its selected draft still resolves
    // against the entire catalogue, including an explicitly restored legacy item.
    if (compact) return result
    // Filter the full eligible catalogue before taking the recommended page.
    // Otherwise the three paper gifts can all fall outside the first twelve.
    if (filter === 'free') result = result.filter(item => item.available && item.cost === 0)
    if (filter === 'owned') result = result.filter(item => (state.inventory[item.id] ?? 0) > 0)
    const needle = query.trim().toLocaleLowerCase()
    if (needle) {
      result = result.filter(item => [item.name, item.en, item.outcome, item.outcomeEn].join(' ').toLocaleLowerCase().includes(needle))
    } else if (category === 'recommended') {
      const specific = result.filter(item => item.audience.includes(target.audience))
        .sort((a, b) => Number(b.available) - Number(a.available) || a.audience.length - b.audience.length)
      result = [...specific, ...result.filter(item => !specific.includes(item))].slice(0, 12)
    } else if (category !== 'all') {
      result = result.filter(item => item.category === category)
    }
    return result
  }, [query, category, filter, target.audience, state.inventory, initialGift, initialReceipt, selectedId, compact, browseCatalog, playRelease])
  // The submit action and its summary always refer to a visible, explicit choice.
  const gift = pendingIntent?.definition ?? items.find(item => item.id === selectedId)
  const compactConfirm = compact && compactStep === 'confirm' && !!gift
  const displayItems = useMemo(() => {
    if (!compact) return items
    const suitable = items.filter(item => item.available && item.effect !== 'fuel' && item.effect !== 'build'
      && item.audience.includes(target.audience) && (compactSource !== 'free' || item.cost === 0) && (compactSource !== 'bag' || (state.inventory[item.id] ?? 0) > 0))
      .sort((a, b) => (compactSource === 'bag' ? 0 : Number(b.cost === 0) - Number(a.cost === 0))
        || a.audience.length - b.audience.length)
    const visible = suitable.slice(0, 6)
    // A saved choice remains discoverable even when it is outside the first six.
    if (gift && (compactSource !== 'free' || gift.cost === 0) && (compactSource !== 'bag' || (state.inventory[gift.id] ?? 0) > 0) && !visible.some(item => item.id === gift.id)) {
      if (visible.length === 6) visible.pop()
      visible.push(gift)
    }
    return visible
  }, [compact, items, compactSource, state.inventory, target.audience, gift])
  useEffect(() => {
    if (selectedId && !gift && !busy && !service && getGiftDraft(owner, target).giftId === selectedId) updateDraft({ giftId: null, quantity: 1 })
  }, [selectedId, gift, busy, owner, target, updateDraft])
  const nameOf = (item: GiftDefinition) => zh ? item.name : item.en
  const outcomeOf = (item: GiftDefinition) => {
    if (!item.available || item.effect === 'build' || item.effect === 'fuel') return zh ? item.outcome : item.outcomeEn
    const place = giftPlacementLabel(target.world, item.id, zh)
    return place
      ? text(`抵达后，会放在${place}，在 TA 的空间留下这份心意。`, `On arrival, it will be placed ${place.toLowerCase()} in their space.`)
      : text('抵达后收进礼物记录，保存这份心意与附言。', 'Saved in your gift records on arrival, together with your note.')
  }
  const worldName = t(`world.${target.world}`)
  const stock = gift ? state.inventory[gift.id] ?? 0 : 0
  const returnPostage = state.entitlements['return-stamp'] ?? 0
  const balanceReady = !service || service.status === 'ready'
  const postageLabel = balanceReady ? state.credits : '—', voucherLabel = balanceReady ? returnPostage : '—'
  const eligibleVoucher = (item: GiftDefinition) => service ? service.catalog.some(value => value.id === item.id && value.acceptsVoucher && (!value.availableSources || value.availableSources.includes('voucher'))) : acceptsPostage(item)
  const canUseReturn = !!gift && eligibleVoucher(gift) && quantity === 1 && returnPostage > 0
  const source: GiftSendInput['source'] = pendingIntent ? pendingIntent.body.source === 'voucher' ? 'reward' : pendingIntent.body.source : gift?.cost === 0 && preferred !== 'inventory' ? 'trial'
    : preferred === 'reward' && canUseReturn ? 'reward'
    : preferred === 'trial' ? 'trial'
    : preferred === 'inventory' && stock > 0 ? 'inventory'
    : !preferred && canUseReturn ? 'reward'
    : stock > 0 ? 'inventory' : 'trial'
  const goalGift = gift?.effect === 'fuel' || gift?.effect === 'build'
  const crisisNote = !goalGift && needsCurrentSelfHarmSupport(note)
  const sendPaused = text('这次没有寄出，也没有扣除邮资、赠礼券或背包物品。附言已保留。', 'Your gift was not sent. No postage, voucher or bag item was used. Your note is still here.')
  const pauseOffers = crisisNote || error === sendPaused
  useLayoutEffect(() => {
    if (showSupport || error !== sendPaused) return
    // On narrow screens this status can fall below the fixed navigation.
    const panel = root.current?.querySelector<HTMLElement>('.gs-view-catalog')
    const notice = panel?.querySelector<HTMLElement>('.gs-selection .gs-form-status')
    if (panel && notice)
      panel.scrollTop += Math.max(0, notice.getBoundingClientRect().bottom - panel.getBoundingClientRect().bottom)
  }, [showSupport, error, sendPaused])
  const cost = source === 'trial' ? (gift?.cost ?? 0) * quantity : 0
  const affordable = source === 'inventory' ? stock >= quantity : source === 'reward' ? returnPostage > 0 && canUseReturn : state.credits >= cost
  const short = !!gift?.available && !goalGift && !affordable && !pendingIntent && !pauseOffers && balanceReady
  const showPayment = short && !!onPurchase && source === 'trial' && !canUseReturn && stock < quantity &&
    (!service || checkingPayment || canBuyPostage || purchaseStatus === 'changed' || purchaseStatus === 'error')
  const otherFree = browseCatalog.some(item => item.available && item.cost === 0 && item.audience.includes(target.audience))
  const removedSelection = !!selectedId && !!service && balanceReady && !pendingIntent && !locked && !browsingFree &&
    !browseCatalog.some(item => item.id === selectedId && item.available) &&
    (compact ? compactSource === 'for-them' : !query.trim() && filter === 'all')
  const bagEmpty = compact ? compactSource === 'bag' : filter === 'owned' && !query.trim() &&
    !browseCatalog.some(item => (state.inventory[item.id] ?? 0) > 0)
  function freeChoices() {
    if (compact) { setCompactSource('free'); setCompactStep('choose') }
    else { setQuery(''); setCategory('all'); setFilter('free') }
    setError('')
  }
  const gap = short && source === 'trial' ? Math.max(0, cost - state.credits) : 0
  const fundingHint = !short ? '' : source === 'inventory'
    ? text('背包数量不足，可换用邮资。', 'Not enough in your bag. Try postage.')
    : checkingPayment ? '' : playRelease && catalogStatus === 'closed'
    ? text('当前邮资不足，暂未开放购买。', 'Not enough postage. Purchases are closed.')
    : text('还差 ' + gap + ' 邮资', gap + ' more postage needed')

  const openInvite = () => {
    if (busy || lock.current || !onInvite) return
    // Preserve the shown payment choice and retry identity while visiting the invitation.
    if (gift && preferred !== source) updateDraft({ source, request: draft.request })
    onInvite()
  }
  const recipient = { id: target.id, localId: target.identity }
  const receipts = state.receipts.filter(receipt => receiptMatchesPerson(receipt, recipient))
  const received = (state.received ?? []).filter(item => targetMatchesPerson(item.from, recipient)).slice().reverse()
  const ownGoals = (serviceGoals??state.goals ?? []).filter(link => targetMatchesPerson(link.target, recipient))
  const confirmed = confirmedId ? receipts.find(receipt => receipt.id === confirmedId) : undefined
  const pending = !service && state.receipts.some(receipt => !hasArrived(receipt, now))

  useLayoutEffect(() => {
    if (compact && !wasCompact.current) {
      setConfirmedId(null)
      setTab('catalog')
      setCompactStep(gift ? 'confirm' : 'choose')
    }
    wasCompact.current = compact
  }, [compact, gift])

  useEffect(() => { onBusyChange?.(busy) }, [busy, onBusyChange])
  useNativeBack(() => {
    if (busy || lock.current) return true
    setCompactStep('choose')
    return true
  }, compactConfirm || compact && busy, 35, root)

  const closeCurrent = () => {
    if (busy || lock.current) return
    if (compactConfirm) setCompactStep('choose')
    else onClose()
  }

  useEffect(() => {
    if (inContext) return
    previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    root.current?.querySelector<HTMLButtonElement>('.gs-back')?.focus({ preventScroll: true })
    return () => previousFocus.current?.focus({ preventScroll: true })
  }, [inContext])
  useLayoutEffect(() => {
    if (!compact || support.current) return
    const focus = compactConfirm
      ? root.current?.querySelector<HTMLButtonElement>('.gs-back')
      : root.current?.querySelector<HTMLButtonElement>('.gs-item[aria-pressed="true"]') ?? root.current?.querySelector<HTMLButtonElement>('.gs-back')
    focus?.focus({ preventScroll: true })
  }, [compact, compactConfirm])
  useEffect(() => {
    if (!pending) return
    const id = window.setInterval(() => { if (!document.hidden) setNow(Date.now()) }, 800)
    const refresh = () => setNow(Date.now())
    document.addEventListener('visibilitychange', refresh)
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', refresh) }
  }, [pending])

  // The sheet can be shorter than the filters, one row of gifts and the note.
  // Move only this scrollport, on a choice or an edit. An asset refresh must
  // never pull a reader away from the catalogue or scroll the chat beneath it.
  function revealSelection(editing = false) {
    if (compact) return
    requestAnimationFrame(() => {
      const main = root.current?.querySelector<HTMLElement>('.gs-view-catalog')
      const selection = main?.querySelector<HTMLElement>('.gs-selection')
      if (!main || !selection || main.scrollHeight <= main.clientHeight) return
      const viewport = main.getBoundingClientRect()
      const top = (editing ? selection.querySelector('.gs-note-field') : selection)?.getBoundingClientRect().top
      if (top == null) return
      const clipped = selection.getBoundingClientRect().bottom - viewport.bottom
      main.scrollTop += Math.max(0, Math.min(clipped, top - viewport.top - 4))
    })
  }

  function choose(item: GiftDefinition, fromBag = false) {
    if (lock.current || pendingIntent) return
    updateDraft({ giftId: item.id, quantity: 1, ...(fromBag ? { source: 'inventory' as const } : {}) })
    setError('')
    if (compact) setCompactStep('confirm')
    else revealSelection()
    if (fromBag) {
      setConfirmedId(null)
      setTab('catalog')
      setCategory(item.category)
      setFilter('all')
      setQuery('')
    }
    haptic(6)
  }

  function forwardReceipt(receipt: GiftReceipt) {
    // A quick-send callback closes the sheet. Keep support open until
    // dismissed, forwarding only the verified receipt once.
    if (support.current) support.current.receipt = receipt
    else onReceipt?.(receipt)
  }

  async function submit() {
    if (lock.current || support.current || !gift || !pendingIntent && !gift.available) return
    if (goalGift) { if (!playRelease) onGoal(gift.effect === 'fuel' ? 'flight' : 'home'); return }
    const input = { target, giftId: gift.id, quantity, note: note.trim(), source }
    const fingerprint = JSON.stringify(input)
    if (crisisNote) {
      openSupport()
      // Only an unsettled request can already have a receipt. Always resolve it
      // using the original key before telling someone a gift did not go out.
      if (!pendingIntent && (!service || draft.request?.fingerprint !== fingerprint) && (source !== 'trial' || gift.cost > 0)) {
        setPermissionError(undefined)
        setError(sendPaused)
        return
      }
    }
    const request = draft.request?.fingerprint === fingerprint ? draft.request : { fingerprint, id: makeId() }
    updateDraft({ request })
    lock.current = true
    setBusy(true)
    setError('')
    try {
      const receipt = service ? await service.send({ ...input, requestId: request.id }) : await sendGift(owner, { ...input, requestId: request.id })
      setConfirmedId(receipt.id)
      setNow(Date.now())
      if (!crisisNote && receipt.status !== 'delivery_failed') {
        haptic([9, 35, 15])
        chime('connect')
      }
      clearDraft(request.id)
      forwardReceipt(receipt)
    } catch (failure) {
      if (failure instanceof DOMException && failure.name === 'AbortError') return
      const code = failure instanceof Error ? failure.message : ''
      if (code === SELF_HARM_SUPPORT_REQUIRED && failure instanceof Error && 'status' in failure && failure.status === 422) {
        if (!crisisNote) openSupport()
        // A pending send restored after reload may be the only remaining copy
        // of the note. Restore its fields after the definitive rejection.
        if (getGiftDraft(owner, target).request?.id === request.id)
          updateDraft({ giftId: gift.id, quantity, source, note, request: null })
        setPermissionError(undefined)
        setError(sendPaused)
        return
      }
      setPermissionError(['GIFT_STORAGE_PERMISSION_REQUIRED', 'GIFT_PERMISSION_REQUIRED', 'AUTHORIZATION_CHANGED'].includes(code)
        ? 'GIFT_STORAGE_PERMISSION_REQUIRED' : undefined)
      const messages: Record<string, [string, string]> = {
        'INSUFFICIENT_ASSET': source === 'inventory' ? ['背包里的这件礼物数量不够，请减少数量或改用邮资。', 'There are not enough of this gift in your bag. Reduce the quantity or use postage.'] : source === 'reward' ? ['可用赠礼券不足，可改用邮资或背包里的礼物。', 'You do not have enough vouchers. Use postage or a gift from your bag.'] : ['邮资不够，请减少数量或选择其他礼物。', 'Not enough postage. Reduce the quantity or choose another gift.'],
        'CATALOG_VERSION_CHANGED': ['礼物信息刚刚更新。请重新选一次礼物，再寄出。', 'The gift details have changed. Select the gift again before sending.'],
        'GIFT_STORAGE_PERMISSION_REQUIRED': ['赠礼记录需要确认。你的选择已保留，确认后可自行寄送。', 'Review gift records. Your choices are kept. You can send when ready.'],
        'AUTHORIZATION_CHANGED': ['赠礼记录需要确认。你的选择已保留，确认后可自行寄送。', 'Review gift records. Your choices are kept. You can send when ready.'],
        'GIFT_UNAVAILABLE': ['这份礼物暂未开放，可以先挑另一件。', 'This gift is not available yet. Choose another for now.'],
        'VOUCHER_NOT_APPLICABLE': ['这件礼物不能用基础赠礼券，可选择其他礼物或改用邮资。', 'This gift does not accept a basic voucher. Choose another gift or use postage.'],
        'GIFT_PERMISSION_REQUIRED': ['赠礼记录需要确认。你的选择已保留，确认后可自行寄送。', 'Review gift records. Your choices are kept. You can send when ready.'],
        'FORBIDDEN': ['当前账号暂时无法寄送这份礼物，请返回后重新打开。', 'This account cannot send this gift right now. Go back and open it again.'],
        'insufficient-credits': ['试用邮资不足，已保留这次选择。', 'Not enough trial postage. Your choices are saved.'],
        'insufficient-inventory': ['背包数量不够，请减少数量或换用试用邮资。', 'Not enough in your bag. Reduce the quantity or use trial postage.'],
        'unavailable-gift': ['这份礼物暂未开放，可以先挑另一件。', 'This gift is not available yet. Choose another for now.'],
        'invalid-reward': ['基础赠礼券暂不可用，请换用背包或试用邮资。', 'This gift voucher is unavailable. Use a gift from your bag or trial postage.'],
        'storage-unavailable': ['这次未能保存，请重试。原有邮资和背包会保留。', 'Could not save. Retry with your existing postage and bag.'],
        'storage-invalid': ['当前本机赠礼记录无法读取，暂时不能寄出。', 'Your local gift records could not be read. Sending is paused.'],
      }
      setError(messages[code]?.[zh ? 0 : 1] ?? text('暂时看不到是否寄送成功，请点「继续寄送」重试。不会重复寄送。', 'We could not check whether your gift was sent. Select Continue sending to retry without sending it twice.'))
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  function openTab(next: StudioTab) {
    setTab(next)
    setConfirmedId(null)
    setError('')
    haptic(5)
  }

  function expand(next: StudioTab) {
    if (busy || lock.current) return
    // Keep the selected item in view when returning to the full catalogue.
    if (gift) { setCategory(gift.category); setQuery(''); setFilter('all') }
    openTab(next)
    onExpand?.()
  }

  function changeCategory(next: Category) {
    setCategory(next)
    setQuery('')
  }

  function discard() {
    if (lock.current || pendingIntent) return
    clearDraft()
    onClose()
  }

  function effectLabel(item: GiftDefinition) {
    if (item.available && item.effect !== 'build' && item.effect !== 'fuel') {
      return giftPlacementLabel(target.world, item.id, zh)
        ? text('留在 TA 的空间', 'Stays in their space')
        : text('收进礼物记录', 'Saved in gift records')
    }
    const labels = {
      keepsake: ['留一段记忆', 'A keepsake'], prop: ['留在空间', 'Stays in the space'],
      scene: ['改变一处风景', 'A change of scenery'], build: ['共同建设', 'Build together'],
      service: ['创作服务', 'Creative service'], fuel: ['一起点灯', 'Light a wish'],
    }
    return labels[item.effect][zh ? 0 : 1]
  }

  function priceLabel(item: GiftDefinition) {
    if (!item.available) return text('筹备中', 'Coming later')
    if (item.effect === 'fuel' || item.effect === 'build') return text('一起完成', 'Create together')
    return item.cost === 0 ? text('免费心意', 'A free thought') : text(`${item.cost} 邮资`, `${item.cost} postage`)
  }

  function receiptRow(receipt: GiftReceipt) {
    const arrived = hasArrived(receipt, now)
    return <button className="gs-receipt-row" key={receipt.id} onClick={() => setConfirmedId(receipt.id)}>
      <span className={'gs-mini-art gs-tint-' + receipt.lines[0].snapshot.category}><GiftIcon id={receipt.lines[0].giftId} /></span>
      <span><b>{nameOf(receipt.lines[0].snapshot)}{receipt.lines[0].quantity > 1 ? ` ×${receipt.lines[0].quantity}` : ''}</b><small>{new Date(receipt.createdAt).toLocaleDateString(zh ? 'zh-CN' : 'en')} · {receipt.note || t(`world.${receipt.target.world}`)}</small></span>
      <em className={arrived ? 'arrived' : ''}>{receipt.status === 'delivery_failed' ? text('投递未完成', 'Delivery failed') : arrived ? text('已抵达', 'Arrived') : text('投递中', 'In transit')}<ArrowUpRightIcon /></em>
    </button>
  }

  let content
  if (confirmed) {
    const preview = capture?.id === confirmed.id ? capture.src : undefined
    const photoStatus = service?.photos?.reviewStatus?.[confirmed.id]
    const retryCapture = !!service?.photos?.pending(confirmed.id) && photoStatus !== 'MEDIA_REVIEW_PENDING'
    const arrived = hasArrived(confirmed, now)
    const failed = confirmed.status === 'delivery_failed'
    const first = confirmed.lines[0]
    const placement = giftPlacementLabel(confirmed.target.world, first.giftId, zh)
    const failure = service && failureBill(confirmed, zh)
    const receiptPlace = failed ? text('礼物记录', 'Gift records') : placement ?? text('个人礼物记录', 'Personal gift records')
    const visitLabel = arrived ? text('去 TA 的空间看看', 'Visit their space') : text('查看 TA 的空间', 'View their space')
    content = <section className="gs-confirmation" aria-label={text('寄件回执', 'Parcel receipt')}>
      <div className="gs-confirm-details scroll-quiet">
      <div className="gs-confirm-art" style={{ backgroundImage: `linear-gradient(0deg,#131935b0,#13193526),url(${worldPreview(confirmed.target.world, night)})` }}>
        {preview && <figure className="absolute top-3 right-3 z-10 m-0 overflow-hidden rounded-lg border border-white/30 bg-black/55">
          <img className="h-14 w-20 object-cover" src={preview} alt={text('本机留影预览', 'Local arrival photo preview')} />
          <figcaption className="py-1 text-center text-[10px] text-white" role="status">
            {photoStatus === 'MEDIA_REVIEW_PENDING' ? text('本机预览', 'Preview') : text('正在保存…', 'Saving…')}
          </figcaption>
        </figure>}
        {confirmed.deliveryPhoto
          ? <img className="gs-delivery-photo" src={confirmed.deliveryPhoto} alt={text('抵达时的投递留影', 'Photo of the arrival')} />
          : <div className={'gs-delivery-seal gs-tint-' + first.snapshot.category} aria-hidden="true">{arrived ? <GiftIcon id={first.giftId} /> : failed ? <WarningCircleIcon className="gift-icon" weight="duotone"/> : <WingMark className="gift-icon"/>}</div>}
        <span className="gs-confirm-place">{t(`world.${confirmed.target.world}`)}<small>{receiptPlace}</small></span>
        <b>{arrived && <CheckCircleIcon />}{failed ? text('投递未完成', 'Delivery failed') : arrived ? text('已抵达', 'Delivered') : text('投递中', 'In transit')}</b>
      </div>
      <div className="gs-confirm-text">
        <div className="gs-eyebrow">ELY / {confirmed.id.slice(0, 6).toUpperCase()}</div>
        <h2>{failed ? text('这份心意没能送达', 'Your gift could not be delivered') : arrived ? text('这份心意，已经留下', 'Your gift is here') : text('已为这份心意封件', 'Your gift is sealed')}</h2>
        <p>{nameOf(first.snapshot)} ×{first.quantity} · {confirmed.target.name}</p>
        <p className="gs-muted">{failed ? text('回执已保留在礼物记录里。', 'The receipt is saved in your gift records.') : placement
          ? (arrived ? text(`已放在${placement}。`, `Placed ${placement.toLowerCase()}.`) : text(`抵达后，会放在${placement}。`, `On arrival, it will be placed ${placement.toLowerCase()}.`))
          : (arrived ? text('已收进礼物记录，随时可以回来重温。', 'Saved in your gift records, ready to revisit.') : text('抵达后，会收进礼物记录。', 'It will be saved in your gift records on arrival.'))}</p>
        {confirmed.note && <blockquote>{confirmed.note}</blockquote>}
        {!failed && <div className="gs-delivery-steps"><span className="done">{text('已寄出', 'Sent')}</span><i /><span className={arrived ? 'done' : 'current'} aria-current={arrived ? undefined : 'step'}>{text('投递中', 'In transit')}</span><i /><span className={arrived ? 'done' : ''}>{text('已抵达', 'Delivered')}</span></div>}
        <p className="gs-small" role="status">{failed ? text('没有送到 TA 的空间。', 'Nothing was placed in their space.') : photoStatus ? giftPhotoMessage(photoStatus, zh) : service ? text('当前账号的虚拟试送。寄件已保存，稍后可以回来查看。', 'Virtual delivery in this account. Your parcel is saved for your next visit.') : text('本机虚拟试送。寄件已保存，稍后可以回来查看。', 'Local virtual delivery. Your parcel is saved for your next visit.')}</p>
        {arrived && service?.photos?.error === 'GIFT_PHOTO_PERMISSION_REQUIRED' &&
          <GiftRecordAction code={service.photos.error} zh={zh} retry={() => void service.refresh()} />}
        {service && confirmed.serverVersion && <RecordHelp kind="delivery" id={confirmed.id} zh={zh}/>}
      </div>
      </div>
      <div className="gs-confirm-controls">
        <button className="gs-primary" onClick={onBackToChat ?? (() => onVisitSpace ? onVisitSpace(confirmed) : onClose())}>{onBackToChat ? text('回到聊天', 'Back to chat') : onVisitSpace ? visitLabel : text('返回', 'Back')}</button>
        <div className="gs-confirm-actions">
          {onBackToChat && onVisitSpace && <button onClick={() => onVisitSpace(confirmed)}>{visitLabel}</button>}
          <button onClick={() => { setConfirmedId(null); setTab('catalog') }}>{text('继续挑选', 'Choose another')}</button>
          {!failed && <button disabled={watchBusy || !!service && !arrived} onClick={() => onWatch(confirmed)}>{arrived && !retryCapture && <WingMark className="h-5 w-5 shrink-0"/>}
            {service && !arrived ? text('抵达后可观看', 'Watch after arrival')
              : retryCapture ? text('继续保存留影', 'Resume saving photo') : text('观看这次旅途', 'Watch the journey')}
          </button>}
        </div>
        <small className="gs-bill">{failure || (confirmed.source === 'inventory' ? text('使用背包', 'From your bag') : confirmed.source === 'reward' ? text('使用基础赠礼券 ×1', '1 gift voucher used') : confirmed.cost === 0 ? text('免费心意', 'Free gift') : text(`使用 ${confirmed.cost} ${service?'邮资':'试用邮资'}`, `${confirmed.cost} ${service?'postage':'trial postage'} used`))}
          {failure ? null : service ? <>
            {' · '}{text('本次寄送未另扣现金', 'No additional cash payment')}
            {balanceReady && <>{' · '}{text(`当前余额 ${state.credits} 邮资`, `Current balance: ${state.credits} postage`)}</>}
          </> : <> · {text('无真实扣费', 'No real charge')}</>}</small>
      </div>
    </section>
  } else if (tab === 'catalog' || compact) {
    content = <>
      {compact && !compactConfirm && <div className="gs-compact-tools">
        <div className="gs-compact-sources" role="group" aria-label={text('挑选礼物', 'Browse gifts')}>
          <button disabled={busy || !!pendingIntent} aria-pressed={compactSource === 'for-them'} onClick={() => setCompactSource('for-them')}>{text('为 TA', 'For them')}</button>
          <button type="button" disabled={busy || !!pendingIntent} aria-pressed={compactSource === 'free'} onClick={() => setCompactSource('free')}>{text('免费', 'Free')}</button>
          <button disabled={busy || !!pendingIntent} aria-pressed={compactSource === 'bag'} onClick={() => setCompactSource('bag')}><BackpackIcon aria-hidden />{text('背包', 'My bag')}</button>
        </div>
        <button className="gs-compact-more" disabled={busy || !!pendingIntent} onClick={() => expand('catalog')}>{text('全部礼物', 'All gifts')}<ArrowUpRightIcon aria-hidden /></button>
      </div>}
      {!compact && !locked && <div className="gs-catalog-tools">
        <div className="gs-search"><MagnifyingGlassIcon /><input value={query} disabled={busy || !!pendingIntent} onChange={event => setQuery(event.target.value)} placeholder={text('找一件能表达心意的礼物', 'Find a gift that says something')} aria-label={text('搜索礼物', 'Search gifts')} /></div>
        <div className="gs-category-scroll" role="group" aria-label={text('礼物分类', 'Gift categories')}>
          <button disabled={busy || !!pendingIntent} aria-pressed={category === 'recommended'} onClick={() => changeCategory('recommended')}>{text('为 TA 挑选', 'For them')}</button>
          <button disabled={busy || !!pendingIntent} aria-pressed={category === 'all'} onClick={() => changeCategory('all')}>{text('全部', 'All')}<small>{browseCatalog.length}</small></button>
          {categories.filter(key => !playRelease || category === key || browseCatalog.some(item => item.category === key)).map(key => <button disabled={busy || !!pendingIntent} key={key} aria-pressed={category === key} onClick={() => changeCategory(key)}>{categoryLabels[key][zh ? 0 : 1]}</button>)}
        </div>
        <div className="gs-filter-row">
          <span>{text(`${items.length} 件礼物`, `${items.length} ${items.length === 1 ? 'gift' : 'gifts'}`)}</span>
          <div role="group" aria-label={text('获得方式', 'How to get it')}>
            {([['all','全部方式','All'],['free','免费','Free'],['owned','背包','In my bag']] as const).map(([key,cn,en]) =>
              <button type="button" key={key} disabled={busy || !!pendingIntent} aria-pressed={key === filter}
                onClick={() => setFilter(key)}>{text(cn,en)}</button>)}
          </div>
        </div>
      </div>}
      {locked && service && <section className="gs-content-scroll scroll-quiet text-sm leading-relaxed text-ink-soft">
        {showGuide ? <>
          <h2 className="font-serif text-lg text-ink">{text('认识礼物', 'Explore gifts')}</h2>
          <p>{text('图例仅供了解。浏览不会寄送、扣邮资或开启保存。', 'Illustrations only. Browsing doesn’t send a gift, use postage or enable storage.')}</p>
          <ul className="my-3 grid grid-cols-3 gap-2 text-center text-[13px]">
            {([['paper-crane','心意','Wishes'],['tea','日常','Everyday'],['postcard','纪念','Keepsakes']] as const).map(([id,cn,en])=>
              <li key={id}><span className="mx-auto mb-1 grid size-14 place-items-center rounded-2xl bg-paper [&>svg]:size-9" aria-hidden="true"><GiftIcon id={id}/></span>{text(cn,en)}</li>)}
          </ul>
          <p role="status">{checkingFree ? text('正在读取可浏览的免费礼物…', 'Checking for free gifts…')
            : sample?.issue === 'interrupted' ? text('免费礼物暂时读不到，连接恢复后会自动更新。', 'Free gifts will refresh when the connection returns.')
            : sample?.issue === 'limited' ? text('免费礼物暂时繁忙，稍后会自动更新。', 'Free gifts are busy right now. We’ll check again shortly.')
            : sample?.issue === 'unavailable' ? text('目前只能浏览图例，暂时不能挑选免费礼物。', 'Only illustrations are available right now. Free gifts can’t be selected yet.')
            : text('暂时没有可直接挑选的免费礼物。', 'No free gifts are available to browse right now.')}</p>
        </> : <h2 className="font-serif text-lg text-ink">{text('我的礼物背包', 'My gift collection')}</h2>}
        <p className="mt-2">{text('背包、赠言和寄送记录保存在你的账号。允许保存后可查看，寄送前仍需你确认。', 'Your bag, notes and deliveries use account storage. Review it to see your records. Sending is a separate step.')}</p>
        <GiftRecordAction code={service.error} zh={zh} retry={() => void service.refresh()} />
      </section>}
      {!locked && (!compact || !compactConfirm) && <div className="gs-grid-scroll scroll-quiet">
        {removedSelection && <div className="mb-2 flex flex-wrap items-center gap-x-3 text-sm text-ink">
          <p className="min-w-40 flex-1" role="status">{note
            ? text('原礼物暂不可寄，附言已保留。', 'That gift is unavailable. Your note is still here.')
            : text('原礼物暂不可寄，可以换一件。', 'That gift is unavailable. Choose another.')}</p>
          {otherFree && <button type="button" className="min-h-11 font-medium text-sky-deep" onClick={freeChoices}>
            {text('换免费心意','Choose a free gift')}
          </button>}
        </div>}
        <div className="gs-grid">
          {displayItems.map(item => <button className={'gs-item gs-tint-' + item.category + (item.available ? '' : ' unavailable')} key={item.id} disabled={busy || !!pendingIntent} aria-pressed={item.id === gift?.id} aria-label={nameOf(item)} onClick={() => choose(item, compact && compactSource === 'bag')}>
            <span className="gs-item-art"><GiftIcon id={item.id} /></span>
            <b>{nameOf(item)}</b><small>{compact && compactSource === 'bag' ? text(`已有 ${state.inventory[item.id] ?? 0} 件`, `${state.inventory[item.id] ?? 0} in your bag`) : priceLabel(item)}</small>
            {(state.inventory[item.id] ?? 0) > 0 && <em>{text('有', 'Bag')} {state.inventory[item.id]}</em>}
          </button>)}
        </div>
        {(balanceReady || browsingFree) && !displayItems.length && !removedSelection && <div className="gs-empty">
          <MagnifyingGlassIcon aria-hidden />
          <h3>{query.trim() && !compact ? text('没有匹配的礼物', 'No matching gifts')
            : bagEmpty ? text('背包里还没有可寄的礼物', 'No ready-to-send gifts in your bag')
            : text('这个分类暂无可选礼物', 'No gifts available in this category')}</h3>
          {!compact && query.trim()
            ? <button onClick={() => setQuery('')}>{text('清空搜索', 'Clear search')}</button>
            : bagEmpty && otherFree ? <button onClick={freeChoices}>{text('看看免费心意', 'Browse free gifts')}</button>
            : !!browseCatalog.length && <button onClick={() => {
              if (compact) setCompactSource('for-them')
              else { setQuery(''); setCategory('all'); setFilter('all') }
            }}>{compact ? text('看看为 TA 挑选的', 'See gifts for them') : text('查看全部礼物', 'See all gifts')}</button>}
        </div>}
      </div>}
      {!locked && !removedSelection && (!compact || compactConfirm) && (!!gift || (!!note && !!displayItems.length)) && <section className="gs-selection" aria-label={text('选中的礼物', 'Selected gift')}>
        {gift ? <>
        <div className="gs-selected-head"><span className={'gs-selected-art gs-tint-' + gift.category}><GiftIcon id={gift.id} /></span><div className="min-w-0 flex-1"><h3>{nameOf(gift)}</h3><small>{effectLabel(gift)}</small></div><button className="min-h-11 shrink-0 px-1 text-[13px] text-ink-soft" disabled={busy || !!pendingIntent} onClick={discard}>{text('取消赠礼', 'Cancel gift')}</button></div>
        <p className="gs-outcome">{outcomeOf(gift)}</p>
        {gift.available && !goalGift && <>
          <label className="gs-note-field"><span>{text('捎句话', 'A note')}</span><textarea rows={1} value={note} maxLength={120} disabled={busy || !!pendingIntent} onChange={event => { updateDraft({ note: event.target.value }); if (error === sendPaused) setError(''); revealSelection(true) }} placeholder={text('想说的话，可以留空', 'Add a few words, if you like')} /></label>
          {service && <MaterialGuidance field="gift" zh={zh} />}
          {gift.cost > 0 && (stock > 0 || canUseReturn || !!pendingIntent) && <div className="gs-sources" role="group" aria-label={text('使用方式', 'Postage source')}>
            {(stock > 0 || pendingIntent?.body.source === 'inventory') && <button disabled={busy || !!pendingIntent} aria-pressed={source === 'inventory'} onClick={() => { updateDraft({ source: 'inventory' }); setError('') }}><BackpackIcon />{text('背包', 'Bag')} {stock}</button>}
            <button disabled={busy || !!pendingIntent} aria-pressed={source === 'trial'} onClick={() => { updateDraft({ source: 'trial' }); setError('') }}>{text(service?'邮资':'试用邮资',service?'Postage':'Trial postage')}</button>
            {(returnPostage > 0 && canUseReturn || pendingIntent?.body.source === 'voucher') && <button disabled={busy || !!pendingIntent} aria-pressed={source === 'reward'} onClick={() => { updateDraft({ source: 'reward' }); setError('') }}><TicketIcon />{text('基础赠礼券', 'Gift voucher')} {returnPostage}</button>}
          </div>}
        </>}
        {browsingFree && service ? <div className="gs-record-access mt-2">
          <p className="gs-form-status mb-1">{giftServiceMessage(service.error, zh)}</p>
          <GiftRecordAction choosing code={service.error} zh={zh} retry={() => void service.refresh()} />
        </div> : <div className="gs-send-row">
          {gift.stackable && gift.available && !goalGift ? <div className="gs-quantities" role="group" aria-label={text('赠送数量', 'Gift quantity')}>{[1, 3, 5].map(q => <button key={q} disabled={busy || !!pendingIntent} aria-pressed={quantity === q} onClick={() => { updateDraft({ quantity: q }); setError('') }}>×{q}</button>)}</div> : <span className="gs-small">{goalGift ? text('用于共同目标', 'For a shared wish') : text('一次选择，一份心意', 'One gift, one thought')}</span>}
          {showPayment && onPurchase ? service || import.meta.env?.VITE_XIJIE_AUTH_MODE === 'service'
            ? <PurchaseEntry className="gs-primary" disabled={busy} onOpen={onPurchase}>{text('购买邮资', 'Buy postage')}</PurchaseEntry>
            : <button type="button" className="gs-primary" disabled={busy} onClick={onPurchase}>{text('购买邮资（演示）', 'Buy postage (preview)')}</button>
            : short && otherFree ? <button type="button" className="gs-primary" onClick={freeChoices}>{text('换免费心意', 'Choose a free gift')}</button>
            : <button className="gs-primary" disabled={busy || !pendingIntent && (!gift.available || !goalGift && !affordable && !crisisNote || !!service && service.status !== 'ready')} onClick={submit}>
            {busy ? <><CircleNotchIcon className="gs-spin" />{text('封件中', 'Sealing')}</> : pendingIntent ? text('继续寄送', 'Continue sending') : !gift.available ? text('服务筹备中', 'Coming later') : goalGift ? text('发起共同目标', 'Start a shared wish') : source === 'inventory' ? text('用背包寄出', 'Send from bag') : source === 'reward' ? text('用券寄出', 'Send with voucher') : text(`寄出 · ${cost} 邮资`, `Send · ${cost} postage`)}
          </button>}
        </div>}
        {(error || fundingHint || goalGift || showPayment && otherFree) && <div className="gs-form-status flex flex-wrap items-center justify-between gap-x-2" role="status">
          {error || fundingHint || (goalGift ? text('首次免费放入，不扣邮资或背包。', 'No postage or bag items used for your first contribution.') : '')}
          {showPayment && otherFree && <button className="min-h-11 text-sky-deep" type="button" onClick={freeChoices}>{text('换免费心意', 'Choose a free gift')}</button>}
        </div>}
        {error && permissionError && service && <GiftRecordAction code={permissionError} zh={zh} retry={() => {
          setError(''); setPermissionError(undefined); void service.refresh()
        }} />}
        {onInvite && !pauseOffers && !checkingPayment && !affordable && acceptsPostage(gift) && quantity === 1 && returnPostage === 0 && <button className="gs-invite-inline" disabled={busy || !!pendingIntent} onClick={openInvite}><TicketIcon aria-hidden />{text('邀友领券', 'Invite for a voucher')}<ArrowUpRightIcon aria-hidden /></button>}
        </> : <div className="flex items-center gap-3"><p className="gs-outcome flex-1" role="status">{note ? text('附言已保留，选一件礼物后可继续。', 'Your note is saved. Choose a gift to continue.') : text('先选一件礼物。', 'Choose a gift to begin.')}</p>{(note || preferred) && <button className="min-h-11 shrink-0 px-1 text-[13px] text-ink-soft" onClick={discard}>{text('取消赠礼', 'Cancel gift')}</button>}</div>}
      </section>}
      {!locked && compact && !compactConfirm && <div className="gs-compact-footer">
        {!service && <span>{text('本机虚拟赠礼 · 无真实扣费', 'Local virtual gifts · No real charge')}</span>}
        <button className="ml-auto" disabled={busy || !!pendingIntent} onClick={() => expand('receipts')}>{text('礼物记录', 'Gift records')}<ArrowUpRightIcon aria-hidden /></button>
      </div>}
    </>
  } else if (tab === 'bag') {
    const bagItems = browseCatalog.filter(item => (state.inventory[item.id] ?? 0) > 0)
    content = <section className="gs-content-scroll scroll-quiet">
      <div className="gs-section-heading"><span className="gs-eyebrow">MY COLLECTION</span><h2>{text('我的礼物背包', 'My gift collection')}</h2><p>{text('已有的物件，可以继续捎给牵挂的对象。', 'Send something you already have to someone you care about.')}</p></div>
      {balanceReady && <>
      {returnPostage > 0 && <div className="gs-postage"><TicketIcon /><div><small>RETURN POSTAGE</small><h3>{text('基础赠礼券', 'Gift voucher')} ×{returnPostage}</h3><p>{text('可寄一件不超过 8 邮资的基础礼物。', 'Send one basic gift worth up to 8 postage.')}</p><button onClick={() => { setTab('catalog'); updateDraft({ source: 'reward', quantity: 1, giftId: null }); setCategory('care'); setFilter('all'); setQuery('') }}>{text('挑一件寄出', 'Choose a gift')}<ArrowUpRightIcon /></button></div></div>}
      <div className="gs-bag-list">{bagItems.map(item => <button className="gs-bag-item" key={item.id} onClick={() => choose(item, true)}><span className={'gs-mini-art gs-tint-' + item.category}><GiftIcon id={item.id} /></span><span><b>{nameOf(item)}</b><small>{effectLabel(item)}</small></span><em>×{state.inventory[item.id]}</em><ArrowUpRightIcon /></button>)}</div>
      {!bagItems.length && !returnPostage && <div className="gs-empty"><BackpackIcon /><h3>{text('背包还有很多位置', 'Room for more gifts')}</h3><p>{text('先挑一份免费心意，或与朋友一起完成一个目标。', 'Choose a free thought or create something with friends.')}</p><button onClick={() => openTab('catalog')}>{text('去挑礼物', 'Find a gift')}</button></div>}
      <p className="gs-local-note">{service ? text('体验赠礼保存在当前账号的空间。', 'Your trial gifts stay in this account’s space.') : text('体验赠礼保存在当前账号的本机空间。', 'Your trial gifts stay in this account’s local space.')}</p>
      </>}
    </section>
  } else if (tab === 'goals') {
    const goals: { kind: 'home' | 'album'; cn: string; en: string; desc: string; english: string; marker: string }[] = [
      { kind: 'home', cn: '一起搭一处住所', en: 'Build a place together', desc: '你添一扇窗，我留一盏灯，每个部件都保留一份贡献。', english: 'A window from you, a light from me. Each contribution stays.', marker: 'A PLACE TO STAY' },
      { kind: 'album', cn: '一起做一份记忆', en: 'A memory made together', desc: '每人捎一句话，把大家的贡献合成一份共同记忆。', english: 'Everyone adds a few words to a shared keepsake.', marker: 'SHARED MEMORY' },
    ]
    content = <section className="gs-content-scroll scroll-quiet">
      {!playRelease && <div className="gs-section-heading"><span className="gs-eyebrow">SOMETHING WE MAKE</span><h2>{text('给心愿，找个同行人', 'Find someone to share a wish')}</h2><p>{text('从一个具体的愿望开始，看看大家能一起留下什么。', 'Start with a wish and see what you can make together.')}</p></div>}
      {onOpenGoal && ownGoals.length > 0 && <div className="gs-existing-goals"><h3>{text('继续我们的心愿', 'Continue a shared wish')}</h3>{ownGoals.slice().reverse().map(goal => <button key={goal.id} onClick={() => onOpenGoal(goal.id)}><span className="gs-existing-symbol">{goal.kind === 'flight' ? <SparkleIcon /> : goal.kind === 'home' ? <HouseSimpleIcon /> : <ImageIcon />}</span><span><b>{goal.kind === 'flight' ? text('一起点灯', 'Light a wish') : goals.find(item => item.kind === goal.kind)?.[zh ? 'cn' : 'en']}</b><small>{text('发起于', 'Started')} {new Date(goal.createdAt).toLocaleDateString(zh ? 'zh-CN' : 'en')}</small></span><ArrowUpRightIcon /></button>)}</div>}
      {!playRelease && <>
        {goals.map(goal => <button className={'gs-goal-card gs-goal-' + goal.kind} key={goal.kind} onClick={() => onGoal(goal.kind)}><small>{goal.marker}</small><span className="gs-goal-symbol">{goal.kind === 'home' ? <HouseSimpleIcon /> : <ImageIcon />}</span><h3>{zh ? goal.cn : goal.en}</h3><p>{zh ? goal.desc : goal.english}</p><span className="gs-goal-open">{text('开始一个共同目标', 'Start a shared wish')}<ArrowUpRightIcon /></span></button>)}
        <p className="gs-local-note">{service ? text('发起前可以预览公开内容。朋友投稿通过你的审核后，才计入完成进度。', 'Preview what you share before starting. Contributions count toward progress after you approve them.') : text('发起前预览公开内容。每份贡献计入同一个目标。', 'Preview what you share before starting. Every contribution joins the same goal.')}</p>
      </>}
    </section>
  } else if (tab === 'received') {
    content = <section className="gs-content-scroll scroll-quiet">
      <div className="gs-section-heading"><h2>{text('收到的礼物', 'Received gifts')}</h2><p>{text(`来自${target.name}的剧情回礼`, `Story gifts from ${target.name}`)}</p></div>
      {balanceReady && <>
      {service && service.receivedStatus !== 'ready' && <p className="gs-form-status" role="status">{service.receivedStatus === 'loading' ? text('正在读取来礼…', 'Loading received gifts…') : giftServiceMessage(service.receivedError, zh)}{service.receivedStatus === 'error' && <GiftRecordAction code={service.receivedError} zh={zh} retry={() => void service.refresh()} />}</p>}
      {received.length ? <div className="gs-receipt-list">{received.map(item => {
        const first = item.lines[0]
        return <button type="button" className="gs-receipt-row" key={item.id} onClick={() => onReceived?.(item.id)} disabled={!onReceived}>
          <span className={'gs-mini-art gs-tint-' + first.snapshot.category}><GiftIcon id={first.giftId}/></span>
          <span><b>{nameOf(first.snapshot)}{first.quantity > 1 && ` ×${first.quantity}`}</b><small>{item.note || new Date(item.createdAt).toLocaleDateString(lang)}</small></span>
          <em>{item.openedAt == null ? text('待拆', 'Unopened') : item.placement === 'space' ? text('已陈列', 'On display') : text('已拆开', 'Opened')}<ArrowUpRightIcon/></em>
        </button>
      })}</div> : (!service || service.receivedStatus === 'ready') && <div className="gs-empty"><PresentIcon/><h3>{text('还没有收到来礼', 'No gifts received yet')}</h3><p>{text('收到的剧情回礼会保存在这里。', 'Gifts received in this story will appear here.')}</p></div>}
      </>}
    </section>
  } else {
    content = <section className="gs-content-scroll scroll-quiet">
      <div className="gs-section-heading"><span className="gs-eyebrow">GIFTS THAT STAY</span><h2>{text('寄出的礼物', 'Sent gifts')}</h2><p>{text('寄给', 'To ')}{target.name} · {worldName}</p></div>
      {balanceReady && (receipts.length ? <div className="gs-receipt-list">{receipts.slice().reverse().map(receiptRow)}</div> : <div className="gs-empty"><PackageIcon /><h3>{text('还没有寄出礼物', 'No gifts sent yet')}</h3><p>{text('一句祝愿、一件小物，都可以从这里留下。', 'Begin with a small object and a few words.')}</p><button onClick={() => openTab('catalog')}>{text('挑第一份心意', 'Choose a first gift')}</button></div>)}
    </section>
  }

  const tabs: { id: StudioTab; cn: string; en: string; icon: typeof PresentIcon }[] = [
    { id: 'catalog', cn: '挑礼物', en: 'Gifts', icon: PresentIcon },
    { id: 'bag', cn: '背包', en: 'My bag', icon: BackpackIcon },
    { id: 'goals', cn: '一起完成', en: 'Together', icon: SparkleIcon },
    { id: 'receipts', cn: '已寄出的', en: 'Sent', icon: PackageIcon },
    { id: 'received', cn: '收到的', en: 'Received', icon: PresentIcon },
  ]
  const visibleTabs = playRelease && !ownGoals.length ? tabs.filter(item => item.id !== 'goals') : tabs
  return <div ref={root} lang={zh ? 'zh-CN' : 'en'} className={'gift-studio' + (large ? ' gs-large' : '') + (compact ? ' gs-compact' + (compactConfirm ? ' gs-compact-confirm' : ' gs-compact-choose') : '')} role={inContext ? undefined : 'dialog'} aria-modal={inContext ? undefined : true} aria-label={text(`给${target.name}挑礼物`, `Gifts for ${target.name}`)} onKeyDown={event => {
    if (showSupport) return
    if (event.key === 'Escape' && !event.nativeEvent.isComposing && event.keyCode !== 229) {
      event.preventDefault(); event.stopPropagation()
      if (busy || lock.current) return
      if (confirmedId) setConfirmedId(null)
      else closeCurrent()
    }
    if (event.key === 'Tab' && !inContext) {
      const controls = Array.from(root.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),[tabindex="0"]') ?? [])
        .filter(control => control.getClientRects().length > 0)
      const first = controls[0]
      const last = controls[controls.length - 1]
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
      if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
    }
  }}>
    <header inert={showSupport} className="gs-header"><button className="gs-back" disabled={busy} onClick={closeCurrent} aria-label={text('返回', 'Back')}><ArrowLeftIcon /></button><div><h1>{confirmed ? text('寄件回执', 'Parcel receipt') : compactConfirm ? text('确认这份心意', 'Ready to send') : compact ? text('送礼物', 'Send a gift') : text(`给${target.name}挑礼物`, `A gift for ${target.name}`)}</h1>{compact && <p className="gs-compact-recipient">{target.name} · {worldName}</p>}</div>
      {onInvite && !confirmed && !pauseOffers ? <button className="gs-credit gs-credit-action" disabled={busy || !!pendingIntent} onClick={openInvite} aria-label={text(`${service?'邮资':'试用邮资'} ${postageLabel}，基础赠礼券 ${voucherLabel} 张，邀友领券`, `${postageLabel} ${service?'postage':'trial postage'}, ${voucherLabel} gift vouchers. Invite for a voucher`)}>
        <b>{postageLabel}</b><small>{text(service?'邮资':'试用邮资',service?'Postage':'Trial postage')}</small><span className="gs-credit-link"><span>{text(`券 ${voucherLabel} · 邀友领券`, `${voucherLabel} vouchers · Invite`)}</span><ArrowUpRightIcon aria-hidden /></span>
      </button> : <span className="gs-credit"><b>{postageLabel}</b><small>{text(service?'邮资':'试用邮资',service?'Postage':'Trial postage')}</small></span>}
    </header>
    {!confirmed && !compact && <div className="gs-context"><img src={worldPreview(target.world, night)} alt="" /><span>{target.name}<small>{worldName}</small></span><em>{service ? text('虚拟寄送', 'Virtual delivery') : text('虚拟寄送 · 无真实扣费', 'Virtual gifts · No real charge')}</em></div>}
    <main inert={showSupport} className={'gs-main gs-view-' + tab}>
      {service && service.status !== 'ready' && !browsingFree && !(locked && (tab === 'catalog' || compact)) && <div className="gs-form-status mx-4 mb-2 shrink-0" role="status">
        {service.status === 'loading' || checkingFree
          ? text('正在读取礼物…', 'Loading gifts…') : giftServiceMessage(service.error, zh)}
        {service.status === 'error' && !checkingFree && <div className="mt-2">
          <GiftRecordAction choosing={!!needsRecords && tab === 'catalog' && (!compact || compactSource === 'for-them')}
            code={service.error} zh={zh} retry={() => void service.refresh()} />
        </div>}
      </div>}
      {browsingFree && !compact && <p className="gs-form-status mx-4 shrink-0">{text('可以先挑选免费心意。背包和其他礼物需要查看账号记录。', 'Browse free gifts first. Your bag and other gifts use account records.')}</p>}
      {content}
    </main>
    {!confirmed && !compact && <nav inert={showSupport} className="gs-bottom-nav" style={{gridTemplateColumns: `repeat(${visibleTabs.length}, minmax(0,1fr))`}} aria-label={text('礼物中心', 'Gift centre')}>{visibleTabs.map(item => <button key={item.id} disabled={busy || !!pendingIntent} aria-current={tab === item.id ? 'page' : undefined} onClick={() => openTab(item.id)}><item.icon weight={tab === item.id ? 'fill' : 'regular'} /><span>{zh ? item.cn : item.en}</span></button>)}</nav>}
    {showSupport && <SafetySupport lang={lang} onClose={closeSupport} />}
  </div>
}
