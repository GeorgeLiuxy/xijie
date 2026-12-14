import 'reflect-metadata'
import assert from 'node:assert/strict'
import { randomBytes,randomUUID } from 'node:crypto'
import { readdir,readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { NestFactory } from '@nestjs/core'
import pg from 'pg'
import { AccountAuth } from '../dist/account-auth.js'
import { AccountCredentials } from '../dist/account-credentials.js'
import { IdentityModule,IdentityErrors,identityHeaders } from '../dist/http.js'
import { IdentityStore } from '../dist/store.js'
import { LoginPolicyStore } from '../dist/login-policy.js'

async function setup(t,passwordlessEmail=true) {
  const connectionString=process.env.XIJIE_TEST_DATABASE_URL
  assert.ok(connectionString)
  const schema='acct_'+randomUUID().replaceAll('-','')
  const owner=new pg.Pool({connectionString})
  await owner.query('CREATE SCHEMA '+schema)
  const db=new pg.Pool({connectionString,options:'-c search_path='+schema})
  let app
  t.after(async()=>{
    await app?.close()
    await db.end()
    await owner.query('DROP SCHEMA '+schema+' CASCADE')
    await owner.end()
  })
  const dir=new URL('../db/',import.meta.url)
  for(const name of (await readdir(dir)).filter(n=>n.endsWith('.sql')).sort())
    await db.query(await readFile(new URL(name,dir),'utf8'))
  const acceptedTerms=(await db.query('SELECT sha256 FROM service_terms_documents ORDER BY edition DESC LIMIT 1')).rows[0].sha256
  const store=new IdentityStore(db)
  const origin='http://127.0.0.1'
  const config={origin,socialProviders:{},referrals:{enabled:false}}
  const secret=randomBytes(32).toString('hex')
  const mail=[]
  const credentials=new AccountCredentials(db,secret,async message=>{mail.push(message)})
  const phones={capabilities:async()=>({phone:{enabled:false,smsEnabled:false,resetEnabled:false},targets:[]})}
  const policy=new LoginPolicyStore(db,config,phones,undefined,{account:true,email:true,passwordlessEmail})
  store.useCredentialFences()
  store.useLoginPolicy(policy)
  const account=new AccountAuth(db,store,credentials,policy,'web-local',secret)
  app=await NestFactory.create(IdentityModule.register(config,store,{}, {},undefined,undefined,undefined,undefined,undefined,phones,undefined,policy,account),{logger:false,abortOnError:false})
  app.use(identityHeaders)
  app.useGlobalFilters(new IdentityErrors())
  await app.listen(0,'127.0.0.1')
  const base=await app.getUrl()
  function browser(platform='web') {
    const cookies=new Map()
    async function send(path,body,status=200,headers={},method=body?'POST':'GET') {
      const response=await fetch(base+'/v1/'+path,{method,headers:{Origin:origin,'X-Xijie-Login-Version':'2','X-Xijie-Platform':platform,
        'Idempotency-Key':randomUUID(),'Content-Type':'application/json',Cookie:[...cookies.values()].join('; '),...headers},body:body?JSON.stringify(body):undefined})
      for (const cookie of response.headers.getSetCookie()) {
        assert.match(cookie,/HttpOnly/)
        cookies.set(cookie.split('=')[0],cookie.split(';')[0])
      }
      const value=response.status===204?{}:await response.json()
      assert.equal(response.status,status,path+' '+response.status+' '+value.error?.code)
      return value.data??value.error??value
    }
    return {send,post:(action,...args)=>send('auth/account/'+action,...args),
      session:(status=200)=>send('sessions/current',undefined,status)}
  }
  const update=async edit=>{
    const {revision,policy:next}=await policy.admin()
    edit(next)
    return policy.publish({actor:'owner',expectedRevision:revision,policy:next})
  }
  return {db,browser,mail,policy,update,acceptedTerms,base,phones,store}
}

test('native username signup, receipt replay, reauthentication, device revocation and recovery stay on one account',async t=>{
  const {db,browser,acceptedTerms}=await setup(t)
  const a=browser('android'), b=browser('ios')
  const data={identifier:'River.snow',password:'a great long password',acceptedTerms}
  await a.send('auth/providers')
  await a.post('register',data,403,{Origin:'http://attacker.invalid'})
  await a.post('register',{...data,acceptedTerms:undefined},400)
  await a.post('register',{...data,acceptedTerms:'a'.repeat(64)},412)
  const key={'Idempotency-Key':randomUUID()}
  const registered=await a.post('register',data,200,key)
  assert.equal(registered.status,'verified')
  assert.match(registered.recoveryCode,/^[A-F0-9-]{39}$/)
  assert.deepEqual(await a.post('register',data,200,key),registered)
  await a.post('register',{...data,password:'some other password'},409,key)
  const session=await a.session()
  const expected={'X-Xijie-Expected-Session':session.id}
  const auth=await a.send('accounts/me/authentication',undefined,200,expected)
  assert.equal(auth.account.identifier,'river.snow')
  assert.equal(auth.reauthenticationMethods.account,true)
  await b.post('register',{...data,identifier:'river.snow'},409)
  await b.post('login',{...data,purpose:'sign_in',password:'incorrect'},401)
  const login={...data,purpose:'sign_in'}
  await b.post('login',login)
  const other=await b.session()
  assert.equal(session.accountId,other.accountId)
  const devices=await a.send('sessions/devices',undefined,200,expected)
  assert.equal(devices.devices.length,2)
  assert.equal(devices.canRevoke,false)
  const revoke=code=>a.send('sessions/devices/'+other.id,undefined,code,expected,'DELETE')
  await a.send('sessions/devices',undefined,401)
  await a.send('sessions/devices/'+other.id,undefined,403,{...expected,Origin:'https://wrong.example'},'DELETE')
  await revoke(403)
  await a.post('reauthenticate',{password:data.password},401)
  await a.post('reauthenticate',{password:data.password},200,expected)
  await revoke(200)
  await b.session(401)
  await b.post('login',login)
  const newPassword='new different password'
  const rotated=await a.post('change',{currentPassword:data.password,password:newPassword},200,expected)
  await a.session(401)
  await b.session(401)
  await a.post('register',data,409,key)
  await b.post('login',login,401)
  const recovery={identifier:data.identifier,code:rotated.recoveryCode,password:'a third password'}
  await a.post('recover',{...recovery,code:registered.recoveryCode},400)
  const reset=await a.post('recover',recovery)
  assert.notEqual(reset.recoveryCode,recovery.code)
  await b.post('recover',recovery,400)
  await b.post('login',{...login,password:recovery.password})
  assert.equal((await b.session()).accountId,session.accountId)
  for (const table of ['accounts','auth_identities','account_terms_receipts','account_credentials','outbox_events'])
    assert.equal((await db.query('SELECT count(*)::int AS n FROM '+table)).rows[0].n,1,table)
})

test('assigned beta login can be replayed, used on another device and recovered without choosing a username',async t=>{
  const {db,browser,acceptedTerms,update}=await setup(t)
  const first=browser('android'), other=browser('web')
  const signup={password:'静静看一场春雨吧',acceptedTerms}
  const receiptKey={'Idempotency-Key':randomUUID()}
  await first.send('auth/providers')
  await first.post('register',{...signup,identifier:''},400)
  await first.post('register',{...signup,code:'111111'},400)
  const result=await first.post('register',signup,200,receiptKey)
  assert.match(result.assignedIdentifier,/^ely-(?:[a-f0-9]{4}-){3}[a-f0-9]{4}$/)
  assert.ok(result.recoveryCode)
  assert.deepEqual(await first.post('register',signup,200,receiptKey),result)
  const session=await first.session()
  await other.post('login',{identifier:result.assignedIdentifier.toUpperCase(),password:signup.password,acceptedTerms,purpose:'sign_in'})
  assert.equal((await other.session()).accountId,session.accountId)
  const newPassword='山谷里的风很好听'
  await other.post('recover',{identifier:result.assignedIdentifier,code:result.recoveryCode,password:newPassword})
  await first.session(401)
  await first.post('login',{identifier:result.assignedIdentifier,password:newPassword,acceptedTerms,purpose:'sign_in'})
  assert.equal((await first.session()).accountId,session.accountId)
  await update(p=>{p.registration='closed'})
  await browser().post('register',signup,403)
  assert.equal((await db.query('SELECT count(*)::int AS n FROM accounts')).rows[0].n,1)
})

test('six-channel release is upgraded disabled; opt-in, platform, maintenance, registration and version checks hold',async t=>{
  const {db,browser,policy,update,acceptedTerms,base,mail}=await setup(t)
  const {policy:prior}=await policy.admin()
  prior.channels=prior.channels.filter(c=>!['account','email'].includes(c.id))
  await db.query("INSERT INTO login_policy_versions(revision,policy,actor) VALUES(1,$1,'owner')",[prior])
  await db.query('UPDATE login_policy_head SET revision=1')
  const a=browser('android'), b=browser('ios')
  const input={identifier:'user123',password:'fixture example phrase',acceptedTerms}
  await a.post('register',input,503)
  await update(p=>{Object.assign(p.channels.find(c=>c.id==='account'),{enabled:true,platforms:['android']});p.preferred='account'})
  const view=async version=>(await (await fetch(base+'/v1/auth/providers',{headers:{'X-Xijie-Platform':'android','X-Xijie-Login-Version':version}})).json()).meta.loginPolicy
  assert.deepEqual((await view('1')).channels,['guest'])
  const accountOnly=await view('2')
  assert.deepEqual(accountOnly.channels,['account','guest'])
  assert.ok(!accountOnly.passwordlessEmail)
  await a.post('email-code',{identifier:'disabled@example.test',purpose:'login'},503)
  assert.equal(mail.length,0)
  await b.post('register',input,503)
  await a.post('register',input)
  await assert.rejects(update(p=>{
    p.channels.find(c=>c.id==='account').enabled=false
    Object.assign(p.channels.find(c=>c.id==='email'),{enabled:true,platforms:['android']})
    p.preferred='auto'
  }),err=>err.status===409)
  await update(p=>{p.registration='closed'})
  await browser('android').post('register',{...input,identifier:'another'},403)
  await browser('android').post('login',{...input,purpose:'sign_in'})
  await update(p=>{p.maintenance=true})
  await browser('android').post('login',{...input,purpose:'sign_in'},503)
  await a.session()
  assert.deepEqual((await view('2')).channels,['guest'])
})

test('verified email challenge bound to browser and purpose; parallel registration is atomic',async t=>{
  const {db,browser,mail,acceptedTerms,base}=await setup(t)
  const a=browser(),b=browser()
  const input={identifier:'private@example.test',password:'private long phrase',acceptedTerms}
  const key={'Idempotency-Key':randomUUID()}
  await a.post('email-code',{identifier:input.identifier,purpose:'register'},200,{...key,'Accept-Language':'zh-CN'})
  await a.post('email-code',{identifier:input.identifier,purpose:'register'},200,key)
  assert.equal(mail.length,1)
  assert.equal(mail[0].locale,'zh-CN')
  const payload={...input,code:mail[0].code}
  await b.post('register',payload,400)
  await a.post('register',payload)
  await a.session()
  const signup={...input,identifier:'parallel'}
  const results=await Promise.all([1,2].map(async()=> (await fetch(base+'/v1/auth/account/register',{
    method:'POST',headers:{Origin:'http://127.0.0.1','Idempotency-Key':randomUUID(),'Content-Type':'application/json'},
    body:JSON.stringify(signup),
  })).status))
  assert.deepEqual(results.sort(),[200,409])
  assert.equal((await db.query('SELECT count(*)::int AS n FROM accounts')).rows[0].n,2)
})

test('a verified email is a second identifier for the same owner, never an automatic merge',async t=>{
  const {browser,mail,acceptedTerms,db,update}=await setup(t)
  const a=browser(),b=browser()
  const password='a unique fixture phrase', identifier='recovery@example.test'
  await a.post('register',{identifier:'riverbed',password,acceptedTerms})
  const original=await a.session()
  const headers={'X-Xijie-Expected-Session':original.id}
  const read=async()=> (await a.send('accounts/me/authentication',undefined,200,headers)).account
  assert.equal((await read()).canBindEmail,true)
  await update(p=>{p.channels.find(c=>c.id==='email').platforms=['android']})
  assert.equal((await read()).canBindEmail,false)
  await a.post('bind-code',{identifier},503,headers)
  assert.equal(mail.length,0)
  await update(p=>{p.channels.find(c=>c.id==='email').platforms=['web','ios','android']})
  await a.post('bind-code',{identifier},401)
  await a.post('bind-code',{identifier},200,headers)
  assert.equal(mail[0].purpose,'bind')
  const proof={identifier,currentPassword:password,code:mail[0].code}
  await a.post('bind',{...proof,currentPassword:'wrong'},401,headers)
  await update(p=>{p.maintenance=true})
  await a.post('bind',proof,503,headers)
  await update(p=>{p.maintenance=false})
  await a.post('bind',proof,200,headers)
  assert.deepEqual(await read(),{identifier:'riverbed',email:identifier,canBindEmail:false,googleLinked:false})
  await b.post('login',{identifier,password,purpose:'sign_in',acceptedTerms})
  assert.equal((await b.session()).accountId,original.accountId)
  assert.equal((await db.query('SELECT count(*)::int AS n FROM accounts')).rows[0].n,1)
})

test('provider outage preserves first-party entry, staff checks fail closed and a stale cookie cannot replace a live slot',async t=>{
  const {browser,phones,base,policy,acceptedTerms}=await setup(t)
  phones.capabilities=async()=>{throw Error('External sign-in unavailable')}
  const view=await fetch(base+'/v1/auth/providers',{headers:{'X-Xijie-Login-Version':'2'}})
  assert.deepEqual((await view.json()).meta.loginPolicy.channels,['account','email','guest'])
  await assert.rejects(policy.admin(),/External sign-in unavailable/)
  const client=browser(), account={identifier:'sampleaccount',password:'fourteen or more',acceptedTerms}
  await client.post('register',account)
  const before=await client.session()
  const slot=view.headers.getSetCookie()[0].split(';')[0]
  const enter=key=>fetch(base+'/v1/auth/account/login',{method:'POST',headers:{
    'Content-Type':'application/json',Origin:'http://127.0.0.1',Cookie:slot,'Idempotency-Key':key,
  },body:JSON.stringify({...account,purpose:'sign_in'})})
  const key=randomUUID()
  assert.equal((await enter(key)).status,200)
  for(let i=0;i<5;i++)assert.equal((await enter(key)).status,200)
  assert.equal((await enter(key)).status,409)
  assert.equal((await enter(randomUUID())).status,409)
  assert.equal((await client.session()).id,before.id)
})

test('passwordless email choice, session, first password and step-up stay scoped to the original owner',async t=>{
  const {db,browser,mail,base,acceptedTerms,update}=await setup(t)
  const a=browser(), b=browser()
  const identifier='wildflower@example.test'
  const enter={identifier,purpose:'sign_in',acceptedTerms}
  const waitForResend=()=>db.query("UPDATE account_rate_limits SET resets_at=clock_timestamp()-interval '1 second'")
  const providers=async version=>(await (await fetch(base+'/v1/auth/providers',{headers:{'X-Xijie-Login-Version':version}})).json()).meta?.loginPolicy
  assert.equal((await providers('2')).passwordlessEmail,true)
  assert.ok(!(await providers('1'))?.passwordlessEmail)
  await a.post('email-code',{identifier,purpose:'login'})
  const first={...enter,code:mail.at(-1).code}
  await b.post('email-login',first,400)
  const choiceKey={'Idempotency-Key':randomUUID()}
  const choice=await a.post('email-login',first,200,choiceKey)
  assert.equal(choice.status,'choice')
  assert.deepEqual(await a.post('email-login',first,200,choiceKey),choice)
  await a.post('email-login',first,400)
  await a.session(401)
  assert.equal((await db.query('SELECT count(*)::int AS n FROM accounts')).rows[0].n,0)
  const selection={...enter,ticket:choice.ticket}
  await b.post('email-create',selection,400)
  await update(p=>{p.registration='closed'})
  await a.post('email-create',selection,403)
  await update(p=>{p.registration='open'})
  const saved=await a.post('email-create',selection)
  assert.match(saved.recoveryCode,/^[A-F0-9-]{39}$/)
  const owner=await a.session(), expected={'X-Xijie-Expected-Session':owner.id}
  const settings=await a.send('accounts/me/authentication',undefined,200,expected)
  assert.equal(settings.account.hasPassword,false)
  assert.equal(settings.reauthenticationMethods.email,true)
  await waitForResend()
  await update(p=>{p.registration='closed'})
  await b.post('email-code',{identifier,purpose:'login'})
  const login={...enter,code:mail.at(-1).code}
  assert.equal((await b.post('email-login',login)).status,'verified')
  assert.equal((await b.session()).accountId,owner.accountId)
  await waitForResend()
  await a.post('email-reauth-code',{},401)
  await a.post('email-reauth-code',{},200,expected)
  const code=mail.at(-1).code
  await a.post('email-set-password',{code,password:'secret test phrase'},400,expected)
  await a.post('email-reauthenticate',{code},200,expected)
  await a.post('email-reauthenticate',{code},400,expected)
  await waitForResend()
  await a.post('email-set-code',{},200,expected)
  const password='my new favorite passphrase'
  await a.post('email-set-password',{code:mail.at(-1).code,password},200,expected)
  await a.session(401)
  await b.session(401)
  await b.post('login',{...enter,password})
  assert.equal((await b.session()).accountId,owner.accountId)
  assert.equal((await db.query('SELECT has_password FROM account_credentials')).rows[0].has_password,true)
})

test('legacy email gateways advertise and serve their existing password flows until explicitly upgraded',async t=>{
  const {browser,mail,base,acceptedTerms}=await setup(t,false)
  const a=browser()
  const policy=await fetch(base+'/v1/auth/providers',{headers:{'X-Xijie-Login-Version':'2'}})
  const view=(await policy.json()).meta.loginPolicy
  assert.ok(view.channels.includes('email'))
  assert.ok(!view.passwordlessEmail)
  const identifier='early@example.test'
  await a.post('email-code',{identifier,purpose:'login'},503)
  await a.post('email-login',{identifier,code:'123456',purpose:'sign_in',acceptedTerms},503)
  assert.equal(mail.length,0)
  await a.post('email-code',{identifier,purpose:'register'})
  await a.post('register',{identifier,password:'still works with my password',code:mail[0].code,acceptedTerms})
  await a.session()
})

test('a verified new email links explicitly to an old local account and an earlier choice cannot duplicate it',async t=>{
  const {db,browser,mail,acceptedTerms}=await setup(t)
  const original=browser(),linker=browser(),creator=browser()
  const password='unique existing password'
  const old=await original.post('register',{password,acceptedTerms})
  const owner=await original.session()
  const identifier='ocean@example.test'
  const enter={identifier,purpose:'sign_in',acceptedTerms}
  async function choose(client){
    await client.post('email-code',{identifier,purpose:'login'})
    return (await client.post('email-login',{...enter,code:mail.at(-1).code})).ticket
  }
  const link={...enter,ticket:await choose(linker),accountIdentifier:old.assignedIdentifier,password}
  await db.query("UPDATE account_rate_limits SET resets_at=clock_timestamp()-interval '1 second'")
  const ticket=await choose(creator)
  await linker.post('email-link',{...link,password:'incorrect'},401)
  await linker.post('email-link',link)
  assert.equal((await linker.session()).accountId,owner.accountId)
  assert.equal((await original.session()).id,owner.id)
  await creator.post('email-create',{...enter,ticket},409)
  await creator.session(401)
  const count=await db.query('SELECT count(*)::int AS n FROM accounts')
  assert.equal(count.rows[0].n,1)
  const aliases=await db.query('SELECT account_id,method FROM account_login_aliases ORDER BY method')
  assert.deepEqual(aliases.rows,[{account_id:owner.accountId,method:'account'},{account_id:owner.accountId,method:'email'}])
})

test('concurrent verified creates from two browsers commit only one account, session and terms receipt',async t=>{
  const {db,browser,mail,acceptedTerms}=await setup(t)
  const identifier='simultaneous@example.test'
  const input={identifier,purpose:'sign_in',acceptedTerms}
  const requests=[]
  for(const client of [browser(),browser()]){
    await client.post('email-code',{identifier,purpose:'login'})
    const {ticket}=await client.post('email-login',{...input,code:mail.at(-1).code})
    requests.push(()=>client.post('email-create',{...input,ticket}))
    await db.query("UPDATE account_rate_limits SET resets_at=clock_timestamp()-interval '1 second'")
  }
  const results=await Promise.allSettled(requests.map(start=>start()))
  assert.equal(results.filter(r=>r.status==='fulfilled' && r.value.status==='verified').length,1)
  assert.match(results.find(r=>r.status==='rejected').reason.message,/409 AUTH_IDENTIFIER_TAKEN/)
  for(const table of ['accounts','app_sessions','account_terms_receipts','account_credentials','account_login_aliases']){
    assert.equal((await db.query('SELECT count(*)::int AS n FROM '+table)).rows[0].n,1)
  }
})

test('an unavailable email owner is disclosed only after proof; rejection consumes the code without issuing a choice or a session',async t=>{
  const {db,browser,mail,acceptedTerms,store}=await setup(t)
  const owner=browser(), visitor=browser(), outsider=browser()
  const identifier='saved-owner@example.test'
  await owner.post('email-code',{identifier,purpose:'register'})
  await owner.post('register',{identifier,code:mail.at(-1).code,password:'previous user phrase',acceptedTerms})
  const {accountId}=await owner.session()
  const available=async()=>db.query("UPDATE account_rate_limits SET resets_at=clock_timestamp()-interval '1 second'")
  for (const blocked of ['account','identity','during-sign-in']){
    await available()
    if (blocked==='identity') await db.query("UPDATE auth_identities SET status='disabled' WHERE account_id=$1",[accountId])
    const sent=await visitor.post('email-code',{identifier,purpose:'login'})
    assert.deepEqual(sent,{status:'sent'})
    const enter={identifier,acceptedTerms,purpose:'sign_in',code:mail.at(-1).code}
    if (blocked==='account') await db.query("UPDATE accounts SET status='restricted' WHERE id=$1",[accountId])
    assert.equal((await outsider.post('email-login',enter,400)).code,'AUTH_INVALID_CODE')
    if (blocked==='during-sign-in'){
      const finish=store.finish.bind(store)
      store.finish=async(...args)=>{
        store.finish=finish
        await db.query("UPDATE auth_identities SET status='disabled' WHERE account_id=$1",[accountId])
        return finish(...args)
      }
    }
    const key={'Idempotency-Key':randomUUID()}
    assert.equal((await visitor.post('email-login',enter,409,key)).code,'AUTH_EMAIL_SIGNIN_UNAVAILABLE')
    assert.equal((await visitor.post('email-login',enter,409,key)).code,'AUTH_EMAIL_SIGNIN_UNAVAILABLE')
    assert.equal((await visitor.post('email-login',enter,400)).code,'AUTH_INVALID_CODE')
    await visitor.session(401)
    assert.equal((await db.query('SELECT count(*)::int AS n FROM account_email_challenges')).rows[0].n,0)
    await db.query("UPDATE accounts SET status='active' WHERE id=$1",[accountId])
    await db.query("UPDATE auth_identities SET status='active' WHERE account_id=$1",[accountId])
    assert.equal((await visitor.post('email-login',enter,400)).code,'AUTH_INVALID_CODE')
    for(const table of ['accounts','app_sessions','account_login_aliases'])
      assert.equal((await db.query('SELECT count(*)::int AS n FROM '+table)).rows[0].n,1)
    assert.equal((await db.query('SELECT account_id FROM account_login_aliases')).rows[0].account_id,accountId)
  }
})
