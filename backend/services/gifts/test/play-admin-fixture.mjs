// Isolated database and intercepted platform for Node and browser tests.
import assert from 'node:assert/strict'
import { randomUUID, randomBytes } from 'node:crypto'
import { PlayAdminStore } from '../dist/play-admin-store.js'
import { PlayStore } from '../dist/play-store.js'
import { GiftsStore } from '../dist/store.js'
import { hash } from '../dist/contracts.js'

export async function seededPurchase(pool,operator={role:'finance',reviewer:'staff-12'}) {
  const account=randomUUID(),token=randomUUID()
  const config={provider:{mode:'test',packageName:'app.elysium.xijie',productId:'postage_40'},
    encryptionKey:randomBytes(32),amount:299,purchasesEnabled:true}
  const gifts=new GiftsStore(pool,{account:async id=>({accountId:id,status:'active'})})
  let consumption='available'
  const platform={state:'purchased',refundCount:0}
  const provider={
    voided:async()=>({items:[]}),
    inspect:async value=>({
      mode:'test',storeOrderId:'GPA.1111-2222-3333-44444',productId:'postage_40',state:platform.state,consumption,
      obfuscatedAccountId:intent.obfuscatedAccountId,purchaseFingerprint:hash(config.provider.packageName+'\0'+value),
      totalPaid:{currencyCode:'SGD',units:'2',nanos:990000000},completedAt:new Date().toISOString(),
    }),
    consume:async()=>{consumption='consumed'},
    refund:async()=>{platform.refundCount++;platform.state='refunded'},
  }
  const play=new PlayStore(gifts,config,provider)
  await play.initialize()
  await play.heartbeat()
  await play.scan()
  const intent=await play.intent(account,randomUUID(),{skuId:'postage-40',version:1})
  const {purchaseId:id}=await play.purchase(account,randomUUID(),{purchaseToken:token,intentId:intent.intentId})
  const store=new PlayAdminStore(play)
  const detail=()=>store.detail({id},operator)
  assert.equal(await play.tick(),true)
  assert.equal(await play.tick(),true)
  const paid=await detail()
  assert.equal(paid.status,'consumed',paid.error)
  assert.equal(paid.amountMinor,299)
  assert.ok(paid.creditId)
  assert.deepEqual(paid.lots,{issued:40,remaining:40,reserved:0})
  return {id,pool,account,store,detail,paid,play,platform,provider}
}

export async function deliveryScenario({pool,account}) {
  const personId=randomUUID(),worldId=randomUUID(),conversationId=randomUUID()
  const gifts=new GiftsStore(pool,{
    account:async id=>({accountId:id,status:'active',accessVersion:1,giftStorage:{allowed:true,authorizationVersion:1}}),
    person:async (owner,id)=>({id,accountId:owner,displayName:'private-addressee',worldId,version:1,worldVersion:1,accessVersion:1,status:'active',audience:'person'}),
    ensure:async (_,id)=>({id:conversationId,personId:id}),
  })
  await gifts.seedCatalog()
  await gifts.grantTrial(account,'synthetic-trial-v1:split',{postage:1,vouchers:1,inventory:{},expiresAt:new Date(Date.now()+3600000).toISOString()})
  const send=(giftId,source='trial',target=personId)=>gifts.send(account,randomUUID(),{giftId,source,personId:target,catalogVersion:1,quantity:1,note:'private-words'})
  async function settle(delivery,failed=false,ago=10){
    await pool.query("UPDATE gift_deliveries SET created_at=now()-$2*interval '1 second',scheduled_arrival_at=now()-interval '1 second' WHERE id=$1",[delivery.id,ago])
    await pool.query("UPDATE gifts_jobs SET retry_at=CASE WHEN delivery_id=$1 AND kind='deliver' THEN now()-interval '1 second' ELSE now()+interval '1 hour' END WHERE state='queued'",[delivery.id])
    const task=await gifts.claim()
    assert.equal(task.delivery_id,delivery.id)
    await gifts.settle(task,failed)
  }
  return {send,settle,personId,worldId,conversationId}
}
