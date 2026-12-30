import {randomUUID} from 'node:crypto'
import type {PoolClient} from 'pg'
import {GiftsError,hash} from './contracts.js'

export type FinancialRetentionPolicy={version:string;days:number}
export type FinancialRetention={status:'none'}|{status:'retained';archiveId:string;policyVersion:string;retainUntil:string}
export function financialSnapshotDigest(value:unknown):string{const stable=(v:any):string=>Array.isArray(v)?'['+v.map(stable).join(',')+']':v&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+stable(v[k])).join(',')+'}':JSON.stringify(v);return hash(stable(value))}
export function readFinancialRetention(env:NodeJS.ProcessEnv=process.env):FinancialRetentionPolicy|undefined{
 const version=env.GIFTS_FINANCIAL_RETENTION_POLICY_VERSION?.trim(),raw=env.GIFTS_FINANCIAL_RETENTION_DAYS?.trim()
 if(!version&&!raw)return
 if(!version||!/^[-a-zA-Z0-9._]{1,80}$/.test(version)||!raw||!/^\d{1,5}$/.test(raw)||Number(raw)<1||Number(raw)>36500)throw Error('Configure an explicit financial retention policy version and days')
 return{version,days:Number(raw)}
}
export async function assertSettledFinancialState(db:PoolClient,account:string){
 if((await db.query("SELECT 1 FROM app_store_purchases WHERE account_id=$1 AND (review IS NOT NULL OR shortfall_units>0) LIMIT 1",[account])).rowCount)throw new GiftsError(409,'FINANCIAL_RECONCILIATION_REQUIRED')
 if((await db.query(`SELECT 1 FROM play_purchases p WHERE
   (p.account_id=$1 AND (p.lease_id IS NOT NULL OR p.next_at IS NOT NULL OR p.status IN ('pending','credited','verifying') OR (p.status='review' AND p.review_resolution IS NULL)))
   OR (p.account_id IS NULL AND p.status='verifying' AND EXISTS(SELECT 1 FROM play_commands c WHERE c.purchase_id=p.id AND c.account_id=$1)) LIMIT 1`,[account])).rowCount)throw new GiftsError(409,'FINANCIAL_RECONCILIATION_REQUIRED')
 if((await db.query("SELECT 1 FROM commerce_payment_attempts WHERE account_id=$1 AND state IN('preparing','pending') UNION ALL SELECT 1 FROM commerce_refunds WHERE account_id=$1 AND state IN('reserved','pending','review') LIMIT 1",[account])).rowCount)throw new GiftsError(409,'FINANCIAL_RECONCILIATION_REQUIRED')
}
const retention=(r:any):FinancialRetention=>({status:'retained',archiveId:r.id,policyVersion:r.policy_version,retainUntil:r.retain_until.toISOString()})
export async function financialRetentionPlan(db:PoolClient,account:string,request:string,policy?:FinancialRetentionPolicy,phase:'preflight'|'erase'='preflight'):Promise<FinancialRetention>{
 // The caller holds the account gate. RTDN and the voided-purchase scanner
 // lock only the purchase, so also fence their wake-ups before checking it.
 await db.query('SELECT id FROM play_purchases WHERE account_id=$1 ORDER BY id FOR UPDATE',[account])
 await assertSettledFinancialState(db,account)
 const old=(await db.query('SELECT id,request_id,policy_version,retain_until,recovery_blocked,payload_hash FROM financial_retention_records WHERE account_id=$1 FOR UPDATE',[account])).rows[0]
 if(old){
   if(old.recovery_blocked)throw new GiftsError(409,'RESTORE_REVIEW_REQUIRED')
   if(old.request_id!==request)throw new GiftsError(409,'IDEMPOTENCY_CONFLICT')
   // Never overwrite a pre-010 archive or destroy the only copy of a later refund.
   if(old.payload_hash!==financialSnapshotDigest(await financialSnapshot(db,account)))
     throw new GiftsError(409,'FINANCIAL_RECONCILIATION_REQUIRED')
   return retention(old)
 }
 const paid=await db.query("SELECT DISTINCT provider FROM commerce_verified_evidence WHERE account_id=$1 AND outcome='paid'",[account])
 if(!paid.rowCount)return{status:'none'}
 if(paid.rows.some(r=>r.provider==='google-play')){
   if(!(await db.query("SELECT 1 FROM play_environment WHERE singleton AND NOT recovery_blocked")).rowCount)
     throw new GiftsError(409,'RESTORE_REVIEW_REQUIRED')
   // A platform refund may settle while Identity is erasing other domains.
   // Pin only the metadata now and snapshot under the final deletion lock.
   if(policy)await db.query(`UPDATE play_accounts SET archive_id=$2,retention_request_id=$3,
       retention_policy_version=$4,retention_days=$5,retention_started_at=clock_timestamp()
     WHERE account_id=$1 AND archive_id IS NULL`,[account,randomUUID(),request,policy.version,policy.days])
   const plan=(await db.query(`SELECT archive_id AS id,retention_request_id AS request_id,
       retention_policy_version AS policy_version,retention_days,retention_started_at,
       retention_started_at+retention_days*interval '24 hours' AS retain_until
     FROM play_accounts WHERE account_id=$1 FOR UPDATE`,[account])).rows[0]
   if(!plan?.id)throw new GiftsError(409,'FINANCIAL_RETENTION_POLICY_REQUIRED')
   if(plan.request_id!==request)throw new GiftsError(409,'IDEMPOTENCY_CONFLICT')
   if(phase==='erase'){
     const payload=await financialSnapshot(db,account)
     await db.query(`INSERT INTO financial_retention_records(
       id,account_id,request_id,policy_version,retention_days,created_at,retain_until,payload,payload_hash)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[plan.id,account,request,plan.policy_version,plan.retention_days,
       plan.retention_started_at,plan.retain_until,payload,financialSnapshotDigest(payload)])
   }
   return retention(plan)
 }
 if(!policy)throw new GiftsError(409,'FINANCIAL_RETENTION_POLICY_REQUIRED')
 const payload=await financialSnapshot(db,account)
 const row=(await db.query("INSERT INTO financial_retention_records(id,account_id,request_id,policy_version,retention_days,retain_until,payload,payload_hash) VALUES($1,$2,$3,$4,$5,clock_timestamp()+$5::integer*interval '1 day',$6,$7) RETURNING id,request_id,policy_version,retain_until",[randomUUID(),account,request,policy.version,policy.days,payload,financialSnapshotDigest(payload)])).rows[0]
 return retention(row)
}
// Whitelisted financial facts only. No order description, person, gift note,
// conversation, launch URL, authentication credential or raw channel payload.
async function financialSnapshot(db:PoolClient,account:string){
 const queries:Record<string,string>={
  orders:"SELECT o.id,o.quote_id,o.payment_state,o.fulfillment_state,o.credit_transaction_id,o.paid_at,o.closed_at,o.created_at,q.channel,q.price_amount,q.currency,q.product_snapshot->>'id' AS product_id,q.product_snapshot->'version' AS product_version,q.product_snapshot->'units' AS issued_units FROM commerce_orders o JOIN commerce_quotes q ON q.id=o.quote_id WHERE o.account_id=$1 AND o.payment_state='paid' ORDER BY o.id",
  attempts:"SELECT a.id,a.order_id,a.provider,a.provider_binding,a.state,a.started_at,a.finished_at FROM commerce_payment_attempts a JOIN commerce_orders o ON o.id=a.order_id WHERE a.account_id=$1 AND o.payment_state='paid' ORDER BY a.id",
  refunds:"SELECT r.id,r.order_id,r.provider,r.provider_binding,r.amount,r.currency,r.state,r.debit_transaction_id,r.started_at,r.finished_at,r.failure_code FROM commerce_refunds r JOIN commerce_orders o ON o.id=r.order_id WHERE r.account_id=$1 AND o.payment_state='paid' ORDER BY r.id",
  evidence:"SELECT e.id,e.order_id,e.payment_attempt_id,e.refund_id,e.provider,e.event_id,e.transaction_id,e.outcome,e.amount,e.currency,e.evidence_hash,e.occurred_at,e.verified_at FROM commerce_verified_evidence e JOIN commerce_orders o ON o.id=e.order_id WHERE e.account_id=$1 AND o.payment_state='paid' ORDER BY e.id",
  transactions:"SELECT id,reason,source_id,policy_version,original_transaction_id,request_hash AS evidence_hash,created_at FROM ledger_transactions WHERE account_id=$1 AND reason IN('purchase_credit','purchase_refund') ORDER BY id",
  entries:"SELECT e.transaction_id,e.line_no,e.lot_id,e.direction,e.units FROM ledger_entries e JOIN ledger_transactions t ON t.id=e.transaction_id WHERE e.account_id=$1 AND t.reason IN('purchase_credit','purchase_refund') ORDER BY e.transaction_id,e.line_no",
  lots:"SELECT id,asset_type,asset_id,balance_units,reserved_units,issuance_transaction_id FROM asset_lots WHERE account_id=$1 AND source='paid' ORDER BY id",
 }
 const result:Record<string,unknown>={schemaVersion:1}
 for(const[name,sql]of Object.entries(queries))result[name]=JSON.parse(JSON.stringify((await db.query(sql,[account])).rows))
 return result
}
