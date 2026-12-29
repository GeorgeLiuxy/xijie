import { lazy, useCallback, useEffect, useRef, useState } from 'react'
import { LangProvider, useI18n, isZh } from '../i18n'
import { useIdentitySession, type IdentitySession } from '../auth/useIdentitySession'
import { TextStoragePermission } from '../auth/AiTextPermission'
import { useServiceSocial } from '../serviceSocial'
import type { Person } from '../model'
import type { EmbeddedAuthControls } from '../shell'

const AuthFlow = lazy(() => import('../shell').then(module => ({ default: module.AuthFlow })))
const noPeople: Person[] = []
type SignedIn = Extract<IdentitySession['view'], { kind: 'signed-in' }>
type Draft = { scope: string; text: string }
const draftKey = 'xijie.mini.private-record.window-draft.v1'
function readWindowDraft(scope: string) {
  const raw = sessionStorage.getItem(draftKey)
  if (!raw) return
  const saved = JSON.parse(raw) as Draft
  if (saved?.scope === scope && typeof saved.text === 'string') return saved
  sessionStorage.removeItem(draftKey)
}
const action = 'min-h-11 px-2 text-[15px] font-semibold text-sky-deep disabled:opacity-50'

export default function MiniRecords() {
  return <LangProvider><AccountEntry /></LangProvider>
}

function AccountEntry() {
  const identity = useIdentitySession(true)
  const { lang } = useI18n(), zh = isZh(lang)
  const [method, setMethod] = useState<'sms' | 'password'>('sms')
  const [draft, setDraft] = useState<Draft>()
  const [savedDraft, setSavedDraft] = useState<Draft>()
  const [checkingReturn, setCheckingReturn] = useState(false)
  const [revision, setRevision] = useState(0)
  const turn = useRef(0)
  const { view, refresh } = identity
  const scope = view.kind === 'signed-in' ? JSON.stringify([view.account.id, view.session.id]) : undefined
  useEffect(() => {
    if (!scope && view.kind !== 'signed-out') return
    let saved: Draft | undefined
    try {
      if (scope) saved = readWindowDraft(scope)
      else sessionStorage.removeItem(draftKey)
    } catch { /* Reading can be unavailable; an unverified copy is never displayed. */ }
    setSavedDraft(saved)
    setDraft(value => scope && value?.scope === scope ? value : saved)
  }, [view.kind, scope])
  const hasUnsavedDraft = !!draft?.text && (draft.scope !== savedDraft?.scope || draft.text !== savedDraft.text)
  useEffect(() => {
    if (!hasUnsavedDraft) return
    const guard = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', guard)
    return () => window.removeEventListener('beforeunload', guard)
  }, [hasUnsavedDraft])
  function keepDraft(text: string) {
    if (!scope) return false
    try {
      if (text) sessionStorage.setItem(draftKey, JSON.stringify({ scope, text }))
      else sessionStorage.removeItem(draftKey)
      setSavedDraft(text ? { scope, text } : undefined)
      return true
    } catch { return false }
  }

  const recheck = useCallback(async () => {
    const check = ++turn.current
    setCheckingReturn(true)
    await refresh(true)
    if (check === turn.current) { setCheckingReturn(false); setRevision(n => n + 1) }
  }, [refresh])
  useEffect(() => {
    const hide = () => { turn.current++; setCheckingReturn(true) }
    const resume = () => { if (document.visibilityState !== 'hidden') void recheck() }
    const visibility = () => { if (document.visibilityState === 'hidden') hide(); else resume() }
    const show = (event: PageTransitionEvent) => { if (event.persisted) resume() }
    window.addEventListener('pagehide', hide); window.addEventListener('pageshow', show)
    document.addEventListener('visibilitychange', visibility); window.addEventListener('focus', resume)
    return () => {
      turn.current++; window.removeEventListener('pagehide', hide); window.removeEventListener('pageshow', show)
      document.removeEventListener('visibilitychange', visibility); window.removeEventListener('focus', resume)
    }
  }, [recheck])
  const checking = view.kind === 'checking' || checkingReturn || identity.historyCheck === 'checking'
  const embedded: EmbeddedAuthControls = {
    phoneOnly: true, state: 'ready', providers: { apple: false, google: false, wechat: false },
    startProvider: async () => { throw Error('Phone login required') },
    requestCode: (...args) => identity.requestCode('sign_in', ...args), verifyCode: identity.verifyCode,
    onComplete: identity.completeEmbedded, password: identity.password, purpose: 'sign_in',
    onPasswordComplete: identity.completePassword, onRetry: () => { void recheck() },
  }
  return <main className="relative mx-auto min-h-screen max-w-xl bg-canvas text-ink">
    {checking && <p role="status" className="px-5 py-12">{zh ? '正在确认西界账号…' : 'Checking your Elynear account…'}</p>}
    <div hidden={checking}>
      {view.kind === 'signed-out' && <div className="relative h-[100dvh] min-h-[320px]">
        <AuthFlow key={identity.loginRevision} intro={false} embedded={embedded} method={method} onMethodChange={setMethod}
          message={zh ? '登录西界账号，查看或写下你的私人文字记录。' : 'Sign in to your Elynear account to read and write private records.'} />
      </div>}
      {(view.kind === 'unavailable' || identity.historyCheck === 'retry') && <div className="px-5 py-12">
        <h1 className="font-serif text-3xl">{zh ? '我的记录' : 'My records'}</h1>
        <p role="alert" className="mt-4">{zh ? '暂时无法连接西界账号服务，请稍后重试。' : 'The account service is unavailable. Please try again.'}</p>
        <button type="button" className={action} onClick={() => { void recheck() }}>{zh ? '重新连接' : 'Reconnect'}</button>
      </div>}
      {view.kind === 'signed-in' && !identity.historyCheck && scope && <RecordBook key={scope} view={view} revision={revision} onUnauthorized={recheck}
        savedText={savedDraft?.scope === scope ? savedDraft.text : undefined} keepDraft={keepDraft}
        draft={draft?.scope === scope ? draft.text : ''} setDraft={text => setDraft({ scope, text })}
        onLogout={() => identity.perform('logout')} />}
    </div>
  </main>
}

function RecordBook({ view, revision, onUnauthorized, draft, setDraft, savedText, keepDraft, onLogout }: {
  view: SignedIn; revision: number; onUnauthorized: () => void; draft: string; setDraft: (value: string) => void
  savedText?: string; keepDraft: (value: string) => boolean; onLogout: () => Promise<boolean>
}) {
  const { lang } = useI18n(), zh = isZh(lang)
  const { service, posts, readStatus, notice } = useServiceSocial({
    sessionId: view.session.id, accountId: view.account.id, onUnauthorized,
  }, noPeople, 'own-text')
  const [query, setQuery] = useState('')
  const [message, setMessage] = useState('')
  const [pending, setPending] = useState(false)
  const active = useRef(false), busy = useRef(false)
  useEffect(() => { active.current = true; return () => { active.current = false } }, [])
  const reload = useCallback(() => { void service?.refresh(true) }, [service])
  useEffect(() => { reload(); window.addEventListener('xijie:consents-changed', reload); return () => window.removeEventListener('xijie:consents-changed', reload) }, [reload, revision])
  const body = draft.trim(), length = [...body].length
  const records = posts.filter(post => post.kind === 'mine' && post.author === 'me' && post.text.trim())
  const keyword = query.trim().toLocaleLowerCase(), matches = records.filter(post => post.text.toLocaleLowerCase().includes(keyword))
  async function save() {
    if (!service || busy.current || !length || length > 500) return
    busy.current = true; setPending(true); setMessage('')
    try {
      const confirmed = await service.post(body, [])
      if (!active.current) return
      if (confirmed) {
        const cleared = savedText === undefined || keepDraft('')
        setDraft(''); setQuery('')
        setMessage(cleared ? (zh ? '已保存到西界账号。' : 'Saved to your Elynear account.')
          : (zh ? '已保存到西界账号，窗口草稿未能移除。请放弃旧草稿。' : 'Saved to your account. The window draft could not be cleared. Discard the old draft.'))
        reload()
      }
      else setMessage(zh ? '尚未确认保存。文字仍在这里，请检查授权或重试。' : 'Saving is unconfirmed. Your text is here. Check permission or retry.')
    } finally { busy.current = false; if (active.current) setPending(false) }
  }
  function discardDraft() {
    if (busy.current || !window.confirm(zh ? '放弃这条草稿？编辑框和此窗口保留的副本都会清除。' : 'Discard this draft and its copy in this window?')) return
    if (savedText !== undefined && !keepDraft('')) { setMessage(zh ? '暂时无法移除窗口草稿，请重试。' : 'The window draft could not be removed. Try again.'); return }
    setDraft(''); setMessage(zh ? '已放弃草稿。' : 'Draft discarded.')
  }
  async function logout() {
    if (busy.current || (draft || savedText) && !window.confirm(zh ? '退出后会清除这段未保存的文字。仍要退出吗？' : 'Signing out clears this unsaved text. Sign out?')) return
    busy.current = true; setPending(true)
    try {
      if (!await onLogout() && active.current) setMessage(zh ? '退出未确认，请重试。' : 'Sign-out was not confirmed. Please retry.')
    } finally { busy.current = false; if (active.current) setPending(false) }
  }
  return <div className="px-5 pb-14 pt-6 sm:px-8">
    <header className="flex items-center justify-between gap-3 border-b border-line pb-4">
      <div className="min-w-0"><h1 className="font-serif text-[30px]">{zh ? '我的记录' : 'My records'}</h1>
        <p className="mt-1 break-words text-sm text-ink-soft">{view.account.displayName}</p></div>
      <button type="button" disabled={pending} className={action} onClick={() => void logout()}>{zh ? '退出账号' : 'Sign out'}</button>
    </header>
    <form className="py-5" onSubmit={event => { event.preventDefault(); void save() }}>
      <label htmlFor="mini-record" className="font-serif text-xl">{zh ? '写一条记录' : 'Write a record'}</label>
      <textarea id="mini-record" rows={4} value={draft} readOnly={pending} aria-invalid={length > 500} aria-describedby="mini-length"
        onChange={event => { setDraft(event.target.value); setMessage('') }}
        className="mt-3 w-full rounded-xl border border-line bg-paper p-3 text-base leading-relaxed" />
      <div className="mt-2 flex items-center justify-between gap-3">
        <span id="mini-length" className="text-sm text-ink-soft">{length > 500 ? zh ? `请再精简 ${length - 500} 个字。` : `Shorten by ${length - 500} characters.` : `${length} / 500`}</span>
        <button type="submit" disabled={pending || !service || !length || length > 500} className="btn-dark min-h-11 rounded-full px-6 disabled:opacity-50">{zh ? '保存记录' : 'Save record'}</button>
      </div>
      {(draft || savedText) && <div className="mt-2">
        <p className="text-sm leading-relaxed text-ink-soft">{savedText === draft ? (zh ? '草稿已保留在此窗口，刷新后仍可继续。关闭窗口后可能无法找回。' : 'Your draft will survive a reload in this window. Closing the window may discard it.')
          : (zh ? '离开前可在此窗口保留草稿。退出账号会移除副本，关闭窗口后可能无法找回。' : 'Keep a draft before leaving. Signing out removes this copy. Closing the window may discard it.')}</p>
        <div className="flex flex-wrap gap-3">
          <button type="button" disabled={pending || !draft || draft === savedText} className={action} onClick={() => {
            const kept = keepDraft(draft)
            setMessage(kept ? '' : zh ? '无法在此窗口保留草稿，请保留此页。' : 'This window could not keep the draft. Keep the page open.')
          }}>{zh ? '在此窗口保留草稿' : 'Keep draft in this window'}</button>
          <button type="button" disabled={pending} className={action} onClick={discardDraft}>{zh ? '放弃草稿' : 'Discard draft'}</button>
        </div>
      </div>}
      {message && <p role="status" className="mt-2 text-sm">{message}</p>}
    </form>
    <details className="mb-6 border-y border-line py-1">
      <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium">{zh ? '文字保存授权' : 'Text storage permission'}</summary>
      <div className="me-reading pb-4"><TextStoragePermission sessionId={view.session.id} onUnauthorized={onUnauthorized} /></div>
    </details>
    <section aria-labelledby="mini-list"><div className="flex items-center justify-between">
      <h2 id="mini-list" className="font-serif text-xl">{zh ? '已保存的记录' : 'Saved records'}</h2>
      <button type="button" className={action} onClick={reload}>{zh ? '刷新' : 'Refresh'}</button>
    </div>
    <label htmlFor="mini-search" className="sr-only">{zh ? '搜索我的记录' : 'Search my records'}</label>
    <input id="mini-search" type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder={zh ? '搜索我的记录' : 'Search my records'}
      className="my-3 min-h-11 w-full rounded-xl border border-line bg-paper px-3 text-base" />
    {readStatus === 'loading' ? <p role="status">{zh ? '正在读取记录…' : 'Loading records…'}</p>
      : readStatus === 'error' ? <p role="status" className="leading-relaxed">{notice ?? (zh ? '暂时无法读取记录，请检查文字保存授权或刷新重试。' : 'Records could not be loaded. Check permission or refresh.')}</p>
      : !matches.length ? <p role="status" className="text-ink-soft">{keyword ? zh ? '没有找到匹配的记录。' : 'No matching records.' : zh ? '还没有文字记录。' : 'No text records yet.'}</p>
      : <ul>{matches.map(post => <li key={post.serverId} className="border-b border-line py-4">
        <time dateTime={new Date(post.at).toISOString()} className="text-xs text-ink-soft">{new Date(post.at).toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'short' })}</time>
        <p className="mt-2 whitespace-pre-wrap break-words text-base leading-relaxed">{post.text}</p>
      </li>)}</ul>}
    </section>
  </div>
}
