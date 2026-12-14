import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import pg from 'pg'
import { newAccountPasswordError } from '../dist/account-password-policy.js'
import { ACCOUNT_ISSUER, AccountCredentials, accountEmailSender, accountIdentifier } from '../dist/account-credentials.js'

const key = () => randomBytes(32).toString('hex')
const browserHash = key()
const login = {identifier:'Mira.Tide_7',password:'a voyage 前行 with spaces',browserHash}

async function setup(t, sender) {
  const connectionString = process.env.XIJIE_TEST_DATABASE_URL
  assert.ok(connectionString)
  const name = 'cred_' + randomUUID().replaceAll('-', '')
  const admin = new pg.Pool({connectionString})
  await admin.query('CREATE SCHEMA ' + name)
  const pool = new pg.Pool({connectionString, options:'-c search_path=' + name})
  t.after(async () => {
    await pool.end()
    await admin.query('DROP SCHEMA ' + name + ' CASCADE')
    await admin.end()
  })
  for (const file of ['001_identity.sql','041_account_credentials.sql','048_passwordless_email.sql']) {
    await pool.query(await readFile(new URL('../db/'+file, import.meta.url), 'utf8'))
  }
  const secret = key()
  const service = new AccountCredentials(pool,secret,sender)
  async function tx(fn) {
    const db = await pool.connect()
    try {
      await db.query('BEGIN')
      const value = await fn(db)
      await db.query('COMMIT')
      return value
    } catch(e) {
      await db.query('ROLLBACK')
      throw e
    } finally { db.release() }
  }
  async function register(prepared, fail = false) {
    return tx(async db => {
      const id = randomUUID()
      await db.query('INSERT INTO accounts(id,registered_at,updated_at) VALUES($1,now(),now())',[id])
      await db.query('INSERT INTO auth_identities(account_id,issuer,subject,created_at,verified_at) VALUES($1,$2,$3,now(),now())',
        [id,ACCOUNT_ISSUER,prepared.subject])
      await prepared.commit(db,id)
      if (fail) throw Error('aborted')
      return id
    })
  }
  return {pool, service, tx, register, secret}
}

test('a password may be a single character type or a phrase containing a common word', () => {
  for (const password of ['botanist', '93574820', 'a password in my journal', '银'.repeat(128), '🌊'.repeat(128)]) {
    assert.equal(newAccountPasswordError(password), undefined)
  }
  assert.equal(newAccountPasswordError('🌊'.repeat(129)), 'AUTH_PASSWORD_POLICY_REJECTED')
})

test('identifier and delivery rules reject ambiguous or malformed credentials', async () => {
  assert.deepEqual(accountIdentifier('  Example+246@Example.ORG '),{identifier:'example+246@example.org',method:'email'})
  assert.equal(accountIdentifier('A-2b').method,'account')
  for (const name of ['a','12abc','a'.repeat(33),null,'Ａbcd','kelK','a@localhost','a@.example.com','x@y.z@host.test','a..b@host.test']) {
    assert.throws(()=>accountIdentifier(name),{code:'INVALID_ARGUMENT'})
  }
  assert.equal(accountEmailSender({}),undefined)
  for (const url of ['http://mail.invalid/send','https://u:p@mail.invalid','https://example.org/?a=b','%%%']) {
    assert.throws(()=>accountEmailSender({XIJIE_ACCOUNT_EMAIL_URL:url,XIJIE_ACCOUNT_EMAIL_TOKEN:key()}),/Invalid account email/)
  }
  assert.equal(typeof accountEmailSender({XIJIE_ACCOUNT_EMAIL_URL:'https://mail.invalid/verify',XIJIE_ACCOUNT_EMAIL_TOKEN:key()}),'function')
})

test('email gateway submits only the message over HTTPS and sanitizes upstream failures',async t=>{
  const token = key(), url = 'https://mail.invalid/verify'
  const sender = accountEmailSender({XIJIE_ACCOUNT_EMAIL_URL:url,XIJIE_ACCOUNT_EMAIL_TOKEN:token})
  const message = {to:'alice@example.org',purpose:'register',code:'004150',expiresIn:600}
  const request = t.mock.method(globalThis,'fetch',async()=>new Response(null,{status:202}))
  await sender(message)
  const [endpoint,options] = request.mock.calls[0].arguments
  assert.equal(endpoint.href,url)
  assert.equal(options.method,'POST')
  assert.equal(options.redirect,'error')
  assert.equal(options.headers.Authorization,'Bearer '+token)
  assert.deepEqual(JSON.parse(options.body),message)
  request.mock.mockImplementation(async()=>new Response('private body',{status:429}))
  await assert.rejects(sender(message),{status:503,message:'AUTH_PROVIDER_UNAVAILABLE'})
  request.mock.mockImplementation(async()=>{throw Error(token)})
  await assert.rejects(sender(message),{status:503,message:'AUTH_PROVIDER_UNAVAILABLE'})
})

test('durable identifier ownership, scrypt, rollback and concurrent registration',async t => {
  const {pool,service,register,secret,tx} = await setup(t)
  for (const value of ['a'.repeat(7),'🌊'.repeat(7),' '.repeat(14),'a'.repeat(129),'longpassword\n','longpassword\ud800']) {
    await assert.rejects(service.prepareRegistration({...login,password:value}),{code:'AUTH_PASSWORD_POLICY_REJECTED'})
  }
  for (const password of ['12345678',' Password ','qwerty123','PASSWORD1234']) {
    await assert.rejects(service.prepareRegistration({...login,password}),{code:'AUTH_PASSWORD_TOO_COMMON'})
  }
  const draft = await service.prepareRegistration(login)
  await assert.rejects(register(draft,true),/aborted/)
  const other = await service.prepareRegistration({...login,identifier:login.identifier.toLowerCase()})
  const both = await Promise.allSettled([register(draft),register(other)])
  const id = both.find(v=>v.status==='fulfilled').value
  assert.equal(both.find(v=>v.status==='rejected').reason.code,'AUTH_IDENTIFIER_TAKEN')
  assert.equal((await pool.query('SELECT id FROM accounts')).rowCount,1)
  const row = (await pool.query('SELECT * FROM account_credentials')).rows[0]
  const restarted = new AccountCredentials(pool,secret)
  assert.deepEqual(await restarted.lookup(id),{subject:row.subject,identifier:'mira.tide_7',method:'account'})
  assert.equal(row.version,1)
  assert.equal(row.password_hash.length,32)
  const alias = (await pool.query('SELECT * FROM account_login_aliases')).rows[0]
  assert.equal(alias.identifier_cipher.includes('mira.tide_7'),false)
  assert.ok(!JSON.stringify(row).includes(login.password))
  await assert.rejects(new AccountCredentials(pool,key()).checkKey(),{code:'AUTH_PROVIDER_UNAVAILABLE'})
  const proof = await restarted.verify({...login,identifier:login.identifier.toUpperCase()})
  assert.equal(proof.accountId,id)
  await tx(db=>proof.commit(db,id))
  await assert.rejects(tx(db=>proof.commit(db,randomUUID())),{code:'AUTH_INVALID_CREDENTIALS'})
  await assert.rejects(service.verify({...login,password:login.password+' '}),{code:'AUTH_INVALID_CREDENTIALS'})
  await assert.rejects(service.verify({...login,password:'password1234'}),{code:'AUTH_INVALID_CREDENTIALS'})
  await assert.rejects(service.verify({...login,identifier:'another.user'}),{code:'AUTH_INVALID_CREDENTIALS'})
  await pool.query("UPDATE auth_identities SET status='disabled'")
  await assert.rejects(service.verify(login),{code:'AUTH_INVALID_CREDENTIALS'})
})

test('recovery rotates password and backup code once and invalidates stale login and racing resets',async t=>{
  const {service,tx,register} = await setup(t)
  const initial={...login,password:'🌊'.repeat(8)}
  const draft = await service.prepareRegistration(initial)
  const id = await register(draft)
  const loginProof = await service.verify(initial)
  const input = {...login,code:draft.recoveryCode.toLowerCase().replaceAll('-',' '),password:'晨间散步傍晚收信'}
  const a = await service.prepareRecovery(input)
  const b = await service.prepareRecovery(input)
  await tx(db=>a.commit(db,id))
  await assert.rejects(tx(db=>b.commit(db,id)),{code:'AUTH_INVALID_CREDENTIALS'})
  await assert.rejects(tx(db=>loginProof.commit(db,id)),{code:'AUTH_INVALID_CREDENTIALS'})
  await assert.rejects(service.prepareRecovery(input),{code:'AUTH_INVALID_CODE'})
  await assert.rejects(service.verify(initial),{code:'AUTH_INVALID_CREDENTIALS'})
  assert.equal((await service.verify(input)).accountId,id)
  const changed={...login,password:'late tea'}
  const change = await service.prepareChange({...changed,currentPassword:input.password})
  await tx(db=>change.commit(db,id))
  assert.notEqual(change.recoveryCode,a.recoveryCode)
  assert.equal((await service.verify(changed)).accountId,id)
  await assert.rejects(service.prepareRecovery({...input,code:a.recoveryCode}),{code:'AUTH_INVALID_CODE'})
})

test('mail challenge is browser-, purpose- and version-bound and consumed only in the account transaction',async t=>{
  const messages = []
  const {service,register,tx,pool} = await setup(t,async message=>{messages.push(message)})
  const input = {...login,identifier:'Mira@Example.org'}
  await service.sendCode({...input,purpose:'register',locale:'zh-CN'})
  const message = messages[0]
  assert.match(message.code,/^\d{6}$/)
  assert.equal(message.to,'mira@example.org')
  assert.equal(message.expiresIn,600)
  assert.equal(message.locale,'zh-CN')
  assert.equal(message.challengeId,(await pool.query('SELECT id FROM account_email_challenges')).rows[0].id)
  await assert.rejects(service.sendCode({...input,browserHash:key(),purpose:'register'}),{code:'AUTH_RATE_LIMITED'})
  await assert.rejects(service.prepareRegistration({...input,code:message.code,browserHash:key()}),{code:'AUTH_INVALID_CODE'})
  const draft = await service.prepareRegistration({...input,code:message.code})
  await assert.rejects(register(draft,true),/aborted/)
  const id = await register(draft)
  await assert.rejects(service.prepareRegistration({...input,code:message.code}),{code:'AUTH_INVALID_CODE'})
  await pool.query('DELETE FROM account_rate_limits')
  await service.sendCode({...input,purpose:'recover'})
  const code = messages[1].code
  await assert.rejects(service.prepareRegistration({...input,code}),{code:'AUTH_INVALID_CODE'})
  const rotation = await service.prepareRecovery({...input,code:draft.recoveryCode})
  await tx(db=>rotation.commit(db,id))
  await assert.rejects(service.prepareRecovery({...input,code}),{code:'AUTH_INVALID_CODE'})
  await pool.query('DELETE FROM account_rate_limits')
  await service.sendCode({...input,purpose:'recover'})
  const reset = await service.prepareRecovery({...input,code:messages[2].code,password:'new password via email'})
  await tx(db=>reset.commit(db,id))
  await assert.rejects(service.prepareRecovery({...input,code:messages[2].code}),{code:'AUTH_INVALID_CODE'})
  assert.equal((await service.verify({...input,password:'new password via email'})).accountId,id)
})

test('failed delivery, expiry, brute-force protection, recipient limit and cleanup',async t=>{
  let delivered
  const {service,pool,secret} = await setup(t,async m=>{delivered=m})
  const input = {...login,identifier:'limit@example.org',purpose:'register'}
  await assert.rejects(new AccountCredentials(pool,secret).sendCode(input),{code:'AUTH_PROVIDER_UNAVAILABLE'})
  const broken = new AccountCredentials(pool,secret,async()=>{throw Error('secret vendor data')})
  await assert.rejects(broken.sendCode(input),{code:'AUTH_PROVIDER_UNAVAILABLE',message:'AUTH_PROVIDER_UNAVAILABLE'})
  assert.equal((await pool.query('SELECT 1 FROM account_email_challenges')).rowCount,0)
  await pool.query('DELETE FROM account_rate_limits')
  await service.sendCode(input)
  const wrong = delivered.code==='000000'?'111111':'000000'
  for (let i=0;i<5;i++) await assert.rejects(service.prepareRegistration({...input,code:wrong}),{code:'AUTH_INVALID_CODE'})
  await assert.rejects(service.prepareRegistration({...input,code:delivered.code}),{code:'AUTH_INVALID_CODE'})
  await pool.query('DELETE FROM account_rate_limits')
  await service.sendCode(input)
  await pool.query("UPDATE account_email_challenges SET expires_at=now()-interval '1 minute'")
  await assert.rejects(service.prepareRegistration({...input,code:delivered.code}),{code:'AUTH_INVALID_CODE'})
  for (let i=0;i<12;i++) {
    await assert.rejects(service.prepareRecovery({...login,code:'not valid',browserHash:key()}),{code:'AUTH_INVALID_CODE'})
  }
  await assert.rejects(service.prepareRecovery({...login,code:'not valid',browserHash:key()}),{code:'AUTH_RATE_LIMITED'})
  await pool.query("UPDATE account_rate_limits SET resets_at=now()-interval '1 minute'")
  await service.sweep()
  assert.equal((await pool.query('SELECT 1 FROM account_email_challenges')).rowCount,0)
  assert.equal((await pool.query('SELECT 1 FROM account_rate_limits')).rowCount,0)
})

test('verified secondary email uses the same account, password and recovery code, and is erased with credentials',async t=>{
  const mail = []
  const {service,register,tx,pool} = await setup(t,async m=>{mail.push(m)})
  const username = await service.prepareRegistration(login)
  const accountId = await register(username)
  const another = await register(await service.prepareRegistration({...login,identifier:'another.user'}))
  const browser = {identifier:'Mira.Alias@example.org',browserHash,accountId}
  await service.sendBindingCode(browser)
  assert.equal(mail[0].purpose,'bind')
  const input = {...browser,currentPassword:login.password,code:mail[0].code}
  await assert.rejects(service.prepareBinding({...input,accountId:another}),{code:'AUTH_INVALID_CODE'})
  await assert.rejects(service.prepareBinding({...input,browserHash:key()}),{code:'AUTH_INVALID_CODE'})
  await assert.rejects(service.prepareBinding({...input,currentPassword:'wrong password'}),{code:'AUTH_INVALID_CREDENTIALS'})
  await assert.rejects(service.prepareRegistration({...browser,password:login.password,code:input.code}),{code:'AUTH_INVALID_CODE'})
  const pending = await service.verify(login)
  const bound = await service.prepareBinding(input)
  await assert.rejects(tx(db=>bound.commit(db,another)),{code:'AUTH_INVALID_CREDENTIALS'})
  await tx(db=>bound.commit(db,accountId))
  await assert.rejects(tx(db=>pending.commit(db,accountId)),{code:'AUTH_INVALID_CREDENTIALS'})
  await assert.rejects(service.sendBindingCode({...browser,identifier:'replace@example.org'}),{code:'AUTH_IDENTIFIER_TAKEN'})
  assert.deepEqual(await service.lookup(accountId),{
    identifier:login.identifier.toLowerCase(),method:'account',subject:username.subject,email:mail[0].to,
  })
  const byEmail = {...login,identifier:mail[0].to}
  const proof = await service.verify(byEmail)
  assert.equal(proof.method,'email')
  assert.equal(proof.subject,username.subject)
  assert.equal(proof.accountId,accountId)
  assert.equal((await service.verify(login)).accountId,accountId)
  const reset = await service.prepareRecovery({...byEmail,code:username.recoveryCode,password:'new saved password'})
  await tx(db=>reset.commit(db,accountId))
  await assert.rejects(service.verify(login),{code:'AUTH_INVALID_CREDENTIALS'})
  assert.equal((await service.verify({...login,password:'new saved password'})).accountId,accountId)
  await pool.query('DELETE FROM account_rate_limits')
  await service.sendCode({...browser,purpose:'recover'})
  const second = await service.prepareRecovery({...byEmail,code:mail[1].code,password:'via verified address'})
  await tx(db=>second.commit(db,accountId))
  assert.equal((await service.verify({...login,password:'via verified address'})).accountId,accountId)
  await pool.query('DELETE FROM account_credentials WHERE account_id=$1',[accountId])
  assert.equal((await pool.query('SELECT 1 FROM account_login_aliases WHERE account_id=$1',[accountId])).rowCount,0)
  assert.equal((await pool.query('SELECT 1 FROM account_login_aliases WHERE account_id=$1',[another])).rowCount,1)
})

test('binding and direct registration racing for one email can never merge identities',async t=>{
  const mail = []
  const {service,pool,tx,register} = await setup(t,async m=>{mail.push(m)})
  const original = await service.prepareRegistration(login)
  const accountId = await register(original)
  const browser = {identifier:'one@example.org',browserHash,accountId}
  await service.sendBindingCode(browser)
  const binding = await service.prepareBinding({...browser,currentPassword:login.password,code:mail[0].code})
  await pool.query('DELETE FROM account_rate_limits')
  await service.sendCode({...browser,purpose:'register'})
  const standalone = await service.prepareRegistration({...browser,password:'separate email password',code:mail[1].code})
  const results = await Promise.allSettled([tx(db=>binding.commit(db,accountId)),register(standalone)])
  assert.equal(results.filter(v=>v.status==='fulfilled').length,1)
  assert.equal(results.find(v=>v.status==='rejected').reason.code,'AUTH_IDENTIFIER_TAKEN')
  const emailOwner = (await pool.query("SELECT account_id FROM account_login_aliases WHERE method='email'")).rows
  assert.equal(emailOwner.length,1)
  const id = emailOwner[0].account_id
  assert.equal(id,results[0].status==='fulfilled'?accountId:results[1].value)
  assert.equal((await service.verify(login)).accountId,accountId)
  assert.equal((await service.verify({...browser,password:id===accountId?login.password:'separate email password'})).accountId,id)
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM accounts')).rows[0].n,id===accountId?1:2)
})

test('password changes invalidate delivered or prepared bindings; different pending bindings serialize',async t=>{
  const mail = []
  const {service,tx,register} = await setup(t,async m=>{mail.push(m)})
  const accountId = await register(await service.prepareRegistration(login))
  const first = {accountId,identifier:'first@example.org',browserHash}
  await service.sendBindingCode(first)
  const prepare = i=>service.prepareBinding({accountId,identifier:mail[i].to,browserHash,
    currentPassword:i===0?login.password:'a changed password',code:mail[i].code})
  const stale = await prepare(0)
  const change = await service.prepareChange({...login,currentPassword:login.password,password:'a changed password'})
  await tx(db=>change.commit(db,accountId))
  await assert.rejects(tx(db=>stale.commit(db,accountId)),{code:'CONFLICT'})
  await assert.rejects(service.prepareBinding({...first,currentPassword:'a changed password',code:mail[0].code}),{code:'AUTH_INVALID_CODE'})
  await service.sendBindingCode({...first,identifier:'second@example.org'})
  await service.sendBindingCode({...first,identifier:'third@example.org'})
  const bindings = await Promise.all([prepare(1),prepare(2)])
  const results = await Promise.allSettled(bindings.map(b=>tx(db=>b.commit(db,accountId))))
  assert.equal(results.filter(v=>v.status==='fulfilled').length,1)
  assert.equal(results.find(v=>v.status==='rejected').reason.code,'CONFLICT')
  assert.equal((await service.lookup(accountId)).email,mail[results[0].status==='fulfilled'?1:2].to)
})
