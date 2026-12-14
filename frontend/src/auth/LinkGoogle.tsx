import { useEffect, useRef, useState } from 'react'
import { GoogleLogo } from '@phosphor-icons/react'
import { accountError } from './AccountAccess'
import { EmailProof } from './EmailAccess'
import { socialFailure, type AccountAuthenticationControls, type AuthenticationMethods, type PasswordService } from './password'

type GoogleLink = NonNullable<AccountAuthenticationControls['googleLink']>

export function LinkGoogle({service, account, proof, google, zh, disabled}: {
  service:PasswordService; account:NonNullable<AuthenticationMethods['account']>; proof:AuthenticationMethods['reauthenticationMethods']
  google:GoogleLink; zh:boolean; disabled:boolean
}) {
  const [verify,setVerify] = useState(false)
  const [password,setPassword] = useState('')
  const [busy,setBusy] = useState(false)
  const [emailBusy,setEmailBusy] = useState(false)
  const [error,setError] = useState('')
  const active = useRef<AbortController | null>(null)
  useEffect(()=>()=>active.current?.abort(),[])

  async function start(withPassword = false) {
    if (active.current || disabled) return
    const controller = new AbortController()
    active.current = controller
    setBusy(true)
    setError('')
    let verifyingPassword = withPassword
    try {
      if (withPassword) {
        await service.account({action:'reauthenticate',body:{password}},crypto.randomUUID(),controller.signal)
        if (controller.signal.aborted) return
        setPassword('')
        verifyingPassword = false
      }
      await google.start(controller.signal)
      if (!controller.signal.aborted) setVerify(false)
    } catch (cause) {
      if (controller.signal.aborted) return
      if ((cause as {code?:string}).code === 'REAUTHENTICATION_REQUIRED') setVerify(true)
      else setError(verifyingPassword ? accountError(cause,zh) : socialFailure(cause,zh))
    } finally {
      active.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  if (account.googleLinked) return <div className="flex items-center gap-3 px-1 py-3 text-sm">
    <span className="me-setting-icon" aria-hidden><GoogleLogo/></span>
    <span>{zh?'已关联 Google':'Google linked'}</span>
  </div>
  if (google.pending) return <div className="me-account-form">
    <p role="status" className="me-reading">{zh?'请在浏览器中选择 Google 账号，然后返回西界。':'Choose a Google account in your browser, then return to Elynear.'}</p>
    <button type="button" className="me-secondary btn-ghost" disabled={disabled} onClick={()=>void google.cancel().catch(cause=>setError(socialFailure(cause,zh)))}>{zh?'取消关联操作':'Cancel linking'}</button>
    {error && <p role="alert">{error}</p>}
  </div>
  return <>
    <button type="button" className="me-setting-row" aria-expanded={verify} disabled={disabled||busy||emailBusy} onClick={()=>{
      if (verify) {setVerify(false);setPassword('');setError('')}
      else void start()
    }}>
      <span className="me-setting-icon" aria-hidden><GoogleLogo/></span>
      <span className="me-setting-name">{zh?'关联 Google 账号':'Link a Google account'}</span>
    </button>
    {verify && <div className="grid gap-3">
      <p className="me-reading">{zh?'先验证当前西界账号，再选择要关联的 Google 账号。':'Verify your Elynear account, then choose the Google account to link.'}</p>
      {proof.account && <form className="me-account-form" onSubmit={event=>{event.preventDefault();void start(true)}}>
        <label className="me-field"><span>{zh?'当前密码':'Current password'}</span>
          <input autoComplete="current-password" required type="password" value={password} disabled={disabled||busy||emailBusy} onChange={event=>setPassword(event.target.value)}/>
        </label>
        <button type="submit" className="me-primary btn-dark" disabled={disabled||busy||emailBusy||!password}>{zh?'验证并继续':'Verify and continue'}</button>
      </form>}
      {proof.email && <fieldset disabled={disabled||busy} className="min-w-0"><EmailProof zh={zh} service={service} email={account.email} onBusy={setEmailBusy} onVerified={()=>void start()}/></fieldset>}
    </div>}
    {error && <p role="alert" className="me-reading">{error}</p>}
  </>
}
