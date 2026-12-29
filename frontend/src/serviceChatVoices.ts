import { useEffect, useRef, useState } from 'react'
import { fmtTime, isZh, type Lang } from './i18n'
import { nid, type Msg } from './model'
import type { VoiceCallContext } from './voiceCalls'
import type { VoiceRecording } from './recordedVoiceInput'

export type PendingChatVoice = VoiceRecording & { id: string }
type VoiceContext = VoiceCallContext & { conversationId: string }
type VoiceRecord = { id: string; conversationId: string; durationMs: number; createdAt: string }
type VoicePage = { data: VoiceRecord[]; meta: { nextCursor: string | null } }
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i
const voiceByteLimit = 1024 * 1024

class ChatVoiceRequestError extends Error {
  constructor(readonly status: number) { super('Could not complete the voice message request.') }
}

const path = (context: VoiceContext) => '/v1/conversations/' + encodeURIComponent(context.conversationId) + '/voice-messages'
const itemPath = (context: VoiceContext, id: string) => {
  if (!uuid.test(id)) throw new ChatVoiceRequestError(400)
  return path(context) + '/' + encodeURIComponent(id)
}

async function request(context: VoiceContext, url: string, signal: AbortSignal, init?: RequestInit) {
  const headers = new Headers(init?.headers)
  headers.set('X-Xijie-Expected-Session', context.sessionId)
  const response = await fetch(url, {
    ...init, headers, signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]), credentials: 'same-origin', cache: 'no-store', redirect: 'error',
  })
  signal.throwIfAborted()
  if (response.status === 401) context.onUnauthorized()
  if (!response.ok) throw new ChatVoiceRequestError(response.status)
  return response
}

function valid(record: VoiceRecord, conversationId: string) {
  return record && uuid.test(record.id) && record.conversationId === conversationId && Number.isInteger(record.durationMs)
    && record.durationMs >= 250 && record.durationMs <= 22_000 && Number.isFinite(Date.parse(record.createdAt))
}

export async function loadServiceVoice(context: VoiceContext, id: string, signal: AbortSignal) {
  const response = await request(context, itemPath(context, id) + '/audio', signal)
  const audio = await response.blob()
  signal.throwIfAborted()
  if (!audio.size || audio.size > voiceByteLimit || !audio.type.startsWith('audio/')) throw new ChatVoiceRequestError(502)
  return audio
}

export function useServiceChatVoices(context: VoiceContext | undefined, lang: Lang) {
  const key = context ? `${context.accountId}:${context.sessionId}:${context.conversationId}` : ''
  const [view, setView] = useState<{ key: string; messages: Msg[]; hasOlder: boolean; loading: boolean; loadError: string }>({ key: '', messages: [], hasOlder: false, loading: false, loadError: '' })
  const api = useRef<{
    key: string; send: (voice: PendingChatVoice) => Promise<void>; remove: (id: string) => Promise<boolean>; older: () => Promise<void>; retry: () => Promise<void>
  } | null>(null)

  useEffect(() => {
    if (!context) {
      // Losing access can be followed by a new check for the same conversation id.
      if (view.key) setView({ key: '', messages: [], hasOlder: false, loading: false, loadError: '' })
      return
    }
    const controller = new AbortController(), signal = controller.signal
    const records = new Map<string, VoiceRecord>(), ids = new Map<string, number>()
    let cursor: string | null = null, paging = false, version = 0, loadedOlder = false
    let failedPage: 'latest' | 'older' | undefined
    const publish = () => {
      if (signal.aborted) return
      const messages: Msg[] = [...records.values()].map(record => {
        if (!ids.has(record.id)) ids.set(record.id, nid())
        const created = new Date(record.createdAt)
        return { id: ids.get(record.id)!, kind: 'voice', voiceId: record.id, durationMs: record.durationMs, time: fmtTime(lang, created), at: created.getTime() }
      })
      const loadError = failedPage ? isZh(lang) ? '语音记录暂时没加载出来。' : 'Voice messages could not be loaded.' : ''
      setView({ key, messages, hasOlder: !!cursor, loading: paging, loadError })
    }
    const read = async (older = false) => {
      if (signal.aborted || paging || older && !cursor) return
      const revision = version, after = older ? cursor : null
      paging = true
      publish()
      try {
        const response = await request(context, path(context) + (after ? '?after=' + encodeURIComponent(after) : ''), signal)
        const page = await response.json() as VoicePage
        if (signal.aborted || version !== revision) return
        if (!Array.isArray(page.data) || page.data.length > 100 || page.data.some(record => !valid(record, context.conversationId))
          || !page.meta || !(page.meta.nextCursor === null || page.data.length > 0 && uuid.test(page.meta.nextCursor))
          || after && page.meta.nextCursor === after) throw new ChatVoiceRequestError(502)
        if (older) loadedOlder = true
        else if (!loadedOlder || !page.meta.nextCursor) {
          records.clear()
          loadedOlder = false
        } else {
          const boundary = Date.parse(page.data.at(-1)!.createdAt)
          const present = new Set(page.data.map(record => record.id))
          for (const [id, record] of records) if (!present.has(id) && Date.parse(record.createdAt) > boundary) records.delete(id)
        }
        for (const record of page.data) records.set(record.id, record)
        if (older || !loadedOlder) cursor = page.meta.nextCursor
        if (failedPage === (older ? 'older' : 'latest')) failedPage = undefined
      } catch (error) {
        if (signal.aborted || version !== revision) return
        if (error instanceof ChatVoiceRequestError && [401, 403, 404].includes(error.status)) {
          records.clear()
          cursor = null
          loadedOlder = false
          failedPage = 'latest'
        } else failedPage = older ? 'older' : 'latest'
      } finally {
        paging = false
        publish()
      }
    }
    const handle = {
      key,
      async send(voice: PendingChatVoice) {
        if (voice.audio.size > voiceByteLimit) throw new ChatVoiceRequestError(413)
        const response = await request(context, path(context), signal, {
          method: 'POST', body: voice.audio,
          headers: { 'Content-Type': voice.audio.type, 'Idempotency-Key': voice.id, 'X-Xijie-Voice-Storage': 'v1', 'X-Xijie-Voice-Duration-Ms': String(voice.durationMs) },
        })
        const record = (await response.json()).data as VoiceRecord
        signal.throwIfAborted()
        if (!valid(record, context.conversationId) || record.id !== voice.id) throw new ChatVoiceRequestError(502)
        version++
        records.set(record.id, record)
        publish()
      },
      async remove(id: string) {
        await request(context, itemPath(context, id), signal, { method: 'DELETE' })
        signal.throwIfAborted()
        version++
        records.delete(id)
        publish()
        return true
      },
      older: () => failedPage === 'older' ? Promise.resolve() : read(true),
      retry: () => read(failedPage === 'older'),
    }
    api.current = handle
    void read()
    const backOnline = () => { if (failedPage && !document.hidden) void handle.retry() }
    const visible = () => { if (!document.hidden) void read() }
    window.addEventListener('online', backOnline)
    document.addEventListener('visibilitychange', visible)
    return () => {
      controller.abort()
      window.removeEventListener('online', backOnline)
      document.removeEventListener('visibilitychange', visible)
      if (api.current === handle) api.current = null
    }
  }, [key, lang])

  const current = view.key === key ? view : { messages: [], hasOlder: false, loading: false, loadError: '' }
  return {
    ...current,
    send(voice: PendingChatVoice) {
      if (!api.current || api.current.key !== key) return Promise.reject(new ChatVoiceRequestError(503))
      return api.current.send(voice)
    },
    remove(id: string) { return api.current?.key === key ? api.current.remove(id) : Promise.resolve(false) },
    loadOlder() { return api.current?.key === key ? api.current.older() : Promise.resolve() },
    retryLoad() { return api.current?.key === key ? api.current.retry() : Promise.resolve() },
  }
}
