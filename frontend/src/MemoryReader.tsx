import { useEffect, useMemo, useRef, useState } from 'react'
import { fmtFullDate, isZh, useI18n } from './i18n'
import type { Memory } from './model'
import { ContextSheet } from './mobile/ContextSheet'
import { I, Sheet } from './ui'
import { MemorySheet } from './MemorySheet'
import { MemoryBookmarkAction } from './MemoryBookmarks'
import type { MemoryService } from './serviceMemories'
import './memory-reader.css'

export function MemoryReader({ memory, personName, personId, service, onClose, onWriteLetter, onQuote, echoExcerpt }: {
  memory: Memory; personName: string; personId?: string; service?: MemoryService; onClose: () => void
  onWriteLetter?: (memory: Memory) => void; onQuote?: (text: string) => void; echoExcerpt?: string
}) {
  const { t, lang } = useI18n()
  const zh = isZh(lang)
  const echo = echoExcerpt !== undefined
  const local = !echo && !service && !personId && !memory.serverId && !memory.personServerId && memory.serverVersion === undefined
  const remote = !!(service && personId && memory.serverId && (!memory.personServerId || memory.personServerId === personId))
  // Scope actions to this opening, even if the same account reconnects. A
  // version refresh of the same record must keep an in-progress edit intact.
  const scope = useMemo(() => ({ service, personId, id: memory.serverId }),
    [service, personId, memory.id, memory.serverId, memory.personServerId, echoExcerpt, echo && memory.serverVersion])
  const label = echo ? (zh ? '这条回响的出处' : 'Source of this echo') : (zh ? '回忆原文' : 'Original memory')
  const [loaded, setLoaded] = useState<{ scope: typeof scope; value: Memory } | null>(null)
  const [menu, setMenu] = useState(false), [editing, setEditing] = useState<Memory | null>(null), [deleting, setDeleting] = useState<Memory | null>(null), [busy, setBusy] = useState(false)
  const [actionsFor, setActionsFor] = useState<typeof scope | null>(null)
  const actionsCurrent = !echo && remote && actionsFor === scope
  const current = useRef({ scope, version: memory.serverVersion, onClose })
  current.current = { scope, version: memory.serverVersion, onClose }
  function matches(result: Memory | undefined): result is Memory {
    if (!result || result.id !== memory.id || result.serverId !== memory.serverId) return false
    // A later edition cannot be the source of an earlier echo.
    if (echo) return !!echoExcerpt && !!memory.serverVersion && result.serverVersion === memory.serverVersion &&
      memory.personServerId === personId && result.personServerId === personId &&
      result.body === memory.body && result.body.startsWith(echoExcerpt)
    return (!result.personServerId || result.personServerId === personId) && (result.serverVersion ?? 0) >= (memory.serverVersion ?? 0)
  }
  useEffect(() => {
    setActionsFor(null); setMenu(false); setEditing(null); setDeleting(null); setBusy(false)
  }, [scope])
  useEffect(() => {
    let live = true
    setLoaded(null)
    if (local) return
    if (!remote) { current.current.onClose(); return }
    const finish = (result?: Memory) => {
      if (!live || current.current.scope !== scope || current.current.version !== memory.serverVersion) return
      if (matches(result)) setLoaded({ scope, value: result })
      else current.current.onClose()
    }
    const dismiss = () => {
      if (!live || current.current.scope !== scope) return
      live = false
      setLoaded(null)
      current.current.onClose()
    }
    if (echo) window.addEventListener('xijie:consents-changed', dismiss)
    void service!.read(personId!, memory).then(finish, () => finish())
    return () => {
      live = false
      if (echo) window.removeEventListener('xijie:consents-changed', dismiss)
    }
  }, [scope, local, remote, memory.serverVersion])
  const value = local ? memory : remote && loaded?.scope === scope && matches(loaded.value) ? loaded.value : null
  const source = value?.source
  const ownWords = source?.kind === 'local_message' || source?.kind === 'message' && source.authorKind === 'self'
  // Echoes quote the confirmed version, even when a prior chat message differs.
  const earlierEdit = !echo && source?.kind === 'message' && source.authorKind === 'self' && source.originalBody !== undefined
  const original = earlierEdit ? source.originalBody : value?.body
  const quote = !echo && onQuote && original?.trim() ? Array.from(original.trim()) : []
  const quoteLimit = 100
  const origin = value?.origin === 'ai_candidate' ? (zh ? 'AI 整理，经你确认' : 'AI draft confirmed by you')
    : value?.origin === 'import' ? (zh ? '从文件导入' : 'Imported from a file')
    : value?.origin === 'shared_contribution' ? (zh ? '来自共同回忆册' : 'From a shared memory book')
    : source?.kind === 'message' && source.authorKind === 'self' ? (zh ? '来自我发的消息' : 'From my chat message')
    : source?.kind === 'message' ? (zh ? '来自聊天' : 'From chat')
    : (zh ? '珍藏的记忆' : 'Saved memory')
  // A background refresh can temporarily clear the reader while the draft stays open.
  const editSource = actionsCurrent && editing ? editing.source : source
  const titleOnly = editSource?.kind === 'local_message' || editSource?.kind === 'message' && editSource.authorKind === 'self'
  const editLabel = titleOnly ? (zh ? '修改标题' : 'Edit title') : t('mem.edit')
  const reader = <ContextSheet label={label} onClose={onClose} className="memory-reader-sheet">
    <header className="memory-reader-heading">
      <h2 className="mr-auto">{label}</h2>
      {!echo && remote && value && <button onClick={() => { setActionsFor(scope); setMenu(true) }} aria-label={zh ? '记忆操作' : 'Memory actions'}><I.More /></button>}
      <button data-context-close onClick={onClose} aria-label={t('common.close')}><I.X /></button>
    </header>
    {value ? <>
      <article className="memory-reader-content">
        <div className="memory-reader-byline">
          <p>{personName}{echo ? ' · ' + origin : ownWords && (zh ? ' · 我发的消息' : ' · My chat message')}{!echo && ownWords && source.createdAt && ' · ' + fmtFullDate(lang, Date.parse(source.createdAt))}</p>
          {!echo && <MemoryBookmarkAction memory={value} service={service} />}
        </div>
        {value.title?.trim() !== original?.trim() && <h3>{value.title}</h3>}
        {original && <p className="memory-reader-original">{original}</p>}
        {earlierEdit && <section className="mt-4 border-t border-line pt-3">
          <h4 className="text-sm text-ink-soft">{zh ? '此前编辑的内容' : 'Earlier edits'}</h4>
          <p className="memory-reader-original">{value.body}</p>
        </section>}
      </article>
      {(quote.length > 0 || (!echo && onWriteLetter && value.body?.trim())) && <div className="mx-5 mb-2 flex shrink-0 flex-col gap-1">
        {onQuote && quote.length > 0 && <button type="button" className="min-h-11 w-full inline-flex items-center justify-center gap-2 rounded-full btn-dark px-4 text-[14px]" onClick={() => {
          const excerpt = quote.slice(0, quoteLimit).join('') + (quote.length > quoteLimit ? '…' : '')
          onClose()
          onQuote((zh ? '「' + excerpt + '」' : '“' + excerpt + '”') + '\n')
        }}><I.Copy className="h-[17px] w-[17px] shrink-0" />{quote.length > quoteLimit
          ? (zh ? '引用开头到草稿' : 'Quote the opening in a draft')
          : (zh ? '引用到聊天草稿' : 'Quote in a chat draft')}</button>}
        {!echo && onWriteLetter && value.body?.trim() && <button type="button" className={`min-h-11 w-full inline-flex items-center justify-center gap-2 rounded-full px-4 text-[14px] ${quote.length ? 'text-ink-soft' : 'btn-dark'}`} onClick={() => {
          onClose()
          onWriteLetter(value)
        }}><I.Mail className="h-[17px] w-[17px] shrink-0" />{zh ? '用这段回忆写信' : 'Write from this memory'}</button>}
      </div>}
    </> : <p role="status" className="px-5 py-6 text-sm text-ink-soft">{zh ? '正在打开…' : 'Opening…'}</p>}
  </ContextSheet>
  return <>
    <div hidden={actionsCurrent && (menu || !!editing || !!deleting)}>{reader}</div>
    {actionsCurrent && menu && <Sheet title={label} onClose={() => setMenu(false)}>
      <button onClick={() => { setMenu(false); setEditing(value) }} className="w-full min-h-12 rounded-2xl glass-light px-4 text-left text-[15px] text-ink">{editLabel}</button>
      <button onClick={() => { setMenu(false); setDeleting(value) }} className="mt-2 w-full min-h-12 rounded-2xl glass-light px-4 text-left text-[15px] text-coral">{t('talk.delete')}</button>
    </Sheet>}
    {actionsCurrent && editing && <MemorySheet title={editLabel} draft={editing} editing originalBodyReadOnly={titleOnly}
      note={titleOnly ? (zh ? '这段聊天原话会保留。' : 'The original chat message is preserved.') : undefined}
      onClose={() => setEditing(null)} onConfirm={async draft => {
      const result = await service!.update(personId!, editing, draft)
      if (current.current.scope !== scope || !matches(result)) return false
      setLoaded({ scope, value: result }); setEditing(result); return true
    }} />}
    {actionsCurrent && deleting && <Sheet title={zh ? '删除这段记忆？' : 'Delete this memory?'} onClose={() => { if (!busy) setDeleting(null) }}
      footer={<div className="flex gap-2.5"><button disabled={busy} onClick={() => setDeleting(null)} className="flex-1 rounded-full ring-1 ring-line py-3 text-[16px] text-ink disabled:opacity-50">{t('del.cancel')}</button><button disabled={busy} aria-busy={busy} onClick={() => {
        setBusy(true)
        void service!.remove(personId!, deleting).then(removed => {
          if (removed && current.current.scope === scope) current.current.onClose()
        }).finally(() => { if (current.current.scope === scope) setBusy(false) })
      }} className="rounded-full bg-coral text-white px-7 py-3 text-[15px] font-semibold disabled:opacity-50">{t('del.confirm')}</button></div>}>
      <p className="text-[14px] leading-relaxed text-ink-soft">{deleting.title}</p>
      <p className="mt-3 text-[14px] leading-relaxed text-ink-soft">{zh ? '确认后，这段记忆会从 TA 的珍藏中删除。' : 'Confirming will remove this memory from their treasures.'}</p>
    </Sheet>}
  </>
}
