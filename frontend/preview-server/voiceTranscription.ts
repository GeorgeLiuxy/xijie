import { TranscriptionProblem, voiceTranscriber } from '../../backend/runtime/voice-transcription.mjs'
import type { Plugin } from 'vite'

export function voiceTranscriptionPreview(origin: string): Plugin {
  const transcribe = voiceTranscriber(origin)
  return {
    name: 'elysium-local-voice-transcription',
    configureServer(server) {
      if (server.config.server.host !== '127.0.0.1') throw new Error('Voice transcription preview requires --host 127.0.0.1.')
      server.middlewares.use(async (request, response, next) => {
        if (request.url !== '/v1/conversations/voice-transcriptions') return next()
        response.setHeader('Cache-Control', 'no-store')
        response.setHeader('Content-Type', 'application/json; charset=utf-8')
        const send = (status: number, body: unknown) => {
          if (response.destroyed) return
          response.statusCode = status
          response.end(JSON.stringify(body))
        }
        const address = request.socket.remoteAddress
        const localOrigin = 'http://127.0.0.1:' + request.socket.localPort
        if (address !== '127.0.0.1' || request.headers.origin !== localOrigin || request.method !== 'POST') {
          send(403, { error: { code: 'FORBIDDEN' } })
          return
        }
        try {
          const text = await transcribe(request, response, address)
          send(200, { data: { text } })
        } catch (error) {
          if (error instanceof TranscriptionProblem) send(error.status, { error: { code: error.code } })
          else send(503, { error: { code: 'VOICE_TRANSCRIPTION_UNAVAILABLE' } })
        }
      })
    },
  }
}
