import type { IncomingMessage, ServerResponse } from 'node:http'

export class TranscriptionProblem extends Error {
  constructor(status: number)
  readonly status: number
  readonly code: string
}

export function voiceTranscriptionOrigin(value?: string): string | undefined
export function readAudio(request: IncomingMessage, byteLimit?: number): Promise<{ contentType: string; audio: Buffer }>
export function voiceTranscriber(origin?: string): (request: IncomingMessage, response: ServerResponse, caller: string, beforeSubmit?: () => Promise<void>) => Promise<string>
