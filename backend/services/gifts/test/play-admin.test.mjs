import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, randomBytes } from 'node:crypto'
import { mkdtemp, writeFile, unlink, rmdir, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import pg from 'pg'
import { readAdminSettings, startPlayAdmin } from '../dist/play-admin-server.js'
import { PlayAdminStore, validateCommand } from '../dist/play-admin-store.js'
import { PlayStore } from '../dist/play-store.js'
import { seededPurchase, deliveryScenario } from './play-admin-fixture.mjs'
import { hash } from '../dist/contracts.js'

const operator = { role:'finance', reviewer:'staff-12' }
const command = (purchaseId, action = 'retry', reason = 'provider_recheck') =>
  ({ id:randomUUID(), purchaseId, confirmation:purchaseId.slice(-8), action, reason, ticket:'FIN-1495',
    ...(['reject','refund'].includes(action)?{expectedRequestedAt:null}:{}) })

test('local operator gate requires the same independent financial credential and a stable reviewer',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'play-admin-')), file=join(dir,'credential')
  const secret=randomBytes(32).toString('hex')
  await writeFile(file,secret,{mode:0o600})
  t.after(async()=>{await unlink(file);await rmdir(dir)})
  const env={GIFTS_OPERATOR_ENABLED:'true',GIFTS_OPERATOR_CREDENTIAL_FILE:file,
    XIJIE_FINANCIAL_OPERATOR_TOKEN:secret,GIFTS_PLAY_ADMIN_REVIEWER:operator.reviewer}
  assert.deepEqual(readAdminSettings([],env),{port:3187,operator:{...operator,role:'viewer'}})
  assert.throws(()=>readAdminSettings([secret.toUpperCase()],env),{code:'OPERATOR_CREDENTIAL_MUST_BE_INDEPENDENT'})
  for(const bad of [{GIFTS_OPERATOR_ENABLED:'false'},{GIFTS_OPERATOR_CREDENTIAL_FILE:'relative'},
    {GIFTS_PLAY_ADMIN_ROLE:'root'},{GIFTS_PLAY_ADMIN_PORT:'443'},{GIFTS_PLAY_ADMIN_REVIEWER:'someone@example.org'},
    {XIJIE_FINANCIAL_OPERATOR_TOKEN:'0'.repeat(64)}]) assert.throws(()=>readAdminSettings([],{...env,...bad}))
})

test('commands are allowlisted and bound to operator, target confirmation and a non-PII ticket',()=>{
  const data=command(randomUUID(),'refund','customer_request')
  assert.equal(validateCommand(data,operator).reasonCode,'customer_request.FIN-1495')
  assert.throws(()=>validateCommand({...data,confirmation:'bad'},operator),{code:'CONFIRMATION_REQUIRED'})
  for(const change of [{ticket:''},{ticket:'someone@example.com'},{action:'toString'},
    {reason:'constructor'},{reviewer:'staff-12'},{amount:100},{markPaid:true},{action:'retry'},
    {expectedRequestedAt:undefined},{expectedRequestedAt:'not a date'},{expectedRequestedAt:10}]) {
    assert.throws(()=>validateCommand({...data,...change},operator),{code:'VALIDATION_FAILED'},JSON.stringify(change))
  }
  assert.throws(()=>validateCommand(data,{...operator,role:'support'}),{code:'OPERATOR_PERMISSION_REQUIRED'})
  assert.throws(()=>validateCommand(command(randomUUID(),'clear_review','platform_declined'),{...operator,role:'support'}),{code:'OPERATOR_PERMISSION_REQUIRED'})
  const retry=command(randomUUID())
  assert.equal(validateCommand(retry,{...operator,role:'support'}).action,'retry')
  assert.throws(()=>validateCommand(retry,{...operator,role:'viewer'}),{code:'OPERATOR_PERMISSION_REQUIRED'})
})

async function open(t,role='finance',delivery){
  const events=[],writes=[]
  let clock=Date.now()
  const server=await startPlayAdmin({
    delivery,list:async()=>({items:[]}),detail:async()=>{throw Error('secret-provider-token')},
    operate:async c=>{writes.push(c);return {id:c.id}},
  },{...operator,role},0,e=>events.push(e),()=>clock)
  t.after(()=>server.close())
  const {origin,loginCode}=server
  const auth={}
  const call=(path,body={},headers={})=>fetch(origin+'/api/'+path,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',...auth,...headers},body:JSON.stringify(body)})
  async function signIn(){
    const r=await call('login',{code:loginCode})
    assert.equal(r.status,200)
    const cookie=r.headers.get('set-cookie')
    assert.match(cookie,/HttpOnly/i)
    assert.match(cookie,/SameSite=Strict/i)
    auth.cookie=cookie.split(';')[0]
    auth['X-CSRF-Token']=(await r.json()).data.csrf
  }
  return {events,writes,call,signIn,origin,loginCode,advance:ms=>{clock+=ms}}
}

test('loopback dashboard resists cross-origin, forwarded requests, replay and idle sessions; audits safe fields only',async t=>{
  const {events,writes,call,signIn,origin,loginCode,advance}=await open(t)
  const page=await fetch(origin)
  assert.match(page.headers.get('content-security-policy'),/frame-ancestors 'none'/)
  assert.ok(! (await page.text()).includes(loginCode))
  const script=await (await fetch(origin+'/admin.js')).text()
  assert.doesNotThrow(()=>new Function(script))
  assert.equal((await call('list')).status,401)
  assert.equal((await call('login',{code:loginCode},{Origin:'https://other.invalid'})).status,403)
  assert.equal((await call('login',{code:loginCode},{'X-Forwarded-For':'127.0.0.1'})).status,403)
  await signIn()
  assert.equal((await call('session')).status,200)
  assert.equal((await call('login',{code:loginCode})).status,401)
  const data=command(randomUUID(),'refund','customer_request')
  assert.equal((await call('operate',data,{'X-CSRF-Token':'forged'})).status,403)
  assert.equal((await call('operate',{...data,reviewer:'forged'})).status,422)
  assert.equal(writes.length,0)
  assert.equal((await call('operate',data)).status,200)
  assert.equal(writes[0].reviewer,operator.reviewer)
  const failure=await call('detail',{id:data.purchaseId})
  assert.equal(failure.status,503)
  assert.doesNotMatch(await failure.text(),/secret-provider-token/)
  advance(15*60*1000)
  assert.equal((await call('list')).status,401)
  assert.ok(events.some(e=>e.commandId===data.id&&e.status===422))
  assert.ok(!JSON.stringify(events).includes(loginCode))
  assert.doesNotMatch(JSON.stringify(events),/secret-provider-token|forged|FIN-1495/)
})

test('viewer cannot operate; logout revokes the cookie and start code is one-time',async t=>{
  const {signIn,call,writes}=await open(t,'viewer')
  await signIn()
  assert.equal((await call('list')).status,200)
  assert.equal((await call('operate',command(randomUUID()))).status,403)
  assert.equal(writes.length,0)
  assert.equal((await call('logout')).status,200)
  assert.equal((await call('session')).status,401)
})

test('unused login code expires and five bad guesses invalidate it',async t=>{
  const a=await open(t),b=await open(t)
  a.advance(300000)
  assert.equal((await a.call('login',{code:a.loginCode})).status,401)
  for(let i=0;i<5;i++)assert.equal((await b.call('login',{code:'wrong'})).status,401)
  assert.equal((await b.call('login',{code:b.loginCode})).status,401)
})

async function database(t) {
  const connectionString=process.env.XIJIE_TEST_DATABASE_URL
  assert.ok(connectionString)
  const schema='play_admin_'+randomUUID().replaceAll('-','')
  const admin=new pg.Pool({connectionString}),pool=new pg.Pool({connectionString,options:'-c search_path='+schema})
  await admin.query('CREATE SCHEMA '+schema)
  t.after(async()=>{await pool.end();await admin.query('DROP SCHEMA '+schema+' CASCADE');await admin.end()})
  for(const name of(await readdir(new URL('../db/',import.meta.url))).filter(n=>/^\d+.*\.sql$/.test(n)).sort())await pool.query(await readFile(new URL('../db/'+name,import.meta.url),'utf8'))
  return pool
}

test('PostgreSQL operator search, scan alerts, stable pagination, masked evidence, retry and audited resolution',async t=>{
  const pool=await database(t)
  const play=new PlayStore({pool},{provider:{mode:'test',packageName:'app.elysium.xijie'},encryptionKey:randomBytes(32)},{})
  await play.initialize()
  await play.heartbeat()
  const store=new PlayAdminStore(play)
  const id=randomUUID(), gpa='GPA.1111-2222-3333-12345'
  await pool.query(`INSERT INTO play_purchases(id,mode,package_name,fingerprint,encrypted_token,product_id,status,last_error,shortfall_units,store_order_id)
    VALUES($1,'test','app.elysium.xijie',$2,'private-secret','postage_40','review','REFUND_SHORTFALL',5,$3)`,[id,hash('sensitive'),gpa])
  await pool.query(`INSERT INTO play_purchases(id,mode,package_name,fingerprint,encrypted_token,product_id,status,created_at)
    SELECT gen_random_uuid(),'test','app.elysium.xijie',repeat(md5(i::text),2),'private-secret','postage_40','pending',now() FROM generate_series(1,30) i`)
  await pool.query("INSERT INTO play_messages(subscription,message_id,kind) VALUES('sub','1','refund_review')")
  assert.equal((await store.list({})).health.error,'SCAN_PENDING')
  await pool.query("UPDATE play_scan SET through_at=now()")
  await pool.query("UPDATE play_purchases SET next_at=now()-interval '3 minutes' WHERE id=$1",[id])
  const blocked=await store.list({})
  assert.equal(blocked.health.error,'SETTLEMENT_OVERDUE')
  assert.ok(blocked.health.oldestDueAt)
  await pool.query("UPDATE play_scan SET last_error='SCAN_FAILED'")
  const first=await store.list({}),second=await store.list({cursor:first.next})
  assert.equal(first.items.length,30)
  assert.equal(first.health.error,'SCAN_FAILED')
  assert.ok(first.health.workerAt)
  assert.equal(first.health.unmatched,1)
  assert.equal(new Set([...first.items,...second.items].map(x=>x.id)).size,31)
  assert.equal(second.next,null)
  for(const filter of [{queue:'review'},{search:id},{search:gpa},{queue:'failed'}]){
    const match=await store.list(filter)
    assert.equal(match.items.length,1)
    assert.equal(match.items[0].id,id)
    assert.equal(match.items[0].storeSuffix,'12345')
    assert.ok(!JSON.stringify(match).includes(gpa))
  }
  for(const bad of [{queue:'constructor'},{search:'1=1'},{state:'all'},{erased_at:null},{cursor:{id,created:'invalid'}}])await assert.rejects(store.list(bad),{code:'VALIDATION_FAILED'})
  const detail=await store.detail({id},operator)
  assert.deepEqual(detail.allowed,['retry','resolve'])
  assert.deepEqual((await store.detail({id},{...operator,role:'viewer'})).allowed,[])
  assert.equal(detail.shortfall,5)
  assert.doesNotMatch(JSON.stringify(detail),/private-secret|encrypted_token|fingerprint|1111-2222/)
  const retry=validateCommand(command(id),operator)
  await store.operate(retry)
  await store.operate(retry)
  assert.equal((await store.detail({id},operator)).history.length,1)
  await assert.rejects(store.operate({...retry,reasonCode:'delivery_check.FIN-1234'}),{code:'IDEMPOTENCY_CONFLICT'})
  const data=command(id,'resolve','shortfall_reconciled')
  for(const expectedShortfall of [undefined,0,-1,41,1.5,'5']) {
    assert.throws(()=>validateCommand({...data,expectedShortfall},operator),{code:'VALIDATION_FAILED'})
  }
  const resolve=validateCommand({...data,expectedShortfall:detail.shortfall},operator)
  await assert.rejects(store.operate({...resolve,expectedShortfall:6}),{code:'PLAY_STATE_CHANGED'})
  await store.operate(resolve)
  const result=await store.detail({id},operator)
  assert.deepEqual(result.allowed,[])
  assert.equal(result.history.length,2)
  assert.equal((await store.list({queue:'resolved'})).items.length,1)
  assert.equal((await store.list({queue:'review'})).items.length,0)
  assert.equal((await pool.query('SELECT * FROM ledger_entries')).rowCount,0)
  await assert.rejects(store.operate({...retry,id:randomUUID()}),{code:'PLAY_STATE_CHANGED'})
  const reviewId = randomUUID()
  await pool.query(`INSERT INTO play_purchases(id,mode,package_name,fingerprint,encrypted_token,product_id,status,last_error,void_hint,next_at)
    VALUES($1,'test','app.elysium.xijie',$2,'private-secret','postage_40','review','REFUND_REVIEW','refund_review',NULL)`,[reviewId,hash('review')])
  const platform=await store.list({queue:'platform'})
  assert.equal(platform.health.awaitingReview,1)
  assert.equal(platform.items[0].id,reviewId)
  assert.ok((await store.detail({id:reviewId},operator)).allowed.includes('clear_review'))
  const clear=validateCommand(command(reviewId,'clear_review','platform_declined'),operator)
  await store.operate(clear)
  const check=await pool.query('SELECT void_hint,next_at,review_action_id FROM play_purchases WHERE id=$1',[reviewId])
  assert.equal(check.rows[0].void_hint,'refund_review')
  assert.equal(check.rows[0].review_action_id,clear.id)
  assert.equal((await store.list({queue:'rechecking'})).items[0].id,reviewId)
  assert.ok(check.rows[0].next_at)
  assert.equal((await pool.query('SELECT * FROM ledger_entries')).rowCount,0)
})

async function paidFixture(t) { return seededPurchase(await database(t),operator) }

test('finance can release a pending refund or accept one exactly once, with ledger-linked outcomes',async t=>{
  const {id,pool,account,store,detail,paid,play,platform}=await paidFixture(t)
  await play.requestRefund(account,paid.orderId,randomUUID())
  const approval=await detail()
  assert.equal(approval.lots.reserved,40)
  assert.equal((await store.list({queue:'approvals'})).items[0].id,id)
  assert.ok(approval.allowed.includes('reject'))
  const approvalAt=approval.requestedAt.toISOString()
  const stale=validateCommand({...command(id,'refund','customer_request'),expectedRequestedAt:approvalAt},operator)
  await store.operate(validateCommand({...command(id,'reject','request_withdrawn'),expectedRequestedAt:approvalAt},operator))
  assert.equal((await detail()).lots.reserved,0)
  assert.equal(platform.refundCount,0)
  await assert.rejects(store.operate(stale),{code:'PLAY_STATE_CHANGED'})
  await play.requestRefund(account,paid.orderId,randomUUID())
  const refund=validateCommand({...command(id,'refund','customer_request'),expectedRequestedAt:(await detail()).requestedAt.toISOString()},operator)
  await Promise.all([store.operate(refund),store.operate(refund)])
  assert.equal((await store.list({queue:'refunding'})).items[0].id,id)
  await play.tick()
  assert.equal(platform.refundCount,1)
  await pool.query('UPDATE play_purchases SET next_at=clock_timestamp() WHERE id=$1',[id])
  await play.tick()
  const after=await detail()
  assert.equal(after.status,'refunded',after.error)
  assert.equal(after.history.length,2)
  assert.ok(after.refund.debitId)
  assert.deepEqual(after.lots,{issued:40,remaining:0,reserved:0})
  assert.deepEqual(after.allowed,[])
  assert.equal(platform.refundCount,1)
})

for(const partial of [false,true]) test('a second finance reviewer must independently reconcile '+(partial?'partial refunds':'declined refunds')+' before held units are released',async t=>{
  const {id,pool,store,detail,play,platform,provider}=await paidFixture(t)
  const second={role:'finance',reviewer:'staff-33'}
  provider.refund=async()=>{platform.refundCount++}
  await store.operate(validateCommand(command(id,'refund','customer_request'),operator))
  await play.tick()
  await pool.query("UPDATE play_purchases SET refund_sent_at=clock_timestamp()-interval '2 hours', next_at=clock_timestamp() WHERE id=$1",[id])
  if(partial) platform.state='partially_refunded'
  await play.tick()
  const before=await detail()
  const action=partial?'resolve':'clear_review'
  assert.equal(before.error,partial?'PARTIAL_REFUND':'REFUND_CHECK_REQUIRED')
  assert.equal(before.refund.state,'pending')
  assert.ok(!before.allowed.includes(action))
  const input=command(id,action,partial?'partial_reconciled':'platform_declined')
  await assert.rejects(store.operate(validateCommand(input,operator)),{code:'SECOND_REVIEWER_REQUIRED'})
  assert.ok((await store.detail({id},second)).allowed.includes(action))
  await store.operate(validateCommand(input,second))
  const pending=await detail()
  assert.equal(pending.reviewActionId,input.id)
  assert.equal(pending.lots.reserved,40)
  assert.equal(pending.resolution,null)
  assert.ok(!(await store.detail({id},second)).allowed.includes(action))
  await play.tick()
  const after=await detail()
  assert.equal(after.reviewActionId,null)
  assert.equal(after.lots.reserved,0)
  assert.equal(after.lots.remaining,40)
  assert.equal(after.sentAt,null)
  assert.equal(after.refund.state,'failed')
  assert.equal(after.resolution,partial?'partial_reconciled.FIN-1495':null)
  assert.equal(platform.refundCount,1)
})

test('unapproved user refund holds survive unresolved review; platform-confirmed partial refunds release only after a worker check',async t=>{
  const {id,account,store,detail,paid,play,platform}=await paidFixture(t)
  await play.requestRefund(account,paid.orderId,randomUUID())
  platform.state='partially_refunded'
  await store.operate(validateCommand(command(id),operator))
  await play.tick()
  const held=await detail()
  assert.equal(held.refund.state,'reserved')
  assert.ok(held.allowed.includes('resolve'))
  const input=validateCommand(command(id,'resolve','partial_reconciled'),operator)
  await store.operate(input)
  assert.equal((await detail()).lots.reserved,40)
  await play.tick()
  assert.equal((await detail()).lots.reserved,0)
  assert.equal((await detail()).resolution,input.reasonCode)
  assert.equal(platform.refundCount,0)
})

test('a human assertion cannot release held units if the platform still reports a pending refund',async t=>{
  const {id,pool,store,detail,play,platform,provider}=await paidFixture(t)
  provider.refund=async()=>{platform.refundCount++}
  await store.operate(validateCommand(command(id,'refund','customer_request'),operator))
  await play.tick()
  await pool.query("UPDATE play_purchases SET refund_sent_at=clock_timestamp()-interval '2 hours', next_at=clock_timestamp() WHERE id=$1",[id])
  await play.tick()
  await store.operate(validateCommand(command(id,'clear_review','platform_declined'),{role:'finance',reviewer:'staff-33'}))
  platform.state='refund_pending'
  await play.tick()
  const after=await detail()
  assert.equal(after.lots.reserved,40)
  assert.equal(after.refund.state,'pending')
  assert.equal(after.resolution,null)
  assert.equal(platform.refundCount,1)
})

test('only support and finance can inspect a specific delivery, its split funding and later use of the same position',async t=>{
  const paid=await paidFixture(t)
  const {send,settle,personId,worldId,conversationId}=await deliveryScenario(paid)
  const original=await send('star-lamp')
  const valid={id:original.id}
  const read=()=>paid.store.delivery(valid,{role:'support',reviewer:'support-id'})
  await assert.rejects(paid.store.delivery(valid,{role:'viewer',reviewer:'read-id'}),{status:403})
  await assert.rejects(paid.store.delivery({...valid,accountId:paid.account},operator),{status:422})
  await assert.rejects(paid.store.delivery({id:paid.paid.orderId},operator),{code:'DELIVERY_NOT_FOUND'})
  const sent=await read()
  assert.equal(sent.status,'in_transit')
  assert.deepEqual(sent.funding.map(row=>[row.units,row.origin,row.purchaseId,row.orderId]),
    [[1,'trial',null,null],[1,'paid',paid.id,paid.paid.orderId]])
  assert.equal(sent.debitId,original.debitTransactionId)
  assert.equal(sent.zone,'door')
  await settle(original,false,60)
  const other=await send('path-lamp','trial',randomUUID())
  await settle(other,false,50)
  const free=await send('paper-crane')
  await settle(free,false,40)
  const paper=await paid.store.delivery({id:free.id},operator)
  assert.deepEqual(paper.funding,[])
  assert.equal(paper.zone,null)
  const failed=await send('path-lamp')
  await settle(failed,true,30)
  const reversed=await paid.store.delivery({id:failed.id},operator)
  assert.equal(reversed.status,'delivery_failed')
  assert.ok(reversed.reversalId)
  assert.equal(reversed.funding[0].returned,failed.cost)
  assert.equal(reversed.funding[0].recaptured,0)
  assert.equal((await read()).newerInZone,false)
  const second=await send('blessing-river-lantern','voucher')
  await settle(second)
  const arrived=await read()
  assert.equal(arrived.status,'arrived')
  assert.equal(arrived.newerInZone,true)
  for(const privateValue of [paid.account,personId,worldId,conversationId,second.id,'private-','GPA.','fingerprint','encrypted_token']) {
    assert.equal(JSON.stringify(arrived).includes(privateValue),false)
  }
  assert.equal((await paid.detail()).lots.remaining,31)
})

test('ordinary readers cannot request a delivery through the private operator API',async t=>{
  const {call,signIn}=await open(t,'viewer')
  const id=randomUUID()
  assert.equal((await call('delivery',{id})).status,401)
  await signIn()
  assert.equal((await call('delivery',{id})).status,403)
})

test('delivery results do not survive operator logout during a read and audits contain only a digest',async t=>{
  let begin,end
  const entered=new Promise(resolve=>{begin=resolve}),release=new Promise(resolve=>{end=resolve})
  const {events,call,signIn}=await open(t,'support',async()=>{begin();await release;return {name:'sensitive'}})
  await signIn()
  const id=randomUUID(),pending=call('delivery',{id})
  await entered
  assert.equal((await call('logout')).status,200)
  end()
  const response=await pending
  assert.equal(response.status,401)
  assert.doesNotMatch(await response.text(),/sensitive/)
  assert.equal(events.find(e=>e.action==='delivery').deliveryRef,hash('gift-delivery/'+id))
  assert.ok(!JSON.stringify(events).includes(id))
})

test('case ownership, retries, handoff and resolution stay separate from the ledger and from refund approval', async t=>{
  const {requestSupport,customerSupport,supportHistory}=await import('../dist/play-support.js')
  const {pool,account,id,store,paid,play,platform}=await paidFixture(t)
  const config={supportEnabled:true}
  const viewer={role:'viewer',reviewer:'auditor'},a={role:'support',reviewer:'desk-01'},b={role:'support',reviewer:'desk-02'}
  const key=randomUUID(),issue={issue:'missing',version:0}
  const file=(body=issue,token=key)=>requestSupport(pool,config,account,'order',paid.orderId,token,body)
  const detail=async who=>store.followup({purchaseId:id},who)
  const step=(event,version,who,extra={})=>store.respond({purchaseId:id,id:randomUUID(),event,version,...extra},who)
  await assert.rejects(requestSupport(pool,{},account,'purchase',id,key,issue),{code:'SUPPORT_UNAVAILABLE'})
  await assert.rejects(requestSupport(pool,{...config,testAccounts:new Set()},account,'purchase',id,key,issue),{code:'SUPPORT_UNAVAILABLE'})
  await assert.rejects(file({...issue,text:'data'}),{status:422})
  await assert.rejects(customerSupport(pool,config,randomUUID(),'order',paid.orderId),{status:404})
  await assert.rejects(requestSupport(pool,config,randomUUID(),'order',paid.orderId,key,issue),{status:404})
  await assert.rejects(file({...issue,issue:'delivery',deliveryId:randomUUID()}),{code:'DELIVERY_NOT_LINKED'})
  const [one,two]=await Promise.all([file(),file()])
  assert.deepEqual(one,two)
  const ticket=one.item.ticket
  assert.match(ticket,/^ELY-[1-9][0-9]{11}$/)
  assert.equal((await customerSupport(pool,config,account,'purchase',id)).item.ticket,ticket)
  assert.equal((await supportHistory(pool,config,account)).items.length,1)
  assert.deepEqual((await supportHistory(pool,config,randomUUID())).items,[])
  await assert.rejects(file({...issue,issue:'balance'}),{code:'IDEMPOTENCY_CONFLICT'})
  await assert.rejects(file(issue,randomUUID()),{code:'SUPPORT_CHANGED'})
  await assert.rejects(store.cases({},viewer),{status:403})
  await assert.rejects(detail(viewer),{status:403})
  await assert.rejects(step('claim',1,operator),{status:403})
  const results=await Promise.allSettled([step('claim',1,a),step('claim',1,b)])
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1)
  const owner=results[0].status==='fulfilled'?a:b,other=owner===a?b:a
  assert.equal((await detail(owner)).assignee,owner.reviewer)
  assert.equal((await store.cases({filter:'mine'},other)).items.length,0)
  assert.equal((await store.cases({filter:'mine'},owner)).items.length,1)
  await assert.rejects(step('resolve',2,other,{outcome:'credited'}),{status:403})
  await assert.rejects(step('resolve',2,owner,{outcome:'refunded'}),{code:'SUPPORT_EVIDENCE_CHANGED'})
  const cmd={id:randomUUID(),purchaseId:id,event:'handoff',version:2}
  assert.deepEqual(await store.respond(cmd,owner),await store.respond(cmd,owner))
  await assert.rejects(store.respond({...cmd,event:'release'},owner),{code:'IDEMPOTENCY_CONFLICT'})
  assert.equal((await detail(owner)).team,'finance')
  assert.equal((await detail(owner)).assignee,null)
  await step('claim',3,operator)
  assert.equal((await store.cases({ticket},operator)).items[0].purchaseId,id)
  await assert.rejects(play.operate({...command(id),reviewer:operator.reviewer,reasonCode:'provider_recheck.ELY-999999999999'}),{code:'SUPPORT_TICKET_MISMATCH'})
  const linked=validateCommand({...command(id),ticket},operator)
  assert.equal(linked.operatorRole,'finance')
  await assert.rejects(play.operate({...linked,operatorRole:'support'}),{code:'SUPPORT_TICKET_MISMATCH'})
  await step('wait',4,operator)
  assert.equal((await customerSupport(pool,config,account,'order',paid.orderId)).item.status,'waiting')
  await step('resolve',5,operator,{outcome:'credited'})
  assert.equal((await store.cases({},a)).items.length,0)
  const done=await file()
  assert.equal(done.item.status,'resolved')
  assert.equal(done.item.version,6)
  assert.equal(done.item.outcome,'credited')
  assert.doesNotMatch(JSON.stringify(done),/desk-|staff-|assignee|actor/)
  assert.equal((await store.cases({filter:'closed'},a)).items.length,1)
  assert.equal((await store.cases({ticket},a)).items.length,1)
  await assert.rejects(play.operate({...command(id),reviewer:operator.reviewer,reasonCode:'provider_recheck.'+ticket}),{code:'SUPPORT_TICKET_MISMATCH'})
  assert.equal((await file({issue:'balance',version:6},randomUUID())).item.ticket,ticket)
  assert.equal((await detail(a)).history.length,7)
  assert.equal((await detail(a)).team,'support')
  assert.deepEqual((await store.detail({id},operator)).lots,paid.lots)
  assert.equal(platform.refundCount,0)
  assert.equal((await pool.query('SELECT * FROM play_actions')).rowCount,0)
})

test('a linked gift must use that order, and delivery cannot be confirmed before it arrives',async t=>{
  const {requestSupport}=await import('../dist/play-support.js')
  const purchase=await paidFixture(t), {id,pool,account,store,paid}=purchase
  const {send,settle}=await deliveryScenario(purchase)
  const file=d=>requestSupport(pool,{supportEnabled:true},account,'order',paid.orderId,randomUUID(),{issue:'delivery',deliveryId:d.id,version:0})
  const free=await send('paper-crane')
  await assert.rejects(file(free),{code:'DELIVERY_NOT_LINKED'})
  const parcel=await send('star-lamp')
  const request=await file(parcel), staff={role:'support',reviewer:'case-handler'}
  await store.respond({purchaseId:id,id:randomUUID(),event:'claim',version:1},staff)
  const read=()=>store.followup({purchaseId:id},staff)
  const resolve=()=>store.respond({purchaseId:id,id:randomUUID(),event:'resolve',version:2,outcome:'delivered'},staff)
  assert.equal((await read()).deliveryId,parcel.id)
  assert.deepEqual((await read()).outcomes,[])
  await assert.rejects(resolve(),{code:'SUPPORT_EVIDENCE_CHANGED'})
  await settle(parcel)
  assert.deepEqual((await read()).outcomes,['delivered'])
  await resolve()
  assert.equal((await read()).ticket,request.item.ticket)
  assert.equal((await read()).outcome,'delivered')
})

test('only overdue cases permit a second agent to take ownership and a new review window',async t=>{
  const {requestSupport}=await import('../dist/play-support.js')
  const {pool,account,id,store,paid,play}=await paidFixture(t)
  const a={role:'support',reviewer:'agent-a'},b={role:'support',reviewer:'agent-b'}
  const act=(event,version,who,outcome)=>store.respond({purchaseId:id,id:randomUUID(),event,version,...(outcome?{outcome}:{})},who)
  await requestSupport(pool,{supportEnabled:true},account,'purchase',id,randomUUID(),{version:0,issue:'refund'})
  await act('claim',1,a)
  await assert.rejects(act('claim',2,b),{status:403})
  assert.equal((await store.cases({filter:'overdue'},b)).items.length,0)
  await pool.query("UPDATE play_support_events SET next_check_at=now()-interval '1 second' WHERE purchase_id=$1 AND version=2",[id])
  assert.equal((await store.cases({filter:'overdue'},b)).items[0].purchaseId,id)
  await act('claim',2,b)
  await assert.rejects(act('release',3,a),{status:403})
  assert.equal((await store.cases({filter:'overdue'},b)).items.length,0)
  await act('release',3,b)
  await act('claim',4,a)
  const detail=()=>store.followup({purchaseId:id},a)
  assert.deepEqual((await detail()).outcomes,['no_refund'])
  await play.requestRefund(account,paid.orderId,randomUUID())
  assert.deepEqual((await detail()).outcomes,[])
  await assert.rejects(act('resolve',5,a,'no_refund'),{code:'SUPPORT_EVIDENCE_CHANGED'})
  const stamp=(await store.detail({id},operator)).requestedAt
  const reject={...command(id,'reject','not_eligible'),expectedRequestedAt:new Date(stamp).toISOString()}
  await assert.rejects(play.operate(reject),{code:'VALIDATION_FAILED'})
  await store.operate(validateCommand(reject,operator))
  assert.deepEqual((await detail()).outcomes,['released'])
  await act('resolve',5,a,'released')
  assert.equal((await detail()).outcome,'released')
})

test('support cursors handle identical timestamps and pending purchases without orders across both views',async t=>{
  const {requestSupport,supportHistory}=await import('../dist/play-support.js')
  const {pool,account,store}=await paidFixture(t)
  const config={supportEnabled:true}
  for(let i=0;i<32;i++){
    const id=randomUUID()
    await pool.query(`INSERT INTO play_purchases(id,account_id,mode,package_name,product_id,status,fingerprint,encrypted_token)
      VALUES($1,$2,'test','app.elysium.xijie','postage_40','pending',$3,'secret')`,[id,account,hash(id)])
    await requestSupport(pool,config,account,'purchase',id,randomUUID(),{issue:'missing',version:0})
  }
  await pool.query("UPDATE play_support_cases SET created_at='2026-01-01T01:00:00Z' WHERE account_id=$1",[account])
  const first=await supportHistory(pool,config,account)
  const second=await supportHistory(pool,config,account,first.next)
  assert.equal(first.items.length,20)
  assert.equal(second.items.length,12)
  assert.equal(second.next,null)
  const tickets=[...first.items,...second.items].map(c=>c.ticket)
  assert.equal(new Set(tickets).size,32)
  assert.ok(first.items.every(c=>!c.orderId))
  const queue=await store.cases({},operator)
  const more=await store.cases({before:queue.next},operator)
  assert.equal(queue.items.length,30)
  assert.equal(more.next,null)
  assert.deepEqual([...queue.items,...more.items].map(c=>c.ticket),tickets.reverse())
})
