import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Copy, Check } from '@phosphor-icons/react'
import { PasswordSetup, passwordField } from './PasswordSetup'
import { nationalPhoneInput, phoneInputError } from './phoneNumber'
import { passwordFailure, type AccountAction, type PasswordService } from './password'
import type { AccountChannel } from './loginPolicy'
import { parseAccountIdentifier } from '../../../backend/services/identity/src/account-identifier.ts'
import { newAccountPasswordError } from '../../../backend/services/identity/src/account-password-policy.ts'

export type AccountStep = 'login' | 'register' | 'recover'
type Props = {
  zh: boolean
  service: PasswordService
  onBusy: (busy: boolean) => void
} & ({
  step: AccountStep
  purpose: 'sign_in' | 'switch'
  channels: AccountChannel[]
  canRegister: boolean
  agreement: ReactNode
  canProceed: () => boolean
  acceptedTerms?: string
  onTermsChanged: () => void
  onStep: (step: AccountStep) => void
  onSuccess: () => void
  phone?: {dial:string; picker:ReactNode; reset:boolean}
  initialIdentifier?:string
  onUseSms?: (nationalNumber:string) => void
  onUseEmail?: (email:string)=>void
} | {
  step: 'change'
  identifier: string
})

export function accountError(error: unknown, zh: boolean) {
  if ((error as {code?:string})?.code === 'AUTH_GOOGLE_SIGN_IN_REQUIRED') {
    return zh ? '这个邮箱对应的西界账号使用 Google 登录。请返回登录方式，选择 Google。' : 'Your Elynear account uses Google sign-in. Return to sign-in options and choose Google.'
  }
  switch ((error as {code?: string})?.code) {
    case 'AUTH_IDENTIFIER_TAKEN':
    case 'IDENTIFIER_UNAVAILABLE':
      return zh ? '这个账号无法注册，请尝试登录或换一个账号。' : 'This identifier is unavailable. Sign in or try a different one.'
    case 'AUTH_INVALID_CREDENTIALS':
    case 'INVALID_CREDENTIALS':
    case 'AUTH_CREDENTIALS_INVALID':
      return zh ? '账号或密码不正确，请重新输入。' : 'Incorrect account or password. Try again.'
    case 'INVALID_ARGUMENT':
    case 'INVALID_IDENTIFIER':
      return zh ? '请检查账号和输入内容后重试。' : 'Check the account and other fields, then try again.'
    case 'AUTH_PASSWORD_POLICY_REJECTED':
    case 'WEAK_PASSWORD':
      return zh ? '请使用 8 至 128 个字符，可包含空格。' : 'Use 8–128 characters. Spaces are allowed.'
    case 'AUTH_PASSWORD_TOO_COMMON':
      return zh ? '这个密码太容易猜，请换一个。' : 'This password is too easy to guess. Choose a different one.'
    case 'AUTH_INVALID_CODE':
    case 'INVALID_CODE':
      return zh ? '验证码或恢复码无效，请检查后重试。' : 'Invalid or expired code. Check it and try again.'
    case 'REGISTRATION_CLOSED':
    case 'AUTH_REGISTRATION_CLOSED':
      return zh ? '新用户注册已暂停，已有账号可直接登录。' : 'Registration is paused. Existing accounts can still sign in.'
    case 'INVITATION_REQUIRED':
      return zh ? '请先打开有效的邀请链接，再继续注册。' : 'Open a valid invitation link before registering.'
    case 'CONFLICT':
      return zh ? '账号状态已变化，请返回后重试。' : 'Your account status changed. Go back and try again.'
    default: return passwordFailure(error, zh)
  }
}

function CopyableCode({zh,kind,value}: {zh:boolean;kind:'account'|'recovery';value:string}) {
  const [copied, setCopied] = useState<boolean>()
  const label=kind==='account' ? zh?'西界账号':'Elynear ID' : zh?'恢复码':'Recovery code'
  const copyLabel=zh?'复制'+label:kind==='account'?'Copy Elynear ID':'Copy recovery code'
  async function copy() {
    try { await navigator.clipboard.writeText(value); setCopied(true) }
    catch { setCopied(false) }
  }
  return <div className="rounded-2xl bg-(--color-cloud) px-4 pt-3 text-center">
    <p className="auth-secondary text-sm">{label}</p>
    <code dir="ltr" className="block select-all font-mono text-base leading-7 tracking-wide wrap-anywhere">{value}</code>
    <button type="button" className="inline-flex min-h-11 items-center gap-2 text-(--color-sky-deep)" onClick={()=>void copy()}>
      {copied ? <Check size={18}/> : <Copy size={18}/>}{copied ? zh ? '已复制' : 'Copied' : copyLabel}
    </button>
    {copied === false && <p role="status">{zh ? '请长按上方文字复制。' : 'Press and hold the text to copy it.'}</p>}
  </div>
}

export function RecoveryReceipt({ zh, value, identifier, created, passwordless=false, onDone }: {zh:boolean; value:string; identifier?:string; created:boolean; passwordless?:boolean; onDone:()=>void}) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { heading.current?.focus() }, [])
  return <div className="auth-account-receipt grid gap-4">
    <h3 ref={heading} tabIndex={-1} className="auth-step-heading outline-none">
      {identifier ? zh ? '账号已创建' : 'Your account is ready' : created ? zh ? '保存你的恢复码' : 'Save your recovery code' : zh ? '保存新的恢复码' : 'Save your new recovery code'}
    </h3>
    <p>{passwordless ? zh?'账号已创建。下次登录时，使用邮箱验证码即可。':'Your account is ready. Sign in with an email code next time.'
      : identifier ? zh ? '下次登录时，输入这个西界账号和刚设置的密码。' : 'Next time, sign in with this Elynear ID and the password you just set.' : created
      ? zh ? '账号已创建。忘记密码时，可用这个恢复码重新设置密码。' : 'Your account is ready. Use this code to reset a forgotten password.'
      : zh ? '密码已更新，旧恢复码已失效。请用新密码重新登录。' : 'Password updated. Your old code is no longer valid. Sign in again with your new password.'}</p>
    {identifier && <CopyableCode zh={zh} kind="account" value={identifier}/>}
    <CopyableCode zh={zh} kind="recovery" value={value}/>
    <p className="text-sm text-(--color-ink-soft)">{passwordless
      ? zh?'如无法接收邮件，可使用恢复码找回账号。此码仅显示一次。':'Keep this code to recover your account if you lose access to email. It is shown only once.'
      : zh ? '忘记密码时可使用恢复码。恢复码仅显示一次，请妥善保存。' : 'Use this code if you forget your password. It is shown only once. Keep it somewhere safe.'}</p>
    <button type="button" className="auth-primary btn-dark min-h-13 w-full rounded-2xl font-semibold" onClick={onDone}>
      {zh ? '已保存，继续' : 'I’ve saved it, continue'}
    </button>
  </div>
}

export function AccountAccess(props: Props) {
  const {step, zh, service} = props
  const changing = step === 'change'
  const login = step === 'login'
  const registering = step === 'register'
  const recovering = step === 'recover'
  const [identifier, setIdentifier] = useState(changing ? props.identifier : props.initialIdentifier ?? '')
  const [password, setPassword] = useState('')
  const [oldPassword, setOldPassword] = useState('')
  const [visible, setVisible] = useState(false)
  const [oldVisible, setOldVisible] = useState(false)
  const [code, setCode] = useState('')
  const [byRecoveryCode, setByRecoveryCode] = useState(false)
  const [recoverPhone,setRecoverPhone] = useState(false)
  const [sent, setSent] = useState<{target:string; until:number}>()
  const [now, setNow] = useState(Date.now)
  const [receipt, setReceipt] = useState<{code:string;identifier?:string}>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<'send'|'submit'>()
  const pending = useRef<AbortController | undefined>(undefined)
  const key = useRef<{action: AccountAction['action']; value: string} | undefined>(undefined)
  const current = useRef(props)
  current.current = props
  const id = useId()
  const username = identifier.trim()
  const dial = !changing ? props.phone?.dial : undefined
  const phoneNumber = /^\+?\d+$/.test(nationalPhoneInput('',username))
  const supportsPhone = !changing && !!props.phone && (login || recovering && props.phone.reset)
  const mobile = supportsPhone && phoneNumber
  const phone = nationalPhoneInput(dial??'',username)
  const supportsEmail = !changing && props.channels.includes('email')
  const supportsName = !changing && props.channels.includes('account')
  const assigned = registering && supportsName && !supportsEmail
  const email = supportsEmail && (registering || username.includes('@') || !supportsName && !mobile)
  const emailCode = email && (registering || recovering && !byRecoveryCode)
  const target = step + ':' + username.toLowerCase()
  const delay = sent?.target === target ? Math.max(0, Math.ceil((sent.until - now) / 1000)) : 0
  const emailLabel = zh ? '邮箱' : 'Email'
  const accountLabel = zh ? '西界账号' : 'Elynear ID'
  const label = supportsPhone && supportsEmail ? zh ? '手机号或邮箱' : 'Phone number or email'
    : supportsPhone ? zh ? '手机号' : 'Phone number' : supportsEmail ? emailLabel : accountLabel
  const title = login ? zh ? '欢迎回来' : 'Welcome back' : registering ? zh ? '创建西界账号' : 'Create an Elynear account' :
    recovering ? zh ? '找回密码' : 'Reset your password' : zh ? '修改密码与恢复码' : 'Change password and recovery code'

  useEffect(() => () => {
    pending.current?.abort()
    current.current.onBusy(false)
  }, [])
  useEffect(() => {
    if (!delay) return
    const interval = window.setInterval(() => setNow(Date.now()),1000)
    return () => window.clearInterval(interval)
  }, [delay > 0])
  useEffect(() => {
    setVisible(false); setPassword(''); setCode(''); setError(''); setByRecoveryCode(false)
    key.current = undefined
  }, [step])
  useEffect(()=>{key.current=undefined},[dial,changing ? undefined : props.acceptedTerms])
  function edit() {
    setError('')
    key.current = undefined
  }

  async function submit(send = false) {
    if (pending.current || receipt) return
    if (mobile) {
      const issue = phoneInputError(dial??'',phone,zh)
      if (issue) {setError(issue.text);return}
      if (recovering) {setRecoverPhone(true);return}
    } else if (!changing && !assigned) {
      const parsed = parseAccountIdentifier(username)
      if (!registering && phoneNumber && !supportsPhone) {
        if (props.onUseSms) {
          setError(zh ? '手机号暂不支持密码验证，请使用短信验证码登录。' : 'Use SMS verification to sign in with this phone number.')
        } else {
          setError(zh ? '手机号密码验证尚未开放，请使用'+(supportsEmail ? '已绑定的邮箱。' : '你的西界账号。')
            : 'Phone verification is unavailable. Use your '+(supportsEmail ? 'linked email.' : 'Elynear ID.'))
        }
        return
      }
      if (parsed?.method==='email' && !supportsEmail) {
        setError(zh?'邮箱登录尚未开放，请使用你的西界账号。':'Email sign-in is unavailable. Use your Elynear ID.')
        return
      }
      if (!parsed || (email ? parsed.method !== 'email' : parsed.method !== 'account' || !supportsName)) {
        setError(email ? zh ? '请填写有效的邮箱地址。' : 'Enter a valid email address.' :
          zh ? '请输入有效的'+label+'。' : 'Enter a valid '+label.toLowerCase()+'.')
        return
      }
    }
    if (!send) {
      if (login && !password) {setError(zh?'请输入密码。':'Enter your password.');return}
      const code = login ? undefined : newAccountPasswordError(password)
      if (code) {setError(accountError({code},zh));return}
    }
    if (!send && (recovering || emailCode) && !(emailCode ? /^\d{6}$/.test(code.trim()) : /^[a-f0-9]{32}$/i.test(code.replace(/[\s-]/g,'')))) {
      setError(emailCode ? zh ? '请输入 6 位邮箱验证码。' : 'Enter your six-digit email code.' : zh ? '请输入保存的完整恢复码。' : 'Enter the full recovery code you saved.'); return
    }
    if ((login || registering) && (!props.canProceed() || !props.acceptedTerms)) return
    let input: AccountAction
    if (send) {
      if (!emailCode || delay) return
      input = {action:'email-code',body:{identifier:username,purpose:registering?'register':'recover'}}
    } else if (changing) {
      if (!oldPassword) {setError(zh?'请输入当前密码。':'Enter your current password.');return}
      input = {action:'change',body:{currentPassword:oldPassword,password}}
    } else if (recovering) input = {action:'recover',body:{identifier:username,code:code.trim(),password}}
    else if (registering) input = {action:'register',body:{password,acceptedTerms:props.acceptedTerms!,...(assigned?{}:{identifier:username,code:code.trim()})}}
    else input = {action:'login',body:{identifier:username,password,acceptedTerms:props.acceptedTerms!,purpose:props.purpose}}

    const controller = new AbortController()
    pending.current = controller
    if (key.current?.action !== input.action) key.current = {action:input.action,value:crypto.randomUUID()}
    props.onBusy(true); setError(''); setBusy(send?'send':'submit'); setVisible(false); setOldVisible(false)
    let keep = false
    try {
      const result = mobile && input.action==='login'
        ? await service.signIn({dial:dial??'',phone,password,acceptedTerms:input.body.acceptedTerms,purpose:input.body.purpose},key.current.value,controller.signal)
        : await service.account(input,key.current.value,controller.signal)
      if (controller.signal.aborted) return
      key.current = undefined
      if (input.action === 'email-code') {
        const time=Date.now()
        setSent({target,until:time+60000}); setNow(time)
      } else {
        setPassword(''); setOldPassword(''); setCode('')
        keep = true
        if ('recoveryCode' in result && result.recoveryCode) setReceipt({code:result.recoveryCode,identifier:result.assignedIdentifier})
        else if (props.step === 'login') props.onSuccess()
      }
    } catch (e) {
      if (controller.signal.aborted) return
      const failure=e as {code?:string;status?:number}
      if(failure.status && failure.status < 500) key.current=undefined
      if (failure.code==='TERMS_CHANGED' && !changing) props.onTermsChanged()
      setError(accountError(e,zh))
    } finally {
      if (!controller.signal.aborted) {
        pending.current=undefined
        setBusy(undefined)
        if (!keep) current.current.onBusy(false)
      }
    }
  }

  if (mobile && recovering && recoverPhone && props.phone?.reset) return <PasswordSetup service={service} mode="reset" variant="auth"
    initial={{dial:dial??'',phone}} onBusyChange={props.onBusy} onBack={()=>props.onStep('login')} onComplete={()=>props.onStep('login')}/>
  if (receipt) return <RecoveryReceipt zh={zh} created={registering} value={receipt.code} identifier={receipt.identifier} onDone={()=>{
    if (changing) { void service.changed(); return }
    if (registering) { props.onSuccess(); return }
    setReceipt(undefined); props.onBusy(false); props.onStep('login')
  }}/>
  const inputStyle = 'min-w-0 w-full min-h-13 rounded-2xl px-4 text-base bg-(--ely-glass) border border-(--ely-stroke) outline-none focus:border-(--color-sky-deep)'
  const newPassword = login ? zh ? '密码' : 'Password' : zh ? '设置新密码' : 'New password'
  return <section className="auth-account" aria-busy={!!busy} aria-label={title}>
    <h3 className="auth-step-heading mb-4 text-center">{title}</h3>
    <form className="auth-account-form grid gap-3" onSubmit={event=>{event.preventDefault();void submit()}} noValidate>
      {changing ? <>
        <p className="text-sm wrap-anywhere">{props.identifier}</p>
        <input type="hidden" autoComplete="username" value={props.identifier}/>
        {passwordField({id:id+'-old',name:'currentPassword','aria-label':zh?'当前密码':'Current password',placeholder:zh?'当前密码':'Current password',autoComplete:'current-password',value:oldPassword,readOnly:!!busy,className:inputStyle,onChange:e=>{edit();setOldPassword(e.target.value)}},oldVisible?zh?'隐藏当前密码':'Hide current password':zh?'显示当前密码':'Show current password',oldVisible,()=>setOldVisible(!oldVisible))}
      </> : assigned ? <p className="auth-secondary text-sm">{zh?'设置密码后，会为你生成一个西界账号。':'Set a password to receive your Elynear ID.'}</p> : <>
        <div className="flex min-w-0 items-center gap-2">
        {mobile && props.phone?.picker}
        <input name="identifier" key="identifier" aria-label={label} autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false}
          type={email && (registering || !supportsName && !supportsPhone)?'email':'text'} inputMode={mobile?'tel':supportsEmail?'email':'text'}
          value={identifier} readOnly={!!busy} placeholder={label} maxLength={254} className={inputStyle}
          onChange={e=>{edit();setIdentifier(e.target.value);setCode('');setByRecoveryCode(false)}}/>
        </div>
        {recovering && email && <button type="button" className="auth-accent min-h-11 text-sm" disabled={!!busy}
          onClick={()=>{edit();setByRecoveryCode(!byRecoveryCode);setCode('')}}>{byRecoveryCode?zh?'改用邮箱验证码':'Use email code':zh?'使用恢复码':'Use recovery code'}</button>}
        {(recovering && !mobile || emailCode) && <div className="flex min-w-0 items-center gap-2">
          <input className={inputStyle} name="code" value={code} readOnly={!!busy} spellCheck={false} autoCapitalize="none"
            autoComplete="one-time-code" inputMode={emailCode?'numeric':'text'} maxLength={emailCode?6:64}
            placeholder={emailCode?zh?'邮箱验证码':'Email code':zh?'恢复码':'Recovery code'} aria-label={emailCode?zh?'邮箱验证码':'Email code':zh?'恢复码':'Recovery code'}
            onChange={e=>{edit();setCode(e.target.value)}}/>
          {emailCode && <button type="button" className="auth-accent min-h-11 shrink-0 px-1 text-sm" disabled={!!busy || !!delay} onClick={()=>void submit(true)}>{delay ? delay+'s' : busy==='send'?zh?'发送中…':'Sending…':zh?'发送验证码':'Send code'}</button>}
        </div>}
        {emailCode && sent?.target===target && <p role="status" className="auth-secondary text-xs">{zh?'请查看邮箱，验证码 10 分钟内有效。':'Check your email. Codes expire in 10 minutes.'}</p>}
      </>}
      {!(recovering && mobile) && passwordField({id:id+'-password',name:'password','aria-label':newPassword,autoComplete:login?'current-password':'new-password',placeholder:newPassword,readOnly:!!busy,className:inputStyle,value:password,onChange:e=>{edit();setPassword(e.target.value)}},visible?zh?'隐藏密码':'Hide password':zh?'显示密码':'Show password',visible,()=>setVisible(!visible))}
      {!login && !mobile && <p className="text-xs text-(--color-ink-soft)">{zh?'8 至 128 个字符，可包含空格。':'8–128 characters. Spaces are allowed.'}
        {changing && (zh?' 修改后将更新恢复码，所有设备都需要重新登录。':' This replaces your recovery code and signs you out everywhere.')}</p>}
      {login && <div className="flex min-h-11 flex-wrap items-center justify-end gap-x-4">
      {props.onUseEmail && !mobile && <button type="button" className="auth-accent me-auto min-h-11 text-sm" disabled={!!busy} onClick={()=>props.onUseEmail?.(username.includes('@')?username:'')}>{zh?'使用邮箱验证码':'Use an email code'}</button>}
      {props.onUseSms && <button type="button" className="auth-accent me-auto min-h-11 text-sm" disabled={!!busy} onClick={()=>props.onUseSms?.(phoneNumber?phone:'')}>{zh?'使用验证码登录':'Use a verification code'}</button>}
      {props.purpose==='sign_in' && (!mobile || props.phone?.reset) && <button type="button" className="auth-accent min-h-11 text-sm" disabled={!!busy} onClick={()=>{
        if (mobile && !props.canProceed()) return
        setRecoverPhone(mobile); props.onStep('recover')
      }}>{zh?'忘记密码？':'Forgot password?'}</button>}</div>}
      {error && <p className="auth-inline-error" role="alert">{error}</p>}
      <button type="submit" disabled={!!busy} className="auth-primary btn-dark min-h-13 w-full rounded-2xl px-4 text-base font-semibold">
        {busy==='submit'?zh?'处理中…':'Please wait…':login?zh?'登录':'Sign in':registering?zh?'创建账号':'Create account':recovering&&mobile?zh?'下一步':'Continue':zh?'更新密码':'Update password'}
      </button>
      {login && props.canRegister && props.purpose==='sign_in' && <button type="button" className="auth-accent min-h-11 text-sm" data-account-register disabled={!!busy} onClick={()=>{
        if (props.onUseEmail && !phoneNumber) {props.onUseEmail(username.includes('@')?username:'');return}
        if (props.onUseSms && !(supportsEmail && username.includes('@'))) {props.onUseSms(phoneNumber?phone:'');return}
        if (!supportsEmail || !username.includes('@')) setIdentifier('')
        props.onStep('register')
      }}>
        {zh?'还没有账号？立即注册':'New to Elynear? Create an account'}
      </button>}
      {(login || registering) && props.agreement}
    </form>
  </section>
}
