import { useEffect, useRef, useState } from 'react'
import { isZh, useI18n } from './i18n'
import { Sheet } from './ui'
import { readVoiceCapability, type VoiceCallContext, type VoiceCapability } from './voiceCalls'

type Kind = 'voice' | 'video'
type Interests = { voice: string | null; video: string | null; version: number }
type InterestContext = { sessionId: string; onUnauthorized: () => void }

class CallInterestError extends Error {
  constructor(readonly status: number) { super('Call reminder preference unavailable') }
}

const validInstant = (value: unknown) => value === null || typeof value === 'string' && Number.isFinite(Date.parse(value))

async function request(context: InterestContext, signal: AbortSignal, intent?: {
  kind: Kind; registered: boolean; version: number
}): Promise<Interests> {
  const response = await fetch('/v1/accounts/me/call-interests', {
    method: intent ? 'PATCH' : 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
    headers: {
      'X-Xijie-Expected-Session': context.sessionId,
      ...(intent ? { 'Content-Type': 'application/json' } : {}),
    },
    signal,
    ...(intent ? { body: JSON.stringify(intent) } : {}),
  })
  if (signal.aborted) throw new CallInterestError(504)
  if (!response.ok) throw new CallInterestError(response.status)
  const value = (await response.json())?.data
  if (!value || !Number.isSafeInteger(value.version) || value.version < 1
    || signal.aborted || !validInstant(value.voice) || !validInstant(value.video)
    || intent && (value.version <= intent.version || !!value[intent.kind] !== intent.registered)) throw new CallInterestError(502)
  return { voice: value.voice, video: value.video, version: value.version }
}

export function CallInterestSheet({ kind, context, onClose, onPhotoPreview, onSelectKind, voiceService, onOpenVoice }: {
  onSelectKind?: (kind: Kind) => void
  voiceService?: VoiceCallContext
  onOpenVoice?: (reviewPermission: boolean) => void
  kind: Kind; context: InterestContext; onClose: () => void; onPhotoPreview?: () => void
}) {
  const { lang } = useI18n()
  const zh = isZh(lang)
  const [view, setView] = useState<{ sessionId: string; data?: Interests; busy: boolean; error?: boolean; change?: {kind: Kind; conflict: boolean} }>()
  const requestRef = useRef<AbortController | null>(null)
  const currentContext = useRef(context)
  currentContext.current = context
  const sessionId = context.sessionId
  const current = view?.sessionId === sessionId ? view : undefined
  const service = voiceService?.sessionId === sessionId ? voiceService : undefined
  const [probe, setProbe] = useState<{ service: VoiceCallContext; result?: VoiceCapability }>()
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    if (!service) return
    const controller = new AbortController()
    setProbe(undefined)
    void readVoiceCapability(service, controller.signal).then(result => {
      if (!controller.signal.aborted) setProbe({ service, result })
    }).catch(() => {
      if (!controller.signal.aborted) setProbe({ service })
    })
    return () => controller.abort()
  }, [service, retry])
  const checked = service && probe?.service === service ? probe : undefined
  const capability = checked?.result
  const checking = !!service && !checked
  const canOpen = !!onOpenVoice && (capability?.voice === 'ready' || capability?.voice === 'permission')
  const refresh = async (intent?: { kind: Kind; registered: boolean; version: number }) => {
    if (requestRef.current) return
    const controller = new AbortController()
    requestRef.current = controller
    const timeout = window.setTimeout(() => controller.abort(), 12000)
    const live = () => requestRef.current === controller && currentContext.current.sessionId === sessionId
    setView({ sessionId, busy: true, data: current?.data })
    try {
      let data: Interests
      let conflict = false
      try { data = await request(currentContext.current, controller.signal, intent) }
      catch (error) {
        if (!(error instanceof CallInterestError) || error.status !== 412 || !live()) throw error
        // Never retry a write on a newer version. A newer cancellation
        // on another device must remain effective.
        conflict = true
        data = await request(currentContext.current, controller.signal)
      }
      if (live()) setView({ sessionId, data, busy: false, change: intent && {kind:intent.kind, conflict} })
    } catch (error) {
      if (live()) {
        setView({ sessionId, busy: false, error: true })
        if (error instanceof CallInterestError && error.status === 401) currentContext.current.onUnauthorized()
      }
    } finally {
      window.clearTimeout(timeout)
      if (requestRef.current === controller) requestRef.current = null
    }
  }
  useEffect(() => {
    void refresh()
    return () => { requestRef.current?.abort(); requestRef.current = null }
  }, [sessionId])

  const title = kind === 'voice' ? (zh ? '语音通话' : 'Voice calls') : (zh ? '视频通话' : 'Video calls')
  const data = current?.data
  const registered = !!data?.[kind]
  const change = current?.change?.kind === kind ? current.change : undefined
  const label = kind === 'voice' ? (zh ? '语音' : 'voice') : (zh ? '视频' : 'video')
  const status = !current || current.busy ? (zh ? '正在确认状态…' : 'Checking status…')
    : current.error ? (zh ? '暂时无法确认，请重新读取状态。' : 'Status is unavailable. Check again.')
    : change?.conflict ? (zh ? '提醒设置已有变化，已重新读取。' + (registered ? '本账号已登记' : '本账号未登记') + label + '提醒。'
      : 'Settings changed. This account’s ' + label + ' reminder is now ' + (registered ? 'on.' : 'off.'))
    : registered ? (zh ? '本账号已登记' + label + '提醒。' : 'This account’s ' + label + ' reminder is on.')
    : change ? (zh ? '已取消本账号的' + label + '提醒。' : 'This account’s ' + label + ' reminder is off.')
    : kind === 'video' || !service || capability?.voice === 'unavailable'
      ? (zh ? '提醒对整个账号生效。登记不会发起通话。' : 'Reminders apply to your account. Requesting one won’t start a call.')
      : ''
  const description = kind === 'video'
    ? (zh ? '实时视频暂未开放。你可以登记开通提醒，也可以随时取消。' : 'Live video is not available yet. Request a reminder or cancel it at any time.')
    : checking ? (zh ? '正在确认语音服务…' : 'Checking voice availability…')
    : checked && !capability ? (zh ? '暂时无法确认语音服务。可以重试，或先发文字消息。' : 'Voice availability could not be checked. Try again or send a message.')
    : capability?.voice === 'unsupported' ? (zh ? '这台设备暂时无法使用语音通话。你可以继续发文字消息。' : 'This device doesn’t support voice calls. You can still send messages.')
    : capability?.voice === 'permission' ? (zh ? '通话前请先查看语音处理授权。文字保存和 AI 服务授权可在「我」的「隐私与 AI 说明」中查看。' : 'Review voice permission before connecting. Check text storage and AI service permissions in Me → Privacy & AI.')
    : capability?.voice === 'ready' ? (zh ? `使用 AI 合成声音，每次最长 ${capability.maxSeconds} 秒。接通前会请你允许使用麦克风。` : `Calls use an AI-generated voice and last up to ${capability.maxSeconds} seconds. You’ll need microphone access to connect.`)
    : (zh ? '语音通话暂未开放。你可以登记开通提醒，也可以随时取消。' : 'Voice calls are not available yet. Request a reminder or cancel it at any time.')
  return <Sheet title={title} onClose={onClose} footer={<div className="space-y-2">
    {canOpen && <button type="button" className="w-full min-h-12 rounded-full btn-dark px-4 text-[15px]"
      onClick={() => onOpenVoice?.(capability?.voice === 'permission')}>
      {capability?.voice === 'permission' ? (zh ? '查看语音授权' : 'Review voice permission')
        : kind === 'video' ? (zh ? '改用语音通话' : 'Use voice instead') : (zh ? '准备语音通话' : 'Continue to voice call')}
    </button>}
    {kind === 'voice' && checked && !capability && <button type="button" className="w-full min-h-11 text-sky-deep"
      onClick={() => setRetry(n => n + 1)}>{zh ? '重试语音服务' : 'Check voice again'}</button>}
    {onPhotoPreview && <button type="button" onClick={onPhotoPreview} className="w-full min-h-11 text-[14px] text-sky-deep">
      {zh ? '查看动态照片' : 'View moving photo'}
    </button>}
    {(kind === 'video' || !service || registered || current?.error || capability?.voice === 'unavailable') &&
    <button type="button" className={`w-full min-h-12 rounded-full ${canOpen ? 'text-ink-soft' : 'btn-dark'} px-4 text-[15px] disabled:opacity-60`}
      disabled={!current || current.busy} aria-busy={current?.busy ?? true}
      onClick={() => void refresh(data ? { kind, registered: !registered, version: data.version } : undefined)}>
      {current?.error ? (zh ? '重新读取状态' : 'Check status again')
        : registered ? (zh ? '取消开通提醒' : 'Cancel reminder')
        : (zh ? '登记开通提醒' : 'Request a reminder')}
    </button>}

  </div>}>
    {onSelectKind && <div className="mb-3 flex gap-1 rounded-full bg-cloud p-1">
      {(['voice', 'video'] as const).map(mode => <button key={mode} type="button" aria-pressed={kind === mode}
        onClick={() => onSelectKind(mode)} disabled={current?.busy}
        className={`min-h-11 flex-1 rounded-full text-[14px] ${kind === mode ? 'bg-paper text-ink shadow-sm' : 'text-ink-soft'}`}>
        {mode === 'voice' ? (zh ? '语音通话' : 'Voice') : (zh ? '视频通话' : 'Video')}
      </button>)}
    </div>}
    <p className="text-[15px] leading-relaxed text-ink-soft" aria-live="polite">{description}</p>
    <div className="mt-3 min-h-5 text-[13px] text-ink-soft" role="status">
      {status}
    </div>
  </Sheet>
}
