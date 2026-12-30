import 'reflect-metadata'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID as id} from 'node:crypto'
import {readFile,readdir} from 'node:fs/promises'
import {SignedDataVerifier,Environment} from '@apple/app-store-server-library'
import pg from 'pg'
import {GiftsStore} from '../dist/store.js'
import {CommerceStore} from '../dist/commerce.js'
import {AppStore} from '../dist/app-store.js'
import {GiftsDataRights} from '../dist/data-rights.js'
import {createGiftsApp} from '../dist/http.js'
import {GiftsError} from '../dist/contracts.js'
import {readAppStoreConfig,appStoreBundle} from '../dist/app-store-provider.js'
import {validateGiftCommerceReferences} from '../../../../deploy/recovery/gifts-commerce.mjs'

const offer = {productId:'postage_40',currency:'SGD',amount:299}
const payment = {signedTransaction:'fixture.device.payload'}
const note = {signedPayload:'fixture.server.notification'}

async function setup(t) {
  const connectionString = process.env.XIJIE_TEST_DATABASE_URL
  assert.ok(connectionString)
  const schema = 'apple_'+id().replaceAll('-','')
  const admin = new pg.Pool({connectionString})
  await admin.query('CREATE SCHEMA '+schema)
  const pool = new pg.Pool({connectionString,options:'-c search_path='+schema})
  t.after(async () => {
    await pool.end()
    await admin.query('DROP SCHEMA '+schema+' CASCADE')
    await admin.end()
  })
  const directory = new URL('../db/',import.meta.url)
  for (const n of (await readdir(directory)).filter(n => /^\d+_.+\.sql$/.test(n)).sort())
    await pool.query(await readFile(new URL(n,directory),'utf8'))
  const account=id(), other=id(), sid=id(), request=id(), worldId=id()
  const deps={
    async account(accountId) {return {accountId,status:'active',accessVersion:1,giftStorage:{allowed:true,authorizationVersion:1}}},
    async person(accountId,id) {return {id,accountId,displayName:'Local',worldId,version:1,worldVersion:1,accessVersion:1,status:'active',audience:'person'}},
    async ensure(a,personId) {return {id:id(),personId}},
    async session(cookie,expected) {
      if(cookie!=='fixture=yes'||expected!==sid) throw new GiftsError(401,'UNAUTHORIZED')
      return {accountId:account,sessionId:sid}
    },
    async dataRequest() {return {accountId:account,requestId:request,kind:'delete_account',scope:'account_data',status:'processing',accountStatus:'deletion_pending'}},
  }
  const gifts = new GiftsStore(pool,deps,{financialRetention:{version:'fixture',days:10}})
  await gifts.seedCatalog()
  const envelope = {notificationType:'ONE_TIME_CHARGE',notificationUUID:id(),signedDate:Date.now(),
    data:{bundleId:appStoreBundle,appAppleId:1234567,environment:'Sandbox',signedTransactionInfo:'fixture.nested.payload'}}
  const state = {
    signed:{bundleId:appStoreBundle,productId:offer.productId,environment:'Sandbox',type:'Consumable',quantity:1,
      transactionId:'2000000001234567',originalTransactionId:'2000000001234567',inAppOwnershipType:'PURCHASED',
      transactionReason:'PURCHASE',purchaseDate:Date.now(),signedDate:Date.now(),price:offer.amount*10,currency:'SGD',storefront:'SGP'},
    current:{},envelope,calls:0,
  }
  // Only this test supplies decoded provider facts. The HTTP client cannot.
  const config={mode:'Sandbox',appId:1234567,purchasesEnabled:true,amount:offer.amount,
    testAccounts:new Set([account,other]),provider:{
      async transaction(s){assert.match(s,/^fixture\.(device|nested)\.payload$/);return state.signed},
      async notification(s){assert.equal(s,note.signedPayload);return envelope},
      async current(n){assert.equal(n,state.signed.transactionId);state.calls++;return {...state.signed,...state.current}},
    }}
  const store = new AppStore(gifts,config)
  await store.initialize()
  const begin = async () => {
    const intent=await store.intent(account,id(),offer)
    state.signed.appAccountToken=intent.appAccountToken
    return intent
  }
  const pay=()=>store.purchase(account,payment), notify=()=>store.notification(note)
  const revoke=()=>{
    state.current={revocationDate:Date.now(),signedDate:Date.now()+2,revocationType:'REFUND_FULL',revocationPercentage:100000}
    envelope.notificationType='REFUND'
  }
  const balance=async ()=>(await gifts.wallet(account)).balances.reduce((n,b)=>n+b.availableUnits,0)
  const recover=(edit=(_s,v)=>v)=>validateGiftCommerceReferences({
    async query(target,sql) {
      if(target.domain==='identity')return [{id:request,account_id:account,kind:'delete_account',scope:'account_data'}]
      const local=sql.replaceAll("table_schema='public'","table_schema='"+schema+"'").replaceAll('public.',schema+'.')
      return edit(sql,JSON.parse(JSON.stringify((await pool.query(local)).rows)))
    },
  },[{domain:'gifts'},{domain:'identity'}])
  return {pool,gifts,store,account,other,sid,request,config,begin,pay,notify,revoke,balance,recover,state}
}

test('App Store is fail-closed without explicit credentials, retention and approval',async()=>{
  assert.equal(readAppStoreConfig({}),undefined)
  assert.throws(()=>readAppStoreConfig({GIFTS_APP_STORE_PURCHASES_ENABLED:'true'}))
  const base={GIFTS_APP_STORE_ENABLED:'true',GIFTS_APP_STORE_ENVIRONMENT:'Production',GIFTS_APP_STORE_APP_ID:'123',
    GIFTS_APP_STORE_BUNDLE_ID:appStoreBundle,GIFTS_APP_STORE_PRODUCT_ID:offer.productId,GIFTS_APP_STORE_PRICE_SGD_CENTS:'299',
    GIFTS_APP_STORE_ISSUER_ID:id(),GIFTS_APP_STORE_KEY_ID:'EXAMPLE123',GIFTS_APP_STORE_PURCHASES_ENABLED:'true',
    GIFTS_FINANCIAL_RETENTION_POLICY_VERSION:'fixture',GIFTS_FINANCIAL_RETENTION_DAYS:'10'}
  assert.throws(()=>readAppStoreConfig(base),/approval/)
  for (const [mode,other] of [['Sandbox','live'],['Production','test']]) {
    assert.throws(()=>readAppStoreConfig({...base,GIFTS_APP_STORE_ENVIRONMENT:mode,
      GIFTS_GOOGLE_PLAY_PAYMENTS_ENABLED:'true',GIFTS_GOOGLE_PLAY_VERIFICATION_MODE:other}),/matching wallet/)
  }
  for(const mode of ['LocalTesting','Xcode','Sandbox','test',''])assert.throws(()=>readAppStoreConfig({...base,GIFTS_APP_STORE_ENVIRONMENT:mode}))
  const verifier=new SignedDataVerifier([],true,Environment.SANDBOX,appStoreBundle,123)
  await assert.rejects(verifier.verifyAndDecodeTransaction(payment.signedTransaction))
  await assert.rejects(verifier.verifyAndDecodeNotification(note.signedPayload))
})

test('both native stores pin one wallet mode across startup races and backup verification',async t=>{
  const f=await setup(t)
  const enroll = mode=>f.pool.query("INSERT INTO play_environment(mode,package_name,key_id) VALUES($1,$2,$3)",[mode,appStoreBundle,'a'.repeat(64)])
  await assert.rejects(enroll('live'),{code:'23514'})
  await enroll('test')
  await assert.rejects(f.pool.query("UPDATE play_environment SET mode='live'"),{code:'23514'})
  await assert.rejects(f.pool.query("UPDATE app_store_environment SET mode='Production'"),{code:'23514'})
  const mixed = (s,rows)=>s.includes('public.play_environment')?[{mode:'live',package_name:appStoreBundle}]:rows
  await assert.rejects(f.recover(mixed), /App Store purchase and ledger differ/)
  await f.pool.query('DELETE FROM play_environment; DELETE FROM app_store_environment')
  const tx=await f.pool.connect()
  try {
    await tx.query('BEGIN')
    await tx.query("INSERT INTO play_environment(mode,package_name,key_id) VALUES('live',$1,$2)",[appStoreBundle,'b'.repeat(64)])
    const pending = assert.rejects(f.store.initialize(),{code:'23514'})
    await tx.query('COMMIT')
    await pending
    assert.equal((await f.pool.query('SELECT 1 FROM app_store_environment')).rowCount,0)
    await new AppStore(f.gifts,{...f.config,mode:'Production'}).initialize()
  } finally {
    await tx.query('ROLLBACK')
    tx.release()
  }
})

test('concurrent app, server and interrupted delivery reach one order and one wallet credit',async t=>{
  const f=await setup(t)
  const intent=await f.begin()
  assert.notEqual(intent.appAccountToken,f.account)
  assert.equal((await f.begin()).appAccountToken,intent.appAccountToken)
  const [paid,,again]=await Promise.all([f.pay(),f.notify(),f.pay(),f.notify()])
  assert.deepEqual(paid,again)
  assert.equal(paid.status,'credited')
  assert.equal(await f.balance(),40)
  assert.equal((await f.recover()).orderCount,1)
  await assert.rejects(f.recover((s,rows)=>s.includes('public.app_store_purchases')?[]:rows))
  const order=await new CommerceStore(f.gifts).get(f.account,paid.orderId)
  assert.equal(order.channel,'app-store')
  assert.equal(order.appStoreStatus,'ready')
  assert.equal(JSON.stringify(order).includes(intent.appAccountToken),false)
  assert.equal((await f.store.refundTarget(f.account,paid.orderId)).transactionId,paid.transactionId)
  await assert.rejects(f.store.refundTarget(f.other,paid.orderId),{code:'NOT_FOUND'})
  f.revoke()
  await Promise.all([f.notify(),f.pay(),f.notify()])
  assert.equal(await f.balance(),0)
  assert.equal((await f.pay()).status,'refunded')
  assert.equal((await f.recover()).refundCount,1)
  await assert.rejects(f.store.refundTarget(f.account,paid.orderId),{code:'NOT_FOUND'})
  const rights=new GiftsDataRights(f.gifts)
  await rights.preflight(f.account,f.request)
  await rights.erase(f.account,f.request)
  await f.notify()
  await assert.rejects(f.pay(),{code:'APP_STORE_ACCOUNT_CHANGED'})
  for(const table of ['app_store_purchases','app_store_bindings','app_store_intents','asset_lots'])
    assert.equal((await f.pool.query('SELECT * FROM '+table)).rowCount,0)
  assert.equal((await f.recover()).orderCount,0)
})

test('intent price, account, origin, environment and current Apple facts are independent checks',async t=>{
  const f=await setup(t)
  await assert.rejects(f.store.intent(f.account,id(),{...offer,amount:1}),{code:'APP_STORE_PRICE_CHANGED'})
  await assert.rejects(f.store.intent(f.account,id(),{...offer,accountId:f.other}))
  await f.begin()
  await assert.rejects(f.store.purchase(f.other,payment),{code:'APP_STORE_ACCOUNT_CHANGED'})
  assert.equal(f.state.calls,0)
  await assert.rejects(f.store.purchase(f.account,{...payment,amount:1}))
  for(const facts of [{environment:'Production'},{environment:'Xcode'},{bundleId:'invalid'},{currency:'USD'},
    {storefront:'USA'},{price:2991},{quantity:2},{transactionReason:'RENEWAL'},{type:'Non-Consumable'},
    {transactionId:'2'},{appAccountToken:id()},{inAppOwnershipType:'FAMILY_SHARED'},{purchaseDate:Date.now()+86400000},
    {signedDate:0},{productId:'other'},{price:7000},{revocationDate:1}]) {
    f.state.current=facts
    await assert.rejects(f.pay(),{code:'APP_STORE_EVIDENCE_INVALID'})
  }
  f.state.envelope.data.bundleId='invalid'
  await assert.rejects(f.notify(),{code:'APP_STORE_EVIDENCE_INVALID'})
  assert.equal(await f.balance(),0)
  await assert.rejects(new AppStore(f.gifts,{...f.config,mode:'Production'}).initialize(),{code:'APP_STORE_UNAVAILABLE'})
  await f.pool.query('UPDATE app_store_environment SET recovery_blocked=true')
  await assert.rejects(f.pay(),{code:'APP_STORE_UNAVAILABLE'})
})

test('refund before phone delivery, old signed receipts, partial refunds and reversal never duplicate grants',async t=>{
  const f=await setup(t)
  await f.begin()
  f.revoke()
  await f.notify()
  assert.equal((await f.pay()).status,'refunded')
  f.state.current={}
  assert.equal((await f.pay()).status,'refunded')
  f.state.current={signedDate:Date.now()+30}
  assert.equal((await f.pay()).status,'review')
  f.state.signed.transactionId=f.state.signed.originalTransactionId='2000000001234568'
  f.state.current={revocationPercentage:50000,revocationType:'REFUND_PRORATED',revocationDate:Date.now(),signedDate:Date.now()+5}
  assert.equal((await f.pay()).status,'review')
  assert.equal(await f.balance(),0)
  assert.equal((await f.recover()).orderCount,0)
})

test('checkout policy rechecks a key replay but leaves old deliveries and refunds available',async t=>{
  const f=await setup(t), key=id()
  let paused=true, accepted=0
  f.config.checkout={
    async available(pool,account,amount){
      assert.equal(pool,f.pool)
      assert.equal(account,f.account)
      assert.equal(amount,offer.amount)
      return !paused
    },
    async admit(db,account,amount,replay){
      assert.equal(account,f.account)
      assert.equal(amount,offer.amount)
      const prior=await db.query('SELECT 1 FROM app_store_intents WHERE account_id=$1 AND acceptance_key=$2',[account,key])
      assert.equal(replay,prior.rowCount===1)
      if(paused)throw new GiftsError(503,'PURCHASE_UNAVAILABLE')
      if(!replay)accepted++
    },
  }
  const attempt=()=>f.store.intent(f.account,key,offer)
  assert.deepEqual(await f.store.catalog(f.account),[])
  await assert.rejects(attempt(),{code:'PURCHASE_UNAVAILABLE'})
  assert.equal((await f.pool.query('SELECT * FROM app_store_bindings')).rowCount,0)
  paused=false
  assert.equal((await f.store.catalog(f.account)).length,1)
  const [a,b]=await Promise.all([attempt(),attempt()])
  assert.deepEqual(a,b)
  assert.equal(accepted,1)
  f.state.signed.appAccountToken=a.appAccountToken
  paused=true
  await assert.rejects(attempt(),{code:'PURCHASE_UNAVAILABLE'})
  const paid=await f.pay()
  assert.equal(paid.status,'credited')
  assert.deepEqual(await f.pay(),paid)
  assert.equal(await f.balance(),40)
  f.revoke()
  await f.notify()
  assert.equal(await f.balance(),0)
})

test('catalog can pause new orders without abandoning confirmed purchases at the earlier price',async t=>{
  const f=await setup(t)
  await f.begin()
  f.config.purchasesEnabled=false
  f.config.amount=399
  assert.deepEqual(await f.store.catalog(f.account),[])
  await assert.rejects(f.store.intent(f.account,id(),offer))
  assert.equal((await f.pay()).status,'credited')
  assert.equal(await f.balance(),40)
})

test('delivery failure after an Apple refund recaptures only spent units, including after erasure',async t=>{
  const f=await setup(t)
  await f.begin()
  await f.pay()
  await f.gifts.send(f.account,id(),{personId:id(),giftId:'flowers',catalogVersion:1,quantity:1,source:'trial',note:'Test'})
  assert.equal(await f.balance(),37)
  await f.pool.query('UPDATE gift_deliveries SET scheduled_arrival_at=created_at')
  await f.pool.query("UPDATE gifts_jobs SET retry_at=CASE WHEN kind='deliver' THEN clock_timestamp()-interval '1 second' ELSE clock_timestamp()+interval '1 hour' END")
  const job=await f.gifts.claim()
  assert.equal(job.kind,'deliver')
  f.revoke()
  await Promise.all([f.notify(),f.notify()])
  assert.equal(await f.balance(),0)
  const rights=new GiftsDataRights(f.gifts)
  await assert.rejects(rights.preflight(f.account,f.request),{code:'FINANCIAL_RECONCILIATION_REQUIRED'})
  const shortfall=async()=> (await f.pool.query('SELECT shortfall_units FROM app_store_purchases')).rows[0].shortfall_units
  assert.equal(await shortfall(),3)
  await f.recover()
  f.gifts.dependencies.person=async()=>{throw new GiftsError(404,'NOT_FOUND')}
  await Promise.all([f.gifts.run(job),f.gifts.run(job)])
  assert.equal(await shortfall(),0)
  await f.notify()
  assert.equal(await f.balance(),0)
  assert.equal((await f.recover()).refundCount,1)
  await rights.preflight(f.account,f.request)
  await rights.erase(f.account,f.request)
  await f.recover()
})

test('HTTP checkout binds the session, rejects untrusted fields and leaves refunds to Apple',async t=>{
  const f=await setup(t)
  const app=await createGiftsApp({webOrigin:'https://shop.test',appStore:f.config},f.gifts)
  t.after(()=>app.close())
  await app.listen(0,'127.0.0.1')
  const base=(await app.getUrl())+'/v1/'
  const call=async(path,body,headers={})=>fetch(base+path,{method:body?'POST':'GET',headers:{
    cookie:'fixture=yes',origin:'https://shop.test','X-Xijie-Expected-Session':f.sid,
    'content-type':'application/json','Idempotency-Key':id(),...headers},body:body?JSON.stringify(body):undefined})
  const products=await (await call('app-store/products')).json()
  assert.deepEqual(products.data,[{...offer,units:40}])
  assert.equal((await call('app-store/intents',offer,{origin:'https://other.test'})).status,403)
  assert.equal((await call('app-store/intents',offer,{'X-Xijie-Expected-Session':id()})).status,401)
  const key={'Idempotency-Key':id()}
  const data=async(path,body,k)=> (await (await call(path,body,k)).json()).data
  const intent=await data('app-store/intents',offer,key)
  assert.deepEqual(await data('app-store/intents',offer,key),intent)
  f.state.signed.appAccountToken=intent.appAccountToken
  assert.equal((await call('app-store/purchases',{...payment,accountId:f.account})).status,422)
  const paid=await data('app-store/purchases',payment)
  const path='orders/'+paid.orderId
  const order=await data(path)
  assert.equal(order.appStoreStatus,'ready')
  assert.equal(order.status,'fulfilled')
  assert.equal((await call(path+'/refunds',{})).status,409)
  const target=await data('app-store/'+path+'/refund-target',{})
  assert.equal(target.transactionId,paid.transactionId)
  f.revoke()
  assert.equal((await call('callbacks/payments/app-store',note,{cookie:'',origin:''})).status,200)
  const refunded=await data(path)
  assert.equal(refunded.appStoreStatus,'refunded')
  assert.equal(refunded.status,'refunded')
  assert.equal(await f.balance(),0)
})
