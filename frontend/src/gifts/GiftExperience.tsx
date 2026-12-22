import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useI18n, isZh } from '../i18n'
import { IllustratedJourney } from './IllustratedJourney'
import { compatibleJourney } from '../serviceGiftPhotos'
import { PostalFlight } from '../post/PostalFlight'
import { NightCtx, fxPrefs, useStatusTone } from '../ui'
import { GiftStudio } from './GiftStudio'
import { GoalComposer, GiftGoalView } from './GiftGoals'
import { rememberGiftGoal, saveGiftPhoto } from './store'
import type { GiftTarget, GiftReceipt, GiftOpenOptions, GoalKind } from './types'
import { giftPhotoMessage, useGiftService } from './giftServiceContext'
import { MediaError } from '../serviceMedia'
import { AlbumError, listAlbums } from '../serviceAlbums'
import { isPlayRelease } from '../commerce/freePlay'
import type {ReferralContext} from '../serviceReferrals'
import type {GiftGoalLink} from './types'
import { useNativeBack } from '../mobile/back'
import { ContextSheet } from '../mobile/ContextSheet'
import '../post/star-post.css'
import './integration.css'

export function GiftExperience(props:Parameters<typeof ScopedGiftExperience>[0]){return <ScopedGiftExperience key={JSON.stringify([props.owner,props.serviceContext?.accountId,props.serviceContext?.sessionId,props.target.identity??props.target.id])} {...props}/>}

function ScopedGiftExperience({ owner, target, onClose, onVisitSpace, onBackToChat, onInvite, onPurchase, initialGoal, initialTab, initialGift, initialReceipt, initialSource, initialPresentation = 'full', onQuickSent, onReceipt, onReceived, onAdopt, adopted, large=false,serviceContext,onServiceAdopted }: {
  owner: string
  target: GiftTarget
  onClose: () => void
  onVisitSpace?: (receipt?: GiftReceipt) => void
  onBackToChat?: () => void
  onInvite?: () => void
  onPurchase?: () => void
  initialGoal?: string
  initialTab?: GiftOpenOptions['tab']
  initialGift?: string
  initialReceipt?: string
  initialSource?: GiftOpenOptions['source']
  initialPresentation?: 'compact' | 'full'
  onQuickSent?: (receipt: GiftReceipt) => void
  onReceipt?: (receipt: GiftReceipt) => void
  onReceived?: (id: string) => void
  onAdopt?: (goalId: string, seat: number, text: string) => void
  adopted?: string[]
  large?: boolean
  serviceContext?:ReferralContext
  onServiceAdopted?:()=>void
}) {
  const { lang } = useI18n()
  const zh = isZh(lang)
  const night = useContext(NightCtx)
  const service = useGiftService()
  const unavailable = () => setNotice(zh ? '这项能力尚未接通，暂时无法完成。' : 'This feature is not connected yet.')
  const [composer, setComposer] = useState<GoalKind | null>(null)
  const [goal, setGoal] = useState(initialGoal ?? '')
  const [serviceGoals,setServiceGoals]=useState<GiftGoalLink[]>([])
  const [watch, setWatch] = useState<GiftReceipt | null>(null)
  const [illustrated, setIllustrated] = useState(false)
  const journeyRevision = useRef(0)
  const closeJourney = () => { journeyRevision.current++; setWatch(null) }
  const [notice, setNotice] = useState('')
  const [photoBusy, setPhotoBusy] = useState(false)
  const [capture, setCapture] = useState<{ owner: string; revision: number; id: string; src: string } | null>(null)
  const photoOperation = useRef(false), mounted = useRef(true)
  const photoOwner = useRef(owner); photoOwner.current = owner
  const photoService = useRef(service?.photos); photoService.current = service?.photos
  const watchPhoto = useRef<{version:number;revision:number;replacing:boolean} | null>(null)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => { closeJourney(); setNotice(''); setCapture(null) }, [owner, service?.photos?.revision, service?.photos?.save])
  const waiting = capture && service?.photos?.reviewStatus?.[capture.id] === 'MEDIA_REVIEW_PENDING'
  useEffect(() => {
    if (!photoBusy && !waiting) setCapture(null)
  }, [photoBusy, waiting])
  function photoNotice(error: unknown) {
    const code = error instanceof Error && 'code' in error ? String(error.code) : undefined
    // The receipt follows the live review. A separate toast would outlive the decision.
    if (code === 'MEDIA_REVIEW_PENDING') return error instanceof MediaError && error.reviewMediaId ? '' : giftPhotoMessage(undefined, zh)
    return giftPhotoMessage(code, zh)
  }
  async function watchJourney(receipt: GiftReceipt, still = fxPrefs.calm) {
    if (!service) { setIllustrated(still); setWatch(receipt); return }
    const photos = service.photos
    if (!photos || photoOperation.current) return
    const revision = ++journeyRevision.current
    const current = () => revision === journeyRevision.current && mounted.current && photoOwner.current === owner && photoService.current?.save === photos.save && photoService.current.revision === photos.revision
    photoOperation.current = true; setPhotoBusy(true); setNotice('')
    try {
      if (photos.pending(receipt.id) && photos.reviewStatus?.[receipt.id] !== 'MEDIA_REVIEW_PENDING') {
        await photos.retry(receipt.id)
        if (current()) setNotice(zh ? '这次投递留影已保存。' : 'Your arrival photo is saved.')
      } else {
        const fresh = await service.readDelivery(receipt.id)
        if (!current()) return
        if (fresh.id !== receipt.id || fresh.target.identity !== receipt.target.identity || fresh.target.world !== receipt.target.world)
          throw new MediaError(409, 'JOURNEY_UNAVAILABLE')
        if (fresh.status !== 'arrived') throw new MediaError(409, 'DELIVERY_NOT_ARRIVED')
        if (!compatibleJourney(fresh)) throw new MediaError(409, 'JOURNEY_UNAVAILABLE')
        const photo = still ? null : await photos.prepare(fresh)
        if (current()) {
          watchPhoto.current = photo ? { version: photo.version, revision: photos.revision, replacing: !!photo.photo } : null
          setIllustrated(still)
          setWatch(fresh)
        }
      }
    } catch (error) {
      if (current() && !(error instanceof DOMException && error.name === 'AbortError')) setNotice(photoNotice(error))
    } finally { photoOperation.current = false; if (mounted.current) setPhotoBusy(false) }
  }
  async function saveJourney(receipt: GiftReceipt, photo: string) {
    const photos = service?.photos
    if (!photos || !watchPhoto.current || watchPhoto.current.revision !== photos.revision) return
    const current = () => mounted.current && photoOwner.current === owner && photoService.current?.save === photos.save && photoService.current.revision === photos.revision
    photoOperation.current = true; setPhotoBusy(true)
    if (current()) {
      setCapture({ owner, revision: photos.revision, id: receipt.id, src: photo })
      setNotice('')
    }
    try {
      await photos.save(receipt.id, watchPhoto.current.version, photo, watchPhoto.current.revision)
      if (current()) setNotice('')
    } catch (error) {
      if (current() && !(error instanceof DOMException && error.name === 'AbortError')) setNotice(photoNotice(error))
    } finally { photoOperation.current = false; if (mounted.current) setPhotoBusy(false) }
  }
  // Keep the frame and Studio mounted while expanding; initial gift props must
  // not run again and overwrite the in-progress quantity, note or payment source.
  const [contextSession] = useState(initialPresentation === 'compact')
  const [compact, setCompact] = useState(initialPresentation === 'compact')
  // The quick gift sheet has no wish history. Defer this read until it is visible.
  const skipHistory = isPlayRelease() && compact && !goal
  useEffect(() => {
    if (!serviceContext || skipHistory) return
    const controller = new AbortController()
    void listAlbums(serviceContext, controller.signal).then(items => {
      if (!controller.signal.aborted) setServiceGoals(items.filter(item => item.personId === target.identity)
        .map(item => ({ id: item.id, target, kind: item.kind ?? 'album', createdAt: Date.parse(item.createdAt) })))
    }).catch(error => {
      if (controller.signal.aborted) return
      if (isPlayRelease() && error instanceof AlbumError && error.code === 'FEATURE_DISABLED') {
        setServiceGoals([])
        return
      }
      setNotice(zh ? '共同心愿暂时无法读取，请稍后重开。' : 'Shared wishes could not be loaded. Please reopen shortly.')
    })
    return () => controller.abort()
  }, [serviceContext?.accountId, serviceContext?.sessionId, target.identity, goal, skipHistory])
  const [busy, setBusy] = useState(false)
  const closeLayer = () => {
    if (busy) return
    if (watch) closeJourney()
    else if (goal) { setGoal(''); setNotice('') }
    else if (composer) setComposer(null)
    else if (contextSession && !compact) setCompact(true)
    else onClose()
  }
  const nativeBackRoot = useRef<HTMLDivElement>(null)
  const detailed = !!composer || !!goal || !!watch
  const wasDetailed = useRef(detailed)
  useLayoutEffect(() => {
    const returning = wasDetailed.current && !detailed
    wasDetailed.current = detailed
    if (!returning) return
    const frame = requestAnimationFrame(() => {
      const button = nativeBackRoot.current?.querySelector<HTMLButtonElement>('.gs-back')
      if (button && !button.disabled && !button.closest('[hidden], [inert]') && button.getClientRects().length) {
        button.focus({ preventScroll: true })
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [detailed])
  useNativeBack(() => {
    if (watch) closeJourney()
    else if (goal) { setGoal(''); setNotice('') }
    else if (composer) setComposer(null)
    else return false
    return true
  }, detailed, 30, nativeBackRoot)
  useStatusTone(watch || night ? 'light' : 'dark')
  const studio = <GiftStudio owner={owner} target={target} initialTab={initialTab} initialGift={initialGift} initialReceipt={initialReceipt} initialSource={initialSource} onReceipt={receipt => {
        onReceipt?.(receipt)
        if (compact && contextSession && receipt.status !== 'delivery_failed') (onQuickSent ?? onClose)(receipt)
      }} onReceived={onReceived} onClose={closeLayer} onVisitSpace={onVisitSpace} onBackToChat={onBackToChat} onInvite={onInvite} onPurchase={onPurchase} large={large}
        compact={compact} inContext={contextSession} onExpand={() => setCompact(false)} onBusyChange={setBusy}
        capture={capture && capture.owner === owner && capture.revision === service?.photos?.revision && (photoBusy || waiting) ? capture : undefined}
        serviceGoals={serviceContext?serviceGoals:undefined} onGoal={kind=>{if(service&&!serviceContext){unavailable();return};setComposer(kind)}} onOpenGoal={service&&!serviceContext ? unavailable : setGoal} onWatch={receipt => void watchJourney(receipt)} watchBusy={photoBusy} />
  return <div ref={nativeBackRoot} className={'gift-experience' + (contextSession ? ' gift-experience-context' : '')} aria-label={zh ? '赠礼与共同心愿' : 'Gifts and shared wishes'}>
    <div hidden={detailed}>
      {contextSession ? <ContextSheet label={zh ? `给${target.name}送礼物` : `A gift for ${target.name}`} className="gift-context-sheet" expanded={!compact} closeDisabled={busy} onClose={closeLayer}>{studio}</ContextSheet> : studio}
    </div>
    {composer && <GoalComposer target={target} initialKind={composer} serviceContext={serviceContext} onClose={() => setComposer(null)} onCreated={created => {
      setComposer(null)
      setGoal(created.id)
      if(!serviceContext)void rememberGiftGoal(owner, target, created).catch(() => setNotice(zh ? '共同心愿已创建，请保留分享地址。' : 'The shared wish was created. Keep its share link.'))
    }} />}
    {goal && <GiftGoalView id={goal} owner={owner} adopted={adopted} onAdopt={onAdopt} serviceContext={serviceContext} onServiceAdopted={onServiceAdopted} onClose={() => { setGoal(''); setNotice('') }} />}
    {watch && <div className="gift-journey">
      <header>
        <button onClick={closeJourney}>‹ {zh ? '返回寄件记录' : 'Back to parcel'}</button>
        {illustrated
          ? <button disabled={photoBusy} onClick={() => void watchJourney(watch, false)}>{zh ? '观看 3D' : 'Watch 3D'}</button>
          : <button onClick={() => { watchPhoto.current = null; setIllustrated(true) }}>{zh ? '静态插画' : 'Illustrations'}</button>}
      </header>
      <div className="pp-game gift-journey-stage">{illustrated
        ? <IllustratedJourney world={watch.target.world} giftId={watch.lines[0].giftId}
            name={zh ? watch.lines[0].snapshot.name : watch.lines[0].snapshot.en} zh={zh} onClose={closeJourney}/>
        : <PostalFlight active illustrations zh={zh}
        calm={fxPrefs.calm}
        key={watch.id} world={watch.target.world} night={night} items={watch.lines.map(line => ({ giftId: line.giftId, quantity: line.quantity }))}
        name={zh ? watch.lines[0].snapshot.name : watch.lines[0].snapshot.en}
        captureMode={service ? watchPhoto.current ? watchPhoto.current.replacing ? 'replace' : 'new' : 'none'
          : watch.deliveryPhoto ? 'replace' : 'new'}
        onLand={(photo, captureFailed) => {
          closeJourney()
          if (service) {
            if (!watchPhoto.current) return
            if (photo) void saveJourney(watch, photo)
            else if (captureFailed) setNotice(zh ? '这次投递留影未能生成，可以重新观看旅途。' : 'This arrival photo could not be captured. You can watch the journey again.')
          } else if (photo) void saveGiftPhoto(owner, watch.id, photo).catch(() => setNotice(zh ? '寄件回执已保存，这次投递留影未能存入本机。' : 'Your receipt is saved, but the arrival photo could not be stored.'))
        }} />}</div>
    </div>}
    {notice && <p className="gift-integration-notice" role="status">{notice}</p>}
  </div>
}
