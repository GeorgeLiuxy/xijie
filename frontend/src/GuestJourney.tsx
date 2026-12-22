import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type RefObject } from 'react'
import { isZh, useI18n } from './i18n'
import type { Person } from './model'
import type { MemoryService } from './serviceMemories'
import { I, Sheet } from './ui'
import { isNativeRuntime, useBrowserBackStep, useNativeBack } from './mobile/back'
import { acceptGuestPerson, beginGuestTransfer, clearGuestJournal, completeGuestPerson, completeGuestTransfer, GuestJournalChanged, guestMemoryTitle, readGuestJournal, saveGuestOriginal, saveGuestPerson, watchGuestJournal, type GuestJournal, type GuestPersonSeed } from './guestJournal'

const fieldClass = 'mt-1 w-full rounded-xl border border-line bg-paper px-3 py-2 text-[15px] text-ink'
const action = 'inline-flex min-h-11 items-center justify-center rounded-full px-5 text-[14px] disabled:opacity-50'
type JournalState = { status: 'loading' | 'ready' | 'error'; journal?: GuestJournal }

function useJournal() {
  const [state, setState] = useState<JournalState>({ status: 'loading' })
  useEffect(() => {
    let active = true
    let revision = 0
    const refresh = () => {
      const current = ++revision
      void readGuestJournal().then(journal => {
        if (active && current === revision) setState({ status: 'ready', journal })
      }, () => {
        if (active && current === revision) setState({ status: 'error' })
      })
    }
    refresh()
    const unsubscribe = watchGuestJournal(refresh)
    return () => { active = false; unsubscribe() }
  }, [])
  return state
}

export function useGuestTransferAvailable(accountId?: string) {
  const { journal } = useJournal()
  return !!(accountId && journal && (!journal.owner || journal.owner === accountId) && (!journal.personHandoff || journal.original))
}

type GuestJourneyProps = { open: boolean; onClose: () => void; onSignIn: () => void }

export function GuestJourney(props: GuestJourneyProps) {
  const state = useJournal()
  const layer = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!props.open) return
    const opener = document.activeElement
    layer.current?.querySelector('button')?.focus({ preventScroll: true })
    return () => {
      requestAnimationFrame(() => {
        if (!layer.current && opener instanceof HTMLElement && opener.isConnected && !opener.closest('[inert]') && document.activeElement === document.body)
          opener.focus({ preventScroll: true })
      })
    }
  }, [props.open])
  return <GuestEditor key={JSON.stringify([state.journal?.guestId, state.journal?.owner])} {...props} {...state} layer={layer} />
}

function GuestEditor({ open, onClose, onSignIn, status, journal, layer }: GuestJourneyProps & JournalState & { layer: RefObject<HTMLDivElement | null> }) {
  const { lang } = useI18n(), zh = isZh(lang)
  const [name, setName] = useState('')
  const [story, setStory] = useState('')
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [editing, setEditing] = useState<'person' | 'memory'>()
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirmClear, setConfirmClear] = useState<GuestJournal>()
  const [leaving, setLeaving] = useState<'login' | 'back'>()
  const unsaved = status === 'ready' && !journal?.owner && (
    ((!journal || editing === 'person') && (name !== (journal?.name ?? '') || story !== (journal?.story ?? '')))
    || (journal && (!journal.original || editing === 'memory') && (title !== (journal.original?.title ?? '') || body !== (journal.original?.body ?? '')))
  )
  const clearButton = useRef<HTMLButtonElement>(null)
  function cancelClear() {
    if (busy) return
    setConfirmClear(undefined)
    requestAnimationFrame(() => clearButton.current?.focus({ preventScroll: true }))
  }
  function leave(login = false) {
    if (busy) return
    setNotice('')
    setConfirmClear(undefined)
    if (unsaved) { setLeaving(login ? 'login' : 'back'); return }
    if (login) onSignIn()
    else onClose()
  }
  useNativeBack(() => { if (leaving) setLeaving(undefined); else if (confirmClear) cancelClear(); else leave(); return true }, open, 52, layer)
  useBrowserBackStep(open)
  if (!open) return null

  async function preserve(event: FormEvent, kind: 'person' | 'memory') {
    event.preventDefault()
    if (busy || status !== 'ready') return
    setBusy(true)
    setNotice('')
    try {
      if (kind === 'person') await saveGuestPerson(name, story, journal)
      else if (journal) await saveGuestOriginal(journal, title, body)
      if (editing === kind) setEditing(undefined)
      setNotice(zh ? '已保存在此设备。' : 'Saved on this device.')
    } catch { setNotice(zh ? '没能保存，请保留页面并重试。' : 'Saving failed. Keep this page open and try again.') }
    finally { setBusy(false) }
  }
  async function clear() {
    if (!confirmClear || busy) return
    setBusy(true)
    try { await clearGuestJournal(confirmClear) }
    catch { setNotice(zh ? '资料已变化或暂时无法清除，请重新查看。' : 'The material changed or could not be cleared. Review it and try again.') }
    finally { setConfirmClear(undefined); setBusy(false) }
  }
  const signIn = <button type="button" onClick={() => leave(true)} disabled={busy}
    className={action + ' mt-3 w-full ' + (journal && !journal.owner ? 'btn-dark' : 'glass-light')}>
    {journal && !journal.owner ? (zh ? '登录后选择带入' : 'Sign in to review and transfer') : (zh ? '返回登录' : 'Sign in')}
  </button>
  return <div ref={layer} className="auth-guest absolute inset-0 z-[100] flex flex-col bg-canvas text-ink" role="dialog" aria-modal="true" aria-label={zh ? '回忆草稿' : 'Memory draft'}
    onKeyDown={event => {
      if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation()
        if (leaving) setLeaving(undefined); else if (confirmClear) cancelClear(); else leave()
      }
      if (event.key === 'Tab' && !leaving) {
        const controls = event.currentTarget.querySelectorAll<HTMLElement>('button:enabled, input:enabled, textarea:enabled')
        const from = event.shiftKey ? controls[0] : controls[controls.length - 1]
        const to = event.shiftKey ? controls[controls.length - 1] : controls[0]
        if (from && document.activeElement === from) { event.preventDefault(); to.focus() }
      }
    }}>
    <header inert={!!leaving} className="px-5 pt-[calc(var(--app-status-height)+8px)]">
      <button type="button" disabled={busy} onClick={() => leave()} className="grid h-11 w-11 place-items-center rounded-full glass-light" aria-label={zh ? '返回登录' : 'Back to sign in'}><I.Back className="h-5 w-5" /></button>
    </header>
    <div inert={!!leaving} className="auth-guest-body scroll-quiet flex-1 overflow-y-auto px-6 pb-8">
      <h1 className="mt-4 font-serif text-[29px]">{zh ? '从一段回忆开始' : 'Begin with a memory'}</h1>
      <p className="mt-2 text-[13px] leading-relaxed text-ink-soft">{zh ? '写下 TA 的称呼和故事，点保存留在本机。登录后，由你选择是否带进账号。' : 'Write their name and story, then tap Save to keep the draft on this device. After signing in, you decide whether to transfer it.'}</p>
      {status === 'loading' && <p role="status" className="mt-4">{zh ? '正在读取本机内容…' : 'Loading from this device…'}</p>}
      {status === 'error' && <p role="alert" className="mt-4">{zh ? '暂时无法读取本机内容。' : 'Content on this device is unavailable.'}</p>}
      {status === 'ready' && (journal?.owner
        ? <p className="mt-5 rounded-2xl border border-line p-4 text-[14px]">{zh ? '这台设备的资料已关联一个账号。登录后可继续。' : 'The material on this device is linked to an account. Sign in to continue.'}</p>
        : <>
          {(!journal || editing === 'person') ? <form onSubmit={event => void preserve(event, 'person')} className="mt-5 space-y-3 rounded-2xl border border-line p-4">
            <label className="block text-[13px]">{zh ? '称呼' : 'Name'}<input aria-label={zh ? '称呼' : 'Name'} value={name} maxLength={80} onChange={event => setName(event.target.value)} className={fieldClass} required /></label>
            <label className="block text-[13px]">{zh ? '一段故事' : 'A story'}<textarea aria-label={zh ? '一段故事' : 'A story'} value={story} maxLength={20000} onChange={event => setStory(event.target.value)} className={fieldClass} rows={3} required /></label>
            <p id="guest-save-privacy" className="text-[13px] leading-relaxed text-ink-soft">
              {isNativeRuntime()
                ? zh ? '带入账号前，能在这台设备上打开西界的人也能查看、编辑或清除你的草稿。' : 'Until you transfer your draft to an account, anyone who can open Elynear on this device can view, edit or delete it.'
                : zh ? '带入账号前，共用这台设备和浏览器的人也能在这里查看、编辑或清除你保存的内容。' : 'Until you bring this into an account, anyone using this browser on this device can view, edit or clear what you save here.'}
            </p>
            <button type="submit" aria-describedby="guest-save-privacy" disabled={busy || !name.trim() || !story.trim()} className={action + ' btn-dark w-full'}>{zh ? '保存人物草稿' : 'Save profile draft'}</button>
          </form> : <article className="mt-5 rounded-2xl border border-line bg-paper p-4">
            <h2 className="font-serif text-[21px] [overflow-wrap:anywhere]">{journal.name}</h2>
            <p className="mt-2 whitespace-pre-wrap text-[14px] leading-relaxed [overflow-wrap:anywhere]">{journal.story}</p>
            <button type="button" className={action + ' -ml-3 text-sky-deep'} onClick={() => { setName(journal.name); setStory(journal.story); setEditing('person') }}>{zh ? '编辑人物' : 'Edit person'}</button>
          </article>}
          {journal && signIn}
          {journal && (!journal.original || editing === 'memory'
            ? <form onSubmit={event => void preserve(event, 'memory')} className="mt-3 space-y-3 rounded-2xl border border-line p-4">
              <h2 className="font-serif text-[18px]">{journal.original ? (zh ? '编辑回忆' : 'Edit memory') : (zh ? '再留一段回忆（可选）' : 'One more memory (optional)')}</h2>
              <label className="block text-[13px]">{zh ? '回忆原文' : 'Original memory'}<textarea aria-label={zh ? '回忆原文' : 'Original memory'} value={body} maxLength={10000} onChange={event => setBody(event.target.value)} className={fieldClass} rows={3} required /></label>
              <label className="block text-[13px]">{zh ? '回忆标题（可选）' : 'Memory title (optional)'}<input aria-label={zh ? '回忆标题' : 'Memory title'} value={title} maxLength={120} placeholder={guestMemoryTitle(body) || (zh ? '默认使用第一句' : 'Uses the first sentence')} onChange={event => setTitle(event.target.value)} className={fieldClass} /></label>
              <button type="submit" disabled={busy || !body.trim()} className={action + ' btn-dark w-full'}>{zh ? '保存回忆草稿' : 'Save memory draft'}</button>
            </form>
            : <article className="mt-3 rounded-2xl border border-line bg-paper p-4">
              <h2 className="font-serif text-[19px] [overflow-wrap:anywhere]">{journal.original.title}</h2>
              <p className="mt-2 whitespace-pre-wrap text-[14px] leading-relaxed [overflow-wrap:anywhere]">{journal.original.body}</p>
              <button type="button" className={action + ' -ml-3 text-sky-deep'} onClick={() => { setTitle(journal.original!.title); setBody(journal.original!.body); setEditing('memory') }}>{zh ? '编辑回忆' : 'Edit memory'}</button>
            </article>)}
          {journal && (confirmClear ? <div className="mt-3 rounded-2xl border border-line p-4">
            <p>{zh ? '清除这台设备上的人物和回忆草稿？' : 'Clear the profile and memory drafts from this device?'}</p>
            <button type="button" autoFocus disabled={busy} className={action} onClick={cancelClear}>{zh ? '保留' : 'Keep'}</button>
            <button type="button" disabled={busy} className={action + ' text-coral'} onClick={() => void clear()}>{zh ? '确认清除' : 'Confirm removal'}</button>
          </div> : <button ref={clearButton} type="button" disabled={busy} className={action + ' mt-2 text-ink-soft'} onClick={() => { setConfirmClear(journal); setNotice('') }}>{zh ? '清除这些草稿' : 'Clear these drafts'}</button>)}
        </>)}
      {notice && <p role="status" className="mt-3 text-[13px]">{notice}</p>}
      {(!journal || journal.owner) && signIn}
    </div>
    {leaving && <Sheet title={zh ? '还有内容没保存' : 'You have unsaved changes'} onClose={() => setLeaving(undefined)}>
      <p className="text-[14px] leading-relaxed text-ink-soft">{zh ? '请先返回保存草稿。现在离开会丢失本次修改，之前保存的内容仍在本机。' : 'Go back to save your draft. Leaving now discards your changes. Previously saved drafts will stay on this device.'}</p>
      <button type="button" className={action+' btn-dark mt-5 w-full'} onClick={()=>setLeaving(undefined)}>{zh ? '返回编辑' : 'Keep editing'}</button>
      <button type="button" className={action+' mt-2 w-full text-ink-soft'} onClick={()=>{
        setName(''); setStory(''); setTitle(''); setBody(''); setEditing(undefined); setLeaving(undefined)
        if (leaving==='login') onSignIn()
        else onClose()
      }}>{zh ? '放弃修改并离开' : 'Discard changes and leave'}</button>
    </Sheet>}
  </div>
}

type Destination = { accountId: string; accountLabel: string; onClose: () => void }
function DestinationLabel({ accountId, accountLabel }: Pick<Destination,'accountId'|'accountLabel'>) {
  return <strong className="text-ink [overflow-wrap:anywhere]">{accountLabel} · {accountId.slice(-8)}</strong>
}

export function GuestTransferOffer({ accountId, accountLabel, onClose, onReview }: Destination & { onReview: () => void }) {
  const zh = isZh(useI18n().lang)
  return <Sheet title={zh ? '要带入本机草稿吗？' : 'Bring in your draft?'} onClose={onClose}>
    <p className="text-[14px] leading-relaxed text-ink-soft">{zh ? '当前账号' : 'Signed in as'} <DestinationLabel accountId={accountId} accountLabel={accountLabel} /></p>
    <p className="mt-3 text-[14px] leading-relaxed">{zh ? '这台设备上有访客草稿。你可以先查看，再决定是否带入。稍后也可以在「相见」中找到它。' : 'This device has a guest draft. Review it before deciding what to bring in. You can also find it later on the home screen.'}</p>
    <button type="button" className={action+' btn-dark mt-5 w-full'} onClick={onReview}>{zh ? '查看草稿' : 'Review draft'}</button>
    <button type="button" className={action+' mt-2 w-full text-ink-soft'} onClick={onClose}>{zh ? '暂时留在本机' : 'Keep on this device'}</button>
  </Sheet>
}

type TransferProps = Destination & { canSeek: boolean; people: Person[]; service: MemoryService; onSeek: (seed: GuestPersonSeed) => void }
export function GuestTransfer(props: TransferProps) {
  return <GuestTransferDialog key={props.accountId} {...props} />
}

function GuestTransferDialog({ accountId, accountLabel, canSeek, people, service, onClose, onSeek }: TransferProps) {
  const { lang } = useI18n(), zh = isZh(lang)
  const { status, journal } = useJournal()
  const [target, setTarget] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const live = useRef<MemoryService | undefined>(service)
  useLayoutEffect(() => { live.current = canSeek ? service : undefined; return () => { live.current = undefined } }, [service,canSeek])
  const authorized = () => live.current === service
  const owned = journal && (!journal.owner || journal.owner === accountId) ? journal : undefined
  const personId = owned?.transfer?.personId ?? target
  const verifiedPeople = people.filter(person => !!person.serverId)
  const selected = verifiedPeople.find(person => person.serverId === personId)
  const draft = owned?.personDraft
  const draftId = draft && 'id' in draft ? draft.id : undefined
  const verifiedHandoff = !!draftId && verifiedPeople.some(person => person.photoTarget?.id === draftId || person.voiceTarget?.id === draftId)
  const handoffComplete = owned?.personHandoff || verifiedHandoff
  useEffect(() => {
    if (!owned || owned.personHandoff || !verifiedHandoff) return
    void completeGuestPerson(owned.guestId, accountId, draftId).catch(() => {})
  }, [owned?.guestId, owned?.personHandoff, accountId, draftId, verifiedHandoff])
  const interrupted = zh ? '带入结果尚未确认。已保留本机原文，可以继续重试。' : 'The transfer is unconfirmed. The original is kept on this device and you may retry.'

  function failed(error: unknown) {
    if (authorized()) setNotice(error instanceof GuestJournalChanged
      ? (zh ? '本机草稿已变化。请关闭后重新打开，核对最新内容。' : 'The draft changed. Close and reopen it to review the latest version.')
      : interrupted)
  }
  async function fillPerson() {
    if (busy || !owned || handoffComplete || !authorized()) return
    setBusy(true)
    try {
      const accepted = await acceptGuestPerson(owned, accountId, authorized)
      if (accepted && live.current === service) onSeek({ guestId: accepted.guestId, name: accepted.name, story: accepted.story })
    } catch (error) { failed(error) }
    finally { setBusy(false) }
  }

  async function transferOriginal() {
    if (busy || !owned?.original || !selected?.serverId || !authorized()) return
    const destination = selected.serverId
    setBusy(true)
    setNotice('')
    try {
      const accepted = await beginGuestTransfer(owned, accountId, destination, authorized)
      if (!accepted?.original || live.current !== service) return
      const saved = await service.saveGuestOriginal(destination, { id: 0, title: accepted.original.title, body: accepted.original.body }, accepted.original.id)
      if (live.current !== service) return
      if (!saved?.serverId) { setNotice(interrupted); return }
      await completeGuestTransfer(accepted.guestId, accountId, destination, saved.serverId)
      if (live.current === service) setNotice(zh ? '回忆已带入，可在 TA 的记忆中查看。' : 'Memory transferred. You can find it in their memories.')
    } catch (error) { failed(error) }
    finally { setBusy(false) }
  }

  return <Sheet title={zh ? '带入本机资料' : 'Bring in local material'} onClose={() => { if (!busy) onClose() }} tall>
    <p className="text-[13px] text-ink-soft">{zh ? '将带入账号' : 'Transfer to account'} <DestinationLabel accountId={accountId} accountLabel={accountLabel} /></p>
    {owned && !canSeek && <p role="status" className="mt-3 text-[13px]">{zh ? '当前账号暂时无法保存人物资料。草稿仍在本机，请稍后再试。' : 'Profile storage is unavailable for this account. Your draft is still on this device.'}</p>}
    {owned && canSeek && !owned.owner && <p className="mt-2 text-[13px] leading-relaxed text-ink-soft">{zh ? '确认带入后，这份草稿将仅对当前账号可见。' : 'Once you start a transfer, this draft will be available only to this account.'}</p>}
    {status === 'loading' && <p role="status" className="mt-3">{zh ? '正在读取本机内容…' : 'Loading from this device…'}</p>}
    {status === 'error' && <p role="alert" className="mt-3">{zh ? '暂时无法读取本机内容。' : 'Content on this device is unavailable.'}</p>}
    {status === 'ready' && !owned && !notice && <p className="mt-3">{zh ? '当前账号没有待带入的本机资料。' : 'There is no local material to bring into this account.'}</p>}
    {owned && <>
      {!handoffComplete && <article className="mt-3 rounded-2xl border border-line bg-paper p-4">
        <h3 className="font-serif text-[19px] [overflow-wrap:anywhere]">{owned.name}</h3>
        <p className="mt-2 whitespace-pre-wrap text-[14px] leading-relaxed [overflow-wrap:anywhere]">{owned.story}</p>
        <button type="button" onClick={() => void fillPerson()} disabled={busy || !canSeek} className={action + ' btn-dark mt-3 w-full'}>{zh ? '带入「寻找 TA」' : 'Use in Find someone'}</button>
      </article>}
      {owned.original && <article className="mt-3 rounded-2xl border border-line bg-paper p-4">
        <h3 className="font-serif text-[19px] [overflow-wrap:anywhere]">{owned.original.title}</h3>
        <p className="mt-2 whitespace-pre-wrap text-[14px] leading-relaxed [overflow-wrap:anywhere]">{owned.original.body}</p>
        <label className="mt-3 block text-[13px]">{zh ? '保存到哪位 TA？' : 'Whose memories should this go in?'}
          <select aria-label={zh ? '保存到哪位 TA？' : 'Whose memories should this go in?'} value={personId} onChange={event => setTarget(event.target.value)} disabled={busy || !!owned.transfer} className={fieldClass}>
            <option value="">{zh ? '选择人物' : 'Choose someone'}</option>
            {owned.transfer && !selected && <option value={personId}>{zh ? '原人物暂不可用' : 'Original person unavailable'}</option>}
            {verifiedPeople.map(person => <option key={person.serverId} value={person.serverId}>{person.name}</option>)}
          </select>
        </label>
        <button type="button" onClick={() => void transferOriginal()} disabled={busy || !canSeek || !selected} className={action + ' btn-dark mt-3 w-full'}>{owned.transfer ? (zh ? '继续带入回忆' : 'Resume memory transfer') : (zh ? '确认带入回忆' : 'Transfer this memory')}</button>
      </article>}
    </>}
    {notice && <p role="status" className="mt-3 text-[13px]">{notice}</p>}
  </Sheet>
}
