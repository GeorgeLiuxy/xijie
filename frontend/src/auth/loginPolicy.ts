import type { SocialProvider } from './nativeAuth'

export type AccountChannel = 'account' | 'email'
export type SignInChannel = SocialProvider | 'sms' | 'password' | AccountChannel
export function isAccountChannel(channel?: string): channel is AccountChannel {
  return channel === 'account' || channel === 'email'
}
const guestDisabled = 'elynear.login.guest-disabled'
export function rememberGuestAvailability(policy?: LoginPolicy) {
  // Guest drafts live entirely on this device. Preserve an explicit opt-out
  // across a network failure without caching any credentials or sign-in grants.
  try {
    if (policy && !policy.channels.includes('guest')) localStorage.setItem(guestDisabled, '1')
    else localStorage.removeItem(guestDisabled)
  } catch { /* In-memory settings still apply. */ }
}
export function allowOfflineGuest() {
  try { return localStorage.getItem(guestDisabled) !== '1' } catch { return false }
}

export type LoginPolicy = {
  revision: number
  channels: (SignInChannel | 'guest')[]
  preferred: 'auto' | SignInChannel
  registration: 'open' | 'invite' | 'closed'
  maintenance: boolean
  resetEnabled: boolean
  passwordlessEmail?: boolean
  promotedChannels?: SignInChannel[]
}

// An older Identity service has no published policy. Reject malformed releases
// instead of interpreting a partial allow-list as permission for every channel.
export function readLoginPolicy(value: unknown): LoginPolicy | undefined {
  if (value === undefined) return
  const policy = value as LoginPolicy
  if (!policy || !Number.isSafeInteger(policy.revision) || policy.revision < 0
    || !Array.isArray(policy.channels) || policy.channels.some(id => !['sms', 'password', 'google', 'apple', 'wechat', 'guest', 'account', 'email'].includes(id))
    || new Set(policy.channels).size !== policy.channels.length
    || (policy.preferred !== 'auto' && (!policy.channels.includes(policy.preferred) || String(policy.preferred) === 'guest'))
    || !['open', 'invite', 'closed'].includes(policy.registration)
    || typeof policy.maintenance !== 'boolean' || typeof policy.resetEnabled !== 'boolean'
    || (policy.passwordlessEmail !== undefined && typeof policy.passwordlessEmail !== 'boolean')
    || (policy.promotedChannels !== undefined && (!Array.isArray(policy.promotedChannels)
      || policy.promotedChannels.some(id => String(id) === 'guest' || !policy.channels.includes(id))
      || new Set(policy.promotedChannels).size !== policy.promotedChannels.length))
    || (policy.maintenance && policy.channels.some(id => id !== 'guest'))) throw new Error('Invalid login policy')
  return policy
}

export function orderedMethods(policy: LoginPolicy, sms: boolean, password: boolean, providers: Record<SocialProvider, boolean>) {
  const available = { ...providers, sms, password, guest: false, account: true, email: true }
  const methods = policy.channels.filter((id): id is SignInChannel => id !== 'guest' && available[id])
  const first = policy.preferred
  return first === 'auto' || !methods.includes(first) ? methods : [first, ...methods.filter(id => id !== first)]
}
