import { request as httpRequest } from 'node:http'

const maximumBytes = 3 * 1024 * 1024
const formats = new Set(['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/wav', 'audio/x-wav', 'audio/aac', 'video/webm', 'video/mp4'])
const endpoint = '/transcribe'
const problems = {
  400: ['INVALID_VOICE_AUDIO', 'The voice recording is invalid.'],
  413: ['VOICE_AUDIO_TOO_LARGE', 'The voice recording is too large.'],
  415: ['UNSUPPORTED_VOICE_AUDIO', 'This voice recording format is unsupported.'],
  422: ['NO_SPEECH', 'No words could be recognized.'],
  429: ['VOICE_TRANSCRIPTION_BUSY', 'Voice transcription is busy.'],
  503: ['VOICE_TRANSCRIPTION_UNAVAILABLE', 'Voice transcription is unavailable.'],
}

export class TranscriptionProblem extends Error {
  constructor(status) {
    const [code, message] = problems[status] ?? problems[503]
    super(message)
    this.status = problems[status] ? status : 503
    this.code = code
  }
}

export function voiceTranscriptionOrigin(value) {
  if (!value?.trim()) return undefined
  const url = new URL(value)
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !Number(url.port) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('XIJIE_VOICE_TRANSCRIPTION_ORIGIN must be an HTTP loopback origin with an explicit port.')
  }
  return url.origin
}

export async function readAudio(request, byteLimit = maximumBytes) {
  const contentType = request.headers['content-type']?.split(';', 1)[0]?.trim().toLowerCase()
  if (!formats.has(contentType)) throw new TranscriptionProblem(415)
  if (request.headers['content-encoding'] && request.headers['content-encoding'] !== 'identity') throw new TranscriptionProblem(415)
  const declared = request.headers['content-length']
  if (declared !== undefined && (!/^\d+$/.test(declared) || Number(declared) > byteLimit)) throw new TranscriptionProblem(413)

  const chunks = []
  let size = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > byteLimit) throw new TranscriptionProblem(413)
    chunks.push(chunk)
  }
  if (!size) throw new TranscriptionProblem(422)
  return { contentType, audio: Buffer.concat(chunks, size) }
}

// Open one direct loopback socket. Never inherit fetch proxies, cookies or redirects.
function recognize(origin, contentType, audio, signal) {
  return new Promise((resolve, reject) => {
    const unavailable = () => reject(new TranscriptionProblem(503))
    const request = httpRequest(new URL(endpoint, origin), {
      agent: false,
      method: 'POST',
      headers: { 'Content-Type': contentType, 'Content-Length': audio.length },
      signal,
    }, response => {
      response.on('error', unavailable)
      if (response.statusCode !== 200) {
        reject(new TranscriptionProblem(response.statusCode))
        response.destroy()
        return
      }
      const chunks = []
      let size = 0
      response.on('data', chunk => {
        size += chunk.length
        if (size > 16 * 1024) {
          unavailable()
          response.destroy()
        } else chunks.push(chunk)
      })
      response.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))) }
        catch { unavailable() }
      })
    })
    request.on('error', unavailable)
    request.end(audio)
  })
}

export function voiceTranscriber(value) {
  const origin = voiceTranscriptionOrigin(value)
  const active = new Set()
  return async function transcribe(request, response, caller, beforeSubmit) {
    if (!origin || response.destroyed || request.destroyed) throw new TranscriptionProblem(503)
    if (active.has(caller) || active.size >= 2) throw new TranscriptionProblem(429)
    const disconnected = new AbortController()
    const closed = () => disconnected.abort()
    response.once('close', closed)
    const uploadDeadline = setTimeout(() => request.destroy(), 10_000)
    active.add(caller)
    try {
      const { contentType, audio } = await readAudio(request)
      clearTimeout(uploadDeadline)
      await beforeSubmit?.()
      if (disconnected.signal.aborted) throw new TranscriptionProblem(503)
      const data = await recognize(origin, contentType, audio,
        AbortSignal.any([disconnected.signal, AbortSignal.timeout(12_000)]))
      const output = typeof data?.text === 'string' ? data.text.trim() : undefined
      if (output === '') throw new TranscriptionProblem(422)
      if (!output || output.length > 2000) throw new TranscriptionProblem(503)
      return output
    } finally {
      clearTimeout(uploadDeadline)
      active.delete(caller)
      response.removeListener('close', closed)
      if (!request.readableEnded && !response.headersSent) response.setHeader('Connection', 'close')
    }
  }
}
