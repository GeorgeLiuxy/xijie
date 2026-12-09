import { Fragment, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import {ReportHistoryButton} from './ContentReports'
import { AppleLogo, ArrowRight, ArrowsLeftRight, GoogleLogo, Key, Compass, NotePencil, CircleNotch, MoonStars, Password as PasswordIcon, ShieldCheck, SignOut, Sun, Wallet, UserPlus, WechatLogo } from '@phosphor-icons/react'
import { useI18n, fmtClock, LANGS, COUNTRIES, initialAuthCountry, rememberAuthCountry, isZh, type WorldId } from './i18n'
import type { Theme, User } from './model'
import { WORLDS } from './worlds'
import { I, Sheet, Switch, Toast, haptic, chime, fxPrefs, useStatusTone, NightCtx, type BarTone } from './ui'
import { isNativeRuntime, useBrowserBackStep, useNativeBack } from './mobile/back'
import { ContextSheet } from './mobile/ContextSheet'
import { authorizeDemoProvider, DEMO_SMS_CODE, requestDemoSms, verifyDemoSms, type SmsChallenge } from './auth/preview'
import { IdentityRequestError, type IdentityNotice } from './auth/useIdentitySession'
import { AiTextPermission, TextStoragePermission, PersonVoiceStoragePermission, PhotoStoragePermission, PersonPhotoStoragePermission, GiftStoragePermission, GiftReturnsPermission, GiftPhotoStoragePermission, LetterStoragePermission, LetterRepliesPermission, GatherRepliesPermission, ChatPhotoStoragePermission, ChatImageRepliesPermission, WorldActionPermission, StoryBranchesPermission, OfflineLifePermission } from './auth/AiTextPermission'
import { PrivacyStatement } from './auth/PrivacyStatement'
import { LoginDocument, loginDocumentTitle, TermsDisclosure, useLoginDocumentText, type LoginDocumentKind } from './auth/LoginDocument'
import { DataRights } from './auth/DataRights'
import type { RightsContext } from './auth/dataRightsClient'
import type { SocialProvider } from './auth/nativeAuth'
import type { AccountAuthenticationControls, PasswordPolicy, PasswordService } from './auth/password'
import { socialFailure } from './auth/password'
import { PasswordLogin, PasswordSetup } from './auth/PasswordSetup'
import { nationalPhoneInput, phoneInputError } from './auth/phoneNumber'
import './auth-theme.css'
import './me.css'

// Keep the local test adapter out of service builds, even if the host loses its session.
const previewAuth = import.meta.env?.VITE_XIJIE_AUTH_MODE === 'service'
  ? null
  : { authorizeDemoProvider, DEMO_SMS_CODE, requestDemoSms, verifyDemoSms }

/* ------------------------------------------------------------------ *
 * 外壳：状态栏 · 启动（界启 / 回归）· 登录 · 标签栏 · 我
 * ------------------------------------------------------------------ */

export function StatusBar({ tone }: { tone: BarTone }) {
  const native = isNativeRuntime()
  const { lang } = useI18n()
  const [clock, setClock] = useState(() => fmtClock(lang))
  useEffect(() => {
    if (native) return
    setClock(fmtClock(lang))
    const id = window.setInterval(() => setClock(fmtClock(lang)), 15000)
    return () => clearInterval(id)
  }, [lang, native])
  if (native) return null
  return (
    <div data-preview-system-bar className={`absolute top-0 inset-x-0 z-[115] h-[44px] flex items-end justify-between px-7 pb-1 text-[13px] font-semibold pointer-events-none transition-colors duration-500 ${tone === 'light' ? 'text-pearl/90' : 'text-ink/80'}`}>
      <span>{clock}</span>
      <span className="flex items-center gap-1.5">
        <svg width="17" height="11" viewBox="0 0 17 11" fill="currentColor"><rect x="0" y="7" width="3" height="4" rx="1" /><rect x="4.5" y="4.5" width="3" height="6.5" rx="1" /><rect x="9" y="2" width="3" height="9" rx="1" /><rect x="13.5" y="0" width="3" height="11" rx="1" /></svg>
        <svg width="24" height="12" viewBox="0 0 24 12" fill="none"><rect x="0.5" y="0.5" width="20" height="11" rx="3" stroke="currentColor" opacity="0.5" /><rect x="2" y="2" width="15" height="8" rx="1.5" fill="currentColor" /><rect x="21.5" y="4" width="1.6" height="4" rx="0.8" fill="currentColor" opacity="0.5" /></svg>
      </span>
    </div>
  )
}

/** A single brand lockup stays mounted while the form beneath it changes. */
function AuthBrand({ playing = false }: { playing?: boolean }) {
  const { t } = useI18n()
  return <div className="auth-brand auth-identity">
    <div className="auth-logo" aria-hidden>
      {playing && <div className="auth-horizon">
        <div className="auth-veil" />
        <div className="auth-ray" /><div className="auth-ray" />
        <span className="auth-point" />
      </div>}
      <span className="auth-butterfly" />
    </div>
    <h1 className="auth-wordmark"><span lang="en">{t('brand.en')}</span><span lang="zh">{t('brand.cn')}</span></h1>
  </div>
}

/* ------------------------- 回归：属于你的几粒光 ------------------------- */
export function ReturnSplash({ worlds, checking = false }: { worlds: WorldId[]; checking?: boolean }) {
  if (checking) return <div className="auth-return auth-checking absolute inset-0 z-0" aria-hidden>
    <div className="auth-body"><AuthBrand /></div>
  </div>
  return (
    <div className="auth-return absolute inset-0 z-0" aria-hidden>
      <div className="absolute left-1/2 top-[44%]">
        {worlds.map((w, i) => {
          const a = ((-150 + i * (120 / Math.max(1, worlds.length - 1 || 1))) * Math.PI) / 180
          const x = Math.cos(a) * 118; const y = Math.sin(a) * 118
          return <span key={w} className="absolute h-2.5 w-2.5 -ml-[5px] -mt-[5px] rounded-full dot-fly" style={{ left: x, top: y, background: WORLDS[w].accent, boxShadow: `0 0 16px 4px ${WORLDS[w].glow}`, ['--dx' as string]: `${-x}px`, ['--dy' as string]: `${-y}px`, animationDelay: `${0.2 + i * 0.06}s`, animationDuration: '0.5s' } as React.CSSProperties} />
        })}
        <span className="auth-butterfly" />
      </div>
    </div>
  )
}

/* ============================== 登录 ============================== */
/* 界启动画与登录是同一个连续画面：光点 → 地平线 → 两道分离 → 界膜 → 西界 */
export type EmbeddedAuthControls = {
  phoneOnly?: boolean
  state: 'ready' | 'unavailable'
  providers:Record<SocialProvider,boolean>
  providerState?: 'loading' | 'ready' | 'failed'
  retryProviders?: () => void
  startProvider:(provider:SocialProvider,signal:AbortSignal,acceptedTerms?:string)=>Promise<void>
  cancelProvider?:()=>Promise<void>
  requestCode: (dial: string, phone: string, signal: AbortSignal, acceptedTerms?:string) => Promise<SmsChallenge>
  verifyCode: (challenge: SmsChallenge, code: string, signal: AbortSignal) => Promise<{ status: 'verified' | 'incorrect' | 'expired' }>
  onComplete: () => void
  onRetry: () => void
  password: PasswordService
  purpose: 'sign_in' | 'switch'
  onPasswordComplete: () => void
  providerNotice?: IdentityNotice | null
  providerPending?: boolean
  providerProgress?: 'waiting' | 'processing' | 'unconfirmed'
}

type AuthFlowProps = { intro: boolean; onTheme?: (theme: Theme) => void; onCancel?: () => void; onGuest?: () => void; onExplore?: () => void; method?: 'sms' | 'password'; onMethodChange?: (method: 'sms' | 'password') => void; message?: string } & (
  | { onDone: (user: User) => void; embedded?: never }
  | { embedded: EmbeddedAuthControls; onDone?: never }
)

function hostedNotice(notice: IdentityNotice, zh: boolean) {
  if (notice === 'cancelled') return zh ? '已取消本次授权。' : 'Authorization was cancelled.'
  if (notice === 'failed') return zh ? '授权未完成，请重试。' : 'Authorization did not complete. Try again.'
  return zh ? '账号服务暂时无法处理，请重试。' : 'The account service is unavailable. Try again.'
}

type LoginChannel = SocialProvider | 'password'
function ChannelMark({ channel, size = 27 }: { channel: LoginChannel; size?: number }) {
  const Icon = { apple: AppleLogo, wechat: WechatLogo, google: GoogleLogo, password: Key }[channel]
  return <Icon size={size} weight={channel === 'apple' || channel === 'wechat' ? 'fill' : 'regular'} aria-hidden />
}

function usePhonePolicy(embedded?: EmbeddedAuthControls) {
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ scope: string; policy: PasswordPolicy | null }>()
  const scope = embedded?.state === 'ready' ? embedded.password.scopeKey : undefined
  useEffect(() => {
    if (!embedded || scope === undefined) return
    const controller = new AbortController()
    const complete = (policy: PasswordPolicy | null) => {
      if (!controller.signal.aborted) setResult({ scope, policy })
    }
    void embedded.password.policy(controller.signal).then(complete, () => complete(null))
    return () => controller.abort()
  }, [scope, attempt])
  return {
    policy: result && result.scope === scope ? result.policy : undefined,
    retry: () => { setResult(undefined); setAttempt(n => n + 1) },
  }
}

export function AuthFlow({ intro, onDone, onTheme, onCancel, onGuest, onExplore, embedded, method: selectedMethod = 'sms', onMethodChange, message: externalMessage }: AuthFlowProps) {
  const { policy, retry: retryPhonePolicy } = usePhonePolicy(embedded)
  // Before smsEnabled was added to the response, a valid policy implied SMS support.
  const smsDisabled = !!embedded && (!policy || policy.smsEnabled === false)
  const canUsePassword = !!embedded && policy?.enabled === true
  const mainEntry = embedded?.purpose === 'sign_in' && !embedded.phoneOnly && !onCancel && !!onExplore
  const method = canUsePassword && (smsDisabled || selectedMethod === 'password') ? 'password' : 'sms'
  const noPhone = smsDisabled && !canUsePassword
  const { t, lang } = useI18n()
  const night = useContext(NightCtx)
  useStatusTone(night ? 'light' : 'dark')
  const reduceMotion = fxPrefs.calm || globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const [playing, setPlaying] = useState(() => intro && !reduceMotion)
  const [step, setStep] = useState<'phone' | 'code'>('phone')
  const [resettingPassword, setResettingPassword] = useState(false)
  // Without SMS the password form is the entry screen, not a nested step.
  const passwordStep = mainEntry && method === 'password' && (!smsDisabled || resettingPassword)
  const landing = mainEntry && !passwordStep && step === 'phone'
  const [country, setCountry] = useState(initialAuthCountry)
  const { dial } = country
  const [phone, setPhone] = useState('')
  const [acceptedDocument, setAcceptedDocument] = useState<string>()
  const [code, setCode] = useState('')
  const [challenge, setChallenge] = useState<(SmsChallenge & {acceptedTerms?:string}) | null>(null)
  const [now, setNow] = useState(Date.now)
  const [retryAt, setRetryAt] = useState(0)
  const [sheet, setSheet] = useState<null | 'region' | 'lang' | 'methods' | 'guest'>(null)
  const [loginDocument, setLoginDocument] = useState<LoginDocumentKind | null>(null)
  const terms = useLoginDocumentText('terms', isZh(lang) ? 'zh-CN' : 'en')
  const displayedDocument = embedded ? (terms.result.status === 'ready' ? terms.result.sha256 : undefined) : 'preview'
  const agree = !!acceptedDocument && acceptedDocument === displayedDocument
  const acceptedTerms = agree && embedded ? acceptedDocument : undefined
  const documentOpener = useRef<HTMLButtonElement>(null)
  const openGuestAfterDocument = useRef(false)
  useLayoutEffect(() => {
    if (loginDocument || !openGuestAfterDocument.current) return
    openGuestAfterDocument.current = false
    documentOpener.current?.focus({ preventScroll: true })
    onGuest?.()
  }, [loginDocument, onGuest])
  const [provider, setProvider] = useState<SocialProvider | null>(null)
  const [success, setSuccess] = useState(false)
  const [notice, setNotice] = useState<'agreement' | 'unavailable' | 'incorrect' | 'expired' | 'canceled' | 'rate-limited' | 'invalid-phone' | null>(null)
  const [providerError, setProviderError] = useState<string | false>(false)
  const startedProvider = useRef(false)
  const [pending, setPending] = useState<'sms' | 'verify' | 'provider' | null>(null)
  const [passwordBusy,setPasswordBusy]=useState(false),passwordBusyRef=useRef(false),passwordBack=useRef<(()=>void)|undefined>(undefined)
  const verifyingAccount = !!embedded && (pending === 'verify'||passwordBusy)
  const activeRequest = useRef<AbortController | null>(null)
  const finishTimer = useRef(0)
  const finishing = useRef(false)
  const authRoot = useRef<HTMLDivElement>(null)
  const phoneInput = useRef<HTMLInputElement>(null)
  const returnToPhoneInput = useRef(false)
  const codeInput = useRef<HTMLInputElement>(null)
  const agreementInput = useRef<HTMLButtonElement>(null)
  const providerConfirm = useRef<HTMLButtonElement>(null)
  const feedbackId = useId()
  const matchingChallenge = challenge?.dial === dial && challenge.phone === phone && challenge.acceptedTerms === acceptedTerms ? challenge : null
  const resendIn = matchingChallenge ? Math.max(0, Math.ceil((matchingChallenge.resendAt - now) / 1000)) : 0
  const retryIn = Math.max(0, Math.ceil((retryAt - now) / 1000))
  const expired = step === 'code' && (!matchingChallenge || now >= matchingChallenge.expiresAt)
  useEffect(() => { if (!playing) return; const id = window.setTimeout(() => setPlaying(false), 1250); return () => clearTimeout(id) }, [playing])
  useEffect(() => () => {
    activeRequest.current?.abort()
    clearTimeout(finishTimer.current)
  }, [])
  useEffect(() => {
    if ((step !== 'code' || !matchingChallenge) && !retryAt) return
    const updateTime = () => {
      const timestamp = Date.now()
      setNow(timestamp)
      if (retryAt && timestamp >= retryAt) setRetryAt(0)
    }
    updateTime()
    const id = window.setInterval(updateTime, 1000)
    document.addEventListener('visibilitychange', updateTime)
    return () => {
      clearInterval(id)
      document.removeEventListener('visibilitychange', updateTime)
    }
  }, [step, matchingChallenge, retryAt])
  useEffect(() => {
    if (step === 'code') codeInput.current?.focus({ preventScroll: true })
    else if (returnToPhoneInput.current) {
      returnToPhoneInput.current = false
      phoneInput.current?.focus({ preventScroll: true })
    }
  }, [step])
  useEffect(() => {
    if (provider) providerConfirm.current?.focus({ preventScroll: true })
  }, [provider])

  function cancelRequest() {
    activeRequest.current?.abort()
    activeRequest.current = null
    setPending(null)
  }

  async function runRequest<T>(
    action: 'sms' | 'verify' | 'provider',
    run: (signal: AbortSignal) => Promise<T>,
    complete: (value: T) => void,
  ) {
    if (activeRequest.current || finishing.current) return
    const controller = new AbortController()
    activeRequest.current = controller
    setPending(action)
    setNotice(null)
    if (action === 'provider') setProviderError(false)
    try {
      const value = await run(controller.signal)
      if (!controller.signal.aborted) complete(value)
    } catch (error) {
      if (!controller.signal.aborted) {
        if (error instanceof IdentityRequestError && error.code === 'TERMS_CHANGED') {
          reloadChangedTerms()
          if (action === 'provider') setProviderError(socialFailure(error,isZh(lang)))
        }
        else if (action === 'provider') setProviderError(socialFailure(error,isZh(lang)))
        else if (error instanceof IdentityRequestError && (error.code === 'AUTH_RATE_LIMITED' || error.status === 429)) {
          const seconds = Number.isFinite(error.retryAfter) ? Math.max(1, Math.ceil(error.retryAfter!)) : 60
          const timestamp = Date.now()
          setNow(timestamp)
          setRetryAt(timestamp + seconds * 1000)
          setNotice('rate-limited')
        }
        else if (action === 'sms' && step === 'phone' && error instanceof IdentityRequestError && error.code === 'INVALID_ARGUMENT') {
          setNotice('invalid-phone')
          phoneInput.current?.focus({ preventScroll: true })
        }
        else if (step === 'code' && error instanceof IdentityRequestError && (error.code === 'AUTH_CHALLENGE_EXPIRED' || error.code === 'AUTH_RESTART_REQUIRED')) {
          setChallenge(null)
          setCode('')
          setNotice('expired')
        }
        else setNotice('unavailable')
      }
    } finally {
      if (activeRequest.current === controller) {
        activeRequest.current = null
        setPending(null)
      }
    }
  }

  function backToPhone() {
    if (finishing.current || verifyingAccount) return
    cancelRequest()
    codeInput.current?.blur()
    returnToPhoneInput.current = true
    setStep('phone')
    setNotice(null)
  }
  function backFromAuth() {
    if (finishing.current || verifyingAccount) return
    if (method === 'password') {
      if (passwordBusyRef.current) return
      if (!mainEntry && smsDisabled && !resettingPassword) onCancel?.()
      else passwordBack.current?.()
    }
    else if (step === 'code') backToPhone()
    else { cancelRequest(); onCancel?.() }
  }
  useNativeBack(() => { backFromAuth(); return true }, !!onCancel || (method === 'password' && (!smsDisabled || resettingPassword)) || step === 'code' && !success, 20, authRoot)

  useBrowserBackStep(passwordStep || step === 'code' || !!sheet || !!loginDocument)

  const phoneIssue = phoneInputError(dial, phone, isZh(lang))
  function canProceed() {
    if (embedded?.providerPending || finishing.current) return false
    if (agree) return true
    setNotice('agreement')
    agreementInput.current?.focus()
    haptic(24)
    return false
  }

  function choosePassword() {
    cancelRequest()
    setStep('phone')
    setNotice(null)
    onMethodChange?.('password')
  }

  function continueWithPhone() {
    if (pending || success || embedded?.providerPending) return
    if (phoneIssue) {
      setNotice('invalid-phone')
      if (phoneIssue.field === 'phone') phoneInput.current?.focus()
      else setSheet('region')
      return
    }
    getCode()
  }

  function getCode() {
    if (smsDisabled || verifyingAccount || embedded?.state === 'unavailable' || Date.now() < retryAt) return
    if (phoneIssue) {
      setNotice('invalid-phone')
      return
    }
    if (!canProceed()) return
    if (step === 'phone' && matchingChallenge && Date.now() < matchingChallenge.expiresAt) {
      setStep('code')
      setNotice(null)
      return
    }
    if (matchingChallenge && Date.now() < matchingChallenge.resendAt) return
    const send = embedded ? (signal: AbortSignal) => embedded.requestCode(dial, phone, signal, acceptedTerms)
      : previewAuth ? (signal: AbortSignal) => previewAuth.requestDemoSms(dial, phone, signal) : null
    if (!send) return
    void runRequest('sms', send, (value) => {
      setChallenge({ ...value, acceptedTerms })
      setNow(Date.now())
      setCode('')
      setStep('code')
      haptic(8)
    })
  }

  function finish(complete: () => void) {
    if (finishing.current) return
    finishing.current = true
    codeInput.current?.blur()
    setSuccess(true)
    haptic([10, 40, 20])
    chime('connect')
    finishTimer.current = window.setTimeout(complete, reduceMotion ? 0 : 420)
  }

  function verify(codeToVerify: string) {
    if (codeToVerify.length !== 6 || !matchingChallenge || embedded?.state === 'unavailable' || Date.now() < retryAt || Date.now() >= matchingChallenge.expiresAt) return
    if (embedded) {
      void runRequest('verify', (signal) => embedded.verifyCode(matchingChallenge, codeToVerify, signal), (result) => {
        if (result.status === 'verified') finish(embedded.onComplete)
        else {
          if (result.status === 'expired') { setChallenge(null); setCode('') }
          setNotice(result.status)
          haptic(24)
        }
      })
      return
    }
    if (!previewAuth) return
    void runRequest('verify', (signal) => previewAuth.verifyDemoSms(matchingChallenge, codeToVerify, signal), (result) => {
      if (result.status === 'verified') {
        finish(() => onDone({ ...result.identity, nick: t('auth.nick.default') }))
      } else {
        setNotice(result.status)
        haptic(24)
      }
    })
  }

  function onCode(value: string) {
    if (finishing.current || verifyingAccount || expired) return
    const next = value.replace(/\D/g, '').slice(0, 6)
    if (pending === 'verify') cancelRequest()
    setCode(next)
    setNotice(null)
    if (next.length > code.length) haptic(4)
    if (next.length === 6) verify(next)
  }

  function openMethods(selected: SocialProvider | null = null) {
    if (finishing.current || verifyingAccount) return
    cancelRequest()
    codeInput.current?.blur()
    startedProvider.current = false
    setProvider(selected)
    setProviderError(false)
    setNotice(null)
    setSheet('methods')
  }

  function closeMethods() {
    if (finishing.current || verifyingAccount) return
    cancelRequest()
    if (provider && embedded) {
      void embedded.cancelProvider?.().catch(() => setNotice('unavailable'))
    }
    if (provider && !embedded) setNotice('canceled')
    setSheet(null)
    setProvider(null)
    setProviderError(false)
  }

  function confirmProvider() {
    if (embedded) {
      if (!provider || !providerReady || !canProceed()) return
      startedProvider.current = true
      void runRequest('provider',signal=>embedded.startProvider(provider,signal,acceptedTerms),()=>{})
      return
    }
    if (!previewAuth || !provider || provider === 'google' || !canProceed()) return
    void runRequest('provider', (signal) => previewAuth.authorizeDemoProvider(provider, signal), (identity) => {
      setSheet(null)
      finish(() => onDone({ phone: '', dial: '', nick: t(`auth.nick.${provider}`), ...identity }))
    })
  }

  const zh = isZh(lang)
  if (!embedded && !previewAuth) {
    return <div className="auth-root absolute inset-0 grid place-items-center px-6" role="alert">
      {zh ? '账号服务暂时不可用，请稍后重试。' : 'The account service is unavailable. Please try again.'}
    </div>
  }
  const unavailable = embedded?.state === 'unavailable'
  const showGoogle = embedded?.purpose === 'sign_in' && !unavailable && embedded.providers.google && step === 'phone' && method === 'sms'
  const noticeText = unavailable || embedded && notice === 'unavailable'
    ? zh ? '账号服务暂时不可用，请稍后重试。' : 'The account service is unavailable. Please try again.'
    : notice === 'rate-limited'
      ? retryIn > 0 ? zh ? `操作太频繁，请 ${retryIn} 秒后重试。` : `Too many attempts. Try again in ${retryIn} seconds.` : zh ? '现在可以重新尝试。' : 'You can try again now.'
    : notice === 'unavailable' || notice === 'canceled' ? t(`auth.feedback.${notice}`) : ''
  const phoneError = notice === 'invalid-phone' ? phoneIssue?.text ?? (zh ? '手机号格式不正确，请检查号码和国家或地区代码。' : 'Check your phone number and country or region code.') : ''
  const codeError = notice === 'expired' || expired ? t('auth.feedback.expired') : notice === 'incorrect' ? t('auth.feedback.incorrect') : ''
  const phoneErrorId = `${feedbackId}-phone`
  const codeErrorId = `${feedbackId}-code`
  const codeHintId = `${feedbackId}-code-hint`
  const isAlert = !!noticeText && notice !== 'canceled'
  const feedback = noticeText && <>
    <p className={isAlert ? 'auth-feedback auth-feedback--error' : 'auth-feedback'} role={isAlert ? 'alert' : 'status'}>{noticeText}</p>
    {embedded && (unavailable || notice === 'unavailable') && <button type="button" disabled={verifyingAccount} onClick={() => { if (verifyingAccount) return; cancelRequest(); setNotice(null); embedded.onRetry() }} className="auth-accent auth-method-link">{zh ? '重试' : 'Try again'}</button>}
  </>
  const passwordOnlyAlternative = embedded && (embedded.phoneOnly || (
    !embedded.providers.apple && !embedded.providers.wechat && (!embedded.providers.google || showGoogle)
  ))
  const methodButton = passwordOnlyAlternative && !canUsePassword ? null : passwordOnlyAlternative ? <button type="button" disabled={success || verifyingAccount || !!pending} className="auth-accent auth-method-link" onClick={() => {
    cancelRequest(); setStep('phone'); setNotice(null); onMethodChange?.('password')
  }}>{zh ? '密码登录' : 'Sign in with password'}</button> : <button onClick={() => openMethods()} disabled={success || verifyingAccount} aria-haspopup="dialog" aria-expanded={sheet === 'methods'} className="auth-accent auth-method-link">
    {t('auth.methods.other')} <I.Chevron className="h-3.5 w-3.5" />
  </button>
  function reloadChangedTerms() {
    setAcceptedDocument(undefined)
    setChallenge(null)
    setCode('')
    setStep('phone')
    terms.retry()
    setNotice('agreement')
  }

  function agreementControl(inProvider = false) {
    const active = inProvider === Boolean(provider)
    const invalid = active && notice === 'agreement'
    const errorId = `${feedbackId}-agreement`
    const termsNotice = terms.result.status === 'missing'
      ? zh ? '当前版本未提供服务条款正文。' : 'Terms of Service text is unavailable in this version.'
      : terms.result.status === 'retryable' ? zh ? '服务条款暂时无法读取，可点开重试。' : 'The terms could not be loaded. Open them to try again.' : embedded && terms.result.status === 'loading' ? zh ? '正在读取服务条款…' : 'Loading the terms…' : ''
    const termsNoticeId = `${feedbackId}-terms-${inProvider ? 'provider' : 'form'}`
    const expanded = (landing || passwordStep) && !inProvider
    return <div className={expanded ? 'auth-legal' : undefined}>
      <div className="auth-secondary flex flex-wrap items-center justify-center gap-x-1.5 text-[12px]">
        <button type="button" role="checkbox" ref={active ? agreementInput : undefined} onClick={() => { setAcceptedDocument(agree ? undefined : displayedDocument); if (notice === 'agreement') setNotice(null) }}
          disabled={success || !!pending || verifyingAccount || !displayedDocument} aria-checked={agree} aria-label={embedded?.phoneOnly ? (zh ? '同意《服务条款》《隐私政策》' : 'I agree to the Terms and Privacy Policy') : t('auth.agree')} aria-describedby={[invalid && errorId, termsNotice && termsNoticeId].filter(Boolean).join(' ') || undefined} data-invalid={invalid}
          className="auth-agreement flex min-h-11 items-center gap-2">
          <span className="auth-agree-mark h-4 w-4 shrink-0 rounded-full flex items-center justify-center transition-colors" aria-hidden>{agree && <I.Check className="h-3 w-3" />}</span>
          {zh ? expanded ? '我已阅读并同意' : '同意' : 'I agree to'}
        </button>
        {(['terms', 'privacy', 'ai'] as const).filter(kind => !embedded?.phoneOnly || kind !== 'ai').map(kind =>
          <Fragment key={kind}>
          {expanded && kind === 'privacy' && <span>{zh ? '和' : 'and'}</span>}
          <button type="button" aria-haspopup="dialog" disabled={success || verifyingAccount} className={expanded ? 'auth-accent auth-document-link' : 'auth-accent min-h-11 underline underline-offset-2'} data-document={kind}
            onClick={event => { documentOpener.current = event.currentTarget; setLoginDocument(kind) }}>
            {expanded && kind === 'ai' ? (zh ? '了解 AI 如何参与对话' : 'How AI takes part in conversations')
              : expanded && zh ? '《' + loginDocumentTitle(kind, zh) + '》' : expanded && kind === 'terms' ? 'Terms' : loginDocumentTitle(kind, zh)}
          </button>
          </Fragment>)}
      </div>
      {termsNotice && <p id={termsNoticeId} className="auth-secondary text-center text-[12px]" role="status">{termsNotice}</p>}
      {invalid && <p id={errorId} className="auth-inline-error text-center" role="alert">{t('auth.feedback.agreement')}</p>}
    </div>
  }

  const language = LANGS.find(l => l.code === lang)?.native ?? 'English'
  const backStep = step === 'code' || passwordStep
  const shortcuts = !embedded?.phoneOnly && !unavailable && (!embedded || embedded.providers.apple || embedded.providers.wechat)
  const availableProviders = embedded && !embedded.phoneOnly && !unavailable &&
    (!embedded.providerState || embedded.providerState === 'ready')
    ? (['apple', 'wechat', 'google'] as const).filter(channel => embedded.providers[channel]) : []
  const readingMethods = !unavailable && (policy === undefined || (!embedded?.phoneOnly && embedded?.providerState === 'loading' && !availableProviders.length))
  function retryMethods() {
    if (!embedded) return
    if (unavailable) embedded.onRetry()
    else retryPhonePolicy()
    if (!embedded.phoneOnly && !availableProviders.length) embedded.retryProviders?.()
  }
  function providerShortcut(channel: SocialProvider) {
    if (embedded && !embedded.providers[channel]) return null
    const Icon = channel === 'apple' ? AppleLogo : channel === 'google' ? GoogleLogo : WechatLogo
    return <button type="button" aria-haspopup="dialog" disabled={passwordBusy || !!pending || success || verifyingAccount || embedded?.providerPending}
      aria-label={t('auth.methods.provider', { provider: t('auth.' + channel) })}
      onClick={() => openMethods(channel)}><Icon size={26} weight="fill" aria-hidden /></button>
  }
  const channelLabel = (channel: LoginChannel) => channel === 'password'
    ? (zh ? '密码登录' : 'Sign in with password')
    : t('auth.methods.provider', { provider: t('auth.' + channel) })
  const blocked = !!pending || success || verifyingAccount || !!embedded?.providerPending
  const guestLabel = zh ? '免登录体验' : 'Explore as guest'
  const regionPicker = <button type="button" onClick={() => setSheet('region')} disabled={blocked}
    aria-label={[t('auth.region.title'), dial].filter(Boolean).join(' · ')} aria-haspopup="dialog" aria-expanded={sheet === 'region'}
    className="flex min-h-11 shrink-0 items-center gap-1 text-[17px] active:opacity-60">
    {dial || (zh ? '选区号' : 'Dial code')}<I.Chevron className="auth-secondary h-3.5 w-3.5 rotate-90" />
  </button>
  const channelTitle = (channel: LoginChannel) => <span className="auth-channel-title" data-channel={channel}>
    <ChannelMark channel={channel} size={26} />{channelLabel(channel)}
  </span>
  const providerInstructions = {
    apple: zh ? '在 Apple 授权页面确认身份，完成后将返回西界。' : 'Confirm your identity with Apple, then return to Elynear.',
    wechat: zh ? '请在微信授权页面确认登录，完成后将返回西界。' : 'Approve sign-in with WeChat, then return to Elynear.',
    google: zh ? '选择要使用的 Google 账号，确认后将返回西界。' : 'Choose a Google Account to continue to Elynear.',
  }
  const progressText = embedded?.providerProgress === 'unconfirmed'
    ? zh ? '暂未收到授权结果，正在重新确认。' : 'Still checking the result of your authorization.'
    : embedded?.providerProgress === 'processing'
      ? zh ? '正在确认登录信息…' : 'Verifying your sign-in…'
      : zh ? '请在授权页面完成验证，返回后会自动继续。' : 'Finish authorization to continue when you return.'
  const providerBusy = pending === 'provider' || !!embedded?.providerPending
  const providerReady = !embedded || !!provider && availableProviders.includes(provider)
  const guestEntry = landing && <button type="button" disabled={blocked} aria-haspopup="dialog"
    className={method === 'password' ? 'auth-guest-top' : undefined} onClick={() => setSheet('guest')}>
    {guestLabel}{method !== 'password' && <ArrowRight size={17} aria-hidden />}
  </button>
  const alternatives: LoginChannel[] = noPhone ? [] : [...availableProviders]
  if (canUsePassword && method !== 'password') alternatives.push('password')
  const entryOptions = landing && <>
    {method !== 'password' && <div className="auth-guest-links">{guestEntry}</div>}
    {alternatives.length > 0 && <div className="auth-alternatives" data-single={alternatives.length === 1 || undefined} role="group" aria-label={t('auth.methods.other')}>
      {alternatives.length > 1 && method !== 'password' && <p aria-hidden>{t('auth.methods.other')}</p>}
      <div>
        {alternatives.map(channel =>
          <button type="button" key={channel} aria-label={channelLabel(channel)}
            aria-haspopup={channel !== 'password' ? 'dialog' : undefined}
            data-channel={channel} data-status="ready" disabled={blocked}
            onClick={() => channel === 'password' ? choosePassword() : openMethods(channel)}>
            <ChannelMark channel={channel} />
            <span aria-hidden>{alternatives.length === 1 ? channelLabel(channel) : channel === 'password' ? (zh ? '密码' : 'Password') : t('auth.' + channel)}</span>
          </button>)}
      </div>
    </div>}
  </>
  return (
    <div ref={authRoot} className="auth-root absolute inset-0 overflow-hidden" data-landing={landing || undefined} data-tone={night ? 'night' : 'day'} data-playing={playing} data-sms-disabled={smsDisabled || undefined} data-stage={noPhone ? 'methods' : step === 'code' ? 'code' : method}
      onPointerDownCapture={() => playing && setPlaying(false)}
      onFocusCapture={event => {
        if (playing) setPlaying(false)
        if (event.target instanceof HTMLInputElement) event.currentTarget.dataset.editing = 'true'
      }}
      onBlurCapture={event => { delete event.currentTarget.dataset.editing }}
      onKeyDown={event => {
        if ((onCancel || passwordStep || step === 'code') && !sheet && !loginDocument && event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault()
          backFromAuth()
        }
      }}>

      <div inert={!!sheet || !!loginDocument} aria-hidden={sheet || loginDocument ? true : undefined} className="contents">
        <button onClick={() => setSheet('lang')} aria-label={t('lang.title') + ' · ' + language} aria-haspopup="dialog" aria-expanded={sheet === 'lang'} className="auth-lang" data-leading={!onCancel} data-back={backStep || undefined}>
          <I.Globe className="h-5 w-5" />{language}<I.Chevron className="h-3 w-3 rotate-90" />
        </button>
        {method === 'password' && guestEntry}
        {!onCancel && onTheme && <button type="button" className="auth-theme" aria-label={zh ? night ? '切换到日间' : '切换到夜间' : night ? 'Switch to day' : 'Switch to night'}
          onClick={() => onTheme(night ? 'day' : 'night')}>{night ? <Sun size={23} /> : <MoonStars size={23} />}</button>}

        {!success && (backStep || onCancel) && (
          <button onClick={backFromAuth} disabled={verifyingAccount} aria-label={t(backStep ? 'common.back' : 'me.switch.cancel')}
            autoFocus={!!onCancel && step === 'phone'} className="auth-back animate-fade" data-switch={!!onCancel && step === 'phone' || undefined}>
            <I.Back className="h-5 w-5 shrink-0" />{onCancel && step === 'phone' && t('me.switch.cancel')}
          </button>
        )}

        <div className="auth-body scroll-quiet">
          <AuthBrand playing={playing} />
          {onCancel && step === 'phone' && <div className="auth-brand auth-switch-brand">
            <h2 className="auth-step-heading">{t('me.switch')}</h2>
            <p className="auth-secondary mt-2 text-[14px]">{t('me.switch.body')}</p>
          </div>}
          {success && <span className="sr-only" role="status">{t('auth.feedback.success')}</span>}
          {/* 门 */}
          <div className="auth-form">
            {externalMessage && <p className="auth-feedback" role="status">{externalMessage}</p>}
            {!provider && embedded?.providerPending && <div className="auth-resume">
              <p className="auth-feedback" role="status">{embedded.providerNotice === 'request-error' ? hostedNotice('request-error', zh) : progressText}</p>
              <button type="button" className="auth-accent auth-method-link" onClick={() => void embedded.cancelProvider?.().catch(() => setNotice('unavailable'))}>
                {zh ? '取消授权' : 'Cancel authorization'}
              </button>
            </div>}
            {landing && !provider && !embedded?.providerPending && embedded?.providerNotice && !externalMessage && !noticeText &&
              <p className="auth-feedback" role="status">{hostedNotice(embedded.providerNotice, zh)}</p>}
            {noPhone && embedded ? <div className="auth-only-methods">
              {availableProviders.map(channel => {
                const Icon = channel === 'apple' ? AppleLogo : channel === 'google' ? GoogleLogo : WechatLogo
                return <button key={channel} type="button" aria-haspopup="dialog" data-channel={channel} data-status="ready" disabled={blocked}
                  className="auth-surface mb-2 flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl px-4 text-[15px] font-medium"
                  onClick={() => openMethods(channel)}><Icon size={21} aria-hidden />{t('auth.methods.provider', { provider: t('auth.' + channel) })}</button>
              })}
              {!availableProviders.length && readingMethods && <p role="status" className="auth-feedback">{zh ? '正在读取登录方式…' : 'Checking sign-in options…'}</p>}
              {!readingMethods && (!availableProviders.length || policy === null) && <>
                <p role="status" className="auth-feedback">{availableProviders.length
                  ? zh ? '暂时无法读取手机号登录方式。' : 'Phone sign-in options could not be loaded.'
                  : unavailable || policy === null || embedded.providerState === 'failed'
                    ? zh ? '暂时无法读取登录方式，请重试。' : 'Could not load sign-in options. Please try again.'
                    : zh ? '暂时没有可用的登录方式，请稍后重试。' : 'Sign-in is temporarily unavailable. Please try again.'}</p>
                <button type="button" className="auth-accent auth-method-link" disabled={blocked} onClick={retryMethods}>{zh ? '重试' : 'Try again'}</button>
              </>}
              {entryOptions}
              {agreementControl()}
            </div> : method === 'password' && embedded ? <div inert={embedded.providerPending}><PasswordLogin key={embedded.password.scopeKey} initialPolicy={policy ?? undefined} onResetChange={setResettingPassword} smsDisabled={smsDisabled} regionPicker={regionPicker} service={embedded.password} acceptedTerms={acceptedTerms} onTermsChanged={reloadChangedTerms} purpose={embedded.purpose} dial={dial} phone={phone} onPhone={setPhone} onDial={value => setCountry(previous => ({ ...previous, dial: value }))} agreement={<>{entryOptions}{agreementControl()}</>} canProceed={canProceed} onSuccess={() => finish(embedded.onPasswordComplete)} onBusyChange={value=>{passwordBusyRef.current=value;setPasswordBusy(value)}} registerBack={value=>{passwordBack.current=value}} onBack={() => { setStep('phone'); setNotice(null); onMethodChange?.('sms') }} />
              {!mainEntry && !resettingPassword && smsDisabled && availableProviders.length > 0 &&
                <div className="auth-shortcuts">
                  {providerShortcut('apple')}
                  {providerShortcut('google')}
                  {providerShortcut('wechat')}
                </div>}
            </div> : step === 'phone' ? (
              <div className="auth-sms animate-fade">
                <div className="auth-phone-row relative flex items-center gap-3 h-14" data-invalid={!!phoneError}>
                  {regionPicker}
                  <span className="auth-divider h-5 w-px" aria-hidden />
                  <input ref={phoneInput} value={phone} onChange={(e) => { setPhone(nationalPhoneInput(dial, e.target.value)); setNotice(null) }}
                    onBlur={() => { if (phone && phoneIssue) setNotice('invalid-phone') }}
                    onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) continueWithPhone() }}
                    readOnly={pending === 'sms' || success || verifyingAccount} inputMode="numeric" type="tel" autoComplete="tel-national"
                    aria-label={t('auth.phone.ph')} aria-invalid={!!phoneError} aria-describedby={phoneError ? phoneErrorId : undefined}
                    placeholder={landing && zh ? '请输入手机号' : t('auth.phone.ph')} className="auth-phone min-h-11 min-w-0 flex-1 bg-transparent outline-none text-[19px] tracking-[0.08em] placeholder:tracking-normal" />
                </div>
                {phoneError && <p id={phoneErrorId} className="auth-inline-error mt-1.5" role="alert">{phoneError}</p>}
                <button onClick={continueWithPhone} disabled={(!landing && !phone) || blocked || unavailable || retryIn > 0} aria-busy={pending === 'sms'}
                  className="auth-primary mt-4 w-full min-h-14 rounded-full px-4 py-2 text-[17px] font-semibold transition-all active:scale-[0.98]">
                  {t(success ? 'auth.feedback.success' : pending === 'sms' ? 'auth.feedback.sending' : matchingChallenge && Date.now() < matchingChallenge.expiresAt ? 'auth.code.continue' : 'auth.getCode')}
                </button>
                {landing ? entryOptions : <div className="auth-choices">
                {showGoogle && <button type="button" onClick={() => openMethods('google')} disabled={!!pending || success || verifyingAccount || embedded.providerPending}
                  aria-haspopup="dialog" className="auth-surface mt-2 flex min-h-11 w-full items-center justify-center gap-2 rounded-full px-4 text-[15px] font-medium">
                  <GoogleLogo size={19} aria-hidden />{t('auth.methods.provider', { provider: t('auth.google') })}
                </button>}
                {methodButton}
                {shortcuts && <div className="auth-shortcuts">
                  {providerShortcut('apple')}
                  {providerShortcut('wechat')}
                </div>}
                {previewAuth && !embedded && <p className="auth-preview-mark">{t('auth.preview')}</p>}
                </div>}
                {agreementControl()}
                {feedback}
              </div>
            ) : (
              <div className="auth-verify">
                <div className="text-center">
                  <h3 className="auth-step-heading">{t('auth.code.title')}</h3>
                  <p className="auth-secondary mt-1 text-[13.5px]">{t('auth.code.sentTo', { dial, phone: phone.length >= 7 ? `${phone.slice(0, 3)}****${phone.slice(-4)}` : phone })}</p>
                </div>
                <div className="auth-code relative mt-4 grid grid-cols-6 gap-1.5" data-invalid={!!codeError}>
                  {Array.from({ length: 6 }).map((_, i) => {
                    const filled = i < code.length; const active = i === code.length && !success && !expired
                    return (
                      <span key={i} aria-hidden data-filled={filled} className="auth-surface relative h-[53px] min-w-0 rounded-2xl flex items-center justify-center font-serif text-[27px]"
                        style={{ transition: reduceMotion ? 'none' : `transform .26s cubic-bezier(0.65,0,0.35,1) ${i * 0.018}s, opacity .2s ease ${0.09 + i * 0.018}s, box-shadow .16s`, transform: success && !reduceMotion ? `translateX(${(2.5 - i) * 112}%) scale(0.2)` : undefined, opacity: success && !reduceMotion ? 0 : 1 }}>
                        {code[i] ?? ''}
                        {active && <span className="auth-field-active absolute bottom-2 h-[2px] w-4 rounded-full fx breathe" />}
                      </span>
                    )
                  })}
                  {success && !reduceMotion && <span className="absolute left-1/2 top-1/2 -ml-1.5 -mt-1.5 h-3 w-3 rounded-full pointer-events-none" style={{ background: '#fff7e6', boxShadow: '0 0 26px 10px rgba(235,201,149,0.8)', animation: 'popIn .2s cubic-bezier(0.34,1.56,0.64,1) .2s both' }} />}
                  <input ref={codeInput} value={code} onChange={(e) => onCode(e.target.value)}
                    onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) verify(code) }}
                    readOnly={pending === 'sms' || success || verifyingAccount || expired} inputMode="numeric" autoComplete="one-time-code" aria-label={t('auth.code.title')}
                    aria-describedby={codeError ? codeErrorId : codeHintId} aria-invalid={!!codeError} className="absolute inset-0 h-full w-full opacity-0" />
                </div>
                {codeError && <p id={codeErrorId} className="auth-inline-error mt-1.5" role="alert">{codeError}</p>}
                <div className="auth-secondary mt-1 flex min-h-11 flex-wrap items-center justify-between gap-x-3 text-[12.5px]">
                  {(!codeError || !embedded) && <span className={embedded ? 'sr-only' : undefined} id={codeHintId}>{!embedded && previewAuth ? t('auth.code.hint', { code: previewAuth.DEMO_SMS_CODE }) : zh ? '请输入短信中的六位验证码' : 'Enter the six-digit code from your text message'}</span>}
                  {Math.max(resendIn, retryIn) > 0 ? <span className="ml-auto tabular-nums">{t('auth.code.resendIn', { s: Math.max(resendIn, retryIn) })}</span> :
                    <button onClick={getCode} disabled={!!pending || success || unavailable} className="auth-accent ml-auto min-h-11 font-medium">{t(pending === 'sms' ? 'auth.feedback.sending' : 'auth.code.resend')}</button>}
                </div>
                {feedback}
                <button onClick={() => verify(code)} disabled={code.length !== 6 || !!pending || expired || success || unavailable || retryIn > 0} aria-busy={pending === 'verify'}
                  className="auth-primary mt-2 w-full min-h-[50px] rounded-full px-4 py-2 text-[16px] font-semibold transition-all active:scale-[0.98]">
                  {t(success ? 'auth.feedback.success' : pending === 'verify' ? 'auth.feedback.verifying' : 'auth.code.signIn')}
                </button>
                <div className="auth-switch-row">
                  <button onClick={backToPhone} disabled={success || verifyingAccount} className="auth-accent auth-method-link">{t('auth.code.changeNumber')}</button>
                  {methodButton}
                </div>
              </div>
            )}
            {embedded?.providerState === 'failed' && embedded.retryProviders && !embedded.phoneOnly && !noPhone && !passwordStep && !resettingPassword && step === 'phone' &&
              <button type="button" className="auth-accent auth-method-link" disabled={blocked} onClick={embedded.retryProviders}>
                {zh ? '其他登录方式加载失败，点此重试' : 'Other sign-in options could not load. Tap to retry.'}
              </button>}
          </div>
        </div>
      </div>

      {sheet === 'guest' && <Sheet dark={night} onClose={() => setSheet(null)} title={guestLabel}>
        <div className="auth-guest-options">
          <button type="button" onClick={() => { setSheet(null); onExplore?.() }}>
            <Compass size={25} aria-hidden />
            <span>{zh ? '看看彼岸' : 'Explore worlds'}<small>{zh ? '在全景中漫游，看看昼夜变化' : 'Explore panoramic views from day to night'}</small></span>
            <I.Chevron className="h-4 w-4" />
          </button>
          {onGuest && <button type="button" onClick={() => { setSheet(null); onGuest() }}>
            <NotePencil size={25} aria-hidden />
            <span>{zh ? '写回忆' : 'Write a memory'}<small>{zh ? '草稿保存在这台设备上' : 'Drafts are saved on this device'}</small></span>
            <I.Chevron className="h-4 w-4" />
          </button>}
        </div>
      </Sheet>}

      {sheet === 'methods' && (
        <div inert={!!loginDocument} aria-hidden={loginDocument ? true : undefined} className="contents">
        <Sheet dark={night} onClose={closeMethods} title={provider ? channelTitle(provider) : t('auth.methods.choose')}>
          {!provider ? <>
            {previewAuth && !embedded && <p className="auth-secondary auth-provider-note">{t('auth.methods.hint')}</p>}
            <div className="auth-provider-list">
              {canUsePassword && <button type="button" className="auth-provider-row" onClick={() => { cancelRequest(); setSheet(null); setProvider(null); setStep('phone'); onMethodChange?.('password') }}><PasswordIcon size={23} aria-hidden="true" /><span>{zh ? '密码登录' : 'Sign in with password'}</span><I.Chevron className="auth-secondary h-4 w-4" /></button>}
              {(embedded && !showGoogle ? ['apple', 'google', 'wechat'] as const : ['apple', 'wechat'] as const).map((method) => {
                const ProviderIcon = method === 'apple' ? AppleLogo : method === 'google' ? GoogleLogo : WechatLogo
                if (embedded && !embedded.providers[method]) return null
                return <button key={method} type="button" className="auth-provider-row" onClick={() => { setProvider(method); setNotice(null) }}>
                  <ProviderIcon size={23} aria-hidden="true" />
                  <span>{t(`auth.${method}`)}</span>
                  <I.Chevron className="auth-secondary h-4 w-4" />
                </button>
              })}
            </div>
          </> : <div className="auth-provider-confirm" data-channel={provider}>
            <p className="auth-secondary auth-provider-note" role="status">
              {embedded?.providerPending ? progressText
                : !providerReady ? zh ? '此登录方式暂不可用，请选择其他方式。' : 'This option is unavailable. Choose another sign-in method.'
                : embedded ? providerInstructions[provider] : t('auth.methods.preview', { provider: t('auth.' + provider) })}
            </p>
            {providerReady && !embedded?.providerPending && agreementControl(true)}
            {providerError && <p className="auth-feedback auth-feedback--error" role="alert">{providerError}</p>}
            {startedProvider.current && !providerError && !providerBusy && embedded?.providerNotice === 'failed' &&
              <p className="auth-feedback auth-feedback--error" role="alert">{hostedNotice('failed', zh)}</p>}
            <button ref={providerConfirm} type="button" onClick={confirmProvider} disabled={providerBusy || !providerReady}
              aria-busy={providerBusy} className="auth-primary">
              {providerBusy && <CircleNotch className="auth-progress" size={21} aria-hidden />}
              {embedded?.providerPending ? embedded.providerProgress === 'processing' ? zh ? '正在登录…' : 'Signing in…' : zh ? '等待授权结果…' : 'Waiting for authorization…'
                : pending === 'provider' ? t('auth.feedback.authorizing')
                : !providerReady ? zh ? '暂不可用' : 'Unavailable'
                : providerError ? t('auth.methods.retry')
                : embedded ? zh ? '前往 ' + t('auth.' + provider) : 'Continue with ' + t('auth.' + provider)
                : t('auth.methods.confirm')}
            </button>
            <button onClick={closeMethods} className="auth-accent auth-method-link">{t('common.cancel')}</button>
          </div>}
        </Sheet>
        </div>
      )}
      {sheet === 'region' && (
        <Sheet dark={night} onClose={() => setSheet(null)} title={t('auth.region.title')}>
          <div className="auth-options divide-y">
            {COUNTRIES.map((c) => (
              <button key={c.iso} disabled={verifyingAccount} onClick={() => {
                if (verifyingAccount) return
                const nextPhone = nationalPhoneInput(c.dial, phone)
                setCountry(c)
                setPhone(nextPhone)
                rememberAuthCountry(c.iso)
                setNotice(nextPhone && phoneInputError(c.dial, nextPhone, zh) ? 'invalid-phone' : null)
                setSheet(null)
              }} aria-pressed={country.iso === c.iso} className="w-full flex items-center gap-3 py-3.5 text-left">
                <span className="auth-secondary w-9 shrink-0 font-mono text-[11px] tracking-[0.1em]">{c.iso}</span>
                <span className="min-w-0 flex-1 text-[15.5px]">{zh ? c.nameZh : c.name}</span>
                <span className="auth-secondary font-mono text-[13px]">{c.dial}</span>
                <span className="auth-accent h-4 w-4 shrink-0" aria-hidden>{country.iso === c.iso && <I.Check className="h-full w-full" />}</span>
              </button>
            ))}
          </div>
        </Sheet>
      )}
      {sheet === 'lang' && <LangSheet dark={night} onClose={() => setSheet(null)} />}
      {loginDocument && <LoginDocument key={loginDocument} kind={loginDocument} terms={terms} dark={night} onClose={() => setLoginDocument(null)}
        onGuest={landing && !provider && onGuest && embedded?.purpose === 'sign_in' && !pending && !success && !verifyingAccount && !embedded.providerPending
          ? () => { openGuestAfterDocument.current = true; setLoginDocument(null) } : undefined} />}
    </div>
  )
}

export function LangSheet({ dark, onClose }: { dark?: boolean; onClose: () => void }) {
  const { t } = useI18n()
  return <Sheet dark={dark} onClose={onClose} title={t('lang.title')}>
    <LanguageOptions dark={dark} onSelect={onClose} />
  </Sheet>
}

function LanguageOptions({ dark, onSelect }: { dark?: boolean; onSelect: () => void }) {
  const { lang, setLang } = useI18n()
  const zh = isZh(lang)
  return (
    <div className={`divide-y ${dark ? 'divide-white/10' : 'divide-line'}`}>
      {LANGS.map((l) => (
        <button key={l.code} disabled={l.code !== 'zh-CN' && l.code !== 'en'} onClick={() => { if (l.code === 'zh-CN' || l.code === 'en') { setLang(l.code); onSelect() } }} aria-pressed={lang === l.code} className="w-full flex items-center gap-3 py-3.5 text-left disabled:opacity-50">
          <span className="flex-1"><span className="block text-[16px]">{l.native}</span><span className={`block text-[12px] ${dark ? 'text-pearl/75' : 'text-muted'}`}>{l.code === 'zh-CN' || l.code === 'en' ? l.sub : zh ? '暂未提供，现可选择简体中文或 English' : 'Not available yet. Choose Simplified Chinese or English.'}</span></span>
          {lang === l.code && <I.Check className={`h-5 w-5 ${dark ? 'text-sun' : 'text-sky-deep'}`} />}
        </button>
      ))}
    </div>
  )
}

/* ============================== 标签栏 ============================== */
export type NavKey = 'home' | 'space' | 'atlas' | 'me'
export function BottomNav({ active, onGo, dark }: { active: NavKey; onGo: (s: NavKey) => void; dark: boolean }) {
  const { t } = useI18n()
  const items: { s: NavKey; label: string; icon: (p: { className?: string }) => React.ReactElement }[] = [
    { s: 'home', label: t('nav.meet'), icon: I.Meet },
    { s: 'space', label: t('nav.space'), icon: I.Space },
    { s: 'atlas', label: t('nav.atlas'), icon: I.Atlas },
    { s: 'me', label: t('nav.me'), icon: I.Me },
  ]
  const idx = items.findIndex((i) => i.s === active)
  return (
    <nav className={`app-bottom-nav absolute left-4 right-4 bottom-[22px] z-[60] h-[62px] rounded-[26px] flex transition-colors duration-200 ${dark ? 'glass-deep' : 'glass-light'}`}>
      <span aria-hidden="true" className="app-bottom-nav__indicator absolute transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]" style={{ width: `${100 / items.length}%`, transform: `translate3d(${idx * 100}%, 0, 0)` } as React.CSSProperties} />
      {items.map((it) => {
        const on = active === it.s
        const Icon = it.icon as (p: { className?: string; weight?: 'fill' | 'duotone' }) => React.ReactElement
        return (
          <button key={it.s} onClick={() => { if (!on) { haptic(6); onGo(it.s) } }} aria-current={on ? 'page' : undefined}
            className={`flex-1 flex flex-col items-center justify-center gap-0.5 transition-colors ${on ? (dark ? 'text-pearl' : 'text-ink') : dark ? 'text-pearl/65' : 'text-ink/55'}`}>
            <Icon className="h-[24px] w-[24px]" weight={on ? 'fill' : 'duotone'} />
            <span className="text-[11px] font-medium tracking-[0.08em]">{it.label}</span>
          </button>
        )
      })}
    </nav>
  )
}

/* ================================ 我 ================================ */
type MePanel = 'account' | 'appearance' | 'language' | 'preferences' | 'privacy' | 'logout' | 'delete' | 'password'

function ManagePasswordEntry({ service, disabled, zh, open }: { service: PasswordService; disabled: boolean; zh: boolean; open: () => void }) {
  const [state, setState] = useState<'loading' | 'available' | 'hidden' | 'failed'>('loading')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setState('loading')
    void service.authentication(controller.signal).then(methods => {
      if (!controller.signal.aborted) setState(methods.password.canManage ? 'available' : 'hidden')
    }).catch(() => {
      if (!controller.signal.aborted) setState('failed')
    })
    return () => controller.abort()
  }, [service.scopeKey, attempt])
  if (state === 'failed') return <button type="button" className="me-setting-row" disabled={disabled} onClick={() => setAttempt(n => n + 1)}>
    {zh ? '无法读取密码设置，点此重试' : 'Could not load password settings. Tap to retry.'}
  </button>
  if (state !== 'available') return null
  return <button type="button" className="me-setting-row" disabled={disabled} onClick={open}>
    <span className="me-setting-icon" aria-hidden><PasswordIcon /></span>
    <span className="me-setting-name">{zh ? '设置或修改登录密码' : 'Set or change sign-in password'}</span>
    <I.Chevron className="me-setting-chevron" aria-hidden />
  </button>
}

export function MePage({ user, postage, vouchers, onNick, onLogout, onSwitchAccount, large, onToggleLarge, readAloud, onToggleRead, calm, onToggleCalm, haptics, onToggleHaptics, sound, onToggleSound, theme, onTheme, onGifts, onInvite, onUnavailable, serviceAccount = false, accountBusy = false, accountNotice, aiPermission, dataRights, authentication, rightsReturn, onRightsReturnConsumed }: {
  user: User; postage?: number; vouchers?: number; onNick?: (n: string) => void | boolean | Promise<void|boolean>; onLogout: () => void
  onSwitchAccount: (trigger: HTMLButtonElement | null) => void
  large: boolean; onToggleLarge: () => void; readAloud: boolean; onToggleRead: () => void; calm: boolean; onToggleCalm: () => void
  haptics: boolean; onToggleHaptics: () => void; sound: boolean; onToggleSound: () => void; theme: Theme; onTheme: (t: Theme) => void
  onGifts?: (trigger: HTMLButtonElement) => void; onInvite?: () => void
  onUnavailable?: () => void
  serviceAccount?: boolean; accountBusy?: boolean; accountNotice?: IdentityNotice | null
  aiPermission?: { sessionId: string; onUnauthorized: () => void; onChanged?: () => void }
  dataRights?: RightsContext
  authentication?: AccountAuthenticationControls
  rightsReturn?: { mode: 'export' | 'delete'; requestId: string }
  onRightsReturnConsumed?: (requestId: string) => void
}) {
  const { t, lang } = useI18n()
  const night = useContext(NightCtx)
  useStatusTone(night ? 'light' : 'dark')
  const [scrolled, setScrolled] = useState(false)
  const [panel, setPanel] = useState<MePanel | null>(null)
  const [exportOpen,setExportOpen]=useState(false)
  const exportDetails=useRef<HTMLDetailsElement>(null),returningToExport=useRef(false)
  const passwordBusy=useRef(false)
  const [nick, setNick] = useState(user.nick)
  const [nickBusy,setNickBusy]=useState(false),[nickError,setNickError]=useState('')
  const nickActive=useRef(true)
  useEffect(()=>{nickActive.current=true;return()=>{nickActive.current=false}},[])
  const [unavailableText, setUnavailableText] = useState('')
  const unavailableTimer = useRef(0)
  const panelBack = useRef<HTMLButtonElement>(null)
  const signOut = useRef<HTMLButtonElement>(null)
  const manageAccount = useRef<HTMLButtonElement>(null)
  const native = LANGS.find(item => item.code === lang)?.native ?? lang
  const zh = isZh(lang)
  const assetTitle = zh ? '资产与记录' : 'Assets and records'
  const settingsTitle = zh ? '设置' : 'Settings'
  const titles: Record<MePanel, string> = {
    account: t('me.account.manage'),
    password: zh ? '登录密码' : 'Sign-in password',
    appearance: t('me.group.look'),
    language: zh ? '语言' : 'Language',
    preferences: zh ? '易用性与声音' : 'Accessibility & sound',
    privacy: zh ? '隐私与 AI 说明' : 'Privacy & AI',
    logout: t('me.logout.title'),
    delete: zh ? '注销账号' : 'Delete account',
  }
  const phone = user.phone ?? ''
  useEffect(() => { if (rightsReturn) { setPanel(rightsReturn.mode === 'export' ? 'privacy' : 'delete');if(rightsReturn.mode==='export'){setExportOpen(true);returningToExport.current=true};onRightsReturnConsumed?.(rightsReturn.requestId) } }, [rightsReturn?.requestId])
  useEffect(()=>{if(panel==='privacy'&&exportOpen&&returningToExport.current){returningToExport.current=false;exportDetails.current?.scrollIntoView({block:'nearest'})}},[panel,exportOpen])
  const maskedPhone = phone.length >= 7 ? phone.slice(0, 3) + '****' + phone.slice(-4) : phone
  useEffect(() => () => clearTimeout(unavailableTimer.current), [])
  function unavailable() {
    if (onUnavailable) { onUnavailable(); return }
    setUnavailableText(zh ? '这项功能暂时无法使用，请稍后再试。' : 'This feature is unavailable right now. Please try again later.')
    clearTimeout(unavailableTimer.current)
    unavailableTimer.current = window.setTimeout(() => setUnavailableText(''), 2500)
  }

  function closePanel() {
    if(nickBusy)return
    if (panel === 'logout' || panel === 'delete' || panel === 'password') {
      if (accountBusy) return
      if(panel==='password'&&passwordBusy.current)return
      setPanel('account')
      requestAnimationFrame(() => signOut.current?.focus({ preventScroll: true }))
    } else setPanel(null)
  }

  return (
    <section className="me-page" aria-label={t('nav.me')}>
      <div className="me-scroll scroll-quiet" inert={!!panel} onScroll={event => setScrolled(event.currentTarget.scrollTop > 8)}>
        <header className="me-account">
          <div className="me-initial" aria-hidden>{Array.from(user.nick)[0]}</div>
          <div className="me-identity">
            <p>{zh ? '我的账号' : 'My account'}</p>
            <h1>{user.nick}</h1>
            {phone && <p>{user.dial} {maskedPhone}</p>}
          </div>
          <button ref={manageAccount} className="me-edit" aria-haspopup="dialog" onClick={() => {
            setNick(user.nick)
            setPanel('account')
          }}>{titles.account}<I.Chevron aria-hidden /></button>
        </header>

        <div className="me-assets">
          <button className="me-wallet" aria-haspopup="dialog" onClick={event => onGifts ? onGifts(event.currentTarget) : unavailable()}>
            <span className="me-wallet-title"><Wallet aria-hidden /><span>{assetTitle}</span><I.Chevron aria-hidden /></span>
            <span className="me-balances">
              <span><span>{zh ? serviceAccount?'邮资':'试用邮资' : serviceAccount?'Postage':'Trial postage'}</span><b>{postage ?? '—'}</b></span>
              <span><span>{zh ? '基础赠礼券' : 'Gift vouchers'}</span><b>{vouchers ?? '—'}</b></span>
            </span>
          </button>
          <button className="me-invite-link" aria-haspopup="dialog" onClick={onInvite ?? unavailable}>
            <UserPlus aria-hidden /><span>{zh ? '邀请与奖励' : 'Invitations & rewards'}</span><I.Chevron aria-hidden />
          </button>
        </div>

        <section className="me-settings" aria-labelledby="me-settings-heading">
          <h2 id="me-settings-heading">{settingsTitle}</h2>
          <div className="me-setting-list">
            <MeSettingRow label={titles.appearance} value={t('me.theme.' + theme)} icon={<MoonStars />} onClick={() => setPanel('appearance')} />
            <MeSettingRow label={titles.language} value={native} icon={<I.Globe />} onClick={() => setPanel('language')} />
            <MeSettingRow label={titles.preferences} icon={<I.Gear />} onClick={() => setPanel('preferences')} />
            <MeSettingRow label={titles.privacy} icon={<ShieldCheck />} onClick={() => setPanel('privacy')} />
          </div>
        </section>
      </div>

      {scrolled && <div aria-hidden className="me-status-cover" />}
      {panel && <ContextSheet className="me-settings-sheet" label={titles[panel]} onClose={closePanel}>
        <header className="me-panel-heading">
          <h2>{titles[panel]}</h2>
          <button ref={panelBack} data-context-close onClick={closePanel} aria-label={t(panel === 'logout' || panel === 'delete' ? 'common.back' : 'common.close')}>
            {panel === 'logout' || panel === 'delete' ? <I.Back /> : <I.X />}
          </button>
        </header>
        <div className="me-panel-content">
          {panel === 'account' && <>
            <form className="me-account-form" onSubmit={async event => {
              event.preventDefault()
              if (accountBusy||nickBusy) return
              if (!onNick) { unavailable(); return }
              setNickBusy(true);setNickError('')
              try{if(await onNick(nick.trim()||user.nick)===false)return;if(nickActive.current)setPanel(null)}catch(error){if(nickActive.current){if(error&&typeof error==='object'&&'pendingDisplayName'in error&&typeof error.pendingDisplayName==='string'){setNick(error.pendingDisplayName);setNickError(zh?'上次昵称是否保存还没能确认，已保留那次填写的内容，请点击「保存」重试。':'We could not confirm your previous name change. It has been restored here; select Save to retry.')}else setNickError(error&&typeof error==='object'&&'code'in error&&error.code==='VERSION_CONFLICT'?(zh?'账号资料已在另一处修改，请查看后重新保存昵称。':'Your profile changed elsewhere. Review it and save your name again.'):(zh?'还没能确认昵称是否保存，填写内容已保留，请再次点击「保存」。':'We could not confirm whether your name was saved. It is kept here; select Save again.'))}}finally{if(nickActive.current)setNickBusy(false)}
            }}>
              <label className="me-field">
                <span>{t('me.nick.ph')}</span>
                <input value={nick} maxLength={12} readOnly={accountBusy||nickBusy} onChange={event => setNick(event.currentTarget.value)} />
              </label>
              <button type="submit" disabled={accountBusy||nickBusy} className="me-primary btn-dark">{nickBusy?(zh?'正在保存…':'Saving…'):t('common.save')}</button>
              {nickError&&<p role="alert" className="me-reading">{nickError}</p>}
            </form>
            <div className="me-account-actions">
              {authentication && <ManagePasswordEntry key={authentication.service.scopeKey} service={authentication.service} disabled={accountBusy || nickBusy} zh={zh} open={() => setPanel('password')} />}
              <button className="me-setting-row" disabled={accountBusy||nickBusy} onClick={() => {
                setPanel(null)
                onSwitchAccount(manageAccount.current)
              }}>
                <span className="me-setting-icon" aria-hidden><ArrowsLeftRight /></span>
                <span className="me-setting-name">{t('me.switch')}</span>
                <I.Chevron className="me-setting-chevron" aria-hidden />
              </button>
              <button ref={signOut} className="me-setting-row" disabled={accountBusy||nickBusy} onClick={() => {
                setPanel('logout')
                panelBack.current?.focus({ preventScroll: true })
              }}>
                <span className="me-setting-icon" aria-hidden><SignOut /></span>
                <span className="me-setting-name">{t('me.logout')}</span>
                <I.Chevron className="me-setting-chevron" aria-hidden />
              </button>
              {dataRights && <button className="me-setting-row" disabled={accountBusy||nickBusy} onClick={() => { setPanel('delete'); panelBack.current?.focus({ preventScroll: true }) }}>
                <span className="me-setting-icon" aria-hidden><ShieldCheck /></span><span className="me-setting-name">{zh ? '注销账号' : 'Delete account'}</span><I.Chevron className="me-setting-chevron" aria-hidden />
              </button>}
            </div>
          </>}
          {panel === 'password' && authentication && <PasswordSetup key={authentication.service.scopeKey} service={authentication.service} mode="manage" onBusyChange={value=>{passwordBusy.current=value}} onComplete={() => authentication.service.changed()} onBack={() => setPanel('account')} />}
          {panel === 'delete' && dataRights && <div className="me-reading"><DataRights key={dataRights.sessionId + ':delete'} context={dataRights} mode="delete" authentication={authentication} /></div>}
          {panel === 'logout' && <>
            <p className="me-reading">{serviceAccount ? zh ? '你的星图与记忆保存在当前账号中，重新登录即可回来。' : 'Your atlas and memories stay in your account. Sign back in to return.' : t('me.logout.body')}</p>
            <div className="me-confirm">
              <button className="me-secondary" disabled={accountBusy} onClick={closePanel}>{t('me.logout.cancel')}</button>
              <button className="me-primary btn-dark" disabled={accountBusy} aria-busy={accountBusy} onClick={onLogout}>{t('me.logout.confirm')}</button>
            </div>
          </>}
          {accountNotice && (panel === 'account' || panel === 'logout') && <p className="me-reading" role={accountNotice === 'cancelled' ? 'status' : 'alert'}>
            {hostedNotice(accountNotice, zh)}
          </p>}
          {panel === 'appearance' && <div className="me-theme-options" role="group" aria-label={titles.appearance}>
            {(['auto', 'system', 'day', 'night'] as const).map(value => <button key={value} aria-pressed={theme === value} onClick={() => onTheme(value)}>
              {t('me.theme.' + value)}
            </button>)}
          </div>}
          {panel === 'language' && <LanguageOptions onSelect={closePanel} />}
          {panel === 'preferences' && <div className="me-preferences">
            <section>
              <h3>{t('me.group.a11y')}</h3>
              <div>
                <Switch on={large} onToggle={onToggleLarge} label={t('me.large')} desc={t('me.large.desc')} />
                <Switch on={readAloud} onToggle={onToggleRead} label={t('me.read')} desc={t('me.read.desc')} />
                <Switch on={calm} onToggle={onToggleCalm} label={t('me.calm')} desc={t('me.calm.desc')} />
              </div>
            </section>
            <section>
              <h3>{t('me.group.sense')}</h3>
              <div>
                <Switch on={haptics} onToggle={onToggleHaptics} label={t('me.haptics')} desc={t('me.haptics.desc')} />
                <Switch on={sound} onToggle={onToggleSound} label={t('me.sound')} desc={t('me.sound.desc')} />
              </div>
            </section>
          </div>}
          {panel === 'privacy' && <div className="me-reading">
            <TermsDisclosure key={aiPermission?.sessionId ?? 'local'} sessionId={serviceAccount ? aiPermission?.sessionId : undefined} />
            {serviceAccount && aiPermission ? <>
              <PrivacyStatement key={aiPermission.sessionId} {...aiPermission}>
                <TextStoragePermission {...aiPermission} />
                <PersonVoiceStoragePermission {...aiPermission} />
                <GiftStoragePermission {...aiPermission} />
                <GiftReturnsPermission {...aiPermission} />
                <GiftPhotoStoragePermission {...aiPermission} />
                <LetterStoragePermission {...aiPermission} />
                <LetterRepliesPermission {...aiPermission} />
                <GatherRepliesPermission {...aiPermission} />
                <ChatPhotoStoragePermission {...aiPermission} />
                <ChatImageRepliesPermission {...aiPermission} />
                <PersonPhotoStoragePermission {...aiPermission} />
                <PhotoStoragePermission {...aiPermission} />
                <AiTextPermission {...aiPermission} />
                <WorldActionPermission {...aiPermission} />
                <StoryBranchesPermission {...aiPermission} />
                <OfflineLifePermission {...aiPermission} />
              </PrivacyStatement>
              <ReportHistoryButton />
            </> : <>
            <h3>{t('me.group.privacy')}</h3>
            <ReportHistoryButton/>
            <p>{serviceAccount
              ? zh ? '人物资料、对话、珍藏与私人动态属于当前账号。你可以分别管理文字、照片保存与 AI 文字处理授权。' : 'Character details, chats, treasured memories and private posts belong to the current account. Manage text storage, photo storage and AI processing separately.'
              : zh ? '当前版本的对话和个人记忆保存在这台设备上。邀请链接和共创礼物由你主动分享。' : 'In this version, chats and personal memories are stored on this device. You choose when to share invitation links and collaborative gifts.'}</p>
            {aiPermission && <TextStoragePermission key={aiPermission.sessionId + ':storage'} {...aiPermission} />}
            {aiPermission && <PersonVoiceStoragePermission key={aiPermission.sessionId + ':person-voice'} {...aiPermission} />}
            {aiPermission && <GiftStoragePermission key={aiPermission.sessionId + ':gifts'} {...aiPermission} />}
            {aiPermission && <GiftReturnsPermission key={aiPermission.sessionId + ':gift-returns'} {...aiPermission} />}
            {aiPermission && <GiftPhotoStoragePermission key={aiPermission.sessionId + ':gift-photos'} {...aiPermission} />}
            {aiPermission && <LetterStoragePermission key={aiPermission.sessionId + ':letter-storage'} {...aiPermission} />}
            {aiPermission && <LetterRepliesPermission key={aiPermission.sessionId + ':letter-replies'} {...aiPermission} />}
            {aiPermission && <GatherRepliesPermission key={aiPermission.sessionId + ':gather-replies'} {...aiPermission} />}
            {aiPermission && <ChatPhotoStoragePermission key={aiPermission.sessionId + ':chat-photo'} {...aiPermission} />}
            {aiPermission && <ChatImageRepliesPermission key={aiPermission.sessionId + ':chat-image-replies'} {...aiPermission} />}
            {aiPermission && <PersonPhotoStoragePermission key={aiPermission.sessionId + ':person-photos'} {...aiPermission} />}
            {aiPermission && <PhotoStoragePermission key={aiPermission.sessionId + ':photos'} {...aiPermission} />}
            <h3>{t('me.group.ai')}</h3>
            <p>{t('ai.body')}</p>
            {aiPermission && <AiTextPermission key={aiPermission.sessionId} {...aiPermission} />}
            {aiPermission && <WorldActionPermission key={aiPermission.sessionId + ':world-actions'} {...aiPermission} />}
            </>}
            {dataRights && <details ref={exportDetails} open={exportOpen} onToggle={event=>setExportOpen(event.currentTarget.open)} className="me-rights-disclosure"><summary>{zh ? '下载我的资料' : 'Download my data'}</summary><DataRights key={dataRights.sessionId + ':export'} context={dataRights} mode="export" authentication={authentication} /></details>}
            <small>{serviceAccount ? '西界 · Elynear' : t('me.footer')}</small>
          </div>}
        </div>
      </ContextSheet>}
      {unavailableText && <div className="pointer-events-none absolute inset-0 z-[150]"><Toast text={unavailableText} dark={night} /></div>}
    </section>
  )
}

function MeSettingRow({ label, value, icon, onClick }: {
  label: string; value?: string; icon: React.ReactNode; onClick: () => void
}) {
  return <button className="me-setting-row" aria-haspopup="dialog" onClick={onClick}>
    <span className="me-setting-icon" aria-hidden>{icon}</span><span className="me-setting-name">{label}</span>
    {value && <span className="me-setting-value">{value}</span>}
    <I.Chevron className="me-setting-chevron" aria-hidden />
  </button>
}
