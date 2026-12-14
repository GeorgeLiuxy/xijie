export type SocialProvider = 'apple' | 'google' | 'wechat'
export type AuthPurpose = 'sign_in' | 'switch' | 'reauthenticate' | 'link_google'
export type PasswordPolicy = {
  enabled: boolean; resetEnabled: boolean; smsEnabled?: boolean
  policy: { minimumLength: number; maximumLength: number; minimumCharacterTypes: number; asciiOnly: boolean; rejectsPwned: boolean; rejectsRepetition: boolean; rejectsUserInfo: boolean }
}
export type AuthenticationMethods = { password: { canManage: boolean; phoneBound: boolean; maskedPhone: string | null }; account?: {identifier:string;canBindEmail?:boolean;email?:string;hasPassword?:boolean;googleLinked?:boolean}; reauthenticationMethods: { sms: boolean; social: SocialProvider[]; account?:boolean;email?:boolean } }
type EmailSignIn = {identifier:string; acceptedTerms:string; purpose:'sign_in'|'switch'}
export type AccountAction =
  | { action:'login'; body:{identifier:string;password:string;acceptedTerms:string;purpose:'sign_in'|'switch'} }
  | { action:'register'; body:{identifier?:string;password:string;acceptedTerms:string;code?:string} }
  | { action:'recover'; body:{identifier:string;password:string;code:string} }
  | { action:'change'; body:{currentPassword:string;password:string} }
  | { action:'reauthenticate'; body:{password:string} }
  | { action:'email-code'; body:{identifier:string;purpose:'register'|'recover'|'login'} }
  | { action:'email-login'; body:EmailSignIn & {code:string} }
  | { action:'email-create'; body:EmailSignIn & {ticket:string} }
  | { action:'email-link'; body:EmailSignIn & {ticket:string;accountIdentifier:string;password:string} }
  | { action:'email-set-code'|'email-reauth-code'; body:Record<string,never> }
  | { action:'email-set-password'; body:{code:string;password:string} }
  | { action:'email-reauthenticate'; body:{code:string} }
  | { action:'bind-code'; body:{identifier:string} }
  | { action:'bind'; body:{identifier:string;code:string;currentPassword:string} }
export type AccountResult = {status:'verified'|'reauthenticated'|'sent'|'reset'|'bound'|'choice'; recoveryCode?:string;assignedIdentifier?:string;ticket?:string}
export type PasswordChallenge = { id: string; purpose: 'manage' | 'reset'; expiresAt: string; resendAt: string }
export type PasswordProgress = { id: string; purpose: PasswordChallenge['purpose']; status: 'awaiting_code' | 'verified' | 'saving' | 'unknown' | 'completed' | 'expired'; expiresAt: string }
export type AccountAuthenticationControls = { service: PasswordService; providers: Record<SocialProvider, boolean>; reauthenticate(provider: SocialProvider, signal: AbortSignal): Promise<void>; completed: number; googleLink?: {start(signal:AbortSignal):Promise<void>; cancel():Promise<void>; pending:boolean; revision:number} }
export type PasswordService = {
  scopeKey: string
  account(input:AccountAction,key:string,signal:AbortSignal): Promise<AccountResult>
  policy(signal: AbortSignal): Promise<PasswordPolicy>
  authentication(signal: AbortSignal): Promise<AuthenticationMethods>
  signIn(input: { dial: string; phone: string; password: string; acceptedTerms?:string; purpose: 'sign_in' | 'switch' }, key: string, signal: AbortSignal): Promise<{ status: 'verified' }>
  challenge(input: { purpose: 'manage' } | { purpose: 'reset'; dial: string; phone: string }, key: string, signal: AbortSignal): Promise<PasswordChallenge>
  verify(id: string, code: string, key: string, signal: AbortSignal): Promise<{ status: 'verified' | 'incorrect' | 'expired' }>
  save(id: string, password: string, key: string, signal: AbortSignal): Promise<{ status: 'completed'; requiresSignIn: true }>
  status(id: string, signal: AbortSignal): Promise<PasswordProgress>
  cancel(id: string, signal: AbortSignal): Promise<void>
  changed(): Promise<void>
  refresh(): Promise<void>
}

export const authUuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i
const record = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v)
const provider = (value: unknown): value is SocialProvider => ['apple', 'google', 'wechat'].includes(String(value))
export function validPasswordPolicy(v: unknown): v is PasswordPolicy {
  if (!record(v) || typeof v.enabled !== 'boolean' || typeof v.resetEnabled !== 'boolean' || (v.smsEnabled !== undefined && typeof v.smsEnabled !== 'boolean') || !record(v.policy)) return false
  const p = v.policy
  return Number.isSafeInteger(p.minimumLength) && p.minimumLength > 0 && Number.isSafeInteger(p.maximumLength) && p.maximumLength >= p.minimumLength && p.maximumLength <= 4096
    && Number.isSafeInteger(p.minimumCharacterTypes) && p.minimumCharacterTypes >= 0 && p.minimumCharacterTypes <= 4
    && ['asciiOnly', 'rejectsPwned', 'rejectsRepetition', 'rejectsUserInfo'].every(key => typeof p[key] === 'boolean')
}
export function validAuthentication(v: unknown): v is AuthenticationMethods {
  return record(v) && record(v.password) && typeof v.password.canManage === 'boolean' && typeof v.password.phoneBound === 'boolean'
    && (v.account === undefined || record(v.account) && typeof v.account.identifier === 'string' && v.account.identifier.length > 0 && v.account.identifier.length <= 254
      && (v.account.canBindEmail === undefined || typeof v.account.canBindEmail === 'boolean')
      && (v.account.hasPassword === undefined || typeof v.account.hasPassword === 'boolean')
      && (v.account.googleLinked === undefined || typeof v.account.googleLinked === 'boolean')
      && (v.account.email === undefined || typeof v.account.email === 'string' && v.account.email.length <= 254 && v.account.email.includes('@')))
    && (v.password.maskedPhone === null || typeof v.password.maskedPhone === 'string' && v.password.maskedPhone.length <= 80)
    && record(v.reauthenticationMethods) && typeof v.reauthenticationMethods.sms === 'boolean' && Array.isArray(v.reauthenticationMethods.social)
    && (v.reauthenticationMethods.account === undefined || typeof v.reauthenticationMethods.account === 'boolean')
    && (v.reauthenticationMethods.email === undefined || typeof v.reauthenticationMethods.email === 'boolean')
    && v.reauthenticationMethods.social.every(provider) && new Set(v.reauthenticationMethods.social).size === v.reauthenticationMethods.social.length
}
export function validChallenge(v: unknown): v is PasswordChallenge {
  return record(v) && authUuid.test(v.id) && ['manage', 'reset'].includes(v.purpose) && Number.isFinite(Date.parse(v.expiresAt)) && Number.isFinite(Date.parse(v.resendAt))
}
export function validProgress(v: unknown): v is PasswordProgress {
  return record(v) && authUuid.test(v.id) && ['manage', 'reset'].includes(v.purpose) && ['awaiting_code', 'verified', 'saving', 'unknown', 'completed', 'expired'].includes(v.status) && Number.isFinite(Date.parse(v.expiresAt))
}
export function passwordFailure(error: unknown, zh: boolean) {
  const value = error as { code?: string; status?: number; retryAfter?: number }
  if (value?.code === 'TERMS_CHANGED') return zh ? '服务条款已更新。请查看新版条款，重新勾选同意后登录。' : 'The terms have changed. Review the new version and select the agreement again.'
  if (value?.code === 'AUTH_INVALID_CREDENTIALS') return zh ? '手机号或密码不正确，请重新输入。' : 'The phone number or password is incorrect. Try again.'
  if (value?.code === 'AUTH_PHONE_NOT_BOUND') return zh ? '当前账号未绑定手机号，请使用原第三方方式登录。' : 'This account has no linked phone number. Use your original sign-in method.'
  if (value?.code === 'AUTH_PASSWORD_POLICY_REJECTED') return zh ? '这个密码不符合安全要求，请换一个。' : 'This password does not meet the requirements. Choose a different one.'
  if (value?.code === 'AUTH_RESULT_UNKNOWN') return zh ? '这次操作的结果暂未确认，请保留当前页面重试。' : 'The result is not confirmed yet. Keep this page open and retry.'
  if (value?.code === 'AUTH_CHALLENGE_EXPIRED' || value?.status === 410) return zh ? '验证已过期，请重新获取验证码。' : 'Verification expired. Request a new code.'
  if (value?.code === 'AUTH_RATE_LIMITED' || value?.status === 429) return zh ? '操作太频繁，请稍后再试。' : 'Too many attempts. Try again shortly.'
  if (value?.code === 'IDENTITY_SCOPE_CHANGED' || value?.status === 401) return zh ? '登录状态已变化，请返回后重新验证。' : 'Your sign-in status changed. Go back and verify again.'
  return zh ? '账号服务暂时无法处理，请稍后重试。' : 'The account service is unavailable. Please try again.'
}
export function passwordRules(value: PasswordPolicy, zh: boolean) {
  const p = value.policy
  return zh ? `${p.minimumLength}–${p.maximumLength} 位${p.asciiOnly ? '，可用英文字母、数字、空格或符号' : ''}${p.minimumCharacterTypes > 1 ? `，至少包含 ${p.minimumCharacterTypes} 类字符` : ''}。`
    : `Use ${p.minimumLength}–${p.maximumLength} characters${p.minimumCharacterTypes > 1 ? ` from at least ${p.minimumCharacterTypes} character groups` : ''}.${p.asciiOnly ? ' English letters, digits, spaces and symbols are supported.' : ''}`
}
export function socialFailure(error: unknown, zh: boolean) {
  if ((error as {code?:string})?.code === 'TERMS_CHANGED') return passwordFailure(error, zh)
  const code=(error as {code?:string})?.code
  if(code==='WECHAT_NOT_INSTALLED')return zh?'手机上还没有安装微信，请先安装微信再试。':'Install WeChat on your phone and try again.'
  if(code==='WEBVIEW_OUTDATED')return zh?'请更新 Android System WebView 或 Chrome 后重试。':'Update Android System WebView or Chrome, then try again.'
  if(code==='AUTH_CANCELLED')return zh?'已取消这次授权，可以重新选择登录方式。':'Authorization was cancelled. You can choose a sign-in method again.'
  if(code==='AUTH_DENIED')return zh?'授权未获允许，还没有登录。你可以重新授权。':'Authorization was denied. Try authorizing again.'
  if(code==='AUTH_RESTART_REQUIRED')return zh?'这次授权已无法继续，请取消后重新授权。':'This authorization cannot be continued. Cancel it and start again.'
  if(code==='AUTH_RESULT_UNKNOWN')return zh?'授权结果尚未确认，会继续检查这一次授权，请稍后回来查看。':'Authorization is not confirmed yet. This same attempt will be checked again; return shortly.'
  if(code==='WECHAT_NOT_CONFIGURED'||code==='AUTH_PROVIDER_UNAVAILABLE')return zh?'这个登录方式暂时不可用，请稍后重试。':'This sign-in method is currently unavailable. Try again later.'
  return zh?'这次授权未能完成，请重试。':'Authorization did not complete. Try again.'
}
