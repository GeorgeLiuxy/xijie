import {randomInt} from 'node:crypto'
import type {Pool,PoolClient} from 'pg'
import {GiftsError, hash, identifier, invalid, missing, object} from './contracts.js'
import type {Operator} from './play-admin-store.js'
import type {PlayConfig} from './play-config.js'

type Db = Pool|PoolClient
type Target = 'order'|'purchase'
type Team = 'support'|'finance'
type Event = 'open'|'reopen'|'claim'|'release'|'handoff'|'wait'|'resolve'
type Outcome = 'credited'|'no_refund'|'released'|'cancelled'|'refunded'|'reviewed'|'delivered'|'returned'
type Issue = 'missing'|'balance'|'refund'|'delivery'
type State = {
  ticket:string; issue:Issue; delivery_id:string|null; event:Event; version:number; outcome:Outcome|null
  team:Team; assignee:string|null; opened_at:Date; created_at:Date; next_check_at:Date|null; due:boolean
}
const stale=()=>new GiftsError(409,'SUPPORT_CHANGED')
const denied=()=>new GiftsError(403,'OPERATOR_PERMISSION_REQUIRED')
const conflict=()=>new GiftsError(409,'IDEMPOTENCY_CONFLICT')
const current=`JOIN LATERAL (SELECT * FROM play_support_events x WHERE x.purchase_id=c.purchase_id
  AND x.account_id=c.account_id ORDER BY x.version DESC LIMIT 1) s ON true`
const fields='c.ticket,c.created_at AS opened_at,s.issue,s.delivery_id,s.event,s.version,s.outcome,s.team,s.assignee,s.created_at,s.next_check_at,s.next_check_at<=statement_timestamp() AS due'
const open=(config:PlayConfig|undefined,account:string)=>config?.supportEnabled===true && (!config.testAccounts || config.testAccounts.has(account))
const userView=(row:State)=>({
  ticket:row.ticket,issue:row.issue,deliveryId:row.delivery_id,version:row.version,openedAt:row.opened_at,updatedAt:row.created_at,
  status:row.outcome?'resolved':row.event==='wait'?'waiting':row.team==='finance'?'finance':row.assignee?'checking':'received',
  outcome:row.outcome,
})
const staffView=(row:State)=>({...userView(row),team:row.team,assignee:row.assignee,nextCheckAt:row.next_check_at,overdue:!!row.due})
function select(kind:Target) { return kind==='order'?'p.order_id':'p.id' }
async function state(db:Db,id:string) {
  return (await db.query<State>(`SELECT ${fields} FROM play_support_cases c ${current} WHERE c.purchase_id=$1`,[id])).rows[0]
}
function expected(input:unknown) {
  if (!Number.isSafeInteger(input) || Number(input)<0 || Number(input)>2147483646) throw invalid()
  return Number(input)
}

export async function customerSupport(pool:Pool,config:PlayConfig|undefined,account:string,kind:Target,id:string) {
  const result=await pool.query<State>(`SELECT ${fields} FROM play_purchases p
    LEFT JOIN (play_support_cases c ${current}) ON c.purchase_id=p.id AND c.account_id=p.account_id
    WHERE ${select(kind)}=$1 AND p.account_id=$2 AND p.erased_at IS NULL`,[identifier(id),account])
  const row=result.rows[0]
  // Unbound purchase submissions do not establish ownership. A lookup hint
  // or the ability to poll an unbound receipt never grants access to a case.
  if (!row) throw missing()
  return {reference:id,enabled:open(config,account),item:row.ticket?userView(row):null}
}

export async function supportHistory(pool:Pool,config:PlayConfig|undefined,account:string,before?:string) {
  const {rows}=await pool.query<State & {purchase_id:string;order_id:string|null}>(`SELECT ${fields},p.id AS purchase_id,p.order_id
    FROM play_support_cases c JOIN play_purchases p ON (p.account_id,p.id)=(c.account_id,c.purchase_id) ${current}
    WHERE c.account_id=$1 AND p.erased_at IS NULL AND ($2::uuid IS NULL OR (c.created_at,c.purchase_id)<
      (SELECT created_at,purchase_id FROM play_support_cases WHERE account_id=$1 AND purchase_id=$2))
    ORDER BY c.created_at DESC,c.purchase_id DESC LIMIT 21`,[account,before===undefined?null:identifier(before)])
  return {enabled:open(config,account),items:rows.slice(0,20).map(row=>({
    ...userView(row),purchaseId:row.purchase_id,orderId:row.order_id,
  })),next:rows.length>20?rows[19].purchase_id:null}
}

type Step={event:Event;team:Team;assignee:string|null;outcome:Outcome|null;issue:Issue;deliveryId:string|null}
async function record(db:PoolClient,account:string,purchase:string,key:string,digest:string,version:number,
    change:Step,actor?:Operator,keepDue?:Date|null) {
  const args=[account,purchase,version+1,key,digest,change.event,actor?.role??'user',actor?.reviewer??null,
    change.issue,change.deliveryId,change.team,change.assignee,change.outcome,keepDue??null]
  await db.query(`INSERT INTO play_support_events(account_id,purchase_id,version,command_id,request_hash,event,
    actor_role,actor,issue,delivery_id,team,assignee,outcome,next_check_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,
      CASE WHEN $13::text IS NULL THEN COALESCE($14::timestamptz,clock_timestamp()+interval '24 hours') END)`,args)
}

// The account gate is also used by erasure and wallet writes. No case action
// enqueues a charge, refund or retry, or alters a purchase or a wallet.
async function mutate(pool:Pool,account:string,kind:Target,id:string,key:string,digest:string,version:number,
    step:(db:PoolClient,purchase:string,row:State|undefined)=>Promise<void>) {
  const db=await pool.connect()
  try {
    await db.query('BEGIN')
    if (!(await db.query('SELECT 1 FROM gifts_account_write_gates WHERE account_id=$1 AND erased_at IS NULL FOR UPDATE',[account])).rowCount) throw missing()
    const target=(await db.query(`SELECT p.id, e.recovery_blocked FROM play_purchases p
      JOIN play_environment e ON e.mode=p.mode AND e.package_name=p.package_name
      WHERE p.account_id=$1 AND ${select(kind)}=$2 AND p.erased_at IS NULL FOR UPDATE OF p`,[account,id])).rows[0]
    if (!target) throw missing()
    if (target.recovery_blocked) throw new GiftsError(409,'RESTORE_REVIEW_REQUIRED')
    const prior=(await db.query('SELECT purchase_id,request_hash FROM play_support_events WHERE account_id=$1 AND command_id=$2',[account,key])).rows[0]
    const row=await state(db,target.id)
    if (prior) {
      if (prior.purchase_id!==target.id || prior.request_hash!==digest) throw conflict()
    } else {
      if ((row?.version??0)!==version) throw stale()
      await step(db,target.id,row)
    }
    const updated=await state(db,target.id)
    if (!updated) throw stale()
    await db.query('COMMIT')
    return updated
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  } finally { db.release() }
}

export async function requestSupport(pool:Pool,config:PlayConfig|undefined,account:string,kind:Target,id:string,key:string,body:unknown) {
  const input=object(body,['version','issue','deliveryId'])
  const issue=input.issue as Issue,version=expected(input.version)
  if (!['missing','balance','refund','delivery'].includes(issue) || (issue!=='delivery' && input.deliveryId!==undefined)) throw invalid()
  const deliveryId=issue==='delivery'?identifier(input.deliveryId):null
  const digest=hash(JSON.stringify(['user',kind,id,version,issue,deliveryId]))
  const row=await mutate(pool,account,kind,identifier(id),identifier(key),digest,version,async(db,purchase,previous)=>{
    if (!open(config,account)) throw new GiftsError(409,'SUPPORT_UNAVAILABLE')
    if (previous && !previous.outcome) throw stale()
    if (deliveryId) {
      const verified=await db.query(`SELECT 1 FROM play_purchases p
        JOIN commerce_orders o ON (o.account_id,o.id)=(p.account_id,p.order_id)
        JOIN asset_lots l ON (l.account_id,l.issuance_transaction_id)=(o.account_id,o.credit_transaction_id)
        JOIN ledger_entries e ON (e.account_id,e.lot_id)=(l.account_id,l.id) AND e.direction='debit'
        JOIN gift_deliveries d ON (d.account_id,d.debit_transaction_id)=(e.account_id,e.transaction_id)
        WHERE p.id=$1 AND p.account_id=$2 AND d.id=$3 LIMIT 1`,[purchase,account,deliveryId])
      if (!verified.rowCount) throw new GiftsError(422,'DELIVERY_NOT_LINKED')
    }
    if (!previous) {
      let inserted=false
      for (let i=0;i<4 && !inserted;i++) {
        const ticket='ELY-'+randomInt(100000000000,1000000000000)
        inserted=!!(await db.query('INSERT INTO play_support_cases(account_id,purchase_id,ticket) VALUES($1,$2,$3) ON CONFLICT(ticket) DO NOTHING',[account,purchase,ticket])).rowCount
      }
      if (!inserted) throw new GiftsError(503,'SUPPORT_UNAVAILABLE')
    }
    await record(db,account,purchase,key,digest,version,{event:previous?'reopen':'open',issue,deliveryId,team:'support',assignee:null,outcome:null})
  })
  return {reference:id,enabled:open(config,account),item:userView(row)}
}

function authorize(operator:Operator) {
  if (!['support','finance'].includes(operator.role)) throw denied()
}
type Entry=State & {purchase_id:string;order_id:string|null;mode:string}
export async function staffQueue(pool:Pool,body:unknown,operator:Operator) {
  authorize(operator)
  const {filter='open',ticket='',before}=object(body,['filter','ticket','before'])
  if (typeof filter!=='string'||!['open','mine','overdue','closed'].includes(filter) ||
      typeof ticket!=='string'||ticket!==''&&!/^ELY-[1-9][0-9]{11}$/.test(ticket)) throw invalid()
  const {rows}=await pool.query<Entry>(`SELECT ${fields},c.purchase_id,p.order_id,p.mode
    FROM play_support_cases c JOIN play_purchases p ON (p.account_id,p.id)=(c.account_id,c.purchase_id) ${current}
    WHERE p.erased_at IS NULL AND (
      CASE WHEN $1<>'' THEN c.ticket=$1 WHEN $2='closed' THEN s.outcome IS NOT NULL
        ELSE s.outcome IS NULL AND ($2<>'mine' OR s.assignee=$3 AND s.team=$4) AND ($2<>'overdue' OR s.next_check_at<=statement_timestamp()) END)
    AND ($5::uuid IS NULL OR (c.created_at,c.purchase_id)>
      (SELECT created_at,purchase_id FROM play_support_cases WHERE purchase_id=$5))
    ORDER BY c.created_at,c.purchase_id LIMIT 31`,[ticket,filter,operator.reviewer,operator.role,before===undefined?null:identifier(before)])
  return {items:rows.slice(0,30).map(row=>({...staffView(row),purchaseId:row.purchase_id,orderId:row.order_id,mode:row.mode})),
    next:rows.length>30?rows[29].purchase_id:null}
}

function choices(row:State,operator:Operator) {
  if (row.outcome || row.team!==operator.role) return []
  if (!row.assignee) return ['claim']
  if (row.assignee!==operator.reviewer) return row.due?['claim']:[]
  return ['release','handoff',...(row.event!=='wait'||row.due?['wait']:[]),'resolve']
}
type Facts={
  status:string; refund_state:string|null; fulfillment_state:string|null; refund_requested_at:Date|null; review_resolution:string|null
  dirty:boolean; lease_id:string|null; void_hint:string|null;delivery:string|null; reversal:string|null
}
function outcomes(row:State,facts:Facts):Outcome[] {
  if (row.issue==='delivery') {
    if (facts.delivery==='arrived') return ['delivered']
    if (facts.delivery==='delivery_failed' && facts.reversal) return ['returned']
    return []
  }
  if (facts.dirty || facts.lease_id) return []
  if (facts.status==='refunded') return ['refunded']
  if (facts.status==='cancelled') return ['cancelled']
  if (facts.status==='review' && facts.review_resolution && row.team==='finance') return ['reviewed']
  if (!facts.void_hint && !facts.refund_requested_at && facts.status==='consumed' && facts.fulfillment_state==='fulfilled') {
    if (facts.refund_state && facts.refund_state!=='failed') return []
    if (row.issue==='refund') return [facts.refund_state==='failed'?'released':'no_refund']
    return ['credited']
  }
  return []
}
const evidence=(delivery:'$2'|'s.delivery_id')=>`SELECT p.status,p.dirty,p.lease_id,p.void_hint,p.refund_requested_at,p.review_resolution,o.fulfillment_state,
  d.status AS delivery,d.reversal_transaction_id AS reversal,p.mode,
  (SELECT r.state FROM commerce_refunds r WHERE r.order_id=p.order_id ORDER BY r.created_at DESC,r.id DESC LIMIT 1) AS refund_state
  FROM play_purchases p LEFT JOIN commerce_orders o ON (o.account_id,o.id)=(p.account_id,p.order_id)
  LEFT JOIN gift_deliveries d ON d.account_id=p.account_id AND d.id=${delivery}
  WHERE p.id=$1 AND p.erased_at IS NULL`

export async function staffCase(pool:Pool,body:unknown,operator:Operator) {
  authorize(operator)
  const purchase=identifier(object(body,['purchaseId']).purchaseId)
  // Return one consistent snapshot, including the evidence for any offered
  // resolution. Every write checks the same facts again under the account lock.
  const {rows}=await pool.query<State & Facts & {history:unknown[];mode:string}>(`
    SELECT ${fields},facts.*,
     (SELECT json_agg(entry ORDER BY entry.version DESC) FROM
       (SELECT version,event,actor_role AS role,actor,team,issue,outcome,created_at AS at
        FROM play_support_events WHERE purchase_id=c.purchase_id ORDER BY version DESC LIMIT 30) entry) AS history
    FROM play_support_cases c ${current}
    JOIN LATERAL (${evidence('s.delivery_id')}) facts ON true WHERE c.purchase_id=$1`,[purchase])
  const row=rows[0]
  if (!row) throw missing()
  const results=outcomes(row,row)
  return {purchaseId:purchase,mode:row.mode,...staffView(row),history:row.history,
    allowed:choices(row,operator).filter(v=>v!=='resolve'||results.length),outcomes:results}
}

export async function updateCase(pool:Pool,body:unknown,operator:Operator) {
  authorize(operator)
  const input=object(body,['purchaseId','id','version','event','outcome'])
  const purchase=identifier(input.purchaseId),key=identifier(input.id),version=expected(input.version),event=input.event as Event
  if (!['claim','release','wait','handoff','resolve'].includes(event) || !version) throw invalid()
  if (event==='resolve'?typeof input.outcome!=='string'||input.outcome.length>20:input.outcome!==undefined) throw invalid()
  const outcome=(input.outcome??null) as Outcome|null
  const digest=hash(JSON.stringify([operator.role,operator.reviewer,purchase,version,event,outcome]))
  const account=(await pool.query('SELECT account_id FROM play_support_cases WHERE purchase_id=$1',[purchase])).rows[0]?.account_id
  if (!account) throw missing()
  const row=await mutate(pool,account,'purchase',purchase,key,digest,version,async(db,id,previous)=>{
    if (!previous || !choices(previous,operator).includes(event)) throw denied()
    if (outcome!==null) {
      const facts=(await db.query<Facts>(evidence('$2'),[purchase,previous.delivery_id])).rows[0]
      if (!facts || !outcomes(previous,facts).includes(outcome)) throw new GiftsError(409,'SUPPORT_EVIDENCE_CHANGED')
    }
    const team=event==='handoff'?(previous.team==='support'?'finance':'support'):previous.team
    const assignee=['release','handoff'].includes(event)?null:operator.reviewer
    await record(db,account,id,key,digest,version,{event,issue:previous.issue,deliveryId:previous.delivery_id,team,assignee,outcome},
      operator,event==='wait'||event==='claim' && previous.due?null:previous.next_check_at)
  })
  return {purchaseId:purchase,version:row.version}
}

// A code issued by this service can only be cited on the matching open
// purchase. Existing external tickets retain the separate external review.
export async function verifyLinkedTicket(db:PoolClient,purchase:string,reason:string,reviewer:string,action:string,requestedAt:Date|null,role:Team|undefined) {
  const ticket=reason.split('.').find(part=>part.startsWith('ELY-'))
  if (!ticket) return
  if (!/^ELY-[1-9][0-9]{11}$/.test(ticket) || !reason.endsWith('.'+ticket) || reason.split('.').length!==2)
    throw new GiftsError(409,'SUPPORT_TICKET_MISMATCH')
  // Support is a request to check, never consent to a refund. Only a
  // separate in-app refund request can use this internal reference for
  // approval. Exceptional financial actions need external review evidence.
  if (action!=='retry' && !(action==='refund' && requestedAt && reason.startsWith('customer_request.')))
    throw new GiftsError(409,'SUPPORT_EVIDENCE_REQUIRED')
  const row=await state(db,purchase)
  if (!row || row.ticket!==ticket || row.outcome || row.assignee!==reviewer || row.team!==role || (action!=='retry' && row.team!=='finance'))
    throw new GiftsError(409,'SUPPORT_TICKET_MISMATCH')
}
