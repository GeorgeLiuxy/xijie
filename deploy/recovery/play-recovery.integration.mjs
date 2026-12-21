// Run against an isolated test PostgreSQL with the gifts dependencies installed:
// node --test deploy/recovery/play-recovery.integration.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFile, readdir } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { captureSecurityReplay, replaySecurity, validateReplayDomain } from './security-replay.mjs'
import { validateGiftCommerceReferences } from './gifts-commerce.mjs'
import { quarantine } from './policy.mjs'

test('isolated recovery preserves the Play erasure fence, strips receipt secrets and prevents execution', async t => {
  const url = process.env.XIJIE_TEST_DATABASE_URL
  assert.ok(url, 'Set XIJIE_TEST_DATABASE_URL to a disposable PostgreSQL database')
  const gifts = new URL('../../backend/services/gifts/',import.meta.url)
  const pg = createRequire(new URL('package.json',gifts))('pg')
  const schema = 'restore_play_' + randomUUID().replaceAll('-','')
  const db = new pg.Client({connectionString:url})
  await db.connect()
  await db.query('CREATE SCHEMA '+schema)
  t.after(async()=>{
    await db.query('ROLLBACK')
    await db.query('DROP SCHEMA '+schema+' CASCADE')
    await db.end()
  })
  await db.query('SET search_path='+schema)
  for(const name of (await readdir(new URL('db/',gifts))).filter(name=>/^\d+.*\.sql$/.test(name)).sort())
    await db.query(await readFile(new URL('db/'+name,gifts),'utf8'))
  const target={domain:'gifts',kind:'target',runId:randomUUID()}
  const scoped=sql=>sql.replaceAll('"public".','"'+schema+'".')
    .replaceAll(/\bpublic\.(?=[a-z_])/g,schema+'.').replaceAll("'public'","'"+schema+"'")
  // All reads share this transaction so the "newer" checkpoint can be
  // captured and rolled back without reloading raw payment data.
  let reads=Promise.resolve()
  const runtime={
    async query(which,sql){
      assert.equal(which,target)
      const {rows}=await (reads=reads.then(()=>db.query(scoped(sql))))
      assert.doesNotMatch(JSON.stringify(rows),/PRIVATE-SYNTHETIC-/)
      return rows.map(row=>{
        if(row.schema===schema)row.schema='public'
        if(row.foreignKeys)for(const fk of row.foreignKeys)if(fk.parentSchema===schema)fk.parentSchema='public'
        if(row.name===schema)row.name='public'
        if(row.name?.startsWith(schema+'.'))row.name='public.'+row.name.slice(schema.length+1)
        return row
      })
    },
    async json(which,sql){return (await runtime.query(which,sql))[0]['QUERY PLAN']},
    async sql(which,sql){assert.equal(which,target);return db.query(scoped(sql))},
    async assertIsolatedTarget(which){
      assert.equal(which,target)
      assert.equal((await db.query('SELECT current_schema() AS name')).rows[0].name,schema)
    },
  }
  const account=randomUUID(),purchase=randomUUID(),fingerprint='d'.repeat(64)
  await db.query("INSERT INTO play_environment(mode,package_name,key_id) VALUES('test','app.elysium.xijie',$1)",['f'.repeat(64)])
  await db.query("INSERT INTO gifts_account_write_gates(account_id) VALUES($1)",[account])
  await db.query("INSERT INTO play_accounts(account_id,binding) VALUES($1,$2)",[account,'v'.repeat(43)])
  await db.query(`INSERT INTO play_purchases(id,account_id,fingerprint,status,encrypted_token,mode,package_name,product_id,next_at)
    VALUES($1,$2,$3,'cancelled','PRIVATE-SYNTHETIC-RECEIPT','test','app.elysium.xijie','postage_40',NULL)`,[purchase,account,fingerprint])
  await db.query("INSERT INTO play_messages(subscription,message_id,kind,purchase_id,review_secret) VALUES('fixture','one','refund_review',$1,'PRIVATE-SYNTHETIC-REVIEW')",[purchase])
  await db.query("INSERT INTO play_actions(id,purchase_id,action,reviewer,reason_code) VALUES($1,$2,'retry','finance','audit.CASE1')",[randomUUID(),purchase])
  await db.query("INSERT INTO play_support_cases(account_id,purchase_id,ticket) VALUES($1,$2,'ELY-112233445566')",[account,purchase])
  const addEvent=(version,event,role,actor,assigned)=>db.query(`INSERT INTO play_support_events
    (account_id,purchase_id,version,command_id,request_hash,event,actor_role,actor,issue,team,assignee,next_check_at)
    VALUES($1,$2,$3,gen_random_uuid(),repeat('a',64),$4,$5,$6,'missing','support',$7,now())`,
    [account,purchase,version,event,role,actor,assigned])
  await addEvent(1,'open','user',null,null)
  const baseline=await captureSecurityReplay(runtime,target)
  assert.equal(baseline.tables.find(v=>v.name==='play_support_events').safeRows.length,0)
  assert.equal(JSON.stringify(baseline).includes('ELY-112233445566'),false)
  await db.query('BEGIN')
  await addEvent(2,'claim','support','PRIVATE-SYNTHETIC-STAFF','PRIVATE-SYNTHETIC-STAFF')
  const active=await captureSecurityReplay(runtime,target)
  await db.query('ROLLBACK')
  await assert.rejects(replaySecurity(runtime,target,active,{baseline}),/payment support changed/)
  assert.equal(baseline.tables.find(v=>v.name==='play_purchases').safeRows.length,0)
  await db.query('BEGIN')
  await db.query("INSERT INTO play_actions(id,purchase_id,action,reviewer,reason_code) VALUES($1,$2,'retry','finance','audit.CASE2')",[randomUUID(),purchase])
  await db.query('DELETE FROM play_support_cases')
  await db.query("UPDATE play_purchases SET account_id=NULL,encrypted_token=NULL,erased_at=clock_timestamp()")
  await db.query('UPDATE play_messages SET review_secret=NULL')
  await db.query('DELETE FROM play_accounts')
  await db.query("UPDATE gifts_account_write_gates SET erased_at=clock_timestamp(),request_id=$1",[randomUUID()])
  await db.query("UPDATE play_scan SET through_at=clock_timestamp()")
  const latest=await captureSecurityReplay(runtime,target)
  await db.query('ROLLBACK')
  const hostile=structuredClone(latest)
  hostile.tables.find(t=>t.name==='play_purchases').safeRows[0].store_order_id='GPA.unexpected'
  assert.throws(()=>validateReplayDomain(hostile),/Play checkpoint/)
  const proof=await replaySecurity(runtime,target,latest,{baseline,deletedAccounts:[account]})
  assert.equal(proof.foreignReferencesClosed,true)
  const {rows}=await db.query('SELECT fingerprint,erased_at IS NOT NULL AS erased,account_id IS NULL AS anonymous FROM play_purchases')
  assert.deepEqual(rows,[{fingerprint,erased:true,anonymous:true}])
  assert.equal((await db.query('SELECT count(*) FROM play_actions')).rows[0].count,'2')
  assert.equal((await db.query('SELECT count(*) FROM play_support_cases')).rows[0].count,'0')
  assert.equal((await db.query('SELECT count(*) FROM play_support_events')).rows[0].count,'0')
  const result=await validateGiftCommerceReferences(runtime,[target])
  assert.equal(result.playPurchaseCount,1)
  assert.equal(result.playOrderCount,0)
  const blocked=await quarantine(runtime,target)
  assert.equal(blocked.assertions.playPaymentsBlocked,true)
  assert.equal((await db.query('SELECT recovery_blocked FROM play_environment')).rows[0].recovery_blocked,true)
})
