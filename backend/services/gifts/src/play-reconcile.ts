import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
} from "node:fs"
import { isAbsolute, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { Pool } from "pg"
import { readAdminSettings } from "./play-admin-server.js"
import { readConfig } from "./config.js"
import { GiftsError } from "./contracts.js"

type Mode = "test" | "live"
type Period = { mode: Mode; from: number; until: number }
type Sale = {
  line: number
  storeOrderId: string
  productId: string
  currency: string
  amountMinor: number
  refundMinor: number
}
type Local = {
  id: string
  storeOrderId: string | null
  productId: string
  currency: string | null
  amountMinor: number | null
  refundMinor: number | null
  status: string
  error: string | null
  paidAt: Date | null
  pending: boolean
}
const header =
  "mode,chargedAt,storeOrderId,productId,currency,amountMinor,refundMinor"
const maxBytes = 8 * 1024 * 1024
const bad = () => new GiftsError(422, "INVALID_RECONCILIATION_INPUT")
function instant(value: string) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value)) throw bad()
  const ms = Date.parse(value)
  if (
    !Number.isFinite(ms) ||
    new Date(ms).toISOString() !== value.slice(0, -1) + ".000Z"
  )
    throw bad()
  return ms
}
export function period(mode: string, from: string, until: string): Period {
  const a = instant(from),
    b = instant(until)
  if ((mode !== "live" && mode !== "test") || a >= b || b - a > 31 * 86400000)
    throw bad()
  return { mode, from: a, until: b }
}
export function parseSales(csv: string, p: Period): Sale[] {
  if (Buffer.byteLength(csv) > maxBytes) throw bad()
  const lines = csv
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .split("\n")
  if (lines.at(-1) === "") lines.pop()
  if (lines.shift() !== header || lines.length > 100000) throw bad()
  return lines.map((line, index) => {
    const cells = line.split(",")
    const [mode, chargedAt, storeOrderId, productId, currency, amount, refund] =
      cells
    if (
      cells.length !== 7 ||
      mode !== p.mode ||
      !/^GPA\.\d{4}-\d{4}-\d{4}-\d{5}$/.test(storeOrderId) ||
      !/^[a-z0-9][a-z0-9._]{0,149}$/.test(productId) ||
      !/^[A-Z]{3}$/.test(currency) ||
      !/^\d{1,10}$/.test(amount) ||
      !/^(0|[1-9]\d{0,9})$/.test(refund) ||
      amount.startsWith("0") ||
      Number(amount) > 2147483647 ||
      Number(refund) > Number(amount)
    )
      throw bad()
    const when = instant(chargedAt)
    if (when < p.from || when >= p.until) throw bad()
    return {
      line: index + 2,
      storeOrderId,
      productId,
      currency,
      amountMinor: Number(amount),
      refundMinor: Number(refund),
    }
  })
}

export function reconcile(p: Period, sales: Sale[], local: Local[]) {
  const counts: Record<string, number> = {}
  const issues: Array<{ code: string; line?: number; purchaseId?: string }> = []
  const evidence = new Map(local.map((v) => [v.storeOrderId, v]))
  const reported = new Set<string>()
  function issue(code: string, s?: Sale, d?: Local) {
    counts[code] = (counts[code] ?? 0) + 1
    issues.push({ code, line: s?.line, purchaseId: d?.id })
  }
  for (const sale of sales) {
    const d = evidence.get(sale.storeOrderId)
    if (reported.has(sale.storeOrderId)) {
      issue("DUPLICATE_REPORT", sale, d)
      continue
    }
    reported.add(sale.storeOrderId)
    if (!d) {
      issue("MISSING_LOCAL", sale)
      if (sale.refundMinor) issue("EXTERNAL_REFUND", sale)
      continue
    }
    if (
      d.paidAt &&
      (d.paidAt.getTime() < p.from || d.paidAt.getTime() >= p.until)
    )
      issue("PERIOD_MISMATCH", sale, d)
    if (d.productId !== sale.productId) issue("PRODUCT_MISMATCH", sale, d)
    if (d.currency && d.currency !== sale.currency)
      issue("CURRENCY_MISMATCH", sale, d)
    if (d.amountMinor != null && d.amountMinor !== sale.amountMinor)
      issue("AMOUNT_MISMATCH", sale, d)
    if (sale.refundMinor > 0 && d.refundMinor == null)
      issue("EXTERNAL_REFUND", sale, d)
    if (d.refundMinor != null && d.refundMinor !== sale.refundMinor)
      issue("REFUND_MISMATCH", sale, d)
    if (
      d.error === "PARTIAL_REFUND" ||
      (sale.refundMinor > 0 && sale.refundMinor < sale.amountMinor)
    )
      issue("PARTIAL_REVIEW", sale, d)
    if (d.pending || !d.paidAt || !d.currency || !d.amountMinor)
      issue("PENDING", sale, d)
  }
  for (const d of local) {
    if (d.storeOrderId && reported.has(d.storeOrderId)) continue
    if (d.paidAt) issue("MISSING_REPORT", undefined, d)
    if (d.pending || !d.paidAt) issue("PENDING", undefined, d)
  }
  return {
    mode: p.mode,
    from: new Date(p.from).toISOString(),
    until: new Date(p.until).toISOString(),
    reportRows: sales.length,
    localRows: local.length,
    counts,
    issues,
  }
}

export async function readSnapshot(
  pool: Pool,
  p: Period,
  sales: Sale[],
): Promise<Local[]> {
  const db = await pool.connect()
  try {
    await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
    const env = await db.query(
      "SELECT 1 FROM play_environment WHERE singleton AND mode=$1 AND package_name='app.elysium.xijie' AND NOT recovery_blocked",
      [p.mode],
    )
    if (!env.rowCount) throw new GiftsError(409, "PLAY_ENVIRONMENT_MISMATCH")
    const { rows } = await db.query(
      `SELECT p.id,p.store_order_id AS "storeOrderId",p.product_id AS "productId",
      coalesce(paid.currency,p.money->>'currencyCode') AS currency,coalesce(paid.amount,p.price_minor) AS "amountMinor",
      reversal.amount AS "refundMinor",paid.occurred_at AS "paidAt",p.status,p.last_error AS error,
      (p.status NOT IN ('consumed','refunded') OR p.review_action_id IS NOT NULL OR
        p.status='consumed' AND (p.refund_requested_at IS NOT NULL OR p.void_hint IS NOT NULL OR p.last_error IS NOT NULL) OR
        p.status='refunded' AND reversal.id IS NULL) AS pending
      FROM play_purchases p
      LEFT JOIN commerce_verified_evidence paid ON paid.order_id=p.order_id AND paid.provider='google-play'
        AND paid.transaction_id=p.store_order_id AND paid.outcome='paid'
      LEFT JOIN commerce_verified_evidence reversal ON reversal.order_id=p.order_id AND reversal.provider='google-play'
        AND reversal.transaction_id=p.store_order_id AND reversal.outcome='refunded'
      WHERE p.mode=$1 AND p.erased_at IS NULL AND (
        (coalesce(paid.occurred_at,p.created_at)>=$2 AND coalesce(paid.occurred_at,p.created_at)<$3 AND p.status<>'cancelled')
        OR p.store_order_id=ANY($4::text[]))
      ORDER BY p.id LIMIT 100001`,
      [
        p.mode,
        new Date(p.from),
        new Date(p.until),
        sales.map((s) => s.storeOrderId),
      ],
    )
    if (rows.length > 100000) throw new GiftsError(422, "REDUCE_REPORT_WINDOW")
    await db.query("COMMIT")
    return rows
  } catch (e) {
    await db.query("ROLLBACK")
    throw e
  } finally {
    db.release()
  }
}

function privateCsv(path: string) {
  if (!isAbsolute(path) || !lstatSync(path).isFile()) throw bad()
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const stat = fstatSync(fd)
    if (
      !stat.isFile() ||
      stat.size > maxBytes ||
      (process.platform !== "win32" && stat.mode & 0o077)
    )
      throw bad()
    return readFileSync(fd, "utf8")
  } finally {
    closeSync(fd)
  }
}

async function main() {
  let pool: Pool | undefined
  try {
    const config = readConfig()
    const { operator } = readAdminSettings([
      config.serviceToken,
      config.rightsToken,
      config.conversationsToken,
      config.socialToken,
      config.mediaToken,
      config.play?.encryptionKey.toString("hex"),
    ])
    if (operator.role !== "finance")
      throw new GiftsError(403, "OPERATOR_PERMISSION_REQUIRED")
    const [mode, from, until, path, ...extra] = process.argv.slice(2)
    if (!path || extra.length) throw bad()
    const p = period(mode, from, until),
      sales = parseSales(privateCsv(path), p)
    if (config.play && config.play.provider.mode !== p.mode)
      throw new GiftsError(409, "PLAY_ENVIRONMENT_MISMATCH")
    pool = new Pool({
      connectionString: config.databaseUrl,
      max: 1,
      connectionTimeoutMillis: 5000,
      statement_timeout: 30000,
    })
    const result = reconcile(p, sales, await readSnapshot(pool, p, sales))
    console.log(JSON.stringify(result))
    console.error(
      JSON.stringify({
        event: "play_reconcile",
        at: new Date().toISOString(),
        reviewer: operator.reviewer,
        mode,
        from,
        until,
        reportRows: result.reportRows,
        localRows: result.localRows,
        counts: result.counts,
      }),
    )
    if (result.issues.length) process.exitCode = 2
  } catch (e) {
    console.error(
      JSON.stringify({
        event: "play_reconcile",
        completed: false,
        code: e instanceof GiftsError ? e.code : "RECONCILIATION_FAILED",
      }),
    )
    process.exitCode = 1
  } finally {
    await pool?.end()
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  await main()
