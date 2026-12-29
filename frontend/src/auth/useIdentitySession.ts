import { useCallback, useEffect, useRef, useState } from 'react'
import type { SmsChallenge } from './preview'
import { foregroundReads, offlineHint, readDelay, readNotBefore, recordReachability, routeChanged, transientRead, watchNetworkHints } from '../mobile/connectivity'
import {isNativeRuntime} from '../mobile/back'
import {nativeAuth,type NativePending,type NativeCapabilities,type SocialProvider} from './nativeAuth'
import { validPasswordPolicy, validAuthentication, validChallenge, validProgress, authUuid, type AuthPurpose, type PasswordService } from './password'
import { announcePrivacyChange, watchPrivacyChanges } from './privacySync'
import {clearKnownChatCapture} from '../mobile/chatCapture'
import { platform } from '../operations/platform'
import { readLoginPolicy, rememberGuestAvailability, type LoginPolicy } from './loginPolicy'
import { parseAccountIdentifier } from '../../../backend/services/identity/src/account-identifier.ts'

async function nativeTermsOperationKey(startKey:string, terms:string) {
  const input = new TextEncoder().encode(JSON.stringify([startKey, terms]))
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', input)).subarray(0,16)
  bytes[6] = (bytes[6] & 0x0f) | 0x80 // UUIDv8 with a SHA-256-derived payload.
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2,'0')).join('')
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-')
}

type Account = { id: string; displayName: string; capabilities?: { privateStoryDrafts?: boolean } }
type Session = { id: string; accountId: string; expiresAt: string }
type PendingAttempt = { attemptId: string; expiresAt: string; purpose?: AuthPurpose; previousAccountId?: string;expectedSessionId?:string;native?:boolean }
type Arrival = 'login' | 'return' | 'same-account'
type Entry = { callback: 'success' | 'failed' | 'cancelled' | null; attempt: PendingAttempt | null }

type View =
  | { kind: 'checking'; session?: Session }
  | { kind: 'signed-out' }
  | { kind: 'signed-in'; account: Account; session: Session }
  | { kind: 'unavailable'; retryable: boolean; restoreHome: boolean; wasSignedIn: boolean; session?: Session }

export type IdentityAction = 'cancel' | 'logout'
export type IdentityNotice = 'cancelled' | 'failed' | 'request-error' | 'google-link-required' | 'google-linked-elsewhere' | 'google-trial-restricted' | 'google-proof-expired' | 'google-picker-unavailable'

function nativeFailureNotice(code?: string): IdentityNotice {
  if (code === 'AUTH_GOOGLE_ACCOUNT_LINK_REQUIRED') return 'google-link-required'
  if (code === 'AUTH_GOOGLE_ALREADY_LINKED') return 'google-linked-elsewhere'
  if (code === 'AUTH_GOOGLE_TRIAL_UNAVAILABLE') return 'google-trial-restricted'
  if (code === 'REAUTHENTICATION_REQUIRED') return 'google-proof-expired'
  return 'failed'
}

const ATTEMPT_STORAGE = 'xijie.identity.web.attempt'
const EXPECTED_SESSION_HEADER = 'X-Xijie-Expected-Session'
const identityScope = (view: View) => view.kind === 'signed-in' ? JSON.stringify([view.account.id, view.session.id]) : view.kind
const cancelled = () => new DOMException('Authentication scope changed', 'AbortError')

export class IdentityRequestError extends Error {
  constructor(readonly status: number, readonly code?: string, readonly retryAfter?: number, readonly retryAt = 0) {
    super('Identity service request failed')
  }
}

// A stalled native bridge must not hold the account and guest entrances indefinitely.
// The native call cannot be cancelled, so discard results from a retired request.
async function readNativeCapabilities(signal: AbortSignal) {
  if (signal.aborted) throw cancelled()
  let timer: number | undefined
  let abort: () => void
  const stopped = new Promise<never>((_, reject) => {
    abort = () => reject(cancelled())
    signal.addEventListener('abort', abort, { once: true })
    timer = window.setTimeout(() => reject(new Error('Native capability timeout')), 6000)
  })
  try {
    const caps = await Promise.race([nativeAuth<NativeCapabilities>('getCapabilities'), stopped])
    if (caps?.version !== 1 || !Array.isArray(caps.browserProviders)
      || caps.browserProviders.some(id => !['apple', 'google', 'wechat'].includes(id))
      || new Set(caps.browserProviders).size !== caps.browserProviders.length
      || typeof caps.wechatNative?.configured !== 'boolean' || typeof caps.wechatNative.installed !== 'boolean'
      || (caps.hasReturnTarget !== undefined && typeof caps.hasReturnTarget !== 'boolean')
      || (caps.googleNative !== undefined && typeof caps.googleNative !== 'boolean')
      || (caps.googleLink !== undefined && typeof caps.googleLink !== 'boolean')) {
      throw new Error('Invalid native capabilities')
    }
    return caps
  } finally {
    window.clearTimeout(timer)
    signal.removeEventListener('abort', abort!)
  }
}

async function request(path: string, signal: AbortSignal, options: RequestInit = {}) {
  if(signal.aborted)throw cancelled()
  const checking = !options.method && (path === '/v1/sessions/current' || path === '/v1/accounts/me')
  const combined=AbortSignal.any([signal,AbortSignal.timeout(checking ? 8500 : 20000)])
  const client = (path.startsWith('/v1/auth/') || path === '/v1/accounts/me/authentication') ? platform() : null
  const response = await fetch(path, { ...options, ...(client ? { headers: { ...options.headers, 'X-Xijie-Platform': client } } : {}),
    signal:combined, credentials: 'same-origin', cache: 'no-store', redirect: 'error' })
  if (combined.aborted) throw combined.reason
  if (!response.ok) {
    const error = await response.json().catch(() => null) as { error?: { code?: string; details?: { retryAfter?: number } } } | null
    throw new IdentityRequestError(response.status, error?.error?.code, error?.error?.details?.retryAfter, readNotBefore(response))
  }
  return response
}

async function readData<T>(path: string, signal: AbortSignal, options?: RequestInit): Promise<T> {
  const response = await request(path, signal, options)
  const result = await response.json() as { data?: T }
  if (signal.aborted) throw cancelled()
  if (result.data == null) throw new Error('Missing identity service data')
  return result.data
}

function readAttempt(): PendingAttempt | null {
  try {
    const stored = sessionStorage.getItem(ATTEMPT_STORAGE)
    if (!stored) return null
    const value = JSON.parse(stored) as PendingAttempt
    if (typeof value.attemptId === 'string' && Date.parse(value.expiresAt) > Date.now()) return value
  } catch { /* Session storage is optional. */ }
  return null
}

function readEntry(): Entry {
  const value = new URLSearchParams(location.search).get('auth')
  const callback = value === 'success' || value === 'failed' || value === 'cancelled' ? value : null
  return { callback, attempt: readAttempt() }
}

function storeAttempt(attempt: PendingAttempt | null) {
  try {
    if (attempt) sessionStorage.setItem(ATTEMPT_STORAGE, JSON.stringify(attempt))
    else sessionStorage.removeItem(ATTEMPT_STORAGE)
  } catch { /* Server state is still authoritative. */ }
}

export function useIdentitySession(phoneOnly = false, deletionEntry = false) {
  const [initialEntry] = useState<Entry>(() => phoneOnly ? { callback: null, attempt: null } : readEntry())
  const [view, setView] = useState<View>({ kind: 'checking' })
  const [resetReceipt, setResetReceipt] = useState<string>()
  const [loginRevision, setLoginRevision] = useState(0)
  const [historyCheck, setHistoryCheck] = useState<'checking' | 'retry' | null>(null)
  const frozen = useRef<View | null>(null)
  const verifiedView=useRef<View>(view);verifiedView.current=view
  const authScope = useRef({ key: identityScope(view), deletionEntry })
  if (authScope.current.key !== identityScope(view) || authScope.current.deletionEntry !== deletionEntry) {
    authScope.current = { key: identityScope(view), deletionEntry }
  }
  const renderedScope = authScope.current
  const requestScope = (signal: AbortSignal) => {
    const check = () => { if (signal.aborted || authScope.current !== renderedScope || identityScope(verifiedView.current) !== renderedScope.key) throw cancelled() }
    check(); return check
  }
  const [pending, setPending] = useState(initialEntry.attempt)
  const [arrival, setArrival] = useState<Arrival | null>(null)
  const [hasSignedIn, setHasSignedIn] = useState(false)
  const entry = useRef<Entry | null>(null)
  const [action, setAction] = useState<IdentityAction | null>(null)
  const [notice, setNotice] = useState<IdentityNotice | null>(null)
  const [returnedFromSwitch, setReturnedFromSwitch] = useState(false)
  const [reauthenticated, setReauthenticated] = useState(0)
  const [googleLinkAvailable, setGoogleLinkAvailable] = useState(false)
  const [googleNeedsOtherApp, setGoogleNeedsOtherApp] = useState(false)
  const [googleLinkRevision, setGoogleLinkRevision] = useState(0)
  const activeRead = useRef<AbortController | null>(null)
  const reconnectRead = useRef(false)
  const reconnect = useRef({ failures: 0, notBefore: 0 })
  useEffect(watchNetworkHints, [])
  const activeAction = useRef<AbortController | null>(null)
  const smsRequest = useRef<{ phone: string; purpose: string; key: string; scope: object } | null>(null)
  const providerRequest = useRef<{provider:SocialProvider;purpose:AuthPurpose;acceptedTerms?:string;key:string;scope:object}|null>(null)
  const [providerState,setProviderState]=useState<'loading'|'ready'|'failed'>('loading')
  const [providerRetry,setProviderRetry]=useState(0)
  const [providers,setProviders]=useState<Record<SocialProvider,boolean>>({apple:false,wechat:false,google:false})
  const [reauthProviders, setReauthProviders] = useState(providers)
  const [loginPolicy, setLoginPolicy] = useState<LoginPolicy>()
  const nativeTransports=useRef<Partial<Record<SocialProvider,'browser'|'wechat_sdk'|'google_sdk'>>>({})
  const nativeOperation=useRef<{startKey:string;attemptId?:string}|null>(null)
  const [nativeEnabled,setNativeEnabled]=useState(false)
  const [providerProgress,setProviderProgress]=useState<'waiting'|'processing'|'unconfirmed'|undefined>(undefined)
  const nativeReading=useRef(false),pendingRef=useRef(pending);pendingRef.current=pending
  const verifyKeys = useRef(new Map<string, string>())
  const passwordArrival=useRef<PendingAttempt|null>(null)
  const clearReturnedFromSwitch = useCallback(() => setReturnedFromSwitch(false), [])
  // Drop the keyed private tree immediately on confirmed loss of ownership.
  // A transient network error during a background check must not do this.
  const retire = useCallback((signedOut = false) => {
    const previous = verifiedView.current
    if (previous.kind === 'signed-in') {
      void clearKnownChatCapture({ accountId: previous.account.id, sessionId: previous.session.id }).catch(() => {})
    }
    const next: View = signedOut ? { kind: 'signed-out' }
      : { kind: 'unavailable', retryable: true, restoreHome: false, wasSignedIn: true }
    verifiedView.current = next
    setView(next)
    setHistoryCheck(null)
    setResetReceipt(undefined)
    passwordArrival.current = null
    verifyKeys.current.clear()
    providerRequest.current = null
    smsRequest.current = null
    setArrival(null)
    setPending(null)
    storeAttempt(null)
  }, [])

  useEffect(()=>{
    const erased=(event:Event)=>{
      const accountId=(event as CustomEvent<{accountId?:unknown}>).detail?.accountId,current=verifiedView.current
      if(typeof accountId!=='string'||current.kind!=='signed-in'||current.account.id!==accountId)return
      activeRead.current?.abort()
      activeAction.current?.abort()
      entry.current = null
      retire(true)
    }
    window.addEventListener('xijie:private-drafts-erased',erased)
    return()=>window.removeEventListener('xijie:private-drafts-erased',erased)
  },[retire])
  useEffect(()=>{
    if (phoneOnly) return
    setProviderState('loading')
    const controller=new AbortController()
    const client = platform()
    // The remote page can be shared by both native editions. New packages
    // identify their distribution explicitly, regardless of device language.
    const market = client === 'android' || client === 'ios'
      ? (/\bElynearMarket\/mainland(?:\s|$)/.test(navigator.userAgent) ? 'mainland' : 'global')
      : import.meta.env.VITE_XIJIE_MARKET
    void request('/v1/auth/providers',controller.signal,{headers:{'X-Xijie-Login-Version':'2','X-Xijie-Market':market}}).then(async response=>{
      const { data: items, meta } = await response.json() as {
        data: {id:string;enabled:boolean;nativeHandoffEnabled?:boolean;nativeSdkEnabled?:boolean}[]
        meta?: { loginPolicy?: unknown }
      }
      const policy = readLoginPolicy(meta?.loginPolicy)
      if(!Array.isArray(items)||items.some(item=>!item||!['apple','wechat','google'].includes(item.id)||typeof item.enabled!=='boolean'||['nativeHandoffEnabled','nativeSdkEnabled'].some(key=>item[key as keyof typeof item]!==undefined&&typeof item[key as keyof typeof item]!=='boolean'))||new Set(items.map(item=>item.id)).size!==items.length)throw new Error('Invalid provider capabilities')
      if(!controller.signal.aborted){
        const native=isNativeRuntime(), enabled:Record<SocialProvider,boolean>={apple:false,wechat:false,google:false}
        let browser:SocialProvider[]=[]
        let googleSdk=false, wechatSdk=false
        let supportsGoogleLink=false
        let missingReturnTarget = false
        let retryNative = false
        if(native){
          try{
            const caps = await readNativeCapabilities(controller.signal)
            missingReturnTarget = caps.hasReturnTarget === false
            if (!missingReturnTarget) {
              browser=caps.browserProviders
              googleSdk=client==='android' && market==='global' && caps.googleNative===true && browser.includes('google')
              supportsGoogleLink=caps.googleLink===true
              wechatSdk=caps.wechatNative.configured&&caps.wechatNative.installed
            }
          } catch (error) {
            if (['UNIMPLEMENTED', 'UNAVAILABLE'].includes((error as {code?:string})?.code ?? '')) {
              // Older hosts only supported the Apple and WeChat handoff.
              browser = ['apple', 'wechat']
            } else {
              retryNative = !deletionEntry && items.some(item => item.enabled && item.nativeHandoffEnabled
                && (!policy || policy.channels.includes(item.id as SocialProvider)))
            }
          }
        }
        if(controller.signal.aborted)return
        const transports:Partial<Record<SocialProvider,'browser'|'wechat_sdk'|'google_sdk'>>={}
        const reauth = { ...enabled }
        for (const item of items) {
          const id = item.id as SocialProvider
          if (native && item.nativeHandoffEnabled) {
            if (id === 'wechat' && item.nativeSdkEnabled && wechatSdk) transports[id] = 'wechat_sdk'
            else if (id==='google' && googleSdk && item.nativeSdkEnabled) transports[id]='google_sdk'
            else if (browser.includes(id)) transports[id] = 'browser'
          }
          // Account deletion/export use the bound methods returned by the account
          // endpoint. A sign-in promotion must not remove an existing proof of ownership.
          const supported = !native || !!transports[id]
          reauth[id] = supported && (item.enabled || !!policy)
          // Native sign-in cannot carry the existing-account-only restriction.
          // Keep bound native reauthentication available to signed-in owners.
          enabled[id] = !(deletionEntry && native) && supported && item.enabled && (!policy || policy.channels.includes(id))
        }
        rememberGuestAvailability(policy)
        setLoginPolicy(policy)
        setReauthProviders(reauth)
        setGoogleLinkAvailable(supportsGoogleLink && enabled.google)
        setGoogleNeedsOtherApp(missingReturnTarget && client === 'android' && market === 'global' && !deletionEntry
          && items.some(item => item.id === 'google' && item.enabled && item.nativeHandoffEnabled)
          && (!policy || policy.channels.includes('google')))
        nativeTransports.current = transports
        setNativeEnabled(native && (Object.keys(transports).length > 0 || !!pendingRef.current?.native || !!nativeOperation.current))
        setProviders(enabled)
        setProviderState(retryNative ? 'failed' : 'ready')
      }
    }).catch(() => {
      if (controller.signal.aborted) return
      const disabled = { apple: false, wechat: false, google: false }
      setProviders(disabled)
      setReauthProviders(disabled)
      setGoogleLinkAvailable(false)
      setGoogleNeedsOtherApp(false)
      nativeTransports.current = {}
      // Do not interrupt polling for a previously started authorization.
      if (!pendingRef.current?.native && !nativeOperation.current) setNativeEnabled(false)
      setProviderState('failed')
    })
    return()=>controller.abort()
  },[phoneOnly,deletionEntry,providerRetry,hasSignedIn && view.kind === 'signed-out'])

  const refresh = useCallback(async (keepForm = false) => {
    reconnectRead.current = false
    activeRead.current?.abort()
    const controller = new AbortController()
    const { signal } = controller
    activeRead.current = controller
    // Keep the original successful OTP animation on screen until the verified account can replace it.
    setView(previous => keepForm || previous.kind === 'signed-in' || entry.current?.callback === 'success' ? previous : { kind: 'checking' })
    const opening = verifiedView.current
    let observed: Session | undefined
    try {
      const session = await readData<Session>('/v1/sessions/current', signal)
      if (!session.id || !session.accountId || !(Date.parse(session.expiresAt) > Date.now())) throw new Error('Invalid session')
      observed = session
      if (opening.kind === 'signed-in' && (opening.session.id !== session.id || opening.account.id !== session.accountId))
        retire()
      // Stop showing a different session's local projection immediately, even
      // when the profile read which completes sign-in is still on the wire.
      if (!signal.aborted && isNativeRuntime()) setView(previous =>
        previous.kind === 'checking' || previous.kind === 'unavailable' && previous.restoreHome
          ? { ...previous, session } : previous)
      const account = await readData<Account>('/v1/accounts/me', signal, { headers: { [EXPECTED_SESSION_HEADER]: session.id } })
      if (Date.parse(session.expiresAt) <= Date.now() || typeof account.id !== 'string' || session.accountId !== account.id || typeof account.displayName !== 'string') {
        throw new Error('Account and session do not match')
      }
      if (!signal.aborted) {
        reconnect.current = { failures: 0, notBefore: 0 }
        recordReachability()
        const previous = entry.current
        entry.current = null
        let nextArrival: Arrival | null = null
        if (previous?.callback === 'success' && previous.attempt?.purpose === 'reauthenticate') {
          if(previous.attempt.expectedSessionId===session.id&&previous.attempt.previousAccountId===account.id)setReauthenticated(value=>value+1)
          else setNotice('failed')
        } else if (previous?.callback === 'success' && previous.attempt?.purpose === 'link_google') {
          if (previous.attempt.expectedSessionId === session.id && previous.attempt.previousAccountId === account.id) setGoogleLinkRevision(n => n + 1)
          else setNotice('failed')
        } else if (previous?.callback === 'success') {
          nextArrival = previous.attempt?.previousAccountId === account.id ? 'same-account' : 'login'
        } else if (previous && previous.attempt?.purpose !== 'switch') {
          nextArrival = 'return'
        }
        setArrival(nextArrival)
        setHasSignedIn(true)
        setResetReceipt(undefined)
        setHistoryCheck(null)
        const next:View={ kind: 'signed-in', session, account };verifiedView.current=next;setView(next)
      }
    } catch (error) {
      if (!signal.aborted) {
        reconnectRead.current = error instanceof TypeError || error instanceof DOMException && error.name === 'TimeoutError'
          || error instanceof IdentityRequestError && transientRead(error.status)
        if (reconnectRead.current) {
          reconnect.current.failures++
          reconnect.current.notBefore = error instanceof IdentityRequestError
            ? Math.max(error.retryAt, Date.now() + Math.min(86400, Number(error.retryAfter) || 0) * 1000) : 0
        } else reconnect.current = { failures: 0, notBefore: 0 }
        // After a history restore, a network failure cannot authorize the
        // old screen. Keep its drafts mounted but hidden until verified.
        if (reconnectRead.current && frozen.current === opening && opening.kind === 'signed-in' &&
            verifiedView.current === opening && Date.parse(opening.session.expiresAt) > Date.now()) {
          setHistoryCheck('retry')
          return
        }
        setHistoryCheck(null)
        // Only a transient cold-start failure may keep the native read-only view.
        // Never resurrect it during sign-in, a rejected session, or an account change.
        const restoreHome = reconnectRead.current && entry.current?.callback !== 'success'
          && (opening.kind === 'checking' || opening.kind === 'unavailable' && opening.restoreHome)
        // Keep a failed refresh distinct from an explicit sign-out without
        // retaining the old account or permitting its home to be restored.
        const wasSignedIn = opening.kind === 'signed-in' || opening.kind === 'unavailable' && opening.wasSignedIn
        const next: View = error instanceof IdentityRequestError && error.status === 401 ? { kind: 'signed-out' }
          : { kind: 'unavailable', retryable: reconnectRead.current, restoreHome, wasSignedIn,
            session: observed ?? (opening.kind === 'unavailable' ? opening.session : undefined) }
        if (next.kind === 'signed-out' && opening.kind === 'signed-in') retire(true)
        if (next.kind === 'signed-out' && opening.kind === 'unavailable' && isNativeRuntime()) setProviderRetry(n => n + 1)
        verifiedView.current=next;setView(next)
      }
    } finally {
      if (activeRead.current === controller) activeRead.current = null
    }
  }, [retire])

  const recheckOwner = useCallback(() => {
    if (verifiedView.current.kind !== 'signed-in') return
    activeRead.current?.abort()
    activeAction.current?.abort()
    entry.current = null
    retire()
    void refresh(true)
  }, [refresh, retire])

  useEffect(() => {
    if (isNativeRuntime()) return
    return watchPrivacyChanges(() => {
      setResetReceipt(undefined)
      const current = verifiedView.current
      if (current.kind === 'signed-out') {
        // Retire pending sign-in forms and one-time codes on a shared cookie
        // change. Leave the independent guest workspace mounted.
        authScope.current = { ...authScope.current }
        activeAction.current?.abort()
        entry.current = null
        providerRequest.current = null
        smsRequest.current = null
        passwordArrival.current = null
        verifyKeys.current.clear()
        setPending(null)
        storeAttempt(null)
        setLoginRevision(value => value + 1)
      }
      if (activeRead.current && current.kind !== 'signed-in') void refresh(true)
      else recheckOwner()
    })
  }, [refresh, recheckOwner])

  // Browser history can restore a frozen DOM before any effect or fetch runs.
  // Keep it hidden until the new verified view (or recovery screen) commits.
  useEffect(() => {
    const hide = (event: PageTransitionEvent) => {
      const current = verifiedView.current
      if (!event.persisted || current.kind !== 'signed-in') return
      frozen.current = current
      document.getElementById('root')?.style.setProperty('display', 'none', 'important')
    }
    window.addEventListener('pagehide', hide)
    return () => window.removeEventListener('pagehide', hide)
  }, [])
  useEffect(() => {
    if (frozen.current && (historyCheck || frozen.current !== view && view.kind !== 'checking')) {
      document.getElementById('root')?.style.removeProperty('display')
      if (!historyCheck) frozen.current = null
    }
  }, [view, historyCheck])

  useEffect(() => {
    let timer: number | undefined
    let stopped = false
    const schedule = () => {
      window.clearTimeout(timer)
      if (stopped || !reconnectRead.current || document.visibilityState === 'hidden') return
      timer = window.setTimeout(resume, Math.max(readDelay(Math.max(0, reconnect.current.failures - 1)),
        reconnect.current.notBefore - Date.now()))
    }
    function resume(event?: Event) {
      window.clearTimeout(timer)
      if (stopped || document.visibilityState === 'hidden') return
      if (activeAction.current || reconnect.current.notBefore > Date.now()) { schedule(); return }
      const current = verifiedView.current
      // Only the initial GET can be superseded by a fresh route. Never replay
      // credentials, a native callback or an interrupted write.
      if (isNativeRuntime() && event?.type === 'online' && activeRead.current &&
          (current.kind === 'checking' || current.kind === 'unavailable' && current.restoreHome)) {
        void refresh(true).finally(schedule)
        return
      }
      if (activeRead.current) { schedule(); return }
      if (reconnectRead.current && (current.kind === 'unavailable' || frozen.current))
        void refresh(true).finally(schedule)
    }
    const changed = () => {
      if (!reconnectRead.current) return
      window.clearTimeout(timer)
      timer = window.setTimeout(resume, 180)
    }
    window.addEventListener('online', resume)
    window.addEventListener('focus', resume)
    window.addEventListener(routeChanged, changed)
    document.addEventListener('visibilitychange', resume)
    schedule()
    return () => {
      stopped = true
      window.clearTimeout(timer)
      window.removeEventListener('online', resume)
      window.removeEventListener('focus', resume)
      window.removeEventListener(routeChanged, changed)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [refresh, view.kind, view.kind === 'unavailable' && view.retryable, historyCheck])

  useEffect(()=>{
    if(!isNativeRuntime()||!nativeEnabled||deletionEntry && view.kind!=='signed-in')return
    const controller=new AbortController()
    const poll=async()=>{
      if(nativeReading.current||controller.signal.aborted)return;nativeReading.current=true
      let reading:NativePending|undefined
      try{
        const saved=await nativeAuth('getPending')
        reading=saved
        if(controller.signal.aborted)return
        if(!saved.pending){setProviderProgress(undefined);if(pendingRef.current?.native){storeAttempt(null);setPending(null);setNotice('failed')}return}
        if(!saved.attemptId)return
        setProviderProgress(saved.stage==='completing'?'processing':'waiting')
        const details:PendingAttempt={attemptId:saved.attemptId,expiresAt:new Date(saved.expiresAt).toISOString(),purpose:saved.purpose,previousAccountId:saved.previousAccountId,expectedSessionId:saved.expectedSessionId,native:true}
        storeAttempt(details);setPending(prior=>prior?.attemptId===details.attemptId?prior:details)
        if(saved.failed&&!saved.ticket){
          await nativeAuth('clear',{attemptId:saved.attemptId,startKey:saved.startKey})
          if(!controller.signal.aborted && (!pendingRef.current || pendingRef.current.attemptId===saved.attemptId)){
            setProviderProgress(undefined);storeAttempt(null);setPending(null)
            if(saved.transport==='google_sdk' && saved.failureCode==='AUTH_CANCELLED') setNotice(null)
            else if(saved.transport==='google_sdk' && saved.failureCode==='AUTH_PROVIDER_UNAVAILABLE') setNotice('google-picker-unavailable')
            else setNotice(nativeFailureNotice(saved.failureCode))
          }
          return
        }
        if(!saved.ticket||!saved.verifier)return
        const result=await readData<{status:string;sessionId?:string;provider?:string;reauthenticatedAt?:string}>('/v1/auth/native-attempts/'+encodeURIComponent(saved.attemptId)+'/redeem',controller.signal,{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':saved.redeemKey,...(saved.expectedSessionId?{[EXPECTED_SESSION_HEADER]:saved.expectedSessionId}:{})},body:JSON.stringify({verifier:saved.verifier,ticket:saved.ticket})})
        if (saved.purpose === 'reauthenticate' || saved.purpose === 'link_google') {
          const valid = saved.purpose === 'link_google'
            ? result.status === 'linked' && result.provider === 'google'
            : result.status === 'reauthenticated' && !!result.reauthenticatedAt && Number.isFinite(Date.parse(result.reauthenticatedAt))
          if (!valid || !saved.expectedSessionId || result.sessionId !== saved.expectedSessionId) throw new IdentityRequestError(409,'IDENTITY_SCOPE_CHANGED')
          const actual=await readData<Session>('/v1/sessions/current',controller.signal,{headers:{[EXPECTED_SESSION_HEADER]:saved.expectedSessionId}})
          if(actual.id!==saved.expectedSessionId||actual.accountId!==saved.previousAccountId)throw new IdentityRequestError(409,'IDENTITY_SCOPE_CHANGED')
        } else if (result.status !== 'verified') throw new IdentityRequestError(409,'INVALID_RESPONSE')
        await nativeAuth('clear',{attemptId:saved.attemptId,startKey:saved.startKey});if(controller.signal.aborted||pendingRef.current?.native&&pendingRef.current.attemptId!==saved.attemptId)return;setProviderProgress(undefined);storeAttempt(null);setPending(null);entry.current={callback:'success',attempt:details};await refresh()
      }catch(error){
        if(!controller.signal.aborted&&(error as {code?:string}).code==='AUTH_RESULT_UNKNOWN')setProviderProgress('unconfirmed')
        if(!controller.signal.aborted&&reading?.attemptId&&error instanceof IdentityRequestError&&[400,401,403,409,410].includes(error.status)){
          await nativeAuth('clear',{attemptId:reading.attemptId,startKey:reading.startKey}).catch(()=>{})
          if(!controller.signal.aborted && (!pendingRef.current || pendingRef.current.attemptId===reading.attemptId)){
            setProviderProgress(undefined);storeAttempt(null);setPending(null);setNotice(nativeFailureNotice(error.code))
          }
        }
      }finally{nativeReading.current=false}
    }
    void poll();const timer=window.setInterval(()=>{void poll()},1000),focus=()=>{void poll()};window.addEventListener('focus',focus);document.addEventListener('visibilitychange',focus)
    return()=>{controller.abort();window.clearInterval(timer);window.removeEventListener('focus',focus);document.removeEventListener('visibilitychange',focus)}
  },[nativeEnabled,refresh,deletionEntry && view.kind!=='signed-in'])

  useEffect(() => {
    function restore(opening: Entry) {
      entry.current = opening
      const { callback, attempt } = opening
      if (callback === 'success' && !isNativeRuntime() && (attempt?.purpose === 'sign_in' || attempt?.purpose === 'switch'))
        announcePrivacyChange('session')
      setReturnedFromSwitch(callback !== 'success' && attempt?.purpose === 'switch')
      if (callback) {
        const url = new URL(location.href)
        url.searchParams.delete('auth')
        history.replaceState(history.state, '', url)
        storeAttempt(null)
        setPending(null)
        setNotice(callback === 'success' ? null : callback)
      } else {
        setPending(attempt)
      }
      void refresh()
    }

    function returnFromProvider(event: PageTransitionEvent) {
      if (!event.persisted) return
      if (frozen.current) setHistoryCheck('checking')
      activeAction.current?.abort()
      activeAction.current = null
      setAction(null)
      setProviderRetry(n => n + 1)
      restore(phoneOnly ? { callback: null, attempt: null } : readEntry())
    }

    restore(initialEntry)
    window.addEventListener('pageshow', returnFromProvider)
    return () => {
      activeRead.current?.abort()
      activeAction.current?.abort()
      window.removeEventListener('pageshow', returnFromProvider)
    }
  }, [initialEntry, phoneOnly, refresh])

  const session = view.kind === 'signed-in' ? view.session : undefined
  useEffect(() => {
    if (!session) return
    let timer: number
    function current() {
      const active = verifiedView.current
      return active.kind === 'signed-in' && active.session === session
    }
    const deadline = () => {
      if (!current()) return
      const left = Date.parse(session.expiresAt) - Date.now()
      if (left <= 0) recheckOwner()
      else timer = window.setTimeout(deadline, Math.min(left, 2_147_483_647))
    }
    deadline()
    const probe = foregroundReads(async signal => {
      if (!current()) return 'stop'
      if (Date.parse(session.expiresAt) <= Date.now()) { recheckOwner(); return 'stop' }
      if (phoneOnly || frozen.current) return 'done'
      if (nativeReading.current || activeRead.current || activeAction.current) return offlineHint() ? {} : 'done'
      try {
        const live = await readData<Session>('/v1/sessions/current', signal, { headers: { [EXPECTED_SESSION_HEADER]: session.id } })
        if (signal.aborted || !current()) return 'stop'
        if (live.id !== session.id || live.accountId !== session.accountId || !(Date.parse(live.expiresAt) > Date.now())) {
          recheckOwner()
          return 'stop'
        }
        recordReachability()
        return 'done'
      } catch (error) {
        if (signal.aborted || !current()) return 'stop'
        if (error instanceof IdentityRequestError) {
          if (error.status === 401 || error.status === 403) { recheckOwner(); return 'stop' }
          if (!transientRead(error.status)) return 'done'
          return { retryAt: error.retryAt }
        }
        // Retain the live form on a broken route. The clock above still
        // expires this exact owner even when every recovery GET fails.
        return error instanceof TypeError || error instanceof DOMException && error.name === 'TimeoutError' ? {} : 'done'
      }
    }, { initial: offlineHint(), offline: true })
    return () => { window.clearTimeout(timer); probe.stop() }
  }, [session, recheckOwner, phoneOnly])

  async function startProvider(provider:SocialProvider,purpose:AuthPurpose,signal:AbortSignal,acceptedTerms?:string,useBrowser=false){
    const currentScope=requestScope(signal)
    if (deletionEntry && purpose !== 'reauthenticate' && (isNativeRuntime() || purpose !== 'sign_in')) throw new IdentityRequestError(503,'AUTH_PROVIDER_UNAVAILABLE')
    if(purpose!=='sign_in'&&view.kind!=='signed-in')throw new IdentityRequestError(401,'UNAUTHENTICATED')
    if(purpose==='link_google' && !(provider==='google' && isNativeRuntime() && googleLinkAvailable))throw new IdentityRequestError(503,'AUTH_PROVIDER_UNAVAILABLE')
    if((purpose === 'reauthenticate' ? reauthProviders : providers)[provider]!==true)throw new IdentityRequestError(503,'AUTH_PROVIDER_UNAVAILABLE')
    setNotice(null)
    if(purpose==='switch'&&view.kind==='signed-in')await clearKnownChatCapture({accountId:view.account.id,sessionId:view.session.id}).catch(()=>{})
    currentScope()
    if(isNativeRuntime()){
      if(!nativeEnabled)throw new IdentityRequestError(503,'AUTH_PROVIDER_UNAVAILABLE')
      const route = nativeTransports.current[provider]
      if (!route) throw new IdentityRequestError(503,'AUTH_PROVIDER_UNAVAILABLE')
      const transport=route==='google_sdk' && (useBrowser || purpose==='reauthenticate' || purpose==='link_google') ? 'browser' : route
      const intent={provider,purpose,...(transport!=='browser'?{transport}:{}),...(view.kind==='signed-in'?{expectedSessionId:view.session.id,previousAccountId:view.account.id}:{})}
      let saved=await nativeAuth('prepare',intent)
      currentScope()
      nativeOperation.current={startKey:saved.startKey,attemptId:saved.attemptId}
      if(saved.attemptId){
        if(!saved.failed&&saved.stage!=='failed'){
          const details:PendingAttempt={attemptId:saved.attemptId,expiresAt:new Date(saved.expiresAt).toISOString(),purpose,previousAccountId:saved.previousAccountId,expectedSessionId:saved.expectedSessionId,native:true}
          storeAttempt(details);setPending(details);setProviderProgress(saved.stage==='completing'?'processing':'waiting');await nativeAuth('getPending',{attemptId:saved.attemptId,startKey:saved.startKey});currentScope();return
        }
        await request('/v1/auth/attempts/'+encodeURIComponent(saved.attemptId),signal,{method:'DELETE',headers:saved.expectedSessionId?{[EXPECTED_SESSION_HEADER]:saved.expectedSessionId}:{}})
        currentScope();await nativeAuth('clear',{attemptId:saved.attemptId,startKey:saved.startKey});currentScope();saved=await nativeAuth('prepare',intent);currentScope()
      }
      // The installed bridge owns its journal key. Scope the server operation to the submitted
      // edition so an unknown start result can be retried even on older bridge versions.
      const requestKey = acceptedTerms ? await nativeTermsOperationKey(saved.startKey, acceptedTerms) : saved.startKey
      currentScope()
      const result=await readData<{attemptId:string;expiresAt:string;launchUrl?:string;nonce?:string;serverClientId?:string}>('/v1/auth/native-attempts',signal,{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':requestKey,...(saved.expectedSessionId?{[EXPECTED_SESSION_HEADER]:saved.expectedSessionId}:{})},body:JSON.stringify({provider,purpose,acceptedTerms,...(transport!=='browser'?{transport}:{}),verifierChallenge:saved.verifierChallenge,launchProof:saved.launchProof})})
      currentScope()
      if(!authUuid.test(result.attemptId)||!Number.isFinite(Date.parse(result.expiresAt))||Date.parse(result.expiresAt)<=Date.now()||transport==='browser'&&typeof result.launchUrl!=='string')throw new IdentityRequestError(502,'INVALID_RESPONSE')
      if(transport==='google_sdk' && (!/^[a-zA-Z0-9_-]{43}$/.test(result.nonce??'') || !result.serverClientId || result.launchUrl!==undefined))throw new IdentityRequestError(502,'INVALID_RESPONSE')
      const details:PendingAttempt={attemptId:result.attemptId,expiresAt:result.expiresAt,purpose,previousAccountId:saved.previousAccountId,expectedSessionId:saved.expectedSessionId,native:true};storeAttempt(details);setPending(details)
      nativeOperation.current={startKey:saved.startKey,attemptId:result.attemptId}
      setProviderProgress('waiting')
      await nativeAuth('launch',{...result,...(transport!=='browser'?{transport}:{}),startKey:saved.startKey,expiresAt:Date.parse(result.expiresAt)});currentScope();return
    }
    if(!providerRequest.current||providerRequest.current.provider!==provider||providerRequest.current.purpose!==purpose||providerRequest.current.acceptedTerms!==acceptedTerms||providerRequest.current.scope!==renderedScope)providerRequest.current={provider,purpose,acceptedTerms,key:crypto.randomUUID(),scope:renderedScope}
    const result=await readData<{attemptId:string;expiresAt:string;authorizationUrl:string}>('/v1/auth/attempts',signal,{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':providerRequest.current.key,...(view.kind==='signed-in'?{[EXPECTED_SESSION_HEADER]:view.session.id}:{})},body:JSON.stringify({client:'web',purpose,provider,acceptedTerms,returnRouteKey:deletionEntry?'account_deletion':'home'})})
    currentScope()
    const target=new URL(result.authorizationUrl)
    if(!/^[0-9a-f-]{36}$/i.test(result.attemptId)||!Number.isFinite(Date.parse(result.expiresAt))||Date.parse(result.expiresAt)<=Date.now()||target.username||target.password||target.hash||target.protocol!=='https:'&&!(target.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(target.hostname)))throw new Error('Invalid provider attempt')
    currentScope()
    const details:PendingAttempt={attemptId:result.attemptId,expiresAt:result.expiresAt,purpose,...(view.kind==='signed-in'?{previousAccountId:view.account.id,expectedSessionId:view.session.id}:{})}
    storeAttempt(details);setPending(details)
    location.assign(target.href)
  }

  async function requestCode(purpose: 'sign_in' | 'switch', dial: string, phone: string, signal: AbortSignal, acceptedTerms?: string): Promise<SmsChallenge> {
    const currentScope=requestScope(signal)
    if(purpose==='switch'&&view.kind==='signed-in')await clearKnownChatCapture({accountId:view.account.id,sessionId:view.session.id}).catch(()=>{})
    currentScope()
    const signature = [dial,phone,acceptedTerms].join(':')
    if (!smsRequest.current || smsRequest.current.phone !== signature || smsRequest.current.purpose !== purpose || smsRequest.current.scope !== renderedScope) {
      smsRequest.current = { phone: signature, purpose, key: crypto.randomUUID(), scope: renderedScope }
    }
    const current = smsRequest.current
    try {
      const challenge = await readData<{ id: string; expiresAt: string; resendAt: string }>('/v1/auth/sms-challenges', signal, {
        method: 'POST', headers: {
          'Content-Type': 'application/json', 'Idempotency-Key': current.key,
          ...(view.kind === 'signed-in' ? { [EXPECTED_SESSION_HEADER]: view.session.id } : {}),
        }, body: JSON.stringify({ dial, phone, purpose, acceptedTerms, ...(deletionEntry && purpose === 'sign_in' ? { existingAccountOnly: true } : {}) }),
      })
      currentScope()
      const details: PendingAttempt = {
        attemptId: challenge.id, expiresAt: challenge.expiresAt, purpose,
        previousAccountId: purpose === 'switch' && view.kind === 'signed-in' ? view.account.id : undefined,
      }
      storeAttempt(details)
      setPending(details)
      if (smsRequest.current === current) smsRequest.current = null
      return { ...challenge, dial, phone, expiresAt: Date.parse(challenge.expiresAt), resendAt: Date.parse(challenge.resendAt) }
    } catch (error) {
      currentScope()
      if (error instanceof IdentityRequestError && smsRequest.current === current) smsRequest.current = null
      throw error
    }
  }

  async function verifyCode(challenge: SmsChallenge, code: string, signal: AbortSignal) {
    const currentScope=requestScope(signal)
    const signature = challenge.id + ':' + code
    let key = verifyKeys.current.get(signature)
    if (!key) { key = crypto.randomUUID(); verifyKeys.current.set(signature, key) }
    try {
      const result=await readData<{ status: 'verified' | 'incorrect' | 'expired' }>('/v1/auth/sms-challenges/' + encodeURIComponent(challenge.id) + '/verify', signal, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key }, body: JSON.stringify({ code }),
      })
      currentScope()
      if (result.status === 'verified' && !isNativeRuntime() && pending?.purpose !== 'reauthenticate') announcePrivacyChange('session')
      return result
    } catch (error) {
      currentScope()
      if (error instanceof IdentityRequestError && error.status === 410) return { status: 'expired' } as const
      throw error
    }
  }

  function finishEmbedded(attempt:PendingAttempt|null) {
    // The backend cookie already represents a verified session. Read it before showing any account data.
    entry.current = { callback: 'success', attempt }
    setPending(null)
    storeAttempt(null)
    verifyKeys.current.clear()
    return refresh().then(() => verifiedView.current.kind === 'signed-in')
  }
  function completeEmbedded(){return finishEmbedded(pending)}
  function completePassword(){
    const attempt = passwordArrival.current
    if (!attempt) return Promise.resolve(false)
    passwordArrival.current = null
    return finishEmbedded(attempt)
  }

  const passwordHeaders = (key?:string) => ({ ...(key?{'Content-Type':'application/json','Idempotency-Key':key}:{}), ...(view.kind==='signed-in'?{[EXPECTED_SESSION_HEADER]:view.session.id}:{}) })
  async function passwordData<T>(path:string,signal:AbortSignal,method?:string,body?:unknown,key?:string):Promise<T>{
    const check=requestScope(signal)
    if(key!==undefined&&!authUuid.test(key))throw new IdentityRequestError(400,'INVALID_ARGUMENT')
    const headers:Record<string,string> = {...passwordHeaders(key)}
    if (path.startsWith('/v1/auth/account/')) {
      headers['Accept-Language'] = document.documentElement?.lang.startsWith('zh') ? 'zh-CN' : 'en'
    }
    try{const value=await readData<T>(path,signal,{...(method?{method}:{}),headers,...(body!==undefined?{body:JSON.stringify(body)}:{})});check();return value}catch(error){check();throw error}
  }
  const password:PasswordService={
    scopeKey:renderedScope.key,
    account:async(input,key,signal)=>{
      const check=requestScope(signal)
      if (deletionEntry && ['register','email-create','email-link'].includes(input.action)) throw new IdentityRequestError(403,'AUTH_EXISTING_ACCOUNT_REQUIRED')
      if (['bind','bind-code','change','reauthenticate','email-set-code','email-set-password','email-reauth-code','email-reauthenticate'].includes(input.action) && view.kind!=='signed-in') throw new IdentityRequestError(401,'UNAUTHENTICATED')
      const purpose=input.action==='register' ? 'sign_in'
        : input.action==='login' || input.action==='email-login' || input.action==='email-create' || input.action==='email-link' ? input.body.purpose : undefined
      if(purpose==='switch' && view.kind==='signed-in'){
        await clearKnownChatCapture({accountId:view.account.id,sessionId:view.session.id}).catch(()=>{})
        check()
      }
      const value=await passwordData<import('./password').AccountResult>('/v1/auth/account/'+input.action,signal,'POST',input.body,key)
      if(input.action==='email-login' && value.status==='choice'){
        if(typeof value.ticket!=='string' || !/^[\w-]{43}$/.test(value.ticket) || value.recoveryCode!==undefined || value.assignedIdentifier!==undefined)
          throw new IdentityRequestError(502,'INVALID_RESPONSE')
        return value
      }
      const expected={login:'verified',register:'verified',change:'reset',recover:'reset',reauthenticate:'reauthenticated','email-code':'sent','bind-code':'sent',bind:'bound',
        'email-login':'verified','email-create':'verified','email-link':'verified','email-set-code':'sent','email-set-password':'reset',
        'email-reauth-code':'sent','email-reauthenticate':'reauthenticated'}[input.action]
      const rotates=['register','change','recover','email-set-password','email-create'].includes(input.action)
      if(value.status!==expected || (rotates
        ? typeof value.recoveryCode!=='string'||!/^[0-9A-F]{4}(-[0-9A-F]{4}){7}$/.test(value.recoveryCode)
        : value.recoveryCode!==undefined)) throw new IdentityRequestError(502,'INVALID_RESPONSE')
      const assigned=input.action==='register' && input.body.identifier===undefined
      if (assigned ? parseAccountIdentifier(value.assignedIdentifier)?.method!=='account' : value.assignedIdentifier!==undefined)
        throw new IdentityRequestError(502,'INVALID_RESPONSE')
      if (input.action === 'change' || input.action === 'email-set-password') {
        // The server has already revoked this session. Only its one-time
        // receipt can survive; the private account tree must go away now.
        activeRead.current?.abort()
        activeAction.current?.abort()
        entry.current = null
        retire(true)
        setResetReceipt(value.recoveryCode)
      }
      if (!isNativeRuntime() && (purpose || input.action === 'change' || input.action === 'email-set-password')) announcePrivacyChange('session')
      if(purpose){
        passwordArrival.current={attemptId:key,expiresAt:new Date(Date.now()+300000).toISOString(),purpose,...(view.kind==='signed-in'?{previousAccountId:view.account.id}:{})}
      }
      return value
    },
    policy:async signal=>{const value=await passwordData<unknown>('/v1/auth/password-policy',signal);if(!validPasswordPolicy(value))throw new IdentityRequestError(502,'INVALID_RESPONSE');return value},
    authentication:async signal=>{if(view.kind!=='signed-in')throw new IdentityRequestError(401,'UNAUTHENTICATED');const value=await passwordData<unknown>('/v1/accounts/me/authentication',signal);if(!validAuthentication(value))throw new IdentityRequestError(502,'INVALID_RESPONSE');return value},
    signIn:async(input,key,signal)=>{const check=requestScope(signal);if(input.purpose==='switch'&&view.kind==='signed-in')await clearKnownChatCapture({accountId:view.account.id,sessionId:view.session.id}).catch(()=>{});check();const value=await passwordData<{status:string}>('/v1/auth/password-attempts',signal,'POST',deletionEntry && input.purpose==='sign_in'?{...input,existingAccountOnly:true}:input,key);if(value.status!=='verified')throw new IdentityRequestError(502,'INVALID_RESPONSE');if(!isNativeRuntime())announcePrivacyChange('session');passwordArrival.current={attemptId:key,expiresAt:new Date(Date.now()+300000).toISOString(),purpose:input.purpose,...(view.kind==='signed-in'?{previousAccountId:view.account.id}:{})};return{status:'verified'}},
    challenge:async(input,key,signal)=>{const value=await passwordData<unknown>('/v1/auth/password-challenges',signal,'POST',input,key);if(!validChallenge(value)||value.purpose!==input.purpose)throw new IdentityRequestError(502,'INVALID_RESPONSE');return value},
    verify:async(id,code,key,signal)=>{if(!authUuid.test(id))throw new IdentityRequestError(400,'INVALID_ARGUMENT');const value=await passwordData<{status:string}>('/v1/auth/password-challenges/'+id+'/verify',signal,'POST',{code},key);if(!['verified','incorrect','expired'].includes(value.status))throw new IdentityRequestError(502,'INVALID_RESPONSE');return value as {status:'verified'|'incorrect'|'expired'}},
    save:async(id,value,key,signal)=>{if(!authUuid.test(id))throw new IdentityRequestError(400,'INVALID_ARGUMENT');const result=await passwordData<{status:string;requiresSignIn:boolean}>('/v1/auth/password-challenges/'+id+'/password',signal,'PUT',{password:value},key);if(result.status!=='completed'||result.requiresSignIn!==true)throw new IdentityRequestError(502,'INVALID_RESPONSE');return{status:'completed',requiresSignIn:true}},
    status:async(id,signal)=>{if(!authUuid.test(id))throw new IdentityRequestError(400,'INVALID_ARGUMENT');const value=await passwordData<unknown>('/v1/auth/password-challenges/'+id,signal);if(!validProgress(value)||value.id!==id)throw new IdentityRequestError(502,'INVALID_RESPONSE');return value},
    cancel:async(id,signal)=>{const check=requestScope(signal);if(!authUuid.test(id))return;await request('/v1/auth/password-challenges/'+id,signal,{method:'DELETE',headers:passwordHeaders(crypto.randomUUID())});check()},
    changed:async()=>{const check=requestScope(new AbortController().signal);setResetReceipt(undefined);if(view.kind==='signed-in')await clearKnownChatCapture({accountId:view.account.id,sessionId:view.session.id}).catch(()=>{});check();if(isNativeRuntime())await nativeAuth('clear').catch(()=>{});check();entry.current=null;storeAttempt(null);setPending(null);await refresh()},
    refresh,
  }

  async function perform(next: IdentityAction): Promise<boolean> {
    if (activeAction.current || (next === 'cancel' && !pending)) return false
    const controller = new AbortController()
    const { signal } = controller
    activeAction.current = controller
    setAction(next)
    setNotice(null)
    const sessionHeader: Record<string, string> = view.kind === 'signed-in'
      ? { [EXPECTED_SESSION_HEADER]: view.session.id }
      : {}
    try {
      if (next === 'cancel' && pending) {
        let completed = false
        try {
          await request('/v1/auth/attempts/' + encodeURIComponent(pending.attemptId), signal, { method: 'DELETE', headers: sessionHeader })
        } catch (error) {
          if (!(error instanceof IdentityRequestError) || (error.status !== 409 && error.status !== 404)) throw error
          completed = error.status === 409
        }
        if (signal.aborted) return false
        if(pending.native)await nativeAuth('clear',{attemptId:pending.attemptId,...(nativeOperation.current?.attemptId===pending.attemptId?{startKey:nativeOperation.current.startKey}:{})})
        if(pendingRef.current?.attemptId===pending.attemptId){storeAttempt(null);setPending(null);setProviderProgress(undefined);if (!completed) setNotice('cancelled')}
        await refresh()
      } else if (next === 'logout') {
        if(view.kind==='signed-in')await clearKnownChatCapture({accountId:view.account.id,sessionId:view.session.id}).catch(()=>{})
        await request('/v1/sessions/current', signal, { method: 'DELETE', headers: sessionHeader })
        if (signal.aborted) return false
        activeRead.current?.abort()
        entry.current = null
        reconnectRead.current = false
        retire(true)
        if (isNativeRuntime()) await nativeAuth('clear').catch(()=>{})
        else announcePrivacyChange('session')
      }
      return !signal.aborted
    } catch (error) {
      if (!signal.aborted && error instanceof IdentityRequestError && error.status === 401) await refresh()
      else if (!signal.aborted) setNotice('request-error')
      return false
    } finally {
      if (activeAction.current === controller) {
        activeAction.current = null
        setAction(null)
      }
    }
  }

  const playIntro = !hasSignedIn && !initialEntry.callback && !initialEntry.attempt
  const cancelProvider=async()=>{if(pending?.native)await perform('cancel');else if(isNativeRuntime()&&nativeOperation.current){const old=nativeOperation.current;await nativeAuth('clear',{...(old.attemptId?{attemptId:old.attemptId}:{}),startKey:old.startKey});if(nativeOperation.current===old)nativeOperation.current=null}}
  const retryProviders = useCallback(() => setProviderRetry(n => n + 1), [])
  return { resetReceipt, historyCheck, loginRevision, googleNeedsOtherApp, googleNative:nativeTransports.current.google==='google_sdk', view, pending, action, notice, refresh, perform, requestCode, verifyCode, completeEmbedded, completePassword, providers,reauthProviders,loginPolicy,providerState,retryProviders,startProvider,cancelProvider,providerProgress,password,reauthenticated,googleLinkAvailable:googleLinkAvailable && providers.google && providerState==='ready',googleLinkRevision,arrival, playIntro, returnedFromSwitch, clearReturnedFromSwitch }
}

export type IdentitySession = ReturnType<typeof useIdentitySession>
