import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowRight, BookOpenText, CaretRight, Compass, Eye, Mountains, SpeakerHigh, SpeakerSlash, X } from '@phosphor-icons/react'
import { isZh, useI18n } from '../i18n'
import { useBrowserBackStep, useNativeBack } from '../mobile/back'
import { fxPrefs, haptic, I } from '../ui'
import { Panorama } from './Panorama'
import { daylightWeights } from './panoramaMath'
import { reportIssue } from '../operations/activity'
import { useWorldHotspot } from './useWorldHotspot'
import { useWorldClock, WorldClock } from './WorldClock'
import { useWorldTheme, type useWorldVisits, type ScenicWorld, type WorldVisit, type WorldTime } from './worldTheme'
import './scenic-worlds.css'

// Scenic visits have no resident, conversation or purchase identity. A visit
// keeps the same published manifest until the user leaves this atlas.
export function ScenicWorlds({ startVisit, guest = false }: { startVisit: ReturnType<typeof useWorldVisits>; guest?: boolean }) {
  const { lang, t } = useI18n()
  const zh = isZh(lang)
  const session = useRef<WorldVisit>({}).current
  const { theme } = useWorldTheme(session)
  const [open, setOpen] = useState(false)
  const [world, setWorld] = useState<(ScenicWorld & { time: WorldTime }) | null>(null)
  const [reading, setReading] = useState(false)
  const [quiet, setQuiet] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const chosen = useRef<HTMLButtonElement | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const opener = useRef<HTMLButtonElement | null>(null)
  const title = zh ? '漫游世界' : 'Scenic worlds'

  function back() {
    if (reading) setReading(false)
    else if (quiet) setQuiet(false)
    else if (world) setWorld(null)
    else setOpen(false)
    return true
  }
  useNativeBack(back, open, 8, dialog)
  useBrowserBackStep(open)
  useLayoutEffect(() => {
    const modal = dialog.current
    if (!open || !modal) return
    // Use the top layer for focus containment and to cover the persistent tab
    // bar, while preserving the app's actual bounds on a desktop browser.
    const frame = modal.closest<HTMLElement>('.app-device-frame') ?? modal.closest<HTMLElement>('.atlas-root')!
    const measure = () => {
      const rect = frame.getBoundingClientRect()
      // Top-layer coordinates are viewport pixels, but the dialog inherits
      // the reading zoom from its atlas. Keep the enlarged text within frame.
      const zoom = modal.currentCSSZoom || 1
      Object.assign(modal.style, {
        top: rect.top / zoom + 'px', left: rect.left / zoom + 'px',
        width: rect.width / zoom + 'px', height: rect.height / zoom + 'px',
        borderRadius: getComputedStyle(frame).borderRadius,
      })
    }
    measure()
    modal.showModal()
    const observer = new ResizeObserver(measure)
    observer.observe(frame)
    window.addEventListener('resize', measure)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
      modal.close()
      trigger.current?.focus({ preventScroll: true })
    }
  }, [open])
  useLayoutEffect(() => {
    if (!open) return
    const find = (selector: string) => dialog.current?.querySelector<HTMLElement>(selector)
    const previous = opener.current
    const target = !world ? chosen.current ?? find('.scenic-back')
      : reading ? find('.scenic-note button')
      : quiet ? find('.world-panorama')
      : previous?.isConnected && !previous.inert && previous.dataset.visible !== 'false' ? previous
      : previous?.classList.contains('visit-pin') ? find('.scenic-read')
      : find('.scenic-view .scenic-back')
    if (!reading && !quiet) opener.current = null
    target?.focus({ preventScroll: true })
  }, [open, world, reading, quiet])
  if (!theme?.worlds?.length) return null
  return <>
    <button ref={trigger} className="scenic-trigger" aria-label={title} aria-haspopup="dialog" aria-expanded={open}
      onClick={() => { chosen.current = null; setOpen(true) }}>
      <Mountains aria-hidden size={19}/><span>{zh ? '漫游' : 'Explore'}</span>
    </button>
    {open && <dialog ref={dialog} aria-label={title} className="scenic-dialog" data-theme-version={theme.revision}
      onCancel={event => { event.preventDefault(); back() }}
      onKeyDown={event => {
        event.stopPropagation()
        if (event.key === 'Escape') { event.preventDefault(); back() }
      }}>
      <div className="scenic-directory scroll-quiet" hidden={!!world}>
        <header>
          <button className="scenic-back" onClick={back} aria-label={zh ? '返回星图' : `Back to ${t(guest ? 'atlas.title' : 'nav.atlas')}`}><I.Back /></button>
          <h2>{title}</h2>
        </header>
        {theme.worlds.map(item => <button className="scenic-card" data-scenic-id={item.id} key={item.id}
          onClick={event => { chosen.current = event.currentTarget; haptic(10); setWorld({ ...item, time: startVisit(item.id).clock }) }}>
          <img alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" src={item.images.day}
            onError={event => { event.currentTarget.hidden = true }} />
          <span><small>ELYNEAR · 360°</small><strong>{item.title[zh ? 0 : 1]}</strong></span>
          <ArrowRight aria-hidden size={21}/>
        </button>)}
      </div>
      {world && <ScenicView world={world} time={world.time} zh={zh} back={back} reading={reading} quiet={quiet}
        onRead={button => { opener.current = button; setReading(true) }}
        onQuiet={button => { if (button) opener.current = button; setQuiet(value => !value) }} />}
    </dialog>}
  </>
}

function ScenicView({ world, time, zh, back, reading, quiet, onRead, onQuiet }: {
  world: ScenicWorld; time: WorldTime; zh: boolean; back: () => void; reading: boolean; quiet: boolean
  onRead: (button: HTMLButtonElement) => void; onQuiet: (button?: HTMLButtonElement) => void
}) {
  const root = useRef<HTMLDivElement>(null)
  const [ready, setReady] = useState(false)
  const [failed, setFailed] = useState(false)
  const [posterReady, setPosterReady] = useState(false)
  const [reset, setReset] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [audioFailed, setAudioFailed] = useState(false)
  const track = useRef<HTMLAudioElement>(null)
  const clock = useWorldClock(time, reading || !ready, fxPrefs.calm)
  const hotspot = useWorldHotspot(root, ready && !reading && !quiet)
  const title = world.title[zh ? 0 : 1]
  const read = zh ? '看看手记' : 'Read the note'
  useEffect(() => {
    const audio = track.current
    if (!audio) return
    const pause = () => audio.pause()
    const visibility = () => { if (document.hidden) pause() }
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('pagehide', pause)
    return () => {
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('pagehide', pause)
      pause()
    }
  }, [])
  async function toggleMusic() {
    const audio = track.current
    if (!audio) return
    if (!audio.paused) { audio.pause(); return }
    setAudioFailed(false)
    // A failed media element holds its network error until the source reloads.
    if (audio.error) audio.load()
    try { await audio.play() } catch (error) {
      if ((error as Error).name !== 'AbortError') setAudioFailed(true)
    }
  }
  const weights = daylightWeights(clock.hour)
  const poster = [world.images.day, world.images.sunset, world.images.night][weights.indexOf(Math.max(...weights))]
  return <div ref={root} className="world-place scenic-view" data-panorama-frame data-panorama="true" data-scene={world.id}
    data-quiet={quiet} data-reading={reading} lang={zh ? 'zh' : 'en'}>
    {failed && <img className="scenic-poster" alt="" src={poster} referrerPolicy="no-referrer"
      onLoad={() => setPosterReady(true)} onError={event => { event.currentTarget.hidden = true; setPosterReady(false) }}/>}
    {!failed && <Panorama controlsHidden={quiet} scene={world.id} images={world.images} hour={clock.hour} season={clock.season} near={false} calm={fxPrefs.calm}
      paused={reading} hotspot={world.hotspot} zh={zh} resetKey={reset} onPoint={hotspot.position} onReady={setReady}
      onFailure={() => { reportIssue('panorama_load'); setFailed(true); if (quiet) onQuiet() }} onTap={onQuiet} onZoomOut={() => setReset(n => n + 1)} />}
    <div className="visit-shade"/>
    {world.music && <audio ref={track} src={world.music} loop preload="none"
      onPlaying={() => setPlaying(true)} onPause={() => setPlaying(false)}
      onError={() => { setAudioFailed(true); setPlaying(false) }} />}
    <div className="visit-interface" inert={quiet || reading}>
      <header className="visit-header">
        <button className="visit-icon scenic-back" onClick={back} aria-label={zh ? '返回漫游世界' : 'Back to scenic worlds'}><I.Back /></button>
        <button className="visit-icon scenic-read" aria-label={read} onClick={event => onRead(event.currentTarget)}><BookOpenText size={20}/></button>
        {world.music && <button className="visit-icon visit-sound scenic-music" aria-pressed={playing} onClick={toggleMusic}
          aria-label={playing ? (zh ? '暂停音乐' : 'Pause music') : (zh ? '播放音乐' : 'Play music')}>
          {playing ? <SpeakerHigh size={20}/> : <SpeakerSlash size={20}/>}
        </button>}
        {ready && <button className="visit-icon" onClick={event => onQuiet(event.currentTarget)} aria-label={zh ? '安静看看' : 'Hide controls'}><Eye size={20}/></button>}
      </header>
      {!ready && <div className="scenic-loading" data-poster={failed && posterReady} role="status">
        {failed && posterReady ? (zh ? '正在看静态画面，暂时无法环顾' : 'Still view. Panning is unavailable.')
          : failed ? (zh ? '全景暂时无法打开' : 'Panorama unavailable') : (zh ? '正在进入世界…' : 'Entering the world…')}
        {failed && <button onClick={() => { setPosterReady(false); setFailed(false) }}>{zh ? '重新加载' : 'Try again'}</button>}
      </div>}
      {audioFailed && <div className="visit-clock-notice" role="status">{zh ? '音乐暂时无法播放' : 'Music unavailable'}</div>}
      {ready && <>
        <button className="visit-icon visit-center" aria-label={zh ? '回正视角' : 'Reset view'} onClick={() => setReset(n => n + 1)}><Compass size={21}/></button>
        <WorldClock clock={clock} zh={zh}/>
      </>}
      <div className="visit-main">
        {ready && <button ref={hotspot.button} className="visit-pin" onClick={event => onRead(event.currentTarget)}>
          <span aria-hidden="true"/>{read}<CaretRight size={13}/>
        </button>}
        <div className="visit-content visit-arrival is-current">
          <div className="visit-brand">{failed ? 'ELYNEAR' : 'ELYNEAR · 360°'}</div>
          <h2>{title}</h2>
        </div>
      </div>
    </div>
    {reading && <section className="scenic-note" role="dialog" aria-modal="true" aria-label={read}>
      <div className="scroll-quiet">
        <button onClick={back} aria-label={zh ? '合上手记' : 'Close note'}><X size={20}/></button>
        <h2>{title}</h2>
        <p>{world.description[zh ? 0 : 1]}</p>
      </div>
    </section>}
  </div>
}
