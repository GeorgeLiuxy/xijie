import { useEffect, useRef, useState } from 'react'
import { isZh, useI18n } from '../i18n'
import { TextPermission } from './AiTextPermission'
import { consentPurposes, type ProcessingPurpose } from './consentPurposes'
import { documentTitles, PrivacyStatement } from './PrivacyStatement'

const purposes = [...consentPurposes, { purpose: 'private_chat_reply_speech', authority: 'chatReplySpeech' } as const]
const common: ProcessingPurpose[] = ['ai_text_processing', 'private_story_storage', 'private_photo_storage', 'private_person_photo_storage', 'private_chat_photo_storage']
const ordered = [...common, ...purposes.map(item => item.purpose).filter(purpose => !common.includes(purpose))]
type Status = 'on' | 'off' | 'chat' | 'review' | 'unknown'
type Overview = Partial<Record<ProcessingPurpose, Status>>

// The summary is only a label. Each expanded control loads fresh policies and
// authorization versions before it can submit a single-purpose decision.
function overview(meta: Record<string, any>): Overview {
  if (!meta?.currentAuthorizationVersions || !meta.currentDecisions) throw Error('Missing permission summary')
  const result: Overview = {}
  for (const { purpose, authority } of purposes) {
    const state = meta[authority], version = meta.currentAuthorizationVersions[purpose]
    const granted = meta.currentDecisions[purpose] === 'grant'
    if (!Number.isSafeInteger(version) || version < 0 || state?.authorizationVersion !== version || typeof state?.allowed !== 'boolean'
        || state.allowed && (!version || !granted)) continue
    const chat = meta.directTextProcessing
    result[purpose] = purpose === 'ai_text_processing' && !state.allowed && granted && chat?.allowed === true && chat.authorizationVersion === version
      ? 'chat' : state.allowed && (purpose !== 'private_story_storage' || state.privateFeedAllowed === true)
        ? 'on' : granted ? 'review' : 'off'
  }
  return result
}

export function PermissionSettings(props: { sessionId: string; onUnauthorized: () => void; onChanged?: () => void }) {
  const { lang } = useI18n(), zh = isZh(lang)
  const [active, setActive] = useState<ProcessingPurpose>()
  const expandedRow = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (active) expandedRow.current?.scrollIntoView({ block: 'start' })
  }, [active])
  const [details, setDetails] = useState(false)
  const [summary, setSummary] = useState<Overview | null>()
  const [refresh, setRefresh] = useState(0)
  const unauthorized = useRef(props.onUnauthorized)
  unauthorized.current = props.onUnauthorized
  useEffect(() => {
    const controller = new AbortController()
    let latest = 0
    async function read() {
      if (document.visibilityState === 'hidden') return
      const revision = ++latest
      const live = () => revision === latest && !controller.signal.aborted
      try {
        const response = await fetch('/v1/accounts/me/consents?limit=1', {
          headers: { 'X-Xijie-Expected-Session': props.sessionId }, credentials: 'same-origin', cache: 'no-store',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
        })
        if (response.status === 401 && live()) unauthorized.current()
        if (!response.ok) throw Error('Permission summary unavailable')
        const value = overview((await response.json()).meta)
        if (live()) setSummary(value)
      } catch { if (live()) setSummary(null) }
    }
    void read()
    window.addEventListener('focus', read)
    window.addEventListener('online', read)
    window.addEventListener('xijie:consents-changed', read)
    document.addEventListener('visibilitychange', read)
    return () => {
      controller.abort()
      window.removeEventListener('focus', read)
      window.removeEventListener('online', read)
      window.removeEventListener('xijie:consents-changed', read)
      document.removeEventListener('visibilitychange', read)
    }
  }, [props.sessionId, refresh])
  const labels: Record<Status, string> = zh
    ? { on: '已开启', off: '未开启', chat: '仅私聊', review: '需核对', unknown: '待确认' }
    : { on: 'On', off: 'Off', chat: 'Chat only', review: 'Review', unknown: 'Check' }
  return <section className="min-w-0" aria-label={zh ? '管理授权' : 'Manage permissions'}>
    <h3>{zh ? '管理授权' : 'Manage permissions'}</h3>
    <p>{zh ? '轻点一项查看用途，单独开启或撤回。' : 'Choose a use to review, allow or withdraw.'}</p>
    {summary === null && <button type="button" className="min-h-11 text-sky-deep" onClick={() => setRefresh(value => value + 1)}>
      {zh ? '状态暂时无法读取，点此重试' : 'Status unavailable. Retry'}
    </button>}
    {ordered.map(purpose => {
      const status = summary?.[purpose] ?? 'unknown'
      const expanded = active === purpose
      return <div key={purpose} className="border-b border-line">
        <button ref={expanded ? expandedRow : undefined} type="button" aria-expanded={expanded} onClick={() => setActive(expanded ? undefined : purpose)}
          className="flex min-h-13 w-full scroll-mt-16 items-center gap-2 py-2 text-left">
          <span className="min-w-0 flex-1 text-ink">{documentTitles[purpose][zh ? 0 : 1]}</span>
          <span className={status === 'on' || status === 'chat' ? 'text-sky-deep' : 'text-ink-soft'}>{summary === undefined ? '…' : labels[status]}</span>
          <span aria-hidden className="text-lg text-muted">{expanded ? '−' : '+'}</span>
        </button>
        {expanded && <TextPermission {...props} purpose={purpose} />}
      </div>
    })}
    <details className="me-rights-disclosure" onToggle={event => setDetails(event.currentTarget.open)}>
      <summary>{zh ? '查看完整隐私与 AI 使用声明' : 'Read the full privacy and AI statement'}</summary>
      {details && <PrivacyStatement {...props} scope="all" />}
    </details>
  </section>
}
