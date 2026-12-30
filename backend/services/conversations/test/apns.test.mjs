import assert from 'node:assert/strict'
import {test} from 'node:test'
import {generateKeyPairSync, randomBytes, randomUUID, verify} from 'node:crypto'
import {mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createApnsSender} from '../dist/apns.js'
import {apnsTokenKey, pushTokenKey} from '../dist/chat-push.js'

const delivery=()=>({token:randomBytes(32).toString('hex'),bindingId:randomUUID(),deliveryId:randomUUID()})

test('APNs never shares a queue key with Firebase or another Apple environment', () => {
  const env={FCM_ENABLED:'true',APNS_ENABLED:'true',APNS_ENVIRONMENT:'sandbox',XIJIE_PUSH_TOKEN_KEY:randomBytes(32).toString('hex')}
  const staged=apnsTokenKey(env)
  assert.equal(staged.length,32)
  assert.notDeepEqual(staged,pushTokenKey(env))
  assert.notDeepEqual(staged,apnsTokenKey({...env,APNS_ENVIRONMENT:'production'}))
  for(const cfg of [{APNS_ENABLED:'false'},{APNS_ENVIRONMENT:'test'},{XIJIE_PUSH_TOKEN_KEY:''}])
    assert.equal(apnsTokenKey({...env,...cfg}),undefined)
})

test('APNs sends only a localized alert and two opaque IDs, scoped to the configured environment',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'elynear-test-apns-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  // Disposable, non-Apple fixture key. All requests terminate in the test transport.
  const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'P-256'})
  const file=join(dir,'fixture.pem')
  await writeFile(file,privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600})
  const env={APNS_ENABLED:'true',APNS_ENVIRONMENT:'sandbox',APNS_TEAM_ID:'TEST123456',APNS_KEY_ID:'SYNTHETIC1',APNS_KEY_FILE:file}
  assert.equal(await createApnsSender({}),undefined)
  for(const bad of [{APNS_ENVIRONMENT:'dev'},{APNS_KEY_FILE:'relative'},{APNS_TEAM_ID:'bad'},{APNS_KEY_ID:''}]){
    await assert.rejects(createApnsSender({...env,...bad}),/Invalid APNs configuration/)
  }
  for(const mode of ['production','sandbox']){
    const calls=[],input=delivery()
    let reply={status:200}
    const sender=await createApnsSender({...env,APNS_ENVIRONMENT:mode},async(...args)=>{ calls.push(args);return reply })
    t.after(()=>sender.close())
    assert.equal(await sender({...input,token:'not a device'}),'failed')
    assert.equal(await sender({...input,deliveryId:'changed'}),'failed')
    assert.equal(await sender(input,AbortSignal.abort()),'retry')
    assert.equal(calls.length,0)
    assert.equal(await sender(input),'sent')
    const [endpoint,headers,body]=calls[0]
    assert.equal(endpoint,mode==='sandbox'?'https://api.sandbox.push.apple.com':'https://api.push.apple.com')
    assert.equal(headers[':path'],'/3/device/'+input.token)
    assert.equal(headers['apns-topic'],'app.elysium.xijie')
    assert.equal(headers['apns-expiration'],'0')
    assert.deepEqual(JSON.parse(body),{aps:{alert:{'loc-key':'CHAT_REPLY'},sound:'default'},bindingId:input.bindingId,deliveryId:input.deliveryId})
    const [head,claims,sig]=headers.authorization.slice(7).split('.')
    assert.deepEqual(JSON.parse(Buffer.from(head,'base64url')), {alg:'ES256',kid:env.APNS_KEY_ID})
    assert.equal(JSON.parse(Buffer.from(claims,'base64url')).iss,env.APNS_TEAM_ID)
    assert.ok(verify('sha256',Buffer.from(head+'.'+claims),{key:publicKey,dsaEncoding:'ieee-p1363'},Buffer.from(sig,'base64url')))
    for(const [status,reason,expected] of [[410,'Unregistered','revoked'],[403,'InvalidProviderToken','failed'],
      [400,'DeviceTokenNotForTopic','failed'],[429,'TooManyRequests','retry'],[503,'ServiceUnavailable','defer'],
      [403,'ExpiredProviderToken','retry']]){
      reply={status,reason}
      assert.equal(await sender(input),expected)
      assert.equal(calls.at(-1)[1].authorization,headers.authorization)
    }
  }
})
