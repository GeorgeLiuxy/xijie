import { isChatRecording, stopOriginalVoice } from './audioFocus'

// Only the self-contained Android experience opts into local inference.
export const offlineModels = import.meta.env?.VITE_XIJIE_AUTH_MODE === 'preview' && import.meta.env?.VITE_XIJIE_OFFLINE_MODELS === 'true'

const bundledChat = offlineModels && import.meta.env?.VITE_XIJIE_LOCAL_CHAT === 'true'
export const splitModels = offlineModels && import.meta.env?.VITE_XIJIE_SPLIT_MODELS === 'true'
export let localChat = bundledChat && !splitModels
export let localTranscription = offlineModels && !splitModels
export let localReader = offlineModels && !splitModels
export let localClone = offlineModels && !splitModels

// A split change restarts the app. Resolve one capability snapshot before
// importing the UI, so missing features never race the first user action.
export async function detectModelPacks() {
  if (!splitModels) return
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const installed = await Promise.race([
      localCall<Record<string, boolean>>('LocalVoice', 'modelPacks', {}),
      new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), 1800) }),
    ])
    localTranscription = installed?.voice === true
    localReader = installed?.tts === true
    localClone = installed?.clone === true && localReader
    localChat = bundledChat && installed?.chat === true
  } catch {
    localChat = localTranscription = localReader = localClone = false
  } finally { clearTimeout(timer) }
}

type Native = {
  getPlatform: () => string
  nativePromise: (plugin: string, method: string, data: object) => Promise<unknown>
}

export async function localCall<T>(plugin: 'LocalVoice' | 'LocalChat' | 'LocalSpeech', method: string, data: object): Promise<T> {
  const bridge = (window as Window & { Capacitor?: Native }).Capacitor
  if (!offlineModels || bridge?.getPlatform?.() !== 'android') throw new Error('Offline model unavailable')
  return await bridge.nativePromise(plugin, method, data) as T
}

export async function decodeSpeech(audio: Blob, signal: AbortSignal, reference = false) {
  signal.throwIfAborted()
  if (!audio.size || audio.size > 3 * 1024 * 1024) throw new Error('Invalid audio')
  // decodeAudioData also handles WebM/Opus clips from older versions of the app.
  const decoder = new OfflineAudioContext(1, 1, 16000)
  const decoded = await decoder.decodeAudioData(await audio.arrayBuffer())
  signal.throwIfAborted()
  if (reference && (decoded.length < 3 * 16000 || decoded.length > 12 * 16000)) throw new Error('Invalid reference duration')
  if (!decoded.length || decoded.length > 65 * 16000 || decoded.sampleRate !== 16000) throw new Error('Invalid duration')
  const mono = new Float32Array(decoded.length)
  for (let channel = 0; channel < decoded.numberOfChannels; channel++) {
    const samples = decoded.getChannelData(channel)
    for (let i = 0; i < mono.length; i++) mono[i] += samples[i] / decoded.numberOfChannels
  }
  const pcm = new DataView(new ArrayBuffer(mono.length * 2))
  for (let i = 0; i < mono.length; i++) {
    pcm.setInt16(2 * i, Math.min(32767, Math.max(-32768, Math.round(mono[i] * 32768))), true)
  }
  const bytes = new Uint8Array(pcm.buffer)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(binary)
}

export async function transcribeOffline(audio: Blob, signal: AbortSignal) {
  if (!localTranscription) throw new Error('Offline transcription unavailable')
  const pcm = await decodeSpeech(audio, signal)
  return transcribePcm(pcm, signal)
}

export async function transcribePcm(pcm: string, signal: AbortSignal) {
  signal.throwIfAborted()
  if (!localTranscription) throw new Error('Offline transcription unavailable')
  const result = await localCall<{ text: string }>('LocalVoice', 'transcribe', { pcm, sampleRate: 16000 })
  signal.throwIfAborted()
  if (typeof result?.text !== 'string' || !result.text.trim()) throw new Error('Invalid transcript')
  return result.text.trim()
}

export function referenceKey(owner?: string, localId?: string) {
  if (!offlineModels || !owner || owner === 'login.undefined' || !localId || !/^[a-f\d-]{36}$/i.test(localId)) return
  return JSON.stringify([owner, localId])
}

export function manageReference(key: string, action: 'status' | 'forget' | 'save',
  sample?: { referencePcm: string; referenceText: string; authorized: true }) {
  if (!offlineModels) return Promise.reject(new Error('Offline model unavailable'))
  return localCall<{ ready: boolean }>('LocalSpeech', 'reference', { referenceKey: key, action, ...sample })
}

export function stopReading() {
  stopOriginalVoice()
  if (offlineModels) void localCall('LocalSpeech', 'stop', {}).catch(() => {})
  window.speechSynthesis?.cancel()
}

export function readOffline(text: string, lang: string, onError?: () => void,
  options?: { voice: 'male' | 'female'; timbre: 'warm' | 'bright' | 'deep'; referenceKey?: string }, onDone?: () => void) {
  if (!offlineModels || isChatRecording()) { onDone?.(); return }
  stopOriginalVoice()
  void localCall('LocalSpeech', 'speak', { text, lang, voice: options?.voice, timbre: options?.timbre, referenceKey: localClone ? options?.referenceKey : undefined, cacheScope: options?.referenceKey }).catch(error => {
    if (error?.code !== 'SPEECH_CANCELLED') onError?.()
  }).finally(onDone)
}
