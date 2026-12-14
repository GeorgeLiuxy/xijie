// Shared between the native reader, WebView audio elements and press-to-record.
// The current owner includes pending loads, not just already audible playback.
let originalVoice: (() => void) | undefined
let recording: object | null = null

export function stopOriginalVoice() {
  const stop = originalVoice
  originalVoice = undefined
  stop?.()
}

export function registerOriginalVoice(stop: () => void) {
  originalVoice = stop
}

export function releaseOriginalVoice(stop: () => void) {
  if (originalVoice === stop) originalVoice = undefined
}

export function beginChatRecording(session: object) {
  recording = session
}

export function endChatRecording(session: object | null) {
  if (session === recording) recording = null
}

export function isChatRecording() {
  return recording !== null
}
