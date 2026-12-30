import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import ts from 'typescript'

const source=await readFile(new URL('../src/commerce/appStore.ts',import.meta.url),'utf8')
const code=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText
const {appleOffer,appleRefund,appleStore,createApplePayments}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'))
const ctx={accountId:randomUUID(),sessionId:randomUUID()}
const bridge=call=>({getPlatform:()=> 'ios',isNativePlatform:()=>true,isPluginAvailable:n=>n==='PostageStore',nativePromise:(p,m,v)=>{
  assert.equal(p,'PostageStore');assert.equal(v.accountId,ctx.accountId);assert.equal(v.sessionId,ctx.sessionId)
  return call(m,v)
}})
const price={currency:'SGD',formattedPrice:'S$2.99',priceMicros:'2990000',units:40}
const offered={status:'ready',price:'S$2.99',amount:299}

test('iOS checks native availability and cents independently of localized text',async()=>{
  const store=bridge(async()=>offered)
  assert.equal(appleStore(store),store)
  for (const change of [{getPlatform:()=> 'android'},{getPlatform:()=> 'web'},{isNativePlatform:()=>false},
      {nativePromise:undefined},{isPluginAvailable:()=>false}]) assert.equal(appleStore({...store,...change}),undefined)
  const controller=new AbortController()
  assert.deepEqual(await appleOffer(ctx,controller.signal,store),price)
  for(const bad of [{amount:0},{amount:299.1},{amount:'299'},{price:' '},{price:'\nSGD'}])
    await assert.rejects(appleOffer(ctx,controller.signal,bridge(async()=>({...offered,...bad}))))
  controller.abort()
  assert.equal(await appleOffer(ctx,controller.signal,bridge(assert.fail)),null)
})

test('only one purchase can be in flight, a closed sheet cancels its own preparation',async()=>{
  let open,returned,starts=0
  const store=bridge(async(m,data)=>{
    if(m==='buy') {
      starts++
      assert.deepEqual(Object.keys(data).sort(),['accountId','amount','launchId','sessionId'])
      assert.equal(data.amount,299)
      open=data.launchId
      return new Promise(resolve=>{returned=resolve})
    }
    assert.equal(m,'cancel')
    assert.equal(data.launchId,open)
    returned({status:'cancelled'})
    return {}
  })
  const client=createApplePayments(ctx,store,assert.fail)
  client.activate()
  const controller=new AbortController()
  const first=client.buy(price,controller.signal)
  await client.buy(price)
  assert.equal(starts,1)
  controller.abort()
  await first
  assert.deepEqual(client.snapshot(),{phase:'idle',busy:false})
})

test('unfinished purchase recovers only in the same live UI, without a second grant or a second charge',async()=>{
  let finishes=0,buys=0
  const orderId=randomUUID()
  const client=createApplePayments(ctx,bridge(async m=>{
    if(m==='buy'){buys++;return {status:'retry'}}
    return {status:'credited',orderId}
  }),()=>{finishes++})
  client.activate()
  await client.buy(price)
  assert.equal(client.snapshot().phase,'retry')
  await client.buy(price)
  assert.equal(buys,1)
  await client.poll()
  await client.sync()
  assert.deepEqual(client.snapshot(),{phase:'consumed',busy:false,orderId})
  assert.equal(finishes,1)
  client.dismissCredit(orderId)
  assert.equal(client.snapshot().phase,'idle')
  const old=client.sync()
  client.erase()
  await old
  client.activate()
  await client.buy(price)
  assert.equal(buys,1)
  assert.equal(client.snapshot().phase,'unavailable')
})

test('an unexpected receipt, changed account or pending approval cannot look like delivery',async()=>{
  for(const [reply,phase] of [[{status:'credited',orderId:'not-an-id'},'retry'],[{status:'other'},'mismatch'],
    [{status:'pending'},'pending'],[{status:'review'},'review'],[{status:'priceChanged'},'changed']]){
    const client=createApplePayments(ctx,bridge(async()=>reply),assert.fail)
    client.activate()
    await client.buy(price)
    assert.equal(client.snapshot().phase,phase)
    assert.equal(client.snapshot().orderId,undefined)
  }
})

test('refund submission is distinct from cancellation and from confirmed refund',async()=>{
  const orderId=randomUUID()
  assert.equal(await appleRefund(ctx,orderId,bridge(async(m,data)=>{
    assert.equal(m,'refund');assert.equal(data.orderId,orderId);return {status:'requested'}
  })),true)
  assert.equal(await appleRefund(ctx,orderId,bridge(async()=>({status:'cancelled'}))),false)
  await assert.rejects(appleRefund(ctx,'invalid',bridge(assert.fail)))
  await assert.rejects(appleRefund(ctx,orderId,bridge(async()=>({status:'refunded'}))))
})
