import { AsyncLocalStorage } from 'node:async_hooks'
import { timingSafeEqual } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import type { IdentityConfig } from './config.js'
import type { PasswordAuth } from './password.js'

const platforms = ['android', 'ios', 'web'] as const
const legacy = ['sms', 'password', 'google', 'apple', 'wechat', 'guest'] as const
const methods = ['account', 'email', ...legacy] as const
type Platform = typeof platforms[number]
type Method = typeof methods[number]
const marketPriorities = {
  // Keep the existing Elynear ID within reach when a returning user changes phones.
  // The public view still intersects these preferences with the published and available channels.
  global: { android: ['google','email','apple','account'], ios: ['apple','email','google','account'], web: ['email','google','apple'] },
  mainland: { android: ['sms','wechat','account'], ios: ['sms','wechat','apple','account'], web: ['sms','wechat'] },
} satisfies Record<string, Record<Platform, Method[]>>
type Market = keyof typeof marketPriorities
type Availability = Record<Method | 'reset', Platform[]>
type Channel = { id: Method; enabled: boolean; platforms: Platform[] }
type Policy = {
  channels: Channel[]
  registration: 'open' | 'invite' | 'closed'
  preferred: 'auto' | 'market' | Exclude<Method, 'guest'>
  maintenance: boolean
  resetEnabled: boolean
}
type Version = { revision: number; policy: Policy | null }
type Reader = Pick<PoolClient, 'query'>
const context = new AsyncLocalStorage<Platform>()
export function currentLoginPlatform(): Platform { return context.getStore() ?? 'web' }
export function loginPlatformScope(platform: string | undefined, next: () => void) {
  context.run(platform === 'android' || platform === 'ios' ? platform : 'web', next)
}
export class LoginPolicyError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message) }
}
function check(value: unknown, message = '请检查登录策略的格式。', status = 400): asserts value {
  if (!value) throw new LoginPolicyError(status, 'INVALID_LOGIN_POLICY', message)
}
function exact(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  check(value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)))
}
function parsePolicy(input: unknown, historical = false): Policy {
  exact(input, ['channels', 'registration', 'preferred', 'maintenance', 'resetEnabled'])
  const { channels, registration, preferred, maintenance, resetEnabled } = input
  check(Array.isArray(channels) && (channels.length === methods.length || historical && channels.length === legacy.length))
  const unique = new Set<string>()
  for (const channel of channels) {
    exact(channel, ['id', 'enabled', 'platforms'])
    const { id, enabled, platforms: targets } = channel
    check(typeof id === 'string' && methods.some(method => method === id) && !unique.has(id))
    unique.add(id)
    check(typeof enabled === 'boolean' && Array.isArray(targets) && targets.length <= platforms.length
      && targets.every(platform => platforms.includes(platform)) && new Set(targets).size === targets.length)
    check(!enabled || targets.length > 0, '启用的渠道至少要选择一个平台。')
  }
  check(typeof maintenance === 'boolean' && typeof resetEnabled === 'boolean')
  check(registration === 'open' || registration === 'invite' || registration === 'closed')
  check(preferred === 'auto' || preferred === 'market' || (preferred !== 'guest' && channels.some(c => c.enabled && c.id === preferred)), '默认登录方式必须已开启。')
  if (channels.length === legacy.length) {
    check(legacy.every(id => unique.has(id)))
    // Never make a new credential type live by reading an old published version.
    return { ...input as Policy, channels: [
      { id:'account', enabled:false, platforms:[] }, { id:'email', enabled:false, platforms:[] }, ...channels,
    ] }
  }
  return input as Policy
}
function initial(available: Availability): Policy {
  return {
    channels: methods.map(id => ({ id, enabled: !!available[id].length, platforms: available[id] })),
    maintenance: false, registration: 'open', preferred: 'market', resetEnabled: !!available.reset.length,
  }
}
function enabled(policy: Policy, platform: Platform, available: Availability) {
  return policy.channels.filter(c => c.enabled && c.platforms.includes(platform) && available[c.id].includes(platform)).map(c => c.id)
}
function publicPolicy(revision: number, policy: Policy, available: Availability, platform: Platform, market?: Market) {
  let channels = enabled(policy, platform, available).filter(id => !policy.maintenance || id === 'guest')
  let promotedChannels: Method[] | undefined
  if (policy.preferred === 'market' && market) {
    const priorities: Method[] = marketPriorities[market][platform]
    promotedChannels = priorities.filter(id => channels.includes(id))
    channels = [...promotedChannels, ...channels.filter(id => !priorities.includes(id))]
  }
  const preferred = policy.preferred !== 'auto' && policy.preferred !== 'market' && channels.includes(policy.preferred) ? policy.preferred : 'auto'
  const resetEnabled = policy.resetEnabled && channels.includes('password') && available.reset.includes(platform)
  return { revision, channels, registration: policy.registration, maintenance: policy.maintenance, preferred, resetEnabled,
    ...(promotedChannels ? { promotedChannels } : {}) }
}

export class LoginPolicyStore {
  constructor(private pool: Pool, private config: IdentityConfig, private passwords: Pick<PasswordAuth, 'capabilities'>,
    private token = process.env.XIJIE_LOGIN_POLICY_TOKEN,
    private accounts:{account:boolean;email:boolean;passwordlessEmail?:boolean} = { account: false, email: false }) {
    if (token !== undefined && !/^[a-f0-9]{64}$/.test(token)) throw Error('Invalid XIJIE_LOGIN_POLICY_TOKEN')
    if (token && Object.entries(process.env).some(([key,value]) =>
      key.endsWith('_SERVICE_TOKEN') && value?.toLowerCase() === token)) throw Error('Login policy credential must be independent')
  }
  get passwordlessEmail() { return this.accounts.email && this.accounts.passwordlessEmail === true }
  authorize(header?: string) {
    const supplied = /^Bearer ([a-f0-9]{64})$/.exec(header ?? '')?.[1]
    if (!this.token || !supplied || !timingSafeEqual(Buffer.from(supplied), Buffer.from(this.token))) {
      throw new LoginPolicyError(404, 'NOT_FOUND', 'Not found.')
    }
  }
  private async availability(snapshot?: Awaited<ReturnType<PasswordAuth['capabilities']>>): Promise<Availability> {
    const { phone, targets } = snapshot ?? await this.passwords.capabilities()
    const all = [...platforms]
    const social = (id: 'apple' | 'google' | 'wechat'): Platform[] => {
      if (!this.config.socialProviders[id] || !targets.includes(id)) return []
      return this.config.nativeHandoffEnabled ? all : ['web']
    }
    return {
      account: this.accounts.account ? all : [], email: this.accounts.email ? all : [],
      guest: all, sms: phone.smsEnabled ? all : [], password: phone.enabled ? all : [],
      reset: phone.resetEnabled ? all : [], apple: social('apple'), google: social('google'), wechat: social('wechat'),
    }
  }
  private async version(db: Reader, lock: '' | ' FOR SHARE' | ' FOR UPDATE' = ''): Promise<Version> {
    const head = (await db.query('SELECT revision FROM login_policy_head WHERE singleton' + lock)).rows[0]
    if (!head) throw Error('Login policy head unavailable')
    if (head.revision === null) return { revision: 0, policy: null }
    const policy = await this.at(db, head.revision)
    return { revision: head.revision, policy }
  }
  private async at(db: Reader, revision: number) {
    const row = (await db.query('SELECT policy FROM login_policy_versions WHERE revision=$1', [revision])).rows[0]
    check(row, '没有找到指定的登录策略版本。', 404)
    return parsePolicy(row.policy, true)
  }
  async current(db: PoolClient) { return (await this.version(db, ' FOR SHARE')).policy }

  async phone() {
    const [{revision, policy}, snapshot] = await Promise.all([this.version(this.pool), this.passwords.capabilities()])
    if (!policy) return snapshot.phone
    const view = publicPolicy(revision, policy, await this.availability(snapshot), currentLoginPlatform())
    return { ...snapshot.phone, enabled: view.channels.includes('password'), smsEnabled: view.channels.includes('sms'), resetEnabled: view.resetEnabled }
  }

  // Legacy installations retain their existing authorization flow until an owner publishes.
  async forClient(includeAccounts = true, market?: Market) {
    const { revision, policy } = await this.version(this.pool)
    if (!policy && !market && (!includeAccounts || !(this.accounts.account || this.accounts.email))) return null
    const platform = currentLoginPlatform()
    const available = await this.availability().catch(error => {
      // A provider outage must not take the independent password entry down with it.
      // Never invent availability for external methods or staff publication checks.
      const local: Availability = { account:this.accounts.account?[...platforms]:[],
        email:this.accounts.email?[...platforms]:[], guest:[...platforms], sms:[],password:[],
        apple:[],google:[],wechat:[],reset:[] }
      if (!includeAccounts || !enabled(policy ?? initial(local),platform,local).some(id=>id==='account'||id==='email')) throw error
      return local
    })
    if (!includeAccounts) { available.account = []; available.email = [] }
    const view=publicPolicy(revision, policy ?? initial(available), available, platform, market)
    return {...view,...(this.passwordlessEmail && view.channels.includes('email') ? {passwordlessEmail:true} : {})}
  }

  // Local credentials never depend on a live request to an external provider.
  async allowAccount(method: 'account' | 'email', register: boolean) {
    const { policy } = await this.version(this.pool)
    if (!this.accounts[method] || (policy && (policy.maintenance || !policy.channels.some(c =>
      c.id === method && c.enabled && c.platforms.includes(currentLoginPlatform()))))) {
      throw new LoginPolicyError(503, 'AUTH_PROVIDER_UNAVAILABLE', 'This sign-in method is unavailable.')
    }
    if (register && policy?.registration === 'closed') {
      throw new LoginPolicyError(403, 'REGISTRATION_CLOSED', 'Registration is closed.')
    }
    return policy?.registration ?? 'open'
  }
  async allow(method: unknown, purpose: unknown, native = false) {
    // Reauthentication has a separate, session-bound proof. It cannot establish a new session.
    if (purpose === 'reauthenticate') return
    const policy = await this.forClient()
    if (!policy) return
    const denied = native && currentLoginPlatform() === 'web' || !native && ['google','apple','wechat'].includes(String(method)) && currentLoginPlatform() !== 'web'
    if (denied || (method === 'reset' ? !policy.resetEnabled : method === 'guest' || !policy.channels.some(id => id === method))) {
      throw new LoginPolicyError(503, 'AUTH_PROVIDER_UNAVAILABLE', 'This sign-in method is unavailable.')
    }
  }
  async admin() {
    const [{revision, policy}, availability] = await Promise.all([this.version(this.pool), this.availability()])
    const history = (await this.pool.query(
      'SELECT revision, actor, created_at AS "createdAt" FROM login_policy_versions WHERE revision <= $1 ORDER BY revision DESC LIMIT 20', [revision],
    )).rows
    return {revision, policy: policy ?? initial(availability), availability, marketPriorities, referralsEnabled: this.config.referrals.enabled,
      passwordlessEmail:this.passwordlessEmail, history}
  }

  private async validate(db: PoolClient, before: Policy, next: Policy, available: Availability) {
    check(next.registration !== 'invite' || this.config.referrals.enabled, '请先配置并启用邀请服务。')
    check(!next.resetEnabled || (available.reset.length && next.channels.some(c => c.id === 'password' && c.enabled)), '请先开启支持找回的密码登录。')
    for (const c of next.channels) {
      check(!c.enabled || c.platforms.every(p => available[c.id].includes(p)), '所选渠道尚未在对应平台配置完成。')
    }
    for (const platform of platforms) {
      const was = enabled(before, platform, available).filter(id => id !== 'guest')
      const now = enabled(next, platform, available)
      check(now.length && (!next.maintenance || now.includes('guest')), '请为每个平台保留入口，维护期间需开放访客体验。')
      const logins = now.filter(id => id !== 'guest')
      check(!was.length || logins.length, '不能关闭该平台最后一个登录方式。临时停用请开启维护模式。')
      if (!was.some(id => !logins.includes(id))) continue
      // A channel the account never used is not proof that it can sign in another way.
      const result = await db.query(
        "WITH methods AS (SELECT DISTINCT s.account_id, COALESCE(a.account_method, a.social_provider, CASE WHEN a.credential_kind='password' THEN 'password' ELSE 'sms' END) AS method " +
        "FROM app_sessions s JOIN auth_attempts a ON a.id=s.auth_attempt_id JOIN accounts u ON s.account_id=u.id WHERE u.status='active') " +
        'SELECT 1 FROM methods GROUP BY account_id HAVING bool_or(method=ANY($1::text[])) AND NOT bool_or(method=ANY($2::text[])) LIMIT 1',
        [was, logins],
      )
      check(!result.rowCount, '已有账号只使用过待关闭的登录方式。请先为这些用户提供并验证其他登录途径。', 409)
    }
  }

  async publish(input: unknown) {
    const rollback = !!input && typeof input === 'object' && Object.hasOwn(input, 'rollbackRevision')
    exact(input, ['expectedRevision', 'actor', rollback ? 'rollbackRevision' : 'policy'])
    const { expectedRevision, actor, rollbackRevision } = input
    check(typeof actor === 'string' && /^[a-z0-9][a-z0-9._-]{2,39}$/.test(actor))
    check(Number.isSafeInteger(expectedRevision) && Number(expectedRevision) >= 0)
    if (rollback) check(Number.isSafeInteger(rollbackRevision) && Number(rollbackRevision) >= 0 && Number(rollbackRevision) < Number(expectedRevision))
    const available = await this.availability()
    const db = await this.pool.connect()
    try {
      await db.query('BEGIN')
      const { revision, policy } = await this.version(db, ' FOR UPDATE')
      if (revision !== expectedRevision) throw new LoginPolicyError(409, 'VERSION_CONFLICT', '登录策略已更新，请刷新后重新确认。')
      const before = policy ?? initial(available)
      const next = rollback ? await this.at(db, Number(rollbackRevision)) : parsePolicy(input.policy)
      await this.validate(db, before, next, available)
      if (!policy) await db.query("INSERT INTO login_policy_versions(revision, policy, actor) VALUES(0, $1, 'system')", [before])
      await db.query('INSERT INTO login_policy_versions(revision,policy,actor,restored_from) VALUES($1,$2,$3,$4)',
        [revision + 1, next, actor, rollback ? rollbackRevision : null])
      await db.query('UPDATE login_policy_head SET revision=$1 WHERE singleton', [revision + 1])
      await db.query('COMMIT')
    } catch (error) {
      await db.query('ROLLBACK')
      throw error
    } finally { db.release() }
    return this.admin()
  }
}
