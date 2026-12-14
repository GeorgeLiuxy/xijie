import {
  createCipheriv, createDecipheriv, createHmac, randomBytes, randomInt, randomUUID, scrypt, timingSafeEqual,
} from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { newAccountPasswordError } from './account-password-policy.js'
import { PasswordError } from './password-provider.js'
import { parseAccountIdentifier } from './account-identifier.js'
import { accountEmailSender, type EmailSender, type MailLocale, type MailPurpose } from './account-mail.js'
export { accountEmailSender, type EmailSender, type MailLocale } from './account-mail.js'

export const ACCOUNT_ISSUER = 'urn:elynear:account'
type Method = 'account' | 'email'
type Binding = { accountId: string; identifier: string; browserHash: string }
type EmailLogin = {identifier:string; browserHash:string; intent:string}
type Consume = (db:PoolClient)=>Promise<void>
type Identifier = { identifier: string; method: Method }
type Input = { identifier: string; password: string; browserHash: string }
type Principal = Identifier & { subject: string }
type Commit = (db: PoolClient, accountId: string) => Promise<void>
type Verified = Principal & { accountId: string; commit: Commit }
type Row = {
  account_id: string; subject: string; method: Method
  password_hash: Buffer; password_salt: Buffer; recovery_hash: Buffer; version: number; has_password: boolean
}

const invalid = () => new PasswordError(400, 'INVALID_ARGUMENT')
const unauthorized = () => new PasswordError(401, 'AUTH_INVALID_CREDENTIALS')
const incorrectCode = () => new PasswordError(400, 'AUTH_INVALID_CODE')
const unavailable = () => new PasswordError(503, 'AUTH_PROVIDER_UNAVAILABLE')
const limited = (seconds: number) => new PasswordError(429, 'AUTH_RATE_LIMITED', seconds)
const challengeLifetime = 600

export function accountIdentifier(input: unknown): Identifier {
  const parsed = parseAccountIdentifier(input)
  if (!parsed) throw invalid()
  return parsed
}

export function accountConfig(env: NodeJS.ProcessEnv = process.env) {
  const secret = env.XIJIE_ACCOUNT_SECRET
  const sender = accountEmailSender(env)
  if ((sender && !secret) || (secret !== undefined && (!/^[a-f0-9]{64}$/.test(secret) ||
    Object.entries(env).some(([name,value]) => name !== 'XIJIE_ACCOUNT_SECRET' && value?.toLowerCase() === secret)))) {
    throw Error('The account key must be a dedicated 32-byte secret')
  }
  const ready=env.XIJIE_ACCOUNT_PASSWORDLESS_EMAIL_ENABLED ?? 'false'
  if (!['false','true'].includes(ready) || ready==='true' && !sender) throw Error('Invalid passwordless email gateway readiness')
  return {secret, sender, passwordlessEmail:ready==='true'}
}

// Bound native work and memory even for requests using distinct usernames.
// Scrypt v1 uses a random 128-bit salt and 32 MiB per concurrent operation.
let running = 0
async function derive(password: string, salt: Buffer): Promise<Buffer> {
  if (running >= 3) throw limited(2)
  running++
  try {
    return await new Promise<Buffer>((resolve, reject) => {
      scrypt(password, salt, 32, { N: 32768, r: 8, p: 3, maxmem: 48 * 1024 * 1024 },
        (error, value) => error ? reject(error) : resolve(value))
    })
  } finally { running-- }
}

function checkPassword(password: string) {
  const reason = newAccountPasswordError(password)
  if (reason) throw new PasswordError(422, reason)
}

export class AccountCredentials {
  readonly #secret: Buffer
  readonly #keyId: string
  readonly emailEnabled: boolean
  constructor(private readonly pool: Pool, secret: string, private readonly send?: EmailSender) {
    if (!/^[a-f0-9]{64}$/.test(secret)) throw new Error('Invalid account credential key')
    this.#secret = Buffer.from(secret, 'hex')
    this.#keyId = this.mac('key-id').toString('hex')
    this.emailEnabled = !!send
  }

  private mac(...parts: string[]) {
    return createHmac('sha256', this.#secret).update(JSON.stringify(parts)).digest()
  }
  private index(identifier: string) {
    return this.mac('lookup', identifier).toString('hex')
  }
  googleEmailIndex(identifier:string) {
    const parsed = accountIdentifier(identifier)
    if (parsed.method !== 'email') throw invalid()
    return this.index(parsed.identifier)
  }
  private seal(identifier: string, subject: string) {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.mac('identifier-key'), iv)
    cipher.setAAD(Buffer.from(subject))
    return Buffer.concat([iv, cipher.update(identifier, 'utf8'), cipher.final(), cipher.getAuthTag()])
  }
  // A missing key must never allow duplicate registrations after a restore.
  async checkKey(db: Pool | PoolClient = this.pool) {
    const key = (await db.query('SELECT key_id FROM account_credentials LIMIT 1')).rows[0]
    if (key && key.key_id !== this.#keyId) throw unavailable()
  }

  private open(data: Buffer, subject: string) {
    const decipher = createDecipheriv('aes-256-gcm', this.mac('identifier-key'), data.subarray(0, 12))
    decipher.setAAD(Buffer.from(subject))
    decipher.setAuthTag(data.subarray(-16))
    return Buffer.concat([decipher.update(data.subarray(12, -16)), decipher.final()]).toString('utf8')
  }

  private async addAlias(db: PoolClient, accountId: string, subject: string, identity: Identifier) {
    const result = await db.query(
      `INSERT INTO account_login_aliases(identifier_hash, account_id, method, identifier_cipher)
       VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
      [this.index(identity.identifier), accountId, identity.method, this.seal(identity.identifier, subject)],
    )
    if (!result.rowCount) throw new PasswordError(409, 'AUTH_IDENTIFIER_TAKEN')
  }

  async lookup(accountId: string, db: Pool | PoolClient = this.pool): Promise<(Principal & {email?:string; hasPassword?:false}) | null> {
    const row = (await db.query<{subject:string; method:Method; primary_cipher:Buffer; email_cipher:Buffer|null; has_password:boolean}>(
      `SELECT c.subject, c.method, p.identifier_cipher AS primary_cipher, e.identifier_cipher AS email_cipher,
              c.has_password
       FROM account_credentials c
       JOIN account_login_aliases p ON p.account_id=c.account_id AND p.method=c.method
       LEFT JOIN account_login_aliases e ON e.account_id=c.account_id AND c.method='account' AND e.method='email'
       WHERE c.account_id=$1`, [accountId],
    )).rows[0]
    if (!row) return null
    return {
      identifier: this.open(row.primary_cipher, row.subject), method: row.method, subject: row.subject,
      ...(!row.has_password ? {hasPassword:false as const} : {}),
      ...(row.email_cipher ? {email:this.open(row.email_cipher,row.subject)} : {}),
    }
  }

  private async find(identifier: string, includeUnavailable=false) {
    return (await this.pool.query<Row & {usable:boolean}>(
      `SELECT c.account_id, c.subject, c.password_hash, c.password_salt, c.recovery_hash, c.version, c.has_password, l.method,
              (i.status='active' AND a.status='active') IS TRUE AS usable
       FROM account_login_aliases l JOIN account_credentials c ON c.account_id=l.account_id
       JOIN accounts a ON a.id=c.account_id
       LEFT JOIN auth_identities i ON i.account_id=c.account_id AND i.issuer=$2 AND i.subject=c.subject::text
       WHERE l.identifier_hash=$1 AND ($3 OR (i.status='active' AND a.status='active'))`,
      [this.index(identifier), ACCOUNT_ISSUER, includeUnavailable],
    )).rows[0]
  }

  // Each spend commits independently. A rejected attempt, failed registration
  // or aborted session transaction cannot roll back its abuse controls.
  private async spend(scope: string[], limit: number, seconds: number) {
    const result = await this.pool.query(
      `INSERT INTO account_rate_limits AS r (scope_hash,hits,resets_at)
       VALUES ($1,1,clock_timestamp()+$2*interval '1 second')
       ON CONFLICT (scope_hash) DO UPDATE SET
         hits=CASE WHEN r.resets_at<=clock_timestamp() THEN 1 ELSE r.hits+1 END,
         resets_at=CASE WHEN r.resets_at<=clock_timestamp() THEN EXCLUDED.resets_at ELSE r.resets_at END
       WHERE r.hits<$3 OR r.resets_at<=clock_timestamp()`,
      [this.mac('limit', ...scope).toString('hex'), seconds, limit],
    )
    if (!result.rowCount) throw limited(seconds)
  }
  private async rate(action: 'login' | 'register' | 'recover' | 'mail', identifier: string, browser: string) {
    if (!browser || typeof browser !== 'string') throw invalid()
    await this.spend([action, 'browser', browser], action === 'login' ? 40 : 12, 600)
    await this.spend([action, 'identifier', identifier], action === 'mail' ? 5 : 12, 600)
    if (action === 'mail') await this.spend(['mail-interval', identifier], 1, 60)
    await this.spend([action, 'service'], action === 'login' ? 240 : 60, 60)
  }
  async sweep() {
    await this.pool.query(`DELETE FROM account_rate_limits WHERE scope_hash IN
      (SELECT scope_hash FROM account_rate_limits WHERE resets_at<clock_timestamp() LIMIT 500)
      AND resets_at<clock_timestamp()`)
    await this.pool.query(`DELETE FROM account_email_challenges WHERE expires_at<clock_timestamp()`)
  }

  private mailScope(identifier: string, purpose: MailPurpose, browser: string, owner?: Row) {
    return this.mac('challenge', identifier, purpose, browser, purpose === 'bind' ? owner!.account_id : '').toString('hex')
  }
  private mailProof(id: string, code: string, row?: Row) {
    return this.mac('otp', id, code, row?.subject ?? '', String(row?.version ?? 0))
  }
  async sendCode(input: {identifier: string; purpose: 'register'|'recover'|'login'; browserHash: string; locale?: MailLocale}) {
    if (!this.send) throw unavailable()
    const { identifier, method } = accountIdentifier(input.identifier)
    const { purpose, browserHash } = input
    if (method !== 'email' || !['register','recover','login'].includes(purpose)) throw invalid()
    // Identical delivery flow regardless of account existence. An email sent
    // before a password change cannot be used against the newer credential.
    const row = purpose === 'register' ? undefined : await this.find(identifier,purpose === 'login')
    return this.deliver(identifier, purpose, browserHash, row, input.locale)
  }

  private async deliver(identifier: string, purpose: MailPurpose, browserHash: string, row?: Row, locale?: MailLocale) {
    if (!this.send) throw unavailable()
    await this.rate('mail', identifier, browserHash)
    const id = randomUUID()
    const code = randomInt(1000000).toString().padStart(6, '0')
    await this.pool.query(
      `INSERT INTO account_email_challenges(scope_hash,id,code_hash,expires_at)
       VALUES ($1,$2,$3,clock_timestamp()+$4*interval '1 second')
       ON CONFLICT (scope_hash) DO UPDATE SET id=$2,code_hash=$3,
         expires_at=EXCLUDED.expires_at,attempts=0,delivered=false`,
      [this.mailScope(identifier, purpose, browserHash, row), id, this.mailProof(id, code, row), challengeLifetime],
    )
    try { await this.send({ to: identifier, purpose, code, expiresIn: challengeLifetime, challengeId: id, locale }) }
    catch {
      await this.pool.query('DELETE FROM account_email_challenges WHERE id=$1', [id])
      throw unavailable()
    }
    if (!(await this.pool.query('UPDATE account_email_challenges SET delivered=true WHERE id=$1', [id])).rowCount) throw unavailable()
  }

  private async checkMail(input: {identifier:string; browserHash:string; code?:string}, purpose: MailPurpose, row?: Row) {
    if (!this.send) throw unavailable()
    if (typeof input.code !== 'string' || !/^\d{6}$/.test(input.code)) throw incorrectCode()
    const challenge = (await this.pool.query<{id:string; code_hash:Buffer}>(
      `UPDATE account_email_challenges SET attempts=attempts+1
       WHERE scope_hash=$1 AND delivered AND attempts<5 AND expires_at>clock_timestamp()
       RETURNING id,code_hash`,
      [this.mailScope(input.identifier, purpose, input.browserHash, row)],
    )).rows[0]
    if (!challenge || !timingSafeEqual(challenge.code_hash, this.mailProof(challenge.id, input.code, row))) throw incorrectCode()
    return async (db: PoolClient) => {
      const consumed = await db.query('DELETE FROM account_email_challenges WHERE id=$1 AND expires_at>clock_timestamp()', [challenge.id])
      if (!consumed.rowCount) throw incorrectCode()
    }
  }

  private async fresh(subject: string, password?: string) {
    const salt = randomBytes(16)
    // Keep the fixed-size field readable by older servers. A passwordless
    // credential has no issued password or derived verifier.
    const verifier = password === undefined ? randomBytes(32) : await derive(password, salt)
    const code = randomBytes(16).toString('hex').toUpperCase()
    const recovery = this.mac('recovery', subject, code)
    return { salt, verifier, recovery, recoveryCode: code.match(/.{4}/g)!.join('-') }
  }

  async prepareRegistration(input: Input & { code?: string }): Promise<Principal & { recoveryCode: string; commit: Commit }> {
    const { identifier, method } = accountIdentifier(input.identifier)
    checkPassword(input.password)
    await this.rate('register', identifier, input.browserHash)
    const consume = method === 'email' ? await this.checkMail({ ...input, identifier }, 'register') : undefined
    return this.newCredential({identifier, method}, consume, input.password)
  }

  private async newCredential(identity: Identifier, consume?: (db: PoolClient)=>Promise<void>, password?: string) {
    const {identifier, method} = identity
    const subject = randomUUID()
    const { salt, verifier, recovery, recoveryCode } = await this.fresh(subject, password)
    const commit: Commit = async (db, accountId) => {
      // The caller already owns the account lock and the identity mapping.
      // Guard the very first insert against two deployments using different keys.
      await db.query('SELECT pg_advisory_xact_lock(6427341)')
      await this.checkKey(db)
      await consume?.(db)
      const inserted = await db.query(
        `INSERT INTO account_credentials(account_id,subject,method,key_id,password_salt,password_hash,recovery_hash,has_password)
         SELECT $1::uuid,$2::uuid,$3,$4,$5,$6,$7,$9 FROM auth_identities
         WHERE account_id=$1 AND issuer=$8 AND subject=$2::uuid::text AND status='active'
         ON CONFLICT DO NOTHING`,
        [accountId, subject, method, this.#keyId, salt, verifier, recovery, ACCOUNT_ISSUER, password !== undefined],
      )
      if (!inserted.rowCount) throw new PasswordError(409, 'AUTH_IDENTIFIER_TAKEN')
      await this.addAlias(db, accountId, subject, {identifier, method})
    }
    return { subject, identifier, method, recoveryCode, commit }
  }

  private async authenticate(input: Input) {
    const { identifier, method } = accountIdentifier(input.identifier)
    await this.rate('login', identifier, input.browserHash)
    // Node replaces lone surrogates with U+FFFD when deriving UTF-8 bytes. Do
    // not accept a malformed alternate spelling of a real password.
    if (typeof input.password !== 'string' || input.password.length > 256 || /\p{Cs}/u.test(input.password)) throw unauthorized()
    const row = await this.find(identifier)
    const candidate = await derive(input.password, row?.password_salt ?? randomBytes(16))
    if (!row?.has_password || !timingSafeEqual(row.password_hash, candidate)) throw unauthorized()
    return { row, identifier, method }
  }

  private async bindingOwner(input: Binding) {
    if (!this.send) throw unavailable()
    const email = accountIdentifier(input.identifier)
    if (email.method !== 'email') throw invalid()
    const local = await this.lookup(input.accountId)
    if (!local) throw unauthorized()
    if (local.method !== 'account' || local.email) throw new PasswordError(409, 'AUTH_IDENTIFIER_TAKEN')
    return { local, email }
  }

  async sendBindingCode(input: Binding & {locale?: MailLocale}) {
    const { local, email } = await this.bindingOwner(input)
    const row = await this.find(local.identifier)
    if (!row || row.account_id !== input.accountId || row.subject !== local.subject) throw unauthorized()
    await this.spend(['bind-mail', row.subject], 5, 600)
    // Do not reveal the recipient's registration status before proof of ownership.
    await this.deliver(email.identifier, 'bind', input.browserHash, row, input.locale)
  }

  async prepareBinding(input: Binding & {currentPassword: string; code: string}): Promise<{commit: Commit}> {
    const { local, email } = await this.bindingOwner(input)
    const { row } = await this.authenticate({
      identifier: local.identifier, password: input.currentPassword, browserHash: input.browserHash,
    })
    if (row.account_id !== input.accountId || row.subject !== local.subject) throw unauthorized()
    const consume = await this.checkMail({
      identifier: email.identifier, code: input.code, browserHash: input.browserHash,
    }, 'bind', row)
    // Called under the caller's locked session. Adding a second login identifier
    // invalidates outstanding credential proofs, not the password or recovery code.
    const commit: Commit = async (db, accountId) => {
      if (accountId !== row.account_id) throw unauthorized()
      const result = await db.query(
        `UPDATE account_credentials SET version=version+1,updated_at=clock_timestamp()
         WHERE account_id=$1 AND subject=$2 AND version=$3 AND method='account'`,
        [accountId, row.subject, row.version],
      )
      if (!result.rowCount) throw new PasswordError(409, 'CONFLICT')
      await consume(db)
      await this.addAlias(db, accountId, row.subject, email)
    }
    return { commit }
  }

  private choiceScope(input:EmailLogin) {
    return this.mac('email-choice', input.browserHash, input.identifier, input.intent).toString('hex')
  }

  async emailLogin(input:EmailLogin & {code:string}) {
    const {identifier,browserHash} = input
    const row = await this.find(identifier,true)
    const consume = await this.checkMail(input, 'login', row)
    if (row?.usable) {
      return {
        kind:'login' as const, subject:row.subject,
        commit:async(db:PoolClient,accountId:string)=>{
          await this.checkVersion(db,accountId,row)
          await consume(db)
        },
        denied:async(db:PoolClient)=>{
          // The account can become restricted between checking the email code
          // and the session store's final, locked eligibility check.
          const owner=await db.query(
            `SELECT 1 FROM account_login_aliases l JOIN accounts a ON a.id=l.account_id
             WHERE l.identifier_hash=$1 AND l.account_id=$2 AND
               (a.status<>'active' OR NOT EXISTS(SELECT 1 FROM auth_identities i
                  WHERE i.account_id=a.id AND i.issuer=$3 AND i.subject=$4 AND i.status='active'))`,
            [this.index(identifier),row.account_id,ACCOUNT_ISSUER,row.subject])
          if (!owner.rowCount) return
          await consume(db)
          return {status:'unavailable' as const}
        },
      }
    }
    return {kind:'resolve' as const,commit:async(db:PoolClient)=>{
      await consume(db)
      const emailIndex=this.index(identifier)
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,49))',[emailIndex])
      if (row || (await db.query('SELECT 1 FROM account_login_aliases WHERE identifier_hash=$1',[emailIndex])).rowCount)
        return {status:'unavailable' as const}
      // Offer the owning sign-in method only after proof of the mailbox was consumed.
      const google=await db.query(`SELECT 1 FROM account_google_emails g JOIN auth_identities i ON i.id=g.identity_id
        JOIN accounts a ON a.id=i.account_id WHERE g.identifier_hash=$1 AND i.status='active' AND a.status='active'`,[emailIndex])
      if (google.rowCount) return {status:'google_sign_in' as const}
      const ticket = randomBytes(32).toString('base64url')
      await db.query(
        `INSERT INTO account_email_challenges(scope_hash,id,code_hash,delivered,expires_at)
         VALUES($1,$2,$3,true,clock_timestamp()+interval '5 minutes')
         ON CONFLICT (scope_hash) DO UPDATE SET id=EXCLUDED.id,code_hash=EXCLUDED.code_hash,
           delivered=true,attempts=0,expires_at=EXCLUDED.expires_at`,
        [this.choiceScope({identifier,browserHash,intent:input.intent}),randomUUID(),this.mac('ticket',ticket)])
      return {status:'choice' as const,ticket}
    }}
  }

  private async checkChoice(input:EmailLogin & {ticket:string}):Promise<Consume> {
    if (!/^[\w-]{43}$/.test(input.ticket)) throw incorrectCode()
    const params=[this.choiceScope(input),this.mac('ticket',input.ticket)]
    const where='WHERE scope_hash=$1 AND code_hash=$2 AND expires_at>clock_timestamp()'
    if (!(await this.pool.query('SELECT 1 FROM account_email_challenges '+where,params)).rowCount) throw incorrectCode()
    return async db=>{
      if (!(await db.query('DELETE FROM account_email_challenges '+where,params)).rowCount) throw incorrectCode()
    }
  }

  async createFromEmail(input:EmailLogin & {ticket:string}) {
    const consume = await this.checkChoice(input)
    await this.rate('register',input.identifier,input.browserHash)
    return this.newCredential({identifier:input.identifier,method:'email'},consume)
  }

  async linkFromEmail(input:EmailLogin & {ticket:string; accountIdentifier:string; password:string}) {
    const consume = await this.checkChoice(input)
    const owner = accountIdentifier(input.accountIdentifier)
    if (owner.method !== 'account') throw invalid()
    const verified = await this.verify({...input,identifier:owner.identifier})
    return {subject:verified.subject,commit:async(db:PoolClient,accountId:string)=>{
      await verified.commit(db,accountId)
      await consume(db)
      await this.addAlias(db,accountId,verified.subject,{identifier:input.identifier,method:'email'})
      await db.query('UPDATE account_credentials SET version=version+1,updated_at=clock_timestamp() WHERE account_id=$1',[accountId])
    }}
  }

  private async emailStepOwner(accountId:string) {
    const owner = await this.lookup(accountId)
    if (owner?.method !== 'email' || owner.hasPassword !== false) throw unauthorized()
    const row = await this.find(owner.identifier)
    if (!row || row.account_id!==accountId || row.has_password) throw unauthorized()
    return {identifier:owner.identifier,row}
  }
  async emailStepCode(accountId:string,sessionScope:string,purpose:'reauthenticate'|'set-password',locale?:MailLocale) {
    const {identifier,row}=await this.emailStepOwner(accountId)
    return this.deliver(identifier,purpose,sessionScope,row,locale)
  }
  async emailStep(accountId:string,sessionScope:string,code:string,password?:string) {
    const {identifier,row}=await this.emailStepOwner(accountId)
    const consume=await this.checkMail({identifier,browserHash:sessionScope,code},password===undefined?'reauthenticate':'set-password',row)
    if (password!==undefined) {
      checkPassword(password)
      return this.rotate(row,identifier,password,consume)
    }
    return {commit:async(db:PoolClient,liveAccount:string)=>{
      await this.checkVersion(db,liveAccount,row)
      await consume(db)
    }}
  }

  private async checkVersion(db:PoolClient,accountId:string,row:Row) {
    if (accountId !== row.account_id) throw unauthorized()
    const result = await db.query(
      'SELECT 1 FROM account_credentials WHERE account_id=$1 AND subject=$2 AND version=$3 FOR SHARE',
      [accountId,row.subject,row.version])
    if (!result.rowCount) throw unauthorized()
  }

  async verify(input: Input): Promise<Verified> {
    const { row, identifier, method } = await this.authenticate(input)
    const commit: Commit = (db, accountId) => this.checkVersion(db,accountId,row)
    return { identifier, method, subject: row.subject, accountId: row.account_id, commit }
  }

  private async rotate(row: Row, identifier: string, password: string, consume?: (db: PoolClient) => Promise<void>) {
    const { salt, verifier, recovery, recoveryCode } = await this.fresh(row.subject, password)
    const commit: Commit = async (db, accountId) => {
      if (accountId !== row.account_id) throw unauthorized()
      await consume?.(db)
      const changed = await db.query(
        `UPDATE account_credentials SET password_salt=$4,password_hash=$5,recovery_hash=$6,has_password=true,version=version+1,
            updated_at=clock_timestamp()
         WHERE account_id=$1 AND subject=$2 AND version=$3`,
        [accountId, row.subject, row.version, salt, verifier, recovery],
      )
      if (!changed.rowCount) throw unauthorized()
    }
    return { identifier, subject: row.subject, method: row.method, accountId: row.account_id, recoveryCode, commit }
  }

  async prepareChange(input: Input & {currentPassword: string}) {
    checkPassword(input.password)
    const { row, identifier } = await this.authenticate({ ...input, password: input.currentPassword })
    return this.rotate(row, identifier, input.password)
  }

  async prepareRecovery(input: Input & {code: string}) {
    const { identifier, method } = accountIdentifier(input.identifier)
    checkPassword(input.password)
    if (typeof input.code !== 'string' || input.code.length > 128) throw incorrectCode()
    await this.rate('recover', identifier, input.browserHash)
    const row = await this.find(identifier)
    const code = input.code.replace(/[\s-]/g, '').toUpperCase()
    if (method === 'email' && /^\d{6}$/.test(code)) {
      const consume = await this.checkMail({ ...input, identifier, code }, 'recover', row)
      if (!row) throw incorrectCode()
      return this.rotate(row, identifier, input.password, consume)
    }
    if (!row || !/^[A-F0-9]{32}$/.test(code) ||
        !timingSafeEqual(row.recovery_hash, this.mac('recovery', row.subject, code))) throw incorrectCode()
    return this.rotate(row, identifier, input.password)
  }
}
