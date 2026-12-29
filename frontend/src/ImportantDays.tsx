import { useContext, useState } from 'react'
import { useI18n, isZh } from './i18n'
import type { Person } from './model'
import { I, NightCtx, Switch, useStatusTone } from './ui'
import { useDateDraft } from './sessionDrafts'
import { ContextSheet } from './mobile/ContextSheet'
import { KeepsakeSheet } from './KeepsakeSheet'
import { useBrowserBackStep } from './mobile/back'
import { worldPreview } from './worlds'
import { padDate, personKey, validMonthDay, type CustomDay, type DateOwner, type Occasion } from './importantDates'
import type { CalendarState } from './useImportantDays'
import './important-days.css'

export function dayName(day: Occasion, zh: boolean) {
  if (day.custom) return day.custom.label
  if (day.kind === 'birthday') return zh ? '生日' : 'Birthday'
  return zh ? '相见 ' + day.years + ' 周年' : day.years === 1 ? 'One year together' : day.years + ' years together'
}
function dateText(day: Occasion, zh: boolean) {
  const [month, date] = day.monthDay.split('-').map(Number)
  return zh ? month + ' 月 ' + date + ' 日' : new Date(2000, month - 1, date).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}
function countdown(n: number, zh: boolean) {
  if (n === 0) return zh ? '今天' : 'Today'
  if (n === 1) return zh ? '明天' : 'Tomorrow'
  return zh ? n + ' 天后' : 'In ' + n + ' days'
}

type PageProps = {
  sessionId?: string
  owner: DateOwner; people: Person[]; state: CalendarState; status: 'ready'|'loading'|'error'
  onBack: () => void; onSeek: () => void; onRetry: () => void; onTime: (id: number) => void
  onLetter: (id: number) => void; onVisit: (person: Person) => void
}

export function ImportantDays({ owner, sessionId, people, state, status, onBack, onRetry, onSeek, onTime, onLetter, onVisit }: PageProps) {
  const { lang, t } = useI18n()
  const zh = isZh(lang), night = useContext(NightCtx)
  const { items, settings, save } = state
  const [editing, setEditing] = useState<CustomDay | 'new'>()
  const [sync, setSync] = useState(false)
  const canSync = import.meta.env.VITE_XIJIE_KEEPSAKE_SYNC_ENABLED === 'true' && status === 'ready' && state.complete && owner.accountId && sessionId
  const [selected, setSelected] = useState<string>()
  const [error, setError] = useState(false)
  const [result, setResult] = useState('')
  const chosen = items.find(day => day.id === selected) ?? items[0]
  const ready = status === 'ready'
  const create = zh ? '添加日子' : 'Add a date'
  const title = zh ? '重要日子' : 'Important dates'
  const candidates = people.filter(person => !!personKey(person, owner))
  useStatusTone(night ? 'light' : 'dark')
  useBrowserBackStep(true)
  function update(value: CustomDay, remove: boolean) {
    if (!ready || !settings || !candidates.some(p => personKey(p, owner) === value.person)) return false
    const current = settings.custom.find(item => item.id === value.id)
    if (editing === 'new' && current) return false
    if (editing !== 'new' && (!current || current.person !== editing?.person || current.label !== editing.label || current.monthDay !== editing.monthDay)) return false
    const others = settings.custom.filter(item => item.id !== value.id)
    if (!save({ ...settings, custom: remove ? others : [...others, value] })) return false
    setSelected(remove ? undefined : 'c' + value.id)
    setEditing(undefined)
    setError(false)
    setResult(remove ? (zh ? '已移除这个日子。' : 'Date removed.') : (zh ? '已存到这台设备。' : 'Saved to this device.'))
    return true
  }

  return <section className="important-days" aria-label={title}>
    <div className="dates-scroll scroll-quiet" inert={!!editing || !!canSync && sync}>
      <header className="dates-header">
        <button type="button" onClick={onBack} aria-label={t('common.back')}><I.Back /></button>
        <h1>{title}</h1>
        {ready && settings && candidates.length > 0 && <button type="button" onClick={() => { setResult(''); setEditing('new') }}
          aria-label={create}><I.Plus /><span>{zh ? '添加' : 'Add'}</span></button>}
      </header>
      {!ready ? <p role="status" className="dates-empty">{status === 'error' ? <>
        {zh ? '暂时无法读取这些日子。' : 'Dates are unavailable.'}
        <button type="button" onClick={onRetry}>{zh ? '重试' : 'Try again'}</button></> : (zh ? '正在读取…' : 'Loading…')}</p>
      : !people.length ? <div className="dates-empty"><I.Calendar />
        <h2>{zh ? '从相见的那天开始' : 'From the day you meet'}</h2>
        <p>{zh ? '找到 TA 后，生日和相见纪念日会留在这里。' : 'Birthdays and anniversaries will appear here once you find someone.'}</p>
        <button type="button" onClick={onSeek}>{t('home.menu.seek')}</button></div>
      : <>
        {chosen && <article className="dates-cover">
          <img alt="" src={worldPreview(chosen.person.world, night)} />
          <div>
            <p>{dateText(chosen, zh)}　·　{countdown(chosen.remaining, zh)}</p>
            <h2>{chosen.person.name} · {dayName(chosen, zh)}</h2>
            <div className="dates-actions">
              <button onClick={() => onLetter(chosen.person.id)}><I.Mail />{zh ? '写封信' : 'Write a letter'}</button>
              <button onClick={() => onVisit(chosen.person)}><I.Atlas />{zh ? '去坐坐' : 'Visit'}</button>
            </div>
          </div>
        </article>}
        {chosen && <div className="dates-detail">
          {chosen.custom ? <button onClick={() => { setResult(''); setEditing(chosen.custom) }}>
            {zh ? '编辑本机日子' : 'Edit local date'}<I.Chevron /></button>
          : <button onClick={() => onTime(chosen.person.id)}>{zh ? '时光与纪念日提醒' : 'Dates & reminders'}<I.Chevron /></button>}
        </div>}
        {result && <p className="dates-caption" role="status">{result}</p>}
        <h3>{zh ? '按日期排列' : 'Upcoming dates'}</h3>
        {items.map(day => <button type="button" key={day.id} className="date-row" aria-pressed={chosen?.id === day.id}
          onClick={event => {
            setResult(''); setSelected(day.id)
            const surface = event.currentTarget.closest('.dates-scroll')
            if (surface) surface.scrollTop = 0
          }}>
          <span>{dateText(day, zh)}</span>
          <span><b>{day.person.name}</b><small>{dayName(day, zh)}{day.custom && (zh ? ' · 本机' : ' · Local')}</small></span>
          <span>{countdown(day.remaining, zh)}</span>
        </button>)}
        {!items.length && <p className="dates-caption">{zh ? '还没有日期。添加一个你想记住的日子吧。' : 'Add a day you want to remember.'}</p>}
        {settings && <div className="dates-preference">
          <Switch on={settings.showToday} onToggle={() => setError(!save({ ...settings, showToday: !settings.showToday }))}
            label={zh ? '当天在相见页提示' : `Show in ${t('nav.meet')} that day`}
            desc={zh ? '仅在这台设备显示，不发送通知。' : 'On this device only. No notifications.'} />
        </div>}
        {(!settings || error) && <p className="dates-caption" role="alert">{zh ? '暂时无法保存到这台设备，请检查存储设置。' : 'Cannot save on this device. Check your storage settings.'}</p>}
        <p className="dates-caption">{zh ? '按设备所在时区排列。相见周年从在西界相认的那天算起。2 月 29 日只在闰年出现。' : 'Dates use device time. Anniversaries start on the day you met in Elynear. February 29 only appears in leap years.'}</p>
      </>}
      {canSync && <div className="dates-sync"><button type="button" onClick={() => setSync(true)}>
        {zh ? '在设备间传递日子和书签' : 'Transfer dates and bookmarks'}<I.Chevron /></button></div>}
    </div>
    {canSync && sync && owner.accountId && sessionId && <KeepsakeSheet key={sessionId} accountId={owner.accountId}
      sessionId={sessionId} active={new Set(candidates.map(p => p.serverId!))} onClose={() => setSync(false)} />}
    {editing && <DayEditor key={JSON.stringify([owner.accountId, owner.previewSession, sessionId, editing === 'new' ? editing : editing.id])} owner={owner} people={candidates} initial={editing} onClose={() => setEditing(undefined)} update={update} />}
  </section>
}

function DayEditor({ owner, people, initial, update, onClose }: {
  owner: DateOwner; people: Person[]; initial: CustomDay | 'new'
  update: (value: CustomDay, remove: boolean) => boolean; onClose: () => void
}) {
  const { lang, t } = useI18n()
  const zh = isZh(lang)
  const paused = useDateDraft(initial === 'new' ? initial : initial.id)
  const [base] = useState<CustomDay>(() => {
    if (paused.value) return paused.value.base
    if (initial !== 'new') return initial
    const today = new Date()
    return { id: crypto.randomUUID(), person: people.length === 1 ? personKey(people[0], owner)! : '',
      label: '', monthDay: padDate(today.getMonth() + 1) + '-' + padDate(today.getDate()) }
  })
  const [item, setItem] = useState<CustomDay>(paused.value?.item ?? base)
  const [month, date] = item.monthDay.split('-')
  const [confirm, setConfirm] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const [error, setError] = useState(false)
  const changed = (value: CustomDay) => base.person !== value.person || base.label !== value.label || base.monthDay !== value.monthDay
  const conflict = initial !== 'new' && changed(initial)
  const close = () => {
    if (confirm) setConfirm(false)
    else if (leaving) setLeaving(false)
    else if (changed(item)) setLeaving(true)
    else { paused.complete(); onClose() }
  }
  const title = initial === 'new' ? (zh ? '添加日子' : 'Add a date') : (zh ? '编辑日子' : 'Edit date')
  const valid = validMonthDay(item.monthDay)
  const ok = !conflict && valid && item.label.trim() && people.some(p => personKey(p, owner) === item.person)
  const save = (remove = false) => {
    if (conflict || !update(remove && initial !== 'new' ? initial : { ...item, label: item.label.trim() }, remove)) setError(true)
    else paused.complete()
  }
  useBrowserBackStep(true)
  return <ContextSheet label={title} className="day-editor" onClose={close}>
    <header className="dates-header"><h2>{title}</h2><button type="button" data-context-close onClick={close}
      aria-label={t(confirm || leaving ? 'common.back' : 'common.close')}>{confirm || leaving ? <I.Back /> : <I.X />}</button></header>
    <div className="day-fields">
      {leaving ? <>
        <p role="status">{zh ? '改动还没保存。暂存后再打开这里可以继续，退出账号或重启应用后清除。' : 'Unsaved changes. Keep them here until you sign out or restart the app.'}</p>
        <button type="button" autoFocus className="btn-dark rounded-full" onClick={() => setLeaving(false)}>{zh ? '继续编辑' : 'Keep editing'}</button>
        <button type="button" onClick={() => { paused.change({ base, item }); onClose() }}>{zh ? '仅本次暂存' : 'Keep for this session'}</button>
        <button type="button" className="text-coral" onClick={() => { paused.complete(); onClose() }}>{zh ? '放弃改动' : 'Discard changes'}</button>
      </> : confirm && initial !== 'new' ? <>
        <p>{zh ? '从这台设备移除「' + initial.label + '」？' : 'Remove “' + initial.label + '” from this device?'}</p>
        <button type="button" onClick={() => save(true)} className="text-coral">{zh ? '确认移除' : 'Remove date'}</button>
        <button type="button" onClick={() => setConfirm(false)}>{zh ? '取消' : 'Cancel'}</button>
      </> : <>
        {conflict ? <p role="alert">{zh ? '原来的日子已更新。请先核对，放弃本次改动后重新打开可查看新内容。' : 'This date has changed. Discard these edits and reopen to see the updated date.'}</p>
          : paused.value && <p role="status">{zh ? '已恢复本次暂存的内容，尚未保存。' : 'Session draft restored. Not saved yet.'}</p>}
        <label>{zh ? '和谁' : 'Person'}<select value={item.person} onChange={e => setItem({ ...item, person: e.target.value })}>
          <option value="" disabled>{zh ? '选择一个人' : 'Choose someone'}</option>
          {people.map(person => <option key={person.id} value={personKey(person, owner)}>{person.name} · {person.relation}</option>)}
        </select></label>
        <label>{zh ? '日子名称' : 'Name of the day'}<input maxLength={32} placeholder={zh ? '比如，第一次一起看海' : 'Our first trip to the sea'}
          value={item.label} onChange={e => setItem({ ...item, label: e.target.value })} /></label>
        <div className="grid grid-cols-2 gap-3">
          <label>{zh ? '月' : 'Month'}<select value={month} onChange={e => setItem({ ...item, monthDay: e.target.value + '-' + date })}>
            {Array.from({ length: 12 }, (_, i) => <option key={i} value={padDate(i + 1)}>{i + 1}</option>)}
          </select></label>
          <label>{zh ? '日' : 'Day'}<select value={date} onChange={e => setItem({ ...item, monthDay: month + '-' + e.target.value })}>
            {Array.from({ length: 31 }, (_, i) => <option key={i} value={padDate(i + 1)}>{i + 1}</option>)}
          </select></label>
        </div>
        {!valid && <p role="alert">{zh ? '这个月没有这一天，请重新选择。' : 'Select a valid day for this month.'}</p>}
        <p>{zh ? '每年显示，只保存在这台设备。删除人物时一并移除。' : 'Repeats annually on this device. Removed when you delete this person.'}</p>
        <button type="button" className="btn-dark rounded-full disabled:opacity-50" disabled={!ok} onClick={() => save()}>{zh ? '保存到本机' : 'Save on this device'}</button>
        {initial !== 'new' && !conflict && <button type="button" className="text-coral" onClick={() => setConfirm(true)}>{zh ? '移除这个日子' : 'Remove this date'}</button>}
      </>}
      {error && <p role="alert">{zh ? '改动未保存。请检查存储设置或重新打开。' : 'Changes were not saved. Check storage or reopen the date.'}</p>}
    </div>
  </ContextSheet>
}
