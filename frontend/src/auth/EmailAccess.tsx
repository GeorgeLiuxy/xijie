import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { parseAccountIdentifier } from '../../../backend/services/identity/src/account-identifier'
import { newAccountPasswordError } from '../../../backend/services/identity/src/account-password-policy'
import { accountError, RecoveryReceipt } from './AccountAccess'
import { passwordField } from './PasswordSetup'
import { VerificationHelp } from './VerificationHelp'
import type { AccountAction, AccountResult, PasswordService } from './password'

const inputStyle = 'min-w-0 w-full min-h-13 rounded-2xl px-4 text-base bg-(--ely-glass) border border-(--ely-stroke) outline-none focus:border-(--color-sky-deep)'
const primary = 'auth-primary btn-dark min-h-13 w-full rounded-2xl px-4 font-semibold'
const secondary = 'auth-accent min-h-11 text-sm'

function useEmailForm(service:PasswordService, zh:boolean, onBusy:(busy:boolean)=>void, onTermsChanged?:()=>void) {
  const [error,setError] = useState('')
  const [busy,setBusy] = useState(false)
  const [until,setUntil] = useState(0)
  const [now,setNow] = useState(Date.now)
  const active = useRef<AbortController | undefined>(undefined)
  const retry = useRef<{key:string;signature:string}|undefined>(undefined)
  const events = useRef({onBusy,onTermsChanged})
  events.current = {onBusy,onTermsChanged}
  const seconds = Math.max(0,Math.ceil((until-now)/1000))
  useEffect(()=>{
    if (!seconds) return
    const timer = window.setInterval(()=>setNow(Date.now()),1000)
    return ()=>window.clearInterval(timer)
  },[seconds>0])
  useEffect(()=>()=>{active.current?.abort();events.current.onBusy(false)},[])
  async function run(input:AccountAction, done:(result:AccountResult)=>void, failed?:(code?:string)=>string|undefined) {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    const signature=JSON.stringify(input)
    if (retry.current?.signature!==signature) retry.current={key:crypto.randomUUID(),signature}
    setError(''); setBusy(true); events.current.onBusy(true)
    try {
      const result = await service.account(input,retry.current.key,controller.signal)
      if (controller.signal.aborted) return
      retry.current=undefined
      if (result.status==='sent') {
        const time=Date.now();setNow(time);setUntil(time+60000)
      }
      done(result)
    } catch(error) {
      if(controller.signal.aborted) return
      const {code,status} = error as {code?:string;status?:number}
      if(status && status<500) retry.current=undefined
      if(code==='TERMS_CHANGED') events.current.onTermsChanged?.()
      setError(failed?.(code) ?? accountError(error,zh))
    } finally {
      if(!controller.signal.aborted) {active.current=undefined;setBusy(false);events.current.onBusy(false)}
    }
  }
  function edit(){retry.current=undefined;setError('')}
  return {error,setError,busy,seconds,run,edit,clearCooldown:()=>setUntil(0)}
}

function CodeField({zh,value,onChange,busy}:{zh:boolean;value:string;onChange:(code:string)=>void;busy:boolean}) {
  const label=zh?'邮箱验证码':'Email code'
  return <input name="code" type="text" inputMode="numeric" maxLength={6} autoComplete="one-time-code" className={inputStyle}
    value={value} onChange={event=>onChange(event.target.value.replace(/\D/g,''))} readOnly={busy} aria-label={label} placeholder={label}/>
}

export function EmailAccess({service,zh,purpose,agreement,acceptedTerms,canProceed,onTermsChanged,canRegister,allowLink=true,
  initialEmail,onPassword,onOtherMethod,onBackStep,onBusy,onSuccess}:{
  service:PasswordService;zh:boolean;purpose:'sign_in'|'switch';agreement:ReactNode;acceptedTerms?:string
  canProceed:()=>boolean;onTermsChanged:()=>void;canRegister:boolean;allowLink?:boolean;initialEmail:string
  onPassword:()=>void;onOtherMethod:()=>void;onBackStep:(back?:()=>boolean)=>void;onBusy:(busy:boolean)=>void;onSuccess:()=>void
}) {
  const [email,setEmail]=useState(initialEmail)
  const [code,setCode]=useState('')
  const [ticket,setTicket]=useState('')
  const [phase,setPhase]=useState<'email'|'code'|'choice'|'link'|'unavailable'>('email')
  const [identifier,setIdentifier]=useState('')
  const [password,setPassword]=useState('')
  const [visible,setVisible]=useState(false)
  const [receipt,setReceipt]=useState('')
  const passwordId=useId()
  useEffect(()=>{if(receipt)onBusy(true)},[receipt])
  const {error,setError,busy,run,edit,seconds,clearCooldown}=useEmailForm(service,zh,onBusy,onTermsChanged)
  function startOver() {edit();setTicket('');setCode('');setPassword('');setPhase('email')}
  useEffect(()=>{
    onBackStep(()=>{
      if (busy || receipt) return true
      if (phase==='email' || phase==='unavailable') return false
      if (phase==='link') {edit();setPassword('');setPhase('choice')}
      else startOver()
      return true
    })
    return ()=>onBackStep(undefined)
  },[phase,busy,receipt])
  function send() {
    const parsed=parseAccountIdentifier(email)
    if (parsed?.method!=='email') {setError(zh?'请填写有效的邮箱地址。':'Enter a valid email address.');return}
    if(!canProceed() || !acceptedTerms || seconds) return
    void run({action:'email-code',body:{identifier:parsed.identifier,purpose:'login'}},()=>{
      setEmail(parsed.identifier);setCode('');setPhase('code')
    })
  }
  function submit() {
    if(phase==='unavailable') return
    if(phase==='email'){send();return}
    if(!canProceed() || !acceptedTerms) return
    const body={identifier:email,purpose,acceptedTerms}
    let action:AccountAction
    if(phase==='code'){
      if(!/^\d{6}$/.test(code)){setError(zh?'请输入 6 位邮箱验证码。':'Enter your six-digit email code.');return}
      action={action:'email-login',body:{...body,code}}
    }else if(phase==='choice'){
      if(!canRegister)return
      action={action:'email-create',body:{...body,ticket}}
    }else{
      if (!allowLink || parseAccountIdentifier(identifier)?.method!=='account' || !password){setError(zh?'请输入原西界账号和密码。':'Enter your existing Elynear ID and password.');return}
      action={action:'email-link',body:{...body,ticket,accountIdentifier:identifier.trim(),password}}
    }
    void run(action,result=>{
      setCode(''); setPassword('')
      if(result.status==='choice' && result.ticket){setTicket(result.ticket);setPhase('choice')}
      else if(result.recoveryCode){setTicket('');setReceipt(result.recoveryCode)}
      else onSuccess()
    },failure=>{
      if(failure==='AUTH_EMAIL_SIGNIN_UNAVAILABLE'){
        setCode('');setTicket('');setPassword('');setIdentifier('');setPhase('unavailable')
        return ''
      }
      if(phase!=='code' && (failure==='INVALID_CODE' || failure==='AUTH_INVALID_CODE' || failure==='AUTH_CHALLENGE_EXPIRED')){
        startOver();clearCooldown()
        return zh?'邮箱验证已过期。请重新接收验证码。':'Email verification expired. Request a new code.'
      }
      if(failure==='AUTH_IDENTIFIER_TAKEN' || failure==='IDENTIFIER_UNAVAILABLE'){
        startOver();clearCooldown()
        return zh?'该邮箱或原账号已有绑定，请使用原来的方式登录。':'The email or account is already linked. Sign in with your original method.'
      }
      if(failure==='AUTH_INVALID_CREDENTIALS' && phase==='code') return zh?'未能验证这个邮箱，请重新获取验证码。':'We couldn’t verify this email. Request a new code.'
    })
  }
  const copy=zh?{
    email:'使用邮箱继续',code:'查看你的邮箱',choice:'这个邮箱还没有关联西界账号',link:'绑定已有西界账号',
    send:'发送验证码',verify:'验证并继续',create:'创建新账号',bind:'验证并绑定',change:'更换邮箱',usePassword:'使用密码登录',
  }:{
    email:'Continue with email',code:'Check your email',choice:'This email isn’t linked to an account yet',link:'Link your existing Elynear account',
    send:'Send code',verify:'Verify and continue',create:'Create a new account',bind:'Verify and link',change:'Change email',usePassword:'Use a password',
  }
  if(receipt) return <RecoveryReceipt zh={zh} value={receipt} created passwordless onDone={onSuccess}/>
  if(phase==='unavailable') return <section className="auth-account grid gap-3">
    <h3 className="auth-step-heading text-center" role="status">{zh?'暂时无法通过邮箱登录':'Email sign-in is unavailable'}</h3>
    <button type="button" className={primary} onClick={onOtherMethod}>{zh?'查看登录方式':'View sign-in options'}</button>
    <button type="button" className={secondary} onClick={onPassword}>{copy.usePassword}</button>
    <VerificationHelp zh={zh} mode="sign-in"/>
  </section>
  return <section className="auth-account" aria-busy={busy}>
    <h3 className="auth-step-heading mb-4 text-center">{copy[phase]}</h3>
    <form className="auth-account-form grid gap-3" onSubmit={e=>{e.preventDefault();submit()}} noValidate>
      {phase==='email' ? <input name="email" type="email" autoComplete="email" inputMode="email" autoCapitalize="none" autoCorrect="off"
        spellCheck={false} maxLength={254} className={inputStyle} readOnly={busy} aria-label={zh?'邮箱':'Email'} placeholder={zh?'邮箱':'Email'}
        value={email} onChange={e=>{edit();clearCooldown();setEmail(e.target.value)}}/>
      :<p className="auth-secondary text-sm wrap-anywhere">{phase==='code' ? (zh?'验证码已发送至 ':'We sent a code to ') : ''}<bdi>{email}</bdi></p>}
      {phase==='code' && <>
        <CodeField zh={zh} value={code} onChange={v=>{edit();setCode(v)}} busy={busy}/>
        <button type="button" className={secondary} disabled={busy||!!seconds} onClick={send}>{seconds?(zh?'重新发送 · ':'Resend in ')+seconds+'s':zh?'重新发送验证码':'Resend code'}</button>
      </>}
      {phase==='choice' && <p className="auth-secondary text-sm">{allowLink
        ? zh?'如果你已经有 TA 或回忆，可以绑定原西界账号。':'If you already have a companion or memories, link your existing Elynear account.'
        : zh?'已有 TA 或回忆？请使用原来的方式登录。':'Already have a companion or memories? Use your original sign-in method.'}</p>}
      {phase==='link' && <>
        <input name="accountIdentifier" autoComplete="username" autoCorrect="off" autoCapitalize="none" spellCheck={false}
          className={inputStyle} maxLength={254} readOnly={busy} placeholder={zh?'原西界账号':'Existing Elynear ID'} aria-label={zh?'原西界账号':'Existing Elynear ID'}
          value={identifier} onChange={e=>{edit();setIdentifier(e.target.value)}}/>
        {passwordField({id:passwordId,name:'password',autoComplete:'current-password',className:inputStyle,'aria-label':zh?'原账号密码':'Existing password',placeholder:zh?'原账号密码':'Existing password',
          value:password,readOnly:busy,onChange:e=>{edit();setPassword(e.target.value)}},visible?zh?'隐藏密码':'Hide password':zh?'显示密码':'Show password',visible,()=>setVisible(!visible))}
      </>}
      {error && <p role="alert" className="auth-inline-error">{error}</p>}
      {(phase!=='choice' || canRegister) && <button type="submit" disabled={busy || phase==='email' && !!seconds} className={primary}>
        {busy ? zh?'处理中…':'Please wait…' : phase==='email' && seconds ? (zh?'重新发送 · ':'Resend in ')+seconds+'s' : phase==='email'?copy.send:phase==='code'?copy.verify:phase==='choice'?copy.create:copy.bind}
      </button>}
      {phase==='choice' && allowLink && <button type="button" className={secondary} disabled={busy} onClick={()=>{edit();setPhase('link')}}>{copy.link}</button>}
      {phase==='choice' && <button type="button" className={secondary} disabled={busy} onClick={onOtherMethod}>{zh?'使用其他方式登录':'Use another sign-in method'}</button>}
      {phase==='link' && <button type="button" className={secondary} disabled={busy} onClick={()=>{edit();setPassword('');setPhase('choice')}}>{zh?'返回':'Back'}</button>}
      {phase==='email' ? <button type="button" className={secondary} disabled={busy} onClick={onPassword}>{copy.usePassword}</button>
        : <button type="button" className={secondary} disabled={busy} onClick={startOver}>{copy.change}</button>}
      {(phase==='email' || !acceptedTerms) && agreement}
    </form>
  </section>
}

export function EmailProof({service,zh,email,setup=false,onBusy,onVerified}:{
  service:PasswordService;zh:boolean;email?:string;setup?:boolean;onBusy:(busy:boolean)=>void;onVerified:()=>void
}) {
  const [code,setCode]=useState('')
  const [password,setPassword]=useState('')
  const [visible,setVisible]=useState(false)
  const [sent,setSent]=useState(false)
  const [receipt,setReceipt]=useState('')
  const passwordId=useId()
  useEffect(()=>{if(receipt)onBusy(true)},[receipt])
  const {error,setError,busy,seconds,edit,run}=useEmailForm(service,zh,onBusy)
  function submit(){
    if(!/^\d{6}$/.test(code)){setError(zh?'请输入 6 位邮箱验证码。':'Enter your six-digit email code.');return}
    const issue=setup && newAccountPasswordError(password)
    if(issue){setError(accountError({code:issue},zh));return}
    const input:AccountAction=setup ? {action:'email-set-password',body:{code,password}} : {action:'email-reauthenticate',body:{code}}
    void run(input,result=>{
      setPassword('');setCode('')
      if(result.recoveryCode)setReceipt(result.recoveryCode)
      else onVerified()
    })
  }
  if(receipt) return <RecoveryReceipt zh={zh} value={receipt} created={false} onDone={onVerified}/>
  return <form className="me-account-form grid gap-3" onSubmit={e=>{e.preventDefault();submit()}} noValidate>
    {email && <p className="me-reading wrap-anywhere"><bdi>{email}</bdi></p>}
    <button type="button" className="me-secondary btn-ghost" disabled={busy||!!seconds} onClick={()=>void run({
      action:setup?'email-set-code':'email-reauth-code',body:{},
    },()=>{setSent(true);setCode('')})}>{seconds ? (zh?'重新发送 · ':'Resend in ')+seconds+'s' : sent ? zh?'重新发送验证码':'Resend code' : zh?'获取邮箱验证码':'Send an email code'}</button>
    {sent && <>
      <CodeField zh={zh} value={code} onChange={v=>{edit();setCode(v)}} busy={busy}/>
      {setup && <>
        {passwordField({id:passwordId,name:'password',autoComplete:'new-password',className:inputStyle,value:password,readOnly:busy,'aria-label':zh?'新密码':'New password',placeholder:zh?'设置新密码':'New password',
          onChange:e=>{edit();setPassword(e.target.value)}},visible?zh?'隐藏密码':'Hide password':zh?'显示密码':'Show password',visible,()=>setVisible(!visible))}
        <p className="me-reading">{zh?'设置后请重新登录，可继续使用邮箱验证码。':'Sign in again after setting your password. Email codes will still work.'}</p>
      </>}
      <button type="submit" className="me-primary btn-dark" disabled={busy}>{setup?zh?'设置密码':'Set password':zh?'验证身份':'Verify identity'}</button>
    </>}
    {error && <p role="alert" className="auth-inline-error">{error}</p>}
  </form>
}
