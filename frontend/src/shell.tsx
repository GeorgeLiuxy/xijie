import { Fragment, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {ReportHistoryButton, useContentReports} from './ContentReports'
import { splitModels } from './mobile/offlineModels'
import { OfflinePackDetails } from './mobile/OfflinePackDetails'
import {StandingNotice, useAccountStatus} from './Governance'
import { ActivitySetting } from './operations/ActivitySetting'
import { AppleLogo, ArrowRight, ArrowsLeftRight, BellSimple, GoogleLogo, Key, Compass, NotePencil, CircleNotch, MoonStars, Password as PasswordIcon, ShieldCheck, SignOut, Sun, Wallet, UserPlus, WechatLogo } from '@phosphor-icons/react'
import { useI18n, fmtClock, LANGS, COUNTRIES, initialAuthCountry, rememberAuthCountry, isZh, type WorldId } from './i18n'
import type { Person, Theme, User } from './model'
import { WORLDS } from './worlds'
import { I, Sheet, Switch, Toast, haptic, chime, fxPrefs, useStatusTone, NightCtx, type BarTone } from './ui'
import { isNativeRuntime, useBrowserBackStep, useNativeBack } from './mobile/back'
import { plotFlight } from './mobile/launch'
import { ContextSheet } from './mobile/ContextSheet'
import { ChatPushPanel } from './mobile/ChatPushPanel'
import { authorizeDemoProvider, DEMO_SMS_CODE, requestDemoSms, verifyDemoSms, type SmsChallenge } from './auth/preview'
import { IdentityRequestError, type IdentityNotice } from './auth/useIdentitySession'
import { AiTextPermission, TextStoragePermission, PersonVoiceStoragePermission, PhotoStoragePermission, PersonPhotoStoragePermission, GiftStoragePermission, GiftReturnsPermission, GiftPhotoStoragePermission, LetterStoragePermission, LetterRepliesPermission, GatherRepliesPermission, ChatPhotoStoragePermission, ChatImageRepliesPermission, WorldActionPermission } from './auth/AiTextPermission'
import { PermissionSettings } from './auth/PermissionSettings'
import { LoginDocument, loginDocumentTitle, TermsDisclosure, useLoginDocumentText, type LoginDocumentKind } from './auth/LoginDocument'
import { isPlayRelease } from './commerce/freePlay'
import { DataRights } from './auth/DataRights'
import type { RightsContext } from './auth/dataRightsClient'
import type { SocialProvider } from './auth/nativeAuth'
import { allowOfflineGuest, orderedMethods, isAccountChannel, type LoginPolicy, type SignInChannel } from './auth/loginPolicy'
import { AccountAccess, type AccountStep } from './auth/AccountAccess'
import { BindEmail } from './auth/BindEmail'
import { LinkGoogle } from './auth/LinkGoogle'
import { EmailAccess, EmailProof } from './auth/EmailAccess'
import { EnvelopeSimple } from '@phosphor-icons/react'
import type { AccountAuthenticationControls, AuthenticationMethods, PasswordPolicy, PasswordService } from './auth/password'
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
  const mark = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const logo = mark.current
    const surface = logo?.parentElement
    if (!playing || !surface || !logo) return
    plotFlight(surface, logo)
  }, [playing])
  return <div className="auth-brand auth-identity">
    <div className="auth-logo" aria-hidden>
      {playing && <svg className="launch-trails" fill="none" strokeLinecap="round">
        <path className="launch-comet launch-warm" pathLength={100} />
        <path className="launch-comet launch-cool" pathLength={100} />
      </svg>}
      <span className="auth-butterfly" ref={mark}>
        {playing && <><span className="brand-wing" /><span className="brand-wing" /></>}
      </span>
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
          return <span key={w} className="absolute h-2.5 w-2.5 -ml-[5px] -mt-[5px] rounded-full dot-fly" style={{ left: x, top: y, background: WORLDS[w].accent, boxShadow: `0 0 16px 4px ${WORLDS[w].glow}`, ['--dx' as string]: `${-x}px`, ['--dy' as string]: `${-y}px`, animationDelay: `${i * 0.02}s`, animationDuration: '0.18s' } as React.CSSProperties} />
        })}
        <span className="auth-butterfly" />
      </div>
    </div>
  )
}

/** Recovery never offers a new login while the current account is unresolved. */
export function SessionRecovery({ offline, connecting, onRetry }: {
  offline: boolean; connecting: boolean; onRetry: () => Promise<void>
}) {
  const { lang } = useI18n()
  const zh = isZh(lang)
  const [retrying, setRetrying] = useState(false)
  const message = offline
    ? zh ? '网络已断开，联网后会自动重试。' : 'You’re offline. We’ll reconnect automatically.'
    : connecting || retrying
      ? zh ? '正在连接西界…' : 'Connecting to Elynear…'
      : zh ? '暂时无法确认登录状态，请稍后重试。' : 'We couldn’t confirm your sign-in. Please try again.'
  return <div className="session-recovery auth-return auth-checking absolute inset-0">
    <div className="auth-body">
      <AuthBrand />
      <div className="px-7 text-center text-sm pb-[calc(1rem+var(--app-safe-bottom))]">
        <p role="status" className="text-ink-soft">{message}</p>
        {!offline && <button type="button" disabled={retrying}
          className="auth-accent auth-method-link mt-2 min-w-24 disabled:opacity-60"
          onClick={async () => {
            if (retrying) return
            setRetrying(true)
            try { await onRetry() } finally { setRetrying(false) }
          }}>{zh ? '重试' : 'Try again'}</button>}
      </div>
    </div>
  </div>
}

/* ============================== 登录 ============================== */
/* 启动时的蝶翼在登录页原位落定，触摸或聚焦立即结束。 */
export type EmbeddedAuthControls = {
  localEntry?: boolean
  offline?: boolean
  phoneOnly?: boolean
  state: 'ready' | 'unavailable'
  providers:Record<SocialProvider,boolean>
  loginPolicy?: LoginPolicy
  providerState?: 'loading' | 'ready' | 'failed'
  retryProviders?: () => void
  googleNative?:boolean
  googleNeedsOtherApp?:boolean
  startProvider:(provider:SocialProvider,signal:AbortSignal,acceptedTerms?:string,useBrowser?:boolean)=>Promise<void>
  cancelProvider?:()=>Promise<void>
  requestCode: (dial: string, phone: string, signal: AbortSignal, acceptedTerms?:string) => Promise<SmsChallenge>
  verifyCode: (challenge: SmsChallenge, code: string, signal: AbortSignal) => Promise<{ status: 'verified' | 'incorrect' | 'expired' }>
  onComplete: () => Promise<boolean>
  onRetry: () => void
  password: PasswordService
  purpose: 'sign_in' | 'switch'
  onPasswordComplete: () => Promise<boolean>
  providerNotice?: IdentityNotice | null
  providerPending?: boolean
  providerProgress?: 'waiting' | 'processing' | 'unconfirmed'
}

type AuthFlowProps = { intro: boolean; onTheme?: (theme: Theme) => void; onCancel?: () => void; onGuest?: () => void; onExplore?: () => void; onCancelDeletion?: () => void; onOpenReceipt?: () => void; method?: 'sms' | 'password'; onMethodChange?: (method: 'sms' | 'password') => void; message?: string } & (
  | { onDone: (user: User) => void; embedded?: never }
  | { embedded: EmbeddedAuthControls; onDone?: never }
)

function hostedNotice(notice: IdentityNotice, zh: boolean) {
  if (notice === 'google-picker-unavailable') return zh ? '暂时无法在这台手机上选择 Google 账号，可以改用浏览器登录。' : 'The Google account chooser is unavailable. You can sign in with your browser instead.'
  if (notice === 'google-link-required') return zh ? '这个邮箱已有西界账号。请用原方式登录，再到「我 → 账号管理」关联 Google，继续使用原来的资料。' : 'An Elynear account already uses this email. Sign in as before, then link Google under Me → Account to keep your data.'
  if (notice === 'google-linked-elsewhere') return zh ? '这个 Google 账号已关联其他西界账号。请选择另一个 Google 账号。' : 'This Google account is linked to another Elynear account. Choose a different Google account.'
  if (notice === 'google-trial-restricted') return zh ? '这次内测仅对受邀的 Google 账号开放。请选择受邀账号。' : 'Choose the Google account invited to this trial.'
  if (notice === 'google-proof-expired') return zh ? '账号验证已过期，请重新验证后关联 Google。' : 'Verify your Elynear account again to link Google.'
  if (notice === 'cancelled') return zh ? '已取消本次授权。' : 'Authorization was cancelled.'
  if (notice === 'failed') return zh ? '授权未完成，请重试。' : 'Authorization did not complete. Try again.'
  return zh ? '账号服务暂时无法处理，请重试。' : 'The account service is unavailable. Try again.'
}

type LoginChannel = SignInChannel
function ChannelMark({ channel, size = 27 }: { channel: LoginChannel; size?: number }) {
  const Icon = { apple: AppleLogo, wechat: WechatLogo, google: GoogleLogo, password: Key, sms: ShieldCheck, account: UserPlus, email: EnvelopeSimple }[channel]
  return <Icon size={size} weight={channel === 'apple' || channel === 'wechat' ? 'fill' : 'regular'} aria-hidden />
}

function usePhonePolicy(embedded?: EmbeddedAuthControls) {
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ scope: string; policy: PasswordPolicy | null }>()
  // The two capability requests start together. Receiving the initial channel
  // revision must not cancel and repeat the phone request on every app launch.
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
    refresh: useCallback(() => setAttempt(n => n + 1), []),
    retry: () => { setResult(undefined); setAttempt(n => n + 1) },
  }
}

export function AuthFlow({ intro, onDone, onTheme, onCancel, onGuest, onExplore, onCancelDeletion, onOpenReceipt, embedded, method: selectedMethod = 'sms', onMethodChange, message: externalMessage }: AuthFlowProps) {
  // A self-declaration for this distribution only. Never require age consent to erase an account.
  const adultEdition = isPlayRelease()
  const adultSignIn = adultEdition && !onCancelDeletion
  const [guestAdult, setGuestAdult] = useState(false)
  const { policy: phonePolicy, retry: retryPhonePolicy, refresh: refreshPhonePolicy } = usePhonePolicy(embedded)
  const settings = embedded?.loginPolicy
  // PasswordLogin scopes in-flight submissions to the policy object. Keep it
  // stable when keypad, agreement and progress updates re-render this page.
  const policy = useMemo(() => phonePolicy && settings?.resetEnabled === false && phonePolicy.resetEnabled
    ? { ...phonePolicy, resetEnabled: false } : phonePolicy, [phonePolicy, settings?.resetEnabled])
  const guestAllowed = !embedded || (settings ? settings.channels.includes('guest')
    : embedded.providerState === 'ready' || embedded.providerState === 'failed' && allowOfflineGuest())
  const [manualMethod, setManualMethod] = useState<'sms' | 'password'>()
  const chooseMethod = (value: 'sms' | 'password') => {
    setManualMethod(value)
    onMethodChange?.(value)
  }
  // Before smsEnabled was added to the response, a valid policy implied SMS support.
  const smsDisabled = !!embedded && (!policy || policy.smsEnabled === false || !!settings && !settings.channels.includes('sms'))
  const canUsePassword = !!embedded && policy?.enabled === true && (!settings || settings.channels.includes('password'))
  const mainEntry = embedded?.purpose === 'sign_in' && !embedded.phoneOnly && !onCancel && !!onExplore
  const localEntry = mainEntry && embedded?.localEntry
  const [requestedLogin, setRequestedLogin] = useState(false)
  const [connectionNotice, setConnectionNotice] = useState(false)
  const ordered = settings && embedded ? orderedMethods(settings, !smsDisabled, canUsePassword, embedded.providers) : undefined
  const [accountStep, setAccountStep] = useState<AccountStep|'email'>()
  const [emailDraft,setEmailDraft]=useState('')
  const emailBack=useRef<(()=>boolean)|undefined>(undefined)
  const accounts = embedded && !embedded.phoneOnly && embedded.state === 'ready' ? ordered?.filter(isAccountChannel) ?? [] : []
  const accountOpen = !!accountStep && accounts.length > 0
  const hasEmailCodes = settings?.passwordlessEmail===true && accounts.includes('email')
  const emailFirst = hasEmailCodes && accounts[0]==='email'
  const preferred = mainEntry && ordered ? ordered[0] : undefined
  const requested = manualMethod ?? (selectedMethod === 'password' ? 'password' : undefined)
  const chosen = requested && (!ordered || ordered.includes(requested)) ? requested : preferred
  const method = canUsePassword && (smsDisabled || chosen === 'password') ? 'password' : 'sms'
  const noPhone = smsDisabled && !canUsePassword
  const { t, lang } = useI18n()
  const night = useContext(NightCtx)
  useStatusTone(night ? 'light' : 'dark')
  const reduceMotion = fxPrefs.calm || globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const [playing, setPlaying] = useState(() => intro && !reduceMotion)
  const [step, setStep] = useState<'phone' | 'code'>('phone')
  const [resettingPassword, setResettingPassword] = useState(false)
  // Without SMS the password form is the entry screen, not a nested step.
  const accountFirst = !accountOpen && accounts.length > 0 && step === 'phone' &&
    (mainEntry ? isAccountChannel(chosen) : !manualMethod)
  const passwordStep = !accountOpen && !accountFirst && mainEntry && method === 'password' && ((!smsDisabled && preferred !== 'password') || resettingPassword)
  const landing = !accountOpen && mainEntry && !passwordStep && step === 'phone'
  const socialFirst = landing && chosen && chosen !== 'sms' && chosen !== 'password' && !isAccountChannel(chosen) && embedded?.providerState === 'ready' ? chosen : undefined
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
    if (guestAllowed && adultEdition) setSheet('guest')
    else if (guestAllowed) onGuest?.()
  }, [loginDocument, onGuest, guestAllowed, adultEdition])
  const [provider, setProvider] = useState<SocialProvider | null>(null)
  const [success, setSuccess] = useState(false)
  const [notice, setNotice] = useState<'agreement' | 'unavailable' | 'session-check' | 'incorrect' | 'expired' | 'canceled' | 'rate-limited' | 'invalid-phone' | 'registration-closed' | 'existing-account' | null>(null)
  const [providerError, setProviderError] = useState<string | false>(false)
  const startedProvider = useRef(false)
  const [pending, setPending] = useState<'sms' | 'verify' | 'provider' | null>(null)
  const [passwordBusy,setPasswordBusy]=useState(false),passwordBusyRef=useRef(false),passwordBack=useRef<(()=>void)|undefined>(undefined)
  const verifyingAccount = !!embedded && (pending === 'verify'||passwordBusy)
  const activeRequest = useRef<AbortController | null>(null)
  const refreshProviders = embedded?.retryProviders
  useEffect(() => {
    if (!localEntry || embedded?.offline || embedded?.state !== 'ready') return
    setConnectionNotice(false)
    if (terms.result.status === 'retryable') terms.retry()
  }, [localEntry, embedded?.offline, embedded?.state])
  useEffect(() => {
    if (!refreshProviders || !landing || pending || success || passwordBusy || sheet || loginDocument || embedded?.providerPending) return
    const onResume = () => {
      if (document.visibilityState === 'visible' && navigator.onLine !== false) {
        refreshProviders()
        refreshPhonePolicy()
      }
    }
    document.addEventListener('visibilitychange', onResume)
    window.addEventListener('online', onResume)
    return () => {
      document.removeEventListener('visibilitychange', onResume)
      window.removeEventListener('online', onResume)
    }
  }, [refreshProviders, refreshPhonePolicy, landing, pending, success, passwordBusy, sheet, loginDocument, embedded?.providerPending])
  useEffect(() => {
    if (sheet === 'guest' && !guestAllowed) setSheet(null)
  }, [sheet, guestAllowed])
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
  useEffect(() => { if (!playing) return; const id = window.setTimeout(() => setPlaying(false), 720); return () => clearTimeout(id) }, [playing])
  useEffect(() => () => {
    activeRequest.current?.abort()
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
        else if (error instanceof IdentityRequestError && error.code === 'AUTH_EXISTING_ACCOUNT_REQUIRED') {
          setChallenge(null)
          setCode('')
          setStep('phone')
          setNotice('existing-account')
        }
        else if (error instanceof IdentityRequestError && error.code === 'AUTH_REGISTRATION_CLOSED') {
          if (action === 'provider') setProviderError(registrationMessage)
          else setNotice('registration-closed')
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
    if (accountOpen) {
      if (accountStep==='email' && emailBack.current?.()) return
      if (!passwordBusyRef.current) { setAccountStep(accountStep==='login' || accountStep==='email' ? undefined : 'login'); setNotice(null) }
      return
    }
    if (method === 'password') {
      if (passwordBusyRef.current) return
      if (!mainEntry && smsDisabled && !resettingPassword) onCancel?.()
      else passwordBack.current?.()
    }
    else if (step === 'code') backToPhone()
    else { cancelRequest(); onCancel?.() }
  }
  useNativeBack(() => { backFromAuth(); return true }, !!onCancel || passwordStep || accountOpen ||
    (!mainEntry && method === 'password' && (!smsDisabled || resettingPassword)) || step === 'code', 20, authRoot)

  useBrowserBackStep(accountOpen || passwordStep || step === 'code' || !!sheet || !!loginDocument)

  const phoneIssue = phoneInputError(dial, phone, isZh(lang))
  function canProceed() {
    if (embedded?.providerPending || finishing.current) return false
    if (embedded?.offline) { setConnectionNotice(true); return false }
    if (agree) {
      if (notice === 'session-check') setNotice(null)
      return true
    }
    setNotice('agreement')
    agreementInput.current?.focus()
    haptic(24)
    return false
  }

  function choosePassword() {
    cancelRequest()
    setStep('phone')
    setNotice(null)
    if (accounts.length) {setAccountStep('login');return}
    chooseMethod('password')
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

  async function finish(complete: () => void | Promise<boolean>) {
    if (finishing.current) return
    finishing.current = true
    codeInput.current?.blur()
    setSuccess(true)
    // Run the session check alongside the confirmation effect. A failed read
    // leaves this form mounted, so release both the submit and back guards.
    const ready = await complete()
    if (ready === false) {
      finishing.current = false
      passwordBusyRef.current = false
      setPasswordBusy(false)
      setSuccess(false)
      if (accountStep === 'register' || accountStep==='email') setAccountStep(undefined)
      if (step === 'code') { setCode(''); setChallenge(null); setStep('phone') }
      setNotice('session-check')
      return
    }
    haptic([10, 40, 20])
    chime('connect')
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

  function confirmProvider(useBrowser=false) {
    if (embedded) {
      if (!provider || !providerReady || !canProceed()) return
      startedProvider.current = true
      void runRequest('provider',signal=>embedded.startProvider(provider,signal,acceptedTerms,useBrowser),()=>{})
      return
    }
    if (!previewAuth || !provider || provider === 'google' || !canProceed()) return
    void runRequest('provider', (signal) => previewAuth.authorizeDemoProvider(provider, signal), (identity) => {
      setSheet(null)
      finish(() => onDone({ phone: '', dial: '', nick: t(`auth.nick.${provider}`), ...identity }))
    })
  }

  const zh = isZh(lang)
  const registrationMessage = settings?.registration === 'invite'
    ? zh ? '新用户请先打开邀请链接，已有账号可直接登录。' : 'New here? Open your invitation link first. Existing accounts can sign in.'
    : zh ? '暂时停止新用户注册，已有账号可继续登录。' : 'Registration is paused. Existing accounts can still sign in.'
  if (!embedded && !previewAuth) {
    return <div className="auth-root absolute inset-0 grid place-items-center px-6" role="alert">
      {zh ? '账号服务暂时不可用，请稍后重试。' : 'The account service is unavailable. Please try again.'}
    </div>
  }
  const unavailable = embedded?.state === 'unavailable'
  const showGoogle = embedded?.purpose === 'sign_in' && !unavailable && embedded.providers.google && step === 'phone' && method === 'sms'
  const noticeText = notice === 'session-check'
    ? unavailable ? zh ? '暂时无法确认登录状态，请重试。' : 'Could not confirm your sign-in. Please try again.'
      : zh ? '登录已失效，请重新登录。' : 'Your session has expired. Please sign in again.'
    : unavailable || embedded && notice === 'unavailable'
    ? zh ? '账号服务暂时不可用，请稍后重试。' : 'The account service is unavailable. Please try again.'
    : notice === 'existing-account' ? zh ? '未能验证已有账号。请使用最初的登录方式重试。' : 'We could not verify an existing account. Try the sign-in method you originally used.'
    : notice === 'registration-closed' ? registrationMessage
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
    choosePassword()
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

  function agreementControl(inProvider = false, linksOnly = false) {
    const active = inProvider === Boolean(provider)
    const invalid = active && notice === 'agreement'
    const errorId = `${feedbackId}-agreement`
    const termsNotice = terms.result.status === 'missing'
      ? zh ? '当前版本未提供服务条款正文。' : 'Terms of Service text is unavailable in this version.'
      : terms.result.status === 'retryable' ? zh ? '服务条款暂时无法读取，可点开重试。' : 'The terms could not be loaded. Open them to try again.' : embedded && terms.result.status === 'loading' ? zh ? '正在读取服务条款…' : 'Loading the terms…' : ''
    const termsNoticeId = `${feedbackId}-terms-${inProvider ? 'provider' : 'form'}`
    const expanded = (landing || passwordStep || accountOpen) && !inProvider
    return <div className={expanded ? 'auth-legal' : undefined}>
      <div className="auth-secondary flex flex-wrap items-center justify-center gap-x-1.5 text-[12px]">
        {!linksOnly && <button type="button" role="checkbox" ref={active ? agreementInput : undefined} onClick={() => { setAcceptedDocument(agree ? undefined : displayedDocument); if (notice === 'agreement') setNotice(null) }}
          disabled={success || !!pending || verifyingAccount || !displayedDocument} aria-checked={agree} aria-label={adultSignIn ? (zh ? '我已年满 18 岁，同意服务条款和隐私政策' : 'I am 18 or older and agree to the Terms and Privacy Policy') : embedded?.phoneOnly ? (zh ? '同意《服务条款》《隐私政策》' : 'I agree to the Terms and Privacy Policy') : t('auth.agree')} aria-describedby={[invalid && errorId, termsNotice && termsNoticeId].filter(Boolean).join(' ') || undefined} data-invalid={invalid}
          className="auth-agreement flex min-h-11 items-center gap-2">
          <span className="auth-agree-mark h-4 w-4 shrink-0 rounded-full flex items-center justify-center transition-colors" aria-hidden>{agree && <I.Check className="h-3 w-3" />}</span>
          {adultSignIn ? (zh ? '我已满 18 岁，同意' : 'I’m 18+ and agree to') : zh ? expanded ? '我已阅读并同意' : '同意' : 'I agree to'}
        </button>}
        {(['terms', 'privacy', 'ai'] as const).filter(kind => !embedded?.phoneOnly || kind !== 'ai').map(kind =>
          <Fragment key={kind}>
          {expanded && kind === 'privacy' && <span>{linksOnly ? '·' : zh ? '和' : 'and'}</span>}
          <button type="button" aria-haspopup="dialog" disabled={success || verifyingAccount} className={expanded ? 'auth-accent auth-document-link' : 'auth-accent min-h-11 underline underline-offset-2'} data-document={kind}
            onClick={event => { documentOpener.current = event.currentTarget; setLoginDocument(kind) }}>
            {expanded && kind === 'ai' ? (zh ? '了解 AI 如何参与对话' : 'How AI takes part in conversations')
              : expanded && zh ? '《' + loginDocumentTitle(kind, zh) + '》' : expanded && kind === 'terms' ? 'Terms' : loginDocumentTitle(kind, zh)}
          </button>
          </Fragment>)}
      </div>
      {!linksOnly && termsNotice && <p id={termsNoticeId} className="auth-secondary text-center text-[12px]" role="status">{termsNotice}</p>}
      {invalid && <p id={errorId} className="auth-inline-error text-center" role="alert">{t('auth.feedback.agreement')}</p>}
    </div>
  }

  const language = LANGS.find(l => l.code === lang)?.native ?? 'English'
  const backStep = step === 'code' || passwordStep || accountOpen
  const shortcuts = !embedded?.phoneOnly && !unavailable && (!embedded || embedded.providers.apple || embedded.providers.wechat)
  const availableProviders = embedded && !embedded.phoneOnly && !unavailable &&
    (!embedded.providerState || embedded.providerState === 'ready')
    ? (ordered ?? ['apple', 'wechat', 'google'] as const).filter((channel): channel is SocialProvider =>
        channel !== 'sms' && channel !== 'password' && !isAccountChannel(channel) && embedded.providers[channel]) : []
  const hasPhoneChannels = !settings || settings.channels.some(channel => channel === 'sms' || channel === 'password')
  const readingMethods = !unavailable && ((hasPhoneChannels && policy === undefined) || (!embedded?.phoneOnly && embedded?.providerState === 'loading' && !availableProviders.length))
  function retryMethods() {
    if (!embedded) return
    if (unavailable) embedded.onRetry()
    else retryPhonePolicy()
    if (!embedded.phoneOnly) embedded.retryProviders?.()
  }
  function providerShortcut(channel: SocialProvider) {
    if (embedded && !embedded.providers[channel]) return null
    const Icon = channel === 'apple' ? AppleLogo : channel === 'google' ? GoogleLogo : WechatLogo
    return <button type="button" aria-haspopup="dialog" disabled={passwordBusy || !!pending || success || verifyingAccount || embedded?.providerPending}
      aria-label={t('auth.methods.provider', { provider: t('auth.' + channel) })}
      onClick={() => openMethods(channel)}><Icon size={26} weight="fill" aria-hidden /></button>
  }
  const channelLabel = (channel: LoginChannel) => channel==='email' && hasEmailCodes ? (zh?'使用邮箱继续':'Continue with email') : isAccountChannel(channel) ? (zh ? '账号登录' : 'Sign in with an account') : channel === 'sms' ? (zh ? '使用验证码登录' : 'Use a verification code') : channel === 'password'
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
    google: embedded?.googleNative ? zh ? '选择手机上的 Google 账号登录西界。' : 'Choose a Google Account on this device.'
      : zh ? '选择要使用的 Google 账号，确认后将返回西界。' : 'Choose a Google Account to continue to Elynear.',
  }
  const progressText = embedded?.providerProgress === 'unconfirmed'
    ? zh ? '暂未收到授权结果，正在重新确认。' : 'Still checking the result of your authorization.'
    : embedded?.providerProgress === 'processing'
      ? zh ? '正在确认登录信息…' : 'Verifying your sign-in…'
      : zh ? '请在授权页面完成验证，返回后会自动继续。' : 'Finish authorization to continue when you return.'
  const providerBusy = pending === 'provider' || !!embedded?.providerPending
  const providerReady = !embedded || !!provider && availableProviders.includes(provider)
  const passwordLanding = method === 'password' && !socialFirst && !accountFirst && !accountOpen
  const unifiedPasswordLanding = passwordLanding && canUsePassword && accounts.length > 0
  const guestEntry = landing && guestAllowed && <button type="button" disabled={blocked} aria-haspopup="dialog"
    className={passwordLanding ? 'auth-guest-top' : undefined} onClick={() => setSheet('guest')}>
    {guestLabel}{!passwordLanding && <ArrowRight size={17} aria-hidden />}
  </button>
  const alternatives: LoginChannel[] = ordered
    ? ordered.filter(id => isAccountChannel(id) ? hasEmailCodes
      ? (!accountFirst || id!==accounts[0]) && (!unifiedPasswordLanding || id==='email')
      : !accountFirst && !unifiedPasswordLanding && id===accounts[0] :
      !(accountFirst && id==='password') && (accountFirst || id !== (socialFirst ?? method)) && !(passwordLanding && id === 'sms'))
    : noPhone ? [] : [...availableProviders]
  if (!ordered && canUsePassword && method !== 'password') alternatives.push('password')
  const loadFailed = unavailable || embedded?.providerState === 'failed' || (policy === null && hasPhoneChannels)
  // The installed app knows its own landing page. Only an explicit tap needs
  // live capabilities. Never invent a channel, or a grant, while disconnected.
  const localLanding = localEntry && landing && !embedded.providerPending && notice !== 'session-check'
    && (unavailable || noPhone && !availableProviders.length && !accounts.length && (readingMethods || loadFailed))
  const offlineText = zh ? '网络不可用，请联网后再登录。' : 'You’re offline. Reconnect to sign in.'
  const guestOnly = mainEntry && noPhone && guestAllowed && !readingMethods && !loadFailed && !availableProviders.length && !accounts.length
  const guestBlocked = blocked || (adultEdition && !guestAdult)
  const guestOptions = <>
    {adultEdition && <label className="auth-secondary flex min-h-11 items-center justify-center gap-2 text-sm">
      <input type="checkbox" className="size-4 accent-current" checked={guestAdult} onChange={event => setGuestAdult(event.currentTarget.checked)} />
      {zh ? '我已年满 18 岁' : 'I am 18 or older'}
    </label>}
    <div className="auth-guest-options">
    <button type="button" disabled={guestBlocked} onClick={() => { setSheet(null); onExplore?.() }}>
      <Compass size={25} aria-hidden />
      <span>{zh ? '看看彼岸' : 'Explore worlds'}<small>{zh ? '在全景中漫游，看看昼夜变化' : 'Explore panoramic views from day to night'}</small></span>
      <I.Chevron className="h-4 w-4" />
    </button>
    {onGuest && <button type="button" disabled={guestBlocked} onClick={() => { setSheet(null); onGuest() }}>
      <NotePencil size={25} aria-hidden />
      <span>{zh ? '写回忆' : 'Write a memory'}<small>{zh ? '草稿保存在这台设备上' : 'Drafts are saved on this device'}</small></span>
      <I.Chevron className="h-4 w-4" />
    </button>}
  </div></>
  function renderAlternatives(choices: LoginChannel[], title: boolean) {
    return choices.length > 0 && <div className="auth-alternatives" data-single={choices.length === 1 || undefined} role="group" aria-label={t('auth.methods.other')}>
      {choices.length > 1 && title && !passwordLanding && <p aria-hidden>{t('auth.methods.other')}</p>}
      <div>
        {choices.map(channel =>
          <button type="button" key={channel} aria-label={channelLabel(channel)}
            aria-haspopup={channel !== 'password' && channel !== 'sms' && !isAccountChannel(channel) ? 'dialog' : undefined}
            data-channel={channel} data-status="ready" disabled={blocked}
            onClick={() => isAccountChannel(channel) ? setAccountStep(channel==='email' && hasEmailCodes?'email':'login') : channel === 'password' ? choosePassword() : channel === 'sms' ? chooseMethod('sms') : openMethods(channel)}>
            <ChannelMark channel={channel} />
            <span aria-hidden>{choices.length === 1 ? channelLabel(channel) : channel==='email' && hasEmailCodes ? (zh?'邮箱':'Email') : isAccountChannel(channel) ? (zh?'账号':'Account') : channel === 'password' ? (zh ? '密码' : 'Password') : channel === 'sms' ? (zh ? '验证码' : 'SMS') : t('auth.' + channel)}</span>
          </button>)}
      </div>
    </div>
  }
  const promoted = mainEntry ? settings?.promotedChannels : undefined
  const visibleChoices = promoted ? alternatives.filter(id => promoted.includes(id)) : alternatives
  const moreChoices = promoted ? alternatives.filter(id => !promoted.includes(id)) : []
  const retryOptions = !localLanding && !accountOpen && embedded?.providerState === 'failed'
    && embedded.retryProviders && !embedded.phoneOnly && !passwordStep && !resettingPassword && step === 'phone' &&
    <button type="button" className="auth-accent auth-method-link" disabled={blocked} onClick={embedded.retryProviders}>
      {zh ? '其他登录方式加载失败，点此重试' : 'Other sign-in options could not load. Tap to retry.'}
    </button>
  const entryOptions = (landing || accountFirst) && <>
    {!passwordLanding && guestEntry && <div className="auth-guest-links">{guestEntry}</div>}
    {renderAlternatives(visibleChoices, !moreChoices.length)}
    {mainEntry && embedded?.googleNeedsOtherApp && embedded.providerState === 'ready' && !embedded.offline &&
      <p className="auth-feedback" role="status">{zh
        ? '这个版本无法使用 Google 登录。请打开从 Google Play 安装的「西界」登录。'
        : 'Google sign-in is unavailable in this version. Open Elynear installed from Google Play to sign in.'}</p>}
    {accountFirst && retryOptions}
    {moreChoices.length > 0 && <details className="auth-more-methods">
      <summary>{zh ? '其他登录方式' : 'More sign-in options'}</summary>
      {renderAlternatives(moreChoices, false)}
    </details>}
  </>
  return (
    <div ref={authRoot} className="auth-root absolute inset-0 overflow-hidden" data-landing={landing || undefined} data-tone={night ? 'night' : 'day'} data-playing={playing} data-sms-disabled={smsDisabled || undefined} data-stage={accountOpen ? 'account' : localLanding || noPhone || socialFirst || accountFirst ? 'methods' : step === 'code' ? 'code' : method}
      onPointerDownCapture={() => playing && setPlaying(false)}
      onFocusCapture={event => {
        if (playing) setPlaying(false)
        if (event.target instanceof HTMLInputElement) event.currentTarget.dataset.editing = 'true'
      }}
      onBlurCapture={event => { delete event.currentTarget.dataset.editing }}
      onKeyDown={event => {
        if ((onCancel || backStep) && !sheet && !loginDocument && event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault()
          backFromAuth()
        }
      }}>

      {success && <span role="status" style={{ animationDelay: '150ms' }} className="animate-fade pointer-events-none absolute inset-x-4 bottom-5 z-30 mx-auto w-fit rounded-full bg-paper px-4 py-2 text-sm text-ink shadow-sm">
        {zh ? '正在确认账号…' : 'Checking your account…'}
      </span>}
      <div inert={success || !!sheet || !!loginDocument} aria-hidden={sheet || loginDocument ? true : undefined} className="contents">
        <button onClick={() => setSheet('lang')} aria-label={t('lang.title') + ' · ' + language} aria-haspopup="dialog" aria-expanded={sheet === 'lang'} className="auth-lang" data-leading={!onCancel} data-back={backStep || undefined}>
          <I.Globe className="h-5 w-5" />{language}<I.Chevron className="h-3 w-3 rotate-90" />
        </button>
        {passwordLanding && guestEntry}
        {!onCancel && onTheme && <button type="button" className="auth-theme" aria-label={zh ? night ? '切换到日间' : '切换到夜间' : night ? 'Switch to day' : 'Switch to night'}
          onClick={() => onTheme(night ? 'day' : 'night')}>{night ? <Sun size={23} /> : <MoonStars size={23} />}</button>}

        {!success && (backStep || onCancel) && (
          <button onClick={backFromAuth} disabled={verifyingAccount} aria-label={t(backStep ? 'common.back' : 'me.switch.cancel')}
            autoFocus={!!onCancel && step === 'phone'} className="auth-back animate-fade" data-switch={!!onCancel && step === 'phone' || undefined}>
            <I.Back className="h-5 w-5 shrink-0" />{onCancel && step === 'phone' && !accountOpen && t('me.switch.cancel')}
          </button>
        )}

        <div className="auth-body scroll-quiet">
          <AuthBrand playing={playing} />
          {onCancel && step === 'phone' && <div className="auth-brand auth-switch-brand">
            <h2 className="auth-step-heading">{t('me.switch')}</h2>
            <p className="auth-secondary mt-2 text-[14px]">{t('me.switch.body')}</p>
          </div>}
          {/* 门 */}
          <div className="auth-form">
            {onCancelDeletion && <div className="mb-4 text-center" data-deletion-entry>
              <p role="status" className="auth-secondary text-sm leading-relaxed">{zh
                ? '请登录要注销的账号。登录后还需验证身份，再由你确认是否注销。'
                : 'Sign in to the account you want to delete. You’ll verify your identity and confirm before anything is deleted.'}</p>
              <button type="button" className="auth-accent min-h-11 text-sm" onClick={onCancelDeletion}>{zh?'取消注销流程':'Cancel deletion process'}</button>
            </div>}
            {onOpenReceipt && landing && <button type="button" className="auth-accent mb-2 min-h-11 w-full text-sm" onClick={onOpenReceipt}>{zh?'查看注销进度':'View deletion progress'}</button>}
            {externalMessage && <p className="auth-feedback" role="status">{externalMessage}</p>}
            {connectionNotice && !localLanding && embedded?.offline && <p className="auth-feedback" role="status">{offlineText}</p>}
            {!provider && embedded?.providerPending && <div className="auth-resume">
              <p className="auth-feedback" role="status">{embedded.providerNotice === 'request-error' ? hostedNotice('request-error', zh) : progressText}</p>
              <button type="button" className="auth-accent auth-method-link" onClick={() => void embedded.cancelProvider?.().catch(() => setNotice('unavailable'))}>
                {zh ? '取消授权' : 'Cancel authorization'}
              </button>
            </div>}
            {landing && !provider && !embedded?.providerPending && embedded?.providerNotice && !externalMessage && !noticeText &&
              <p className="auth-feedback" role="status">{hostedNotice(embedded.providerNotice, zh)}</p>}
            {landing && !readingMethods && !loadFailed && settings && !settings.maintenance && settings.registration !== 'open'
              && !guestOnly && <p role="status" className="auth-feedback mb-3">{registrationMessage}</p>}
            {(accountOpen || accountFirst || (method === 'password' && !noPhone)) && notice === 'session-check' && feedback}
            {localLanding ? <div className="auth-only-methods">
              <button type="button" className="auth-account-start auth-primary min-h-14 w-full px-4 text-[17px] font-semibold"
                onClick={() => {
                  setRequestedLogin(true)
                  if (!embedded.offline) {
                    retryMethods()
                    if (terms.result.status === 'retryable') terms.retry()
                  }
                }}>{zh ? '登录' : 'Sign in'}</button>
              {requestedLogin && <p role="status" className="auth-feedback">{embedded.offline ? offlineText :
                readingMethods || embedded.providerState === 'loading'
                  ? (zh ? '正在连接…' : 'Connecting…')
                  : (zh ? '暂时连不上，请检查网络后再试。' : 'Unable to connect. Check your connection and try again.')}</p>}
              {guestEntry && <div className="auth-guest-links">{guestEntry}</div>}
              {agreementControl(false, true)}
            </div> : accountOpen && accountStep==='email' && hasEmailCodes && embedded && settings ? <EmailAccess key={embedded.password.scopeKey}
              zh={zh} purpose={embedded.purpose} agreement={agreementControl()} acceptedTerms={acceptedTerms} canProceed={canProceed}
              onTermsChanged={reloadChangedTerms} canRegister={!onCancelDeletion && embedded.purpose==='sign_in' && settings.registration!=='closed'}
              allowLink={!onCancelDeletion && accounts.includes('account')} initialEmail={emailDraft} onPassword={()=>setAccountStep('login')} onOtherMethod={()=>setAccountStep(undefined)}
              onBackStep={back=>{emailBack.current=back}}
              service={embedded.password} onBusy={value=>{passwordBusyRef.current=value;setPasswordBusy(value)}}
              onSuccess={()=>finish(embedded.onPasswordComplete)} />
            : (accountOpen || unifiedPasswordLanding) && embedded && settings ? <AccountAccess key={embedded.password.scopeKey}
              zh={zh} step={accountStep==='email'?'login':accountStep??'login'} purpose={embedded.purpose} channels={accounts} initialIdentifier={phone}
              onUseEmail={hasEmailCodes ? value=>{setEmailDraft(value);setAccountStep('email')} : undefined}
              phone={canUsePassword ? {dial,picker:regionPicker,reset:!!policy?.resetEnabled} : undefined}
              onUseSms={smsDisabled ? undefined : national=>{cancelRequest();setSheet(null);setNotice(null);setPhone(national);setAccountStep(undefined);setStep('phone');chooseMethod('sms')}}
              service={embedded.password} agreement={<>{unifiedPasswordLanding && entryOptions}{agreementControl()}</>} acceptedTerms={acceptedTerms}
              canProceed={canProceed} onTermsChanged={reloadChangedTerms} canRegister={!onCancelDeletion && settings.registration!=='closed'}
              onStep={next=>{setNotice(null);setAccountStep(next)}}
              onBusy={value=>{passwordBusyRef.current=value;setPasswordBusy(value)}}
              onSuccess={()=>finish(embedded.onPasswordComplete)} />
            : accountFirst && embedded ? <div className="auth-only-methods">
              <button type="button" disabled={blocked} className="auth-account-start auth-primary min-h-14 w-full px-4 text-[17px] font-semibold" onClick={()=>setAccountStep(emailFirst?'email':'login')}>
                {emailFirst ? channelLabel('email') : onCancelDeletion||embedded.purpose==='switch'||settings?.registration==='closed' ? zh?'登录':'Sign in' : zh?'登录 / 注册':'Sign in or create an account'}
              </button>
              {entryOptions}
              {agreementControl(false,true)}
            </div> : (noPhone || socialFirst) && embedded ? <div className="auth-only-methods">
              {settings?.maintenance && <p role="status" className="auth-feedback">{zh ? '账号登录正在维护中。' : 'Sign-in is under maintenance.'}</p>}
              {guestOnly ? <section className="auth-guest-welcome" aria-label={guestLabel}>
                <h2>{guestLabel}</h2>
                {guestOptions}
              </section> : <>
                {(socialFirst ? availableProviders.filter(id => id === socialFirst) : availableProviders).map(channel =>
                  <button key={channel} type="button" aria-haspopup="dialog" data-channel={channel} data-status="ready" disabled={blocked}
                    className={`${socialFirst ? 'auth-primary min-h-14 rounded-full' : 'auth-surface min-h-12 rounded-2xl'} mb-2 flex w-full items-center justify-center gap-2 px-4 text-[15px] font-medium`}
                    onClick={() => openMethods(channel)}><ChannelMark channel={channel} size={21} />{channelLabel(channel)}</button>)}
                {!availableProviders.length && readingMethods && <p role="status" className="auth-feedback">{zh ? '正在读取登录方式…' : 'Checking sign-in options…'}</p>}
                {!readingMethods && loadFailed && <>
                  <p role="status" className="auth-feedback">{embedded?.offline
                    ? (zh ? '网络已断开，联网后会重新读取登录方式。' : 'Offline. Sign-in options will refresh when connected.')
                    : notice === 'session-check' ? noticeText : availableProviders.length
                    ? zh ? '暂时无法读取手机号登录方式。' : 'Phone sign-in options could not be loaded.'
                    : zh ? '暂时无法读取登录方式，请重试。' : 'Could not load sign-in options. Please try again.'}</p>
                  <button type="button" className="auth-accent auth-method-link" disabled={blocked} onClick={retryMethods}>{zh ? '重试' : 'Try again'}</button>
                </>}
                {!readingMethods && !loadFailed && !availableProviders.length && !settings?.maintenance &&
                  <p role="status" className="auth-feedback">{zh ? '当前设备暂无可用的登录方式。' : 'No sign-in options are available on this device.'}</p>}
                {!readingMethods && entryOptions}
              </>}
              {!readingMethods && agreementControl(false, !loadFailed && !availableProviders.length)}
            </div> : method === 'password' && embedded ? <div inert={embedded.providerPending}><PasswordLogin key={embedded.password.scopeKey} initialPolicy={policy ?? undefined} onResetChange={setResettingPassword} smsDisabled={smsDisabled} regionPicker={regionPicker} service={embedded.password} acceptedTerms={acceptedTerms} onTermsChanged={reloadChangedTerms} purpose={embedded.purpose} dial={dial} phone={phone} onPhone={setPhone} onDial={value => setCountry(previous => ({ ...previous, dial: value }))} agreement={<>{entryOptions}{agreementControl()}</>} canProceed={canProceed} onSuccess={() => finish(embedded.onPasswordComplete)} onBusyChange={value=>{passwordBusyRef.current=value;setPasswordBusy(value)}} registerBack={value=>{passwordBack.current=value}} onBack={() => { setStep('phone'); setNotice(null); chooseMethod('sms') }} />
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
            {!accountFirst && !noPhone && retryOptions}
          </div>
        </div>
      </div>

      {sheet === 'guest' && guestAllowed && <Sheet dark={night} onClose={() => setSheet(null)} title={guestLabel}>
        {guestOptions}
      </Sheet>}

      {sheet === 'methods' && (
        <div inert={!!loginDocument} aria-hidden={loginDocument ? true : undefined} className="contents">
        <Sheet dark={night} onClose={closeMethods} title={provider ? channelTitle(provider) : t('auth.methods.choose')}>
          {!provider ? <>
            {previewAuth && !embedded && <p className="auth-secondary auth-provider-note">{t('auth.methods.hint')}</p>}
            <div className="auth-provider-list">
              {canUsePassword && <button type="button" className="auth-provider-row" onClick={() => { setSheet(null); setProvider(null); choosePassword() }}><PasswordIcon size={23} aria-hidden="true" /><span>{zh ? '密码登录' : 'Sign in with password'}</span><I.Chevron className="auth-secondary h-4 w-4" /></button>}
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
            {startedProvider.current && !providerError && !providerBusy && embedded?.providerNotice &&
              <p className={embedded.providerNotice==='google-picker-unavailable'?'auth-feedback':'auth-feedback auth-feedback--error'} role="status">{hostedNotice(embedded.providerNotice, zh)}</p>}
            <button ref={providerConfirm} type="button" onClick={()=>confirmProvider()} disabled={providerBusy || !providerReady}
              aria-busy={providerBusy} className="auth-primary">
              {providerBusy && <CircleNotch className="auth-progress" size={21} aria-hidden />}
              {embedded?.providerPending ? embedded.providerProgress === 'processing' ? zh ? '正在登录…' : 'Signing in…' : zh ? '等待授权结果…' : 'Waiting for authorization…'
                : pending === 'provider' ? t('auth.feedback.authorizing')
                : !providerReady ? zh ? '暂不可用' : 'Unavailable'
                : providerError ? t('auth.methods.retry')
                : embedded ? zh ? '前往 ' + t('auth.' + provider) : 'Continue with ' + t('auth.' + provider)
                : t('auth.methods.confirm')}
            </button>
            {provider==='google' && embedded?.googleNative && providerReady && !providerBusy &&
              <button type="button" className="auth-secondary auth-method-link" onClick={()=>confirmProvider(true)}>
                {zh?'改用浏览器登录':'Use browser instead'}
              </button>}
            {provider==='google' && accounts.length>0 && !providerBusy && <button type="button" className="auth-accent auth-method-link" onClick={()=>{
              closeMethods()
              setAccountStep(accounts.includes('account')?'login':'email')
            }}>{zh?'已有西界账号？用原方式登录':'Already use Elynear? Sign in with your original account'}</button>}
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
        onGuest={guestAllowed && landing && !provider && onGuest && embedded?.purpose === 'sign_in' && !pending && !success && !verifyingAccount && !embedded.providerPending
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
      {LANGS.filter(item => item.code === 'zh-CN' || item.code === 'en').map((l) => (
        <button type="button" key={l.code} onClick={() => { setLang(l.code); onSelect() }} aria-pressed={lang === l.code} className="flex min-h-12 w-full items-center gap-3 py-3.5 text-left">
          <span className="flex-1"><span lang={l.code} className="block text-[16px]">{l.native}</span><span className={`block text-[12px] ${dark ? 'text-pearl/75' : 'text-muted'}`}>{l.code === lang ? zh ? '当前语言' : 'Current language' : l.code === 'en' ? '英语' : l.sub}</span></span>
          {lang === l.code && <I.Check className={`h-5 w-5 ${dark ? 'text-sun' : 'text-sky-deep'}`} />}
        </button>
      ))}
      <div className="pt-4 text-sm leading-relaxed opacity-80">
        <p>{zh ? '暂未提供的语言' : 'Not available yet'}</p>
        <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
          {LANGS.filter(item=>item.code !== 'zh-CN' && item.code !== 'en').map(item=><li key={item.code} lang={item.code}>{item.native}</li>)}
        </ul>
      </div>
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
type MePanel = 'account' | 'data' | 'appearance' | 'language' | 'preferences' | 'push' | 'privacy' | 'logout' | 'delete' | 'export' | 'password' | 'devices' | 'bindEmail'

function ManagePasswordEntry({ service, disabled, zh, open, bind, google }: { service: PasswordService; disabled: boolean; zh: boolean; open: (identifier?:string,firstPassword?:boolean) => void; bind: (identifier:string)=>void; google?:AccountAuthenticationControls['googleLink'] }) {
  const [state, setState] = useState<'loading' | 'available' | 'hidden' | 'failed'>('loading')
  const [account,setAccount]=useState<AuthenticationMethods['account']>()
  const [proof,setProof]=useState<AuthenticationMethods['reauthenticationMethods']>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setState('loading')
    void service.authentication(controller.signal).then(methods => {
      if (!controller.signal.aborted) {
        setAccount(methods.account)
        setProof(methods.reauthenticationMethods)
        setState(methods.account || methods.password.canManage ? 'available' : 'hidden')
      }
    }).catch(() => {
      if (!controller.signal.aborted) setState('failed')
    })
    return () => controller.abort()
  }, [service.scopeKey, attempt, google?.revision])
  if (state === 'failed') return <button type="button" className="me-setting-row" disabled={disabled} onClick={() => setAttempt(n => n + 1)}>
    {zh ? '无法读取密码设置，点此重试' : 'Could not load password settings. Tap to retry.'}
  </button>
  if (state !== 'available') return null
  return <>
  {account?.email ? <div className="flex items-center gap-3 px-1 py-3 text-sm">
    <span className="me-setting-icon shrink-0" aria-hidden><EnvelopeSimple/></span>
    <span className="min-w-0 wrap-anywhere">{zh?'已绑定邮箱':'Linked email'}<br/>{account.email}</span>
  </div> : account?.canBindEmail===true && <button type="button" className="me-setting-row" disabled={disabled} onClick={()=>bind(account.identifier)}>
    <span className="me-setting-icon" aria-hidden><EnvelopeSimple/></span>
    <span className="me-setting-name">{zh?'绑定邮箱':'Link email'}</span>
    <I.Chevron className="me-setting-chevron" aria-hidden/>
  </button>}
  {google && account && proof && typeof account.googleLinked==='boolean' && <LinkGoogle service={service} account={account} proof={proof} google={google} zh={zh} disabled={disabled}/>}
  <button type="button" className="me-setting-row" disabled={disabled} onClick={()=>open(account?.identifier, account?.hasPassword===false)}>
    <span className="me-setting-icon" aria-hidden><PasswordIcon /></span>
    <span className="me-setting-name">{account?.hasPassword===false ? zh?'设置登录密码':'Set a sign-in password' : account ? zh?'密码与恢复码':'Password and recovery code' : zh ? '设置或修改登录密码' : 'Set or change sign-in password'}</span>
    <I.Chevron className="me-setting-chevron" aria-hidden />
  </button></>
}

export function MePage({ user, onDays, postage, vouchers, onNick, onLogout, onSwitchAccount, large, onToggleLarge, readAloud, onToggleRead, calm, onToggleCalm, haptics, onToggleHaptics, sound, onToggleSound, theme, onTheme, onGifts, onInvite, onUnavailable, serviceAccount = false, accountBusy = false, accountNotice, aiPermission, dataRights, authentication, rightsReturn, onRightsReturnConsumed, onLeaveDeletion, push, pushPeople }: {
  user: User; postage?: number; vouchers?: number; onNick?: (n: string) => void | boolean | Promise<void|boolean>; onLogout: () => void
  onDays?: () => void
  onSwitchAccount: (trigger: HTMLButtonElement | null) => void
  large: boolean; onToggleLarge: () => void; readAloud: boolean; onToggleRead: () => void; calm: boolean; onToggleCalm: () => void
  haptics: boolean; onToggleHaptics: () => void; sound: boolean; onToggleSound: () => void; theme: Theme; onTheme: (t: Theme) => void
  onGifts?: (trigger: HTMLButtonElement) => void; onInvite?: () => void
  onUnavailable?: () => void
  serviceAccount?: boolean; accountBusy?: boolean; accountNotice?: IdentityNotice | null
  aiPermission?: { sessionId: string; onUnauthorized: () => void; onChanged?: () => void }
  dataRights?: RightsContext
  authentication?: AccountAuthenticationControls
  rightsReturn?: { mode: 'export' | 'delete' | 'devices'; requestId: string }
  onRightsReturnConsumed?: (requestId: string) => void
  onLeaveDeletion?: () => void
  push?: import('./mobile/chatPush').ChatPushClient
  pushPeople?: Person[]
}) {
  const { t, lang } = useI18n()
  const reports = useContentReports()
  const status = useAccountStatus()
  const night = useContext(NightCtx)
  useStatusTone(night ? 'light' : 'dark')
  const [scrolled, setScrolled] = useState(false)
  const [panel, setPanel] = useState<MePanel | null>(() => onLeaveDeletion && dataRights ? 'delete' : null)
  const [pushBusy, setPushBusy] = useState(false)
  useEffect(() => { if (panel === 'push' && !push) setPanel(null) }, [panel, push])
  const [deletionVerified, setDeletionVerified] = useState(false)
  const deletionBusy = useRef(false)
  const [exportOpen,setExportOpen]=useState(false)
  const exportSource = useRef<'data' | 'delete' | null>(null)
  const dataButton = useRef<HTMLButtonElement>(null)
  const pushFromPrivacy = useRef(false)
  const exportDetails=useRef<HTMLDetailsElement>(null),returningToExport=useRef(false)
  const passwordBusy=useRef(false)
  const [accountIdentifier,setAccountIdentifier]=useState<string>()
  const [firstPassword,setFirstPassword]=useState(false)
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
    data: zh ? '数据管理' : 'Manage data',
    password: zh ? '登录密码' : 'Sign-in password',
    devices: zh ? '登录设备' : 'Signed-in devices',
    bindEmail: zh ? '绑定邮箱' : 'Link email',
    appearance: t('me.group.look'),
    language: zh ? '语言' : 'Language',
    preferences: zh ? '易用性与声音' : 'Accessibility & sound',
    push: zh ? '消息通知' : 'Message notifications',
    privacy: zh ? '隐私与 AI 说明' : 'Privacy & AI',
    logout: t('me.logout.title'),
    delete: zh ? '注销账号' : 'Delete account',
    export: zh ? '下载我的资料' : 'Download my data',
  }
  const phone = user.phone ?? ''
  useEffect(() => {
    if (!rightsReturn) return
    const fromPrivacy = rightsReturn.mode === 'export' && !exportSource.current && !onLeaveDeletion
    if (rightsReturn.mode === 'export' && onLeaveDeletion) exportSource.current = 'delete'
    setPanel(fromPrivacy ? 'privacy' : rightsReturn.mode)
    setDeletionVerified(rightsReturn.mode === 'delete')
    if (fromPrivacy) { setExportOpen(true); returningToExport.current = true }
    onRightsReturnConsumed?.(rightsReturn.requestId)
  }, [rightsReturn?.requestId])
  useEffect(()=>{if(panel==='privacy'&&exportOpen&&returningToExport.current){returningToExport.current=false;exportDetails.current?.scrollIntoView({block:'nearest'})}},[panel,exportOpen])
  const maskedPhone = phone.length >= 7 ? phone.slice(0, 3) + '****' + phone.slice(-4) : phone
  useEffect(() => () => clearTimeout(unavailableTimer.current), [])
  function unavailable() {
    if (onUnavailable) { onUnavailable(); return }
    setUnavailableText(zh ? '这项功能暂时无法使用，请稍后再试。' : 'This feature is unavailable right now. Please try again later.')
    clearTimeout(unavailableTimer.current)
    unavailableTimer.current = window.setTimeout(() => setUnavailableText(''), 2500)
  }

  function openExport(source: 'data' | 'delete') {
    if (accountBusy || nickBusy || deletionBusy.current) return
    exportSource.current = source
    setDeletionVerified(false)
    setPanel('export')
    panelBack.current?.focus({ preventScroll: true })
  }
  function closePanel() {
    if(nickBusy || (panel === 'push' && pushBusy))return
    if (panel === 'push' && pushFromPrivacy.current) {
      pushFromPrivacy.current = false
      setPanel('privacy')
      panelBack.current?.focus({preventScroll:true})
      return
    }
    if (panel === 'data') {
      setPanel('account')
      requestAnimationFrame(()=>dataButton.current?.focus())
      return
    }
    if (panel === 'export') {
      setPanel(exportSource.current ?? 'data')
      exportSource.current = null
      panelBack.current?.focus({ preventScroll: true })
      return
    }
    if (panel === 'logout' || panel === 'delete' || panel === 'password' || panel === 'devices' || panel === 'bindEmail') {
      if (accountBusy) return
      if (panel === 'delete') {
        if (deletionBusy.current) return
        setDeletionVerified(false)
        onLeaveDeletion?.()
      }
      if((panel==='password'||panel==='bindEmail')&&passwordBusy.current)return
      setPanel(panel === 'delete' ? 'data' : 'account')
      if (panel === 'logout') requestAnimationFrame(() => signOut.current?.focus())
      else panelBack.current?.focus({ preventScroll: true })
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

        <StandingNotice />
        {onDays && <button type="button" className="me-days" onClick={onDays}>
          <I.Calendar /><span>{zh ? '重要日子' : 'Important dates'}</span><I.Chevron />
        </button>}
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
            {push && <MeSettingRow label={titles.push} icon={<BellSimple />} onClick={() => { pushFromPrivacy.current=false; setPanel('push') }} />}
            <MeSettingRow label={titles.preferences} icon={<I.Gear />} onClick={() => setPanel('preferences')} />
            <MeSettingRow label={titles.privacy} icon={<ShieldCheck />} onClick={() => setPanel('privacy')} />
            {reports && <MeSettingRow label={zh ? '举报记录' : 'Your reports'} icon={<I.Comment />} onClick={reports.history} />}
            {status && <MeSettingRow label={zh ? '账号状态与申诉' : 'Account status and appeals'} icon={<ShieldCheck />} onClick={status.open} />}
          </div>
        </section>
      </div>

      {scrolled && <div aria-hidden className="me-status-cover" />}
      {panel && <ContextSheet className="me-settings-sheet" label={titles[panel]} onClose={closePanel}>
        <header className="me-panel-heading">
          <h2>{titles[panel]}</h2>
          <button ref={panelBack} data-context-close disabled={panel === 'push' && pushBusy} onClick={closePanel} aria-label={t((panel === 'push' && pushFromPrivacy.current) || ['data','logout','delete','export','password','devices','bindEmail'].includes(panel) ? 'common.back' : 'common.close')}>
            {(panel === 'push' && pushFromPrivacy.current) || ['data','logout','delete','export','password','devices','bindEmail'].includes(panel) ? <I.Back /> : <I.X />}
          </button>
        </header>
        <div className="me-panel-content">
          {panel === 'account' && <>
            <h3 className="mb-3 text-sm font-semibold">{zh ? '个人资料' : 'Profile'}</h3>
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
              <h3 className="mt-4 text-sm font-semibold">{zh ? '登录与安全' : 'Sign-in and security'}</h3>
              {authentication && <ManagePasswordEntry key={authentication.service.scopeKey} service={authentication.service} google={authentication.googleLink} disabled={accountBusy || nickBusy} zh={zh} open={(value,first) => { setAccountIdentifier(value);setFirstPassword(!!first);setPanel('password') }} bind={value=>{ setAccountIdentifier(value);setPanel('bindEmail') }} />}
              {authentication && dataRights && <MeSettingRow label={titles.devices} icon={<ShieldCheck/>} onClick={()=>{if(!accountBusy&&!nickBusy)setPanel('devices')}}/>}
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
            </div>
            {dataRights && <section className="me-account-actions">
              <button ref={dataButton} type="button" className="me-setting-row" disabled={accountBusy||nickBusy}
                onClick={() => { setPanel('data'); panelBack.current?.focus({preventScroll:true}) }}>
                <span className="me-setting-icon" aria-hidden><ShieldCheck /></span>
                <span className="me-setting-name">{titles.data}
                  <small className="mt-1 block text-xs font-normal text-ink-soft">{zh ? '导出数据或注销账号' : 'Export data or delete account'}</small>
                </span>
                <I.Chevron className="me-setting-chevron" aria-hidden />
              </button>
            </section>}
          </>}
          {panel === 'data' && dataRights && <div>
            <MeSettingRow label={titles.export} icon={<ShieldCheck />} onClick={() => openExport('data')} />
            <section className="me-account-actions pt-4">
              <p className="text-sm leading-relaxed text-ink-soft">{zh ? '注销会影响整个账号和保存的数据。如果只想离开这台设备，请返回选择退出登录。' : 'Deletion affects your entire account and saved data. To leave just this device, go back and choose Sign out.'}</p>
              <button type="button" className="me-setting-row text-coral" disabled={accountBusy||nickBusy} onClick={() => { setPanel('delete'); panelBack.current?.focus({ preventScroll: true }) }}>
                <span className="me-setting-icon" aria-hidden><ShieldCheck /></span><span className="me-setting-name text-coral">{zh ? '注销账号' : 'Delete account'}</span><I.Chevron className="me-setting-chevron" aria-hidden />
              </button>
            </section>
          </div>}
          {panel === 'devices' && dataRights && authentication && <DataRights key={dataRights.sessionId} mode="devices" context={dataRights} authentication={authentication}/>}
          {panel === 'bindEmail' && dataRights && authentication && accountIdentifier && <BindEmail key={dataRights.sessionId} identifier={accountIdentifier} zh={zh} service={authentication.service} onDone={()=>setPanel('account')} onBusy={value=>{passwordBusy.current=value}}/>}
          {panel === 'password' && authentication && (firstPassword && accountIdentifier
            ? <EmailProof key={authentication.service.scopeKey} service={authentication.service} email={accountIdentifier} setup zh={zh} onBusy={value=>{passwordBusy.current=value}} onVerified={()=>void authentication.service.changed()}/>
            : accountIdentifier
            ? <AccountAccess key={authentication.service.scopeKey} zh={zh} step="change" identifier={accountIdentifier}
                service={authentication.service} onBusy={value=>{passwordBusy.current=value}}/>
            : <PasswordSetup key={authentication.service.scopeKey} service={authentication.service} mode="manage" onBusyChange={value=>{passwordBusy.current=value}} onComplete={() => authentication.service.changed()} onBack={() => setPanel('account')} />)}
          {panel === 'export' && dataRights && <div className="me-reading"><DataRights key={dataRights.sessionId + ':export'} context={dataRights} mode="export" authentication={authentication} /></div>}
          {panel === 'delete' && dataRights && <div className="me-reading"><DataRights key={dataRights.sessionId + ':delete'} context={dataRights} mode="delete" authentication={authentication} onExport={() => openExport('delete')}
            accountLabel={user.nick} verifiedReturn={deletionVerified} onDeleting={value=>{deletionBusy.current=value}} /></div>}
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
          {panel === 'push' && push && <ChatPushPanel key={aiPermission?.sessionId ?? dataRights?.sessionId}
            push={push} people={pushPeople} zh={zh} onBusy={setPushBusy} />}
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
            {!serviceAccount && splitModels && <OfflinePackDetails zh={zh} />}
          </div>}
          {panel === 'privacy' && <div className="me-reading">
            {serviceAccount && aiPermission ? <>
              <PermissionSettings key={aiPermission.sessionId} {...aiPermission} onNotifications={push ? () => { pushFromPrivacy.current=true; setPanel('push') } : undefined} />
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
            <TermsDisclosure key={aiPermission?.sessionId ?? 'local'} sessionId={serviceAccount ? aiPermission?.sessionId : undefined} />
            {import.meta.env.VITE_XIJIE_OPERATIONS_STATS === '1' && (!serviceAccount || dataRights) &&
              <ActivitySetting zh={zh} dark={night} accountId={dataRights?.accountId} />}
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
