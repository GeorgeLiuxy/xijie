import { isNativeRuntime } from '../mobile/back'
import { RightsError, rightsFetch, uuid, type RightsContext } from './dataRightsClient'

const maximumBytes = 64 * 1024 * 1024
type SavedExport = { fileName: string; bytes: number; sha256: string }
type Bridge = { nativePromise?: (plugin: string, method: string, data: Record<string, unknown>) => Promise<unknown> }
export type ExportDownload = { kind: 'browser' } | ({ kind: 'saved' } & SavedExport)

async function readExport(response: Response, signal: AbortSignal) {
  const length = Number(response.headers.get('content-length') ?? 0)
  if (!response.body || !/^application\/json\s*(?:;|$)/i.test(response.headers.get('content-type') ?? '') ||
      !Number.isSafeInteger(length) || length < 0 || length > maximumBytes) {
    await response.body?.cancel().catch(() => {})
    if (length > maximumBytes) throw new RightsError(413, 'EXPORT_TOO_LARGE')
    throw new RightsError(502, 'INVALID_RESPONSE')
  }
  const reader = response.body.getReader()
  const cancel = () => { void reader.cancel().catch(() => {}) }
  const chunks: BlobPart[] = []
  let bytes = 0
  signal.addEventListener('abort', cancel, { once: true })
  try {
    signal.throwIfAborted()
    for (;;) {
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) break
      bytes += value.byteLength
      if (bytes > maximumBytes) throw new RightsError(413, 'EXPORT_TOO_LARGE')
      chunks.push(value)
    }
    if (!bytes || length && !response.headers.has('content-encoding') && length !== bytes)
      throw new RightsError(502, 'INVALID_RESPONSE')
    return new Blob(chunks, { type: 'application/json' })
  } catch (error) {
    cancel()
    throw error
  } finally {
    signal.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
}

/** The native bridge receives identifiers only, never an arbitrary URL, cookie or document body. */
export async function downloadDataExport(requestId: string, downloadUrl: string, context: RightsContext, signal: AbortSignal): Promise<ExportDownload> {
  const prefix = '/v1/accounts/me/data-requests/' + requestId + '/content?grant='
  const grantId = downloadUrl.startsWith(prefix) ? downloadUrl.slice(prefix.length) : ''
  if (!uuid.test(requestId) || !uuid.test(context.sessionId) || !uuid.test(grantId)) throw new RightsError(502, 'INVALID_RESPONSE')
  signal.throwIfAborted()
  if (!isNativeRuntime()) {
    const path = prefix.slice(0, prefix.indexOf('?'))
    const response = await rightsFetch(path, signal, context, { headers: { 'X-Xijie-Export-Grant': grantId } })
    const blob = await readExport(response, signal)
    signal.throwIfAborted()
    const url = URL.createObjectURL(blob), anchor = document.createElement('a')
    const release = () => {
      window.clearTimeout(timer)
      signal.removeEventListener('abort', release)
      window.removeEventListener('pagehide', release)
      URL.revokeObjectURL(url)
    }
    const timer = window.setTimeout(release, 60000)
    window.addEventListener('pagehide', release, { once: true })
    signal.addEventListener('abort', release, { once: true })
    anchor.href = url
    anchor.download = 'xijie-data-' + requestId + '.json'
    try { anchor.click() } catch (error) { release(); throw error }
    return { kind: 'browser' }
  }
  const bridge = (window as Window & { Capacitor?: Bridge }).Capacitor
  if (!bridge?.nativePromise) throw new RightsError(503, 'NATIVE_EXPORT_UNAVAILABLE')
  const operationId = crypto.randomUUID()
  const cancel = () => { void bridge.nativePromise!('DataExport', 'cancel', { operationId, expectedSessionId: context.sessionId }).catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    signal.throwIfAborted()
    const value = await bridge.nativePromise('DataExport', 'save', { requestId, grantId, expectedSessionId: context.sessionId, operationId }) as SavedExport
    signal.throwIfAborted()
    if (!value || typeof value.fileName !== 'string' || !value.fileName.trim() || value.fileName.length > 255 || /[\p{C}/\\]/u.test(value.fileName)
      || !Number.isSafeInteger(value.bytes) || value.bytes <= 0 || value.bytes > maximumBytes || !/^[0-9a-f]{64}$/.test(value.sha256)) throw new RightsError(502, 'INVALID_RESPONSE')
    return { kind: 'saved', fileName: value.fileName, bytes: value.bytes, sha256: value.sha256 }
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof RightsError) throw error
    const failure = error as { code?: unknown; data?: { status?: unknown } }
    const code = typeof failure?.code === 'string' && /^[A-Z][A-Z0-9_]{1,79}$/.test(failure.code) ? failure.code : 'NATIVE_EXPORT_UNAVAILABLE'
    if (code === 'EXPORT_WEBVIEW_OUTDATED') throw new RightsError(503, code)
    const status = Number.isInteger(failure?.data?.status) && Number(failure.data!.status) >= 400 && Number(failure.data!.status) <= 599 ? Number(failure.data!.status) : 503
    throw new RightsError(status, code)
  } finally { signal.removeEventListener('abort', cancel) }
}
