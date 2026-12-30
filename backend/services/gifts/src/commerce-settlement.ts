import { randomUUID } from "node:crypto"
import type { PoolClient } from "pg"
import type { GiftsStore } from "./store.js"
import { GiftsError } from "./contracts.js"
import type { CommerceProduct, verified } from "./commerce-provider.js"

// Hosted checkout, Google Play and the App Store call this inside the existing account gate.
// Provider verification, job fencing and reservation locks precede settlement.
export async function settleCommerce(
  db: PoolClient,
  gifts: GiftsStore,
  job: { account_id: string; kind: "payment" | "refund"; resource_id: string },
  r: Record<string, any>,
  provider: string,
  e: NonNullable<ReturnType<typeof verified>>,
) {
  if (
    e.orderId !== r.id ||
    e.operationId !== job.resource_id ||
    r.account_id !== job.account_id ||
    r.price_amount !== e.amount ||
    r.currency !== e.currency
  )
    throw new GiftsError(409, "PAYMENT_EVIDENCE_CONFLICT")
  const previous = (
    await db.query(
      "SELECT * FROM commerce_verified_evidence WHERE provider=$1 AND event_id=$2",
      [provider, e.eventId],
    )
  ).rows[0]
  if (previous) {
    if (
      previous.evidence_hash !== e.fingerprint ||
      previous.account_id !== job.account_id
    )
      throw new GiftsError(409, "PAYMENT_EVIDENCE_CONFLICT")
  } else
    await db.query(
      "INSERT INTO commerce_verified_evidence(id,account_id,order_id,payment_attempt_id,refund_id,provider,event_id,transaction_id,outcome,amount,currency,evidence_hash,occurred_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",
      [
        randomUUID(),
        job.account_id,
        r.id,
        job.kind === "payment" ? job.resource_id : null,
        job.kind === "refund" ? job.resource_id : null,
        provider,
        e.eventId,
        e.transactionId,
        e.outcome,
        e.amount,
        e.currency,
        e.fingerprint,
        e.occurredAt,
      ],
    )
  if (job.kind === "payment") {
    if (e.outcome === "paid") {
      if (r.payment_state === "closed")
        throw new GiftsError(409, "LATE_PAYMENT_REQUIRES_REVIEW")
      if (r.payment_state !== "paid") {
        const product = r.product_snapshot as CommerceProduct,
          tx = randomUUID(),
          lot = randomUUID()
        await db.query(
          "INSERT INTO ledger_transactions(id,account_id,reason,source_id,request_hash,policy_version) VALUES($1,$2,'purchase_credit',$3,$4,'commerce-core-v1')",
          [tx, job.account_id, r.id, e.fingerprint],
        )
        await db.query(
          "INSERT INTO asset_lots(id,account_id,asset_type,asset_id,source,balance_units,policy_version,issuance_transaction_id) VALUES($1,$2,$3,$4,'paid',$5,'commerce-core-v1',$6)",
          [
            lot,
            job.account_id,
            product.assetType,
            product.assetId,
            product.units,
            tx,
          ],
        )
        await db.query(
          "INSERT INTO ledger_entries(account_id,transaction_id,line_no,lot_id,direction,units) VALUES($1,$2,1,$3,'credit',$4)",
          [job.account_id, tx, lot, product.units],
        )
        await db.query(
          "UPDATE commerce_orders SET payment_state='paid',fulfillment_state='fulfilled',credit_transaction_id=$2,paid_at=clock_timestamp(),version=version+1,updated_at=clock_timestamp() WHERE id=$1",
          [r.id, tx],
        )
        const walletVersion = await gifts.bump(db, job.account_id)
        await gifts.event(
          db,
          job.account_id,
          "AssetLedgerCommitted.v1",
          tx,
          1,
          {
            transactionId: tx,
            walletVersion,
            reason: "purchase_credit",
            sourceId: r.id,
          },
        )
        await gifts.event(
          db,
          job.account_id,
          "PurchaseFulfilled.v1",
          r.id,
          r.version + 1,
          { orderId: r.id, transactionId: tx },
        )
      }
      await db.query(
        "UPDATE commerce_payment_attempts SET state='succeeded',finished_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id=$1",
        [job.resource_id],
      )
    } else {
      await db.query(
        "UPDATE commerce_payment_attempts SET state='failed',finished_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id=$1",
        [job.resource_id],
      )
      await db.query(
        "UPDATE commerce_orders SET payment_state='awaiting_payment',version=version+1,updated_at=clock_timestamp() WHERE id=$1",
        [r.id],
      )
    }
  } else {
    const refund = (
        await db.query("SELECT * FROM commerce_refunds WHERE id=$1", [
          job.resource_id,
        ])
      ).rows[0],
      lots = (
        await db.query(
          "SELECT l.*,x.units FROM commerce_refund_reservations x JOIN asset_lots l ON(l.account_id,l.id)=(x.account_id,x.lot_id) WHERE x.refund_id=$1 AND x.state='held' ORDER BY l.id FOR UPDATE OF l",
          [job.resource_id],
        )
      ).rows
    if (
      !refund ||
      !["reserved", "pending"].includes(refund.state) ||
      !lots.length
    )
      throw new GiftsError(409, "REFUND_RESERVATION_CHANGED")
    const captured = e.outcome === "refunded",
      tx = captured ? randomUUID() : null
    if (captured)
      await db.query(
        "INSERT INTO ledger_transactions(id,account_id,reason,source_id,request_hash,policy_version,original_transaction_id) VALUES($1,$2,'purchase_refund',$3,$4,'commerce-core-v1',$5)",
        [tx, job.account_id, refund.id, e.fingerprint, r.credit_transaction_id],
      )
    for (const [i, l] of lots.entries()) {
      await db.query(
        "UPDATE asset_lots SET reserved_units=reserved_units-$3,balance_units=balance_units-$4,updated_at=clock_timestamp() WHERE account_id=$1 AND id=$2",
        [job.account_id, l.id, l.units, captured ? l.units : 0],
      )
      if (captured)
        await db.query(
          "INSERT INTO ledger_entries(account_id,transaction_id,line_no,lot_id,direction,units) VALUES($1,$2,$3,$4,'debit',$5)",
          [job.account_id, tx, i + 1, l.id, l.units],
        )
    }
    await db.query(
      "UPDATE commerce_refund_reservations SET state=$2,updated_at=clock_timestamp() WHERE refund_id=$1",
      [refund.id, captured ? "captured" : "released"],
    )
    await db.query(
      "UPDATE commerce_refunds SET state=$2,debit_transaction_id=$3,finished_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id=$1",
      [refund.id, captured ? "refunded" : "failed", tx],
    )
    await db.query(
      "UPDATE commerce_orders SET version=version+1,updated_at=clock_timestamp() WHERE id=$1",
      [r.id],
    )
    const walletVersion = await gifts.bump(db, job.account_id)
    if (captured)
      await gifts.event(db, job.account_id, "AssetLedgerCommitted.v1", tx!, 1, {
        transactionId: tx,
        walletVersion,
        reason: "purchase_refund",
        sourceId: refund.id,
      })
    await gifts.event(
      db,
      job.account_id,
      captured ? "RefundCaptured.v1" : "RefundReleased.v1",
      refund.id,
      1,
      { refundId: refund.id, orderId: r.id, transactionId: tx },
    )
  }
  await gifts.audit(db, job.account_id)
}
