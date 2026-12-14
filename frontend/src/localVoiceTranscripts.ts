// Only successful on-device results live here. Never retain clips, promises or session credentials.
const lifetime = 5 * 60_000
const capacity = 32
const results = new Map<string, { digest: string; text: string; expires: number; timer: ReturnType<typeof setTimeout> }>()
let revision = 0

function drop(key: string) {
  const entry = results.get(key)
  if (entry) clearTimeout(entry.timer)
  results.delete(key)
}

export function forgetLocalTranscript(key: string) {
  revision++
  drop(key)
}

function clear() {
  revision++
  for (const key of results.keys()) drop(key)
}

// The chat may already be unmounted when the user signs out or withdraws consent.
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('pagehide', clear)
  window.addEventListener('xijie:consents-changed', clear)
  window.addEventListener('xijie:private-drafts-erased', clear)
  window.addEventListener('xijie:voice-transcripts-cleared', clear)
}

function remember(key: string, digest: string, text: string) {
  drop(key)
  const first = results.keys().next().value
  if (results.size >= capacity && first !== undefined) drop(first)
  results.set(key, { digest, text, expires: Date.now() + lifetime, timer: setTimeout(() => drop(key), lifetime) })
}

async function fingerprint(clip: Blob) {
  // A missing secure context or a large recording must never prevent transcription.
  if (!clip.size || clip.size > 8 * 1024 * 1024 || !globalThis.crypto?.subtle) return
  try {
    const hash = await crypto.subtle.digest('SHA-256', await clip.arrayBuffer())
    return clip.type + '/' + Array.from(new Uint8Array(hash)).join('.')
  } catch { return undefined }
}

export async function transcribeLocalClip(key: string, clip: Blob, signal: AbortSignal,
  recognize: (audio: Blob, signal: AbortSignal) => Promise<string>) {
  signal.throwIfAborted()
  const started = revision
  const digest = await fingerprint(clip)
  signal.throwIfAborted()
  const previous = results.get(key)
  if (digest && previous && previous.digest === digest && previous.expires > Date.now()) return previous.text
  const text = (await recognize(clip, signal)).trim()
  signal.throwIfAborted()
  if (digest && text && text.length <= 4096 && started === revision) remember(key, digest, text)
  return text
}
