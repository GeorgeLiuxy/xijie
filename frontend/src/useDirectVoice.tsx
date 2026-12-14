import { useLayoutEffect, useEffect, useRef, useState } from 'react'
import { isZh, useI18n, fmtTime } from './i18n'
import { nid, type Msg, type Person } from './model'
import { Sheet, haptic } from './ui'
import { useNativeBack } from './mobile/back'
import { offlineModels, localTranscription, stopReading } from './mobile/offlineModels'
import type { VoiceCallContext } from './voiceCalls'
import { VoiceInputError } from './voiceInput'
import { requestVoiceTranscription, startVoiceRecording } from './recordedVoiceInput'
import { readPreviewChatVoice, removePreviewChatVoice, savePreviewChatVoice } from './chatVoiceStorage'
import { clearChatVoiceOutbox, readChatVoiceOutbox, saveChatVoiceOutbox, type ChatVoiceOutboxScope } from './chatVoiceOutbox'
import { loadServiceVoice, useServiceChatVoices, type PendingChatVoice } from './serviceChatVoices'
import { ChatVoiceMessage } from './ChatVoiceMessage'
import { beginChatRecording, endChatRecording, isChatRecording } from './mobile/audioFocus'

export const serviceVoiceMessagesEnabled = import.meta.env.VITE_XIJIE_CHAT_VOICE_MESSAGES_ENABLED === 'true'
const recordedTranscriptionEnabled = import.meta.env.VITE_XIJIE_VOICE_TRANSCRIPTION_ENABLED === 'true'

type VoiceHistory = ReturnType<typeof useServiceChatVoices>
type VoiceContext = VoiceCallContext & { conversationId: string }
type Params = {
  voiceHistory: VoiceHistory
  voiceContext?: VoiceContext
  serviceAccount: boolean
  voiceSuspended: boolean
  draftOwner: string
  person: Person
  demoThread: Msg[]
  setThread: (change: (messages: Msg[]) => Msg[], saveNow: boolean) => boolean
  remote: { sending: boolean; pendingText?: string }
  beam: () => void
  setComposerStatus: (text: string | null) => void
}

// Voice clips are a separate, explicit action. Dictation still populates the editable draft.
export function useDirectVoice({ voiceHistory, voiceContext, serviceAccount, voiceSuspended, draftOwner, person,
  demoThread, setThread, remote, beam, setComposerStatus }: Params) {
  const { t, lang } = useI18n()
  const nowT = () => fmtTime(lang)
  const voiceRecords = voiceHistory.messages
  const voiceOutboxScope: ChatVoiceOutboxScope | undefined = serviceAccount
    ? voiceContext && { mode: 'service', owner: 'account.' + voiceContext.accountId, personId: voiceContext.personId }
    : { mode: 'preview', owner: draftOwner, personId: String(person.id) }
  const [voiceMode, setVoiceMode] = useState(false)
  const [speechNotice,setSpeechNotice]=useState(false),[speechAllowed,setSpeechAllowed]=useState(false),[voiceFinishing,setVoiceFinishing]=useState(false)
  const recording = useRef<ReturnType<typeof startVoiceRecording> | null>(null), holdCanceled = useRef(false), holdStartY = useRef(0)
  const [unsentVoice, setUnsentVoice] = useState<PendingChatVoice | null>(null)
  const [checkingVoiceOutbox, setCheckingVoiceOutbox] = useState(!!voiceOutboxScope)
  const [voiceRecoveryStatus, setVoiceRecoveryStatus] = useState<string | null>(null)
  const storedVoice = useRef<string | null>(null)
  const voiceLifetime = useRef<object | null>(null)
  const voiceSending = useRef(false)
  const holdPointer = useRef<number | null>(null)
  const releasedVoice = useRef(false)
  const [hold, setHold] = useState<null | { y: number; cancel: boolean; text: string }>(null)
  const holdSession = useRef<object | null>(null)
  useLayoutEffect(() => {
    const lifetime = {}
    voiceLifetime.current = lifetime
    voiceSending.current = false
    storedVoice.current = null
    setUnsentVoice(null)
    setVoiceRecoveryStatus(null)
    setCheckingVoiceOutbox(!!voiceOutboxScope)
    setVoiceMode(false)
    setSpeechNotice(false)
    setSpeechAllowed(false)
    setVoiceFinishing(false)
    setHold(null)
    if (voiceOutboxScope) void readChatVoiceOutbox(voiceOutboxScope).then(clip => {
      if (!clip || voiceLifetime.current !== lifetime) return
      storedVoice.current = clip.id
      setUnsentVoice(clip)
    }).catch(() => { /* A new recording can still retry local storage after an unavailable read. */ }).finally(() => {
      if (voiceLifetime.current === lifetime) setCheckingVoiceOutbox(false)
    })
    const suspend = () => { cancelHold(); setVoiceMode(false) }
    const visibilityChanged = () => { if (document.hidden) suspend() }
    document.addEventListener('visibilitychange', visibilityChanged)
    window.addEventListener('pagehide', suspend)
    return () => {
      voiceLifetime.current = null
      endChatRecording(holdSession.current)
      holdSession.current = null
      holdPointer.current = null
      recording.current?.cancel()
      recording.current = null
      document.removeEventListener('visibilitychange', visibilityChanged)
      window.removeEventListener('pagehide', suspend)
    }
  }, [draftOwner, person.id, serviceAccount, voiceContext?.accountId, voiceContext?.sessionId, voiceContext?.conversationId, voiceOutboxScope?.owner, voiceOutboxScope?.personId])
  useEffect(() => {
    if (!unsentVoice || !voiceOutboxScope || voiceSending.current
      || !(serviceAccount ? voiceRecords : demoThread).some(message => message.kind === 'voice' && message.voiceId === unsentVoice.id)) return
    const id = unsentVoice.id
    storedVoice.current = null
    setUnsentVoice(current => current?.id === id ? null : current)
    setVoiceRecoveryStatus(null)
    void clearChatVoiceOutbox(voiceOutboxScope, id).catch(() => {})
  }, [unsentVoice, voiceFinishing, serviceAccount, voiceRecords, demoThread, voiceOutboxScope?.owner, voiceOutboxScope?.personId])
  useLayoutEffect(() => {
    if (!voiceSuspended) return
    stopReading()
    cancelHold()
    setVoiceMode(false)
    setSpeechNotice(false)
  }, [voiceSuspended])
  /* 按住录音，松手发送原声，上滑取消。 */
  const speechFailure = (error: unknown) => {
    const code = error instanceof VoiceInputError ? error.code : undefined
    const zh = isZh(lang)
    if (code === 'MICROPHONE_DENIED') setComposerStatus(zh ? '请在系统设置中允许使用麦克风，也可以直接打字。' : 'Allow microphone access in Settings, or type your message.')
    else if (code === 'NO_SPEECH') setComposerStatus(zh ? '录音太短，未发送。请按住说完再松开。' : 'The recording was too short. Hold until you finish speaking.')
    else if (code === 'RECOGNITION_UNAVAILABLE') setComposerStatus(zh ? '暂时无法录制语音，可以直接打字。' : 'Recording is unavailable right now. You can type instead.')
    else setComposerStatus(zh ? '录音没有完成，这条语音未发送。请再试一次。' : 'Recording did not finish. No voice message was sent.')
  }
  const toggleVoice = () => {
    if (voiceMode) { cancelHold(); setVoiceMode(false); return }
    if (serviceAccount && !voiceContext || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      speechFailure(new VoiceInputError('RECOGNITION_UNAVAILABLE'))
      return
    }
    if (!speechAllowed) { setSpeechNotice(true); return }
    setComposerStatus(null)
    setVoiceMode(true)
  }
  const startHold = (e: Pick<React.PointerEvent, 'pointerId' | 'button' | 'clientY' | 'isPrimary'> & {currentTarget?: Element}) => {
    if (!voiceOutboxScope || checkingVoiceOutbox || voiceSuspended || e.button !== 0 || e.isPrimary === false || holdSession.current || voiceSending.current || unsentVoice) return
    if (serviceAccount && !voiceContext) { speechFailure(new VoiceInputError('RECOGNITION_UNAVAILABLE')); return }
    if (!speechAllowed) { setSpeechNotice(true); return }
    if (remote.sending || remote.pendingText !== undefined) {
      setComposerStatus(isZh(lang) ? '请先完成上一次发送。' : 'Finish the previous send first.')
      return
    }
    e.currentTarget?.setPointerCapture?.(e.pointerId)
    const session = {}
    holdSession.current = session
    beginChatRecording(session)
    stopReading()
    holdPointer.current = e.pointerId
    releasedVoice.current = false
    holdCanceled.current = false
    holdStartY.current = e.clientY
    const zh = isZh(lang)
    setComposerStatus(null)
    setHold({ y: e.clientY, cancel: false, text: zh ? '正在开启麦克风…' : 'Starting microphone…' })
    try {
      const take = startVoiceRecording({
        mediaDevices: navigator.mediaDevices,
        Recorder: typeof MediaRecorder === 'undefined' ? undefined : MediaRecorder,
        onRecording: () => {
          if (holdSession.current !== session) return
          haptic(10)
          setHold(h => h && { ...h, text: zh ? '正在录音' : 'Recording' })
        },
        onLimit: () => {
          if (holdSession.current === session) setHold(h => h && { ...h, text: zh ? '已录满 20 秒，松开即可发送' : '20 seconds recorded. Release to send.' })
        },
        onError: code => {
          if (holdSession.current !== session) return
          cancelHold()
          speechFailure(new VoiceInputError(code))
        },
      })
      if (holdSession.current === session) recording.current = take
      else take.cancel()
    } catch (error) { cancelHold(); speechFailure(error) }
  }
  const moveHold = (e: React.PointerEvent) => {
    if (!holdSession.current || releasedVoice.current || holdPointer.current !== e.pointerId) return
    holdCanceled.current = holdStartY.current - e.clientY > 70
    setHold(h => h && { ...h, cancel: holdCanceled.current })
  }
  const cancelHold = () => {
    endChatRecording(holdSession.current)
    holdSession.current = null
    holdPointer.current = null
    releasedVoice.current = false
    recording.current?.cancel()
    recording.current = null
    if (!voiceSending.current) setVoiceFinishing(false)
    setHold(null)
  }
  const deliverVoice = async (clip: PendingChatVoice) => {
    const scope = voiceLifetime.current
    if (!scope || !voiceOutboxScope || voiceSending.current) return
    voiceSending.current = true
    setVoiceFinishing(true)
    setUnsentVoice(clip)
    setVoiceRecoveryStatus(null)
    setComposerStatus(null)
    let persisted = storedVoice.current === clip.id
    let sendingStarted = false
    try {
      await saveChatVoiceOutbox(voiceOutboxScope, clip)
      persisted = true
      if (voiceLifetime.current !== scope) return
      storedVoice.current = clip.id
      sendingStarted = true
      if (serviceAccount) {
        if (!voiceContext) throw new Error('Conversation unavailable')
        await voiceHistory.send(clip)
      } else {
        if (!await readPreviewChatVoice(draftOwner, clip.id)) {
          try { await savePreviewChatVoice(draftOwner, clip.id, clip.audio) }
          catch (error) { if (!await readPreviewChatVoice(draftOwner, clip.id)) throw error }
        }
        if (voiceLifetime.current !== scope) {
          await removePreviewChatVoice(draftOwner, clip.id)
          return
        }
        const saved = setThread(messages => messages.some(message => message.kind === 'voice' && message.voiceId === clip.id) ? messages : [...messages, {
          id: nid(), kind: 'voice', voiceId: clip.id, durationMs: clip.durationMs, time: nowT(), at: Date.now(),
        }], true)
        if (!saved) {
          await removePreviewChatVoice(draftOwner, clip.id).catch(() => {})
          throw new Error('Could not save voice history')
        }
      }
      await clearChatVoiceOutbox(voiceOutboxScope, clip.id).catch(() => {})
      if (voiceLifetime.current !== scope) return
      storedVoice.current = null
      setUnsentVoice(null)
      beam()
      haptic(6)
    } catch (error) {
      if (voiceLifetime.current !== scope) return
      const zh = isZh(lang)
      const tooLarge = error instanceof Error && 'status' in error && error.status === 413
      setVoiceRecoveryStatus(!persisted
        ? (zh ? '录音只暂存在当前页面，尚未发送。离开前可以重试保存和发送。' : 'The recording is only held on this page and has not been sent. Retry before leaving.')
        : !sendingStarted
          ? (zh ? '暂时无法继续发送，本机录音仍可重试。' : 'Sending could not start. You can retry the recording kept on this device.')
          : tooLarge
            ? (zh ? '这段录音太大。请停止重试，再录一段短一点的语音。' : 'This recording is too large. Stop retrying and record a shorter message.')
            : (zh ? '语音发送结果未确认，录音已保留，可以重试。' : 'Sending is unconfirmed. Your recording is kept for retry.'))
    } finally {
      if (voiceLifetime.current === scope) {
        voiceSending.current = false
        setVoiceFinishing(false)
      }
    }
  }
  const endHold = (e: Pick<React.PointerEvent, 'pointerId' | 'clientY'>) => {
    const session = holdSession.current, take = recording.current
    if (!session || !take || releasedVoice.current || holdPointer.current !== e.pointerId) return
    if (holdCanceled.current || holdStartY.current - e.clientY > 70) { cancelHold(); return }
    releasedVoice.current = true
    setHold(null)
    setVoiceFinishing(true)
    void take.finish().then(clip => {
      if (holdSession.current !== session) return
      endChatRecording(session)
      holdSession.current = null
      holdPointer.current = null
      recording.current = null
      void deliverVoice({ ...clip, id: crypto.randomUUID() })
    }).catch(error => {
      if (holdSession.current !== session) return
      cancelHold()
      speechFailure(error)
    })
  }
  const discardVoice = async () => {
    if (!unsentVoice || !voiceOutboxScope || voiceSending.current) return
    const lifetime = voiceLifetime.current
    const id = unsentVoice.id
    if (storedVoice.current === id) {
      voiceSending.current = true
      try { await clearChatVoiceOutbox(voiceOutboxScope, id) }
      catch {
        if (voiceLifetime.current === lifetime) setVoiceRecoveryStatus(isZh(lang) ? '暂时无法清除这段录音，请重试。' : 'This recording could not be cleared. Try again.')
        return
      } finally { if (voiceLifetime.current === lifetime) voiceSending.current = false }
    }
    if (voiceLifetime.current !== lifetime) return
    storedVoice.current = null
    setUnsentVoice(null)
    setVoiceRecoveryStatus(null)
    setComposerStatus(serviceAccount
      ? isZh(lang) ? '已停止重试。若这条语音已发送，会留在聊天记录中。' : 'Retry stopped. Any voice message already sent remains in the chat.'
      : null)
  }
  const deleteVoice = async (voice: Extract<Msg, { kind: 'voice' }>) => {
    if (serviceAccount) return voiceHistory.remove(voice.voiceId)
    const audio = await readPreviewChatVoice(draftOwner, voice.voiceId)
    await removePreviewChatVoice(draftOwner, voice.voiceId)
    const saved = setThread(messages => messages.filter(message => message.id !== voice.id), true)
    if (!saved && audio) await savePreviewChatVoice(draftOwner, voice.voiceId, audio)
    return saved
  }

  const close = () => { cancelHold(); setVoiceMode(false); setSpeechNotice(false) }
  useNativeBack(() => { close(); return true }, voiceMode && !speechNotice, 10)
  const render = (m: Extract<Msg, {kind:'voice'}>) => (
<ChatVoiceMessage time={m.time} durationMs={m.durationMs} direction={m.direction}
                localTranscriptKey={offlineModels && !serviceAccount && !voiceContext && draftOwner && draftOwner !== 'login.undefined'
                  ? JSON.stringify([draftOwner, person.localId ?? person.id, m.id, m.voiceId, m.direction ?? 'outgoing']) : undefined}
                revalidateAudio={serviceAccount}
                load={signal => serviceAccount
                  ? voiceContext ? loadServiceVoice(voiceContext, m.voiceId, signal) : Promise.resolve(undefined)
                  : readPreviewChatVoice(draftOwner, m.voiceId)}
                onTranscribe={recordedTranscriptionEnabled && (!serviceAccount || !!voiceContext) && (serviceAccount || !offlineModels || localTranscription) ? (audio, signal) => requestVoiceTranscription(audio, signal, voiceContext) : undefined}
                onDelete={m.direction === 'incoming' ? undefined : () => deleteVoice(m)} />
  )
  const status = <>
        {voiceHistory.loadError && <div className="flex items-center gap-2 px-2 text-[12px] leading-relaxed text-ink-soft">
          <p role="status" className="min-w-0 flex-1">{voiceHistory.loadError}</p>
          <button type="button" className="min-h-11 shrink-0 text-[13px] text-sky-deep" onClick={() => { void voiceHistory.retryLoad() }}>
            {isZh(lang) ? '重试读取语音' : 'Reload voice messages'}
          </button>
        </div>}
        {unsentVoice && !voiceFinishing && <div className="px-2 text-[13px]">
          <p id="chat-voice-recovery-status" role="status" className="text-[12px] leading-relaxed text-ink-soft">
            {voiceRecoveryStatus ?? (isZh(lang) ? '有一段待发送语音保存在这台设备。' : 'There is an unsent voice message on this device.')}
          </p>
          <div className="flex gap-4 text-sky-deep">
            <button type="button" className="min-h-11" onClick={() => { void deliverVoice(unsentVoice) }}>{isZh(lang) ? '重试发送' : 'Retry sending'}</button>
            <button type="button" className="min-h-11" onClick={() => { void discardVoice() }}>{isZh(lang) ? '停止重试' : 'Stop retrying'}</button>
          </div>
        </div>}

  </>
  const control = voiceMode && <div className="flex w-full items-center gap-2">
    <button type="button" onClick={close} className="min-h-11 px-2 text-[13px] text-sky-deep" aria-label={t('talk.keyboardMode')}>
      {isZh(lang) ? '键盘' : 'Type'}
    </button>
    <button type="button" disabled={voiceFinishing || checkingVoiceOutbox || remote.sending || !!unsentVoice}
      aria-busy={voiceFinishing || checkingVoiceOutbox} onPointerDown={startHold} onPointerMove={moveHold}
      onPointerUp={endHold} onPointerCancel={e => { if (holdPointer.current === e.pointerId) cancelHold() }}
      onLostPointerCapture={e => { if (holdPointer.current === e.pointerId && !releasedVoice.current) cancelHold() }}
      onKeyDown={e => {
        if (e.key === 'Escape') { e.preventDefault(); close(); return }
        if (e.key !== 'Enter' && e.key !== ' ') return
        e.preventDefault()
        if (!e.repeat) startHold({ pointerId: -1, button: 0, clientY: 0, isPrimary: true })
      }}
      onKeyUp={e => {
        if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); endHold({ pointerId: -1, clientY: 0 }) }
      }}
      onBlur={() => { if (holdPointer.current === -1 && !releasedVoice.current) cancelHold() }}
      className="min-h-11 min-w-0 flex-1 touch-none select-none rounded-[22px] bg-paper/80 text-[15px] font-medium ring-1 ring-line">
      {voiceFinishing ? isZh(lang) ? '正在发送语音…' : 'Sending voice message…' :
       checkingVoiceOutbox ? isZh(lang) ? '正在检查待发送语音…' : 'Checking unsent recordings…' :
       hold ? hold.cancel ? t('talk.releaseCancel') : hold.text + ' · ' + t('talk.slideCancel') :
       isZh(lang) ? '按住录音，松开发送' : 'Hold to record, release to send'}
    </button>
  </div>
  const notice = <>
      {speechNotice && <Sheet title={isZh(lang) ? '发送语音' : 'Send voice messages'} onClose={() => setSpeechNotice(false)}
        footer={<button onClick={() => { setSpeechAllowed(true); setSpeechNotice(false); setVoiceMode(true) }} className="w-full rounded-full btn-dark py-3 text-paper">{isZh(lang) ? '允许录音' : 'Allow recording'}</button>}>
        <p className="text-sm leading-relaxed text-ink-soft">{serviceAccount
          ? isZh(lang) ? '按住录音，松手后原声会保存到这段私聊，点语音消息可以回听。上滑松开可取消。' : 'Hold to record and release to save the original voice message in this private chat. Tap it to listen. Slide up and release to cancel.'
          : isZh(lang) ? '按住录音，松手后可在当前聊天里回听。录音保存在这台设备。上滑松开可取消。' : 'Hold to record and release to keep the original voice in this chat on this device. Slide up and release to cancel.'}</p>
        {recordedTranscriptionEnabled && (!offlineModels || localTranscription) && <p className="mt-2 text-sm leading-relaxed text-ink-soft">{offlineModels
          ? isZh(lang) ? '点「转文字」后，录音会在这台设备上识别，无需上传。' : 'Tap Transcribe to recognize speech on this device. No upload is needed.'
          : isZh(lang) ? '主动点「转文字」时，才会把这段录音发给西界识别。' : 'The recording is sent to Elynear for recognition only when you choose Transcribe.'}</p>}
      </Sheet>}

  </>
  return { render, status, control, notice, open: toggleVoice, active: voiceMode }
}
