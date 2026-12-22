import 'reflect-metadata'
import {NestFactory} from '@nestjs/core'
import {IdentityModule,IdentityErrors,identityHeaders} from '../dist/http.js'
import {ConsentStore} from '../dist/consent-store.js'
import assert from 'node:assert/strict'
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {readdir,readFile} from 'node:fs/promises'
import {test} from 'node:test'
import pg from 'pg'
import {SignJWT,generateKeyPair,createLocalJWKSet,exportJWK} from 'jose'
import {googleAndroidConfig,verifyAndroidGoogle} from '../dist/google-android.js'
import {AccountAuth} from '../dist/account-auth.js'
import {AccountCredentials,ACCOUNT_ISSUER} from '../dist/account-credentials.js'
import {readConfig} from '../dist/config.js'
import {IdentityStore} from '../dist/store.js'
import {LoginPolicyStore} from '../dist/login-policy.js'
import {NativeAuthStore} from '../dist/native-auth.js'
import {PasswordAuth} from '../dist/password.js'
import {googleTrialEmails,verifiedGoogleIdentity} from '../dist/google-proof.js'

const hash=value=>createHash('sha256').update(value).digest('hex')
const random=()=>randomBytes(32).toString('base64url')
const hasCode=code=>error=>error.code===code
const issuer='https://id.example.test/oidc'
const appOrigin='https://app.example.test'
const email='member@example.test'

const config=googleAndroidConfig('123-web.apps.googleusercontent.com','123-android.apps.googleusercontent.com')
const playClients=['legacy','classical','pqc'].map(name=>'123-'+name+'.apps.googleusercontent.com')
const playEnv={OIDC_GOOGLE_ANDROID_CLIENT_IDS:playClients.join(', ')}
const internalAgent='Mozilla/5.0 (Android) ElynearMarket/global'
const playAgent=internalAgent+' ElynearRelease/free-v1'
const billingAgent=internalAgent+' ElynearRelease/play-v1'
const playAgents=[playAgent,billingAgent]
const {privateKey,publicKey}=await generateKeyPair('RS256')
const keyring=createLocalJWKSet({keys:[{...await exportJWK(publicKey),kid:'fixture'}]})
const verify=(token,nonce,cfg)=>verifyAndroidGoogle(token,nonce,cfg,keyring)
const signed=(nonce,extra={},key=privateKey)=>new SignJWT({email,email_verified:true,nonce,sub:'12345',
  iss:'https://accounts.google.com',aud:config.webClientId,azp:config.androidClientId,
  iat:Math.floor(Date.now()/1000),exp:Math.floor(Date.now()/1000)+600,...extra})
  .setProtectedHeader({alg:'RS256',kid:'fixture'}).sign(key)

test('Android proofs require a fresh signed Google subject, intended audience and nonce',async()=>{
  assert.equal(googleAndroidConfig(),undefined)
  assert.throws(()=>googleAndroidConfig(config.webClientId,'999-other.apps.googleusercontent.com'))
  const nonce=random()
  assert.deepEqual((await verify(await signed(nonce),nonce,config)).google,{subject:'12345',email})
  for(const p of [{iss:'other'},{aud:'other'},{azp:'other'},{email_verified:false},{nonce:random()},{sub:''},
      {email:'not an address'},{exp:1},{iat:1},{aud:[config.webClientId,'other']}]){
    await assert.rejects(verify(await signed(nonce,p),nonce,config))
  }
  await assert.rejects(verify(await signed(nonce,{},(await generateKeyPair('RS256')).privateKey),nonce,config))
})

test('Android OAuth settings select exactly one validated same-project client source',()=>{
  const [first,second]=playClients
  const web=config.webClientId
  assert.deepEqual(mainConfig().googleAndroid,config)
  assert.deepEqual(mainConfig(playEnv).googleAndroid,{webClientId:web,androidClientIds:playClients})
  assert.deepEqual(googleAndroidConfig(web,undefined,first),{webClientId:web,androidClientIds:[first]})
  assert.throws(()=>mainConfig({...playEnv,OIDC_GOOGLE_ANDROID_CLIENT_ID:config.androidClientId}),/only one/)
  assert.throws(()=>googleAndroidConfig(web,first,''),/only one/)
  assert.throws(()=>googleAndroidConfig(web,'',first),/only one/)
  assert.throws(()=>googleAndroidConfig(web,first+','+second))
  assert.throws(()=>googleAndroidConfig(undefined,undefined,first))
  assert.throws(()=>googleAndroidConfig(web))
  for(const value of ['',',',first+',',','+first,first+', ,'+second,first+', '+first,
    first+','+web,first+',999-other.apps.googleusercontent.com',first+',*',first+';'+second]){
    assert.throws(()=>mainConfig({OIDC_GOOGLE_ANDROID_CLIENT_IDS:value}),/OAuth client/)
  }
})

test('Android proofs check each authorized party exactly and retain Web audience and nonce checks',async()=>{
  const nonce=random(),multiple=mainConfig(playEnv).googleAndroid
  for(const cfg of [config,multiple]){
    for(const azp of [undefined,config.webClientId]){
      assert.deepEqual((await verify(await signed(nonce,{azp}),nonce,cfg)).google,{subject:'12345',email})
    }
  }
  for(const azp of playClients){
    const proof=await signed(nonce,{azp})
    assert.deepEqual((await verify(proof,nonce,multiple)).google,{subject:'12345',email})
    await assert.rejects(verify(proof,nonce,config))
    await assert.rejects(verify(proof,random(),multiple))
    await assert.rejects(verify(await signed(nonce,{azp,aud:azp}),nonce,multiple))
  }
  for(const azp of [config.androidClientId,'123-unlisted.apps.googleusercontent.com',
      playClients[1].toUpperCase(),playClients[2]+' ',[playClients[0]],null,'']){
    await assert.rejects(verify(await signed(nonce,{azp}),nonce,multiple))
  }
})

test('Google proof requires matching connector and Google subject, verified email and an exact trial address',()=>{
  const raw={sub:'12345',email,email_verified:true}
  const identity={google:{userId:'12345',details:{id:'12345',email,rawData:raw}}}
  assert.deepEqual(verifiedGoogleIdentity(identity),{subject:'12345',email})
  for(const difference of [{email_verified:false},{email_verified:'true'},{sub:'another'},{email:'unverified@example.test'}]){
    assert.throws(()=>verifiedGoogleIdentity({google:{userId:'12345',details:{id:'12345',email,rawData:{...raw,...difference}}}}))
  }
  assert.deepEqual([...googleTrialEmails('Member@Example.test')],[email])
  assert.throws(()=>googleTrialEmails(''))
  assert.throws(()=>googleTrialEmails('*@'))
})

async function database(t){
  const connectionString=process.env.XIJIE_TEST_DATABASE_URL
  assert.ok(connectionString)
  const schema='google_link_'+randomUUID().replaceAll('-','')
  const admin=new pg.Pool({connectionString})
  await admin.query('CREATE SCHEMA '+schema)
  const db=new pg.Pool({connectionString,options:'-c search_path='+schema})
  t.after(async()=>{await db.end();await admin.query('DROP SCHEMA '+schema+' CASCADE');await admin.end()})
  const dir=new URL('../db/',import.meta.url)
  for(const name of (await readdir(dir)).filter(n=>n.endsWith('.sql')).sort()) await db.query(await readFile(new URL(name,dir),'utf8'))
  return db
}

test('native Google sign-in, explicit account link, conflict, concurrency and session fences share one account',async t=>{
  const db=await database(t)
  const delivered=[]
  const store=new IdentityStore(db),creds=new AccountCredentials(db,randomBytes(32).toString('hex'),async message=>{delivered.push(message)})
  const allow=new Set([email,'race@example.test','new@example.test'])
  store.configureGoogle(issuer,allow,creds.googleEmailIndex.bind(creds))
  const proofs=new Map()
  const native=new NativeAuthStore(db,store,{exchange:async(_url,{state,google,freshSince})=>{
    assert.equal(google,true);assert.ok(freshSince)
    const {google:confirmedGoogle,logtoSubject}=proofs.get(state)
    return {issuer,subject:logtoSubject,authTime:Math.floor(Date.now()/1000),google:confirmedGoogle}
  }},{origin:appOrigin,clientSecret:random(),clientRegistrationKey:'test',nativeHandoffEnabled:true})
  function draft(browserHash,purpose='sign_in',sessionHash=null) {
    return {id:randomUUID(),browserHash,sessionHash,purpose,key:randomUUID(),clientRegistrationKey:'test',
      stateHash:hash(random()),nonce:random(),verifier:random(),authorizationUrl:issuer+'/auth',expiresAt:new Date(Date.now()+300_000)}
  }
  async function register(name){
    const browserHash=hash(random()),sessionHash=hash(random()),a=draft(browserHash)
    const prepared=await creds.prepareRegistration({identifier:name,password:'Long enough for testing',browserHash})
    await store.begin({...a,accountMethod:'account'})
    const claimId=randomUUID()
    await store.claim({browserHash,stateHash:a.stateHash,claimId})
    assert.equal(await store.finish({browserHash,claimId,attemptId:a.id,sessionHash,
      principal:{issuer:ACCOUNT_ISSUER,subject:prepared.subject,authenticatedAt:new Date()}},prepared.commit),true)
    return {browserHash,sessionHash,...await store.current(sessionHash)}
  }
  async function ticket(proof,session,logtoSubject='logto-'+proof.subject){
    const purpose=session?'link_google':'sign_in',browserHash=session?.browserHash??hash(random())
    const state=random(),a={...draft(browserHash,purpose,session?.sessionHash),provider:'google',stateHash:hash(state)}
    proofs.set(state,{google:proof,logtoSubject})
    const verifier=random(),launchProof=random()
    await native.start(a,{expectedSessionId:session?.id,verifierChallenge:hash(verifier),launchProof})
    const external=hash(random())
    await native.launch(a.id,launchProof,external)
    const callback=new URL('/v1/auth/callback',appOrigin);callback.searchParams.set('state',state)
    const result=new URL(await native.callback(callback,a.stateHash,external))
    const input={browserHash,sessionHash:session?.sessionHash,expectedSessionId:session?.id,key:randomUUID(),
      verifier,ticket:result.searchParams.get('ticket'),requestId:randomUUID()}
    return {redeem:(extra={})=>native.redeem(a.id,{...input,...extra}),browserHash}
  }
  const android=new NativeAuthStore(db,store,{},{
    origin:appOrigin,clientSecret:random(),clientRegistrationKey:'test',nativeHandoffEnabled:true,googleAndroid:config
  },verify)
  async function androidTicket(proof) {
    const browserHash=hash(random()), verifier=random()
    const a={...draft(browserHash),provider:'google'}
    const extra={transport:'google_sdk',verifierChallenge:hash(verifier),launchProof:random()}
    const first=await android.start(a,extra)
    assert.equal(first.nonce,a.nonce)
    assert.equal(first.launchUrl,undefined)
    assert.equal(first.serverClientId,config.webClientId)
    assert.deepEqual(await android.start({...a,id:randomUUID(),nonce:random()},extra),first)
    await assert.rejects(android.launch(a.id,extra.launchProof,hash(random())),hasCode('AUTH_RESTART_REQUIRED'))
    const idToken=await signed(first.nonce,{sub:proof.subject,email:proof.email})
    const input={browserHash,verifier,idToken}
    await assert.rejects(android.completeGoogle(a.id,{...input,verifier:random()}),hasCode('AUTH_RESTART_REQUIRED'))
    await assert.rejects(android.completeGoogle(a.id,{...input,idToken:await signed(random())}),hasCode('AUTH_GOOGLE_VERIFICATION_FAILED'))
    const result=await android.completeGoogle(a.id,input)
    assert.deepEqual(await android.completeGoogle(a.id,input),result)
    const redeem={browserHash,verifier,ticket:result.ticket,key:randomUUID(),requestId:randomUUID()}
    return async()=>{
      const session=await android.redeem(a.id,redeem)
      assert.equal(await android.redeem(a.id,redeem),session)
      await assert.rejects(android.completeGoogle(a.id,input),hasCode('AUTH_RESTART_REQUIRED'))
      return (await store.current(hash(session))).accountId
    }
  }
  const owner=await register('river.member'),second=await register('river.second')
  await db.query("INSERT INTO account_login_aliases VALUES($1,$2,'email',$3)",[creds.googleEmailIndex(email),owner.accountId,Buffer.from('fixture')])
  const google={subject:'12345',email}
  await assert.rejects((await androidTicket(google))(),hasCode('AUTH_GOOGLE_ACCOUNT_LINK_REQUIRED'))
  await assert.rejects((await androidTicket({subject:'x',email:'outsider@example.test'}))(),hasCode('AUTH_GOOGLE_TRIAL_UNAVAILABLE'))
  const duplicate=await ticket(google)
  await assert.rejects(duplicate.redeem(),hasCode('AUTH_GOOGLE_ACCOUNT_LINK_REQUIRED'))
  const denied=await ticket({subject:'outsider',email:'another@example.test'})
  await assert.rejects(denied.redeem(),hasCode('AUTH_GOOGLE_TRIAL_UNAVAILABLE'))
  await assert.rejects(ticket(google,owner),hasCode('REAUTHENTICATION_REQUIRED'))
  await db.query('UPDATE app_sessions SET local_reauthenticated_at=now(),reauthenticated_at=now() WHERE id=ANY($1::uuid[])',[[owner.id,second.id]])
  const wrong=await ticket(google,second)
  await assert.rejects(wrong.redeem(),hasCode('AUTH_GOOGLE_ALREADY_LINKED'))
  const linking=await ticket(google,owner)
  await assert.rejects(linking.redeem({sessionHash:second.sessionHash}),hasCode('UNAUTHENTICATED'))
  await db.query("UPDATE app_sessions SET local_reauthenticated_at=now()-interval '11 minutes' WHERE id=$1",[owner.id])
  await assert.rejects(linking.redeem(),hasCode('REAUTHENTICATION_REQUIRED'))
  await db.query('UPDATE app_sessions SET local_reauthenticated_at=now() WHERE id=$1',[owner.id])
  const result=await linking.redeem()
  assert.deepEqual(result,{status:'linked',provider:'google',sessionId:owner.id})
  assert.deepEqual(await linking.redeem(),result)
  assert.deepEqual(await (await ticket(google,owner)).redeem(),result)
  assert.equal((await store.current(owner.sessionHash)).id,owner.id)
  assert.equal((await db.query('SELECT count(*)::int n FROM app_sessions')).rows[0].n,2)
  assert.equal(await (await androidTicket(google))(),owner.accountId)
  const androidFirst={subject:'98765',email:'android-first@example.test'}
  allow.add(androidFirst.email)
  const firstOwner=await (await androidTicket(androidFirst))()
  const browserLogin=await (await ticket(androidFirst)).redeem()
  assert.equal((await store.current(hash(browserLogin))).accountId,firstOwner)
  assert.equal(await (await androidTicket(androidFirst))(),firstOwner)
  assert.equal((await db.query('SELECT issuer FROM auth_identities WHERE account_id=$1',[firstOwner])).rows[0].issuer,issuer)
  await assert.rejects((await ticket(androidFirst,undefined,'unrelated-logto')).redeem(),hasCode('AUTH_GOOGLE_ALREADY_LINKED'))
  const both={subject:'parallel',email:'parallel@example.test'}
  allow.add(both.email)
  const [picker,web]=await Promise.all([androidTicket(both),ticket(both)])
  const [pickerOwner,webSession]=await Promise.all([picker(),web.redeem()])
  assert.equal((await store.current(hash(webSession))).accountId,pickerOwner)
  const signin=await (await ticket(google)).redeem()
  assert.equal((await store.current(hash(signin))).accountId,owner.accountId)
  const changed=await ticket({...google,subject:'changed-google-subject'})
  await assert.rejects(changed.redeem(),hasCode('AUTH_GOOGLE_ACCOUNT_LINK_REQUIRED'))
  const replaced=await ticket({...google,subject:'changed-google-subject'},undefined,'logto-'+google.subject)
  await assert.rejects(replaced.redeem(),hasCode('AUTH_RESTART_REQUIRED'))

  const third=await register('river.third')
  await db.query('UPDATE app_sessions SET local_reauthenticated_at=now() WHERE id=$1',[third.id])
  const race={subject:'54321',email:'race@example.test'}
  const racing=await Promise.all([ticket(race,second),ticket(race,third)])
  const outcomes=await Promise.allSettled(racing.map(attempt=>attempt.redeem()))
  assert.equal(outcomes.filter(v=>v.status==='fulfilled').length,1)
  assert.equal(outcomes.find(v=>v.status==='rejected').reason.code,'AUTH_GOOGLE_ALREADY_LINKED')
  const fresh={subject:'new',email:'new@example.test'}
  const concurrent=await Promise.all([ticket(fresh),ticket(fresh)])
  const sessions=await Promise.all(concurrent.map(attempt=>attempt.redeem().then(value=>store.current(hash(value)))))
  assert.equal(sessions[0].accountId,sessions[1].accountId)
  const pinned=await db.query('SELECT linked_google_subject_hash FROM auth_identities WHERE account_id=$1',[sessions[0].accountId])
  assert.equal(pinned.rows[0].linked_google_subject_hash,hash(fresh.subject))
  const reverse=await db.query("INSERT INTO account_login_aliases VALUES($1,$2,'email',$3)",[creds.googleEmailIndex(fresh.email),third.accountId,Buffer.from('fixture')])
  assert.equal(reverse.rowCount,0)
  const mailAttempt={identifier:fresh.email,browserHash:hash(random()),intent:'sign_in'}
  await creds.sendCode({...mailAttempt,purpose:'login'})
  const resolution=await creds.emailLogin({...mailAttempt,code:delivered.at(-1).code})
  assert.deepEqual(await resolution.commit(db),{status:'google_sign_in'})
  await db.query('DELETE FROM account_google_emails WHERE identifier_hash=$1',[creds.googleEmailIndex(fresh.email)])
  await db.query('UPDATE auth_identities SET linked_google_subject_hash=NULL WHERE account_id=$1',[sessions[0].accountId])
  const historical=await (await ticket(fresh)).redeem()
  assert.equal((await store.current(hash(historical))).accountId,sessions[0].accountId)
  assert.equal((await db.query('SELECT linked_google_subject_hash FROM auth_identities WHERE account_id=$1',[sessions[0].accountId])).rows[0].linked_google_subject_hash,hash(fresh.subject))
  const revoked=await ticket(google,owner)
  await db.query("UPDATE app_sessions SET status='revoked',revoked_at=now() WHERE id=$1",[owner.id])
  await assert.rejects(revoked.redeem(),hasCode('UNAUTHENTICATED'))
  await db.query("UPDATE auth_identities SET status='disabled' WHERE account_id=$1",[owner.accountId])
  assert.equal((await db.query('SELECT 1 FROM account_google_emails WHERE identifier_hash=$1',[creds.googleEmailIndex(email)])).rowCount,0)
})

test('Android HTTP sign-in requires the same WebView, emits no cookie until redeem and restores the session',async t=>{
  const db=await database(t)
  const settings={origin:appOrigin,issuer:new URL(issuer),clientSecret:random(),clientRegistrationKey:'test',
    nativeHandoffEnabled:true,socialProviders:{google:true,apple:false,wechat:false},googleAndroid:config,secure:false}
  const store=new IdentityStore(db),oidc={authorize(){assert.fail('No browser redirect for an Android credential')}}
  store.configureGoogle(issuer,new Set([email]),hash)
  const native=new NativeAuthStore(db,store,oidc,settings,verify)
  const app=await NestFactory.create(IdentityModule.register(settings,store,oidc,new ConsentStore(db,store),
    undefined,undefined,undefined,undefined,native),{logger:false,abortOnError:false})
  app.use(identityHeaders);app.useGlobalFilters(new IdentityErrors())
  await app.listen(0,'127.0.0.1')
  t.after(()=>app.close())
  const url=(await app.getUrl())+'/v1/'
  const send=(path,body,cookie='',platform='android')=>fetch(url+path,{
    headers:{Origin:appOrigin,Cookie:cookie,'X-Xijie-Login-Version':'2','X-Xijie-Market':'global',
      'X-Xijie-Platform':platform,'Idempotency-Key':randomUUID(),'Content-Type':'application/json'},
    ...(body?{method:'POST',body:JSON.stringify(body)}:{})})
  for(const platform of ['android','web','ios']){
    const caps=await (await send('auth/providers',null,'',platform)).json()
    assert.equal(caps.data.find(item=>item.id==='google').nativeSdkEnabled===true,platform==='android')
  }
  const verifier=random(),body={provider:'google',purpose:'sign_in',transport:'google_sdk',
    verifierChallenge:hash(verifier),launchProof:random(),acceptedTerms:(await db.query("SELECT sha256 FROM service_terms_documents WHERE locale='en' ORDER BY edition DESC LIMIT 1")).rows[0].sha256}
  assert.equal((await send('auth/native-attempts',body,'','ios')).status,400)
  assert.equal((await send('auth/native-attempts',{...body,purpose:'reauthenticate'})).status,400)
  const res=await send('auth/native-attempts',body)
  assert.equal(res.status,201,await res.clone().text())
  const cookie=res.headers.getSetCookie()[0].split(';')[0]
  const {data}=await res.json()
  assert.equal(data.launchUrl,undefined)
  const idToken=await signed(data.nonce),path='auth/native-google/'+data.attemptId+'/complete'
  assert.equal((await send(path,{idToken,verifier})).status,403)
  assert.equal((await send(path,{idToken:await signed(random()),verifier},cookie)).status,401)
  const proof=await send(path,{idToken,verifier},cookie)
  assert.equal(proof.status,200)
  assert.deepEqual(proof.headers.getSetCookie(),[])
  const receipt=(await proof.json()).data
  assert.deepEqual(Object.keys(receipt).sort(),['expiresAt','ticket'])
  assert.equal((await send('sessions/current',null,cookie)).status,401)
  const redeem='auth/native-attempts/'+data.attemptId+'/redeem'
  const accepted=await send(redeem,{ticket:receipt.ticket,verifier},cookie)
  assert.equal(accepted.status,200,await accepted.clone().text())
  const session=accepted.headers.getSetCookie()[0].split(';')[0]
  assert.match(session,/^xijie_dev_session=/)
  const restored=await send('sessions/current',null,session)
  assert.equal(restored.status,200)
  assert.ok((await restored.json()).data.accountId)
  assert.equal((await send(redeem,{ticket:receipt.ticket,verifier},cookie)).status,409)
})

// Use the main site's credential and policy stores. Only the mailer and the
// upstream providers are fixtures. No trial allowlist or external requests.
function mainConfig(androidEnv={OIDC_GOOGLE_ANDROID_CLIENT_ID:config.androidClientId}){
  const original=process.env
  try{
    process.env={NODE_ENV:'test',OIDC_ISSUER:issuer,OIDC_CALLBACK_URL:appOrigin+'/v1/auth/callback',
      OIDC_CLIENT_ID:'main',OIDC_CLIENT_SECRET:random(),DATABASE_URL:'unused',
      OIDC_NATIVE_HANDOFF_ENABLED:'true',OIDC_GOOGLE_ENABLED:'true',
      OIDC_GOOGLE_WEB_CLIENT_ID:config.webClientId,...androidEnv}
    return readConfig()
  }finally{process.env=original}
}

async function mixedSite(t,androidEnv){
  const db=await database(t)
  const settings=mainConfig(androidEnv)
  const store=new IdentityStore(db),secret=randomBytes(32).toString('hex'),mail=[]
  const creds=new AccountCredentials(db,secret,async message=>{mail.push(message)})
  await creds.checkKey()
  assert.equal(settings.googleAllowedEmails,undefined)
  store.configureGoogle(settings.issuer.href,settings.googleAllowedEmails,creds.googleEmailIndex.bind(creds))
  const oidc={
    authorize:async({state,provider})=>{
      assert.equal(provider,'google')
      return issuer+'/auth?state='+state
    },
    exchange:async(_callback,{google,freshSince})=>{
      assert.ok(google && freshSince)
      return {issuer,subject:'logto-member',authTime:Math.floor(Date.now()/1000),google:{subject:'12345',email}}
    },
  }
  const passwords=new PasswordAuth(db,settings,store,oidc)
  t.after(()=>passwords.close())
  const upstream={available:true}
  t.mock.method(passwords,'capabilities',async()=>{
    if(!upstream.available)throw Error('Upstream offline')
    return {phone:{enabled:false,smsEnabled:false,resetEnabled:false},targets:['google']}
  })
  const policy=new LoginPolicyStore(db,settings,passwords,undefined,{account:true,email:true})
  store.useLoginPolicy(policy)
  passwords.useLoginPolicy(policy)
  const accounts=new AccountAuth(db,store,creds,policy,settings.clientRegistrationKey,secret)
  const native=new NativeAuthStore(db,store,oidc,settings,verify)
  const app=await NestFactory.create(IdentityModule.register(settings,store,oidc,new ConsentStore(db,store),
    undefined,undefined,undefined,undefined,native,passwords,undefined,policy,accounts),{logger:false,abortOnError:false})
  app.use(identityHeaders)
  app.useGlobalFilters(new IdentityErrors())
  await app.listen(0,'127.0.0.1')
  t.after(()=>app.close())
  const base=await app.getUrl()
  function client(platform='android',agent){
    const cookies=new Map()
    return async(path,body,status=200,sessionId,headers={})=>{
      const res=await fetch(base+'/v1/'+path,{redirect:'manual',method:body?'POST':'GET',
        headers:{Origin:appOrigin,'X-Xijie-Login-Version':'2','X-Xijie-Market':'global','X-Xijie-Platform':platform,
          'Idempotency-Key':randomUUID(),'Content-Type':'application/json',Cookie:[...cookies.values()].join('; '),
          ...(sessionId?{'X-Xijie-Expected-Session':sessionId}:{}),...(agent?{'User-Agent':agent}:{}),...headers},
        body:body?JSON.stringify(body):undefined})
      for(const cookie of res.headers.getSetCookie())cookies.set(cookie.split('=')[0],cookie.split(';')[0])
      assert.equal(res.status,status,path.split('?')[0])
      return status===303?new URL(res.headers.get('location'),appOrigin):res.json()
    }
  }
  async function publish(channels){
    const {revision,policy:next}=await policy.admin()
    next.channels=next.channels.map(c=>({...c,enabled:channels.includes(c.id),platforms:c.id==='google'?['android']:c.platforms}))
    return policy.publish({expectedRevision:revision,actor:'operator',policy:next})
  }
  const acceptedTerms=(await db.query("SELECT sha256 FROM service_terms_documents WHERE locale='en' ORDER BY edition DESC LIMIT 1")).rows[0].sha256
  const request=(transport,verifier,link=false)=>({transport,provider:'google',verifierChallenge:hash(verifier),launchProof:random(),
    ...(link?{purpose:'link_google'}:{purpose:'sign_in',acceptedTerms})})
  async function google(send,transport,sessionId,status=200,claims={}){
    const verifier=random()
    const {data:start}=await send('auth/native-attempts',request(transport,verifier,!!sessionId),201,sessionId)
    let ticket
    if(transport==='browser'){
      const external=client('web')
      const launch=new URL(start.launchUrl)
      assert.equal(launch.origin,appOrigin)
      const login=await external('auth/native-launch/'+start.attemptId+launch.search,null,303)
      const result=await external('auth/callback?state='+login.searchParams.get('state')+'&code=fixture',null,303)
      assert.equal(result.origin+result.pathname,appOrigin+'/native-auth/complete')
      assert.equal(result.searchParams.get('attemptId'),start.attemptId)
      ticket=result.searchParams.get('ticket')
      await external('sessions/current',null,401)
    }else{
      const idToken=await signed(start.nonce,claims)
      ticket=(await send('auth/native-google/'+start.attemptId+'/complete',{idToken,verifier})).data.ticket
    }
    assert.ok(ticket)
    return send('auth/native-attempts/'+start.attemptId+'/redeem',{verifier,ticket},status,sessionId)
  }
  return {db,mail,upstream,client,publish,acceptedTerms,request,google}
}

test('free and billing Play builds share Google identity and both reject an unlisted OAuth client',async t=>{
  const {client,publish,google,request}=await mixedSite(t,playEnv)
  await publish(['account','google','guest'])
  for(const agent of [...playAgents,internalAgent,undefined,playAgent+'0',billingAgent+'0',
    internalAgent+' fakeElynearRelease/free-v1',internalAgent+' fakeElynearRelease/play-v1',
    'ElynearRelease/play-v1','ElynearMarket/mainland ElynearRelease/play-v1',
    playAgent+' ElynearRelease/play-v1',billingAgent+' ElynearRelease/future',billingAgent+' ElynearRelease/play-v1',
    billingAgent+' ElynearMarket/global',playAgent+' ElynearMarket/mainland']){
    const caps=await client('android',agent)('auth/providers')
    const option=caps.data.find(p=>p.id==='google')
    assert.ok(option.enabled && option.nativeHandoffEnabled)
    assert.equal(option.nativeSdkEnabled===true,playAgents.includes(agent),agent)
  }
  const owners=new Set()
  for(const agent of playAgents){
    const mainland=await client('android',agent)('auth/providers',null,200,undefined,{'X-Xijie-Market':'mainland'})
    assert.equal(mainland.data.find(p=>p.id==='google').nativeSdkEnabled,undefined)
    for(const platform of ['web','ios']){
      const caps=await client(platform,agent)('auth/providers')
      assert.equal(caps.data.find(p=>p.id==='google').nativeSdkEnabled,undefined)
    }
    const denied=client('android',agent),verifier=random()
    const {data:start}=await denied('auth/native-attempts',request('google_sdk',verifier),201)
    assert.equal(start.serverClientId,config.webClientId)
    await denied('auth/native-google/'+start.attemptId+'/complete',{idToken:await signed(start.nonce),verifier},401)
    await denied('sessions/current',null,401)
    for(const azp of playClients){
      const send=client('android',agent)
      await google(send,'google_sdk',undefined,200,{azp})
      const {data:session}=await send('sessions/current')
      assert.ok(session.accountId)
      owners.add(session.accountId)
    }
  }
  assert.equal(owners.size,1)
})

test('browser return path stays bound to the initiating Android build across retries, failures and callback replay',async t=>{
  const {client,publish,request}=await mixedSite(t,playEnv)
  await publish(['account','google','guest'])
  const regular='/native-auth/complete',internal='/native-auth/complete-internal'
  for(const [agent,path] of [[internalAgent,internal],['ElynearMarket/mainland',internal],[playAgent,regular],[billingAgent,regular],
    ['notElynearMarket/global',regular],[internalAgent+' ElynearRelease/future',regular],[undefined,regular]]){
    const app=client('android',agent)
    const other=path===regular?internalAgent:playAgent
    const external=client('web',other)
    const payload=request('browser',random()),key=randomUUID()
    const start=(ua,status)=>app('auth/native-attempts?package=ignored',payload,status,undefined,
      {'Idempotency-Key':key,...(ua?{'User-Agent':ua}:{})})
    const {data:attempt}=await start(agent,201)
    assert.deepEqual((await start(agent,201)).data,attempt)
    assert.equal((await start(other,409)).error.code,'IDEMPOTENCY_CONFLICT')
    const launch=new URL(attempt.launchUrl)
    const login=await external('auth/native-launch/'+attempt.attemptId+launch.search,null,303)
    const callback='auth/callback?state='+login.searchParams.get('state')+'&package=ignored&returnPath=/other'
    const failed=await client('web')(callback+'&code=wrong-browser',null,303)
    assert.equal(failed.href,appOrigin+path+'?attemptId='+attempt.attemptId+'&status=failed')
    const result=await external(callback+'&code=fixture',null,303)
    assert.equal(result.origin+result.pathname,appOrigin+path)
    assert.equal(result.searchParams.get('attemptId'),attempt.attemptId)
    assert.deepEqual([...result.searchParams.keys()],['attemptId','ticket'])
    assert.match(result.searchParams.get('ticket'),/^[A-Za-z0-9_-]{43}$/)
    assert.equal((await external(callback+'&code=fixture',null,303)).href,result.href)
    await external('sessions/current',null,401)
    await app('sessions/current',null,401)

    const {data:cancelled}=await app('auth/native-attempts',request('browser',random()),201)
    const cancelLogin=await external('auth/native-launch/'+cancelled.attemptId+new URL(cancelled.launchUrl).search,null,303)
    const denied='auth/callback?state='+cancelLogin.searchParams.get('state')+'&error=access_denied'
    const cancelResult=await external(denied,null,303)
    assert.equal(cancelResult.href,appOrigin+path+'?attemptId='+cancelled.attemptId+'&status=failed')
    assert.equal((await external(denied,null,303)).href,cancelResult.href)
  }
})

test('main Android policy adds Google without dropping local access, guests or platform restrictions',async t=>{
  const {client,publish,upstream,acceptedTerms,request,google}=await mixedSite(t)
  const app=client()
  const account={identifier:'river.member',password:'a local test phrase',acceptedTerms}
  await publish(['account','guest'])
  await app('auth/account/register',account)
  const owner=(await app('sessions/current')).data
  const start=request('google_sdk',random())
  const visitor=client()
  await visitor('auth/native-attempts',start,503)
  await publish(['account','google','guest'])
  const caps=await visitor('auth/providers')
  assert.deepEqual(caps.meta.loginPolicy.channels,['google','account','guest'])
  assert.deepEqual(caps.meta.loginPolicy.promotedChannels,['google','account'])
  assert.ok(caps.data.some(c=>c.id==='google' && c.enabled && c.nativeHandoffEnabled && c.nativeSdkEnabled))
  for(const platform of ['ios','web']){
    const other=client(platform)
    const view=await other('auth/providers')
    assert.deepEqual(view.meta.loginPolicy.channels,['account','guest'])
    assert.deepEqual(view.meta.loginPolicy.promotedChannels,platform==='ios'?['account']:[])
    assert.equal(view.data.find(c=>c.id==='google').enabled,false)
    await other('auth/native-attempts',request('browser',random()),503)
  }
  await assert.rejects(publish(['google','guest']),e=>e.status===409)
  await google(visitor,'google_sdk',undefined,200,{sub:'new-customer',email:'unlisted@example.test'})
  const googleOnly=(await visitor('sessions/current')).data
  assert.notEqual(googleOnly.accountId,owner.accountId)
  const auth=await visitor('accounts/me/authentication',null,200,googleOnly.id)
  assert.deepEqual(auth.data.reauthenticationMethods.social,['google'])
  await assert.rejects(publish(['account','guest']),e=>e.status===409)
  upstream.available=false
  const fallback=client()
  const view=await fallback('auth/providers')
  assert.deepEqual(view.meta.loginPolicy.channels,['account','guest'])
  assert.equal(view.data.find(c=>c.id==='google').enabled,false)
  await fallback('auth/native-attempts',start,503)
  await fallback('auth/account/login',{...account,purpose:'sign_in'})
  assert.equal((await fallback('sessions/current')).data.accountId,owner.accountId)
})

test('mixed site requires explicit verified linking and keeps the same owner across browser, Android and password',async t=>{
  const {db,client,publish,mail,acceptedTerms,request,google}=await mixedSite(t)
  // Simulate a pre-existing verified email alias, even when email login is no longer promoted.
  const owner=client(),account={identifier:'river.member',password:'a local test phrase',acceptedTerms}
  await publish(['account','email','guest'])
  await owner('auth/account/register',account)
  const {id,accountId}=(await owner('sessions/current')).data
  await owner('auth/account/bind-code',{identifier:email},200,id)
  await owner('auth/account/bind',{identifier:email,code:mail.at(-1).code,currentPassword:account.password},200,id)
  await publish(['account','google','guest'])
  const linked=async()=> (await owner('accounts/me/authentication',null,200,id)).data.account.googleLinked
  const browser=client(),picker=client()
  for(const [send,route] of [[browser,'browser'],[picker,'google_sdk']]){
    assert.equal((await google(send,route,undefined,409)).error.code,'AUTH_GOOGLE_ACCOUNT_LINK_REQUIRED')
    await send('sessions/current',null,401)
  }
  assert.equal(await linked(),false)
  const attempt=await owner('auth/native-attempts',request('browser',random(),true),403,id)
  assert.equal(attempt.error.code,'REAUTHENTICATION_REQUIRED')
  await owner('auth/account/reauthenticate',{password:account.password},200,id)
  await owner('auth/native-attempts',request('google_sdk',random(),true),400,id)
  assert.deepEqual((await google(owner,'browser',id)).data,{status:'linked',provider:'google',sessionId:id})
  assert.equal((await owner('sessions/current')).data.id,id)
  assert.equal(await linked(),true)
  await google(browser,'browser')
  await google(picker,'google_sdk')
  const local=client()
  await local('auth/account/login',{...account,purpose:'sign_in'})
  for(const send of [local,browser,picker])assert.equal((await send('sessions/current')).data.accountId,accountId)
  const conflict=await google(client(),'google_sdk',undefined,409,{sub:'another-subject'})
  assert.equal(conflict.error.code,'AUTH_GOOGLE_ACCOUNT_LINK_REQUIRED')
  for(const table of ['accounts','account_credentials','account_google_emails','account_terms_receipts'])
    assert.equal((await db.query('SELECT count(*)::int n FROM '+table)).rows[0].n,1,table)
})
