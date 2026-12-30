import { useEffect, useRef, useState } from 'react'
import { isZh, useI18n } from '../i18n'
import { foregroundReads, readNotBefore, transientRead } from '../mobile/connectivity'
import { useBrowserBackStep, useNativeBack } from '../mobile/back'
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
type Status = 'on' | 'off' | 'chat' | 'review' | 'unknown' | 'onSave' | 'stopped' | 'unavailable'
type Overview = Record<ProcessingPurpose, Status>
type Policy = { kind: string; version: number; privateFeedProcessingEnabled?: boolean }

// The list never authorizes anything. Missing/mismatched versions, unknown
// decisions and unsupported policies must not be interpreted as "off".
export function overview(meta: Record<string, any>, policies: Policy[]): Overview {
  if (!meta?.currentAuthorizationVersions || !meta.currentDecisions || !Array.isArray(policies))
    throw Error('Missing permission summary')
  const result = {} as Overview
  for (const { purpose, authority } of purposes) {
    const definitions = policies.filter(item => item?.kind === purpose)
    const version = meta.currentAuthorizationVersions[purpose]
    const state = meta[authority], decision = meta.currentDecisions[purpose]
    result[purpose] = definitions.length ? 'unknown' : 'unavailable'
    if (definitions.length !== 1 || !Number.isSafeInteger(definitions[0].version) || definitions[0].version < 1 ||
        !Number.isSafeInteger(version) || version < 0 || state?.authorizationVersion !== version || typeof state?.allowed !== 'boolean' ||
        (state.allowed && (!version || decision !== 'grant')) ||
        (version === 0 ? decision !== undefined : decision !== 'grant' && decision !== 'revoke')) continue
    if (version === 0 && (purpose === 'private_letter_storage' || purpose === 'virtual_gift_storage')) {
      result[purpose] = 'onSave'
      continue
    }
    const chat = meta.directTextProcessing
    const currentScope = purpose === 'private_story_storage' ? state.privateFeedAllowed === true
      : purpose !== 'ai_text_processing' || definitions[0].privateFeedProcessingEnabled !== true || state.privateFeedProcessingAllowed === true
    result[purpose] = purpose === 'ai_text_processing' && !state.allowed && decision === 'grant'
      && chat?.allowed === true && chat.authorizationVersion === version
      ? 'chat' : state.allowed && currentScope ? 'on' : decision === 'grant' ? 'review' : decision === 'revoke' ? 'stopped' : 'off'
  }
  return result
}

const impacts: Partial<Record<ProcessingPurpose, [string,string]>> = {
  private_story_storage: ['聊天记录、人物、珍藏与私人动态文字', 'Chats, profiles, memories and private posts'],
  ai_text_processing: ['文字回复和记忆整理', 'Text replies and memory suggestions'],
  private_letter_storage: ['保存原信、回信和查看信匣', 'Saving and reading letters and replies'],
  person_letter_replies: ['新信件的 AI 回信', 'AI replies to new letters'],
  virtual_gift_storage: ['赠礼、邮资和背包记录', 'Gifts, postage and inventory'],
  production_model_execution: ['使用 OpenAI 的功能还各自需要你的选择', 'Features using OpenAI also need their own choices'],
  private_chat_reply_speech: ['只涉及你选择朗读的回应', 'Only replies you choose to hear'],
}

function permissionShortcut() {
  type Bridge = { getPlatform?(): string; isNativePlatform?(): boolean; isPluginAvailable?(name: string): boolean
    nativePromise?(name: string, method: string, args: object): Promise<unknown> }
  try {
    const bridge = (window as Window & { Capacitor?: Bridge }).Capacitor
    const platform = bridge?.getPlatform?.()
    if (bridge?.isNativePlatform?.() === true && (platform === 'android' || platform === 'ios') &&
        bridge.isPluginAvailable?.('WindowSurface') && typeof bridge.nativePromise === 'function') {
      return { platform, open: bridge.nativePromise.bind(bridge, 'WindowSurface', 'openPermissionSettings', {}) }
    }
  } catch { /* The explanatory copy still applies if a device has no settings shortcut. */ }
}

export function PermissionSettings(props: {
  dataLink?: React.ReactNode; links?: React.ReactNode
  sessionId: string; onUnauthorized: () => void; onChanged?: () => void; onNotifications?: () => void
}) {
  const { lang } = useI18n(), zh = isZh(lang), i = zh ? 0 : 1
  const [active, setActive] = useState<ProcessingPurpose>()
  const [all, setAll] = useState(false)
  const [details, setDetails] = useState(false)
  const [shortcutFailed, setShortcutFailed] = useState(false)
  const shortcut = permissionShortcut()
  const [summary, setSummary] = useState<Overview | null>()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<'retry' | 'limited' | 'stopped' | 'auth'>()
  const retry = useRef<() => void>(() => {})
  const root = useRef<HTMLElement>(null)
  const lastRow = useRef<string>('')
  const unauthorized = useRef(props.onUnauthorized)
  unauthorized.current = props.onUnauthorized
  const back = () => {
    if (active) setActive(undefined)
    else { lastRow.current = 'all'; setAll(false) }
  }
  useNativeBack(() => { back(); return true }, !!active || all, 86, root)
  useBrowserBackStep(!!active || all)
  useEffect(() => {
    if (!lastRow.current) return
    const id = active || all && lastRow.current === 'all' ? 'back' : lastRow.current
    const button = root.current?.querySelector<HTMLButtonElement>('[data-choice="' + id + '"]')
      ?? root.current?.querySelector<HTMLButtonElement>('[data-choice="all"]')
    button?.focus({preventScroll:true})
    button?.scrollIntoView({block:id === 'back' ? 'start' : 'nearest'})
  }, [active, all])
  useEffect(() => {
    setSummary(undefined)
    setProblem(undefined)
    const reads = foregroundReads(async signal => {
      setBusy(true)
      const both = AbortSignal.any([signal, AbortSignal.timeout(12000)])
      const get = (path: string) => fetch(path, {
        headers: {'X-Xijie-Expected-Session':props.sessionId}, credentials:'same-origin',
        cache:'no-store', redirect:'error', signal:both,
      })
      try {
        const [choices, policies] = await Promise.all([get('/v1/accounts/me/consents?limit=1'),
          get('/v1/policies/current?locale=' + (zh ? 'zh-CN' : 'en'))])
        if (signal.aborted) return 'stop'
        const failed = [choices, policies].filter(response => !response.ok)
        if (failed.length) {
          setSummary(null)
          if (failed.some(response => response.status === 401)) {
            setProblem('auth')
            unauthorized.current()
            return 'stop'
          }
          if (failed.some(response => !transientRead(response.status))) {
            setProblem('stopped')
            return 'stop'
          }
          setProblem(failed.some(response => response.status === 429) ? 'limited' : 'retry')
          return {retryAt:Math.max(...failed.map(readNotBefore))}
        }
        const value = overview((await choices.json()).meta, (await policies.json()).data)
        if (!signal.aborted) { setSummary(value); setProblem(undefined) }
        return 'done'
      } catch {
        if (!signal.aborted) { setSummary(null); setProblem('retry') }
        return {}
      } finally { if (!signal.aborted) setBusy(false) }
    }, { offline: true })
    retry.current = reads.retry
    const changed = () => {
      setSummary(undefined)
      setProblem(undefined)
      reads.invalidate()
    }
    window.addEventListener('xijie:consents-changed', changed)
    return () => {
      reads.stop()
      window.removeEventListener('xijie:consents-changed', changed)
    }
  }, [props.sessionId, zh])
  const labels: Record<Status, string> = zh
    ? { on: '已允许', off: '未开启', chat: '仅私聊', review: '查看说明', unknown: '暂时无法核实', onSave: '保存时选择', stopped: '已撤回', unavailable: '尚未提供' }
    : { on: 'Allowed', off: 'Off', chat: 'Chat only', review: 'Review', unknown: 'Status unavailable', onSave: 'On save', stopped: 'Withdrawn', unavailable: 'Unavailable' }
  const match = (...states: Status[]) => purposes.map(p => p.purpose).filter(id => summary && states.includes(summary[id]))
  function rows(title: string, list: ProcessingPurpose[], intro?: string) {
    if (!summary || !list.length) return null
    return <section key={title} className="mt-5" aria-label={title}>
      <h4 className="text-sm font-semibold text-ink">{title}</h4>
      {intro && <p className="text-[13px] text-ink-soft">{intro}</p>}
      {list.map(id => {
        const status = summary[id], actionable = !['unknown','unavailable'].includes(status)
        const detail = impacts[id]?.[i]
        return <button key={id} type="button" data-choice={id} disabled={!actionable}
          onClick={() => { lastRow.current = id; setActive(id) }}
          className="flex min-h-14 w-full scroll-mt-20 scroll-mb-6 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line py-3 text-left">
          <span className="min-w-[8rem] flex-1 text-ink [overflow-wrap:anywhere]">
            {documentTitles[id][i]}
            {detail && (status === 'review' || status === 'unknown') && <small className="mt-1 block text-[12px] leading-relaxed text-ink-soft">{detail}</small>}
          </span>
          <span className={'flex items-center gap-1 text-[13px] ' + (status === 'review' || status === 'on' || status === 'chat' ? 'font-medium text-sky-deep' : 'text-ink-soft')}>
            {labels[status]}{actionable && <svg aria-hidden="true" viewBox="0 0 18 18" className="size-4 shrink-0" fill="none">
              <path d="m7 4 5 5-5 5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>}
          </span>
        </button>
      })}
    </section>
  }
  const unknown = match('unknown')
  return <section ref={root} className="min-w-0" aria-label={zh ? '管理授权' : 'Manage permissions'}>
    {(active || all) && <button type="button" data-choice="back" onClick={back} className="min-h-12 scroll-mt-16 text-sky-deep">
      {active && all ? zh ? '‹ 全部用途' : '‹ All uses' : zh ? '‹ 我的选择' : '‹ My choices'}
    </button>}
    {active ? <TextPermission key={active} {...props} purpose={active} inSettings /> : <>
      <h3>{all ? zh ? '全部用途' : 'All uses' : zh ? '我的选择' : 'My choices'}</h3>
      {!all && props.dataLink}
      {summary === undefined && <p role="status">{zh ? '正在读取你的选择…' : 'Loading your choices…'}</p>}
      {summary === null && <p role="status">{problem === 'limited'
        ? zh ? '服务繁忙，稍后会自动核实。' : 'The service is busy. We’ll check again automatically.'
        : problem === 'auth' ? zh ? '正在核实登录状态。' : 'Checking your sign-in.'
        : problem === 'stopped' ? zh ? '当前账号暂时无法读取授权。' : 'Permission details are unavailable for this account.'
        : zh ? '暂时无法核实，联网后会自动重试。' : 'Can’t verify your choices yet. We’ll retry when connected.'}</p>}
      {summary && (all ? groups.map(group => rows(zh ? group.zh : group.en, group.items)) : <>
        {rows(zh ? '需要你确认' : 'Needs your review', match('review'))}
        {rows(zh ? '已撤回' : 'Withdrawn', match('stopped'))}
        {rows(zh ? '已经允许' : 'Allowed', match('on','chat'))}
        {rows(zh ? '账号保存' : 'Save to account', match('onSave'),
          zh ? '保存信件和赠礼不会开启 AI 回复。' : 'Saving letters and gifts doesn’t enable AI replies.')}
        {rows(zh ? '暂时无法核实' : 'Status unavailable', unknown,
          zh ? '未更改你的选择。恢复连接或返回这里时会重新核实。' : 'Your choices haven’t changed. We’ll check again when you reconnect or return.')}
      </>)}
      {(problem === 'retry' || !!unknown.length) && <button className="min-h-12 font-medium text-sky-deep" type="button" disabled={busy}
        onClick={() => retry.current()}>{busy ? zh ? '核实中…' : 'Checking…' : zh ? '重新核实状态' : 'Check status again'}</button>}
      {!all && <>
        <button data-choice="all" type="button" className="my-3 min-h-12 w-full rounded-2xl border border-line px-3 text-ink"
          onClick={() => { lastRow.current = 'all'; setAll(true) }}>{zh ? '按功能查看全部用途' : 'See all uses by feature'}</button>
        <h4 className="mt-4 font-semibold text-ink">{zh ? '设备权限' : 'Device permissions'}</h4>
        <p>{zh ? '使用麦克风或相机时才会请求权限。' : 'We ask for microphone or camera access only when you use it.'}</p>
        <div className="flex flex-wrap gap-x-5">
          {shortcut && <button type="button" className="min-h-12 text-sky-deep" onClick={async () => {
            setShortcutFailed(false)
            try { await shortcut.open() } catch { setShortcutFailed(true) }
          }}>{shortcut.platform === 'ios'
            ? zh ? '打开系统设置' : 'Open Settings'
            : zh ? '打开应用设置' : 'Open app settings'}</button>}
          {props.onNotifications && <button type="button" className="min-h-12 text-sky-deep" onClick={props.onNotifications}>
            {zh ? '管理消息通知' : 'Manage notifications'}
          </button>}
        </div>
        {shortcut && shortcutFailed && <p role="alert">{shortcut.platform === 'ios'
          ? zh ? '请在系统设置中搜索「西界」或 Elynear。' : 'Search for Elynear in Settings.'
          : zh ? '请前往「设置 → 应用 → Elynear → 权限」。' : 'Go to Settings → Apps → Elynear → Permissions.'}</p>}
        <details className="me-rights-disclosure" onToggle={event => setDetails(event.currentTarget.open)}>
          <summary>{zh ? '查看完整隐私与 AI 使用声明' : 'Read the full privacy and AI statement'}</summary>
          {details && <PrivacyStatement {...props} scope="all" />}
        </details>
        {props.links}
      </>}
    </>}
  </section>
}
