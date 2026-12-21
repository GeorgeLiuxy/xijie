import { verifyLinkedTicket } from './play-support.js'
import { playHealthError } from "./play-health.js"
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  randomUUID,
} from "node:crypto"
import type { PoolClient } from "pg"
import type { GiftsStore } from "./store.js"
import {
  hash,
  identifier,
  object,
  invalid,
  missing,
  GiftsError,
} from "./contracts.js"
import { createPlayProvider, type PlayProvider } from "./play-provider.js"
import type { PlayConfig } from "./play-config.js"
import {
  fulfillPlay,
  reversePlay,
  sgdMinor,
  reservePlay,
  releasePlay,
} from "./play-ledger.js"

type Row = Record<string, any>
type Action = {
  id: string
  purchaseId: string
  expectedRequestedAt?: string | null
  expectedShortfall?: number
  action: "retry" | "refund" | "resolve" | "reject" | "clear_review"
  reviewer: string
  operatorRole?: 'support' | 'finance'
  reasonCode: string
}
type Inspection = Awaited<ReturnType<PlayProvider["inspect"]>>
const conflict = () => new GiftsError(409, "IDEMPOTENCY_CONFLICT")
const mismatch = () => new GiftsError(409, "GOOGLE_PLAY_ACCOUNT_MISMATCH")
const unavailable = () => new GiftsError(503, "GOOGLE_PLAY_UNAVAILABLE")
const digest = (value: object) => hash(JSON.stringify(value))
const stale = () => new GiftsError(409, "PLAY_STATE_CHANGED")
const fingerprint = (pkg: string, token: string) => hash(pkg + "\0" + token)
// Reconciliation closes the case without changing the financial outcome.
// A new notification, lease or outstanding refund must still block checkout.
const resolvedReview = `(p.status='review' AND p.account_id=$1 AND p.erased_at IS NULL
  AND p.last_error IN ('REFUND_SHORTFALL','CHARGEBACK','PARTIAL_REFUND')
  AND p.review_resolution IS NOT NULL AND p.review_action_id IS NULL
  AND p.next_at IS NULL AND p.lease_id IS NULL AND NOT p.dirty
  AND EXISTS (SELECT 1 FROM play_actions a WHERE a.purchase_id=p.id
    AND a.action='resolve' AND a.reason_code=p.review_resolution)
  AND NOT EXISTS (SELECT 1 FROM commerce_refunds r WHERE r.order_id=p.order_id
    AND r.state IN ('reserved','pending','review'))) AS review_resolved`
const current = (r: Row) => ({
  status: r.status,
  ...(r.review_resolved === true ? { reviewResolved: true } : {}),
  ...(r.intent_id ? { intentId: r.intent_id } : {}),
  purchaseId: r.id,
  ...(r.order_id ? { orderId: r.order_id } : {}),
})

export class PlayStore {
  constructor(
    readonly gifts: GiftsStore,
    readonly config: PlayConfig,
    readonly provider: PlayProvider = createPlayProvider(config.provider),
  ) {}
  private get pool() {
    return this.gifts.pool
  }
  private get env() {
    return this.config.provider
  }
  async initialize() {
    const args = [
      this.env.mode,
      this.env.packageName,
      hash(this.config.encryptionKey.toString("hex")),
    ]
    await this.pool.query(
      "INSERT INTO play_environment(mode,package_name,key_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
      args,
    )
    if (
      !(
        await this.pool.query(
          "SELECT 1 FROM play_environment WHERE mode=$1 AND package_name=$2 AND key_id=$3 AND NOT recovery_blocked",
          args,
        )
      ).rowCount
    )
      throw Error("Play environment or encryption key mismatch")
  }
  async heartbeat() {
    await this.pool.query(
      "UPDATE play_scan SET worker_at=clock_timestamp() WHERE singleton",
    )
  }
  async available(
    account: string,
    db: PoolClient | GiftsStore["pool"] = this.pool,
  ) {
    if (
      !this.config.purchasesEnabled ||
      (this.config.testAccounts && !this.config.testAccounts.has(account))
    )
      return false
    return !!(
      await db.query(`SELECT 1 FROM play_scan s CROSS JOIN play_environment e WHERE NOT e.recovery_blocked
    AND (${playHealthError}) IS NULL`)
    ).rowCount
  }
  private async tx<T,>(work: (db: PoolClient) => Promise<T>) {
    const db = await this.pool.connect()
    try {
      await db.query("BEGIN")
      const value = await work(db)
      await db.query("COMMIT")
      return value
    } catch (e) {
      await db.query("ROLLBACK")
      throw e
    } finally {
      db.release()
    }
  }
  private seal(token: string, fp: string) {
    const iv = randomBytes(12),
      cipher = createCipheriv("aes-256-gcm", this.config.encryptionKey, iv)
    cipher.setAAD(Buffer.from(fp))
    return Buffer.concat([
      iv,
      cipher.update(token, "utf8"),
      cipher.final(),
      cipher.getAuthTag(),
    ]).toString("base64")
  }
  private open(row: Row) {
    const b = Buffer.from(row.encrypted_token, "base64"),
      d = createDecipheriv(
        "aes-256-gcm",
        this.config.encryptionKey,
        b.subarray(0, 12),
      )
    d.setAAD(Buffer.from(row.fingerprint))
    d.setAuthTag(b.subarray(-16))
    return Buffer.concat([d.update(b.subarray(12, -16)), d.final()]).toString(
      "utf8",
    )
  }
  private async command(
    db: PoolClient,
    account: string,
    key: string,
    requestHash: string,
  ) {
    const old = (
      await db.query(
        "SELECT * FROM play_commands WHERE account_id=$1 AND acceptance_key=$2",
        [account, key],
      )
    ).rows[0]
    if (old && old.request_hash !== requestHash) throw conflict()
    return old
  }
  async intent(account: string, key: string, body: unknown) {
    const x = object(body, ["skuId", "version"])
    if (x.skuId !== "postage-40" || x.version !== 1) throw invalid()
    const fp = digest({ skuId: x.skuId, version: x.version })
    return this.gifts.tx(account, async (db) => {
      const old = await this.command(db, account, key, fp)
      if (!(await this.available(account, db))) throw unavailable()
      if (old) return this.readIntent(account, old.intent_id, db)
      await db.query(
        "INSERT INTO play_accounts(account_id,binding) VALUES($1,$2) ON CONFLICT(account_id) DO NOTHING",
        [account, randomBytes(32).toString("base64url")],
      )
      const active = (
        await db.query(
          `SELECT i.id FROM play_intents i LEFT JOIN play_purchases p ON p.intent_id=i.id
     WHERE i.account_id=$1 AND i.product_id=$2 AND (p.status IN ('pending','credited') OR
     (p.id IS NULL AND i.price_minor=$3 AND i.created_at>clock_timestamp()-interval '15 minutes')) ORDER BY (p.id IS NOT NULL) DESC,i.created_at DESC LIMIT 1`,
          [account, this.env.productId, this.config.amount],
        )
      ).rows[0]
      const id = active?.id ?? randomUUID()
      if (!active)
        await db.query(
          `INSERT INTO play_intents(id,account_id,product_id,sku_id,version,units,price_minor) VALUES($1,$2,$3,'postage-40',1,40,$4)`,
          [id, account, this.env.productId, this.config.amount],
        )
      await db.query(
        "INSERT INTO play_commands(account_id,acceptance_key,request_hash,intent_id) VALUES($1,$2,$3,$4)",
        [account, key, fp, id],
      )
      return this.readIntent(account, id, db)
    })
  }
  async readIntent(
    account: string,
    id: string,
    db: PoolClient | GiftsStore["pool"] = this.pool,
  ) {
    const r = (
      await db.query(
        `SELECT i.product_id,i.price_minor,a.binding,p.id,p.order_id,p.status,${resolvedReview}
    FROM play_intents i JOIN play_accounts a ON a.account_id=i.account_id
    LEFT JOIN play_purchases p ON p.intent_id=i.id WHERE i.account_id=$1 AND i.id=$2`,
        [account, id],
      )
    ).rows[0]
    if (!r) throw missing()
    return {
      intentId: id,
      productId: r.product_id,
      amount: r.price_minor,
      currency: "SGD",
      obfuscatedAccountId: r.binding,
      ...(r.id ? current(r) : { status: "created" }),
    }
  }
  private async receive(
    db: PoolClient,
    token: string,
    hint?: string,
    notify = false,
  ) {
    if (
      typeof token !== "string" ||
      !/^[A-Za-z0-9._~:+/=-]{1,4096}$/.test(token)
    )
      throw invalid()
    const { packageName, productId, mode } = this.env,
      fp = fingerprint(packageName, token)
    const r = (
      await db.query(
        `INSERT INTO play_purchases AS p(id,fingerprint,encrypted_token,mode,package_name,product_id,void_hint)
    VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(fingerprint) DO UPDATE SET
    review_resolution=CASE WHEN p.erased_at IS NULL AND EXCLUDED.void_hint='chargeback' AND p.void_hint IS DISTINCT FROM 'chargeback' THEN NULL ELSE p.review_resolution END,
    void_hint=CASE WHEN p.erased_at IS NOT NULL OR p.void_hint='chargeback' THEN p.void_hint WHEN EXCLUDED.void_hint='chargeback' THEN 'chargeback' WHEN p.status='refunded' THEN p.void_hint WHEN p.void_hint='partial' THEN 'partial' ELSE coalesce(EXCLUDED.void_hint,p.void_hint) END,
    next_at=CASE WHEN $8 AND p.erased_at IS NULL AND (p.status<>'refunded' OR EXCLUDED.void_hint='chargeback') THEN clock_timestamp() ELSE p.next_at END,
    dirty=p.dirty OR ($8 AND p.lease_id IS NOT NULL) RETURNING *`,
        [
          randomUUID(),
          fp,
          this.seal(token, fp),
          mode,
          packageName,
          productId,
          hint ?? null,
          notify,
        ],
      )
    ).rows[0]
    return r
  }
  async purchase(account: string, key: string, body: unknown) {
    const x = object(body, ["purchaseToken", "intentId"]),
      intent = x.intentId === undefined ? null : identifier(x.intentId)
    if (typeof x.purchaseToken !== "string") throw invalid()
    if (x.purchaseToken === "." || x.purchaseToken === "..") throw invalid()
    const token = x.purchaseToken,
      fp = digest({ token: fingerprint(this.env.packageName, token), intent })
    return this.gifts.tx(account, async (db) => {
      const old = await this.command(db, account, key, fp)
      if (old) return this.readPurchase(account, old.purchase_id, db)
      if (intent) await this.readIntent(account, intent, db)
      if (
        (
          await db.query(
            `SELECT 1 FROM play_commands WHERE account_id=$1 AND purchase_id IS NOT NULL AND created_at>clock_timestamp()-interval '1 minute' OFFSET 29 LIMIT 1`,
            [account],
          )
        ).rowCount
      )
        throw new GiftsError(429, "RATE_LIMITED")
      const r = await this.receive(db, token)
      if (r.erased_at || (r.account_id && r.account_id !== account))
        throw mismatch()
      await db.query(
        "INSERT INTO play_commands(account_id,acceptance_key,request_hash,intent_id,purchase_id) VALUES($1,$2,$3,$4,$5)",
        [account, key, fp, intent, r.id],
      )
      return r.status === "review" ? this.readPurchase(account, r.id, db) : current(r)
    })
  }
  async readPurchase(
    account: string,
    id: string,
    db: PoolClient | GiftsStore["pool"] = this.pool,
  ) {
    const row = (
      await db.query(
        `SELECT p.id,p.account_id,p.status,p.order_id,p.intent_id,p.erased_at,${resolvedReview} FROM play_purchases p
    WHERE p.id=$2 AND (p.account_id=$1 OR EXISTS(SELECT 1 FROM play_commands c WHERE c.purchase_id=p.id AND c.account_id=$1))`,
        [account, id],
      )
    ).rows[0]
    if (!row) throw missing()
    if (row.erased_at || (row.account_id && row.account_id !== account))
      throw mismatch()
    return current(row)
  }
  async notification(auth: string | undefined, body: unknown) {
    const n = await this.provider.notification(auth, body)
    await this.tx(async (db) => {
      const inserted = await db.query(
        "INSERT INTO play_messages(subscription,message_id,kind,order_digest,review_secret) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING",
        [
          n.subscription,
          n.messageId,
          n.kind,
          n.storeOrderId ? hash(n.storeOrderId) : null,
          n.pendingRefundToken
            ? this.seal(
                n.pendingRefundToken,
                "review:" + n.subscription + ":" + n.messageId,
              )
            : null,
        ],
      )
      if (!inserted.rowCount) return
      const hint = ["voided", "partial", "refund_review"].includes(n.kind)
        ? n.kind
        : undefined
      let id: string | undefined
      if (n.purchaseToken && n.kind !== "ignored")
        id = (await this.receive(db, n.purchaseToken, hint, true)).id
      else if (n.storeOrderId && hint)
        id = (
          await db.query(
            `UPDATE play_purchases SET next_at=clock_timestamp(),dirty=lease_id IS NOT NULL,
      void_hint=CASE WHEN void_hint IN ('chargeback','partial') THEN void_hint ELSE $2 END
    WHERE store_order_id=$1 AND erased_at IS NULL AND status<>'refunded' RETURNING id`,
            [n.storeOrderId, hint],
          )
        ).rows[0]?.id
      if (id)
        await db.query(
          "UPDATE play_messages SET purchase_id=$3 WHERE subscription=$1 AND message_id=$2",
          [n.subscription, n.messageId, id],
        )
    })
  }
  async requestRefund(account: string, order: string, key: string) {
    return this.gifts.tx(account, async (db) => {
      const old = (
        await db.query(
          "SELECT order_id FROM commerce_refunds WHERE account_id=$1 AND acceptance_key=$2",
          [account, key],
        )
      ).rows[0]
      if (old) {
        if (old.order_id !== order) throw conflict()
        return
      }
      const p = (
        await db.query(
          "SELECT * FROM play_purchases WHERE account_id=$1 AND order_id=$2 FOR UPDATE",
          [account, order],
        )
      ).rows[0]
      if (!p) throw missing()
      if (
        p.status !== "consumed" ||
        p.lease_id ||
        p.refund_requested_at ||
        p.void_hint
      )
        throw new GiftsError(409, "ORDER_NOT_REFUNDABLE")
      await reservePlay(db, this.gifts, p, key)
      await db.query(
        "UPDATE play_purchases SET refund_requested_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id=$1",
        [p.id],
      )
    })
  }
  async operate(input: Action) {
    const { id, purchaseId, action, reviewer, reasonCode } = input
    identifier(id)
    identifier(purchaseId)
    if (
      typeof reasonCode !== "string" || typeof reviewer !== "string" ||
      !/^[a-zA-Z0-9._-]{3,80}$/.test(reasonCode) ||
      !/^[a-zA-Z0-9._-]{3,64}$/.test(reviewer) ||
      !["refund", "reject", "resolve", "retry", "clear_review"].includes(action)
    )
      throw invalid()
    const result = { id, purchaseId, action }
    const account = (
      await this.pool.query(
        "SELECT account_id FROM play_purchases WHERE id=$1 AND erased_at IS NULL",
        [purchaseId],
      )
    ).rows[0]
    if (!account) throw missing()
    const work = async (db: PoolClient) => {
      const p = (
        await db.query(
          "SELECT * FROM play_purchases WHERE id=$1 AND erased_at IS NULL FOR UPDATE",
          [purchaseId],
        )
      ).rows[0]
      if (!p || p.account_id !== account.account_id) throw stale()
      const replay = (
        await db.query("SELECT * FROM play_actions WHERE id=$1", [id])
      ).rows[0]
      if (replay) {
        if (
          replay.purchase_id !== purchaseId ||
          replay.action !== action ||
          replay.reviewer !== reviewer ||
          replay.reason_code !== reasonCode
        )
          throw conflict()
        return result
      }
      await verifyLinkedTicket(db,purchaseId,reasonCode,reviewer,action,p.refund_requested_at,input.operatorRole)
      if (
        p.lease_id ||
        p.review_resolution ||
        (p.review_action_id && action !== "retry")
      )
        throw stale()
      if (
        p.refund_approved_at &&
        (action === "clear_review" ||
          (action === "resolve" && p.last_error === "PARTIAL_REFUND"))
      ) {
        const approval = (
          await db.query(
            "SELECT reviewer FROM play_actions WHERE purchase_id=$1 AND action='refund' ORDER BY created_at DESC LIMIT 1",
            [purchaseId],
          )
        ).rows[0]
        if (!approval || approval.reviewer === reviewer)
          throw new GiftsError(409, "SECOND_REVIEWER_REQUIRED")
      }
      if (
        (action === "refund" || action === "reject") &&
        input.expectedRequestedAt !==
          (p.refund_requested_at?.toISOString() ?? null)
      )
        throw stale()
      if (
        action === "retry" &&
        (
          await db.query(
            "SELECT 1 FROM play_actions WHERE purchase_id=$1 AND action='retry' AND created_at>clock_timestamp()-interval '1 hour' OFFSET 4 LIMIT 1",
            [purchaseId],
          )
        ).rowCount
      )
        throw new GiftsError(429, "OPERATOR_RETRY_LIMIT")
      if (action === "clear_review") {
        if (
          p.status !== "review" ||
          !["REFUND_REVIEW", "REFUND_CHECK_REQUIRED"].includes(p.last_error) ||
          !reasonCode.startsWith("platform_declined.")
        )
          throw stale()
        await db.query(
          "UPDATE play_purchases SET review_action_id=$2,next_at=clock_timestamp(),attempts=0,updated_at=clock_timestamp() WHERE id=$1",
          [purchaseId, id],
        )
      } else if (action === "resolve") {
        const reasons: Record<string, string> = {
          REFUND_SHORTFALL: p.void_hint === "chargeback" ? "chargeback_shortfall_reconciled" : "shortfall_reconciled",
          PARTIAL_REFUND: "partial_reconciled",
          CHARGEBACK: "chargeback_reconciled",
        }
        if (
          p.status !== "review" ||
          !reasons[p.last_error] ||
          (p.last_error === "REFUND_SHORTFALL" && input.expectedShortfall !== p.shortfall_units) ||
          !reasonCode.startsWith(reasons[p.last_error] + ".")
        )
          throw stale()
        if (p.last_error === "PARTIAL_REFUND") {
          await db.query(
            "UPDATE play_purchases SET review_action_id=$2,next_at=clock_timestamp(),attempts=0,updated_at=clock_timestamp() WHERE id=$1",
            [purchaseId, id],
          )
        } else
          await db.query(
            "UPDATE play_purchases SET review_resolution=$2,updated_at=clock_timestamp() WHERE id=$1",
            [purchaseId, reasonCode],
          )
      } else if (action === "reject") {
        if (
          p.status !== "consumed" ||
          !p.refund_requested_at ||
          p.refund_approved_at ||
          p.void_hint
        )
          throw stale()
        await releasePlay(db, this.gifts, p)
        await db.query(
          "UPDATE play_purchases SET refund_requested_at=NULL,updated_at=clock_timestamp() WHERE id=$1",
          [purchaseId],
        )
      } else {
        if (action === "refund") {
          const unfulfilled =
            p.status === "review" &&
            !p.order_id &&
            p.store_order_id &&
            p.account_id &&
            ["PRICE_MISMATCH", "ACCOUNT_CLOSED"].includes(p.last_error)
          if (
            (!unfulfilled && p.status !== "consumed") ||
            p.refund_approved_at ||
            p.void_hint
          )
            throw stale()
          if (!unfulfilled && !p.refund_requested_at)
            await reservePlay(db, this.gifts, p, randomUUID())
          await db.query(
            `UPDATE play_purchases SET refund_requested_at=coalesce(refund_requested_at,clock_timestamp()),
      refund_approved_at=clock_timestamp() WHERE id=$1`,
            [purchaseId],
          )
        } else if (
          !["pending", "credited", "verifying", "consumed", "review"].includes(
            p.status,
          )
        )
          throw stale()
        await db.query(
          "UPDATE play_purchases SET attempts=0,next_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id=$1",
          [purchaseId],
        )
      }
      await db.query(
        "INSERT INTO play_actions(id,purchase_id,action,reviewer,reason_code) VALUES($1,$2,$3,$4,$5)",
        [id, purchaseId, action, reviewer, reasonCode],
      )
      return result
    }
    return account.account_id
      ? this.gifts.tx(account.account_id, work)
      : this.tx(work)
  }
  async claim() {
    return (
      await this.pool.query(
        `WITH candidate AS (SELECT id FROM play_purchases WHERE next_at<=clock_timestamp()
   AND (lease_until IS NULL OR lease_until<=clock_timestamp()) AND erased_at IS NULL
   ORDER BY next_at,id FOR UPDATE SKIP LOCKED LIMIT 1)
   UPDATE play_purchases p SET lease_id=$1,lease_until=clock_timestamp()+interval '90 seconds',
    dirty=false,attempts=attempts+1,updated_at=clock_timestamp() FROM candidate c WHERE p.id=c.id RETURNING p.*`,
        [randomUUID()],
      )
    ).rows[0] as Row | undefined
  }
  private async finish(
    db: PoolClient | GiftsStore["pool"],
    p: Row,
    status: string,
    delay: number | null = null,
    error: string | null = null,
  ) {
    await db.query(
      `UPDATE play_purchases SET status=$3,last_error=$4,
   review_resolution=CASE WHEN $3='review' AND last_error IS DISTINCT FROM $4 THEN NULL ELSE review_resolution END,
   next_at=CASE WHEN dirty THEN clock_timestamp() WHEN $5::integer IS NOT NULL THEN clock_timestamp()+$5::integer*interval '1 second' END,
   lease_id=NULL,lease_until=NULL,updated_at=clock_timestamp(),dirty=false,attempts=CASE WHEN status<>$3 THEN 0 ELSE attempts END,
   consumed_at=CASE WHEN $3='consumed' THEN coalesce(consumed_at,clock_timestamp()) ELSE consumed_at END
   WHERE id=$1 AND lease_id=$2`,
      [p.id, p.lease_id, status, error, delay],
    )
  }
  private async locked(db: PoolClient, job: Row): Promise<Row> {
    const p = (
      await db.query(
        "SELECT * FROM play_purchases WHERE id=$1 AND lease_id=$2 AND lease_until>clock_timestamp() FOR UPDATE",
        [job.id, job.lease_id],
      )
    ).rows[0]
    if (!p) throw stale()
    return p
  }
  private async apply(
    db: PoolClient,
    job: Row,
    e: Inspection,
    account: string,
    active: boolean,
  ) {
    const p = await this.locked(db, job)
    const hold = (code: string) => this.finish(db, p, "review", null, code)
    if (
      (p.account_id && p.account_id !== account) ||
      (p.store_order_id && p.store_order_id !== e.storeOrderId)
    )
      return hold("STORE_IDENTITY_CONFLICT")
    if (p.dirty) return this.finish(db, p, p.status, 0, p.last_error)
    if (!p.account_id) {
      await db.query("UPDATE play_purchases SET account_id=$2 WHERE id=$1", [
        p.id,
        account,
      ])
      p.account_id = account
    }
    if (e.storeOrderId && !p.store_order_id) {
      await db.query(
        "UPDATE play_purchases SET store_order_id=$2 WHERE id=$1",
        [p.id, e.storeOrderId],
      )
      p.store_order_id = e.storeOrderId
      const review = await db.query(
        "UPDATE play_messages SET purchase_id=$1 WHERE kind='refund_review' AND purchase_id IS NULL AND order_digest=$2",
        [p.id, hash(e.storeOrderId)],
      )
      if (review.rowCount && !["chargeback","partial"].includes(p.void_hint)) {
        p.void_hint = "refund_review"
        await db.query(
          "UPDATE play_purchases SET void_hint='refund_review' WHERE id=$1",
          [p.id],
        )
      }
    }
    if (p.review_action_id) {
      const a = (
        await db.query(
          "SELECT action,reason_code FROM play_actions WHERE id=$1 AND purchase_id=$2",
          [p.review_action_id, p.id],
        )
      ).rows[0]
      const partial =
        a?.action === "resolve" && e.state === "partially_refunded"
      const denied =
        a?.action === "clear_review" &&
        e.state === "purchased" &&
        (!p.order_id ||
          (e.consumption === "consumed" &&
            sgdMinor(e.totalPaid) === p.price_minor))
      if ((partial || denied) && p.void_hint !== "chargeback") {
        if (p.order_id && p.refund_requested_at)
          await releasePlay(db, this.gifts, p)
        await db.query(
          `UPDATE play_purchases SET refund_requested_at=NULL,refund_approved_at=NULL,refund_sent_at=NULL,review_action_id=NULL,
      review_resolution=$2,void_hint=NULL WHERE id=$1`,
          [p.id, partial ? a.reason_code : null],
        )
        if (partial) return this.finish(db, p, "review", null, "PARTIAL_REFUND")
        if (p.order_id) return this.finish(db, p, "consumed")
        p.refund_approved_at = null
        p.void_hint = null
      } else {
        await db.query(
          "UPDATE play_purchases SET review_action_id=NULL WHERE id=$1",
          [p.id],
        )
      }
    }
    if (e.state === "refunded") {
      const shortfall = p.order_id ? await reversePlay(db, this.gifts, p) : 0
      if (shortfall) {
        await db.query(
          "UPDATE play_purchases SET shortfall_units=$2 WHERE id=$1",
          [p.id, shortfall],
        )
        return hold("REFUND_SHORTFALL")
      }
      if (p.void_hint === "chargeback") return hold("CHARGEBACK")
      return this.finish(db, p, "refunded")
    }
    if (e.state === "canceled" && !p.order_id)
      return this.finish(db, p, "cancelled")
    if (e.state === "partially_refunded" || p.void_hint === "partial")
      return hold("PARTIAL_REFUND")
    if (p.void_hint === "refund_review") return hold("REFUND_REVIEW")
    if (e.state === "refund_pending" || p.void_hint) {
      if (p.attempts >= 30) return hold("REFUND_CHECK_REQUIRED")
      return this.finish(db, p, p.status, 60, "REFUND_PENDING")
    }
    if (e.state === "canceled") return hold("CANCELLED_AFTER_CREDIT")
    const amount = e.state === "purchased" ? sgdMinor(e.totalPaid) : null
    if (e.state === "purchased" && !p.order_id) {
      await db.query(
        "UPDATE play_purchases SET price_minor=$2,money=$3 WHERE id=$1",
        [p.id, amount, e.totalPaid],
      )
      p.price_minor = amount
    }
    const intent = (
      await db.query(
        `SELECT i.* FROM play_intents i WHERE i.account_id=$1 AND i.product_id=$2
     AND (i.id=$3 OR $3::uuid IS NULL AND NOT EXISTS(SELECT 1 FROM play_purchases x WHERE x.intent_id=i.id))
     ORDER BY (i.price_minor=$4) DESC NULLS LAST, EXISTS(SELECT 1 FROM play_commands c WHERE c.purchase_id=$5 AND c.intent_id=i.id) DESC,i.created_at DESC LIMIT 1`,
        [account, p.product_id, p.intent_id, amount, p.id],
      )
    ).rows[0]
    if (!intent) return hold("INTENT_NOT_FOUND")
    if (!p.intent_id)
      await db.query("UPDATE play_purchases SET intent_id=$2 WHERE id=$1", [
        p.id,
        intent.id,
      ])
    if (e.state === "pending") {
      if (p.order_id) return hold("STORE_STATE_CONFLICT")
      return this.finish(
        db,
        p,
        "pending",
        Math.min(1800, 15 * Math.max(1, p.attempts)),
      )
    }
    if (e.state !== "purchased") return hold("UNKNOWN_PURCHASE")
    if (p.order_id && amount !== p.price_minor)
      return hold("STORE_AMOUNT_CHANGED")
    if (p.refund_approved_at) {
      if (
        !p.order_id &&
        (e.consumption === "consumed" || !p.refund_requested_at)
      )
        return hold("REFUND_CHECK_REQUIRED")
      if (p.refund_sent_at) {
        if (Date.now() - p.refund_sent_at.getTime() > 3600_000)
          return hold("REFUND_CHECK_REQUIRED")
        return this.finish(db, p, p.status, 30, "REFUND_CONFIRMING")
      }
      await db.query(
        "UPDATE play_purchases SET refund_sent_at=clock_timestamp() WHERE id=$1",
        [p.id],
      )
      if (p.order_id) {
        const result = await db.query(
          `UPDATE commerce_refunds SET state='pending',started_at=clock_timestamp(),updated_at=clock_timestamp()
       WHERE order_id=$1 AND state='reserved' AND started_at IS NULL`,
          [p.order_id],
        )
        if (result.rowCount !== 1) throw stale()
      }
      return "refund" as const
    }
    if (!p.order_id) {
      if (e.consumption === "consumed") return hold("CONSUMED_WITHOUT_CREDIT")
      if (!active) return hold("ACCOUNT_CLOSED")
      if (amount === null || amount !== intent.price_minor)
        return hold("PRICE_MISMATCH")
      await fulfillPlay(db, this.gifts, p, intent, e)
      // Persist the credit and a due consume job in the very same transaction.
      return this.finish(db, p, "credited", 0)
    }
    if (e.consumption === "consumed") return this.finish(db, p, "consumed")
    if (p.consumed_at) return hold("CONSUMPTION_CONFLICT")
    return "consume" as const
  }
  async run(job: Row) {
    try {
      const token = this.open(job),
        e = await this.provider.inspect(token)
      if (
        e.purchaseFingerprint !== job.fingerprint ||
        e.mode !== job.mode ||
        e.productId !== job.product_id
      )
        return await this.finish(
          this.pool,
          job,
          "review",
          null,
          "EVIDENCE_MISMATCH",
        )
      const binding = (
        await this.pool.query(
          "SELECT account_id FROM play_accounts WHERE binding=$1",
          [e.obfuscatedAccountId],
        )
      ).rows[0]
      if (!binding)
        return await this.finish(
          this.pool,
          job,
          "review",
          null,
          "UNMATCHED_BINDING",
        )
      const account = binding.account_id
      let active = true
      if (!job.order_id && e.state === "purchased" && !job.refund_approved_at) {
        try {
          const authority = await this.gifts.dependencies.account(account)
          active =
            authority.accountId === account && authority.status === "active"
        } catch (error) {
          if (!(error instanceof GiftsError) || error.status !== 404)
            throw error
          active = false
        }
      }
      const task = await this.gifts.tx(account, (db) =>
        this.apply(db, job, e, account, active),
      )
      if (task === "consume") {
        await this.provider.consume(token)
        await this.finish(this.pool, job, "consumed")
      } else if (task === "refund") {
        await this.provider.refund(e.storeOrderId!)
        await this.finish(this.pool, job, job.status, 2, "REFUND_CONFIRMING")
      }
    } catch (err) {
      const code =
        err instanceof GiftsError
          ? err.code
          : (err as { code?: string })?.code === "23505"
            ? "STORE_IDENTITY_CONFLICT"
            : "PLAY_WORKER_ERROR"
      const permanent =
        (err instanceof GiftsError &&
          ([409, 422].includes(err.status) ||
            (err.status === 404 && job.attempts >= 5))) ||
        code === "STORE_IDENTITY_CONFLICT"
      if (permanent || job.attempts >= 16)
        await this.finish(this.pool, job, "review", null, code)
      else
        await this.finish(
          this.pool,
          job,
          job.status,
          Math.min(600, 2 ** Math.min(job.attempts, 10)),
          code,
        )
    }
  }
  async tick() {
    const job = await this.claim()
    if (job) await this.run(job)
    return !!job
  }
  async scan() {
    const lease = randomUUID(),
      scan = (
        await this.pool.query(
          `UPDATE play_scan SET lease_id=$1,lease_until=clock_timestamp()+interval '2 minutes'
    WHERE next_at<=clock_timestamp() AND (lease_until IS NULL OR lease_until<clock_timestamp()) RETURNING through_at`,
          [lease],
        )
      ).rows[0]
    if (!scan) return
    // Keep the high-water mark until every page commits. Replaying a page is safe.
    const end = Date.now() - 10000,
      earliest = end - 29 * 86400000
    const gap = scan.through_at && scan.through_at.getTime() < earliest
    const start = Math.max(
      earliest,
      (scan.through_at?.getTime() ?? earliest) - 3600000,
    )
    try {
      if (start >= end) throw stale()
      const seen = new Set<string>()
      let pageToken: string | undefined
      do {
        const page = await this.provider.voided(start, end, pageToken)
        await this.tx(async (db) => {
          const fence = await db.query(
            `UPDATE play_scan SET lease_until=clock_timestamp()+interval '2 minutes' WHERE lease_id=$1`,
            [lease],
          )
          if (!fence.rowCount) throw stale()
          for (const item of page.items) {
            const message = digest({
              order: item.storeOrderId,
              at: item.voidedAt,
              reason: item.reason,
              quantity: item.quantity,
            })
            const ins = await db.query(
              `INSERT INTO play_messages(subscription,message_id,kind) VALUES('voided-scan',$1,'voided') ON CONFLICT DO NOTHING`,
              [message],
            )
            if (!ins.rowCount) continue
            const p = await this.receive(
              db,
              item.purchaseToken,
              item.reason === 7 ? "chargeback" : "voided",
              true,
            )
            await db.query(
              `UPDATE play_messages SET purchase_id=$2 WHERE subscription='voided-scan' AND message_id=$1`,
              [message, p.id],
            )
          }
        })
        pageToken = page.nextPageToken
        if (pageToken) {
          if (seen.has(pageToken) || seen.size >= 10000) throw stale()
          seen.add(pageToken)
        }
      } while (pageToken)
      await this.pool.query(
        `UPDATE play_scan SET through_at=to_timestamp($2::double precision/1000),next_at=clock_timestamp()+interval '15 minutes',
     lease_id=NULL,lease_until=NULL,last_error=CASE WHEN $3 OR last_error='SCAN_GAP' THEN 'SCAN_GAP' END WHERE lease_id=$1`,
        [lease, end, !!gap],
      )
      if (gap)
        console.error(
          "Google Play voided purchase history gap. Reconcile financial reports.",
        )
    } catch {
      await this.pool.query(
        `UPDATE play_scan SET next_at=clock_timestamp()+interval '1 minute',lease_id=NULL,lease_until=NULL,
     last_error=CASE WHEN last_error='SCAN_GAP' THEN last_error ELSE 'SCAN_FAILED' END WHERE lease_id=$1`,
        [lease],
      )
      throw unavailable()
    }
  }
}
