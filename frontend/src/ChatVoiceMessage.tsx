import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { Pause } from '@phosphor-icons/react'
import { isZh, useI18n } from './i18n'
import { I } from './ui'
import type { Msg } from './model'
import { useNativeBack } from './mobile/back'
import { isChatRecording, registerOriginalVoice, releaseOriginalVoice } from './mobile/audioFocus'
import { stopReading } from './mobile/offlineModels'
import { forgetLocalTranscript, transcribeLocalClip } from './localVoiceTranscripts'

type Props = {
  direction?: Extract<Msg, { kind: 'voice' }>['direction']
  durationMs: number
  load: (signal: AbortSignal) => Promise<Blob | undefined>
  onTranscribe?: (audio: Blob, signal: AbortSignal) => Promise<string>
  onDelete?: () => Promise<boolean> | boolean
  revalidateAudio?: boolean
  localTranscriptKey?: string
  time: string
}

const holdDelay = 480
const moveTolerance = 10
const playRetryWindow = 5_000

export function ChatVoiceMessage({ direction = 'outgoing', durationMs, load, onTranscribe, onDelete: deleteOwn, revalidateAudio = false, localTranscriptKey, time }: Props) {
  const onDelete = direction === 'incoming' ? undefined : deleteOwn
  const cacheKey = revalidateAudio ? undefined : localTranscriptKey
  const { lang } = useI18n(), zh = isZh(lang)
  const seconds = Math.max(1, Math.ceil(durationMs / 1000))
  const player = useRef<HTMLAudioElement>(null)
  const bubble = useRef<HTMLDivElement>(null)
  const playButton = useRef<HTMLButtonElement>(null)
  const textButton = useRef<HTMLButtonElement>(null)
  const menuPanel = useRef<HTMLDivElement>(null)
  const transcriptPanel = useRef<HTMLDivElement>(null)
  const hold = useRef<{ id: number; x: number; y: number; timer: ReturnType<typeof setTimeout> } | null>(null)
  const suppressPlay = useRef(false)
  const objectUrl = useRef<string | undefined>(undefined)
  const audio = useRef<Blob | undefined>(undefined)
  const playRetryUntil = useRef(0)
  const playback = useRef<AbortController | undefined>(undefined)
  const transcription = useRef<AbortController | undefined>(undefined)
  const deletion = useRef<object | undefined>(undefined)
  const mounted = useRef(false)
  const [loadingAudio, setLoadingAudio] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [converting, setConverting] = useState(false)
  const [transcript, setTranscript] = useState('')
  const [transcriptVisible, setTranscriptVisible] = useState(false)
  const [menu, setMenu] = useState(false)
  const [menuPosition, setMenuPosition] = useState<{ left: number; top: number } | null>(null)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [notice, setNotice] = useState('')
  const baseId = useId()
  const menuId = baseId + '-menu'
  const transcriptId = baseId + '-text'
  const hasMenu = !!(onTranscribe || onDelete)
  const menuHost = menu ? bubble.current?.closest<HTMLElement>('.person-space') : undefined

  useLayoutEffect(() => {
    const anchor = bubble.current, panel = menuPanel.current
    if (!menu || !anchor || !panel) return
    const place = () => {
      const host = menuHost ?? anchor
      const frame = host.getBoundingClientRect(), item = anchor.getBoundingClientRect(), popup = panel.getBoundingClientRect()
      const scaleX = frame.width / (host.clientWidth || frame.width || 1) || 1
      const scaleY = frame.height / (host.clientHeight || frame.height || 1) || 1
      const width = popup.width / scaleX, height = popup.height / scaleY
      const visibleTop = Math.max(0, -frame.top / scaleY)
      const visibleBottom = Math.min(host.clientHeight, (window.innerHeight - frame.top) / scaleY)
      const above = (item.top - frame.top) / scaleY - height - 7
      const below = (item.bottom - frame.top) / scaleY + 7
      setMenuPosition({
        left: Math.max(8, Math.min(host.clientWidth - width - 8, (item.right - frame.left) / scaleX - width)),
        top: Math.max(visibleTop + 8, Math.min(visibleBottom - height - 8, above >= visibleTop + 8 ? above : below)),
      })
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [menu, confirmingDelete, menuHost])

  useEffect(() => {
    if (!menu) return
    const outside = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof Node && !menuPanel.current?.contains(target) && !bubble.current?.contains(target)) closeMenu()
    }
    const scroll = () => closeMenu()
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('scroll', scroll, true)
    menuPanel.current?.querySelector('button')?.focus({ preventScroll: true })
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('scroll', scroll, true)
    }
  }, [menu, confirmingDelete])
  useNativeBack(() => { closeMenu(true); return true }, menu, 30, menuPanel)
  useEffect(() => {
    if (transcriptVisible) transcriptPanel.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [transcriptVisible])

  const stopPlayback = useCallback(function stop(update = true) {
    releaseOriginalVoice(stop)
    playback.current?.abort()
    playback.current = undefined
    player.current?.pause()
    if (update) { setPlaying(false); setLoadingAudio(false) }
  }, [])
  const clearAudio = useCallback(() => {
    if (objectUrl.current) URL.revokeObjectURL(objectUrl.current)
    objectUrl.current = undefined
    audio.current = undefined
    playRetryUntil.current = 0
    player.current?.removeAttribute('src')
  }, [])

  useLayoutEffect(() => {
    const stopTranscription = () => {
      transcription.current?.abort()
      transcription.current = undefined
    }
    const suspend = (clearPrivateData: boolean) => {
      cancelHold()
      closeMenu()
      stopPlayback()
      stopTranscription()
      setConverting(false)
      if (clearPrivateData) {
        clearAudio()
        setTranscript('')
        setTranscriptVisible(false)
        setNotice('')
      }
    }
    const hide = () => { if (document.hidden) suspend(revalidateAudio) }
    const privacyChanged = () => suspend(true)
    // A recycled message row must discard the previous owner's UI before paint.
    if (mounted.current) {
      privacyChanged()
      setDeleting(false)
    }
    mounted.current = true
    document.addEventListener('visibilitychange', hide)
    window.addEventListener('pagehide', privacyChanged)
    window.addEventListener('xijie:consents-changed', privacyChanged)
    window.addEventListener('xijie:private-drafts-erased', privacyChanged)
    window.addEventListener('xijie:voice-transcripts-cleared', privacyChanged)
    return () => {
      cancelHold()
      document.removeEventListener('visibilitychange', hide)
      window.removeEventListener('pagehide', privacyChanged)
      window.removeEventListener('xijie:consents-changed', privacyChanged)
      window.removeEventListener('xijie:private-drafts-erased', privacyChanged)
      window.removeEventListener('xijie:voice-transcripts-cleared', privacyChanged)
      stopPlayback(false)
      stopTranscription()
      clearAudio()
      deletion.current = undefined
    }
  }, [stopPlayback, clearAudio, revalidateAudio, cacheKey, !!onTranscribe])

  async function pressPlay() {
    const element = player.current
    if (!element || deletion.current) return
    if (playback.current || !element.paused) { stopPlayback(); return }
    if (isChatRecording()) return
    stopReading()
    registerOriginalVoice(stopPlayback)
    const controller = new AbortController()
    playback.current = controller
    const current = () => playback.current === controller && !controller.signal.aborted
    setNotice('')
    setLoadingAudio(true)
    if (revalidateAudio && playRetryUntil.current <= performance.now()) clearAudio()
    // Consume the authorization for the extra user gesture only once.
    playRetryUntil.current = 0
    let loadedAt: number | undefined
    try {
      if (!objectUrl.current) {
        const clip = audio.current ?? await load(controller.signal)
        if (!current()) return
        if (!clip?.size) throw new Error('Voice clip unavailable')
        if (revalidateAudio) loadedAt = performance.now()
        else audio.current = clip
        objectUrl.current = URL.createObjectURL(clip)
        element.src = objectUrl.current
      }
      await element.play()
      if (current()) setPlaying(true)
    } catch (error) {
      if (!current()) return
      stopPlayback()
      const gestureBlocked = error && typeof error === 'object' && 'name' in error && error.name === 'NotAllowedError'
      const canRetryPrepared = loadedAt !== undefined && performance.now() - loadedAt < playRetryWindow
      const needsTap = gestureBlocked && (!revalidateAudio || canRetryPrepared)
      if (needsTap && loadedAt !== undefined) playRetryUntil.current = loadedAt + playRetryWindow
      if (!needsTap) clearAudio()
      setNotice(needsTap
        ? (zh ? '语音已准备好，请再点一次播放。' : 'Voice message ready. Tap Play again.')
        : (zh ? '语音暂时无法播放，请再试一次。' : 'Voice message could not play. Try again.'))
    } finally {
      if (current()) { playback.current = undefined; setLoadingAudio(false) }
    }
  }

  function closeMenu(restoreFocus = false) {
    setMenu(false)
    setMenuPosition(null)
    setConfirmingDelete(false)
    if (restoreFocus) playButton.current?.focus({ preventScroll: true })
  }

  function cancelHold() {
    if (hold.current) clearTimeout(hold.current.timer)
    hold.current = null
  }

  function openMenu() {
    if (!hasMenu || deletion.current) return
    cancelHold()
    setConfirmingDelete(false)
    setMenu(true)
  }

  function beginHold(event: ReactPointerEvent<HTMLButtonElement>) {
    if (event.button !== 0 || !event.isPrimary) return
    cancelHold()
    suppressPlay.current = false
    if (!hasMenu || deletion.current) return
    hold.current = {
      id: event.pointerId, x: event.clientX, y: event.clientY,
      timer: setTimeout(() => { suppressPlay.current = true; openMenu() }, holdDelay),
    }
  }

  function moveHold(event: ReactPointerEvent<HTMLButtonElement>) {
    const active = hold.current
    if (active?.id !== event.pointerId) return
    if (Math.hypot(event.clientX - active.x, event.clientY - active.y) >= moveTolerance) {
      suppressPlay.current = true
      cancelHold()
    }
  }

  async function transcribe() {
    if (!onTranscribe || transcription.current || deletion.current) return
    if (menu) {
      closeMenu()
      textButton.current?.focus({ preventScroll: true })
    }
    if (transcriptVisible) {
      setTranscriptVisible(false)
      if (revalidateAudio || cacheKey) setTranscript('')
      return
    }
    if (transcript) { setTranscriptVisible(true); return }
    const controller = new AbortController()
    transcription.current = controller
    const current = () => transcription.current === controller && !controller.signal.aborted
    setConverting(true)
    setNotice('')
    try {
      const clip = (revalidateAudio || cacheKey ? undefined : audio.current) ?? await load(controller.signal)
      if (!current()) return
      if (!clip?.size) throw new Error('Voice clip unavailable')
      if (!revalidateAudio) audio.current = clip
      const text = cacheKey
        ? await transcribeLocalClip(cacheKey, clip, controller.signal, onTranscribe)
        : (await onTranscribe(clip, controller.signal)).trim()
      if (!current()) return
      if (!text) throw new Error('No words recognized')
      setTranscript(text)
      setTranscriptVisible(true)
    } catch (error) {
      if (!current()) return
      const silent = error instanceof Error && 'code' in error && error.code === 'NO_SPEECH'
      setNotice(silent
        ? (zh ? '这段语音没有识别出文字。' : 'No words were recognized in this clip.')
        : (zh ? '暂时无法转文字。你仍可以听原声，或稍后再试。' : 'Transcription is unavailable. You can still play the voice message or try again.'))
    } finally {
      if (current()) { transcription.current = undefined; setConverting(false) }
    }
  }

  async function remove() {
    if (!onDelete || deletion.current) return
    const operation = {}
    deletion.current = operation
    setDeleting(true)
    setNotice('')
    stopPlayback()
    transcription.current?.abort()
    transcription.current = undefined
    setConverting(false)
    if (cacheKey) forgetLocalTranscript(cacheKey)
    setTranscript('')
    setTranscriptVisible(false)
    clearAudio()
    closeMenu()
    try {
      if (!await onDelete()) throw new Error('Delete not confirmed')
    } catch {
      if (deletion.current === operation) setNotice(zh ? '语音尚未删除，请重试。' : 'The voice message is still here. Try deleting it again.')
    } finally {
      if (deletion.current === operation) { deletion.current = undefined; setDeleting(false) }
    }
  }

  const playLabel = loadingAudio
    ? (zh ? '正在载入语音，点按取消' : 'Loading voice message. Tap to cancel.')
    : playing ? (zh ? '暂停语音' : 'Pause voice message')
      : (zh ? `播放语音，${seconds} 秒` : `Play voice message, ${seconds} seconds`)
  const transcriptLabel = converting ? (zh ? '转写中…' : 'Transcribing…')
    : transcriptVisible ? (zh ? '收起文字' : 'Hide transcript')
      : transcript ? (zh ? '查看文字' : 'Show transcript') : (zh ? '转文字' : 'Transcribe')

  const popup = menu && <div ref={menuPanel} id={menuId} role="group" aria-label={zh ? '语音消息操作' : 'Voice message actions'}
    className="chat-voice-menu" style={menuPosition ?? { left: 0, top: 0, visibility: 'hidden' }}
    onClick={event => event.stopPropagation()} onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); closeMenu(true) } }}>
      {confirmingDelete ? <>
        <p className="chat-voice-menu-confirm">{zh ? '删除这条语音？' : 'Delete this voice message?'}</p>
        <button type="button" onClick={() => closeMenu(true)}>{zh ? '取消' : 'Cancel'}</button>
        <button type="button" data-danger onClick={() => void remove()}>{zh ? '删除' : 'Delete'}</button>
      </> : <>
        {onTranscribe && <button type="button" onClick={() => void transcribe()} disabled={converting}>{transcriptLabel}</button>}
        {onDelete && <button type="button" data-danger onClick={() => setConfirmingDelete(true)}>{zh ? '删除' : 'Delete'}</button>}
      </>}
    </div>

  return <div className="chat-voice-message animate-rise" data-direction={direction} role="group"
    aria-label={direction === 'incoming' ? (zh ? '收到的语音' : 'Received voice message') : (zh ? '发出的语音' : 'Sent voice message')}
    onClick={event => event.stopPropagation()}>
    <div ref={bubble} className="chat-voice-bubble" style={{ '--voice-play-width': `${84 + Math.min(seconds, 20) * 3}px` } as CSSProperties}>
      <button ref={playButton} type="button" aria-label={playLabel} aria-busy={loadingAudio} disabled={deleting} className="chat-voice-play"
        onPointerDown={beginHold} onPointerMove={moveHold} onPointerUp={cancelHold} onPointerCancel={cancelHold} onPointerLeave={cancelHold}
        onContextMenu={event => { if (hasMenu) { event.preventDefault(); suppressPlay.current = true; openMenu() } }}
        onKeyDown={event => { if (hasMenu && (event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10')) { event.preventDefault(); openMenu() } }}
        onClick={event => {
          if (suppressPlay.current) { suppressPlay.current = false; if (event.detail !== 0) return }
          if (menu) { closeMenu(); return }
          void pressPlay()
        }}>
        {playing ? <Pause weight="fill" className="size-[17px]" aria-hidden /> : <I.Voice className="size-[18px]" aria-hidden />}
        <span className="tabular-nums" aria-hidden>{seconds}″</span>
      </button>
      {onTranscribe && <button ref={textButton} type="button" onClick={() => void transcribe()} disabled={converting || deleting}
        aria-label={transcriptLabel} title={transcriptLabel}
        aria-busy={converting} aria-expanded={transcript ? transcriptVisible : undefined} aria-controls={transcriptVisible ? transcriptId : undefined}
        className="chat-voice-transcribe">{converting ? <span className="chat-voice-spinner" aria-hidden /> : <I.Captions className="size-[18px]" aria-hidden />}</button>}
    </div>
    {hasMenu && <button className="sr-only focus:not-sr-only focus:min-h-11" type="button" aria-expanded={menu} aria-controls={menu ? menuId : undefined}
      aria-label={zh ? '语音消息更多操作' : 'More voice message actions'} onClick={openMenu}>{zh ? '语音操作' : 'Voice actions'}</button>}
    <audio ref={player} preload="none" hidden onPause={() => setPlaying(false)} onEnded={() => stopPlayback()} />
    {transcriptVisible && <div ref={transcriptPanel} id={transcriptId} role="status" aria-label={zh ? '转写文字' : 'Transcript'} className="chat-voice-transcript">{transcript}</div>}
    <span className="chat-voice-time">{time}</span>
    {popup && (menuHost ? createPortal(popup, menuHost) : popup)}
    {(notice || deleting) && <p role="status" className="chat-voice-status">
      {deleting ? (zh ? '正在删除…' : 'Deleting…') : notice}
    </p>}
  </div>
}
