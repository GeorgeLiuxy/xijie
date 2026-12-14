import { parseAccountIdentifier } from './account-identifier.js'
import { PasswordError } from './password-provider.js'

export type MailPurpose = 'register' | 'recover' | 'bind' | 'login' | 'reauthenticate' | 'set-password'
export type MailLocale = 'en' | 'zh-CN'
type ChallengeEmail = {
  to: string
  purpose: MailPurpose
  code: string
  expiresIn: number
  challengeId: string
  locale?: MailLocale
}
export type EmailSender = (message: ChallengeEmail) => Promise<void>

const subjects = {
  en: {
    register: 'Create your Elynear account',
    recover: 'Reset your Elynear password',
    bind: 'Link your email to Elynear',
    login: 'Sign in to Elynear',
    reauthenticate: 'Confirm your identity on Elynear',
    'set-password': 'Set your Elynear password',
  },
  'zh-CN': {
    register: '创建西界账号',
    recover: '重置西界密码',
    bind: '将邮箱绑定到西界',
    login: '登录西界',
    reauthenticate: '验证你的西界账号身份',
    'set-password': '设置西界登录密码',
  },
} satisfies Record<MailLocale, Record<MailPurpose, string>>

const unavailable = () => new PasswordError(503, 'AUTH_PROVIDER_UNAVAILABLE')
const invalidConfig = () => new Error('Invalid account email delivery configuration')

function resendSender(apiKey: string, address: string): EmailSender {
  const mailbox = parseAccountIdentifier(address)
  if (!/^re_[\x21-\x7e]{8,512}$/.test(apiKey) || mailbox?.method !== 'email' || address.trim() !== address)
    throw invalidConfig()
  return async ({to, purpose, code, expiresIn, challengeId, locale = 'en'}) => {
    const minutes = Math.ceil(expiresIn / 60)
    const subject = subjects[locale][purpose]
    const text = locale === 'zh-CN'
      ? `${subject}\n\n验证码：${code}\n\n验证码在 ${minutes} 分钟内有效。请勿与他人分享。若并非你本人操作，可忽略此邮件。`
      : `${subject}\n\nYour verification code is ${code}.\n\nThis code expires in ${minutes} minutes. Keep it private. If you didn't request it, you can ignore this email.`
    const body = JSON.stringify({from: `Elynear <${address}>`, to:[to], subject, text})
    const headers = {
      Authorization: 'Bearer ' + apiKey,
      'Content-Type': 'application/json',
      'Idempotency-Key': 'account-code/' + challengeId,
    }
    // A connection can drop after acceptance. Resend deduplicates the same
    // body/key, so one retry can recover the receipt without sending a second OTP.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await fetch('https://api.resend.com/emails', {
          method:'POST', redirect:'error', signal:AbortSignal.timeout(4000), headers, body,
        })
        if (response.ok) {
          const receipt = await response.json()
          if (typeof receipt?.id === 'string' && receipt.id.trim()) return
        } else {
          await response.body?.cancel().catch(() => {})
          if (response.status < 500) break
        }
      } catch { /* Retry an uncertain acceptance once, then report unavailability. */ }
    }
    throw unavailable()
  }
}

export function accountEmailSender(env: NodeJS.ProcessEnv = process.env): EmailSender | undefined {
  const url = env.XIJIE_ACCOUNT_EMAIL_URL
  const token = env.XIJIE_ACCOUNT_EMAIL_TOKEN
  const apiKey = env.XIJIE_ACCOUNT_RESEND_API_KEY
  const from = env.XIJIE_ACCOUNT_EMAIL_FROM
  if (apiKey || from) {
    if (!apiKey || !from || url || token) throw invalidConfig()
    if (env.NODE_ENV === 'production' && from.toLowerCase().endsWith('@resend.dev')) throw invalidConfig()
    return resendSender(apiKey, from)
  }
  if (!url && !token) return undefined
  if (!url || !token || !/^[\x21-\x7e]{16,2048}$/.test(token)) throw invalidConfig()
  let endpoint: URL
  try { endpoint = new URL(url) } catch { throw invalidConfig() }
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash)
    throw invalidConfig()
  return async ({to, purpose, code, expiresIn}) => {
    try {
      const response = await fetch(endpoint, {
        method:'POST', redirect:'error', signal:AbortSignal.timeout(8000),
        headers:{'Content-Type':'application/json', Authorization:'Bearer ' + token},
        body:JSON.stringify({to, purpose, code, expiresIn}),
      })
      await response.body?.cancel()
      if (!response.ok) throw unavailable()
    } catch { throw unavailable() }
  }
}
