import assert from 'node:assert/strict'
import { generateKeyPairSync, randomUUID, verify } from 'node:crypto'
import fs from 'node:fs/promises'
import { resolve } from 'node:path'
import test from 'node:test'
import { createFcmSender } from '../dist/fcm.js'

// The test key exists only in this process. All file and HTTP access below is mocked.
const { publicKey, privateKey } = generateKeyPairSync('rsa', {modulusLength:2048})
const file = resolve('unused-synthetic-service-account.json')
const env = { FCM_ENABLED:'true', FCM_SERVICE_ACCOUNT_FILE:file, FCM_BASE_URL:'https://unused.invalid/' }
const account = {
  type:'service_account', project_id:'test-project', private_key_id:'fixture',
  client_email:'test@test-project.iam.gserviceaccount.com',
  private_key:privateKey.export({type:'pkcs8',format:'pem'}).toString(),
  token_uri:'https://unused.invalid/token',
}
const oauth = 'https://oauth2.googleapis.com/token'
const push = 'https://fcm.googleapis.com/v1/projects/test-project/messages:send'
const input = { token:'fixture-registration-token', bindingId:randomUUID(), deliveryId:randomUUID() }
const grant = (n=1, seconds=3600) => Response.json({access_token:'fixture-'+n,token_type:'Bearer',expires_in:seconds})
const success = () => Response.json({name:'projects/test-project/messages/example'})
const error = (status, code) => Response.json({error:{
  message:'do not expose this diagnostic', details:[{'@type':'type.googleapis.com/google.firebase.fcm.v1.FcmError',errorCode:code}],
}},{status})

async function adapter(t, respond) {
  t.mock.method(fs,'readFile',async path=>{assert.equal(path,file);return JSON.stringify(account)})
  const requests = []
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    requests.push({url,init})
    return respond(url,init)
  })
  const send = await createFcmSender(env)
  return {send,requests}
}

test('off by default, invalid worker configuration is sanitized and never connects',async t=>{
  const disk=t.mock.method(fs,'readFile',async()=>{throw Error('private path: '+file)})
  const http=t.mock.method(globalThis,'fetch',async()=>{throw Error('unexpected network')})
  assert.equal(await createFcmSender({}),undefined)
  assert.equal(await createFcmSender({...env,FCM_ENABLED:'false'}),undefined)
  const invalid={name:'Error',message:'Invalid FCM configuration'}
  await assert.rejects(createFcmSender({...env,FCM_ENABLED:'yes'}),invalid)
  await assert.rejects(createFcmSender({...env,FCM_SERVICE_ACCOUNT_FILE:'relative.json'}),invalid)
  assert.equal(disk.mock.callCount(),0)
  await assert.rejects(createFcmSender(env),invalid)
  for(const bad of [{type:'authorized_user'},{project_id:'test-project/extra'},{private_key:'not a key'}]){
    disk.mock.mockImplementation(async()=>JSON.stringify({...account,...bad}))
    await assert.rejects(createFcmSender(env),invalid)
  }
  assert.equal(http.mock.callCount(),0)
})

test('signed Google OAuth grant uses fixed endpoints, limited scope and only opaque wakeup identifiers',async t=>{
  let time=1_795_000_000_000, grants=0
  t.mock.method(Date,'now',()=>time)
  const {send,requests}=await adapter(t,url=>url===oauth?grant(++grants,120):success())
  assert.equal(await send({...input,accountId:randomUUID(),text:'never send this',notification:{title:'private'}}),'sent')
  time+=59999
  assert.equal(await send(input),'sent')
  time++
  assert.equal(await send(input),'sent')
  assert.deepEqual(requests.map(r=>r.url),[oauth,push,push,oauth,push])
  for(const {init} of requests){
    assert.equal(init.method,'POST')
    assert.equal(init.redirect,'error')
    assert.equal(init.cache,'no-store')
  }
  const form=requests[0].init.body
  assert.equal(form.get('grant_type'),'urn:ietf:params:oauth:grant-type:jwt-bearer')
  const [header,claims,signature]=form.get('assertion').split('.')
  const parse=value=>JSON.parse(Buffer.from(value,'base64url').toString())
  assert.deepEqual(parse(header),{alg:'RS256',typ:'JWT',kid:account.private_key_id})
  assert.deepEqual(parse(claims),{iss:account.client_email,scope:'https://www.googleapis.com/auth/firebase.messaging',
    aud:oauth,iat:1795000000,exp:1795000300})
  assert(verify('RSA-SHA256',Buffer.from(header+'.'+claims),publicKey,Buffer.from(signature,'base64url')))
  const {token,bindingId,deliveryId}=input
  for(const {init} of requests.filter(r=>r.url===push)){
    assert.deepEqual(JSON.parse(init.body),{message:{token,data:{bindingId,deliveryId},android:{priority:'HIGH',ttl:'60s'}}})
  }
  assert.equal(requests[1].init.headers.Authorization,'Bearer fixture-1')
  assert.equal(requests[4].init.headers.Authorization,'Bearer fixture-2')
})

test('one 401 refresh retries the exact delivery and never loops',async t=>{
  let grants=0,sends=0
  const {send,requests}=await adapter(t,url=>url===oauth?grant(++grants):++sends===2?success():error(401,'UNAUTHENTICATED'))
  assert.equal(await send(input),'sent')
  assert.equal(requests[1].init.body,requests[3].init.body)
  assert.equal(requests[3].init.headers.Authorization,'Bearer fixture-2')
  assert.equal(await send(input),'failed')
  assert.deepEqual([grants,sends],[3,4])
})

test('only explicit FCM unregistration revokes a device, transport and quota errors are retryable',async t=>{
  let respond
  const {send}=await adapter(t,url=>url===oauth?grant():respond())
  for(const [status,code,result] of [[404,'UNREGISTERED','revoked'],[404,'NOT_FOUND','failed'],[403,'SENDER_ID_MISMATCH','failed'],
    [400,'INVALID_ARGUMENT','failed'],[408,'TIMEOUT','retry'],[429,'QUOTA_EXCEEDED','retry'],[500,'INTERNAL','retry'],[503,'UNAVAILABLE','retry']]){
    respond=()=>error(status,code)
    assert.equal(await send(input),result)
  }
  respond=()=>Response.json({error:{details:[{errorCode:'UNREGISTERED'}]}},{status:404})
  assert.equal(await send(input),'failed')
  respond=()=>{throw Error('network '+input.token)}
  assert.equal(await send(input),'retry')
})

test('invalid input, malformed grants and OAuth failures never reach the send endpoint',async t=>{
  let respond
  const {send,requests}=await adapter(t,()=>respond())
  for(const invalid of [{token:'two words'},{bindingId:'not a UUID'},{deliveryId:null}]){
    assert.equal(await send({...input,...invalid}),'failed')
  }
  assert.equal(requests.length,0)
  respond=()=>error(503,'UNAVAILABLE')
  assert.equal(await send(input),'retry')
  respond=()=>error(400,'INVALID_GRANT')
  assert.equal(await send(input),'failed')
  respond=()=>Response.json({access_token:'bad\nheader',token_type:'Bearer',expires_in:3600})
  assert.equal(await send(input),'failed')
  assert.deepEqual(requests.map(r=>r.url),[oauth,oauth,oauth])
})

test('concurrent calls share the exchange and one cancellation leaves the other delivery intact',async t=>{
  let release
  const waiting=new Promise(done=>{release=done})
  const {send,requests}=await adapter(t,url=>url===oauth?waiting:success())
  const stop=new AbortController()
  const one=send(input,stop.signal), two=send({...input,deliveryId:randomUUID()})
  stop.abort()
  assert.equal(await one,'retry')
  assert.equal(requests[0].init.signal.aborted,false)
  release(grant())
  assert.equal(await two,'sent')
  assert.deepEqual(requests.map(r=>r.url),[oauth,push])
})

test('a 15-second deadline also interrupts a stalled OAuth exchange',async t=>{
  const deadline=new AbortController()
  const timeout=t.mock.method(AbortSignal,'timeout',ms=>{assert.equal(ms,15000);return deadline.signal})
  const {send,requests}=await adapter(t,(_url,{signal})=>new Promise((_,reject)=>{
    signal.addEventListener('abort',()=>reject(Error('aborted')),{once:true})
  }))
  const pending=send(input)
  deadline.abort()
  assert.equal(await pending,'retry')
  assert.equal(timeout.mock.callCount(),1)
  assert.equal(requests.length,1)
  assert.equal(requests[0].init.signal.aborted,true)
})

test('a canceled lease aborts the send after 401 refresh without starting a second deadline',async t=>{
  const stop=new AbortController(),deadline=new AbortController()
  const timeout=t.mock.method(AbortSignal,'timeout',()=>deadline.signal)
  let sends=0
  const {send,requests}=await adapter(t,(url,{signal})=>{
    if(url===oauth)return grant()
    if(++sends===1)return error(401,'UNAUTHENTICATED')
    return new Promise((_,reject)=>{
      signal.addEventListener('abort',()=>reject(Error('aborted')),{once:true})
      stop.abort()
    })
  })
  assert.equal(await send(input,stop.signal),'retry')
  assert.equal(timeout.mock.callCount(),1)
  assert.deepEqual(requests.map(r=>r.url),[oauth,push,oauth,push])
  assert.equal(requests[3].init.signal.aborted,true)
})
