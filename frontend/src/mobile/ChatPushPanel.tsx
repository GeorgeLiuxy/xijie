import { useLayoutEffect, useRef, useState } from 'react'
import type { Person } from '../model'
import { I, Switch } from '../ui'
import type { ChatPushClient, PushPrefs, PushState } from './chatPush'

type Action = 'read' | 'enable' | 'save' | 'disable'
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
  const [saved, setSaved] = useState<PushState>()
  const [draft, setDraft] = useState<PushPrefs>()
  const [pending, setPending] = useState<Action | null>('read')
  const [feedback, setFeedback] = useState<'error' | 'disableError' | 'saved' | 'disabled' | 'limit'>()
  const [showPeople, setShowPeople] = useState(false)
  const lastHours = useRef(defaultHours)
  const request = useRef(0)
  const panel = useRef<HTMLDivElement>(null)

  async function run(action: Action, initial = false) {
    if (!initial && pending) return
    const id = ++request.current
    setPending(action)
    setFeedback(undefined)
    onBusy(action !== 'read')
    try {
      let next: PushState
      if (action === 'read') next = await push.read()
      else if (action === 'disable') next = await push.disable()
      else if (draft) next = await push[action](draft)
      else return
      if (request.current !== id) return
      setSaved(next)
      if (action === 'read' && !initial && changed) return
      const expectedEnabled = action !== 'disable'
      if (action !== 'read' && next.enabled !== expectedEnabled) {
        setFeedback(action === 'disable' ? 'disableError' : 'error')
        return
      }
      lastHours.current = next.quietHours ?? defaultHours
      setDraft(preferences(next))
      if (action === 'save') setFeedback('saved')
      if (action === 'disable') setFeedback('disabled')
    } catch {
      if (request.current !== id) return
      // Android can reject the permission request before a binding is created.
      // Refresh only the effective state, never the user's unfinished choices.
      if (action === 'enable' || action === 'save') {
        try {
          const current = await push.read()
          if (request.current === id) setSaved(current)
        } catch { /* keep the previous state */ }
      }
      if (request.current === id && action !== 'read') setFeedback(action === 'disable' ? 'disableError' : 'error')
    } finally {
      if (request.current === id) { setPending(null); onBusy(false) }
    }
  }

  useLayoutEffect(() => {
    setSaved(undefined)
    setDraft(undefined)
    void run('read', true)
    return () => { ++request.current; onBusy(false) }
  }, [push])

  useLayoutEffect(() => {
    // Disabling or removing the focused action must not strand keyboard users
    // outside ContextSheet, where Escape and focus containment are handled.
    if (document.activeElement === document.body) panel.current?.focus({ preventScroll: true })
    if (!pending && feedback) {
      panel.current?.querySelector('[role="alert"], [role="status"]')?.scrollIntoView({ block: 'nearest' })
    }
  }, [pending, feedback])

  const denied = saved?.permission === 'denied'
  const needsPermission = saved?.enabled && saved.permission === 'prompt'
  const canEdit = saved?.enabled && !needsPermission
  const retry = !saved || !saved.available || denied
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
    setDraft(next)
    setFeedback(undefined)
  }

  return <div ref={panel} tabIndex={-1} className="me-push me-preferences" aria-busy={!!pending}>
    <p>{zh
      ? '数字人的私聊有未读消息时才提醒你。锁屏不显示正文。开启后，Google Firebase 会收到设备推送标识和随机编号。你可以随时在这里关闭通知。'
      : 'Only unread private chats with your characters trigger alerts. Message text stays off your lock screen. If you opt in, Google Firebase receives a device push token and random IDs. Turn alerts off here anytime.'}</p>
    {(saved?.enabled || (!saved && pending !== 'read')) && <div className="me-push-state">
      <strong>{needsPermission || denied ? zh ? '等待系统授权' : 'Permission required'
        : saved?.enabled ? zh ? '已在西界开启' : 'On in Elynear' : zh ? '此设备' : 'This device'}</strong>
      <button type="button" className="me-secondary" disabled={!!pending} onClick={() => run('disable')}>
        {pending === 'disable' ? zh ? '正在关闭…' : 'Turning off…' : zh ? '关闭通知' : 'Turn off'}
      </button>
    </div>}
    {feedback === 'disableError' && <p role="alert">{zh ? '还不能确认通知已关闭，请重试。' : 'Couldn’t confirm that alerts are off. Try again.'}</p>}
    {pending === 'read' ? <p role="status">{zh ? '正在读取通知设置…' : 'Checking notification settings…'}</p>
      : retry && <div className="me-push-state">
        <p role="status">{denied
          ? zh ? '请在 Android 设置里允许西界发送通知，再回来重试。' : 'Allow notifications for Elynear in Android settings, then try again.'
          : zh ? '通知服务暂不可用。' : 'Notifications are temporarily unavailable.'}</p>
        <button type="button" className="me-secondary" disabled={!!pending} onClick={() => run('read')}>{zh ? '重试' : 'Retry'}</button>
      </div>}
    {saved && draft && <>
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
        {(!saved.enabled || !retry || changed) && <button type="button" className="me-primary btn-dark"
          disabled={!!pending || !!invalid || retry || (canEdit && !changed)} onClick={() => run(canEdit ? 'save' : 'enable')}>
          {pending === 'enable' ? zh ? '正在开启…' : 'Turning on…' : pending === 'save' ? zh ? '正在保存…' : 'Saving…'
            : needsPermission ? zh ? '允许系统通知' : 'Allow notifications'
            : saved.enabled ? zh ? '保存更改' : 'Save changes' : zh ? '开启消息通知' : 'Turn on notifications'}
        </button>}
      </div>
    </>}
  </div>
}
