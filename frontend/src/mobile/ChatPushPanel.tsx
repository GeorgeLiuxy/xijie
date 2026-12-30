import { useLayoutEffect, useRef, useState } from 'react'
import { foregroundReads, readNotBefore, transientRead } from './connectivity'
import type { Person } from '../model'
import { I, Switch } from '../ui'
import type { ChatPushClient, PushPrefs, PushState } from './chatPush'

type Action = 'enable' | 'save' | 'disable'
type ReadStatus = 'checking' | 'ready' | 'offline' | 'restricted' | 'reauth' | 'unavailable' | 'limited'
const defaultHours = { start: '22:00', end: '08:00' }

function preferences({ quietHours, mutedPersonIds }: PushState): PushPrefs {
  return { quietHours, mutedPersonIds }
}

export function ChatPushPanel({ push, people = [], zh, onBusy }: {
  push: ChatPushClient
  people?: Person[]
  zh: boolean
  onBusy: (busy: boolean) => void
}) {
  const ios = push.platform === 'ios'
  const [settingsFailed, setSettingsFailed] = useState(false)
  const [saved, setSaved] = useState<PushState>()
  const [draft, setDraft] = useState<PushPrefs>()
  const [pending, setPending] = useState<Action | null>(null)
  const [status, setStatus] = useState<ReadStatus>('checking')
  const editing = useRef(false)
  const writing = useRef(false)
  const reads = useRef<ReturnType<typeof foregroundReads> | undefined>(undefined)
  const [feedback, setFeedback] = useState<'error' | 'disableError' | 'saved' | 'disabled' | 'limit'>()
  const [showPeople, setShowPeople] = useState(false)
  const lastHours = useRef(defaultHours)
  const request = useRef(0)
  const panel = useRef<HTMLDivElement>(null)

  async function run(action: Action) {
    if (writing.current || (action !== 'disable' && (status !== 'ready' || !saved?.available || saved.permission === 'denied' || !draft))) return
    const id = ++request.current
    writing.current = true
    setPending(action)
    setFeedback(undefined)
    onBusy(true)
    let refresh = action === 'disable'
    try {
      const next = action === 'disable' ? await push.disable() : await push[action](draft!)
      if (request.current !== id) return
      setSaved(next)
      if (next.enabled !== (action !== 'disable')) {
        setFeedback(action === 'disable' ? 'disableError' : 'error')
        refresh = true
        return
      }
      editing.current = false
      lastHours.current = next.quietHours ?? defaultHours
      setDraft(preferences(next))
      setFeedback(action === 'disable' ? 'disabled' : 'saved')
    } catch {
      if (request.current !== id) return
      refresh = true
      setFeedback(action === 'disable' ? 'disableError' : 'error')
    } finally {
      if (request.current === id) {
        writing.current = false
        setPending(null)
        onBusy(false)
        if (refresh) { setStatus('checking'); reads.current?.invalidate() }
      }
    }
  }

  useLayoutEffect(() => {
    setSaved(undefined)
    setDraft(undefined)
    setStatus('checking')
    setPending(null)
    setFeedback(undefined)
    setShowPeople(false)
    lastHours.current = defaultHours
    editing.current = false
    writing.current = false
    const reader = foregroundReads(async signal => {
      if (writing.current) return 'done'
      const id = request.current
      const active = () => !signal.aborted && id === request.current
      try {
        const next = await push.read()
        if (!active()) return 'done'
        setSaved(next)
        if (!editing.current) {
          lastHours.current = next.quietHours ?? defaultHours
          setDraft(preferences(next))
        }
        setStatus('ready')
        // Service availability and system permission are checked again on return.
        return 'done'
      } catch (error) {
        if (!active()) return 'done'
        const {status = 0, response} = error as {status?:number; response?:Response}
        if (!transientRead(status)) {
          setStatus(status === 401 ? 'reauth' : status === 403 ? 'restricted' : 'unavailable')
          return 'stop'
        }
        setStatus(status === 429 ? 'limited' : 'offline')
        return { retryAt: response ? readNotBefore(response) : 0 }
      }
    }, { offline: true })
    reads.current = reader
    return () => { reader.stop(); reads.current = undefined; ++request.current; onBusy(false) }
  }, [push])

  useLayoutEffect(() => {
    // Disabling or removing the focused action must not strand keyboard users
    // outside ContextSheet, where Escape and focus containment are handled.
    if (document.activeElement === document.body) panel.current?.focus({ preventScroll: true })
    if (!pending && feedback) {
      panel.current?.querySelector('[role="alert"], [role="status"]')?.scrollIntoView({ block: 'nearest' })
    }
  }, [pending, feedback])

  const verified = status === 'ready'
  const available = verified && saved?.available === true
  const denied = available && saved?.permission === 'denied'
  const needsPermission = saved?.enabled && saved.permission === 'prompt'
  const canEdit = saved?.enabled && !needsPermission
  const actionable = available && !denied
  const hours = draft?.quietHours
  const invalid = hours && (!hours.start || !hours.end || hours.start === hours.end)
  const mutedIds = new Set(draft?.mutedPersonIds)
  const changed = draft && saved && (hours?.start !== saved.quietHours?.start || hours?.end !== saved.quietHours?.end ||
    mutedIds.size !== saved.mutedPersonIds.length || saved.mutedPersonIds.some(id => !mutedIds.has(id)))
  const byId = new Map<string, Person>()
  for (const person of people) if (person.serverId && !byId.has(person.serverId)) byId.set(person.serverId, person)
  const count = draft?.mutedPersonIds.filter(id => byId.has(id)).length ?? 0
  function edit(next: PushPrefs) {
    if (next.mutedPersonIds.length > 1000) { setFeedback('limit'); return }
    if (next.quietHours) lastHours.current = next.quietHours
    editing.current = true
    setDraft(next)
    setFeedback(undefined)
  }

  return <div ref={panel} tabIndex={-1} className="me-push me-preferences" aria-busy={!!pending}>
    <p>{ios ? zh
      ? '仅提醒未读私聊。锁屏不显示正文。开启后，Apple 会收到设备推送标识和随机编号。你可以随时在这里关闭提醒。'
      : 'Get alerts for unread private chats without message previews. Apple receives a device token and random IDs. You can turn alerts off here anytime.'
      : zh
      ? '数字人的私聊有未读消息时才提醒你。锁屏不显示正文。开启后，Google Firebase 会收到设备推送标识和随机编号。你可以随时在这里关闭通知。'
      : 'Only unread private chats with your characters trigger alerts. Message text stays off your lock screen. If you opt in, Google Firebase receives a device push token and random IDs. Turn alerts off here anytime.'}</p>
    {(saved?.enabled || (!saved && status === 'offline')) && <div className="me-push-state">
      <strong>{!available ? zh ? '此设备' : 'This device' : needsPermission || denied ? zh ? '等待系统授权' : 'Permission required'
        : saved?.enabled ? zh ? '已在西界开启' : 'On in Elynear' : zh ? '此设备' : 'This device'}</strong>
      <button type="button" className="me-secondary" disabled={!!pending} onClick={() => run('disable')}>
        {pending === 'disable' ? zh ? '正在关闭…' : 'Turning off…' : zh ? '关闭通知' : 'Turn off'}
      </button>
    </div>}
    {feedback === 'disableError' && <p role="alert">{zh ? '还不能确认通知已关闭，请重试。' : 'Couldn’t confirm that alerts are off. Try again.'}</p>}
    {!actionable && <div className="me-push-state">
      <p role="status">{status === 'checking' ? zh ? '正在读取通知设置…' : 'Checking notification settings…'
        : status === 'offline' ? zh ? '暂时无法核实通知状态，恢复连接后会自动更新。' : 'Can’t check alerts right now. We’ll try again when connected.'
        : status === 'limited' ? zh ? '服务繁忙，稍后会自动更新。' : 'The service is busy. We’ll check again shortly.'
        : status === 'reauth' ? zh ? '正在核实登录状态。' : 'Checking your sign-in.'
        : status === 'restricted' ? zh ? '当前账号无法使用消息通知。' : 'Notifications are unavailable for this account.'
        : status === 'unavailable' ? zh ? '暂时无法读取这台设备的通知设置。' : 'We couldn’t check this device’s settings.'
        : denied && ios ? zh ? '系统通知已关闭。可以在系统设置中允许通知，返回后会自动更新。' : 'Alerts are off in Settings. You can allow notifications there and return here.'
        : denied ? zh ? 'Android 已阻止通知。返回后会自动核实。' : 'Android has blocked alerts. We’ll check when you return.'
        : ios && saved?.unavailableReason === 'device' ? zh ? '此设备暂时无法接收通知。' : 'Alerts are unavailable on this device.'
        : saved?.unavailableReason === 'device' ? zh ? '这台设备暂时无法使用 Google Play 服务。' : 'Google Play services are unavailable on this device.'
        : zh ? '消息通知服务暂未开放。稍后回来时会重新核实。' : 'The notification service isn’t available yet. We’ll check again when you return.'}</p>
      {denied && status === 'ready' && push.settings && <button type="button" className="me-secondary"
        disabled={!!pending} onClick={() => {
          setSettingsFailed(false)
          void push.settings?.().catch(() => setSettingsFailed(true))
        }}>{zh ? '打开通知设置' : 'Open notification settings'}</button>}
      {denied && settingsFailed && <p role="alert">{ios
        ? zh ? '请前往「设置 → 通知 → Elynear」。' : 'Go to Settings → Notifications → Elynear.'
        : zh ? '请前往「设置 → 应用 → Elynear → 通知」。' : 'Go to Settings → Apps → Elynear → Notifications.'}</p>}
    </div>}
    {saved && draft && <>
      {(!actionable || !saved.enabled || needsPermission || changed) && <p className="text-sm text-ink-soft">
        {editing.current || changed ? zh ? '以下改动仅保留在本页，尚未生效。' : 'Unsaved changes stay on this screen and aren’t active yet.'
          : saved.enabled ? zh ? '以下为上次读取的设置。' : 'Last known settings.'
          : zh ? '以下为建议设置，只有你开启通知后才生效。' : 'Suggested settings. They apply only if you turn on alerts.'}
      </p>}
      <fieldset disabled={!!pending} className="me-push-fields">
        <section><div>
          <Switch label={zh ? '免打扰时段' : 'Quiet hours'} on={!!hours}
            desc={zh ? '按本地时间，期间不发通知' : 'Pause alerts during these local times'}
            onToggle={() => edit({ ...draft, quietHours: hours ? null : lastHours.current })} />
          {hours && <div className="me-push-hours">
            {(['start', 'end'] as const).map(key => <label className="me-field" key={key}>
              {key === 'start' ? zh ? '开始' : 'From'
                : hours.start > hours.end ? zh ? '次日结束' : 'To (next day)' : zh ? '结束' : 'To'}
              <input type="time" required value={hours[key]} aria-invalid={!!invalid}
                onChange={event => edit({ ...draft, quietHours: { ...hours, [key]: event.target.value } })} />
            </label>)}
            {invalid && <p role="alert">{zh ? '请选择两个不同的时间。' : 'Choose two different times.'}</p>}
          </div>}
        </div></section>
        {byId.size > 0 && <section><div>
          <details onToggle={event => setShowPeople(event.currentTarget.open)}>
            <summary>
              {zh ? '按人物静音' : 'Mute individual chats'}
              <span>{zh ? `已静音 ${count} 人` : `${count} muted`}</span>
              <I.Chevron aria-hidden />
            </summary>
            {showPeople && Array.from(byId, ([id, person]) => {
              const muted = mutedIds.has(id)
              return <Switch key={id} label={person.name} desc={person.relation} on={muted}
                onToggle={() => edit({ ...draft, mutedPersonIds: muted
                  ? draft.mutedPersonIds.filter(other => other !== id) : [...draft.mutedPersonIds, id] })} />
            })}
          </details>
        </div></section>}
      </fieldset>
      <div className="me-push-actions">
        {feedback === 'limit' && <p role="alert">{zh ? '最多可静音 1000 人。' : 'You can mute up to 1,000 chats.'}</p>}
        {feedback === 'error' && !denied && <p role="alert">{zh ? '没能确认更改，请重试。' : 'Couldn’t confirm your changes. Try again.'}</p>}
        {feedback === 'saved' && <p role="status">{zh ? '通知设置已保存。' : 'Notification settings saved.'}</p>}
        {feedback === 'disabled' && <p role="status">{zh ? '此设备的消息通知已关闭。' : 'Notifications are off on this device.'}</p>}
        {actionable && <button type="button" className="me-primary btn-dark"
          disabled={!!pending || !!invalid || (canEdit && !changed)} onClick={() => run(canEdit ? 'save' : 'enable')}>
          {pending === 'enable' ? zh ? '正在开启…' : 'Turning on…' : pending === 'save' ? zh ? '正在保存…' : 'Saving…'
            : needsPermission ? zh ? '允许系统通知' : 'Allow notifications'
            : saved.enabled ? zh ? '保存更改' : 'Save changes' : zh ? '开启消息通知' : 'Turn on notifications'}
        </button>}
      </div>
    </>}
  </div>
}
