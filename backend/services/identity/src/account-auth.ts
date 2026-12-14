import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { ACCOUNT_ISSUER, accountIdentifier, AccountCredentials } from './account-credentials.js'
import { currentLoginPlatform, type LoginPolicyStore } from './login-policy.js'
import { PasswordError } from './password-provider.js'
import { IdentityStore, StoreError } from './store.js'

const hash = (s:string) => createHash('sha256').update(s).digest('hex')
const nonce = () => randomBytes(32).toString('base64url')
const invalid = () => new PasswordError(400, 'INVALID_ARGUMENT')
const conflict = () => new PasswordError(409, 'CONFLICT')
type Context = {
  browserHash:string; sessionHash:string|null; expected?:string; key:string; requestId:string
  locale?:'en'|'zh-CN'
}
type Result = {
  status:'verified'|'reset'|'sent'|'reauthenticated'|'bound'|'choice'|'unavailable'|'google_sign_in'
  ticket?:string
  session?:string
  recoveryCode?:string
  assignedIdentifier?:string
}
type Save = (client:PoolClient|Pool, accountId:string|null, result:Result) => Promise<Result>
const fields = {
  register:['identifier','password','acceptedTerms','code'],
  login:['identifier','password','acceptedTerms','purpose'],
  recover:['identifier','code','password'],
  change:['currentPassword','password'],
  reauthenticate:['password'],
  'email-code':['identifier','purpose'],
  'email-login':['identifier','code','purpose','acceptedTerms'],
  'email-create':['identifier','ticket','purpose','acceptedTerms'],
  'email-link':['identifier','ticket','accountIdentifier','password','purpose','acceptedTerms'],
  'email-reauth-code':[],
  'email-reauthenticate':['code'],
  'email-set-code':[],
  'email-set-password':['code','password'],
  'bind-code':['identifier'],
  bind:['identifier','code','currentPassword'],
} as const
type Action = keyof typeof fields
type LoginProof = {
  subject:string; commit:(db:PoolClient,id:string)=>Promise<void>; recoveryCode?:string
  denied?:(db:PoolClient)=>Promise<Result|undefined>
}
function publicResult(result:Result) {
  if (result.status==='unavailable') throw new PasswordError(409,'AUTH_EMAIL_SIGNIN_UNAVAILABLE')
  if (result.status==='google_sign_in') throw new PasswordError(409,'AUTH_GOOGLE_SIGN_IN_REQUIRED')
  return result
}
const emailStepActions = new Set(['email-reauth-code','email-reauthenticate','email-set-code','email-set-password'])

export class AccountAuth {
  constructor(private readonly pool:Pool, private readonly store:IdentityStore,
    private readonly credentials:AccountCredentials, private readonly policy:LoginPolicyStore,
    private readonly registrationKey:string, private readonly secret:string) {}

  async authentication(sessionHash:string, expected:string) {
    return this.store.withLockedSession(sessionHash,expected,async (db,session)=>{
      const account = await this.credentials.lookup(session.accountId,db)
      if (!account) return null
      const policy = await this.policy.current(db)
      const canBindEmail = account.method==='account' && !account.email && this.credentials.emailEnabled &&
        (!policy || (!policy.maintenance && policy.channels.some(c=>c.id==='email' && c.enabled && c.platforms.includes(currentLoginPlatform()))))
      const google=await db.query('SELECT 1 FROM auth_identities WHERE account_id=$1 AND linked_google_subject_hash IS NOT NULL AND status=\'active\'',[session.accountId])
      return {
        account:{identifier:account.identifier,email:account.email,canBindEmail,googleLinked:!!google.rowCount,...(account.hasPassword===false ? {hasPassword:false} : {})},
        password:{canManage:false,phoneBound:false,maskedPhone:null},
        reauthenticationMethods:{account:account.hasPassword!==false,sms:false,social:[],
          ...(account.hasPassword===false && this.credentials.emailEnabled ? {email:true} : {})},
      }
    })
  }

  async run(action:string, body:unknown, ctx:Context):Promise<Result> {
    if (!Object.hasOwn(fields,action) || !body || Array.isArray(body) || typeof body !== 'object') throw invalid()
    const input = body as Record<string,string>
    if ((['email-login','email-create','email-link'].includes(action) || action==='email-code' && input.purpose==='login')
      && !this.policy.passwordlessEmail) throw new PasswordError(503,'AUTH_PROVIDER_UNAVAILABLE')
    const keys:readonly string[] = fields[action as Action]
    if (Object.keys(input).some(k=>!keys.includes(k)) || keys.some(k=>
      !(action==='register' && (k==='code' || k==='identifier') && input[k]===undefined) &&
      (typeof input[k]!=='string' || !input[k].length || input[k].length>512))) throw invalid()
    if (keys.includes('acceptedTerms') && !/^[0-9a-f]{64}$/.test(input.acceptedTerms)) throw invalid()
    if (['login','email-login','email-create','email-link'].includes(action) && !['sign_in','switch'].includes(input.purpose)) throw invalid()
    if (action==='email-code' && !['register','recover','login'].includes(input.purpose)) throw invalid()
    if ((emailStepActions.has(action) || action==='change' || action==='reauthenticate' || action==='bind-code' || action==='bind' || input.purpose==='switch') && !ctx.expected)
      throw new StoreError('UNAUTHENTICATED')

    // Deriving the encryption key from the complete request means a database copy does
    // not contain a reusable password verifier or a recoverable cleartext response.
    const key = createHmac('sha256',Buffer.from(this.secret,'hex')).update(JSON.stringify([
      'account-result-v1',ctx.browserHash,ctx.key,ctx.expected,action,currentLoginPlatform(),...keys.map(k=>input[k]),
    ])).digest()
    const id = [ctx.browserHash,ctx.key]
    const reserved = await this.pool.query(
      'INSERT INTO account_auth_receipts(browser_hash,request_key) VALUES($1,$2) ON CONFLICT DO NOTHING',id)
    if (!reserved.rowCount) {
      const prior = (await this.pool.query(
        `UPDATE account_auth_receipts SET replays=replays+1 WHERE browser_hash=$1 AND request_key=$2
         AND expires_at>clock_timestamp() AND result_cipher IS NOT NULL AND replays<5 RETURNING result_cipher`,id)).rows[0]
      const bytes:Buffer|undefined = prior?.result_cipher
      if (!bytes) throw conflict()
      let result:Result
      try {
        const decipher = createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12))
        decipher.setAuthTag(bytes.subarray(12,28))
        result = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]).toString())
      } catch { throw conflict() }
      if (result.session && ctx.sessionHash && ctx.sessionHash!==hash(result.session) && await this.store.current(ctx.sessionHash)) throw conflict()
      if (result.session && !await this.store.current(hash(result.session))) throw conflict()
      if (result.status==='reauthenticated' || action==='bind' || action==='bind-code' || action==='email-reauth-code' || action==='email-set-code') await this.requireSession(ctx)
      return publicResult(result)
    }
    const save:Save = async (db,accountId,result) => {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm',key,iv)
      const ciphertext = Buffer.concat([cipher.update(JSON.stringify(result)),cipher.final()])
      const updated = await db.query(
        'UPDATE account_auth_receipts SET result_cipher=$3, account_id=$4 WHERE browser_hash=$1 AND request_key=$2 AND result_cipher IS NULL AND expires_at>clock_timestamp()',
        [...id,Buffer.concat([iv,cipher.getAuthTag(),ciphertext]),accountId])
      if (!updated.rowCount) throw conflict()
      return result
    }
    try {
      return publicResult(await this.perform(action as Action,input,ctx,save))
    } catch (err) {
      await this.pool.query('DELETE FROM account_auth_receipts WHERE browser_hash=$1 AND request_key=$2 AND result_cipher IS NULL',id)
      throw err
    }
  }

  private async requireSession(ctx:Context) {
    const current = ctx.sessionHash && await this.store.current(ctx.sessionHash)
    if (!current || !ctx.expected || current.id!==ctx.expected) throw new StoreError('UNAUTHENTICATED')
    return current
  }

  // Consume the email proof and persist its decision together, including a
  // verified refusal. A network retry can safely receive that same decision.
  private async emailDecision<T extends Result|undefined>(resolve:(db:PoolClient)=>Promise<T>,save:Save):Promise<T> {
    const db=await this.pool.connect()
    try {
      await db.query('BEGIN')
      const result=await resolve(db)
      if (result) await save(db,null,result)
      await db.query('COMMIT')
      return result
    } catch(err) { await db.query('ROLLBACK');throw err }
    finally { db.release() }
  }

  private async perform(action:Action,input:Record<string,string>,ctx:Context,save:Save):Promise<Result> {
    const { browserHash,sessionHash,expected } = ctx
    const { password,code } = input
    if (emailStepActions.has(action)) {
      const current = await this.requireSession(ctx)
      const scope = hash(JSON.stringify([browserHash,expected]))
      if (action === 'email-reauth-code' || action === 'email-set-code') {
        await this.credentials.emailStepCode(current.accountId,scope,action === 'email-set-code' ? 'set-password' : 'reauthenticate',ctx.locale)
        return this.store.withLockedSession(sessionHash!,expected,async(db,live)=>save(db,live.accountId,{status:'sent'}))
      }
      const step = await this.credentials.emailStep(current.accountId,scope,code,password)
      return this.store.withLockedSession(sessionHash!,expected,async(db,live)=>{
        await step.commit(db,live.accountId)
        if ('recoveryCode' in step && step.recoveryCode) return this.revoke(db,live.accountId,step.recoveryCode,save)
        await db.query('UPDATE app_sessions SET reauthenticated_at=clock_timestamp(),local_reauthenticated_at=clock_timestamp() WHERE id=$1',[live.id])
        return save(db,live.accountId,{status:'reauthenticated'})
      })
    }
    if (action==='reauthenticate' || action==='change') {
      const current = await this.requireSession(ctx)
      const local = await this.credentials.lookup(current.accountId)
      if (!local) throw new StoreError('UNAUTHENTICATED')
      const proof = {identifier:local.identifier,password,browserHash}
      if (action==='reauthenticate') {
        const verified = await this.credentials.verify(proof)
        return this.store.withLockedSession(sessionHash!,expected, async(db,live)=>{
          await verified.commit(db,live.accountId)
          await db.query('UPDATE app_sessions SET reauthenticated_at=clock_timestamp(),local_reauthenticated_at=clock_timestamp() WHERE id=$1',[live.id])
          return save(db,live.accountId,{status:'reauthenticated'})
        })
      }
      const change = await this.credentials.prepareChange({...proof,currentPassword:input.currentPassword})
      return this.store.withLockedSession(sessionHash!,expected, async(db,live)=>{
        await change.commit(db,live.accountId)
        return this.revoke(db,live.accountId,change.recoveryCode,save)
      })
    }

    // Only an omitted identifier on registration requests a generated login.
    // Keep it in the encrypted receipt so a retried registration returns the same account.
    const assignIdentifier = action==='register' && input.identifier===undefined
    const { identifier,method } = accountIdentifier(assignIdentifier
      ? 'ely-'+randomBytes(8).toString('hex').match(/.{4}/g)!.join('-')
      : input.identifier)
    if (action==='bind-code' || action==='bind') {
      if (method!=='email') throw invalid()
      const {accountId}=await this.requireSession(ctx)
      await this.policy.allowAccount('email',false)
      const binding={accountId,identifier,browserHash}
      if (action==='bind-code') {
        await this.credentials.sendBindingCode({...binding,locale:ctx.locale})
        return this.store.withLockedSession(sessionHash!,expected,async(db,live)=>
          save(db,live.accountId,{status:'sent'}))
      }
      const proof = await this.credentials.prepareBinding({...binding,code,currentPassword:input.currentPassword})
      return this.store.withLockedSession(sessionHash!,expected,async(db,live)=>{
        const policy=await this.policy.current(db)
        if (policy && (policy.maintenance || !policy.channels.some(c=>c.id==='email' && c.enabled && c.platforms.includes(currentLoginPlatform()))))
          throw new PasswordError(503,'AUTH_PROVIDER_UNAVAILABLE')
        await proof.commit(db,live.accountId)
        return save(db,live.accountId,{status:'bound'})
      })
    }
    if (action.startsWith('email-') && method!=='email') throw invalid()
    const registration = action==='register' || action==='email-create' || (action==='email-code' && input.purpose==='register')
    const mode = await this.policy.allowAccount(method,registration)
    if (action==='email-code') {
      if (method!=='email') throw invalid()
      await this.credentials.sendCode({identifier,purpose:input.purpose as 'register'|'recover'|'login',browserHash,locale:ctx.locale})
      return save(this.pool,null,{status:'sent'})
    }
    if (action==='recover') {
      const change = await this.credentials.prepareRecovery({identifier,password,code,browserHash})
      const db = await this.pool.connect()
      try {
        await db.query('BEGIN')
        const active = await db.query("SELECT id FROM accounts WHERE id=$1 AND status='active' FOR UPDATE",[change.accountId])
        if (!active.rowCount) throw new PasswordError(400,'AUTH_INVALID_CODE')
        const policy = await this.policy.current(db)
        if (policy && (policy.maintenance || !policy.channels.some(c=>c.id===method && c.enabled && c.platforms.includes(currentLoginPlatform()))))
          throw new PasswordError(503,'AUTH_PROVIDER_UNAVAILABLE')
        await change.commit(db,change.accountId)
        const result = await this.revoke(db,change.accountId,change.recoveryCode,save)
        await db.query('COMMIT')
        return result
      } catch (err) { await db.query('ROLLBACK'); throw err }
      finally { db.release() }
    }

    const purpose = input.purpose==='switch' ? 'switch' : 'sign_in'
    if (purpose==='switch' || expected) await this.requireSession(ctx)
    if (method==='account' && code!==undefined) throw invalid()
    const email = {identifier,browserHash,ticket:input.ticket,intent:JSON.stringify([currentLoginPlatform(),purpose,expected ?? null,input.acceptedTerms])}
    let proof:LoginProof
    if (action==='email-login') {
      if (purpose==='sign_in' && sessionHash && await this.store.current(sessionHash)) throw conflict()
      const verified = await this.credentials.emailLogin({...email,code})
      if (verified.kind==='resolve') {
        return this.emailDecision(verified.commit,save)
      }
      proof=verified
    } else if (action==='email-create') {
      proof=await this.credentials.createFromEmail(email)
    } else if (action==='email-link') {
      await this.policy.allowAccount('account',false)
      proof=await this.credentials.linkFromEmail({...email,password,accountIdentifier:input.accountIdentifier})
    } else {
      proof=action==='register'
        ? await this.credentials.prepareRegistration({identifier,password,code,browserHash})
        : await this.credentials.verify({identifier,password,browserHash})
    }
    const id = randomUUID(), stateHash = hash(nonce()), claimId = randomUUID()
    const attempt = await this.store.begin({
      id,accountMethod:method,browserHash,sessionHash,key:'account:'+ctx.key,purpose,
      acceptedTerms:input.acceptedTerms,clientRegistrationKey:this.registrationKey,
      stateHash,nonce:nonce(),verifier:nonce(),authorizationUrl:ACCOUNT_ISSUER,
      expiresAt:new Date(Date.now()+120000),
    })
    if (attempt.id!==id) throw conflict()
    const claim = await this.store.claim({browserHash,stateHash,claimId})
    if (!claim || claim==='completed') throw conflict()
    const result:Result = {status:'verified',session:nonce()}
    if (assignIdentifier) result.assignedIdentifier = identifier
    if ('recoveryCode' in proof) result.recoveryCode = proof.recoveryCode as string
    try {
      const accepted = await this.store.finish({
        browserHash,attemptId:id,claimId,requestId:ctx.requestId,sessionHash:hash(result.session!),
        principal:{issuer:ACCOUNT_ISSUER,subject:proof.subject,authenticatedAt:new Date(),authenticationTimeVerified:true},
      },async(db,accountId)=>{
        if (action==='email-link') {
          const policy=await this.policy.current(db)
          if (policy && !policy.channels.some(c=>c.id==='account' && c.enabled && c.platforms.includes(currentLoginPlatform())))
            throw new PasswordError(503,'AUTH_PROVIDER_UNAVAILABLE')
        }
        await proof.commit(db,accountId)
        await save(db,accountId,result)
      })
      if (!accepted) {
        if (proof.denied) {
          const decision=await this.emailDecision(proof.denied,save)
          if (decision) return decision
        }
        if (registration && mode==='invite') throw new PasswordError(403,'INVITATION_REQUIRED')
        throw conflict()
      }
      return result
    } catch (err) {
      await this.store.fail({browserHash,attemptId:id,claimId})
      throw err
    }
  }

  private async revoke(db:PoolClient,accountId:string,recoveryCode:string,save:Save) {
    await db.query('UPDATE accounts SET access_version=access_version+1, credential_fenced_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id=$1',[accountId])
    await db.query("UPDATE app_sessions SET status='revoked',revoked_at=clock_timestamp(),reauthenticated_at=NULL WHERE account_id=$1 AND status='active'",[accountId])
    await db.query('DELETE FROM account_auth_receipts WHERE account_id=$1',[accountId])
    return save(db,accountId,{status:'reset',recoveryCode})
  }

  async sweep() {
    await this.pool.query('DELETE FROM account_auth_receipts WHERE expires_at<=clock_timestamp()')
    await this.credentials.sweep()
  }
}
