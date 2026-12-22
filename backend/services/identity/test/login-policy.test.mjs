import 'reflect-metadata'
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { NestFactory } from '@nestjs/core'
import pg from 'pg'
import { IdentityModule, IdentityErrors, identityHeaders } from '../dist/http.js'
import { LoginPolicyStore } from '../dist/login-policy.js'
import { IdentityStore } from '../dist/store.js'

async function setup(t, allReady = false) {
  const connectionString = process.env.XIJIE_TEST_DATABASE_URL
  assert.ok(connectionString)
  const schema = 'policy_' + randomUUID().replaceAll('-', '')
  const admin = new pg.Pool({ connectionString })
  await admin.query('CREATE SCHEMA ' + schema)
  const db = new pg.Pool({connectionString, options: '-c search_path=' + schema})
  let app
  t.after(async () => {
    await app?.close()
    await db.end()
    await admin.query('DROP SCHEMA ' + schema + ' CASCADE')
    await admin.end()
  })
  const dir = new URL('../db/', import.meta.url)
  for (const file of (await readdir(dir)).filter(f => /^\d+_.+\.sql$/.test(f)).sort()) {
    await db.query(await readFile(new URL(file, dir), 'utf8'))
  }
  const token = randomBytes(32).toString('hex')
  const origin = 'http://127.0.0.1'
  const config = { origin, smsDeliveryEnabled:true, socialProviders:{google:true, apple:true, wechat:false},
    nativeHandoffEnabled:true, referrals:{enabled:false} }
  const capabilities = {phone:{enabled:true,smsEnabled:true,resetEnabled:true,policy:{}},targets:['google','wechat']}
  const passwords = {capabilities:async()=>capabilities, policy:async()=>capabilities.phone}
  if (allReady) { config.socialProviders.wechat = true; capabilities.targets.push('apple') }
  const policy = new LoginPolicyStore(db,config,passwords,token,{account:allReady,email:allReady})
  const store = new IdentityStore(db)
  store.useLoginPolicy(policy)
  app = await NestFactory.create(IdentityModule.register(config,store,{}, {},{},undefined,undefined,undefined,{},passwords,undefined,policy),{logger:false,abortOnError:false})
  app.use(identityHeaders)
  app.useGlobalFilters(new IdentityErrors())
  await app.listen(0,'127.0.0.1')
  const base = await app.getUrl()
  async function request(path, headers={}, body, status=200) {
    const res = await fetch(base + path, {headers:{'Content-Type':'application/json',...headers},
      method:body ? 'POST':'GET',body:JSON.stringify(body)})
    const result = await res.json()
    assert.equal(res.status,status,path+' '+JSON.stringify(result.error))
    assert.equal(res.headers.get('cache-control'),'no-store')
    assert(!JSON.stringify(result).includes(token))
    return result
  }
  const internal = '/internal/v1/login-policy'
  const manage = async (body,status=200) => (await request(internal,{Authorization:'Bearer '+token},body,status)).data
  const auth = (platform,path,body,status) => request('/v1/auth/'+path,
    {'X-Xijie-Platform':platform,Origin:origin,'Idempotency-Key':randomUUID()},body,status)
  return {base, auth, internal, request, manage, token, capabilities, store}
}

test('market editions promote only enabled methods and preserve published manual and older-client ordering', async t => {
  const {request,manage,capabilities} = await setup(t, true)
  const {policy,marketPriorities} = await manage()
  assert.equal(policy.preferred,'market')
  assert.deepEqual(marketPriorities.global.android, ['google','email','apple','account'])
  assert.deepEqual(marketPriorities.global.ios, ['apple','email','google','account'])
  assert.deepEqual(marketPriorities.global.web, ['email','google','apple'])
  assert.deepEqual(marketPriorities.mainland.android, ['sms','wechat','account'])
  assert.deepEqual(marketPriorities.mainland.ios, ['sms','wechat','apple','account'])
  const view = async (platform, market) => (await request('/v1/auth/providers',{
    'X-Xijie-Platform':platform,'X-Xijie-Login-Version':'2',...(market ? {'X-Xijie-Market':market} : {}),
  })).meta.loginPolicy
  for (const [market, platforms] of Object.entries(marketPriorities)) {
    for (const [platform, recommended] of Object.entries(platforms)) {
      const current = await view(platform, market)
      assert.deepEqual(current.promotedChannels,recommended)
      assert.deepEqual(current.channels.slice(0,recommended.length),recommended)
      assert.deepEqual([...current.channels].sort(),policy.channels.map(row=>row.id).sort())
      assert.equal(current.preferred,'auto')
    }
  }
  assert.deepEqual((await view('android')).channels,policy.channels.map(row=>row.id))
  assert.equal((await view('web','unknown')).promotedChannels,undefined)
  capabilities.targets = capabilities.targets.filter(id=>id!=='google')
  assert.deepEqual((await view('android','global')).promotedChannels,['email','apple','account'])
  capabilities.targets.push('google')
  await manage({expectedRevision:0,actor:'operator',policy:{...policy,preferred:'auto'}})
  assert.equal((await view('ios','global')).promotedChannels,undefined)
  assert.deepEqual((await view('ios','mainland')).channels,policy.channels.map(row=>row.id))
})

test('mobile recommendations keep returning users visible without adding unavailable credentials or changing a manual lead', async t => {
  const {request,manage} = await setup(t, true)
  const {policy} = await manage()
  const view = async platform => (await request('/v1/auth/providers', {
    'X-Xijie-Platform':platform, 'X-Xijie-Login-Version':'2', 'X-Xijie-Market':'global',
  })).meta.loginPolicy
  for (const channel of policy.channels) {
    channel.enabled = ['account','google','guest'].includes(channel.id)
    if (channel.id === 'google') channel.platforms = ['android']
  }
  policy.resetEnabled = false
  await manage({expectedRevision:0,actor:'operator',policy})
  assert.deepEqual((await view('android')).promotedChannels, ['google','account'])
  assert.deepEqual((await view('ios')).promotedChannels, ['account'])
  assert.deepEqual((await view('ios')).channels, ['account','guest'])
  await manage({expectedRevision:1,actor:'operator',policy:{...policy,preferred:'account'}})
  const manual = await view('android')
  assert.equal(manual.preferred, 'account')
  assert.equal(manual.promotedChannels, undefined)
})

test('publishing cannot strand an account behind a login channel it never used',async t=>{
  const {store,manage}=await setup(t)
  const digest=()=>createHash('sha256').update(randomUUID()).digest('hex')
  const principal={issuer:'https://id.example.test/oidc',subject:randomUUID(),authenticatedAt:new Date(),authenticationTimeVerified:true}
  async function signIn(password) {
    const browserHash=digest(),stateHash=digest(),claimId=randomUUID(),id=randomUUID()
    await store.begin({id,browserHash,stateHash,password,key:(password?'password:':'sms:')+randomUUID(),purpose:'sign_in',
      sessionHash:null,nonce:digest(),verifier:digest(),authorizationUrl:'https://id.example.test/oidc/auth',expiresAt:new Date(Date.now()+60000)})
    assert(await store.claim({browserHash,stateHash,claimId}))
    assert(await store.finish({browserHash,attemptId:id,claimId,sessionHash:digest(),principal}))
  }
  await signIn(false)
  const {policy}=await manage()
  policy.channels.find(c=>c.id==='sms').enabled=false
  const input={expectedRevision:0,policy,actor:'manager'}
  await manage(input,409)
  assert.equal((await manage()).revision,0)
  await signIn(true)
  assert.equal((await manage(input)).revision,1)
})

test('only the private management principal can publish, updates serialize and rollback creates a new version',async t=>{
  const {base,auth,internal,request,manage,token,capabilities}=await setup(t)
  await request(internal,{},undefined,404)
  await request(internal,{Authorization:'Bearer '+token,Origin:'http://127.0.0.1'},undefined,404)
  await request(internal,{Authorization:'Bearer '+randomBytes(32).toString('hex')},{},404)
  await auth('desktop','providers',undefined,400)
  const state=await manage()
  assert.equal(state.revision,0)
  assert.deepEqual(state.history,[])
  assert.equal((await auth('web','providers')).meta,undefined)
  assert.deepEqual(state.availability.apple,[]) // enabled in env, no connector
  assert.deepEqual(state.availability.wechat,[]) // connector, disabled in env
  const {policy}=state
  const publish=(changes,code=400)=>manage({expectedRevision:0,actor:'operator',policy:{...policy,...changes}},code)
  await publish({registration:'invite'})
  await publish({extra:true})
  await publish({channels:[...policy.channels.slice(1),policy.channels[1]]})
  await publish({channels:policy.channels.map(c=>c.id==='apple'?{...c,enabled:true,platforms:['web']}:c)})
  await publish({channels:policy.channels.map(c=>({...c,enabled:c.id==='guest'})),resetEnabled:false})
  await publish({maintenance:true,channels:policy.channels.map(c=>c.id==='guest'?{...c,enabled:false}:c)})
  assert.equal((await manage()).revision,0)
  policy.registration='closed'
  policy.preferred='google'
  policy.channels.find(c=>c.id==='google').platforms=['android']
  policy.channels.find(c=>c.id==='sms').platforms=['web']
  policy.channels.reverse()
  const update={expectedRevision:0,actor:'owner',policy}
  const results=await Promise.all([update,update].map(async body=>{
    const res=await fetch(base+internal,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(body)})
    return res.status
  }))
  assert.deepEqual(results.sort(),[200,409])
  const view=async platform=>(await auth(platform,'providers')).meta.loginPolicy
  assert.deepEqual((await view('web')).channels,['guest','password','sms'])
  assert.deepEqual((await view('android')).channels,['guest','google','password'])
  assert.deepEqual((await view('ios')).channels,['guest','password'])
  assert.equal((await view('ios')).preferred,'auto')
  assert.equal((await view('android')).preferred,'google')
  assert.equal((await auth('android','password-policy')).data.smsEnabled,false)
  assert.equal((await auth('web','password-policy')).data.smsEnabled,true)
  const signIn={purpose:'sign_in',dial:'+1',phone:'6505550123'}
  await auth('android','sms-challenges',signIn,503)
  await auth('web','attempts',{client:'web',purpose:'sign_in'},503)
  await auth('web','attempts',{client:'web',purpose:'sign_in',provider:'google'},503)
  capabilities.targets=[]
  assert.equal((await view('android')).channels.includes('google'),false)
  capabilities.targets=['google']
  await manage({expectedRevision:1,actor:'operator',policy:{...policy,maintenance:true}})
  assert.deepEqual((await view('android')).channels,['guest'])
  await auth('web','password-attempts',{...signIn,password:'fixture'},503)
  await auth('web','password-challenges',{...signIn,purpose:'reset'},503)
  assert.equal((await auth('web','password-policy')).data.resetEnabled,false)
  const rollback=await manage({expectedRevision:2,actor:'operator',rollbackRevision:0})
  assert.equal(rollback.revision,3)
  assert.deepEqual(rollback.history.map(v=>v.revision),[3,2,1,0])
  assert.equal((await view('android')).registration,'open')
  assert.equal((await view('web')).maintenance,false)
})
