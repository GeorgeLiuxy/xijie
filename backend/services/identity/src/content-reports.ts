import { createHash, randomUUID } from "node:crypto"
import type { Pool, PoolClient } from "pg"

export class ReportError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code)
  }
}
export type ReportSubject = {
  subjectType: "message" | "post" | "comment" | "contribution"
  subjectId: string
  containerId: string
  ownerAccountId: string
  sourceDomain: "conversations" | "social"
  sourceKind: string
  version: number
  hash: string
}
export interface ReportDependencies {
  source(
    accountId: string,
    type: ReportSubject["subjectType"],
    id: string,
  ): Promise<ReportSubject>
  evidence?(
    accountId: string,
    type: ReportSubject["subjectType"],
    id: string,
  ): Promise<{ source: ReportSubject; text: string }>
  restrict(report: any): Promise<{ subjectId: string; restricted: true }>
}
const uuid =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i
const invalid = () => new ReportError(400, "INVALID_ARGUMENT"),
  missing = () => new ReportError(404, "NOT_FOUND")
export const reportId = (x: unknown) => {
  if (typeof x !== "string" || !uuid.test(x)) throw invalid()
  return x.toLowerCase()
}
const hash = (x: unknown) =>
  createHash("sha256").update(JSON.stringify(x)).digest("hex")
export function reportInput(x: unknown) {
  if (!x || typeof x !== "object" || Array.isArray(x)) throw invalid()
  const v = x as Record<string, any>
  if (
    Object.keys(v).some(
      (k) => !["subjectType", "subjectId", "reason", "note"].includes(k),
    ) ||
    !["message", "post", "comment", "contribution"].includes(v.subjectType) ||
    !["harmful", "privacy", "impersonation", "spam", "other"].includes(
      v.reason,
    ) ||
    (v.note !== undefined &&
      (typeof v.note !== "string" ||
        [...v.note].length > 500 ||
        /\p{C}/u.test(v.note.replace(/[\n\r\t]/g, ""))))
  )
    throw invalid()
  return {
    subjectType: v.subjectType as ReportSubject["subjectType"],
    subjectId: reportId(v.subjectId),
    reason: v.reason as string,
    note: (v.note ?? "").trim() as string,
  }
}
export function resolutionInput(x: unknown) {
  if (!x || typeof x !== "object" || Array.isArray(x)) throw invalid()
  const v = x as Record<string, any>
  if (
    Object.keys(v).some(
      (k) =>
        ![
          "decision",
          "reasonCode",
          "publicResolution",
          "reviewedSourceVersion",
          "reviewedSourceHash",
        ].includes(k),
    ) ||
    !["dismiss", "restrict_visibility"].includes(v.decision) ||
    typeof v.reasonCode !== "string" ||
    !/^[a-z][a-z0-9_]{0,79}$/.test(v.reasonCode) ||
    (v.publicResolution !== undefined &&
      (typeof v.publicResolution !== "string" ||
        [...v.publicResolution].length > 500 ||
        /\p{C}/u.test(v.publicResolution.replace(/[\n\r\t]/g, ""))))
  )
    throw invalid()
  if (
    (v.reviewedSourceVersion === undefined) !==
      (v.reviewedSourceHash === undefined) ||
    (v.reviewedSourceVersion !== undefined &&
      (!Number.isSafeInteger(v.reviewedSourceVersion) ||
        v.reviewedSourceVersion < 1 ||
        typeof v.reviewedSourceHash !== "string" ||
        !/^[a-f0-9]{64}$/.test(v.reviewedSourceHash)))
  )
    throw invalid()
  return {
    decision: v.decision as "dismiss" | "restrict_visibility",
    reasonCode: v.reasonCode,
    publicResolution: (v.publicResolution ?? "").trim() as string,
    ...(v.reviewedSourceVersion !== undefined
      ? {
          reviewedSourceVersion: v.reviewedSourceVersion as number,
          reviewedSourceHash: v.reviewedSourceHash as string,
        }
      : {}),
  }
}
export function appealInput(x: unknown) {
  if (
    !x ||
    typeof x !== "object" ||
    Array.isArray(x) ||
    Object.keys(x).length !== 1 ||
    !Object.hasOwn(x, "note")
  )
    throw invalid()
  const { note } = x as { note: unknown }
  if (
    typeof note !== "string" ||
    !note.trim() ||
    [...note].length > 500 ||
    /\p{C}/u.test(note.replace(/[\n\r\t]/g, ""))
  )
    throw invalid()
  return { note: note.trim() }
}

function checkSource(
  source: ReportSubject,
  type: ReportSubject["subjectType"],
  id: string,
) {
  if (
    !source ||
    source.subjectType !== type ||
    source.subjectId !== id ||
    source.sourceDomain !== (type === "message" ? "conversations" : "social") ||
    typeof source.ownerAccountId !== "string" ||
    !uuid.test(source.ownerAccountId) ||
    typeof source.containerId !== "string" ||
    !uuid.test(source.containerId) ||
    typeof source.sourceKind !== "string" ||
    !/^\w{1,80}$/.test(source.sourceKind) ||
    !Number.isSafeInteger(source.version) ||
    source.version < 1 ||
    source.version > 2147483647 ||
    typeof source.hash !== "string" ||
    !/^[a-f0-9]{64}$/.test(source.hash)
  )
    throw new ReportError(503, "SOURCE_UNAVAILABLE")
}
function matchSource(source: ReportSubject, r: any) {
  checkSource(source, r.subject_type, r.subject_id)
  if (
    source.ownerAccountId !== r.owner_account_id ||
    source.containerId !== r.container_id ||
    source.sourceKind !== r.source_kind ||
    source.sourceDomain !== r.source_domain ||
    source.version < r.source_version ||
    (source.version === r.source_version && source.hash !== r.source_hash)
  )
    throw new ReportError(412, "SOURCE_CHANGED")
}
// Only an explicit decision on an author-owned post or self comment can
// support account enforcement. An album owner, AI persona or reporter may
// have access to content without being its author.
export const governanceEligible = (r: any) =>
  r.state === "resolved" &&
  r.decision === "restrict_visibility" &&
  !r.recovery_blocked &&
  r.source_domain === "social" &&
  ((r.subject_type === "post" && r.source_kind === "user") ||
    (r.subject_type === "comment" && r.source_kind === "self"))

// The reviewer belongs to the original decision. It never comes from a
// browser parameter and is never included in either queue or user DTO.
const originalDecision = `(SELECT root.reviewer_id FROM content_reports root
  WHERE root.id=r.appeal_of AND root.account_id=r.account_id
    AND root.owner_account_id=r.owner_account_id AND root.subject_id=r.subject_id
    AND root.subject_type=r.subject_type AND root.appeal_of IS NULL
    AND root.state='resolved' AND root.decision='dismiss') AS original_reviewer`
export function needsAnotherReviewer(original: unknown, operator?: string) {
  return typeof original !== "string" || !original || !operator ||
    original.toLowerCase() === operator.toLowerCase()
}
function requireIndependentReview(row: {appeal_of: string|null; original_reviewer: string|null}, operator: string) {
  if (row.appeal_of && needsAnotherReviewer(row.original_reviewer, operator))
    throw new ReportError(409, "INDEPENDENT_REVIEW_REQUIRED")
}
const hasAppeal =
  "EXISTS(SELECT 1 FROM content_reports child WHERE child.appeal_of=r.id) AS has_appeal"
const eligible = (r: any) =>
  r.state === "resolved" &&
  r.decision === "dismiss" &&
  !r.appeal_of &&
  !r.recovery_blocked
const dto = (r: any) => ({
  id: r.id,
  status: r.state,
  createdAt: r.created_at.toISOString(),
  version: r.version,
  subjectType: r.subject_type,
  reason: r.reason,
  appealOf: r.appeal_of,
  canAppeal: eligible(r) && !r.has_appeal,
  ...(r.resolved_at
    ? {
        resolvedAt: r.resolved_at.toISOString(),
        resolution: r.resolution,
        decision: r.decision,
      }
    : {}),
})
export class ReportStore {
  constructor(
    readonly pool: Pool,
    readonly dependencies: ReportDependencies,
  ) {}
  private async tx<T,>(work: (db: PoolClient) => Promise<T>) {
    const db = await this.pool.connect()
    try {
      await db.query("BEGIN")
      const result = await work(db)
      await db.query("COMMIT")
      return result
    } catch (e) {
      await db.query("ROLLBACK")
      throw e
    } finally {
      db.release()
    }
  }
  private async account(db: Pool | PoolClient, account: string, write = false) {
    if (
      !(
        await db.query(
          "SELECT id FROM accounts WHERE id=$1 AND status='active'" +
            (write ? " FOR UPDATE" : ""),
          [account],
        )
      ).rowCount
    )
      throw missing()
  }
  private async old(
    db: Pool | PoolClient,
    account: string,
    operation: string,
    key: string,
    fingerprint: string,
  ) {
    const r = (
      await db.query(
        "SELECT * FROM content_report_commands WHERE account_id=$1 AND operation=$2 AND idempotency_key=$3",
        [account, operation, key],
      )
    ).rows[0]
    if (r && r.request_hash !== fingerprint)
      throw new ReportError(409, "IDEMPOTENCY_CONFLICT")
    return r
  }
  async create(
    account: string,
    key: string,
    input: ReturnType<typeof reportInput>,
  ) {
    const fp = hash(input),
      previous = await this.old(this.pool, account, "create", key, fp)
    if (previous) return this.read(account, previous.report_id)
    const source = await this.dependencies.source(
      account,
      input.subjectType,
      input.subjectId,
    )
    checkSource(source, input.subjectType, input.subjectId)
    return this.record(account, key, fp, source, input.reason, input.note)
  }
  private async participants(db: PoolClient, account: string, owner: string) {
    // Lock in a stable order, including when a shared album has two owners.
    for (const id of [...new Set([account, owner])].sort())
      await this.account(db, id, true)
  }
  private async parent(
    db: Pool | PoolClient,
    account: string,
    id: string,
    lock = false,
  ) {
    const row = (
      await db.query(
        `SELECT r.*, ${hasAppeal} FROM content_reports r WHERE r.account_id=$1 AND r.id=$2` +
          (lock ? " FOR UPDATE OF r" : ""),
        [account, id],
      )
    ).rows[0]
    if (!row) throw missing()
    if (!eligible(row)) throw new ReportError(409, "APPEAL_NOT_ALLOWED")
    if (row.has_appeal) throw new ReportError(409, "APPEAL_ALREADY_EXISTS")
    return row
  }
  async appeal(
    account: string,
    id: string,
    key: string,
    input: ReturnType<typeof appealInput>,
  ) {
    const fp = hash({ id, note: input.note })
    await this.account(this.pool, account)
    const previous = await this.old(this.pool, account, "appeal", key, fp)
    if (previous) return this.read(account, previous.report_id)
    // Authorize before contacting the source. A concurrent replay may have
    // completed between the first command lookup and the ownership check.
    try {
      const parent = await this.parent(this.pool, account, id)
      const source = await this.dependencies.source(
        account,
        parent.subject_type,
        parent.subject_id,
      )
      matchSource(source, parent)
      return await this.record(
        account,
        key,
        fp,
        source,
        parent.reason,
        input.note,
        id,
      )
    } catch (error) {
      const replay = await this.old(this.pool, account, "appeal", key, fp)
      if (replay) return this.read(account, replay.report_id)
      throw error
    }
  }
  private async record(
    account: string,
    key: string,
    fp: string,
    source: ReportSubject,
    reason: string,
    note: string,
    appealOf?: string,
  ) {
    const operation = appealOf ? "appeal" : "create"
    const id = await this.tx(async (db) => {
      await this.participants(db, account, source.ownerAccountId)
      const old = await this.old(db, account, operation, key, fp)
      if (old) return old.report_id
      if (appealOf)
        matchSource(source, await this.parent(db, account, appealOf, true))
      if (
        Number(
          (
            await db.query(
              "SELECT count(*) AS n FROM content_reports WHERE account_id=$1 AND created_at>clock_timestamp()-interval '1 hour'",
              [account],
            )
          ).rows[0].n,
        ) >= 20
      )
        throw new ReportError(429, "RATE_LIMITED")
      const id = randomUUID()
      await db.query(
        "INSERT INTO content_reports(id,account_id,owner_account_id,subject_type,subject_id,container_id,source_domain,source_kind,source_version,source_hash,reason,note,appeal_of) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",
        [
          id,
          account,
          source.ownerAccountId,
          source.subjectType,
          source.subjectId,
          source.containerId,
          source.sourceDomain,
          source.sourceKind,
          source.version,
          source.hash,
          reason,
          note,
          appealOf ?? null,
        ],
      )
      await db.query(
        "INSERT INTO content_report_commands(account_id,operation,idempotency_key,request_hash,report_id) VALUES($1,$2,$3,$4,$5)",
        [account, operation, key, fp, id],
      )
      await db.query(
        "INSERT INTO content_report_audit(account_id,report_id,actor,action) VALUES($1,$2,'self','created')",
        [account, id],
      )
      return id
    })
    return this.read(account, id)
  }
  async read(account: string, id: string) {
    await this.account(this.pool, account)
    const r = (
      await this.pool.query(
        `SELECT r.*, ${hasAppeal} FROM content_reports r WHERE account_id=$1 AND id=$2`,
        [account, id],
      )
    ).rows[0]
    if (!r) throw missing()
    return dto(r)
  }
  async list(account: string, limit: number, cursor?: string) {
    await this.account(this.pool, account)
    const rows = (
      await this.pool.query(
        `SELECT r.*, ${hasAppeal} FROM content_reports r WHERE account_id=$1 AND($2::uuid IS NULL OR(created_at,id)<(SELECT created_at,id FROM content_reports WHERE account_id=$1 AND id=$2)) ORDER BY created_at DESC,id DESC LIMIT $3`,
        [account, cursor ?? null, limit + 1],
      )
    ).rows
    return {
      data: rows.slice(0, limit).map(dto),
      meta: { nextCursor: rows.length > limit ? rows[limit - 1].id : null },
    }
  }
  async operations(status: string | undefined, limit: number, cursor?: string, operator?: string) {
    // Resolve the existing UUID cursor to a stable pair in PostgreSQL. A
    // report may move out of the pending queue between pages, so the anchor
    // must not be filtered by its current state.
    const closed = status === "resolved"
    const time = closed ? "resolved_at" : "created_at"
    const direction = closed ? "DESC" : "ASC"
    const comparison = closed ? "<" : ">"
    const rows = (
      await this.pool.query(
        `SELECT id,subject_type,subject_id,reason,state,version,created_at,
                appeal_of,decision,resolution,recovery_blocked,source_version,source_kind,source_domain,
                ${originalDecision}
           FROM content_reports r
          WHERE ($1::text IS NULL OR state=$1)
            AND ($2::uuid IS NULL OR (${time},id) ${comparison}
                 (SELECT ${time},id FROM content_reports WHERE id=$2))
          ORDER BY ${time} ${direction},id ${direction}
          LIMIT $3`,
        [status ?? null, cursor ?? null, limit + 1],
      )
    ).rows
    if (cursor && !rows.length) {
      const anchor = await this.pool.query(
        `SELECT id FROM content_reports WHERE id=$1 AND ${time} IS NOT NULL`,
        [cursor],
      )
      if (!anchor.rowCount) throw new ReportError(409, "CURSOR_EXPIRED")
    }
    return {
      data: rows
        .slice(0, limit)
        .map((r) => ({
          id: r.id,
          subjectType: r.subject_type,
          subjectId: r.subject_id,
          reason: r.reason,
          status: r.state,
          version: r.version,
          createdAt: r.created_at.toISOString(),
          appealOf: r.appeal_of,
          ...(r.appeal_of && r.state !== "resolved" && needsAnotherReviewer(r.original_reviewer, operator)
            ? { needsAnotherReviewer: true } : {}),
          recoveryBlocked: r.recovery_blocked,
          governanceEligible: governanceEligible(r),
          sourceVersion: r.source_version,
          ...(r.state === "resolved"
            ? { decision: r.decision, resolution: r.resolution }
            : {}),
        })),
      meta: { nextCursor: rows.length > limit ? rows[limit - 1].id : null },
    }
  }
  async resolve(
    id: string,
    key: string,
    version: number,
    input: ReturnType<typeof resolutionInput>,
    operator: string,
  ) {
    if (typeof operator !== "string" || !/^[a-zA-Z0-9_.-]{1,80}$/.test(operator)) throw invalid()
    const current = (
      await this.pool.query(`SELECT r.*,${originalDecision} FROM content_reports r WHERE r.id=$1`, [id])
    ).rows[0]
    if (!current) throw missing()
    requireIndependentReview(current, operator)
    const fp = hash({ id, version, input, operator })
    const previous = await this.old(
      this.pool,
      current.account_id,
      "resolve",
      key,
      fp,
    )
    if (previous) return this.fulfill(id, key)
    if (current.recovery_blocked)
      throw new ReportError(409, "RESTORE_REVIEW_REQUIRED")
    let reviewed: ReportSubject | undefined
    if (input.decision === "restrict_visibility") {
      reviewed = await this.dependencies.source(
        current.account_id,
        current.subject_type,
        current.subject_id,
      )
      matchSource(reviewed, current)
      if (
        reviewed.version !==
          (input.reviewedSourceVersion ?? current.source_version) ||
        reviewed.hash !== (input.reviewedSourceHash ?? current.source_hash)
      )
        throw new ReportError(412, "SOURCE_CHANGED")
    }
    await this.tx(async (db) => {
      await this.participants(db, current.account_id, current.owner_account_id)
      const r = (
        await db.query(`SELECT r.*,${originalDecision} FROM content_reports r WHERE r.id=$1 FOR UPDATE OF r`, [
          id,
        ])
      ).rows[0]
      if (!r) throw missing()
      requireIndependentReview(r, operator)
      const old = await this.old(db, r.account_id, "resolve", key, fp)
      if (old) return
      if (r.recovery_blocked)
        throw new ReportError(409, "RESTORE_REVIEW_REQUIRED")
      if (r.version !== version) throw new ReportError(412, "VERSION_CONFLICT")
      if (
        r.state !== "open" &&
        !(
          r.state === "reviewing" &&
          reviewed &&
          input.reviewedSourceVersion !== undefined &&
          reviewed.version > r.source_version
        )
      )
        throw new ReportError(409, "REPORT_ALREADY_REVIEWING")
      await db.query(
        "INSERT INTO content_report_commands(account_id,operation,idempotency_key,request_hash,report_id) VALUES($1,'resolve',$2,$3,$4)",
        [r.account_id, key, fp, id],
      )
      await db.query(
        "UPDATE content_reports SET state='reviewing',decision=$2,reason_code=$3,resolution=$4,reviewer_id=$5,action_key=$6,source_version=$7,source_hash=$8,version=version+1,updated_at=clock_timestamp() WHERE id=$1",
        [
          id,
          input.decision,
          input.reasonCode,
          input.publicResolution,
          operator,
          key,
          reviewed?.version ?? r.source_version,
          reviewed?.hash ?? r.source_hash,
        ],
      )
      await db.query(
        "INSERT INTO content_report_audit(account_id,report_id,actor,action,reason_code) VALUES($1,$2,$3,'reviewing',$4)",
        [r.account_id, id, operator, input.reasonCode],
      )
    })
    return this.fulfill(id, key)
  }
  async fulfill(id: string, expectedKey?: string) {
    const r = (
      await this.pool.query(
        `SELECT r.*, ${hasAppeal} FROM content_reports r
    JOIN accounts reporter ON reporter.id=r.account_id AND reporter.status='active'
    JOIN accounts owner ON owner.id=r.owner_account_id AND owner.status='active' WHERE r.id=$1`,
        [id],
      )
    ).rows[0]
    if (!r) throw missing()
    if (expectedKey !== undefined && r.action_key !== expectedKey)
      throw new ReportError(409, "IDEMPOTENCY_CONFLICT")
    if (r.recovery_blocked)
      throw new ReportError(409, "RESTORE_REVIEW_REQUIRED")
    if (r.state === "resolved") return dto(r)
    if (r.state !== "reviewing")
      throw new ReportError(409, "RESTORE_REVIEW_REQUIRED")
    if (r.decision === "restrict_visibility") {
      const value = await this.dependencies.restrict(r)
      if (value.subjectId !== r.subject_id || value.restricted !== true)
        throw new ReportError(503, "SOURCE_UNAVAILABLE")
    }
    return this.tx(async (db) => {
      await this.participants(db, r.account_id, r.owner_account_id)
      const latest = (
        await db.query(
          `SELECT r.*, ${hasAppeal} FROM content_reports r WHERE id=$1 FOR UPDATE OF r`,
          [id],
        )
      ).rows[0]
      if (!latest) throw missing()
      if (latest.action_key !== r.action_key || latest.recovery_blocked)
        throw new ReportError(409, "RESTORE_REVIEW_REQUIRED")
      if (latest.state === "resolved") return dto(latest)
      const result = (
        await db.query(
          "UPDATE content_reports SET state='resolved',resolved_at=clock_timestamp(),updated_at=clock_timestamp(),version=version+1 WHERE id=$1 RETURNING *",
          [id],
        )
      ).rows[0]
      await db.query(
        "INSERT INTO content_report_audit(account_id,report_id,actor,action,reason_code) VALUES($1,$2,$3,'resolved',$4)",
        [r.account_id, id, r.reviewer_id, r.reason_code],
      )
      return dto(result)
    })
  }
  async reconcile() {
    const rows = (
      await this.pool.query(
        "SELECT id FROM content_reports WHERE state='reviewing' AND NOT recovery_blocked ORDER BY updated_at,id LIMIT 20",
      )
    ).rows
    for (const r of rows)
      try {
        await this.fulfill(r.id)
      } catch {
        await this.pool.query(
          "UPDATE content_reports SET updated_at=clock_timestamp() WHERE id=$1 AND state='reviewing'",
          [r.id],
        )
      }
  }
  async evidence(id: string, operator: string) {
    if (typeof operator !== "string" || !/^[a-zA-Z0-9_.-]{1,80}$/.test(operator)) throw invalid()
    const r = (
      await this.pool.query(
        `SELECT r.*,${originalDecision} FROM content_reports r
    JOIN accounts reporter ON reporter.id=r.account_id AND reporter.status='active'
    JOIN accounts owner ON owner.id=r.owner_account_id AND owner.status='active'
    WHERE r.id=$1 AND r.state<>'resolved' AND NOT r.recovery_blocked`,
        [id],
      )
    ).rows[0]
    if (!r) throw missing()
    requireIndependentReview(r, operator)
    if (!this.dependencies.evidence)
      throw new ReportError(503, "SOURCE_UNAVAILABLE")
    const evidence = await this.dependencies.evidence(
      r.account_id,
      r.subject_type,
      r.subject_id,
    )
    if (typeof evidence?.text !== "string" || evidence.text.length > 12000)
      throw new ReportError(503, "SOURCE_UNAVAILABLE")
    matchSource(evidence.source, r)
    // No database locks during network I/O. Recheck both accounts, the exact
    // report and the review state before disclosing the response or note.
    return this.tx(async (db) => {
      await this.participants(db, r.account_id, r.owner_account_id)
      const latest = (
        await db.query(`SELECT r.*,${originalDecision} FROM content_reports r WHERE r.id=$1 FOR UPDATE OF r`, [
          id,
        ])
      ).rows[0]
      if (
        !latest ||
        latest.account_id !== r.account_id ||
        latest.state === "resolved" ||
        latest.recovery_blocked
      )
        throw missing()
      if (latest.version !== r.version)
        throw new ReportError(412, "VERSION_CONFLICT")
      requireIndependentReview(latest, operator)
      matchSource(evidence.source, latest)
      await db.query(
        "INSERT INTO content_report_audit(account_id,report_id,actor,action) VALUES($1,$2,$3,'evidence_read')",
        [r.account_id, id, operator],
      )
      return {
        reportId: id,
        version: r.version,
        reason: r.reason,
        note: r.note,
        sourceVersion: evidence.source.version,
        sourceHash: evidence.source.hash,
        text: evidence.text,
      }
    })
  }
}
export async function exportReports(db: PoolClient, account: string) {
  return {
    contentReports: (
      await db.query(
        `SELECT id,subject_type AS "subjectType",subject_id AS "subjectId",reason,note,state AS status,appeal_of AS "appealOf",CASE WHEN state='resolved' THEN resolution END AS resolution,CASE WHEN state='resolved' THEN decision END AS decision,created_at AS "createdAt",resolved_at AS "resolvedAt" FROM content_reports WHERE account_id=$1 ORDER BY created_at,id`,
        [account],
      )
    ).rows,
  }
}
export async function eraseReports(db: PoolClient, account: string) {
  await db.query(
    "DELETE FROM content_reports WHERE account_id=$1 OR owner_account_id=$1",
    [account],
  )
}
