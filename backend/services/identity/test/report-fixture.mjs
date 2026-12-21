import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readFile, readdir } from "node:fs/promises"
import pg from "pg"
import {
  ReportStore,
  reportInput,
  resolutionInput,
  ReportError,
} from "../dist/content-reports.js"

export async function fixture(t) {
  const connectionString = process.env.XIJIE_TEST_DATABASE_URL
  assert(connectionString)
  const admin = new pg.Pool({ connectionString }),
    schema = "reports_" + randomUUID().replaceAll("-", "")
  await admin.query("CREATE SCHEMA " + schema)
  const pool = new pg.Pool({
    connectionString,
    options: "-c search_path=" + schema,
  })
  t.after(async () => {
    await pool.end()
    await admin.query("DROP SCHEMA " + schema + " CASCADE")
    await admin.end()
  })
  for (const file of (await readdir(new URL("../db/", import.meta.url)))
    .filter((f) => /^\d+_.+\.sql$/.test(f))
    .sort())
    await pool.query(
      await readFile(new URL("../db/" + file, import.meta.url), "utf8"),
    )
  const a = randomUUID(),
    b = randomUUID()
  for (const id of [a, b])
    await pool.query(
      "INSERT INTO accounts(id,registered_at,updated_at) VALUES($1,clock_timestamp(),clock_timestamp())",
      [id],
    )
  const source = {
      subjectType: "post",
      subjectId: randomUUID(),
      containerId: randomUUID(),
      ownerAccountId: b,
      sourceDomain: "social",
      sourceKind: "user",
      version: 1,
      hash: "a".repeat(64),
    },
    calls = [],
    faults = { unknown: false, changed: false },
    receipts = new Map()
  let readable = true
  const deps = {
    async source(account, type, id) {
      if (!readable || account !== a || id !== source.subjectId)
        throw new ReportError(404, "SOURCE_UNAVAILABLE")
      return { ...source }
    },
    async evidence() {
      return { source: { ...source }, text: "private content" }
    },
    async restrict(r) {
      calls.push(r.action_key)
      if (faults.changed) throw new ReportError(412, "SOURCE_CHANGED")
      if (!receipts.has(r.action_key)) {
        assert.equal(r.source_version, source.version)
        receipts.set(r.action_key, {
          subjectId: r.subject_id,
          restricted: true,
        })
        readable = false
      }
      if (faults.unknown) throw new ReportError(503, "SOURCE_UNAVAILABLE")
      return receipts.get(r.action_key)
    },
  }
  const store = new ReportStore(pool, deps),
    input = reportInput({
      subjectType: "post",
      subjectId: source.subjectId,
      reason: "privacy",
      note: "only reviewer sees this",
    }),
    decision = resolutionInput({
      decision: "restrict_visibility",
      reasonCode: "privacy",
      publicResolution: "已处理",
    })
  return {
    pool,
    store,
    a,
    b,
    source,
    calls,
    faults,
    input,
    decision,
    receipts,
    setReadable(v) {
      readable = v
    },
  }
}
