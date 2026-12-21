// Browser regression only. Uses a fresh PostgreSQL schema and temporary staff logins.
import "reflect-metadata"
import assert from "node:assert/strict"
import { randomBytes, randomUUID, createHash } from "node:crypto"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { Module } from "@nestjs/common"
import { NestFactory } from "@nestjs/core"
import { IdentityErrors, identityHeaders } from "../../dist/http.js"
import { IdentityStore } from "../../dist/store.js"
import { GovernanceStore, issueInput } from "../../dist/governance.js"
import { ReportStore, resolutionInput } from "../../dist/content-reports.js"
import {
  ContentReportsController,
  REPORT_CONFIG,
} from "../../dist/content-reports-http.js"
import { fixture } from "../report-fixture.mjs"
import { openAdminStore } from "../../../../../deploy/operations/admin-store.mjs"
import { startAdmin } from "../../../../../deploy/operations/admin-server.mjs"

const db = new URL(process.env.XIJIE_TEST_DATABASE_URL)
assert.ok(
  ["localhost", "127.0.0.1", "[::1]"].includes(db.hostname) &&
    db.pathname.includes("test"),
)
const dir = process.argv[2]
const finish = []
try {
  const f = await fixture({ after: (callback) => finish.push(callback) })
  const file = join(dir, "staff.sqlite")
  const reviewOwnersFile = join(dir, "reviewers.json")
  const pass = randomUUID()
  const staff = openAdminStore(file)
  try {
    await staff.bootstrap("manager", pass)
    await staff.provision("second", "owner", pass)
  } finally {
    staff.close()
  }

  const operators = []
  function scoped(id, scopes) {
    const secret = randomBytes(32).toString("hex")
    operators.push({
      id,
      scopes,
      tokenHash: createHash("sha256").update(secret).digest("hex"),
    })
    return secret
  }
  const users = ["manager", "second"].map((username) => ({
    username,
    reportsToken: scoped(username + "-reports", [
      "reports:read",
      "reports:evidence",
      "reports:resolve",
    ]),
    governanceToken: scoped(username + "-account", [
      "governance:read",
      "governance:write",
    ]),
  }))
  await writeFile(reviewOwnersFile, JSON.stringify(users), {
    mode: 0o600,
    flag: "wx",
  })

  const report = await f.store.create(f.a, randomUUID(), f.input)
  const decision = resolutionInput({
    decision: "dismiss",
    reasonCode: "no_violation",
    publicResolution: "原审核没有发现违规。",
  })
  await f.store.resolve(report.id, randomUUID(), 1, decision, "manager-reports")
  const appeal = await f.store.appeal(f.a, report.id, randomUUID(), {
    note: "请再检查内容里是否包含了我的联系方式。",
  })

  const governance = new GovernanceStore(f.pool, {
    async imageViolation(id) {
      return {
        id,
        mediaId: randomUUID(),
        accountId: f.b,
        state: "rejected",
        recoveryBlocked: false,
        version: 1,
        reasonCode: "privacy",
      }
    },
  })
  const issue = issueInput({
    sourceType: "image",
    sourceId: randomUUID(),
    action: "suspend",
    days: 1,
    reason: "图片包含他人的联系信息。",
  })
  const sanction = await governance.issue(
    "manager-account",
    randomUUID(),
    issue,
  )
  await governance.appeal(
    f.b,
    sanction.id,
    randomUUID(),
    "请再核对图片中的文字，那些内容是虚构的。",
  )
  assert.equal((await governance.enforcement(f.b)).suspended, true)

  class LocalReview {}
  Module({
    controllers: [ContentReportsController],
    providers: [
      { provide: IdentityStore, useValue: {} },
      { provide: ReportStore, useValue: f.store },
      { provide: GovernanceStore, useValue: governance },
      {
        provide: REPORT_CONFIG,
        useValue: { enabled: true, governanceEnabled: true, operators },
      },
    ],
  })(LocalReview)
  const api = await NestFactory.create(LocalReview, {
    logger: false,
    abortOnError: false,
  })
  finish.push(() => api.close())
  api.use(identityHeaders)
  api.useGlobalFilters(new IdentityErrors())
  await api.listen(0, "127.0.0.1")
  const url = await api.getUrl()
  const forward = (path, options) => {
    const u = new URL(path)
    assert.equal(u.origin, "http://127.0.0.1:3101")
    return fetch(url + u.pathname + u.search, options)
  }
  const admin = await startAdmin({
    file,
    reviewOwnersFile,
    reportsFetch: forward,
    governanceFetch: forward,
  })
  finish.push(() => admin.close())
  const reference = (id) => "#" + id.slice(-8).toUpperCase()
  const refs = {first:reference(report.id), report:reference(appeal.id), account:reference(sanction.id)}
  process.stdout.write(JSON.stringify({ url: admin.url, pass, refs }) + "\n")
  let complete = ""
  for await (const chunk of process.stdin) complete += chunk
  if (complete.trim() === "verify") {
    const published = (await f.store.list(f.a, 10)).data.find(
      (r) => r.id === appeal.id,
    )
    assert.equal(published.decision, "restrict_visibility")
    assert.equal(published.status, "resolved")
    assert.equal(f.calls.length, 1)
    const account = (await governance.list({ limit: 10 }, f.b)).data[0]
    assert.equal(account.status, "overturned")
    assert.equal((await governance.enforcement(f.b)).suspended, false)
    assert.equal(account.resolutionReason, "复核后撤销本次账号处置。")
  }
} finally {
  for (const callback of finish.reverse()) await callback()
}
