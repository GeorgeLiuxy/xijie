import { randomUUID } from "node:crypto"
import type { PoolClient } from "pg"
import type { GiftsStore } from "./store.js"
import { GiftsError, hash, missing } from "./contracts.js"
import { settleCommerce } from "./commerce-settlement.js"
import { verified } from "./commerce-provider.js"
import type { GooglePlayInspection } from "./google-play-verifier.js"

type Row = Record<string, any>
type Purchased = Extract<GooglePlayInspection, { state: "purchased" }>
const channel = "google-play"
const digest = (v: object) => hash(JSON.stringify(v))
const providerBinding = (p: Row) =>
  digest({ packageName: p.package_name, mode: p.mode })

export function sgdMinor(money: Purchased["totalPaid"]) {
  if (
    money.currencyCode !== "SGD" ||
    !/^\d{1,8}$/.test(money.units) ||
    !Number.isInteger(money.nanos) ||
    money.nanos < 0 ||
    money.nanos >= 1_000_000_000 ||
    money.nanos % 10_000_000 !== 0
  )
    return null
  const total = Number(money.units) * 100 + money.nanos / 10_000_000
  return total > 0 && total <= 2147483647 ? total : null
}

async function settle(
  db: PoolClient,
  gifts: GiftsStore,
  p: Row,
  operationId: string,
  kind: "payment" | "refund",
  occurredAt: string,
) {
  const order = (
    await db.query(
      `SELECT o.*,q.price_amount,q.currency,q.product_snapshot FROM commerce_orders o
    JOIN commerce_quotes q ON q.id=o.quote_id WHERE o.account_id=$1 AND o.id=$2 AND q.channel='google-play'`,
      [p.account_id, p.order_id],
    )
  ).rows[0]
  if (!order || order.price_amount !== p.price_minor || !p.store_order_id)
    throw missing()
  const input = {
    orderId: order.id,
    operationId,
    amount: order.price_amount,
    currency: order.currency,
    channel,
  }
  const evidence = verified(
    {
      status: "verified",
      evidence: {
        orderId: order.id,
        operationId,
        amount: order.price_amount,
        currency: order.currency,
        transactionId: p.store_order_id,
        eventId: kind + "-" + p.fingerprint,
        outcome: kind === "payment" ? "paid" : "refunded",
        occurredAt,
      },
    },
    input,
    kind,
  )
  if (!evidence) throw new GiftsError(409, "GOOGLE_PLAY_EVIDENCE_INVALID")
  await settleCommerce(
    db,
    gifts,
    { account_id: p.account_id, kind, resource_id: operationId },
    order,
    channel,
    evidence,
  )
}

export async function fulfillPlay(
  db: PoolClient,
  gifts: GiftsStore,
  p: Row,
  intent: Row,
  e: Purchased,
) {
  const orderId = randomUUID(),
    quoteId = randomUUID(),
    attemptId = randomUUID(),
    account = intent.account_id
  const product = {
    id: intent.sku_id,
    version: intent.version,
    name: "40 邮资",
    units: intent.units,
    assetType: "postage",
    assetId: "postage",
    price: { amount: intent.price_minor, currency: "SGD" },
    channel,
  }
  await db.query(
    `INSERT INTO commerce_quotes(id,account_id,acceptance_key,request_hash,product_snapshot,channel,price_amount,currency,expires_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,'SGD',clock_timestamp()+interval '5 minutes')`,
    [
      quoteId,
      account,
      randomUUID(),
      digest({ productId: product.id, quantity: 1, channel }),
      product,
      channel,
      intent.price_minor,
    ],
  )
  await db.query(
    `INSERT INTO commerce_orders(id,account_id,quote_id,acceptance_key,request_hash,payment_state)
    VALUES($1,$2,$3,$4,$5,'confirming')`,
    [orderId, account, quoteId, randomUUID(), digest({ quoteId })],
  )
  await db.query(
    `INSERT INTO commerce_payment_attempts(id,account_id,order_id,acceptance_key,request_hash,provider,provider_binding,state,started_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,'pending',clock_timestamp())`,
    [
      attemptId,
      account,
      orderId,
      randomUUID(),
      digest({ orderId }),
      channel,
      providerBinding(p),
    ],
  )
  await settle(
    db,
    gifts,
    { ...p, order_id: orderId },
    attemptId,
    "payment",
    e.completedAt,
  )
  await db.query("UPDATE play_purchases SET order_id=$2 WHERE id=$1", [
    p.id,
    orderId,
  ])
}

export async function reservePlay(
  db: PoolClient,
  gifts: GiftsStore,
  p: Row,
  key: string,
  external = false,
) {
  const account = p.account_id,
    orderId = p.order_id
  const previous = (
    await db.query(
      `SELECT id,state FROM commerce_refunds WHERE order_id=$1 AND state<>'failed' FOR UPDATE`,
      [orderId],
    )
  ).rows[0]
  if (previous) {
    if (!external) throw new GiftsError(409, "REFUND_ALREADY_PENDING")
    return {
      id: previous.id,
      shortfall: 0,
      done: previous.state === "refunded",
    }
  }
  const lot = (
    await db.query(
      `SELECT l.id,l.balance_units-l.reserved_units remaining,e.units issued FROM commerce_orders o
    JOIN asset_lots l ON l.issuance_transaction_id=o.credit_transaction_id AND l.account_id=o.account_id
    JOIN ledger_entries e ON (e.lot_id,e.transaction_id)=(l.id,l.issuance_transaction_id)
    WHERE o.account_id=$1 AND o.id=$2 AND l.source='paid' FOR UPDATE OF l`,
      [account, orderId],
    )
  ).rows[0]
  if (!lot || lot.issued !== 40 || lot.remaining > lot.issued)
    throw new GiftsError(409, "REFUND_RESERVATION_CHANGED")
  const shortfall = lot.issued - lot.remaining
  if (shortfall && !external)
    throw new GiftsError(409, "REFUND_REQUIRES_REVIEW")
  if (!lot.remaining) return { id: null, shortfall, done: false }
  const id = randomUUID()
  await db.query(
    `INSERT INTO commerce_refunds(id,account_id,order_id,acceptance_key,request_hash,provider,provider_binding,amount,currency)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,'SGD')`,
    [
      id,
      account,
      orderId,
      key,
      digest({ orderId }),
      channel,
      providerBinding(p),
      p.price_minor,
    ],
  )
  await db.query(
    "INSERT INTO commerce_refund_reservations(account_id,refund_id,lot_id,units) VALUES($1,$2,$3,$4)",
    [account, id, lot.id, lot.remaining],
  )
  await db.query(
    "UPDATE asset_lots SET reserved_units=reserved_units+$2,updated_at=clock_timestamp() WHERE id=$1",
    [lot.id, lot.remaining],
  )
  await db.query(
    "UPDATE commerce_orders SET version=version+1,updated_at=clock_timestamp() WHERE id=$1",
    [orderId],
  )
  await gifts.bump(db, account)
  await gifts.event(db, account, "RefundRequested.v1", id, 1, {
    refundId: id,
    orderId,
    state: "reserved",
  })
  return { id, shortfall, done: false }
}

export async function reversePlay(db: PoolClient, gifts: GiftsStore, p: Row) {
  const reservation = await reservePlay(db, gifts, p, randomUUID(), true)
  if (reservation.id && !reservation.done)
    await settle(
      db,
      gifts,
      p,
      reservation.id,
      "refund",
      new Date().toISOString(),
    )
  return reservation.done ? p.shortfall_units : reservation.shortfall
}

// A platform refund can be verified while gifts are still in transit. Their
// later failure must reverse each original debit, but the returned postage
// belongs to the refund. Both movements commit under the same account gate.
export async function recapturePlayReturns(
  db: PoolClient,
  gifts: GiftsStore,
  account: string,
  reversal: string,
) {
  const returned = await db.query(
    `SELECT p.*,l.id AS lot_id,l.issuance_transaction_id,l.balance_units,l.reserved_units,x.units,x.recaptured_units,
      r.id AS refund_id,v.evidence_hash
    FROM ledger_entries x
    JOIN asset_lots l ON (l.account_id,l.id)=(x.account_id,x.lot_id)
    JOIN commerce_orders o ON (o.account_id,o.credit_transaction_id)=(l.account_id,l.issuance_transaction_id)
    JOIN play_purchases p ON (p.account_id,p.order_id)=(o.account_id,o.id)
    LEFT JOIN commerce_refunds r ON r.order_id=o.id AND r.state='refunded'
    LEFT JOIN commerce_verified_evidence v ON v.refund_id=r.id AND v.outcome='refunded'
      AND v.provider='google-play' AND v.transaction_id=p.store_order_id
    WHERE x.account_id=$1 AND x.transaction_id=$2 AND x.direction='credit'
      AND (p.shortfall_units>0 OR r.id IS NOT NULL)
    ORDER BY p.id FOR UPDATE OF p,l`,
    [account, reversal],
  )
  for (const p of returned.rows) {
    if (p.shortfall_units < p.units || p.recaptured_units !== p.units || p.balance_units !== p.units || p.reserved_units)
      throw new GiftsError(409, "REFUND_RESERVATION_CHANGED")
    const shortfall = p.shortfall_units - p.units
    if (!p.refund_id) {
      // A fully spent purchase previously had no units to capture. Its first
      // return now allows the ordinary single refund and evidence to be posted.
      if (p.shortfall_units !== 40 || (await reversePlay(db, gifts, p)) !== shortfall)
        throw new GiftsError(409, "REFUND_RESERVATION_CHANGED")
    } else {
      if (!p.evidence_hash) throw new GiftsError(409, "GOOGLE_PLAY_EVIDENCE_INVALID")
      // Never rewrite a captured reservation, refund, or original ledger entry.
      // A distinct source per refund/reversal also handles multi-lot gifts.
      const tx = randomUUID(), sourceId = p.refund_id + ":" + reversal
      await db.query(
        `INSERT INTO ledger_transactions(id,account_id,reason,source_id,request_hash,policy_version,original_transaction_id)
         VALUES($1,$2,'purchase_refund',$3,$4,'play-refund-recapture-v1',$5)`,
        [tx, account, sourceId, p.evidence_hash, p.issuance_transaction_id],
      )
      await db.query(
        "UPDATE asset_lots SET balance_units=balance_units-$2,updated_at=clock_timestamp() WHERE id=$1",
        [p.lot_id, p.units],
      )
      await db.query(
        "INSERT INTO ledger_entries(account_id,transaction_id,line_no,lot_id,direction,units) VALUES($1,$2,1,$3,'debit',$4)",
        [account, tx, p.lot_id, p.units],
      )
      await gifts.event(db, account, "AssetLedgerCommitted.v1", tx, 1, {
        transactionId: tx, walletVersion: await gifts.bump(db, account),
        reason: "purchase_refund", sourceId,
      })
    }
    // A prior review covered a different amount. Recheck the provider after
    // the last return so chargebacks still receive their own review.
    await db.query(
      `UPDATE play_purchases SET shortfall_units=$2,review_resolution=NULL,
        last_error=CASE WHEN $2=0 THEN 'REFUND_CONFIRMING' ELSE last_error END,
        next_at=CASE WHEN $2=0 THEN clock_timestamp() ELSE next_at END,
        dirty=dirty OR lease_id IS NOT NULL,updated_at=clock_timestamp()
       WHERE id=$1`,
      [p.id, shortfall],
    )
  }
}

// A local rejection or an independently reconciled denial is not a refund payment.
export async function releasePlay(db: PoolClient, gifts: GiftsStore, p: Row) {
  const refund = (
    await db.query(
      `UPDATE commerce_refunds SET state='failed',failure_code='PLAY_REQUEST_REJECTED',
    finished_at=clock_timestamp(),updated_at=clock_timestamp() WHERE order_id=$1 AND ((state='reserved' AND started_at IS NULL) OR (state='pending' AND $2::boolean)) RETURNING id`,
      [p.order_id, !!p.review_action_id],
    )
  ).rows[0]
  if (!refund) throw new GiftsError(409, "REFUND_RESERVATION_CHANGED")
  const result = await db.query(
    `WITH released AS (UPDATE commerce_refund_reservations SET state='released',updated_at=clock_timestamp()
    WHERE refund_id=$1 AND state='held' RETURNING lot_id,units)
    UPDATE asset_lots SET reserved_units=reserved_units-released.units,updated_at=clock_timestamp() FROM released WHERE id=released.lot_id`,
    [refund.id],
  )
  if (result.rowCount !== 1)
    throw new GiftsError(409, "REFUND_RESERVATION_CHANGED")
  await db.query(
    "UPDATE commerce_orders SET version=version+1,updated_at=clock_timestamp() WHERE id=$1",
    [p.order_id],
  )
  await gifts.bump(db, p.account_id)
  await gifts.event(db, p.account_id, "RefundReleased.v1", refund.id, 1, {
    refundId: refund.id,
    orderId: p.order_id,
    transactionId: null,
  })
}
