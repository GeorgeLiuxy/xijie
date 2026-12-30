import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowUpRight, BookOpenText, Eye, FilmStrip, Globe, Pause, Play, SpeakerHigh, SpeakerSlash, UsersThree } from '@phosphor-icons/react'
import { isZh, useI18n, WORLD_IDS, type WorldId } from '../i18n'
import type { Memory, Person } from '../model'
import type { MemoryService } from '../serviceMemories'
import { Lens } from '../fx'
import { I, NightCtx, Sheet, Toast, haptic, useStatusTone } from '../ui'
import { useNativeBack } from '../mobile/back'
import { useWorldMedia } from './useWorldMedia'
import { ResidenceGift } from '../gifts/ResidenceGift'
import {StoryControls} from './StoryControls'
import type {ReferralContext} from '../serviceReferrals'
import type {StoryBranch} from '../serviceStoryControls'
import { DAY_WORLD_SCENES, mediaRoot, worldPreview } from '../worlds'
import tideNear from '../study/assets/tide/threshold-close.webp'
import islesNear from '../study/assets/isles/threshold-close.webp'
import './world-view.css'
import { Panorama } from './Panorama'
import { daylightWeights } from './panoramaMath'
import { WorldJournal } from './WorldJournal'
import { useWorldTheme, type WorldVisit } from './worldTheme'
import { WorldClock, useWorldClock } from './WorldClock'
import { useWorldAmbience } from './useWorldAmbience'
import { sceneTitles } from './sceneTitles'
import courtyardScore from './music/courtyard.mp3'
import tideScore from './music/tide.mp3'
import islesScore from './music/isles.mp3'
import { useWorldHotspot } from './useWorldHotspot'
import './world-panorama.css'

const scores = { courtyard: courtyardScore, tide: tideScore, isles: islesScore }

const places = {
  courtyard: {
    far: DAY_WORLD_SCENES.courtyard, near: DAY_WORLD_SCENES.courtyard,
    place: sceneTitles.courtyard, seat: ['檐下 · 茶桌', 'Under the eaves'],
    invitation: ['坐到桌边', 'Sit by the table'],
    line: ['雨停了。\n在这儿坐一会儿。', 'The rain has stopped.\nStay for a while.'],
  },
  tide: {
    far: worldPreview('tide', false), backup: DAY_WORLD_SCENES.tide, near: tideNear,
    place: sceneTitles.tide, seat: sceneTitles.cabin,
    invitation: ['走进船舱', 'Step aboard'],
    line: ['渡口的灯亮着。\n这里不必赶路。', 'A lantern by the water.\nThere is no hurry.'],
  },
  isles: {
    far: worldPreview('isles', false), backup: DAY_WORLD_SCENES.isles, near: islesNear,
    place: sceneTitles.isles, seat: ['云间 · 长椅', 'The platform bench'],
    invitation: ['到长椅旁坐坐', 'Sit by the bench'],
    line: ['云从桥下经过。\n在这里，停一停。', 'Clouds pass beneath the bridge.\nRest here a moment.'],
  },
} as const

// Boarding changes the background. Approaching the journal only moves the camera.
export type WorldPlaceView = { aboard?: boolean; near?: boolean; personId?: number; memoryId?: number; quiet?: boolean; film?: boolean }
export type WorldViewProps = {
  visit?: WorldVisit
  onAtlas?: () => void
  backToAtlas?: boolean
  onSwitchWorld?: (id: WorldId) => void
  /** Guest visits are public scenery only. An invitation can return to its host instead of sign-in. */
  guest?: boolean
  guestReturnLabel?: string
  world: WorldId; people: Person[]; calm?: boolean
  view?: WorldPlaceView; onView: (view: WorldPlaceView) => void
  onBack: () => void; onOpen: (id: number) => void
  onTalk?: (id: number, memoryId?: number, backdrop?: string) => void; onGather?: () => void; onSeek: () => void
  memoryService?: MemoryService
  readPersonStory?: (person: Person, signal: AbortSignal) => Promise<string>
  onWriteMemory?: (id: number) => void
  serviceContext?:ReferralContext
  onStory?:(personId:number,branch?:StoryBranch)=>void
  giftOwner?: string
  onGiftReceipt?: (personId: number, receiptId: string) => void
}

/** The route owns the selected person, viewpoint and memory so a conversation can return here. */
export function WorldView({ world, people, calm = false, visit, view, onView, onBack, onAtlas, backToAtlas, onSwitchWorld, onOpen, onTalk, onGather, onSeek, guest = false, guestReturnLabel, memoryService, readPersonStory, onWriteMemory, serviceContext, onStory, giftOwner, onGiftReceipt }: WorldViewProps) {
  const { t, lang } = useI18n()
  const zh = isZh(lang)
  const night = useContext(NightCtx)
  const place = places[world]
  const word = (pair: readonly [string, string]) => pair[zh ? 0 : 1]
  const residents = useMemo(() => guest ? [] : people.filter(person => person.world === world), [guest, people, world])
  // A default face in the scenery doesn't mean the visitor chose that person's journal.
  const journalOwner = view?.personId === undefined
    ? (residents.length === 1 ? residents[0] : undefined)
    : residents.find(person => person.id === view.personId)
  const active = journalOwner ?? residents[0]
  const firstMemory = journalOwner?.memories[0]
  const selectedMemory = view?.personId !== undefined && view.personId !== active?.id
    ? undefined : active?.memories.find(item => item.id === view?.memoryId)
  // A second opening of the same record needs a fresh authorization decision.
  // Keep the attempt stable across clock ticks, but never reuse it after leaving.
  const attempt = useMemo(() => ({ service: memoryService, person: active?.serverId, item: selectedMemory, id: view?.memoryId }),
    [memoryService, active?.serverId, view?.personId, view?.memoryId, selectedMemory?.serverId, selectedMemory?.personServerId, selectedMemory?.serverVersion])
  const [verifiedMemory, setVerifiedMemory] = useState<{ attempt: typeof attempt; value: Memory } | null>(null)
  const [notice, setNotice] = useState<'read' | 'unavailable' | null>(null)
  const current = useRef({ attempt, view, onView })
  current.current = { attempt, view, onView }
  const localPreview = !memoryService && !active?.serverId && !selectedMemory?.serverId
  const memory = localPreview ? selectedMemory
    : verifiedMemory?.attempt === attempt ? verifiedMemory.value : undefined
  useEffect(() => {
    setVerifiedMemory(null)
    const { service, person, item } = attempt
    if (attempt.id === undefined || localPreview) return
    setNotice(null)
    let live = true
    async function verify() {
      let result: Memory | undefined
      if (service && person && item?.serverId && (!item.personServerId || item.personServerId === person)) {
        try { result = await service.read(person, item) } catch { /* A failed read cannot authorize cached text. */ }
      }
      if (!live || current.current.attempt !== attempt) return
      if (result && result.id === attempt.id && result.serverId === item?.serverId && (!result.personServerId || result.personServerId === person)
        && (result.serverVersion ?? 0) >= (item?.serverVersion ?? 0)) {
        setVerifiedMemory({ attempt, value: result })
      } else {
        setNotice('read')
        current.current.onView({ ...current.current.view, memoryId: undefined })
      }
    }
    void verify()
    return () => { live = false }
  }, [attempt, localPreview])
  const near = (view?.near ?? false) || !!memory
  const quiet = view?.quiet ?? false
  const [sheet, setSheet] = useState<'people' | 'memories' | 'about' | 'story' | 'worlds' | null>(null)
  const [failed, setFailed] = useState<Record<string, boolean>>({})
  const [cupPoint, setCupPoint] = useState({ x: '49%', y: '66%' })
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 2500)
    return () => clearTimeout(timer)
  }, [notice])
  const unavailable = () => setNotice('unavailable')
  const gather = () => onGather ? onGather() : unavailable()
  const root = useRef<HTMLDivElement>(null)
  const session = useRef<WorldVisit>(visit ?? {}).current
  const { theme, unavailable: panoramaUnavailable, onFailure } = useWorldTheme(session)
  const aboard = world === 'tide' && (!!view?.aboard || near)
  const scene = aboard ? 'cabin' : world
  const scenery = theme?.scenes[scene]
  const [panoramaReady, setPanoramaReady] = useState(false)
  const film = world === 'courtyard' && !!view?.film
  const immersive = panoramaReady && !film
  const [guide, setGuide] = useState(!view?.near && !view?.aboard && !session.theme && !session.guide?.seen)
  useEffect(() => {
    if (!guide || !immersive) return
    if (session.guide) session.guide.seen = true
    if (quiet || near || aboard || sheet) { setGuide(false); return }
    const timer = window.setTimeout(() => setGuide(false), 2400)
    return () => clearTimeout(timer)
  }, [guide, immersive, quiet, near, aboard, sheet, session])
  const [resetKey, setResetKey] = useState(0)
  const [clockOpen, setClockOpen] = useState(!!session.guide?.clockOpen)
  const showClock = (open: boolean) => {
    if (session.guide) session.guide.clockOpen = open
    setClockOpen(open)
    setGuide(false)
  }
  const clockTime = useRef(session.clock ?? {}).current
  const clock = useWorldClock(clockTime, !!sheet || !!memory || !immersive, calm)
  function talk(id: number, memoryId?: number) {
    if (!onTalk) return unavailable()
    // Carry only the selected light into this visit's chat. Leave the clock,
    // camera and sound in the world, and never add them to a message.
    if (!immersive || !scenery || (clockTime.manualHour === undefined && !clockTime.followDeviceTime)) {
      return onTalk(id, memoryId)
    }
    const weights = daylightWeights(clockTime.manualHour ?? clock.hour)
    const phase = (['day', 'sunset', 'night'] as const)[weights.indexOf(Math.max(...weights))]
    onTalk(id, memoryId, scenery.images[phase])
  }
  const hotspot = useWorldHotspot(root, immersive && !quiet && !near && !sheet)
  const approach = useRef<{ person: number; id: number; owner?: string; record?: string } | null>(null)
  const backButton = useRef<HTMLButtonElement>(null)
  const sheetOpener = useRef<HTMLElement | null>(null)
  const source = world === 'courtyard' ? `${mediaRoot ?? import.meta.env.BASE_URL}experience/courtyard-v2.mp4` : undefined
  // A visit starts with the original sound. Only an explicit choice can select
  // a bundled score, and a published track always owns the single audio player.
  const [scoreScene, setScoreScene] = useState<WorldId | null>(null)
  const offersScore = scene !== 'cabin' && !!scenery && !scenery.music
  const selectedScore = offersScore && scoreScene === scene ? scores[scene] : undefined
  const music = scenery?.music || selectedScore
  const soundtrack = music || source
  // Let the poster cover panorama startup. Fetch the film only on request or
  // if the published and bundled panoramas have both proved unavailable.
  const media = useWorldMedia({ src: soundtrack, calm, covered: immersive, autoVideo: film || panoramaUnavailable, suspended: !!sheet, ducked: !!memory })
  const ambience = useWorldAmbience(scene, clock.hour, !!sheet, !!memory, !!soundtrack)
  const audio = soundtrack ? media : ambience
  const soundLabel = audio.audioFailed ? (zh ? '重试声音' : 'Retry sound')
    : audio.audioOn ? (zh ? '关闭声音' : 'Mute')
    : music ? (zh ? '播放背景音乐' : 'Play background music')
    : immersive ? (zh ? '开启环境音' : 'Enable ambient sound') : (zh ? '听听这里' : 'Listen here')
  useStatusTone('light')

  useEffect(() => {
    const element = root.current
    if (!element || world !== 'courtyard') return
    const measure = () => {
      const width = element.clientWidth, height = element.clientHeight
      const scale = Math.max(width / 768, height / 1344)
      setCupPoint({ x: `${(width - 768 * scale) / 2 + 768 * scale * .495}px`, y: `${(height - 1344 * scale) / 2 + 1344 * scale * .665}px` })
    }
    const observer = new ResizeObserver(measure)
    observer.observe(element); measure()
    return () => observer.disconnect()
  }, [world])

  function stepBack() {
    approach.current = null
    if (quiet) { onView({ ...view, quiet: false }); return }
    if (view?.memoryId !== undefined) { onView({ ...view, memoryId: undefined }); return }
    if (near) { onView({ ...view, aboard: immersive && aboard, near: false, memoryId: undefined }); return }
    if (aboard) { onView({ ...view, aboard: false }); return }
    if (film && panoramaReady) { onView({ ...view, film: false }); return }
    onBack()
  }
  useNativeBack(() => { stepBack(); return true }, quiet || near || aboard || (film && panoramaReady), 10, root)
  function switchScenery() {
    approach.current = null
    // Use the original media controller in the gesture so playback is permitted.
    // Keep the panorama mounted, suspended at the visitor's chosen angle and hour.
    if (!film && media.videoPaused) media.toggleVideo()
    onView({ ...view, film: !film, quiet: false })
  }
  function enter() {
    const boarding = immersive && world === 'tide' && !aboard
    if (immersive && aboard && !near && !firstMemory) {
      // Show the journal itself. An empty journal and a journal with entries
      // from other residents must not leave the reader at an unexplained zoom.
      openSheet('memories')
      return
    }
    approach.current = immersive && aboard && !near && active && firstMemory ? {
      person: active.id, id: firstMemory.id, owner: active.serverId, record: firstMemory.serverId,
    } : null
    haptic(8)
    onView({ ...view, aboard: boarding || aboard, near: !boarding, quiet: false })
    backButton.current?.focus({ preventScroll: true })
  }
  function finishApproach() {
    const target = approach.current
    approach.current = null
    if (!target || !near || !aboard || sheet || quiet || view?.memoryId !== undefined) return
    if (active?.id === target.person && active.serverId === target.owner &&
        firstMemory?.id === target.id && firstMemory.serverId === target.record) openMemory(active, firstMemory)
  }
  function resetView() {
    approach.current = null
    if (near) onView({ ...view, aboard, near: false, memoryId: undefined })
    setResetKey(n => n + 1)
  }
  function openSheet(value: NonNullable<typeof sheet>) {
    approach.current = null
    sheetOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setSheet(value)
  }
  function closeSheet() {
    setSheet(null)
    requestAnimationFrame(() => { if (sheetOpener.current?.isConnected) sheetOpener.current.focus({ preventScroll: true }) })
  }
  function selectPerson(id: number) { onView({ ...view, personId: id, memoryId: undefined, near: true, quiet: false }); closeSheet() }
  function openMemory(person: Person, item: Memory) {
    onView({ ...view, near: true, quiet: false, personId: person.id, memoryId: item.id })
    if (sheet) closeSheet()
    else backButton.current?.focus({ preventScroll: true })
  }
  const backLabel = quiet ? (zh ? '继续漫游' : 'Show controls') : memory ? (zh ? '回到身旁' : 'Back to the place') : near ? (zh ? '回到远处' : 'Step back') : aboard ? (zh ? '回到渡口' : 'Back to the crossing') : t('common.back')
  const memoryIndex = memory && active ? active.memories.findIndex(item => item.id === memory.id) : -1
  // The first paint matches the 10:08 landing while WebGL initializes. If the
  // packaged panorama is missing, the original flat artwork is still available.
  const far = failed[place.far] && 'backup' in place ? place.backup : place.far
  const sceneFailed = !!failed[near ? place.near : far]
  const label = scenery && immersive && (!near || scene === 'cabin') ? word(scenery.title) : word(near ? place.seat : place.place)
  const caption = near && aboard ? (zh ? '船舱 · 手记' : 'Cabin journal') : label
  const line = aboard ? (zh ? '听一会儿，水轻轻拍在船边。' : 'Listen a moment. Water laps gently against the boat.')
    : word(place.line).replace('\n', zh ? '' : ' ')
  const invitation = aboard ? (zh ? '看看手记' : 'See the journal')
    : world === 'isles' ? (zh ? '靠近云桥' : 'Approach the bridge') : word(place.invitation)
  const seekLabel = guest ? guestReturnLabel || (zh ? '登录后寻找 TA' : 'Sign in to connect') : t('atlas.seek')
  function toggleQuiet() {
    approach.current = null
    onView({ ...view, quiet: !quiet })
    if (immersive && !quiet) root.current?.querySelector('canvas')?.focus({ preventScroll: true })
  }

  return <div ref={root} className="world-place" lang={lang} data-world={world} data-near={near} data-reading={!!memory} data-quiet={quiet} data-night={night}
    data-panorama-frame={(!film && !panoramaUnavailable) || immersive || undefined}
    data-panorama={immersive} data-scene={scene} data-theme-version={theme?.revision} data-journal={sheet === 'memories' || undefined}
    data-clock-folded={immersive && !clockOpen}
    onPointerDownCapture={guide ? () => setGuide(false) : undefined}
    onKeyDownCapture={guide ? () => setGuide(false) : undefined}
    onWheelCapture={guide ? () => setGuide(false) : undefined}
    onKeyDown={event => { if (event.key === 'Escape' && !event.defaultPrevented && !sheet) { event.preventDefault(); stepBack() } }}>
    <div className="visit-art" aria-hidden="true">
      {world === 'courtyard' ? <div className="visit-camera">
        {!failed[place.far] && <img className="visit-photo" src={place.far} alt="" onError={() => setFailed(current => ({ ...current, [place.far]: true }))} />}
        <video ref={media.videoRef} className={`visit-film ${media.videoReady && !media.videoFailed ? 'is-ready' : ''}`} src={source} poster={place.far} muted playsInline loop preload="none" />
      </div> : [far, place.near].map((src, index) => <div key={src} className={`visit-shot ${near === Boolean(index) ? 'is-visible' : ''}`}>
        {!failed[src] && <img className="visit-photo" src={src} alt="" onError={() => setFailed(current => ({ ...current, [src]: true }))} />}
      </div>)}
    </div>
    {scenery && <Panorama scene={scene} images={scenery.images} hour={clock.hour} season={clock.season} near={near}
      hotspot={scenery.hotspot} calm={calm} paused={!!memory || !!sheet || film} zh={zh} resetKey={resetKey}
      onPoint={hotspot.position} onReady={setPanoramaReady} onFailure={onFailure} onTap={toggleQuiet} onZoomOut={stepBack} onApproachEnd={finishApproach} />}
    <div className="visit-shade" /><div className="visit-reading-shade" />
    {soundtrack && <audio key={soundtrack} ref={media.audioRef} src={soundtrack} loop preload="none" />}

    <div className="visit-interface" inert={!!sheet || (immersive && quiet)}>
      <header className="visit-header">
        <button ref={backButton} className="visit-icon" onClick={stepBack} aria-label={backLabel}>
          {immersive ? <SceneIcon name={backToAtlas && !near && !aboard ? 'map' : 'back'}/> : <I.Back className="h-5 w-5" />}
        </button>
        <button className="visit-heading" onClick={() => openSheet(immersive ? 'worlds' : 'about')} inert={quiet} aria-haspopup="dialog"
          aria-label={immersive ? t(`world.${world}`) + (zh ? '，切换世界' : ', switch world') : (zh ? '了解这个世界' : 'About this world')}>
          <h1>{t(`world.${world}`)}</h1>{immersive ? <SceneIcon name="down"/> : <span>{label}</span>}
        </button>
        {source && panoramaReady && !memory && <button className="visit-icon visit-mode" onClick={switchScenery}
          aria-label={film ? (zh ? '回到全景' : 'Return to panorama') : (zh ? '播放庭院短片' : 'Play courtyard film')}>
          {film ? <Globe size={20} /> : <FilmStrip size={20} />}
        </button>}
        {immersive && <button className="visit-icon visit-sound" aria-pressed={audio.audioOn} onClick={audio.toggleAudio} aria-label={soundLabel}>
          <SceneIcon name={audio.audioOn ? 'sound' : 'mute'}/>
        </button>}
        {source && !immersive && <button className="visit-icon" onClick={media.toggleVideo} aria-pressed={media.videoPaused} aria-label={media.videoFailed ? (zh ? '重试播放画面' : 'Retry scenery') : media.videoPaused ? (zh ? '播放画面' : 'Play scenery') : (zh ? '暂停画面' : 'Pause scenery')}>{media.videoPaused ? <Play size={17} /> : <Pause size={17} />}</button>}
        {(!immersive || !memory) && <button className="visit-icon" aria-pressed={quiet} aria-label={quiet ? (zh ? '继续漫游' : 'Show controls') : (zh ? '安静看看' : 'Just linger')} onClick={toggleQuiet}>{immersive ? <SceneIcon name="eye"/> : <Eye size={19} />}</button>}
      </header>
      {immersive && !memory && <>
        {guide && <div className="visit-clock-notice visit-guide">{zh ? '拖动环顾全景 · 双指缩放' : 'Drag to look · Pinch to zoom'}</div>}
        <button className="visit-icon visit-center" aria-label={zh ? '回正视角' : 'Reset view'} onClick={resetView}><SceneIcon name="compass"/></button>
        <WorldClock clock={clock} zh={zh} expanded={clockOpen} onExpand={showClock}/>
      </>}

      <div className="visit-main" inert={quiet}>
        {immersive && !near && <button ref={hotspot.button} className="visit-pin" onClick={enter}>
          <span aria-hidden="true" />{invitation}<SceneIcon name="next"/>
        </button>}
        {!immersive && <div className={`visit-object-plane ${world === 'courtyard' ? 'is-courtyard' : ''}`}>
          <button className="visit-object" style={{ left: world === 'courtyard' ? cupPoint.x : '50%', top: world === 'courtyard' ? cupPoint.y : '46%' }}
            inert={!near || !!memory || !firstMemory} aria-hidden={!near || !!memory || !firstMemory}
            onClick={() => active && firstMemory && openMemory(active, firstMemory)} aria-label={zh ? '翻开一页珍藏的回忆' : 'Open a saved memory'}>
            <span className="visit-object-line" aria-hidden="true" /><span>{zh ? '翻一页往事' : 'A memory here'}</span>
          </button>
        </div>}

        {immersive && !memory && <section className="visit-content visit-arrival is-current">
          <div className="visit-kicker">
            <small className="visit-brand">ELYNEAR · 360°</small>
            {!near && <div className="visit-shortcuts">
              <button onClick={() => openSheet('people')} aria-label={zh ? '选择同在这里的人' : 'Choose someone here'}>
                {active ? <Lens world={world} avatar={active.avatar} name={active.name} size={24} dark /> : <UsersThree size={18}/>}
              </button>
              <button onClick={() => openSheet('memories')} aria-label={zh ? '查看这里的全部回忆' : 'All memories here'}><BookOpenText size={18}/></button>
              {serviceContext && active?.serverId && <button onClick={() => openSheet('story')} aria-label={zh ? '故事线与离线生活' : 'Storylines and offline life'}><I.Story className="h-5 w-5"/></button>}
            </div>}
          </div>
          <h2><button onClick={() => openSheet('about')} aria-label={caption + (zh ? '，了解这个世界' : ', about this world')}>{caption}</button></h2>
          {!near ? <p className="visit-arrival-line">{line}</p> : <div className="visit-near-actions">
            {!guest && <button onClick={() => openSheet('people')}><span>{active ? active.name : t('world.together')}</span><SceneIcon name="down"/></button>}
            <button onClick={() => active ? talk(active.id) : onSeek()}>
              {guest && aboard ? guestReturnLabel || (zh ? '登录后查看回忆' : 'Sign in to read') : active ? (zh ? '和你说说话' : 'Talk') : seekLabel}
            </button>
            <button onClick={() => openSheet('memories')} aria-label={zh ? '查看这里的全部回忆' : 'All memories here'}><BookOpenText size={18}/></button>
          </div>}
        </section>}
        {!immersive && <section className={`visit-content visit-arrival ${!near ? 'is-current' : ''}`} inert={near} aria-hidden={near}>
          <p className="visit-arrival-line">{word(place.line)}</p>
          <button className="visit-text-action" onClick={enter}>{word(place.invitation)}<ArrowUpRight size={18} /></button>
        </section>}

        {!immersive && <section className={`visit-content visit-near ${near && !memory ? 'is-current' : ''}`} inert={!near || !!memory} aria-hidden={!near || !!memory}>
          {active ? <>
            <p className="visit-person-line"><span>{active.name}</span><small>{zh ? '同在这个世界' : 'In this world'}</small></p>
            <button className="visit-text-action" onClick={() => talk(active.id)}>{zh ? '和你说说话' : 'Talk for a while'}<ArrowUpRight size={18} /></button>
            {firstMemory && <button className="visit-small-memory" onClick={() => openMemory(active, firstMemory)}><BookOpenText size={15} />{zh ? '翻一页往事' : 'Open a memory'}</button>}
            {near && !quiet && !memory && giftOwner && onGiftReceipt && <ResidenceGift owner={giftOwner} person={active} onOpen={receiptId => onGiftReceipt(active.id, receiptId)} />}
          </> : <>
            <p className="visit-empty-line">{zh ? '可以先在这里坐坐。' : 'You can stay here for a while.'}</p>
            <button className="visit-text-action" onClick={onSeek}>{seekLabel}<ArrowUpRight size={18} /></button>
          </>}
        </section>}

        <article className={`visit-content visit-recollection ${memory ? 'is-current' : ''}`} inert={!memory} aria-hidden={!memory}>
          {memory && active && <>
            <p className="visit-memory-source">{active.name} · {zh ? '珍藏的回忆' : 'A saved memory'}</p>
            <h2>{memory.title}</h2>
            <div className="visit-memory-body scroll-quiet" key={`${active.id}-${memory.id}`} role="region" aria-label={zh ? '回忆原文' : 'Memory text'} tabIndex={0}><p>{memory.body}</p></div>
            <div className="visit-memory-actions">
              <button className="visit-text-action" onClick={() => talk(active.id, memory.id)}>{zh ? '聊聊这一页' : 'Talk about this page'}<ArrowUpRight size={18} /></button>
              {active.memories.length > 1 && <div className="visit-memory-pages" aria-label={zh ? '翻阅回忆' : 'Browse memories'}>
                <button aria-label={zh ? '上一页回忆' : 'Previous memory'} disabled={memoryIndex <= 0} onClick={() => openMemory(active, active.memories[memoryIndex - 1])}><I.Back className="h-4 w-4" /></button>
                <span>{memoryIndex + 1}/{active.memories.length}</span>
                <button aria-label={zh ? '下一页回忆' : 'Next memory'} disabled={memoryIndex >= active.memories.length - 1} onClick={() => openMemory(active, active.memories[memoryIndex + 1])}><I.Chevron className="h-4 w-4" /></button>
              </div>}
            </div>
          </>}
        </article>
      </div>

      {(!immersive || memory) && <footer className="visit-footer">
        <div className="visit-company" inert={quiet}>
          <button className="visit-person-picker" onClick={() => openSheet('people')} aria-label={zh ? '选择同在这里的人' : 'Choose someone here'}>
            {active ? <Lens world={world} avatar={active.avatar} name={active.name} size={26} dark /> : <UsersThree size={19} />}
            <span>{active?.name || t('world.together')}</span>{residents.length > 1 && <small>+{residents.length - 1}</small>}
          </button>
          <button className="visit-icon" onClick={() => openSheet('memories')} aria-label={zh ? '查看这里的全部回忆' : 'All memories here'}><BookOpenText size={19} /></button>
          {serviceContext&&active?.serverId&&<button className="visit-icon" onClick={()=>openSheet('story')} aria-label={zh?'故事线与离线生活':'Storylines and offline life'}><I.Story className="h-5 w-5"/></button>}
        </div>
        {!immersive && <div className="visit-media-actions">
          <button className="visit-sound" aria-pressed={audio.audioOn} onClick={audio.toggleAudio} aria-label={soundLabel}>
            {audio.audioOn ? <SpeakerHigh size={18} /> : <SpeakerSlash size={18} />}
          </button>
        </div>}
      </footer>}
      {((!immersive && (sceneFailed || media.videoFailed)) || audio.audioFailed) && <p className="visit-media-note" role="status">{audio.audioFailed ? (zh ? '声音暂未加载，仍可继续漫游。' : 'Sound is unavailable. You can keep exploring.') : sceneFailed ? (zh ? '风景暂未加载，仍可相见和翻看回忆。' : 'Scenery is unavailable. People and memories are still here.') : (zh ? '动态暂未加载，已保留静态风景。' : 'Showing the still scenery for now.')}</p>}
    </div>

    {sheet === 'memories' ? <WorldJournal
      key={JSON.stringify([world, guest, giftOwner, serviceContext?.accountId, serviceContext?.sessionId, view?.personId])}
      residents={residents} initialPerson={journalOwner} guest={guest} guestReturnLabel={guestReturnLabel}
      local={!memoryService && !serviceContext && !readPersonStory} readPersonStory={readPersonStory}
      onClose={closeSheet} onOpenMemory={openMemory} onWriteMemory={onWriteMemory} onTalk={talk} onSeek={onSeek}
    /> : sheet && <Sheet dark onClose={closeSheet} title={sheet === 'worlds' ? (zh ? '切换世界' : 'Switch world') : sheet === 'story' ? (zh?'故事线与离线生活':'Storylines and offline life') : sheet === 'people' ? t('world.together') : t(`world.${world}`)}>
      {sheet === 'worlds' && <div className="visit-people">
        {onSwitchWorld && WORLD_IDS.map(id => <div key={id} className="visit-resident">
          <button className="visit-resident-select" aria-pressed={world === id} onClick={() => world === id ? closeSheet() : onSwitchWorld(id)}>
            <img className="size-11 rounded-full object-cover" alt="" src={worldPreview(id, night)} />
            <span><strong>{t(`world.${id}`)}</strong></span>
            {world === id ? <I.Check className="h-4 w-4" /> : <I.Chevron className="h-4 w-4" />}
          </button>
        </div>)}
        <button className="visit-gather" onClick={onAtlas ?? onBack}><Globe size={19}/>{zh ? '返回星图' : `Back to ${t(guest ? 'atlas.title' : 'nav.atlas')}`}<ArrowUpRight size={18}/></button>
      </div>}
      {sheet==='story'&&serviceContext&&active?.serverId&&<StoryControls key={active.serverId} context={{...serviceContext,personId:active.serverId}} name={active.name} onOpen={branch=>{closeSheet();onStory?.(active.id,branch)}}/>}
      {sheet === 'about' && <div className="visit-about">
        <p>{t(`world.${world}.law`)}</p><p>{t(`world.${world}.lore`)}</p>
        {immersive && offersScore && <div className="visit-sound-choice" role="group" aria-label={zh ? '漫游声音' : 'World sound'}>
          <button type="button" aria-pressed={!selectedScore} onClick={() => setScoreScene(null)}>
            {zh ? '环境音' : 'Ambience'}
          </button>
          <button type="button" aria-pressed={!!selectedScore} onClick={() => setScoreScene(world)}>
            {zh ? '配乐' : 'Music'}
          </button>
          <small>{zh ? '回到全景，点右上角的扬声器收听' : 'Tap the speaker in the panorama to listen.'}</small>
        </div>}
        {(!immersive || !near) && <button className="visit-text-action" onClick={() => { closeSheet(); enter() }}>{immersive ? invitation : word(place.invitation)}<ArrowUpRight size={18} /></button>}
        {immersive && <div className="visit-scene-links">
          <button onClick={() => setSheet('people')}><UsersThree size={19}/>{t('world.together')}</button>
          <button onClick={() => setSheet('memories')}><BookOpenText size={19}/>{zh ? '留在这里的回忆' : 'Memories kept here'}</button>
        </div>}
      </div>}
      {sheet === 'people' && <div className="visit-people">
        {!residents.length && <div className="visit-sheet-empty">
          <p>{guest ? (zh ? '登录后，可以在这里与想念的人相见。' : 'Sign in to meet the people you miss here.')
            : (zh ? '这里还没有你认识的人。带着一段记忆，去寻找 TA。' : 'No one you know is here yet. Start with a memory.')}</p>
          <button className="visit-text-action" onClick={onSeek}>{seekLabel}<ArrowUpRight size={18} /></button>
        </div>}
        {residents.map(person => <div key={person.id} className="visit-resident">
          <button className="visit-resident-select" aria-pressed={active?.id === person.id} onClick={() => selectPerson(person.id)}><Lens world={world} avatar={person.avatar} name={person.name} size={40} dark /><span><strong>{person.name}</strong><small>{person.relation}</small></span>{active?.id === person.id && <I.Check className="h-4 w-4" />}</button>
          <button className="visit-icon" onClick={() => onOpen(person.id)} aria-label={zh ? `查看${person.name}的资料` : `View ${person.name}'s profile`}><I.More className="h-5 w-5" /></button>
        </div>)}
        {immersive && active && <div className="visit-scene-links">
          <button onClick={() => talk(active.id)}>{zh ? '和你说说话' : 'Talk for a while'}<ArrowUpRight size={18}/></button>
          {serviceContext && active.serverId && <button onClick={() => setSheet('story')}><I.Story className="h-5 w-5"/>{zh?'故事线与离线生活':'Storylines and offline life'}</button>}
          {giftOwner && onGiftReceipt && <ResidenceGift owner={giftOwner} person={active} onOpen={id => onGiftReceipt(active.id, id)}/>}
        </div>}
        {residents.length > 1 && <button className="visit-gather" onClick={gather}><I.Gather className="h-5 w-5" />{t('world.gather')}<ArrowUpRight size={18} /></button>}
      </div>}
    </Sheet>}
    {!localPreview && view?.memoryId !== undefined && !memory && !notice &&
      <div role="status" className="visit-clock-notice">{zh ? '正在翻开回忆…' : 'Opening memory…'}</div>}
    {notice && <div role="status"><Toast text={notice === 'read'
      ? zh ? '这页回忆暂时无法打开，请稍后再试。' : 'Unable to open this memory. Try again.'
      : zh ? '这项功能暂时无法使用，请稍后再试。' : 'Unavailable right now. Try again later.'} dark={night} /></div>}
  </div>
}

function SceneIcon({ name }: { name: 'map' | 'back' | 'down' | 'next' | 'eye' | 'compass' | 'sound' | 'mute' }) {
  return <svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    {name === 'map' && <><circle cx="12" cy="12" r="7.5"/><ellipse cx="12" cy="12" rx="11.3" ry="3.9" transform="rotate(-34 12 12)"/><circle cx="18.5" cy="4.4" r="1" fill="currentColor"/></>}
    {name === 'back' && <path d="M15 5l-7 7 7 7"/>}
    {name === 'down' && <path d="M5 9l7 7 7-7"/>}
    {name === 'next' && <path d="M9 5l7 7-7 7"/>}
    {name === 'eye' && <><path d="M1.7 12Q12 -4 22.3 12Q12 28 1.7 12Z"/><circle cx="12" cy="12" r="3.6"/></>}
    {name === 'compass' && <><circle cx="12" cy="12" r="9.6"/><path d="m16 7-2.2 6.3L7 17l2.7-5.9zM10 10l4 4"/></>}
    {name === 'mute' && <path d="M3 9h4l5-4v14l-5-4H3zM17 10l5 5M22 10l-5 5"/>}
    {name === 'sound' && <path d="M3 10v4m4-8v12m5-15v18m5-14v10m4-7v4" strokeWidth="2"/>}
  </svg>
}
