import { useEffect, useRef, useState } from 'react'
import { isZh, useI18n } from './i18n'
import type { Memory } from './model'
import { MemoryCandidateError, type MemoryCandidateBinding, type MemoryService, type MemorySource } from './serviceMemories'
import { Sheet } from './ui'
import { useFeatureRequest } from './auth/FeatureConsent'
import { useBrowserBackStep } from './mobile/back'

export type MemoryConfirmation = MemoryCandidateBinding | { kind: 'manual'; intentId: string }
type MemoryPreparation = { service: MemoryService; personId: string; source: MemorySource }
type Version = { text: Memory; selection?: MemoryConfirmation; invalid?: boolean }
export function MemorySheet({ title, note, draft, editing: startEditing, originalBodyReadOnly = false, preparation, onConfirm, onClose, onDraftChange }: {
  onDraftChange?: (value?: Memory) => void
  title: string; note?: string; draft: Memory; editing?: boolean; originalBodyReadOnly?: boolean; preparation?: MemoryPreparation
  onConfirm: (m: Memory, selection?: MemoryConfirmation) => void | boolean | Promise<void | boolean>; onClose: () => void
}) {
  const { t, lang } = useI18n(), zh = isZh(lang)
  useBrowserBackStep(!startEditing)
  // Each choice owns its edits and its binding, including retries after an expired suggestion.
  const [original, setOriginal] = useState<Version>({ text: draft })
  const [suggestion, setSuggestion] = useState<(Version & { from: MemoryPreparation })>()
  const [showSuggestion, setShowSuggestion] = useState(false)
  const offered = suggestion && preparation && suggestion.from.service === preparation.service &&
    suggestion.from.personId === preparation.personId &&
    suggestion.from.source.sourceMessageId === preparation.source.sourceMessageId &&
    suggestion.from.source.sourceMessageVersion === preparation.source.sourceMessageVersion ? suggestion : undefined
  const selected = showSuggestion && offered ? offered : original
  const m = onDraftChange ? draft : selected.text
  const candidateInvalid = !!selected.invalid
  const update = (patch: Partial<Version>) => {
    if (selected === original) setOriginal(previous => ({ ...previous, ...patch }))
    else setSuggestion(previous => previous && previous.from === offered?.from ? { ...previous, ...patch } : previous)
  }
  const [editing, setEditing] = useState(!!startEditing)
  const [saving, setSaving] = useState(false)
  const requestFeature = useFeatureRequest(preparation && [preparation.personId, preparation.source.sourceMessageId, preparation.source.sourceMessageVersion].join('.'))
  const [preparing, setPreparing] = useState(false)
  const revision = useRef(0), mounted = useRef(true)
  const interacted = useRef(!!startEditing), savingNow = useRef(false)
  const preparationNow = useRef(preparation); preparationNow.current = preparation
  const preparingRequest = useRef<AbortController | null>(null)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => {
    setShowSuggestion(false)
    setSuggestion(undefined)
    setPreparing(false)
    return () => { preparingRequest.current?.abort(); preparingRequest.current = null }
  }, [preparation?.service, preparation?.personId, preparation?.source.sourceMessageId, preparation?.source.sourceMessageVersion])
  async function prepare() {
    if (!preparation || preparingRequest.current || savingNow.current || interacted.current || revision.current !== 0) return
    const controller = new AbortController()
    preparingRequest.current = controller
    setPreparing(true)
    const live = () => mounted.current && !controller.signal.aborted
      && preparationNow.current?.service === preparation.service && preparationNow.current?.personId === preparation.personId
      && preparationNow.current?.source.sourceMessageId === preparation.source.sourceMessageId
      && preparationNow.current?.source.sourceMessageVersion === preparation.source.sourceMessageVersion
    try {
      if (!await requestFeature('memories') || !live() || savingNow.current || interacted.current) return
      const candidate = await preparation.service.prepareCandidate(preparation.personId, preparation.source, controller.signal)
      if (!live() || !candidate || interacted.current || savingNow.current || revision.current !== 0) return
      setSuggestion({ from: preparation, text: { ...draft, title: candidate.title!, body: candidate.body! },
        selection: { candidateId: candidate.id, candidateVersion: candidate.version } })
    } catch {
      if (live()) preparation.service.report(zh ? '暂时没能整理，仍可修改并珍藏原文。' : 'The suggestion is unavailable. You can still edit and keep the original text.')
    } finally {
      if (live()) setPreparing(false)
      if (preparingRequest.current === controller) preparingRequest.current = null
    }
  }
  const freezeSuggestion = () => {
    interacted.current = true
    preparingRequest.current?.abort()
    setPreparing(false)
  }
  const change = (next: Memory) => {
    freezeSuggestion(); revision.current++
    if (onDraftChange) onDraftChange(next.title || next.body ? next : undefined)
    else update({ text: next })
  }
  const confirm = async (manual = false) => {
    if (savingNow.current) return
    freezeSuggestion()
    let selection = selected.selection
    if (manual) {
      selection = { kind: 'manual', intentId: crypto.randomUUID() }
      update({ selection, invalid: false })
      preparation?.service.report(zh ? '按当前文字手动珍藏。' : 'Keeping your current text as a handwritten memory.')
    }
    const sentRevision = revision.current
    savingNow.current = true
    setSaving(true)
    try {
      const result = await onConfirm({ ...m, title: m.title.trim() || Array.from(m.body.trim()).slice(0, 10).join('') }, selection)
      if (mounted.current && result === true && revision.current === sentRevision) onClose()
    } catch (error) {
      if (mounted.current && error instanceof MemoryCandidateError) update({ invalid: true })
      else if (mounted.current) preparation?.service.report(zh ? '还没能确认是否保存成功，内容已保留，请重试。' : 'We could not confirm whether it was saved. Your input is kept; please retry.')
    } finally { savingNow.current = false; if (mounted.current) setSaving(false) }
  }
  const canSave = Boolean(m.title.trim() || m.body.trim())
  return (
    <Sheet onClose={onClose} title={title}
      footer={<div className="flex flex-wrap items-center gap-2">
        <button disabled={saving} onClick={() => { onDraftChange?.(); onClose() }} className="min-h-11 rounded-full px-3.5 py-2.5 text-[15px] text-ink-soft">{t('mem.discard')}</button>
        {!startEditing && <button onClick={() => { freezeSuggestion(); setEditing((v) => !v) }} className="min-h-11 rounded-full ring-1 ring-line px-3.5 py-2.5 text-[15px] text-ink-soft">{editing ? t('mem.editDone') : t('mem.edit')}</button>}
        {candidateInvalid && <button disabled={!canSave || saving} onClick={() => { void confirm(true) }} className="min-h-11 rounded-full ring-1 ring-line px-3.5 py-2.5 text-[15px] text-ink-soft disabled:opacity-50">{zh ? '按手写保存' : 'Keep as handwritten'}</button>}
        <button disabled={!canSave || saving || candidateInvalid} aria-busy={saving} onClick={() => { void confirm() }} className="min-h-11 grow rounded-full btn-dark px-3.5 py-2.5 text-[16px] font-semibold active:scale-[0.98] transition-transform disabled:opacity-50">{t(originalBodyReadOnly ? 'common.save' : 'mem.confirm')}</button>
      </div>}>
      {preparation && <div role="group" aria-label={zh ? '选择珍藏内容' : 'Choose what to keep'}
        className="mb-3 flex items-center gap-2 border-b border-line max-[360px]:mb-2">
        {([false, true] as const).map(isSuggestion => {
          const active = isSuggestion === (selected !== original)
          if (isSuggestion && !offered) return preparing
            ? <span key="pending" role="status" className="px-2 text-[13px] text-ink-soft">{zh ? '正在整理…' : 'Preparing…'}</span>
            : editing || interacted.current ? null : <button key="prepare" type="button" disabled={saving}
              className="min-h-11 px-2 text-[14px] text-sky-deep" onClick={() => void prepare()}>
              {zh ? '请 AI 整理' : 'Ask AI for a draft'}
            </button>
          return <button key={String(isSuggestion)} type="button" aria-pressed={active} disabled={saving}
            onClick={() => {
              if (savingNow.current || active) return
              setEditing(false)
              setShowSuggestion(isSuggestion)
              revision.current++
            }} className={`min-h-11 border-b-2 px-2 text-[14px] focus-visible:outline-2 focus-visible:outline-sky-deep ${active ? 'border-sky-deep font-semibold text-ink' : 'border-transparent text-ink-soft'}`}>
            {isSuggestion ? (zh ? 'AI 整理稿' : 'AI draft') : (zh ? '这句 AI 回复' : 'AI reply')}
          </button>
        })}
      </div>}
      <div className="rounded-2xl glass-light p-4 max-[360px]:px-3 max-[360px]:py-2.5 [overflow-wrap:anywhere]">
        {editing ? (
          <>
            <input autoFocus value={m.title} onFocus={freezeSuggestion} onChange={(e) => change({ ...m, title: e.target.value })} aria-label={t('keep.t.ph')} placeholder={t('keep.t.ph')} className="w-full bg-transparent font-serif text-[20px] text-ink border-b border-line pb-2 placeholder:text-muted focus-visible:outline-2 focus-visible:outline-sky-deep" />
            {originalBodyReadOnly
              ? <p className="mt-3 whitespace-pre-wrap break-words text-[15.5px] leading-relaxed text-ink-soft">{m.source?.kind === 'message' ? m.source.originalBody ?? m.body : m.body}</p>
              : <textarea value={m.body} onFocus={freezeSuggestion} onChange={(e) => change({ ...m, body: e.target.value })} rows={4} aria-label={t('keep.b.ph')} placeholder={t('keep.b.ph')} className="mt-3 w-full resize-none bg-transparent text-[15.5px] leading-relaxed text-ink placeholder:text-muted focus-visible:outline-2 focus-visible:outline-sky-deep" />}
          </>
        ) : (<>
          <h3 className="font-serif text-[21px] leading-snug text-ink">{m.title}</h3>
          <p className={`mt-2 max-[360px]:mt-1 whitespace-pre-wrap text-[15.5px] leading-relaxed text-ink-soft ${m.body.length < 80 ? 'text-balance' : 'text-pretty'}`}>{m.body}</p>
        </>)}
      </div>
      {preparation ? <p className="mt-3 text-[13px] leading-relaxed text-ink-soft">
        {zh ? '只珍藏当前这份文字。经你允许，之后的对话可以参考它。'
          : 'Only this version is kept. AI can use it with your permission.'}
      </p> : note && <p className="mt-3 text-[12.5px] text-muted">{note}</p>}
    </Sheet>
  )
}
