import { useEffect, useMemo, useRef, useState } from 'react'
import { readDelay, readNotBefore, transientRead } from './mobile/connectivity'
import { isZh, useI18n } from './i18n'
import { nid, type Memory } from './model'

type RemoteMemory = {
  id: string; personId: string; title: string; body: string; origin: string; version: number
  confirmedAt: string; createdAt?: string; updatedAt?: string
  source?: { kind: 'message'; messageId: string; authorKind?: 'self'; createdAt?: string; originalBody?: string } | {kind:'shared_contribution';albumId:string;contributionId:string}
}
export type MemorySearchHit = {
  kind: 'person' | 'memory' | 'world'; id: string; title: string; excerpt?: string
  personId?: string; memoryId?: string; worldId?: string; worldCode?: string; version?: number
}
export type MemorySource = { sourceMessageId: string; sourceMessageVersion: number }
export type MemoryCandidateBinding = { candidateId: string; candidateVersion: number }
export type MemoryCandidate = {
  id: string; personId: string; state: 'ready' | 'consumed' | 'expired' | 'withdrawn'; version: number
  sourceMessageId?: string; title?: string; body?: string; expiresAt: string; consumedByMemoryId?: string
}
export type MemoryGenerationJob = {
  id: string; kind: 'memory_suggestion'; targetId: string
  state: 'queued' | 'running' | 'succeeded' | 'failed' | 'blocked' | 'canceled'; version: number
  resultRef?: { kind: 'memory_candidate'; id: string }; failure?: { code: string; retryable: boolean }; updatedAt: string
}
export class MemoryCandidateError extends Error {
  constructor(readonly code: string) { super(code) }
}
export type AutomaticMemory = {
  id: string; personId: string; version: number; topic: string; body: string; userCorrected: boolean
  stopped?: true
  source: { kind: 'profile' | 'message'; excerpt: string; createdAt: string }
}
export type AutomaticMemoryPage = { access: 'review' | 'chat' | 'off'; items: AutomaticMemory[]; nextCursor: string | null }
type MemoryPermissions = {
  currentAuthorizationVersions: { ai_text_processing: number }
  currentDecisions: { ai_text_processing?: string }
  aiTextProcessing: { allowed: boolean; authorizationVersion: number; automaticMemoryAllowed?: boolean }
  directTextProcessing?: { allowed: boolean; authorizationVersion: number }
  storyStorage: { allowed: boolean }
}
export type AutomaticMemoryCorrection = { title: string; body: string }
export type MemoryService = {
  read: (personId: string, memory: Memory) => Promise<Memory | undefined>
  save: (personId: string, memory: Memory, source?: MemorySource | MemoryCandidateBinding, intentId?: string) => Promise<Memory | undefined>
  saveGuestOriginal: (personId: string, memory: Memory, clientMemoryId: string) => Promise<Memory | undefined>
  prepareCandidate: (personId: string, source: MemorySource, signal: AbortSignal) => Promise<MemoryCandidate | undefined>
  retryCandidateJob: (personId: string, job: MemoryGenerationJob, signal: AbortSignal) => Promise<MemoryGenerationJob | undefined>
  cancelCandidateJob: (personId: string, job: MemoryGenerationJob, signal: AbortSignal) => Promise<MemoryGenerationJob | undefined>
  update: (personId: string, memory: Memory, draft: Memory) => Promise<Memory | undefined>
  remove: (personId: string, memory: Memory) => Promise<boolean>
  search: (query: string, locale: string, signal: AbortSignal) => Promise<MemorySearchHit[]>
  refresh: (personIds: string[], signal?: AbortSignal, reuseRecent?: boolean, background?: boolean) => Promise<void>
  report: (message: string) => void
  listAutomatic: (personId: string, cursor: string | null, signal: AbortSignal, stopped?: boolean) => Promise<AutomaticMemoryPage>
  controlAutomatic: (memory: AutomaticMemory, key: string, correction: AutomaticMemoryCorrection | undefined, signal: AbortSignal, erase?: boolean) => Promise<void>
}
type Context = { sessionId: string; accountId: string; onUnauthorized: () => void }
type ReadStatus = 'ready' | 'error' | 'permission' | 'restricted' | 'reauth' | 'missing'
type Scope = {
  key: string; context: Context; stopped: boolean; requests: Set<AbortController>
  cache: Map<string, Memory[]>; ids: Map<string, number>; reading: Map<string, number>; keys: Map<string, string>
  visibility: number; removed: Set<string>
  candidateJobs: Map<string, string>
  refreshFailures: Map<string, string>
  syncedAt: Map<string, number>
  status: Map<string, ReadStatus>
  retry: Map<string, { count: number; at: number; server: number }>
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const emptyRecords: Record<string, Memory[]> = {}
const emptyStatus: Record<string, ReadStatus> = {}
export class MemoryError extends Error { constructor(readonly status: number, readonly code: string, readonly retryAt = 0) { super(code) } }
type PageMeta = { nextCursor?: string | null }
type Envelope<T, Meta = PageMeta> = { data: T; meta?: Meta }
const same = (a: Memory[], b: Memory[]) => a.length === b.length && a.every((item, index) =>
  item.serverId === b[index].serverId && item.serverVersion === b[index].serverVersion && item.title === b[index].title && item.body === b[index].body
  && JSON.stringify(item.source) === JSON.stringify(b[index].source))

export function useServiceMemories(context?: Context) {
  const { lang } = useI18n(), zh = isZh(lang)
  const key = context ? JSON.stringify([context.accountId, context.sessionId]) : ''
  const rendered = useRef(key); rendered.current = key
  const callbacks = useRef(context); callbacks.current = context
  const [state, setState] = useState({ key: '', records: emptyRecords, status: emptyStatus })
  const [notice, setNotice] = useState<string | null>(null)
  const noticeOperation = useRef<string | undefined>(undefined)
  useEffect(() => { if (!notice) return; const timer = window.setTimeout(() => setNotice(null), 3000); return () => clearTimeout(timer) }, [notice])
  const scope = useMemo<Scope | undefined>(() => context ? {
    key, context, stopped: false, requests: new Set(), cache: new Map(), ids: new Map(), reading: new Map(), keys: new Map(), visibility: 0, removed: new Set(), candidateJobs: new Map(), refreshFailures: new Map(), retry: new Map(), status: new Map(), syncedAt: new Map(),
  } : undefined, [key]) // The callbacks are deliberately read through the current render.
  useEffect(() => {
    if (!scope) return
    scope.stopped = false
    const expire = () => scope.syncedAt.clear()
    const invalidate = () => {
      if (scope.stopped || rendered.current !== scope.key) return
      expire()
      scope.visibility++
      for (const [owner, version] of scope.reading) scope.reading.set(owner, version + 1)
      scope.cache.clear()
      scope.status.clear()
      scope.refreshFailures.clear()
      for (const retry of scope.retry.values()) retry.at = retry.server
      setState({ key: scope.key, records: emptyRecords, status: emptyStatus })
    }
    window.addEventListener?.('xijie:consents-changed', invalidate)
    window.addEventListener?.('xijie:reported-message-hidden', expire)
    window.addEventListener?.('offline', expire)
    globalThis.document?.addEventListener('visibilitychange', expire)
    return () => {
      scope.stopped = true
      for (const request of scope.requests) request.abort()
      scope.requests.clear()
      window.removeEventListener?.('xijie:consents-changed', invalidate)
      window.removeEventListener?.('xijie:reported-message-hidden', expire)
      window.removeEventListener?.('offline', expire)
      globalThis.document?.removeEventListener('visibilitychange', expire)
    }
  }, [scope])
  const service = useMemo<MemoryService | undefined>(() => {
    if (!scope) return
    const live = () => !scope.stopped && rendered.current === scope.key
    const publish = () => {
      if (live()) setState({ key: scope.key, records: Object.fromEntries(scope.cache), status: Object.fromEntries(scope.status) })
    }
    const report = (message: string, operation?: string) => {
      if (!live()) return
      noticeOperation.current = operation
      setNotice(message)
    }
    // An acknowledged retry resolves only its own failure, even if a different
    // write produced the same notice while this request was in flight.
    const acknowledged = (operation: string) => {
      if (!live() || noticeOperation.current !== operation) return
      noticeOperation.current = undefined
      setNotice(null)
    }
    const fail = (error: unknown, operation?: string) => {
      if (!live()) return
      if (error instanceof MemoryError && error.code === 'ACCOUNT_SUSPENDED') {
        report(zh ? '账号已暂停使用。请到「我 → 账号状态与申诉」查看原因。' : 'Your account is suspended. See Me → Account status and appeals.')
        return
      }
      report(error instanceof MemoryError && error.code === 'AI_PERMISSION_REQUIRED'
        ? zh ? '如需让 AI 帮你整理，请在「我 → 隐私与 AI 说明」查看「AI 对话与记忆」。你也可以自己填写并保存。' : 'For AI suggestions, check AI conversations and memory in Me → Privacy & AI. You can also write and save the memory yourself.'
        : error instanceof MemoryError && error.code === 'ORIGINAL_BODY_READ_ONLY'
        ? zh ? '聊天原话会保留，你可以修改标题。' : 'The original chat message is preserved. You can edit its title.'
        : error instanceof MemoryError && error.status === 409
        ? zh ? '这段记忆已有变化，请重新打开。填写的内容仍保留。' : 'This memory changed. Reopen it; your input is kept.'
        : error instanceof MemoryError && error.status === 404
          ? zh ? '这段记忆或人物已无法访问，请重新打开。' : 'This memory or person is no longer available.'
          : error instanceof MemoryError && error.status === 403
            ? zh ? '暂时无法查看或保存记忆，请到「我」的「隐私与 AI 说明」查看同意状态。' : 'Memories cannot be viewed or saved right now. Review your agreement in Me → Privacy & AI.'
            : operation ? zh ? '还没能确认记忆是否保存，内容已保留，请重试。' : 'We could not confirm whether the memory was saved. Your input is kept; please retry.'
              : zh ? '暂时无法读取记忆，请稍后重试。' : 'Memories could not be loaded. Try again shortly.', operation)
    }
    async function request<T, Meta = PageMeta>(path: string, init?: RequestInit, signal?: AbortSignal): Promise<Envelope<T, Meta>> {
      if (!live()) throw new DOMException('Canceled', 'AbortError')
      const controller = new AbortController(), cancel = () => controller.abort()
      scope!.requests.add(controller)
      signal?.addEventListener('abort', cancel, { once: true }); if (signal?.aborted) cancel()
      const timer = window.setTimeout(cancel, 10000)
      try {
        const headers = new Headers(init?.headers); headers.set('X-Xijie-Expected-Session', scope!.context.sessionId)
        const response = await fetch(path, { ...init, headers, signal: controller.signal, credentials: 'same-origin', cache: 'no-store' })
        if (!response.ok) {
          const body = await response.json().catch(() => null)
          if (response.status === 401 && live()) callbacks.current?.onUnauthorized()
          if (response.status === 403 && live() && body?.error?.code === 'ACCOUNT_SUSPENDED') window.dispatchEvent(new CustomEvent('xijie:governance-change', {detail:scope!.context.sessionId}))
          throw new MemoryError(response.status, body?.error?.code ?? 'REQUEST_FAILED', readNotBefore(response))
        }
        const result = await response.json() as Envelope<T, Meta>
        if (!live()) throw new DOMException('Canceled', 'AbortError')
        if (result.data == null) throw new MemoryError(502, 'INVALID_RESPONSE')
        return result
      } finally { clearTimeout(timer); scope!.requests.delete(controller); signal?.removeEventListener('abort', cancel) }
    }
    function convert(item: RemoteMemory, personId: string): Memory {
      if (!item || !uuid.test(item.id) || item.personId !== personId || typeof item.title !== 'string' || typeof item.body !== 'string'
        || !Number.isSafeInteger(item.version) || item.version < 1 || !Number.isFinite(Date.parse(item.confirmedAt))) throw new MemoryError(502, 'INVALID_RESPONSE')
      if(item.source&&(item.source.kind==='message'?!uuid.test(item.source.messageId):item.source.kind==='shared_contribution'?(item.origin!=='shared_contribution'||!uuid.test(item.source.albumId)||!uuid.test(item.source.contributionId)):true))throw new MemoryError(502,'INVALID_RESPONSE')
      if (item.source?.kind === 'message' && (item.source.authorKind !== undefined && item.source.authorKind !== 'self'
        || item.source.originalBody !== undefined && (item.source.authorKind !== 'self' || typeof item.source.originalBody !== 'string')
        || item.source.createdAt !== undefined && !Number.isFinite(Date.parse(item.source.createdAt)))) throw new MemoryError(502, 'INVALID_RESPONSE')
      let id = scope!.ids.get(item.id)
      if (id === undefined) { id = nid(); scope!.ids.set(item.id, id) }
      return { id, serverId: item.id, serverVersion: item.version, personServerId: personId, title: item.title, body: item.body,
        confirmedAt: item.confirmedAt, origin: item.origin, ...(item.source ? { source: item.source } : {}) }
    }
    function apply(personId: string, memory: Memory) {
      if (!live() || memory.serverId && scope!.removed.has(memory.serverId)) return
      const previous = scope!.cache.get(personId) ?? []
      const found = previous.find(item => item.serverId === memory.serverId)
      if (found && (found.serverVersion ?? 0) > (memory.serverVersion ?? 0)) return
      const next = [memory, ...previous.filter(item => item.serverId !== memory.serverId)]
        .sort((a, b) => Date.parse(b.confirmedAt ?? '') - Date.parse(a.confirmedAt ?? '') || (b.serverId ?? '').localeCompare(a.serverId ?? ''))
      scope!.reading.set(personId, (scope!.reading.get(personId) ?? 0) + 1)
      scope!.syncedAt.delete(personId)
      if (!same(previous, next)) { scope!.cache.set(personId, next); publish() }
    }
    function forget(personId: string, memory: Memory, removed = true) {
      scope!.syncedAt.delete(personId)
      if (removed && memory.serverId) scope!.removed.add(memory.serverId)
      scope!.reading.set(personId, (scope!.reading.get(personId) ?? 0) + 1)
      const previous = scope!.cache.get(personId) ?? [], next = previous.filter(item => item.serverId !== memory.serverId)
      if (previous.length !== next.length) { scope!.cache.set(personId, next); publish() }
    }
    const pathFor = (personId: string, memory?: Memory) => '/v1/persons/' + personId + '/memories' + (memory?.serverId ? '/' + memory.serverId : '')
    function operationKey(fingerprint: string) {
      let value = scope!.keys.get(fingerprint)
      if (!value) {
        const storageKey = 'xijie.memory.intent.' + scope!.context.accountId + '.' + fingerprint
        try { const saved = sessionStorage.getItem(storageKey); if (saved && uuid.test(saved)) value = saved } catch { /* A live retry still retains its identity. */ }
        value ??= crypto.randomUUID(); scope!.keys.set(fingerprint, value)
        try { sessionStorage.setItem(storageKey, value) } catch { /* The live scope retains its operation identity. */ }
      }
      return value
    }
    function completeOperation(fingerprint: string) {
      scope!.keys.delete(fingerprint)
      try { sessionStorage.removeItem('xijie.memory.intent.' + scope!.context.accountId + '.' + fingerprint) } catch { /* A confirmed operation no longer needs a retry record. */ }
    }
    const candidateFailure = (code: string) => ['CANDIDATE_EXPIRED', 'CANDIDATE_WITHDRAWN', 'CANDIDATE_CONSUMED', 'CANDIDATE_NOT_READY', 'SOURCE_CHANGED'].includes(code)
    function generation(value: MemoryGenerationJob, personId: string, id?: string) {
      if (!value || !uuid.test(value.id) || id && value.id !== id || value.kind !== 'memory_suggestion' || value.targetId !== personId
        || !['queued', 'running', 'succeeded', 'failed', 'blocked', 'canceled'].includes(value.state)
        || !Number.isSafeInteger(value.version) || value.version < 1 || !Number.isFinite(Date.parse(value.updatedAt))
        || value.resultRef && (value.resultRef.kind !== 'memory_candidate' || !uuid.test(value.resultRef.id))) throw new MemoryError(502, 'INVALID_RESPONSE')
      return value
    }
    const jobPath = (id: string, action = '') => '/v1/generation-jobs/' + id + action + '?kind=memory_suggestion'
    async function jobAction(personId: string, job: MemoryGenerationJob, action: 'retry' | 'cancel', signal: AbortSignal) {
      generation(job, personId)
      const fingerprint = JSON.stringify(['candidate-job', action, job.id, job.version]), id = operationKey(fingerprint)
      const result = generation((await request<MemoryGenerationJob>(jobPath(job.id, '/' + action), {
        method: 'POST', headers: { 'Idempotency-Key': id },
      }, signal)).data, personId, job.id)
      completeOperation(fingerprint)
      return result
    }
    function candidateJobKey(personId: string, source: MemorySource) {
      return JSON.stringify([personId, source.sourceMessageId, source.sourceMessageVersion])
    }
    function rememberJob(key: string, value?: string) {
      if (value) scope!.candidateJobs.set(key, value)
      else scope!.candidateJobs.delete(key)
      try {
        const storage = 'xijie.memory.candidate.job.' + scope!.context.accountId + '.' + key
        if (value) sessionStorage.setItem(storage, value)
        else sessionStorage.removeItem(storage)
      } catch { /* The live scope retains the accepted operation. */ }
    }
    function knownJob(key: string) {
      const liveValue = scope!.candidateJobs.get(key)
      if (liveValue) return liveValue
      try {
        const stored = sessionStorage.getItem('xijie.memory.candidate.job.' + scope!.context.accountId + '.' + key)
        if (stored && uuid.test(stored)) { scope!.candidateJobs.set(key, stored); return stored }
      } catch { /* Storage is optional for an in-flight preparation. */ }
    }
    function pause(signal: AbortSignal) {
      return new Promise<void>((resolve, reject) => {
        if (signal.aborted || !live()) { reject(new DOMException('Canceled', 'AbortError')); return }
        const cancel = () => { clearTimeout(timer); reject(new DOMException('Canceled', 'AbortError')) }
        const timer = window.setTimeout(() => { signal.removeEventListener('abort', cancel); resolve() }, 550)
        signal.addEventListener('abort', cancel, { once: true })
      })
    }
    async function prepareCandidate(personId: string, source: MemorySource, signal: AbortSignal) {
      const cacheKey = candidateJobKey(personId, source)
      try {
        let id = knownJob(cacheKey), existing = !!id
        const fingerprint = JSON.stringify(['candidate', personId, source.sourceMessageId, source.sourceMessageVersion])
        if (!id) {
          const result = (await request<{ generationJobId: string }>('/v1/persons/' + personId + '/memory-candidates', {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': operationKey(fingerprint) },
            body: JSON.stringify({ sourceMessageId: source.sourceMessageId }),
          }, signal)).data
          if (!result || !uuid.test(result.generationJobId)) throw new MemoryError(502, 'INVALID_RESPONSE')
          id = result.generationJobId
          rememberJob(cacheKey, id)
          completeOperation(fingerprint)
        }
        const deadline = Date.now() + 45000
        let job = generation((await request<MemoryGenerationJob>(jobPath(id), undefined, signal)).data, personId, id)
        // A later explicit opening can retry its original failed task. One opening never loops model retries.
        if (existing && job.state === 'failed' && job.failure?.retryable) job = await jobAction(personId, job, 'retry', signal)
        while (job.state === 'queued' || job.state === 'running') {
          if (Date.now() > deadline) throw new MemoryError(504, 'CANDIDATE_PREPARATION_TIMEOUT')
          await pause(signal)
          job = generation((await request<MemoryGenerationJob>(jobPath(id), undefined, signal)).data, personId, id)
        }
        if (job.state !== 'succeeded' || !job.resultRef) throw new MemoryError(409, job.failure?.code ?? 'CANDIDATE_NOT_READY')
        const result = (await request<MemoryCandidate>('/v1/persons/' + personId + '/memory-candidates/' + job.resultRef.id, undefined, signal)).data
        if (!result || result.id !== job.resultRef.id || result.personId !== personId || !Number.isSafeInteger(result.version) || result.version < 1
          || !['ready', 'consumed', 'expired', 'withdrawn'].includes(result.state) || !Number.isFinite(Date.parse(result.expiresAt))) throw new MemoryError(502, 'INVALID_RESPONSE')
        if (result.state !== 'ready') {
          rememberJob(cacheKey)
          throw new MemoryError(409, 'CANDIDATE_' + result.state.toUpperCase())
        }
        if (result.sourceMessageId !== source.sourceMessageId || typeof result.title !== 'string' || !result.title.trim()
          || typeof result.body !== 'string' || !result.body.trim() || [...result.title].length > 120 || [...result.body].length > 10000) throw new MemoryError(502, 'INVALID_RESPONSE')
        return result
      } catch (error) {
        if (!signal.aborted && live()) {
          if (error instanceof MemoryError && error.status === 404) rememberJob(cacheKey)
          report(error instanceof MemoryError && error.code === 'AI_PERMISSION_REQUIRED'
            ? zh ? '如需让 AI 帮你整理，请在「我 → 隐私与 AI 说明」查看「AI 对话与记忆」。你也可以直接修改并保存这段文字。' : 'Check AI conversations and memory in Me → Privacy & AI. You can still edit and save your text.'
            : zh ? '暂时没能整理，仍可修改并珍藏原文。' : 'The suggestion is unavailable. You can still edit and keep the original text.')
        }
      }
    }
    const validate = (memory: Memory) => {
      const title = memory.title.trim() || Array.from(memory.body.trim()).slice(0, 10).join(''), body = memory.body.trim()
      if (!body || Array.from(title).length > 120 || Array.from(body).length > 10000) {
        report(!body ? zh ? '请写下一段记忆，内容已保留。' : 'Write a memory first. Your input is kept.'
          : zh ? '标题最多120字，正文最多10000字，请调整后重试。' : 'Use up to 120 characters for the title and 10,000 for the memory.')
        return
      }
      return { title, body }
    }
    async function createOriginal(personId: string, values: { title: string; body: string }, id: string, source?: MemorySource | MemoryCandidateBinding) {
      const body = { clientMemoryId: id, ...values, ...source }
      return convert((await request<RemoteMemory>(pathFor(personId), { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': id }, body: JSON.stringify(body) })).data, personId)
    }
    async function refresh(personIds: string[], signal?: AbortSignal, reuseRecent = false, background = false) {
      // Reserve versions before queueing so newer single-person reads and edits win.
      if (!live() || signal?.aborted) return
      const queue = [...new Set(personIds)].filter(personId => {
        const state = scope!.status.get(personId)
        if (background && state && !['ready', 'error'].includes(state)) return false
        const retry = scope!.retry.get(personId)
        if (retry && (background ? retry.at : retry.server) > Date.now()) return false
        const at = scope!.syncedAt.get(personId)
        const age = at === undefined ? Infinity : Date.now() - at
        return !reuseRecent || age < 0 || age >= 5000 || scope!.status.get(personId) !== 'ready'
      }).map(personId => {
        scope!.syncedAt.delete(personId)
        const version = (scope!.reading.get(personId) ?? 0) + 1
        scope!.reading.set(personId, version)
        return { personId, version }
      })
      async function refreshOne({ personId, version }: typeof queue[number]) {
        const current = () => live() && !signal?.aborted && scope!.reading.get(personId) === version
        if (!current()) return
        try {
          const all: Memory[] = [], seen = new Set<string>(); let cursor: string | null = null
          do {
            const query = new URLSearchParams({ include: 'body', limit: '100' }); if (cursor) query.set('cursor', cursor)
            const page = await request<RemoteMemory[]>(pathFor(personId) + '?' + query, undefined, signal)
            if (!current()) return
            if (!Array.isArray(page.data)) throw new MemoryError(502, 'INVALID_RESPONSE')
            all.push(...page.data.filter(item => !scope!.removed.has(item.id)).map(item => convert(item, personId))); cursor = page.meta?.nextCursor ?? null
            if (cursor && seen.has(cursor)) throw new MemoryError(502, 'INVALID_RESPONSE'); if (cursor) seen.add(cursor)
          } while (cursor)
          if (!current()) return
          scope!.retry.delete(personId)
          scope!.refreshFailures.delete(personId)
          scope!.syncedAt.set(personId, Date.now())
          const firstSuccess = scope!.status.get(personId) !== 'ready'
          scope!.status.set(personId, 'ready')
          if (firstSuccess || !same(scope!.cache.get(personId) ?? [], all)) {
            const remaining = new Set(all.map(memory => memory.serverId))
            for (const previous of scope!.cache.get(personId) ?? []) if (previous.serverId && !remaining.has(previous.serverId)) scope!.removed.add(previous.serverId)
            scope!.cache.set(personId, all); publish()
          }
        } catch (error) {
          if (!current()) return
          const status: ReadStatus = !(error instanceof MemoryError) || transientRead(error.status) ? 'error'
            : error.status === 401 ? 'reauth' : error.status === 404 ? 'missing'
            : error.status === 403 && ['STORAGE_PERMISSION_REQUIRED', 'FORBIDDEN'].includes(error.code) ? 'permission' : 'restricted'
          const firstFailure = scope!.status.get(personId) !== status
          scope!.status.set(personId, status)
          if (error instanceof MemoryError && status !== 'error') {
            if (firstFailure || scope!.cache.get(personId)?.length) { scope!.cache.set(personId, []); publish() }
            if (!background && error.status !== 404) fail(error)
            return
          }
          const server = error instanceof MemoryError ? error.retryAt : 0
          const count = scope!.retry.get(personId)?.count ?? 0
          scope!.retry.set(personId, { count: count + 1, at: Math.max(server, Date.now() + readDelay(count)), server })
          if (firstFailure) publish()
          // A background read may feed several pages. Only the visible
          // memory surface explains its status. Never interrupt a chat or tour.
          if (background) return
          const failure = error instanceof MemoryError ? JSON.stringify([error.status, error.code]) : 'REQUEST_FAILED'
          if (scope!.refreshFailures.get(personId) !== failure) {
            scope!.refreshFailures.set(personId, failure); fail(error)
          }
        }
      }
      let next = 0
      await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
        while (next < queue.length && live() && !signal?.aborted) await refreshOne(queue[next++])
      }))
    }
    return {
      async listAutomatic(personId, cursor, signal, stopped = false) {
        if (!uuid.test(personId)) throw new MemoryError(400, 'INVALID_ARGUMENT')
        // A private chat grant does not permit reading derived notes. The
        // memories service still checks access on every page and edit.
        if (!cursor) {
          const { meta } = await request<unknown[], MemoryPermissions>('/v1/accounts/me/consents?limit=1', undefined, signal)
          signal.throwIfAborted()
          const ai = meta?.aiTextProcessing, chat = meta?.directTextProcessing
          if (!meta?.currentDecisions || !ai || typeof ai.allowed !== 'boolean' || typeof meta.storyStorage?.allowed !== 'boolean'
            || !Number.isSafeInteger(ai.authorizationVersion) || ai.authorizationVersion < 0
            || ai.authorizationVersion !== meta.currentAuthorizationVersions?.ai_text_processing
            || chat && (typeof chat.allowed !== 'boolean' || chat.authorizationVersion !== ai.authorizationVersion)
            || (ai.allowed || chat?.allowed) && (!ai.authorizationVersion || meta.currentDecisions.ai_text_processing !== 'grant'))
            throw new MemoryError(502, 'INVALID_RESPONSE')
          if (!meta.storyStorage.allowed || !ai.allowed || ai.automaticMemoryAllowed !== true) {
            const chatOnly = meta.storyStorage.allowed && !ai.allowed && chat?.allowed
            return { access: chatOnly ? 'chat' : 'off', items: [], nextCursor: null }
          }
        }
        const query = new URLSearchParams({ limit: '12', ...(cursor ? { cursor } : {}), ...(stopped ? { view: 'stopped' } : {}) })
        const { data, meta } = await request<AutomaticMemory[]>(pathFor(personId) + '/automatic?' + query, undefined, signal)
        if (!Array.isArray(data) || data.length > 12 || new Set(data.map(item => item?.id)).size !== data.length
          || data.some(item => !item || !uuid.test(item.id) || item.personId !== personId
            || item.stopped !== (stopped ? true : undefined)
            || !Number.isSafeInteger(item.version) || item.version < 1
            || typeof item.topic !== 'string' || typeof item.body !== 'string' || typeof item.userCorrected !== 'boolean'
            || !item.source || !['profile', 'message'].includes(item.source.kind)
            || typeof item.source.excerpt !== 'string' || !Number.isFinite(Date.parse(item.source.createdAt)))
          || meta?.nextCursor !== null && (typeof meta?.nextCursor !== 'string' || !meta.nextCursor || meta.nextCursor === cursor))
          throw new MemoryError(502, 'INVALID_RESPONSE')
        return { access: 'review', items: data, nextCursor: meta.nextCursor }
      },
      async controlAutomatic(memory, key, correction, signal, erase = false) {
        if (erase && correction || memory.stopped && !erase || !uuid.test(memory.personId) || !uuid.test(memory.id) || !uuid.test(key)) throw new MemoryError(400, 'INVALID_ARGUMENT')
        const headers = new Headers({ 'Idempotency-Key': key, 'If-Match': '"v' + memory.version + '"' })
        if (correction) headers.set('Content-Type', 'application/json')
        const { data } = await request<{ id: string; personId: string; version: number; state: 'active' | 'withdrawn'; erased?: true }>(
          pathFor(memory.personId) + '/automatic/' + memory.id + (erase ? '?erase=1' : ''),
          { method: correction ? 'PATCH' : 'DELETE', headers, ...(correction ? { body: JSON.stringify(correction) } : {}) }, signal)
        if (data.id !== memory.id || data.personId !== memory.personId || data.version !== memory.version + 1
          || data.state !== (correction ? 'active' : 'withdrawn') || (data.erased === true) !== erase) throw new MemoryError(502, 'INVALID_RESPONSE')
      },
      refresh, report, prepareCandidate,
      async retryCandidateJob(personId, job, signal) {
        try { return await jobAction(personId, job, 'retry', signal) } catch (error) { if (!signal.aborted) fail(error) }
      },
      async cancelCandidateJob(personId, job, signal) {
        try { return await jobAction(personId, job, 'cancel', signal) } catch (error) { if (!signal.aborted) fail(error) }
      },
      async read(personId, memory) {
        // A previously opened reader can outlive its authorization. Its late response must
        // neither populate the new scope nor invalidate a fresh list that's still loading.
        const visibility = scope!.visibility
        const currentAccess = () => live() && scope!.visibility === visibility
        try {
          const response = await request<RemoteMemory>(pathFor(personId, memory))
          if (!currentAccess()) return
          const result = convert(response.data, personId)
          if (result.serverId !== memory.serverId) throw new MemoryError(502, 'INVALID_RESPONSE')
          if (scope!.removed.has(result.serverId!)) return
          const current = scope!.cache.get(personId)?.find(item => item.serverId === result.serverId)
          if (current && (current.serverVersion ?? 0) > (result.serverVersion ?? 0)) return current
          apply(personId, result); return result
        }
        catch (error) {
          if (!currentAccess()) return
          if (error instanceof MemoryError && [401, 403, 404].includes(error.status)) forget(personId, memory, error.status === 404)
          fail(error)
        }
      },
      async save(personId, memory, source, intentId) {
        const values = validate(memory); if (!values) return
        const fingerprint = JSON.stringify(intentId ? ['create', personId, values, source ?? null, intentId] : ['create', personId, values, source ?? null]), id = operationKey(fingerprint)
        try {
          const result = await createOriginal(personId, values, id, source)
          apply(personId, result); acknowledged(id); completeOperation(fingerprint); return result
        } catch (error) {
          if (error instanceof MemoryError && source && ('candidateId' in source && candidateFailure(error.code) || error.code === 'SOURCE_CHANGED')) {
            report(zh ? '来源或整理建议已失效，填写的内容已保留。' : 'The source or suggestion is no longer valid. Your input is kept.')
            throw new MemoryCandidateError(error.code)
          }
          fail(error, id)
        }
      },
      async saveGuestOriginal(personId, memory, clientMemoryId) {
        if (!uuid.test(personId) || !uuid.test(clientMemoryId)) return
        const values = validate(memory); if (!values) return
        try {
          const result = await createOriginal(personId, values, clientMemoryId)
          if (result.origin !== 'manual' || result.title !== values.title || result.body !== values.body)
            throw new MemoryError(502, 'INVALID_RESPONSE')
          apply(personId, result)
          acknowledged(clientMemoryId)
          return result
        } catch (error) { fail(error, clientMemoryId) }
      },
      async update(personId, memory, draft) {
        const validated = validate(draft); if (!validated || !memory.serverId || !memory.serverVersion) return
        const ownOriginal = memory.source?.kind === 'message' && memory.source.authorKind === 'self'
        const values = ownOriginal ? { title: validated.title } : validated
        const id = operationKey(JSON.stringify(['update', personId, memory.serverId, memory.serverVersion, values]))
        try {
          const result = convert((await request<RemoteMemory>(pathFor(personId, memory), { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': id, 'If-Match': '"v' + memory.serverVersion + '"' }, body: JSON.stringify(values) })).data, personId)
          apply(personId, result); acknowledged(id); return result
        } catch (error) { fail(error, id) }
      },
      async remove(personId, memory) {
        if (!memory.serverId || !memory.serverVersion) return false
        const id = operationKey(JSON.stringify(['remove', personId, memory.serverId, memory.serverVersion]))
        try {
          await request(pathFor(personId, memory), { method: 'DELETE', headers: { 'Idempotency-Key': id, 'If-Match': '"v' + memory.serverVersion + '"' } })
          forget(personId, memory); acknowledged(id); return true
        } catch (error) { fail(error, id); return false }
      },
      async search(query, locale, signal) {
        const all: MemorySearchHit[] = [], seen = new Set<string>(); let cursor: string | null = null
        do {
          const params = new URLSearchParams({ scope: 'atlas', q: query, limit: '100', locale: locale.startsWith('zh') ? 'zh-CN' : 'en' })
          if (cursor) params.set('cursor', cursor)
          const page = await request<MemorySearchHit[]>('/v1/search?' + params, undefined, signal)
          if (!Array.isArray(page.data) || page.data.some(item => !['person', 'memory', 'world'].includes(item.kind) || !uuid.test(item.id))) throw new MemoryError(502, 'INVALID_RESPONSE')
          all.push(...page.data); cursor = page.meta?.nextCursor ?? null
          if (cursor && seen.has(cursor)) throw new MemoryError(502, 'INVALID_RESPONSE'); if (cursor) seen.add(cursor)
        } while (cursor)
        const missingPeople = [...new Set(all.flatMap(hit => {
          if (hit.kind !== 'memory' || !hit.personId || !hit.memoryId) return []
          const cached = scope!.cache.get(hit.personId)?.find(memory => memory.serverId === hit.memoryId)
          return !cached || hit.version !== undefined && (cached.serverVersion ?? 0) < hit.version ? [hit.personId] : []
        }))]
        if (missingPeople.length) await refresh(missingPeople, signal)
        return all
      },
    }
  }, [scope, zh])
  return { service, records: state.key === key ? state.records : emptyRecords, status: state.key === key ? state.status : emptyStatus, notice }
}
