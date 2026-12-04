import { useEffect, useRef, useState } from 'react'
import { isZh, useI18n } from './i18n'
import type { Memory } from './model'
import { MemoryCandidateError, type MemoryCandidateBinding, type MemoryService, type MemorySource } from './serviceMemories'
import { Sheet } from './ui'

export type MemoryConfirmation = MemoryCandidateBinding | { kind: 'manual'; intentId: string }
type MemoryPreparation = { service: MemoryService; personId: string; source: MemorySource }
export function MemorySheet({ title, note, draft, editing: startEditing, originalBodyReadOnly = false, preparation, onConfirm, onClose }: {
  title: string; note?: string; draft: Memory; editing?: boolean; originalBodyReadOnly?: boolean; preparation?: MemoryPreparation
  onConfirm: (m: Memory, selection?: MemoryConfirmation) => void | boolean | Promise<void | boolean>; onClose: () => void
}) {
  const { t, lang } = useI18n(), zh = isZh(lang)
  const [m, setM] = useState(draft)
  const [editing, setEditing] = useState(!!startEditing)
  const [saving, setSaving] = useState(false)
  const [preparing, setPreparing] = useState(!!preparation)
  const [candidateInvalid, setCandidateInvalid] = useState(false)
  const revision = useRef(0), mounted = useRef(true)
  const interacted = useRef(!!startEditing), savingNow = useRef(false)
  const selectedCandidate = useRef<MemoryConfirmation | undefined>(undefined)
  const preparationNow = useRef(preparation); preparationNow.current = preparation
  const preparingRequest = useRef<AbortController | null>(null)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => {
    if (!preparation) { setPreparing(false); return }
    const controller = new AbortController()
    preparingRequest.current = controller
    setPreparing(true)
    const live = () => mounted.current && !controller.signal.aborted
      && preparationNow.current?.service === preparation.service && preparationNow.current?.personId === preparation.personId
      && preparationNow.current?.source.sourceMessageId === preparation.source.sourceMessageId
      && preparationNow.current?.source.sourceMessageVersion === preparation.source.sourceMessageVersion
    void preparation.service.prepareCandidate(preparation.personId, preparation.source, controller.signal).then(candidate => {
      if (!live() || !candidate || interacted.current || savingNow.current || revision.current !== 0) return
      selectedCandidate.current = { candidateId: candidate.id, candidateVersion: candidate.version }
      setM({ ...draft, title: candidate.title!, body: candidate.body! })
    }).catch(() => {
      if (live()) preparation.service.report(zh ? '暂时没能整理，仍可修改并珍藏原文。' : 'The suggestion is unavailable. You can still edit and keep the original text.')
    }).finally(() => { if (live()) setPreparing(false) })
    return () => { controller.abort(); if (preparingRequest.current === controller) preparingRequest.current = null }
  }, [preparation?.service, preparation?.personId, preparation?.source.sourceMessageId, preparation?.source.sourceMessageVersion])
  const freezeSuggestion = () => {
    interacted.current = true
    preparingRequest.current?.abort()
    setPreparing(false)
  }
  const change = (next: Memory) => { freezeSuggestion(); revision.current++; setM(next) }
  const confirm = async (manual = false) => {
    if (savingNow.current) return
    freezeSuggestion()
    preparingRequest.current?.abort(); setPreparing(false)
    if (manual) {
      selectedCandidate.current = { kind: 'manual', intentId: crypto.randomUUID() }
      setCandidateInvalid(false)
      preparation?.service.report(zh ? '按当前文字手动珍藏。' : 'Keeping your current text as a handwritten memory.')
    }
    const sentRevision = revision.current
    const selection = selectedCandidate.current
    savingNow.current = true
    setSaving(true)
    try {
      const result = await onConfirm({ ...m, title: m.title.trim() || Array.from(m.body.trim()).slice(0, 10).join('') }, selection)
      if (mounted.current && result === true && revision.current === sentRevision) onClose()
    } catch (error) {
      if (mounted.current && error instanceof MemoryCandidateError) setCandidateInvalid(true)
      else if (mounted.current) preparation?.service.report(zh ? '还没能确认是否保存成功，内容已保留，请重试。' : 'We could not confirm whether it was saved. Your input is kept; please retry.')
    } finally { savingNow.current = false; if (mounted.current) setSaving(false) }
  }
  const canSave = Boolean(m.title.trim() || m.body.trim())
  return (
    <Sheet onClose={onClose} title={title}
      footer={<div className="flex flex-wrap items-center gap-2">
        <button onClick={onClose} className="min-h-11 rounded-full px-3.5 py-2.5 text-[15px] text-ink-soft">{t('mem.discard')}</button>
        {!startEditing && <button onClick={() => { freezeSuggestion(); setEditing((v) => !v) }} className="min-h-11 rounded-full ring-1 ring-line px-3.5 py-2.5 text-[15px] text-ink-soft">{editing ? t('mem.editDone') : t('mem.edit')}</button>}
        {candidateInvalid && <button disabled={!canSave || saving} onClick={() => { void confirm(true) }} className="min-h-11 rounded-full ring-1 ring-line px-3.5 py-2.5 text-[15px] text-ink-soft disabled:opacity-50">{zh ? '按手写保存' : 'Keep as handwritten'}</button>}
        <button disabled={!canSave || saving || candidateInvalid} aria-busy={saving} onClick={() => { void confirm() }} className="min-h-11 grow rounded-full btn-dark px-3.5 py-2.5 text-[16px] font-semibold active:scale-[0.98] transition-transform disabled:opacity-50">{t(originalBodyReadOnly ? 'common.save' : 'mem.confirm')}</button>
      </div>}>
      <div className="rounded-2xl glass-light p-4">
        {editing ? (
          <>
            <input autoFocus value={m.title} onFocus={freezeSuggestion} onChange={(e) => change({ ...m, title: e.target.value })} aria-label={t('keep.t.ph')} placeholder={t('keep.t.ph')} className="w-full bg-transparent font-serif text-[20px] text-ink border-b border-line pb-2 placeholder:text-muted focus-visible:outline-2 focus-visible:outline-sky-deep" />
            {originalBodyReadOnly
              ? <p className="mt-3 whitespace-pre-wrap break-words text-[15.5px] leading-relaxed text-ink-soft">{m.source?.kind === 'message' ? m.source.originalBody ?? m.body : m.body}</p>
              : <textarea value={m.body} onFocus={freezeSuggestion} onChange={(e) => change({ ...m, body: e.target.value })} rows={4} aria-label={t('keep.b.ph')} placeholder={t('keep.b.ph')} className="mt-3 w-full resize-none bg-transparent text-[15.5px] leading-relaxed text-ink placeholder:text-muted focus-visible:outline-2 focus-visible:outline-sky-deep" />}
          </>
        ) : (<><h3 className="font-serif text-[21px] text-ink">{m.title}</h3><p className="mt-2 text-[15.5px] leading-relaxed text-ink-soft">{m.body}</p></>)}
      </div>
      {note && <p className="mt-3 text-[12.5px] text-muted">{note}</p>}
      {preparing && <p role="status" className="mt-3 text-[12.5px] text-muted">{zh ? '正在整理…' : 'Preparing…'}</p>}
    </Sheet>
  )
}
