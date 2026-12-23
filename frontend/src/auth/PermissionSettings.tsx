import { useEffect, useRef, useState } from 'react'
import { isZh, useI18n } from '../i18n'
import { TextPermission } from './AiTextPermission'
import { permissionOptions as purposes, type ProcessingPurpose } from './consentPurposes'
import { documentTitles, PrivacyStatement } from './PrivacyStatement'

const groups = [
  { zh: '账号内保存', en: 'Saved to your account', items: ['private_story_storage', 'private_letter_storage', 'virtual_gift_storage'] },
  { zh: '照片与原声', en: 'Photos and voice recordings', items: ['private_person_photo_storage', 'private_person_voice_storage', 'private_photo_storage'] },
  { zh: '对话与声音', en: 'Conversations and sound', items: ['ai_text_processing', 'private_chat_photo_storage', 'person_chat_image_replies', 'private_chat_reply_speech', 'person_voice_calls', 'person_gather_replies'] },
  { zh: '书信与赠礼', en: 'Letters and gifts', items: ['person_letter_replies', 'gift_delivery_photo_storage', 'person_gift_returns'] },
  { zh: '世界与故事', en: 'Worlds and stories', items: ['person_world_actions', 'person_story_branches', 'person_offline_life'] },
  { zh: '共用服务', en: 'Shared services', items: ['production_model_execution'] },
] satisfies Array<{ zh: string; en: string; items: ProcessingPurpose[] }>
type Status = 'on' | 'off' | 'chat' | 'review' | 'unknown' | 'onSave'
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
    if ((purpose === 'private_letter_storage' || purpose === 'virtual_gift_storage') && version === 0
        && !Object.prototype.hasOwnProperty.call(meta.currentDecisions, purpose)) {
      result[purpose] = 'onSave'
      continue
    }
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
  // Lead with what this account actually uses, without suggesting a checklist.
  const [enabledOnly, setEnabledOnly] = useState(true)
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
    ? { on: '已开启', off: '未开启', chat: '仅私聊', review: '需核对', unknown: '待确认', onSave: '保存时选择' }
    : { on: 'On', off: 'Off', chat: 'Chat only', review: 'Review', unknown: 'Check', onSave: 'On save' }
  const enabled = summary && Object.values(summary).filter(v => v === 'on' || v === 'chat').length
  const needsReview = summary && (Object.keys(summary).length < purposes.length || Object.values(summary).includes('review'))
  return <section className="min-w-0" aria-label={zh ? '管理授权' : 'Manage permissions'}>
    <h3>{zh ? '管理授权' : 'Manage permissions'}</h3>
    <p>{zh ? '保存信件无需提前设置。使用 AI 时会单独询问，之后可在这里调整或撤回。' : 'No setup needed to save letters. AI features ask separately. Change or withdraw your choices here.'}</p>
    <div className="my-3 flex gap-1 rounded-full bg-cloud p-1" role="group" aria-label={zh ? '筛选授权' : 'Filter permissions'}>
      {[true, false].map(filter => <button key={String(filter)} type="button" aria-pressed={enabledOnly === filter}
        onClick={() => { setActive(undefined); setEnabledOnly(filter) }}
        className={`min-h-11 flex-1 rounded-full px-2 text-sm ${enabledOnly === filter ? 'bg-paper font-semibold text-ink shadow-sm' : 'text-ink-soft'}`}>
        {filter ? zh ? '已开启' : 'Enabled' : zh ? '按功能查看' : 'By feature'}
      </button>)}
    </div>
    {enabledOnly && !active && summary !== null && <p role="status">
      {summary === undefined
        ? zh ? '正在读取你的选择…' : 'Loading your choices…'
        : needsReview
          ? zh ? '部分项目需核对，请切换到「按功能查看」。' : 'Some permissions need review. Check By feature.'
          : enabled
            ? zh ? '轻点一项即可查看和撤回。' : 'Choose a permission to review or withdraw it.'
            : zh ? '目前没有开启的项目。' : 'No permissions are enabled.'}
    </p>}
    {summary === null && <button type="button" className="min-h-11 text-sky-deep" onClick={() => setRefresh(value => value + 1)}>
      {zh ? '状态暂时无法读取，点此重试' : 'Status unavailable. Retry'}
    </button>}
    {groups.map(group => {
      const visible = group.items.filter(purpose => !enabledOnly || active === purpose || ['on','chat'].includes(summary?.[purpose] ?? ''))
      if (!visible.length) return null
      return <div key={group.en} className="mt-5">
        <h4 className="text-sm font-semibold text-ink-soft">{zh ? group.zh : group.en}</h4>
        {visible.map(purpose => {
            const status = summary?.[purpose] ?? 'unknown'
            const expanded = active === purpose
            return <div key={purpose} className="border-b border-line">
              <button ref={expanded ? expandedRow : undefined} type="button" aria-expanded={expanded} onClick={() => setActive(expanded ? undefined : purpose)}
                className="flex min-h-13 w-full scroll-mt-16 items-center gap-2 py-2 text-left">
                <span className="min-w-0 flex-1 text-ink">{documentTitles[purpose][zh ? 0 : 1]}</span>
                <span className={status === 'on' || status === 'chat' ? 'text-sky-deep' : 'text-ink-soft'}>{summary === undefined ? '…' : labels[status]}</span>
                <svg aria-hidden="true" viewBox="0 0 20 20" className={`size-4 shrink-0 text-muted ${expanded ? 'rotate-180' : ''}`} fill="none">
                  <path d="m5 8 5 5 5-5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
              {expanded && <TextPermission {...props} purpose={purpose} />}
            </div>
        })}
      </div>
    })}
    <details className="me-rights-disclosure" onToggle={event => setDetails(event.currentTarget.open)}>
      <summary>{zh ? '查看完整隐私与 AI 使用声明' : 'Read the full privacy and AI statement'}</summary>
      {details && <PrivacyStatement {...props} scope="all" />}
    </details>
  </section>
}
