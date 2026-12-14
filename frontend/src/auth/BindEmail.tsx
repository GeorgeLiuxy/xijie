import {useEffect, useRef, useState} from 'react'
import {accountError} from './AccountAccess'
import type {PasswordService} from './password'
import {parseAccountIdentifier} from '../../../backend/services/identity/src/account-identifier.ts'

export function BindEmail({service, zh, identifier, onBusy, onDone}:{
  service: PasswordService; zh: boolean; identifier:string; onBusy:(busy:boolean)=>void; onDone:()=>void
}) {
  const [email,setEmail]=useState('')
  const [code,setCode]=useState('')
  const [password,setPassword]=useState('')
  const [busy,setBusy]=useState(false)
  const [sent,setSent]=useState<{email:string;until:number}>()
  const [now,setNow]=useState(Date.now)
  const [bound,setBound]=useState('')
  const [confirming,setConfirming]=useState(false)
  const [error,setError]=useState('')
  const active=useRef<AbortController | undefined>(undefined)
  const key=useRef<string | undefined>(undefined)
  const sendKey=useRef<string | undefined>(undefined)
  const target=email.trim().toLowerCase()
  const delay=sent?.email===target?Math.max(0,Math.ceil((sent.until-now)/1000)):0
  useEffect(()=>()=>{active.current?.abort();onBusy(false)},[])
  useEffect(()=>{
    if(!delay)return
    const timer=window.setInterval(()=>setNow(Date.now()),1000)
    return ()=>clearInterval(timer)
  },[delay>0])
  function edit(){
    key.current=undefined
    setError('')
  }
  async function run(send=false){
    if(active.current || bound || (send && delay))return
    if(parseAccountIdentifier(target)?.method!=='email'){
      setError(zh?'请填写有效的邮箱地址。':'Enter a valid email address.');return
    }
    if(!send&&!confirming&&(!/^\d{6}$/.test(code)||!password)){
      setError(zh?'请填写六位邮箱验证码和当前账号密码。':'Enter the six-digit code and your current password.');return
    }
    const controller=new AbortController()
    active.current=controller
    const {signal}=controller
    setBusy(true);onBusy(true);setError('')
    let readback=confirming
    try{
      if(send){
        sendKey.current??=crypto.randomUUID()
        await service.account({action:'bind-code',body:{identifier:target}},sendKey.current,signal)
        if(signal.aborted)return
        const time=Date.now()
        setSent({email:target,until:time+60000});setNow(time);setCode('');sendKey.current=undefined
        return
      }
      if(!readback){
        key.current??=crypto.randomUUID()
        await service.account({action:'bind',body:{identifier:target,code,currentPassword:password}},key.current,signal)
        if(signal.aborted)return
        readback=true
        setConfirming(true);setPassword('');setCode('');key.current=undefined
      }
      const methods=await service.authentication(signal)
      if(signal.aborted)return
      if(methods.account?.identifier!==identifier || methods.account.email?.toLowerCase()!==target)throw Error('Unexpected account')
      setBound(methods.account.email)
    }catch(e){
      if(signal.aborted)return
      const failure=e as {code?:string;status?:number}
      if(failure.status&&failure.status<500){key.current=undefined;sendKey.current=undefined}
      const taken=failure.code==='AUTH_IDENTIFIER_TAKEN'||failure.code==='CONFLICT'||failure.status===409
      setError(readback ? zh?'暂时未能核对绑定状态，请刷新确认。':'Could not confirm the linked address. Refresh to check.'
        : taken ? zh?'此邮箱无法绑定，请换一个邮箱。不同账号不会自动合并。':'Use another email address. Separate accounts cannot be merged here.'
        : accountError(e,zh))
    }finally{
      if(!signal.aborted){active.current=undefined;onBusy(false);setBusy(false)}
    }
  }
  if(bound)return <div className="grid gap-3">
    <p role="status" className="wrap-anywhere">{zh?'已绑定邮箱 ':'Email linked: '}{bound}</p>
    <button type="button" className="me-primary btn-dark" onClick={onDone}>{zh?'完成':'Done'}</button>
  </div>
  return <form className="me-account-form" onSubmit={e=>{e.preventDefault();void run()}} noValidate>
    <p className="me-reading">{zh?'验证邮箱后，可使用该邮箱找回密码。每个账号只能绑定一个邮箱。':'Verify an email to recover your password. Each account can link one address.'}</p>
    <input type="hidden" autoComplete="username" value={identifier}/>
    <label className="me-field">{zh?'邮箱':'Email'}
      <input type="email" name="email" autoComplete="email" autoCorrect="off" autoCapitalize="none" spellCheck={false}
        readOnly={busy||confirming} value={email} maxLength={254} onChange={e=>{edit();setEmail(e.target.value);setCode('');sendKey.current=undefined}}/>
    </label>
    {!confirming && <>
      <div className="flex items-end gap-2">
        <label className="me-field flex-1">{zh?'验证码':'Email code'}
          <input name="code" value={code} maxLength={6} readOnly={busy} inputMode="numeric" autoComplete="one-time-code"
            onChange={e=>{edit();setCode(e.target.value.replace(/\D/g,''))}}/>
        </label>
        <button type="button" className="me-secondary btn-ghost" disabled={busy||!!delay} onClick={()=>void run(true)}>{delay?delay+'s':zh?'发送验证码':'Send code'}</button>
      </div>
      {sent?.email===target && <p role="status" className="me-reading">{zh?'请查看邮箱，验证码 10 分钟内有效。':'Check your email. The code expires in 10 minutes.'}</p>}
      <label className="me-field">{zh?'当前密码':'Current password'}
        <input type="password" name="currentPassword" value={password} autoComplete="current-password" readOnly={busy}
          onChange={e=>{edit();setPassword(e.target.value)}}/>
      </label>
    </>}
    {error && <p className="me-reading" role="alert">{error}</p>}
    <button type="submit" className="me-primary btn-dark" disabled={busy}>{busy?zh?'处理中…':'Please wait…':confirming?zh?'刷新绑定状态':'Refresh status':zh?'验证并绑定':'Verify and link'}</button>
  </form>
}
