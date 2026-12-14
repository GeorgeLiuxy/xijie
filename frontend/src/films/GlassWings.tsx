import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowCounterClockwise, Pause, SpeakerSlash } from '@phosphor-icons/react'
import { isZh, useI18n } from '../i18n'
import { ContextSheet } from '../mobile/ContextSheet'
import { useBrowserBackStep } from '../mobile/back'
import { I, useStatusTone } from '../ui'
import cover from './glass-wings-cover.webp'
import opening from './glass-wings-opening.webp'
import film from './glass-wings.mp4'
import './glass-wings.css'

export function FilmButton({ logo, onPlay }: { logo?: boolean; onPlay: () => void }) {
  const zh = isZh(useI18n().lang)
  const label = zh ? '播放西界短片《玻璃之翼》，10 秒' : 'Play Glass Wings, a 10-second Elynear film'
  return <button type="button" className={logo ? 'wings-logo' : 'wings-cover'} onClick={onPlay}
    aria-haspopup="dialog" aria-label={label} title={label}>
    {logo ? <span><I.Play /></span> : <>
      <img loading="lazy" src={cover} alt="" />
      <span>{zh ? '玻璃之翼' : 'Glass Wings'}</span>
      <small><I.Play />{zh ? '西界短片' : 'Elynear film'} · 0:10</small>
    </>}
  </button>
}

type Playback = 'loading' | 'playing' | 'paused' | 'ended' | 'error'

// The film is mounted only by a deliberate tap. In particular, no media
// request or additional wait is part of launch or session restoration.
export function GlassWings({ onClose }: { onClose: () => void }) {
  const { lang, t } = useI18n()
  const zh = isZh(lang)
  const title = zh ? '玻璃之翼' : 'Glass Wings'
  const caption = zh ? '为想念的人，留一个世界。' : 'A world for the people you miss.'
  const video = useRef<HTMLVideoElement>(null)
  const [state, setState] = useState<Playback>('loading')
  const [muted, setMuted] = useState(true)
  const [time, setTime] = useState(0)
  useStatusTone('light')
  useBrowserBackStep(true)

  function play(media: HTMLVideoElement) {
    if (document.hidden) { setState('paused'); return }
    setState('loading')
    void media.play().catch(error => {
      if (error.name === 'AbortError' || !media.isConnected) return
      setState(error.name === 'NotAllowedError' ? 'paused' : 'error')
    })
  }

  useLayoutEffect(() => {
    const media = video.current!
    const pause = () => media.pause()
    const hide = () => { if (document.hidden) pause() }
    window.addEventListener('pagehide', pause)
    document.addEventListener('visibilitychange', hide)
    play(media)
    return () => {
      window.removeEventListener('pagehide', pause)
      document.removeEventListener('visibilitychange', hide)
      pause()
    }
  }, [])

  useEffect(() => {
    if (state !== 'loading') return
    const timer = window.setTimeout(() => {
      video.current?.pause()
      setState('error')
    }, 12000)
    return () => window.clearTimeout(timer)
  }, [state])

  const ended = state === 'ended'
  const failed = state === 'error'
  const active = state === 'playing' || state === 'loading'
  function toggle() {
    const media = video.current!
    if (active) { media.pause(); return }
    if (failed) media.load()
    if (ended || failed) setTime(0)
    play(media)
  }
  const action = failed ? (zh ? '重试' : 'Retry') : ended ? (zh ? '再看一次' : 'Replay')
    : active ? (zh ? '暂停' : 'Pause') : (zh ? '播放' : 'Play')

  return <ContextSheet className="wings-film" label={title} onClose={onClose} backPriority={60}>
    <div className="wings-stage">
      <video ref={video} src={film} poster={opening} muted={muted} playsInline disablePictureInPicture
        aria-label={zh ? '玻璃蝶在星空中飞过，留下两道弧光，停在西界的名字上方。' : 'A glass butterfly traces two arcs of light among the stars and settles above the Elynear name.'}
        onPlaying={e => { if (!e.currentTarget.paused) setState('playing') }}
        onWaiting={e => { if (!e.currentTarget.paused && !e.currentTarget.error) setState('loading') }}
        onPause={e => {
          // A queued pause (including Strict Mode cleanup) can arrive after a new play().
          if (e.currentTarget.paused && !e.currentTarget.ended) setState(s => s === 'error' ? s : 'paused')
        }}
        onError={() => setState('error')}
        onEnded={() => setState('ended')}
        onTimeUpdate={event => setTime(event.currentTarget.currentTime)} />
      {/* The original title lands at 7.4 s. The last line is live type so it can follow the app language. */}
      {(time >= 7.45 || ended) && !failed && <p className="wings-caption" lang={zh ? 'zh' : 'en'}>{caption}</p>}
    </div>
    <button type="button" data-context-close className="wings-close" aria-label={t('common.close')} onClick={onClose}><I.X /></button>
    {failed && <p className="wings-error" role="status">{zh ? '短片暂时无法播放' : 'The film couldn’t play.'}</p>}
    <div className="wings-controls">
      <button type="button" aria-label={action} onClick={toggle}>
        {failed || ended ? <ArrowCounterClockwise aria-hidden /> : active ? <Pause weight="fill" aria-hidden /> : <I.Play />}
        {state === 'loading' ? <span role="status">{zh ? '加载中…' : 'Loading…'}</span> : action}
      </button>
      <div className="wings-track" aria-hidden><div style={{ transform: 'scaleX(' + (ended ? 1 : Math.min(time / 10, 1)) + ')' }} /></div>
      {!failed && <button type="button" onClick={() => setMuted(value => !value)}>
        {muted ? <SpeakerSlash aria-hidden /> : <I.Speaker />}
        {muted ? (zh ? '开启声音' : 'Sound on') : (zh ? '静音' : 'Mute')}
      </button>}
    </div>
  </ContextSheet>
}
