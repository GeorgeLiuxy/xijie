import { createHash } from "node:crypto"
import type { Pool, PoolClient } from "pg"
import { ReportError, governanceEligible, needsAnotherReviewer, reportId } from "./content-reports.js"

const invalid = () => new ReportError(400, "INVALID_ARGUMENT")
const missing = () => new ReportError(404, "NOT_FOUND")
const ineligible = () => new ReportError(409, "SOURCE_NOT_ELIGIBLE")
function fields(input: unknown, names: string[]) {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some((k) => !names.includes(k))
  )
    throw invalid()
  return input as Record<string, unknown>
}
function publicReason(input: unknown) {
  if (
    typeof input !== "string" ||
    !input.trim() ||
    [...input].length > 300 ||
    /\p{C}/u.test(input.replace(/[\n\r\t]/g, ""))
  )
    throw invalid()
  return input.trim()
}
export function issueInput(input: unknown) {
  const { sourceId, sourceType, action, days, reason } = fields(input, [
    "sourceType",
    "sourceId",
    "action",
    "days",
    "reason",
  ])
  if (
    (sourceType !== "image" && sourceType !== "report") ||
    (action !== "warning" && action !== "restrict" && action !== "suspend") ||
    typeof days !== "number" ||
    (action === "warning" ? days !== 0 : ![1, 3, 7, 30].includes(days))
  )
    throw invalid()
  return {
    sourceType,
    sourceId: reportId(sourceId),
    action,
    days,
    reason: publicReason(reason),
  }
}
export function reviewInput(input: unknown) {
  const { decision, reason } = fields(input, ["decision", "reason"])
  if (decision !== "accept" && decision !== "reject" && decision !== "release")
    throw invalid()
  return { decision, reason: publicReason(reason) }
}
export function governancePage(q: Record<string, unknown>, ops = false) {
  const {
    limit = "20",
    cursor,
    status,
  } = fields(q, ops ? ["limit", "cursor", "status"] : ["limit", "cursor"])
  if (
    typeof limit !== "string" ||
    !/^([1-9]\d?|100)$/.test(limit) ||
    (status !== undefined &&
      status !== "active" &&
      status !== "appealed" &&
      status !== "closed")
  )
    throw invalid()
  return {
    limit: Number(limit),
    cursor: cursor === undefined ? null : reportId(cursor),
    status: status ?? null,
  }
}

// A pending appeal remains in the queue after the sanction ends. Enforcement
// uses the database clock independently and never waits for a worker.
const statusSql = `CASE
 WHEN g.released THEN 'released'
 WHEN g.appeal_decision='accept' THEN 'overturned'
 WHEN g.appeal_note IS NOT NULL AND g.appeal_decision IS NULL THEN 'appealed'
 WHEN g.expires_at <= statement_timestamp() THEN 'expired'
 ELSE 'active' END`
const measureStatus = `${statusSql} AS status, g.expires_at <= statement_timestamp() AS deadline_passed`
const issuer = `(SELECT e.actor FROM governance_events e
  WHERE e.action_id=g.id AND e.operation='issue' AND e.version=1) AS issuer`
const dto = (r: any, ops = false) => ({
  id: r.id,
  version: r.version,
  sourceType: r.source_type,
  ...(ops ? { sourceId: r.source_id } : {}),
  action: r.action,
  reason: r.reason,
  createdAt: r.created_at.toISOString(),
  expiresAt: r.expires_at?.toISOString() ?? null,
  status: r.status,
  ...(r.status === "appealed" && r.deadline_passed ? { expiredWhilePending: true } : {}),
  appealNote: r.appeal_note,
  appealDecision: r.appeal_decision,
  resolutionReason: r.resolution_reason,
  canAppeal: r.status === "active" && r.appeal_note === null,
})
function staffDto(r: any, operator?: string) {
  const row = dto(r, true)
  if (r.appeal_note === null || !needsAnotherReviewer(r.issuer, operator)) return row
  // Replayed commands return the current record. Keep the issuer's view
  // consistent with the queue, even after another reviewer has decided.
  return { ...row, appealNote: null, ...(r.status === "appealed" ? { needsAnotherReviewer: true } : {}) }
}
export async function exportGovernance(db: PoolClient, account: string) {
  const result = await db.query(
    `SELECT g.*,${measureStatus} FROM governance_actions g WHERE account_id=$1 ORDER BY created_at,id`,
    [account],
  )
  return { governance: result.rows.map((r) => dto(r)) }
}
type Issue = ReturnType<typeof issueInput>
type Review = ReturnType<typeof reviewInput>
type Page = ReturnType<typeof governancePage>
type Source = {
  account: string
  subjectType: string
  subjectId: string
  version: number
}
type Command = {
  actor: string
  operation: "issue" | "appeal" | "resolve"
  key: string
  fingerprint: string
}
function command(
  actor: string,
  operation: Command["operation"],
  key: string,
  payload: object,
): Command {
  if (typeof actor !== "string" || !/^[a-zA-Z0-9_.-]{1,80}$/.test(actor)) throw invalid()
  return {
    actor,
    operation,
    key,
    fingerprint: createHash("sha256")
      .update(JSON.stringify(payload))
      .digest("hex"),
  }
}
export class GovernanceStore {
  constructor(
    readonly pool: Pool,
    readonly media: { imageViolation(id: string): Promise<unknown> },
  ) {}
  async enforcement(account: string): Promise<{
    suspended: boolean
    publishingRestricted: boolean
  }> {
    return (
      await this.pool.query(
        `SELECT
    COALESCE(bool_or(action='suspend'),false) AS suspended,
    COALESCE(bool_or(action='restrict'),false) AS "publishingRestricted"
    FROM governance_actions WHERE account_id=$1 AND NOT released
      AND appeal_decision IS DISTINCT FROM 'accept' AND expires_at>statement_timestamp()`,
        [account],
      )
    ).rows[0]
  }
  async list({ limit, status, cursor }: Page, account?: string, operator?: string) {
    const pending = status === "appealed",
      order = pending ? "ASC" : "DESC"
    const rows = (
      await this.pool.query(
        `SELECT g.*,${measureStatus},${issuer} FROM governance_actions g
   JOIN accounts a ON a.id=g.account_id AND a.status='active'
   WHERE ($1::uuid IS NULL OR g.account_id=$1)
    AND ($2::text IS NULL OR (${statusSql})=$2 OR ($2='closed' AND (${statusSql}) IN ('released','overturned','expired')))
    AND ($3::uuid IS NULL OR (g.created_at,g.id) ${pending ? ">" : "<"}
        (SELECT created_at,id FROM governance_actions WHERE id=$3 AND ($1::uuid IS NULL OR account_id=$1)))
   ORDER BY g.created_at ${order},g.id ${order} LIMIT $4`,
        [account ?? null, status, cursor, limit + 1],
      )
    ).rows
    if (
      cursor &&
      !rows.length &&
      !(
        await this.pool.query(
          "SELECT id FROM governance_actions WHERE id=$1 AND ($2::uuid IS NULL OR account_id=$2)",
          [cursor, account ?? null],
        )
      ).rowCount
    )
      throw new ReportError(409, "CURSOR_EXPIRED")
    return {
      data: rows.slice(0, limit).map((r) => account ? dto(r) : staffDto(r, operator)),
      page: { nextCursor: rows.length > limit ? rows[limit - 1].id : null },
      ...(account ? { enforcement: await this.enforcement(account) } : {}),
    }
  }
  private async replay(db: Pool | PoolClient, c: Command) {
    const row = (
      await db.query(
        `SELECT g.*,e.request_hash,${measureStatus},${issuer}
    FROM governance_events e JOIN governance_actions g ON g.id=e.action_id
    JOIN accounts a ON a.id=g.account_id AND a.status='active'
    WHERE e.actor=$1 AND e.operation=$2 AND e.command_id=$3`,
        [c.actor, c.operation, c.key],
      )
    ).rows[0]
    if (row && row.request_hash !== c.fingerprint)
      throw new ReportError(409, "IDEMPOTENCY_CONFLICT")
    return row
  }
  private async change(
    c: Command,
    account: string,
    write: (db: PoolClient) => Promise<any>,
    review?: Review,
  ) {
    const db = await this.pool.connect()
    try {
      await db.query("BEGIN")
      // Serialize retries before inspecting the command receipt. Lock the active
      // account before its action row, matching the erasure path.
      await db.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 8155))",
        [c.actor + ":" + c.operation + ":" + c.key],
      )
      if (
        !(
          await db.query(
            "SELECT id FROM accounts WHERE id=$1 AND status='active' FOR UPDATE",
            [account],
          )
        ).rowCount
      )
        throw missing()
      let row = await this.replay(db, c)
      if (!row) {
        row = await write(db)
        await db.query(
          `INSERT INTO governance_events
     (action_id,version,actor,operation,decision,reason,command_id,request_hash)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [
            row.id,
            row.version,
            c.actor,
            c.operation,
            review?.decision ?? null,
            review?.reason ?? null,
            c.key,
            c.fingerprint,
          ],
        )
      }
      await db.query("COMMIT")
      return c.operation === "appeal" ? dto(row) : staffDto(row, c.actor)
    } catch (e) {
      await db.query("ROLLBACK")
      throw e
    } finally {
      db.release()
    }
  }
  private async report(
    db: Pool | PoolClient,
    id: string,
    lock = false,
  ): Promise<Source> {
    const row = (
      await db.query(
        "SELECT owner_account_id,subject_type,subject_id,state,decision,recovery_blocked,source_kind,source_domain,source_version FROM content_reports WHERE id=$1" +
          (lock ? " FOR SHARE" : ""),
        [id],
      )
    ).rows[0]
    if (!row) throw missing()
    if (!governanceEligible(row)) throw ineligible()
    return {
      account: row.owner_account_id,
      subjectType: row.subject_type,
      subjectId: row.subject_id,
      version: row.source_version,
    }
  }
  private async image(id: string): Promise<Source> {
    const image = (await this.media.imageViolation(id)) as any
    if (
      !image ||
      image.id !== id ||
      !["rejected", "invalidated"].includes(image.state) ||
      image.recoveryBlocked ||
      !Number.isSafeInteger(image.version) ||
      image.version < 1 ||
      image.version > 2147483647 ||
      typeof image.reasonCode !== "string" ||
      !/^[a-z][a-z0-9_]{0,79}$/.test(image.reasonCode)
    )
      throw ineligible()
    try {
      return {
        account: reportId(image.accountId),
        subjectType: "image",
        subjectId: reportId(image.mediaId),
        version: image.version,
      }
    } catch {
      throw ineligible()
    }
  }
  async issue(operator: string, key: string, input: Issue) {
    const c = command(operator, "issue", key, input)
    const previous = await this.replay(this.pool, c)
    if (previous) return staffDto(previous, operator)
    // Only the internal evidence service supplies an upload owner. No database
    // locks span the network request. Rejected/invalidated decisions are final.
    const source =
      input.sourceType === "image"
        ? await this.image(input.sourceId)
        : await this.report(this.pool, input.sourceId)
    return this.change(c, source.account, async (db) => {
      if (input.sourceType === "report") {
        const current = await this.report(db, input.sourceId, true)
        if (
          current.account !== source.account ||
          current.subjectType !== source.subjectType ||
          current.subjectId !== source.subjectId ||
          current.version !== source.version
        )
          throw ineligible()
      }
      const row = (
        await db.query(
          `INSERT INTO governance_actions AS g
    (account_id,source_type,source_id,subject_type,subject_id,source_version,action,reason,expires_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,CASE WHEN $9::int>0 THEN statement_timestamp()+$9*interval '24 hours' END)
    ON CONFLICT DO NOTHING RETURNING g.*,${measureStatus}`,
          [
            source.account,
            input.sourceType,
            input.sourceId,
            source.subjectType,
            source.subjectId,
            source.version,
            input.action,
            input.reason,
            input.days,
          ],
        )
      ).rows[0]
      if (!row) throw new ReportError(409, "SOURCE_ALREADY_SANCTIONED")
      return row
    })
  }
  async appeal(account: string, id: string, key: string, note: string) {
    return this.change(
      command(account, "appeal", key, { id, note }),
      account,
      async (db) => {
        const row = (
          await db.query(
            `UPDATE governance_actions g SET appeal_note=$3,version=version+1
    WHERE id=$1 AND account_id=$2 AND appeal_note IS NULL AND NOT released
     AND (expires_at IS NULL OR expires_at>statement_timestamp()) RETURNING g.*,${measureStatus}`,
            [id, account, note],
          )
        ).rows[0]
        if (!row) {
          if (
            !(
              await db.query(
                "SELECT id FROM governance_actions WHERE id=$1 AND account_id=$2",
                [id, account],
              )
            ).rowCount
          )
            throw missing()
          throw new ReportError(409, "APPEAL_NOT_ALLOWED")
        }
        return row
      },
    )
  }
  async resolve(
    operator: string,
    id: string,
    key: string,
    version: number,
    input: Review,
  ) {
    const account = (
      await this.pool.query(
        "SELECT account_id FROM governance_actions WHERE id=$1",
        [id],
      )
    ).rows[0]?.account_id
    if (!account) throw missing()
    return this.change(
      command(operator, "resolve", key, { id, version, input }),
      account,
      async (db) => {
        const current = (
          await db.query(
            `SELECT version,${measureStatus},${issuer} FROM governance_actions g WHERE id=$1 AND account_id=$2 FOR UPDATE OF g`,
            [id, account],
          )
        ).rows[0]
        if (!current) throw missing()
        if (current.version !== version)
          throw new ReportError(412, "VERSION_CONFLICT")
        if (
          current.status !==
          (input.decision === "release" ? "active" : "appealed")
        )
          throw new ReportError(409, "INVALID_TRANSITION")
        if (current.status === "appealed" && needsAnotherReviewer(current.issuer, operator))
          throw new ReportError(409, "INDEPENDENT_REVIEW_REQUIRED")
        return (
          await db.query(
            `UPDATE governance_actions g SET released=$2='release',
     appeal_decision=CASE WHEN $2='release' THEN appeal_decision ELSE $2 END,
     resolution_reason=$3,version=version+1 WHERE id=$1 RETURNING g.*,${measureStatus},${issuer}`,
            [id, input.decision, input.reason],
          )
        ).rows[0]
      },
      input,
    )
  }
}
