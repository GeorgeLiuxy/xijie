import { staffCase, staffQueue, updateCase } from './play-support.js'
import { playHealthError } from "./play-health.js"
import type { Pool } from 'pg'
import { displayZone, GiftsError, identifier, invalid, missing, object, uuid, type GiftDefinition } from './contracts.js'

export const adminReasons = {
  retry: { provider_recheck: '重新核查平台结果', delivery_check: '核查发货与消费确认' },
  refund: { customer_request: '已核实用户申请', fulfillment_failed: '无法履约', duplicate_purchase: '重复购买' },
  reject: { request_withdrawn: '用户已撤回', not_eligible: '审核未通过' },
  clear_review: { platform_declined: 'Google Play 已明确确认未退款，工单已留证' },
  resolve: { shortfall_reconciled: '邮资差额已线下核对处理', chargeback_shortfall_reconciled: '拒付和邮资差额均已核实并对账', partial_reconciled: '部分退款已线下对账处理', chargeback_reconciled:'拒付已核实并对账' },
} as const

type Action = keyof typeof adminReasons
export type AdminRole = 'viewer' | 'support' | 'finance'
export type Operator = { reviewer: string; role: AdminRole }
export type AdminCommand = { id: string; purchaseId: string; reviewer: string; operatorRole?: 'support'|'finance'; action: Action; reasonCode: string; expectedRequestedAt?: string | null; expectedShortfall?: number }
type PlayOperations = {
  gifts: { pool: Pool }
  operate(input: AdminCommand): Promise<{ id: string; purchaseId: string; action: string }>
}
const may = (role: AdminRole, action: Action) => role === 'finance' || role === 'support' && action === 'retry'

export function validateCommand(body: unknown, operator: Operator): AdminCommand {
  const input = object(body, ['id', 'purchaseId', 'action', 'reason', 'ticket', 'confirmation','expectedRequestedAt','expectedShortfall'])
  const action = input.action
  if (typeof action !== 'string' || !Object.hasOwn(adminReasons, action)) throw invalid()
  const name = action as Action
  if (!may(operator.role, name)) throw new GiftsError(403, 'OPERATOR_PERMISSION_REQUIRED')
  const purchaseId = identifier(input.purchaseId)
  if (typeof input.reason !== 'string' || !Object.hasOwn(adminReasons[name], input.reason)) throw invalid()
  if (input.confirmation !== purchaseId.slice(-8)) throw new GiftsError(422, 'CONFIRMATION_REQUIRED')
  const ticket = input.ticket ?? ''
  if (typeof ticket !== 'string' || (ticket !== '' || name !== 'retry') && !/^[A-Z]{2,10}-[0-9]{1,16}$/.test(ticket)) throw invalid()
  const snapshot = input.expectedRequestedAt
  const checkingRequest = name === 'refund' || name === 'reject'
  if (checkingRequest) {
    if (snapshot !== null && (typeof snapshot !== 'string' || !Number.isFinite(Date.parse(snapshot))
      || new Date(snapshot).toISOString() !== snapshot)) throw invalid()
    if (name === 'reject' && snapshot === null) throw invalid()
  } else if (snapshot !== undefined) throw invalid()
  const units = input.expectedShortfall
  if (input.reason === 'shortfall_reconciled' || input.reason === 'chargeback_shortfall_reconciled') {
    if (typeof units !== 'number' || !Number.isInteger(units) || units < 1 || units > 40) throw invalid()
  } else if (units !== undefined) throw invalid()
  return {
    id: identifier(input.id), purchaseId, action: name, reviewer: operator.reviewer,
    ...(ticket.startsWith('ELY-') && operator.role!=='viewer' ? {operatorRole:operator.role} : {}),
    reasonCode: input.reason + (ticket ? '.' + ticket : ''),
    ...(checkingRequest ? { expectedRequestedAt:snapshot as string|null } : {}),
    ...(typeof units === 'number' ? { expectedShortfall:units } : {}),
  }
}

const queues = {
  all: 'TRUE',
  review: "p.status='review' AND p.review_resolution IS NULL AND p.review_action_id IS NULL",
  rechecking: 'p.review_action_id IS NOT NULL',
  resolved: 'p.review_resolution IS NOT NULL',
  platform: "(p.void_hint='refund_review' OR p.last_error='REFUND_REVIEW') AND p.status NOT IN ('refunded','cancelled') AND p.review_action_id IS NULL",
  approvals: 'p.refund_requested_at IS NOT NULL AND p.refund_approved_at IS NULL AND p.status=\'consumed\'',
  refunding: "p.refund_approved_at IS NOT NULL AND p.status NOT IN ('refunded','review')",
  delayed: "p.next_at <= clock_timestamp() AND (p.lease_until IS NULL OR p.lease_until <= clock_timestamp()) AND p.review_resolution IS NULL",
  failed: "p.last_error IS NOT NULL AND p.review_resolution IS NULL AND p.status NOT IN ('cancelled','refunded')",
} as const
const states = ['verifying','pending','credited','consumed','cancelled','refunded','review']
// Explicit projection: no token, raw store order ID, customer identity, or provider payload leaves PostgreSQL.
const columns = `
 p.id, p.order_id AS "orderId", p.product_id AS "productId", p.mode, p.status,
 p.created_at AS "createdAt", p.updated_at AS "updatedAt", p.consumed_at AS "consumedAt",
 p.refund_requested_at AS "requestedAt", p.refund_approved_at AS "approvedAt", p.refund_sent_at AS "sentAt",
 p.review_resolution AS "resolution", p.shortfall_units AS "shortfall",p.review_action_id AS "reviewActionId",
 p.next_at AS "nextAt", p.lease_id IS NOT NULL AS busy, p.void_hint IS NOT NULL AS "voidSeen",
 COALESCE(p.void_hint='chargeback',false) AS chargeback,
 COALESCE(p.void_hint='refund_review' OR p.last_error='REFUND_REVIEW',false) AS "platformReview",
 p.attempts, CASE WHEN p.last_error ~ '^[A-Z][A-Z_0-9]{1,59}$' THEN p.last_error
   WHEN p.last_error IS NOT NULL THEN 'PROVIDER_ERROR' END AS error,
 CASE WHEN p.store_order_id IS NOT NULL THEN right(p.store_order_id,5) END AS "storeSuffix",
 p.account_id IS NOT NULL AS bound, COALESCE(q.price_amount,p.price_minor) AS "amountMinor",q.currency,
 o.payment_state AS "paymentState",o.fulfillment_state AS "fulfillmentState",o.paid_at AS "paidAt"
`
const from = ` FROM play_purchases p
 LEFT JOIN commerce_orders o ON o.id=p.order_id AND o.account_id=p.account_id
 LEFT JOIN commerce_quotes q ON q.id=o.quote_id AND q.account_id=o.account_id `

function allowed(row: Record<string,unknown>, operator: Operator) {
  const actions: Action[] = []
  const mayReview = !row.approvedAt || !!row.approver && row.approver !== operator.reviewer
  if (!row.busy && !row.resolution && !['refunded','cancelled'].includes(String(row.status))) {
    actions.push('retry')
    if (row.reviewActionId) return actions.filter(action => may(operator.role,action))
    if (!row.approvedAt && !row.voidSeen && row.status === 'consumed' && row.orderId) {
      actions.push('refund')
      if (row.requestedAt) actions.push('reject')
    }
    if (row.status === 'review') {
      if (mayReview && ['REFUND_REVIEW','REFUND_CHECK_REQUIRED'].includes(String(row.error))) actions.push('clear_review')
      if (!row.approvedAt && !row.voidSeen && !row.orderId && row.bound && row.storeSuffix && ['PRICE_MISMATCH','ACCOUNT_CLOSED'].includes(String(row.error))) actions.push('refund')
      const refund = row.refund as {state:string}|null
      if (row.error === 'PARTIAL_REFUND' && mayReview) actions.push('resolve')
      else if (['REFUND_SHORTFALL','CHARGEBACK'].includes(String(row.error)) && refund?.state !== 'pending' && refund?.state !== 'reserved') actions.push('resolve')
    }
  }
  return actions.filter(action => may(operator.role,action))
}

const pageSize = 30
export class PlayAdminStore {
  constructor(private readonly play: PlayOperations) {}
  cases(body:unknown,operator:Operator) { return staffQueue(this.play.gifts.pool,body,operator) }
  followup(body:unknown,operator:Operator) { return staffCase(this.play.gifts.pool,body,operator) }
  respond(body:unknown,operator:Operator) { return updateCase(this.play.gifts.pool,body,operator) }
  async list(body: unknown) {
    const { queue='all', mode='', state='', search='', cursor } = object(body, ['queue','mode','state','search','cursor'])
    if (typeof queue !== 'string' || !Object.hasOwn(queues, queue) || typeof search !== 'string'
      || typeof mode !== 'string' || !['test','live',''].includes(mode) || typeof state !== 'string' || state && !states.includes(state)) throw invalid()
    const values: string[] = []
    const param = (value:string) => '$' + values.push(value)
    const where: string[] = ['p.erased_at IS NULL',queues[queue as keyof typeof queues]]
    if (state) where.push('p.status='+param(state))
    if (mode) where.push('p.mode='+param(mode))
    if (search) {
      if (uuid.test(search)) {
        const v = param(search)
        where.push(`(p.id=${v} OR p.intent_id=${v} OR p.account_id=${v} OR p.order_id=${v})`)
      } else if (/^GPA\.[0-9-]{8,40}$/.test(search)) where.push('p.store_order_id='+param(search))
      else throw invalid()
    }
    if (cursor !== undefined) {
      const c = object(cursor, ['created','id'])
      // Keep microseconds from PostgreSQL. JavaScript Date rounding would skip adjacent rows.
      if (typeof c.created !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(c.created) || !Number.isFinite(Date.parse(c.created))) throw invalid()
      where.push(`(p.created_at,p.id)<(${param(c.created)}::timestamptz,${param(identifier(c.id))}::uuid)`)
    }
    const result = await this.play.gifts.pool.query(`SELECT ${columns},
      to_char(p.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created
      ${from} WHERE ${where.join(' AND ')} ORDER BY p.created_at DESC,p.id DESC LIMIT ${pageSize+1}`, values)
    const rows = result.rows.slice(0,pageSize)
    const last = rows.at(-1)
    const health = (await this.play.gifts.pool.query(`SELECT through_at AS "throughAt",worker_at AS "workerAt",
      ${playHealthError} AS error,
      (SELECT min(next_at) FROM play_purchases WHERE next_at<=statement_timestamp()) AS "oldestDueAt",
      (SELECT count(*)::int FROM play_messages WHERE purchase_id IS NULL AND kind='refund_review') AS unmatched,
      (SELECT count(*)::int FROM play_purchases p WHERE p.erased_at IS NULL AND ${queues.platform}) AS "awaitingReview"
      FROM play_scan s WHERE singleton`)).rows[0]
    return {
      health,
      items: rows.map(({ created, ...row }) => row),
      next: result.rows.length > pageSize ? { created: last.created, id: last.id } : null,
    }
  }

  async delivery(body: unknown, operator: Operator) {
    if (operator.role!=='support' && operator.role!=='finance') throw new GiftsError(403,'OPERATOR_PERMISSION_REQUIRED')
    const delivery=identifier(object(body,['id']).id)
    // An exact receipt, never a person or account search. Follow the actual
    // lots of this debit, including mixed sources and refund recaptures.
    const result=await this.play.gifts.pool.query(`SELECT d.id,d.status,d.quantity,d.cost,d.source,
      d.gift_snapshot->>'id' AS "giftId",d.gift_snapshot->>'name' AS name,d.gift_snapshot->'version' AS version,
      d.gift_snapshot->>'effect' AS effect,d.gift_snapshot->>'render' AS render,d.gift_snapshot->'available' AS available,
      d.created_at AS "createdAt", d.scheduled_arrival_at AS "scheduledAt", d.arrived_at AS "arrivedAt",
      d.failed_at AS "failedAt", d.debit_transaction_id AS "debitId", d.reversal_transaction_id AS "reversalId",
      (SELECT jsonb_agg(DISTINCT jsonb_build_object('id',n.gift_snapshot->>'id',
        'effect',n.gift_snapshot->>'effect','render',n.gift_snapshot->>'render'))
        FROM gift_deliveries n WHERE d.status='arrived' AND n.status='arrived'
        AND n.account_id=d.account_id AND n.person_id=d.person_id AND n.created_at>d.created_at
        AND n.person_snapshot->>'worldId'=d.person_snapshot->>'worldId' AND n.gift_snapshot->>'available'='true') AS newer,
      (SELECT COALESCE(json_agg(x ORDER BY x.line),'[]'::json) FROM (
        SELECT e.line_no AS line,e.units,l.source AS origin,l.asset_type AS asset,
          c.units AS returned,c.recaptured_units AS recaptured,
          o.id AS "orderId",p.id AS "purchaseId",p.mode,p.status AS "paymentStatus"
        FROM ledger_entries e
        JOIN asset_lots l ON l.id=e.lot_id AND l.account_id=e.account_id
        LEFT JOIN ledger_entries c ON c.account_id=e.account_id AND c.transaction_id=d.reversal_transaction_id
          AND c.lot_id=e.lot_id AND c.line_no=e.line_no AND c.direction='credit'
        LEFT JOIN commerce_orders o ON o.account_id=l.account_id AND o.credit_transaction_id=l.issuance_transaction_id
        LEFT JOIN play_purchases p ON p.order_id=o.id AND p.account_id=o.account_id AND p.erased_at IS NULL
        WHERE e.account_id=d.account_id AND e.transaction_id=d.debit_transaction_id AND e.direction='debit'
      ) x) AS funding
      FROM gift_deliveries d JOIN gifts_account_write_gates g ON g.account_id=d.account_id AND g.erased_at IS NULL
      WHERE d.id=$1`,[delivery])
    if (!result.rows.length) throw new GiftsError(404,'DELIVERY_NOT_FOUND')
    const {newer,effect,render,available,...receipt}=result.rows[0]
    const zone=available===true?displayZone({id:receipt.giftId,effect,render}):null
    return {...receipt,zone, newerInZone:!!zone && !!newer?.some((item:GiftDefinition)=>displayZone(item)===zone)}
  }

  async detail(body: unknown, operator: Operator) {
    const id = identifier(object(body,['id']).id)
    // One statement so the order, lots, credit, reversal and audit are from the same snapshot.
    const { rows } = await this.play.gifts.pool.query(`SELECT ${columns},
      p.intent_id AS "intentId",o.credit_transaction_id AS "creditId",
      (SELECT reviewer FROM play_actions WHERE purchase_id=p.id AND action='refund'
        ORDER BY created_at DESC,id DESC LIMIT 1) AS approver,
      (SELECT json_build_object('issued',sum(e.units),'remaining',sum(l.balance_units),'reserved',sum(l.reserved_units))
        FROM ledger_entries e JOIN asset_lots l ON l.id=e.lot_id AND l.account_id=e.account_id
        WHERE e.transaction_id=o.credit_transaction_id AND e.account_id=o.account_id AND e.direction='credit') AS lots,
      (SELECT json_build_object('id',r.id,'state',r.state,'debitId',r.debit_transaction_id)
        FROM commerce_refunds r WHERE r.order_id=o.id AND r.account_id=o.account_id ORDER BY r.created_at DESC,r.id DESC LIMIT 1) AS refund,
      (SELECT COALESCE(json_agg(a ORDER BY a.at DESC,a.id DESC),'[]'::json) FROM (
        SELECT id,action,reviewer,reason_code AS "reasonCode",created_at AS at FROM play_actions WHERE purchase_id=p.id
        ORDER BY created_at DESC,id DESC LIMIT 50) a) AS history
      ${from} WHERE p.id=$1 AND p.erased_at IS NULL`, [id])
    if (!rows.length) throw missing()
    const row = rows[0]
    return { ...row, allowed: allowed(row, operator) }
  }

  async operate(input: AdminCommand) {
    // Replays and state checks are atomic inside PlayStore. Never trust the actions the UI displayed.
    const { id, purchaseId, action } = await this.play.operate(input)
    return { id, purchaseId, action }
  }
}
