import { createPersonVoiceRecorder, type VoiceRecorderConstructor, type VoiceRecorderState } from './personVoiceRecorder'
import { offlineModels, transcribeOffline } from './mobile/offlineModels'
import { VoiceInputError } from './voiceInput'

type TranscriptionSession = { sessionId: string; onUnauthorized: () => void }

export async function requestVoiceTranscription(audio: Blob, signal: AbortSignal, session?: TranscriptionSession) {
  if (offlineModels && !session) {
    try { return await transcribeOffline(audio, signal) }
    catch (error) {
      signal.throwIfAborted()
      const code = (error as { code?: string } | null)?.code
      throw new VoiceInputError(code === 'NO_SPEECH' ? code : code === 'VOICE_TRANSCRIPTION_BUSY' ? 'RECOGNITION_BUSY' : 'RECOGNITION_UNAVAILABLE')
    }
  }
  const headers = new Headers({ 'Content-Type': audio.type.split(';', 1)[0] || 'application/octet-stream' })
  if (session) {
    if (!session.sessionId.trim()) throw new VoiceInputError('SESSION_EXPIRED')
    headers.set('X-Xijie-Expected-Session', session.sessionId)
  }
  const response = await fetch('/v1/conversations/voice-transcriptions', {
    method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
    headers, body: audio, signal,
  }).catch(() => {
    signal.throwIfAborted()
    throw new VoiceInputError('RECOGNITION_NETWORK_ERROR')
  })
  signal.throwIfAborted()
  if (response.status === 401) {
    session?.onUnauthorized()
    throw new VoiceInputError('SESSION_EXPIRED')
  }
  if (response.status === 422) throw new VoiceInputError('NO_SPEECH')
  if (response.status === 429) throw new VoiceInputError('RECOGNITION_BUSY')
  if (response.status === 503) throw new VoiceInputError('RECOGNITION_UNAVAILABLE')
  if (!response.ok) throw new VoiceInputError('RECOGNITION_FAILED')
  const body = await response.json().catch(() => null)
  signal.throwIfAborted()
  if (typeof body?.data?.text !== 'string') throw new VoiceInputError('RECOGNITION_FAILED')
  const text = body.data.text.trim()
  if (!text) throw new VoiceInputError('NO_SPEECH')
  return text
}

export type VoiceRecording = { audio: Blob; durationMs: number }

export function startVoiceRecording(options: {
  mediaDevices?: Pick<MediaDevices, 'getUserMedia'>
  Recorder?: VoiceRecorderConstructor
  onLimit: () => void
  onError: (code: string) => void
  onRecording?: () => void
  maximumMs?: number
}) {
  if (!options.mediaDevices?.getUserMedia || !options.Recorder) throw new VoiceInputError('RECOGNITION_UNAVAILABLE')

  const controller = new AbortController()
  let state: VoiceRecorderState = 'idle'
  let released = false
  let recordingStartedAt = 0
  let stoppedAt = 0
  let settle!: (result: VoiceRecording | VoiceInputError) => void
  const captured = new Promise<VoiceRecording | VoiceInputError>(resolve => { settle = resolve })
  const maximumMs = options.maximumMs ?? 20_000
  const recorder = createPersonVoiceRecorder({
    mediaDevices: options.mediaDevices,
    Recorder: options.Recorder,
    maximumMs,
    onState: next => {
      state = next
      if (next === 'recording') {
        recordingStartedAt = performance.now()
        options.onRecording?.()
      }
    },
    onBlob: audio => {
      const durationMs = Math.max(0, Math.min(maximumMs, Math.round((stoppedAt || performance.now()) - recordingStartedAt)))
      settle(durationMs >= 250 ? { audio, durationMs } : new VoiceInputError('NO_SPEECH'))
      if (!released) options.onLimit()
    },
    onError: code => {
      const reason = code === 'NO_AUDIO_CAPTURED' ? 'NO_SPEECH' : code
      settle(new VoiceInputError(reason))
      if (!released) options.onError(reason)
    },
  })
  void recorder.start()

  return {
    cancel() {
      controller.abort()
      recorder.dispose()
      settle(new VoiceInputError('RECOGNITION_CANCELED'))
    },
    async finish() {
      released = true
      if (state === 'requesting') {
        recorder.dispose()
        settle(new VoiceInputError('NO_SPEECH'))
      } else if (state === 'recording') {
        stoppedAt = performance.now()
        recorder.stop()
      }
      const recording = await captured
      if (recording instanceof VoiceInputError) throw recording
      controller.signal.throwIfAborted()
      return recording
    },
  }
}
