import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFile,readdir} from 'node:fs/promises'
import pg from 'pg'
import {parseSales,period,reconcile,readSnapshot} from '../dist/play-reconcile.js'

const p=period('test','2026-11-01T00:00:00Z','2026-12-01T00:00:00Z')
const header='mode,chargedAt,storeOrderId,productId,currency,amountMinor,refundMinor'
const gpa='GPA.1234-5678-9012-34567'
const row='test,2026-11-01T00:00:00Z,'+gpa+',postage_40,SGD,299,0'
const sales=parseSales(header+'\n'+row,p)
const local={id:randomUUID(),storeOrderId:gpa,productId:'postage_40',amountMinor:299,refundMinor:null,currency:'SGD',
  status:'consumed',error:null,paidAt:new Date(p.from),pending:false}

test('strict normalized import rejects mixed environments, impossible dates, out-of-window rows, sensitive extras and decimal amounts',()=>{
  assert.equal(parseSales('\uFEFF'+header+'\r\n'+row+'\r\n',p).length,1)
  assert.throws(()=>period('test','2026-02-30T00:00:00Z','2026-03-20T00:00:00Z'))
  for(const input of [row+',token',row.replace('test','live'),row.replace('11-01','12-01'),row.replace('299','2.99'),
    row.replace('299','-1'),row.replace('299,0','299,300'),row.replace('SGD','sgd'),row.replace(gpa,'secret')]){
    assert.throws(()=>parseSales(header+'\n'+input,p),{code:'INVALID_RECONCILIATION_INPUT'})
  }
})

test('comparison checks both directions, monetary facts and refund results without printing order identifiers',()=>{
  assert.deepEqual(reconcile(p,sales,[local]).issues,[])
  assert.deepEqual(reconcile(p,[{...sales[0],refundMinor:299}],[{...local,status:'refunded',refundMinor:299}]).issues,[])
  const mismatch=reconcile(p,parseSales([header,row,row].join('\n'),p),[{...local,amountMinor:301,currency:'USD',productId:'different',refundMinor:299,paidAt:new Date(p.until)}])
  assert.deepEqual(mismatch.counts,{PERIOD_MISMATCH:1,PRODUCT_MISMATCH:1,CURRENCY_MISMATCH:1,AMOUNT_MISMATCH:1,REFUND_MISMATCH:1,DUPLICATE_REPORT:1})
  assert.ok(!JSON.stringify(mismatch).includes(gpa))
  assert.equal(mismatch.issues[0].purchaseId,local.id)
  assert.equal(mismatch.issues.at(-1).line,3)
  assert.deepEqual(reconcile(p,[],[local]).counts,{MISSING_REPORT:1})
  assert.deepEqual(reconcile(p,[{...sales[0],refundMinor:299}],[]).counts,{MISSING_LOCAL:1,EXTERNAL_REFUND:1})
  assert.deepEqual(reconcile(p,[{...sales[0],refundMinor:99}],[{...local,pending:true}]).counts,{EXTERNAL_REFUND:1,PARTIAL_REVIEW:1,PENDING:1})
})

test('read-only snapshot rejects the wrong environment and excludes private fields and cancelled purchases',async t=>{
  const connectionString=process.env.XIJIE_TEST_DATABASE_URL
  assert.ok(connectionString)
  const schema='play_reconcile_'+randomUUID().replaceAll('-','')
  const admin=new pg.Pool({connectionString}),pool=new pg.Pool({connectionString,options:'-c search_path='+schema})
  await admin.query('CREATE SCHEMA '+schema)
  t.after(async()=>{await pool.end();await admin.query('DROP SCHEMA '+schema+' CASCADE');await admin.end()})
  for(const name of(await readdir(new URL('../db/',import.meta.url))).filter(n=>/^\d+.*\.sql$/.test(n)).sort())await pool.query(await readFile(new URL('../db/'+name,import.meta.url),'utf8'))
  await pool.query("INSERT INTO play_environment(mode,package_name,key_id) VALUES('test','app.elysium.xijie',repeat('a',64))")
  for(const state of ['pending','cancelled'])await pool.query(`INSERT INTO play_purchases(id,fingerprint,encrypted_token,mode,package_name,product_id,status,created_at)
    VALUES($1,repeat(md5($2),2),'secret','test','app.elysium.xijie','postage_40',$2,$3)`,[randomUUID(),state,new Date(p.from)])
  await assert.rejects(readSnapshot(pool,{...p,mode:'live'},[]),{code:'PLAY_ENVIRONMENT_MISMATCH'})
  const rows=await readSnapshot(pool,p,sales)
  assert.equal(rows.length,1)
  assert.equal(rows[0].status,'pending')
  assert.ok(!JSON.stringify(rows).includes('secret'))
  assert.deepEqual(reconcile(p,sales,rows).counts,{MISSING_LOCAL:1,PENDING:1})
  assert.equal((await pool.query('SELECT * FROM play_actions')).rowCount,0)
})
