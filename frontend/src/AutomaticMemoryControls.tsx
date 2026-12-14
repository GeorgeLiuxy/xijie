import { useEffect, useRef, useState } from 'react'
import { fmtDate, isZh, useI18n } from './i18n'
import { MemoryError, type AutomaticMemory, type AutomaticMemoryCorrection, type AutomaticMemoryPage, type MemoryService } from './serviceMemories'

type Props = { personId: string; service: MemoryService }
type Edit = { memory: AutomaticMemory; correction: AutomaticMemoryCorrection }
const emptyPage: AutomaticMemoryPage = { access: 'off', items: [], nextCursor: null }
const controlClass = 'min-h-11 rounded-full px-3 text-[13px] text-sky-deep disabled:opacity-50'

export function AutomaticMemoryControls(props: Props) {
  return <AutomaticMemorySection key={props.personId} {...props} />
}

function AutomaticMemorySection({ personId, service }: Props) {
  const { lang } = useI18n()
  const zh = isZh(lang)
  const [open, setOpen] = useState(false)
  const [showStopped, setShowStopped] = useState(false)
  const [loaded, setLoaded] = useState<{ service: MemoryService; page: AutomaticMemoryPage }>()
  const page = loaded?.service === service ? loaded.page : emptyPage
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [notice, setNotice] = useState('')
  const [edit, setEdit] = useState<Edit>()
  const [stopping, setStopping] = useState<{ id: string; erase: boolean }>()
  const [busy, setBusy] = useState(false)
  const [refreshRequired, setRefreshRequired] = useState(false)
  const active = useRef<AbortController | undefined>(undefined)
  const pending = useRef<{ intent: string; key: string } | undefined>(undefined)

  const problem = (error: unknown) => error instanceof MemoryError && [409, 412].includes(error.status)
    ? zh ? '这条记忆已变化，请刷新后重新查看。' : 'This memory changed. Refresh and review it again.'
    : zh ? '暂时没能完成，请稍后重试。' : 'This could not be completed. Try again shortly.'
  const clearAction = () => {
    pending.current = undefined
    setEdit(undefined)
    setStopping(undefined)
  }
  const lostAccess = (error: unknown) => {
    if (!(error instanceof MemoryError) || error.status !== 403 || error.code !== 'AI_PERMISSION_REQUIRED') return false
    clearAction()
    setLoaded(undefined)
    setNotice('')
    setRefreshRequired(false)
    setStatus('ready')
    return true
  }
  const load = (cursor: string | null = null, confirmation = '') => {
    active.current?.abort()
    const controller = new AbortController()
    active.current = controller
    setStatus('loading')
    setNotice(confirmation)
    setRefreshRequired(false)
    if (!cursor) setLoaded(undefined)
    void service.listAutomatic(personId, cursor, controller.signal, showStopped).then(result => {
      if (controller.signal.aborted) return
      setLoaded(previous => {
        const items = cursor && previous?.service === service ? previous.page.items : []
        return { service, page: { ...result, items: [...items, ...result.items.filter(item => !items.some(old => old.id === item.id))] } }
      })
      setStatus('ready')
    }, error => {
      if (controller.signal.aborted || lostAccess(error)) return
      if (error instanceof MemoryError && [401, 403, 404].includes(error.status)) setLoaded(undefined)
      setNotice(problem(error))
      setStatus('error')
    })
  }
  useEffect(() => {
    active.current?.abort()
    clearAction()
    setBusy(false)
    if (!open) return
    load()
    const permissionChanged = () => {
      clearAction()
      setBusy(false)
      load()
    }
    window.addEventListener('xijie:consents-changed', permissionChanged)
    return () => {
      active.current?.abort()
      window.removeEventListener('xijie:consents-changed', permissionChanged)
    }
  }, [open, personId, service, showStopped]) // Scope changes replace data, including in-flight reads and writes.

  const control = async (memory: AutomaticMemory, correction?: AutomaticMemoryCorrection, erase = false) => {
    if (busy || status !== 'ready' || refreshRequired) return
    const intent = JSON.stringify([memory.id, memory.version, correction ?? null, erase])
    if (pending.current?.intent !== intent) pending.current = { intent, key: crypto.randomUUID() }
    const controller = new AbortController()
    active.current?.abort()
    active.current = controller
    setBusy(true)
    setNotice('')
    try {
      await service.controlAutomatic(memory, pending.current.key, correction, controller.signal, erase)
      if (controller.signal.aborted) return
      clearAction()
      setBusy(false)
      load(null, erase ? (zh ? '自动记忆已删除，原文保留。' : 'Memory deleted. The original is unchanged.')
        : correction ? (zh ? '这条记忆已更正。' : 'This memory was corrected.') : (zh ? '这条记忆已停用。' : 'This memory was turned off.'))
    } catch (error) {
      if (!controller.signal.aborted && !lostAccess(error)) {
        if (error instanceof MemoryError && [401, 403, 404].includes(error.status)) {
          clearAction()
          setLoaded(undefined)
          setStatus('error')
        } else if (error instanceof MemoryError && [409, 412].includes(error.status)) setRefreshRequired(true)
        setNotice(problem(error))
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  const values = edit ? { title: edit.correction.title.trim(), body: edit.correction.body.trim() } : undefined
  const canSave = !!values?.title && !!values?.body && [...values.title].length <= 120 && [...values.body].length <= 600
  return <section className="rounded-2xl border border-line">
    <button type="button" aria-expanded={open} onClick={() => { setLoaded(undefined); setStatus('loading'); setNotice(''); setShowStopped(false); setOpen(!open) }} className="flex w-full min-h-12 items-center justify-between gap-3 rounded-2xl px-4 text-left text-[14px] text-ink">
      <span>{zh ? '自动记忆' : 'Automatic memories'}</span>
      <span className="text-[12px] text-ink-soft">{open ? (zh ? '收起' : 'Collapse') : (zh ? '查看与更正' : 'Review and edit')}</span>
    </button>
    {open && <div className="border-t border-line px-4 py-3">
      {status === 'ready' && page.access !== 'review' && <div className="space-y-2 text-[13px] leading-relaxed text-ink-soft">
        <p>{page.access === 'chat'
          ? zh ? '你只允许了文字私聊。TA 回复时可以参考这次授权期间你对 TA 说过的相关原话。这些话不会另存为自动记忆。'
            : 'You’ve allowed private text chat only. Replies can draw on relevant messages you’ve sent to this character since you gave permission. Those messages aren’t saved as automatic memories.'
          : zh ? '当前未授权查看自动记忆。' : 'Your current permissions don’t include automatic memories.'}</p>
        {page.access === 'chat' && <p>{zh ? '要删除原话，请在聊天里轻点那条消息，选择「删除」。' : 'To remove an original message, tap it in the chat and choose Delete.'}</p>}
        <p>{zh ? '可在「我 → 隐私与 AI 说明 → AI 对话与记忆」查看或调整授权。' : 'Review your choices in Me → Privacy & AI → AI conversations and memory.'}</p>
      </div>}
      {page.access === 'review' && <>
        <p className="text-[12px] leading-relaxed text-ink-soft">{showStopped
          ? zh ? '这些记忆已停用，不会用于回复。你仍可查看或删除它们。' : 'These memories are no longer used in replies. You can review or delete them.'
          : zh ? '这些记忆来自人物资料和聊天。更正、停用或删除记忆，都不会改动原文。' : 'These memories come from profiles and chats. Editing, turning off or deleting a memory leaves the original unchanged.'}</p>
        {!edit && !stopping && <button type="button" disabled={busy || status === 'loading'} className="min-h-11 text-left text-[13px] text-sky-deep" onClick={() => {
          setLoaded(undefined); setNotice(''); setStatus('loading'); setShowStopped(!showStopped)
        }}>{showStopped ? zh ? '返回使用中的记忆' : 'Back to active memories' : zh ? '查看已停用的记忆' : 'View inactive memories'}</button>}
      </>}
      {notice && <p role="status" className="mt-2 text-[13px] text-ink">{notice}</p>}
      {status === 'loading' && <p role="status" className="mt-3 text-[13px] text-ink-soft">{zh ? '正在打开…' : 'Opening…'}</p>}
      {(status === 'error' || refreshRequired) && <button type="button" onClick={() => { clearAction(); load() }} className={controlClass}>{zh ? '刷新列表' : 'Reload list'}</button>}
      {status === 'ready' && page.access === 'review' && !page.items.length && <p className="mt-3 text-[13px] text-ink-soft">{zh ? '这里还没有可查看的自动记忆。' : 'There are no automatic memories to review yet.'}</p>}
      <div className="divide-y divide-line">
        {page.items.map(memory => <article key={memory.id} className="py-3">
          <h3 className="font-serif text-[16px] text-ink [overflow-wrap:anywhere]">{memory.topic}</h3>
          {memory.userCorrected && <p className="text-[11px] text-ink-soft">{zh ? '你已更正' : 'Corrected by you'}</p>}
          <p className="mt-1 whitespace-pre-wrap text-[14px] leading-relaxed text-ink [overflow-wrap:anywhere]">{memory.body}</p>
          <details className="mt-2 text-[12px] text-ink-soft">
            <summary className="cursor-pointer py-2">{zh ? '查看来源' : 'View source'}</summary>
            <p>{memory.source.kind === 'profile' ? (zh ? '人物资料' : 'Profile details') : (zh ? '聊天原文' : 'Original chat')} · {fmtDate(lang, new Date(memory.source.createdAt))}</p>
            <blockquote className="mt-1 whitespace-pre-wrap border-l border-line pl-2 [overflow-wrap:anywhere]">{memory.source.excerpt}</blockquote>
          </details>
          {edit?.memory.id === memory.id && <form onSubmit={event => { event.preventDefault(); if (canSave) void control(memory, values) }} className="mt-2 space-y-2">
            <label className="block text-[12px] text-ink-soft">{zh ? '标题' : 'Title'}
              <input aria-label={zh ? '标题' : 'Title'} value={edit.correction.title} disabled={busy} onChange={event => setEdit({ memory, correction: { ...edit.correction, title: event.target.value } })} className="mt-1 min-h-10 w-full rounded-xl border border-line bg-paper px-3 text-[14px] text-ink" />
            </label>
            <label className="block text-[12px] text-ink-soft">{zh ? '线索内容' : 'Memory text'}
              <textarea aria-label={zh ? '线索内容' : 'Memory text'} value={edit.correction.body} disabled={busy} onChange={event => setEdit({ memory, correction: { ...edit.correction, body: event.target.value } })} rows={3} className="mt-1 w-full rounded-xl border border-line bg-paper px-3 py-2 text-[14px] text-ink" />
            </label>
            <p className="text-[11px] text-ink-soft">{zh ? '标题最多 120 字，内容最多 600 字。' : 'Up to 120 characters for the title and 600 for the text.'}</p>
            <button type="submit" disabled={busy || refreshRequired || !canSave} className={controlClass}>{zh ? '保存更正' : 'Save correction'}</button>
            <button type="button" disabled={busy} onClick={clearAction} className={controlClass}>{zh ? '取消' : 'Cancel'}</button>
          </form>}
          {stopping?.id === memory.id && <div className="mt-2">
            <p className="text-[12px] leading-relaxed text-ink-soft">{stopping.erase
              ? zh ? '这条自动记忆及其更正内容将永久删除。为减少重复记录，会保留去重标记。人物资料和聊天原文仍可按你的授权使用。'
                : 'This permanently removes the note and your corrections. A duplicate check is retained. Original messages and profile details can still be used with your permission.'
              : zh ? '停用后不会再引用这条记忆。你仍可在已停用列表中查看或删除它。人物资料和聊天原文仍按你的授权使用。'
                : 'This hides the note and stops it being used, but keeps the record. Original messages and profile details remain available under your permissions.'}</p>
            <button type="button" disabled={busy || refreshRequired} onClick={() => void control(memory, undefined, stopping.erase)} className={controlClass}>{stopping.erase
              ? zh ? '确认删除记忆' : 'Delete memory' : zh ? '确认停用' : 'Turn off this entry'}</button>
            <button type="button" disabled={busy} onClick={clearAction} className={controlClass}>{zh ? '取消' : 'Cancel'}</button>
          </div>}
          {!edit && !stopping && status === 'ready' && <div className="flex flex-wrap gap-1">
            {!memory.stopped && <button type="button" onClick={() => { setNotice(''); setEdit({ memory, correction: { title: memory.topic, body: memory.body } }) }} className={controlClass}>{zh ? '更正' : 'Correct'}</button>}
            {!memory.stopped && <button type="button" onClick={() => { setNotice(''); setStopping({ id: memory.id, erase: false }) }} className={controlClass}>{zh ? '停用' : 'Turn off'}</button>}
            <button type="button" onClick={() => { setNotice(''); setStopping({ id: memory.id, erase: true }) }} className={controlClass}>{zh ? '删除' : 'Delete'}</button>
          </div>}
        </article>)}
      </div>
      {status === 'ready' && page.nextCursor && !edit && !stopping && <button type="button" onClick={() => load(page.nextCursor)} className={controlClass}>{zh ? '查看更多' : 'Show more'}</button>}
    </div>}
  </section>
}
