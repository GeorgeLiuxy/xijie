import type { PoolClient } from "pg"
import type { GiftsStore } from "./store.js"
import { GiftsError } from "./contracts.js"
import { fulfillStorePurchase, reserveStorePurchase, reverseStorePurchase } from "./store-ledger.js"
import type { GooglePlayInspection } from "./google-play-verifier.js"

type Row = Record<string, any>
type Purchased = Extract<GooglePlayInspection, { state: "purchased" }>
const channel = "google-play"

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

export async function fulfillPlay(
  db: PoolClient,
  gifts: GiftsStore,
  p: Row,
  intent: Row,
  e: Purchased,
) {
  const orderId = await fulfillStorePurchase(db, gifts, p, intent, e.completedAt, channel)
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
  return reserveStorePurchase(db, gifts, p, key, external, channel)
}

export async function reversePlay(db: PoolClient, gifts: GiftsStore, p: Row) {
  return reverseStorePurchase(db, gifts, p, channel)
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
