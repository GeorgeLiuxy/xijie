import { useCallback, useEffect, useRef, useState } from 'react'
import { isZh, LangProvider, useI18n } from '../i18n'
import { AuthFlow, type EmbeddedAuthControls } from '../shell'
import '../devicePostDraft'
import { DataRights, DeletionProgress } from './DataRights'
import { observeDeletionReceipt, readDeletionReceipt, type DeletionReceipt, type RightsContext } from './dataRightsClient'
import { type AccountAuthenticationControls } from './password'
import { useIdentitySession } from './useIdentitySession'

export default function AccountDeletionPage({ serviceEnabled }: { serviceEnabled: boolean }) {
  return <LangProvider><DeletionEntry serviceEnabled={serviceEnabled} /></LangProvider>
}

function DeletionEntry({ serviceEnabled }: { serviceEnabled: boolean }) {
  const { lang } = useI18n(), zh = isZh(lang)
  const title = zh ? '删除西界账号' : 'Delete your Xijie account'
  useEffect(() => {
    const previous = document.title
    document.title = title
    return () => { document.title = previous }
  }, [title])
  return <main className="relative mx-auto min-h-screen max-w-lg px-5 pb-12 pt-8 text-ink sm:px-8">
    <header className="border-b border-line pb-5">
      <p className="text-sm text-ink-soft">{zh ? '西界' : 'Xijie'}</p>
      <h1 className="mt-1 font-serif text-3xl font-semibold">{title}</h1>
      <p className="mt-3 leading-relaxed">{zh ? '即使已卸载西界，也可以在此使用原有账号提交注销申请。' : 'You can request deletion here with your existing account, even if you uninstalled the app.'}</p>
    </header>
    <div className="space-y-3 py-5 leading-relaxed text-ink-soft">
      <p>{zh ? '申请受理后，此账号会从所有设备退出。人物、对话、珍藏、动态和已保存的附件会随账号清理。' : 'Once accepted, this account signs out on all devices. Its characters, chats, memories, posts and saved attachments are removed.'}</p>
      <p>{zh ? '如依法需要保留部分交易记录，注销进度会说明保留范围和时间。注销无法撤销。' : 'If transaction records must be retained by law, your status will explain what is kept and for how long. Account deletion cannot be undone.'}</p>
    </div>
    {serviceEnabled ? <DeletionAccess /> : <p role="status" className="rounded-xl border border-line p-4">{zh ? '账号服务暂不可用，无法在此提交申请。' : 'The account service is unavailable. A request cannot be submitted here.'}</p>}
  </main>
}

function DeletionAccess() {
  const identity = useIdentitySession(false, 'account_deletion')
  const { lang } = useI18n(), zh = isZh(lang)
  const [showLogin, setShowLogin] = useState(() => new URLSearchParams(location.search).has('auth'))
  const [method, setMethod] = useState<'sms' | 'password'>('sms')
  const [receipt, setReceipt] = useState(readDeletionReceipt)
  const [openReceipt, setOpenReceipt] = useState<DeletionReceipt>()
  const [checking, setChecking] = useState(false)
  const check = useRef(0)
  const refresh = identity.refresh
  const recheck = useCallback(async () => {
    const turn = ++check.current
    setChecking(true)
    await refresh(true)
    if (turn === check.current) setChecking(false)
  }, [refresh])
  useEffect(() => observeDeletionReceipt(() => setReceipt(readDeletionReceipt())), [])
  useEffect(() => {
    const visible = () => { if (document.visibilityState !== 'hidden') void recheck() }
    document.addEventListener('visibilitychange', visible)
    return () => document.removeEventListener('visibilitychange', visible)
  }, [recheck])

  const { view } = identity
  const showReceipt = openReceipt && (view.kind === 'signed-out' || view.kind === 'unavailable')
  const auth: EmbeddedAuthControls = {
    deletionEntry: true, state: 'ready', providers: identity.providers, purpose: 'sign_in',
    startProvider: (provider, signal) => identity.startProvider(provider, 'sign_in', signal),
    requestCode: (dial, phone, signal) => identity.requestCode('sign_in', dial, phone, signal),
    verifyCode: identity.verifyCode, onComplete: identity.completeEmbedded,
    onRetry: () => { void recheck() }, password: identity.password, onPasswordComplete: identity.completePassword,
  }
  if (view.kind === 'checking') return <p role="status">{zh ? '正在确认登录状态…' : 'Checking sign-in status…'}</p>
  return <>
    {view.kind === 'unavailable' && <section>
      <p role="alert">{zh ? '暂时无法连接账号服务，请稍后再试。' : 'The account service is unavailable. Try again shortly.'}</p>
      <button className="me-secondary btn-ghost mt-3" disabled={checking} onClick={() => void recheck()}>{zh ? '重新连接' : 'Reconnect'}</button>
    </section>}
    {view.kind === 'signed-out' && <section>
      {identity.notice && <p role="status" className="mb-3 text-ink-soft">{identity.notice === 'cancelled'
        ? (zh ? '登录已取消。你可以重新登录。' : 'Sign-in was cancelled. You can try again.')
        : (zh ? '本次未能验证账号。请使用原来的登录方式重试。' : 'We could not verify the account. Try again with your original sign-in method.')}</p>}
      {showLogin ? <div className="relative min-h-[390px] h-[min(40rem,100dvh)] overflow-hidden rounded-2xl border border-line">
        <AuthFlow intro={false} embedded={auth} method={method} onMethodChange={setMethod}
          message={zh ? '请使用你原来登录西界的方式。' : 'Use your original Xijie sign-in method.'} />
      </div> : <button type="button" className="me-primary btn-dark" onClick={() => setShowLogin(true)}>
        {zh ? '登录原账号后继续' : 'Sign in to your existing account'}
      </button>}
    </section>}
    {view.kind === 'signed-in' && <div inert={checking}>
      {identity.notice && <p role="status" className="mb-3 text-ink-soft">{identity.notice === 'cancelled'
        ? (zh ? '已取消重新验证。你可以再次尝试。' : 'Verification was cancelled. You can try again.')
        : (zh ? '未能完成验证。请使用当前账号原来的登录方式重试。' : 'Verification did not complete. Try the original sign-in method for this account.')}</p>}
      {identity.reauthenticated > 0 && !identity.notice && <p role="status" className="mb-3 text-ink-soft">
        {zh ? '已验证当前账号。请阅读说明后再次确认注销。' : 'This account is verified. Read the details and confirm deletion again.'}
      </p>}
      <DeletionForm key={view.session.id} accountName={view.account.displayName}
        context={{ accountId: view.account.id, sessionId: view.session.id, onUnauthorized: recheck }}
        authentication={{ service: identity.password, providers: identity.providers, completed: identity.reauthenticated,
          reauthenticate: (provider, signal) => identity.startProvider(provider, 'reauthenticate', signal) }}
        logout={() => { setOpenReceipt(undefined); setShowLogin(true); void identity.perform('logout') }}
        logoutPending={!!identity.action} onDeletionAccepted={setOpenReceipt} />
    </div>}
    {receipt && !showReceipt && (view.kind === 'signed-out' || view.kind === 'unavailable') && <button className="me-secondary btn-ghost mt-4" onClick={() => setOpenReceipt(receipt)}>
      {zh ? '查看此浏览器的注销进度' : 'View deletion progress on this browser'}
    </button>}
    {showReceipt && <DeletionProgress key={openReceipt.receiptId} receipt={openReceipt} onClose={() => setOpenReceipt(undefined)} />}
  </>
}

function DeletionForm({ accountName, context, authentication, logout, logoutPending, onDeletionAccepted }: {
  accountName: string; context: RightsContext; authentication: AccountAuthenticationControls; logout: () => void; logoutPending: boolean
  onDeletionAccepted: (receipt: DeletionReceipt) => void
}) {
  const { lang } = useI18n(), zh = isZh(lang)
  const [exportOpen, setExportOpen] = useState(false)
  useEffect(() => {
    try {
      const key = 'xijie.identity.rights-return'
      const saved = JSON.parse(sessionStorage.getItem(key) ?? 'null')
      if (saved?.accountId !== context.accountId || saved.sessionId !== context.sessionId) return
      sessionStorage.removeItem(key)
      if (saved.mode === 'export') setExportOpen(true)
    } catch { /* The user can still open export here. */ }
  }, [context.accountId, context.sessionId])
  return <section className="me-reading">
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line px-4 py-2 text-ink">
      <p className="break-all">{zh ? '当前账号' : 'Current account'} <strong>{accountName}</strong></p>
      <button className="min-h-11 px-1 text-sky-deep underline disabled:opacity-50" disabled={logoutPending} onClick={logout}>
        {zh ? '换个账号' : 'Use a different account'}
      </button>
    </div>
    <details className="me-rights-disclosure" open={exportOpen} onToggle={event => setExportOpen(event.currentTarget.open)}>
      <summary>{zh ? '先导出我的资料' : 'Export my data first'}</summary>
      {exportOpen && <DataRights mode="export" context={context} authentication={authentication} />}
    </details>
    <DataRights mode="delete" context={context} authentication={authentication} onDeletionAccepted={onDeletionAccepted}
      exportHint={zh ? '如需保留资料副本，请先用上方入口导出。' : 'To keep a copy, use the export option above first.'} />
  </section>
}
