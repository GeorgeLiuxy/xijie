import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import vm from "node:vm"
import ts from "../../node_modules/typescript/lib/typescript.js"

const source = await readFile(
  new URL("../src/serviceGovernance.ts", import.meta.url),
  "utf8",
)
const code = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
  },
}).outputText
async function harness(
  fetch,
  onUnauthorized = () => assert.fail("unexpected sign-out"),
) {
  const sandbox = vm.createContext({
    fetch,
    crypto: globalThis.crypto,
    AbortController,
    DOMException,
  })
  const mod = new vm.SourceTextModule(code, { context: sandbox })
  await mod.link(() => assert.fail("unexpected runtime import"))
  await mod.evaluate()
  const sessionId = randomUUID()
  return {
    sessionId,
    client: mod.namespace.createGovernanceClient({
      accountId: randomUUID(),
      sessionId,
      onUnauthorized,
    }),
  }
}
const row = () => ({
  id: randomUUID(),
  version: 1,
  action: "restrict",
  sourceType: "image",
  status: "active",
  reason: "Image policy decision",
  createdAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 86400000).toISOString(),
  canAppeal: true,
  appealNote: null,
  appealDecision: null,
  resolutionReason: null,
})
const list = (data, cursor = null) =>
  Response.json({
    data,
    page: { nextCursor: cursor },
    enforcement: { suspended: false, publishingRestricted: true },
  })
const accepted = (r, note) =>
  Response.json({
    data: {
      ...r,
      version: 2,
      status: "appealed",
      canAppeal: false,
      appealNote: note,
    },
  })
test("account status is authenticated, scoped to the expected session, paged and independently enforced", async () => {
  const r = row(),
    cursor = randomUUID()
  const { sessionId, client } = await harness(async (url, init) => {
    assert.equal(init.credentials, "same-origin")
    assert.equal(init.headers["X-Xijie-Expected-Session"], sessionId)
    assert.equal(init.redirect, "error")
    assert.equal(init.cache, "no-store")
    assert.equal(url, "/v1/accounts/me/governance?limit=20&cursor=" + cursor)
    return list([r])
  })
  const page = await client.list(cursor)
  assert.equal(page.data[0].id, r.id)
  assert.equal(page.enforcement.publishingRestricted, true)
  await assert.rejects(client.list("../bad"), { code: "INVALID_ARGUMENT" })
})
test("appeal validates the receipt, retains the retry key after uncertainty and never accepts a different decision", async () => {
  const r = row(),
    calls = []
  const { client } = await harness(async (url, init) => {
    calls.push(init)
    assert.equal(url, "/v1/accounts/me/governance/" + r.id + "/appeal")
    assert.equal(init.method, "POST")
    assert.deepEqual(JSON.parse(init.body), { note: "Please review" })
    if (calls.length === 1) throw Error("connection interrupted")
    if (calls.length === 2) return accepted(row(), "Please review")
    return accepted(r, "Please review")
  })
  for (const note of [" ", "x".repeat(501), "hello\u0000"])
    await assert.rejects(client.appeal(r.id, note), {
      code: "INVALID_ARGUMENT",
    })
  await assert.rejects(client.appeal(r.id, " Please review "))
  await assert.rejects(client.appeal(r.id, "Please review"), {
    code: "INVALID_RESPONSE",
  })
  assert.equal((await client.appeal(r.id, "Please review")).status, "appealed")
  assert.equal(new Set(calls.map((c) => c.headers["Idempotency-Key"])).size, 1)
  assert.equal(calls.length, 3)
})
test("a stale unauthorized response after an account change cannot sign out the next account", async () => {
  let resume,
    attempts = 0
  const { client } = await harness(
    () => new Promise((resolve) => (resume = resolve)),
    () => attempts++,
  )
  const stale = client.list()
  client.dispose()
  client.activate()
  resume(Response.json({ error: { code: "SESSION_EXPIRED" } }, { status: 401 }))
  await assert.rejects(stale, { name: "AbortError" })
  assert.equal(attempts, 0)
  const current = client.list()
  resume(Response.json({ error: { code: "SESSION_EXPIRED" } }, { status: 401 }))
  await assert.rejects(current, { status: 401 })
  assert.equal(attempts, 1)
})
test("malformed decisions, ambiguous pagination and invalid status never appear as successful records", async () => {
  const r = row(),
    cursor = randomUUID()
  const responses = [
    list([{ ...r, status: "released" }]),
    list([r], cursor),
    Response.json({ data: [], page: { nextCursor: null } }),
  ]
  const { client } = await harness(() => responses.shift())
  for (let i = 0; i < 3; i++)
    await assert.rejects(client.list(cursor), { code: "INVALID_RESPONSE" })
})

test("a pending appeal can outlast this restriction while a different one remains active", async () => {
  const active = row()
  const waiting = {...row(), status:"appealed", canAppeal:false, appealNote:"Review",
    expiresAt:new Date(Date.now()-1000).toISOString(), expiredWhilePending:true}
  let rows = [waiting, active]
  const { client } = await harness(async () => list(rows))
  const result = await client.list()
  assert.equal(result.enforcement.publishingRestricted, true)
  assert.equal(result.data[0].expiredWhilePending, true)
  assert.equal(result.data[1].expiredWhilePending, undefined)
  for (const bad of [{...active,expiredWhilePending:true},{...waiting,expiredWhilePending:"false"},
    {...waiting,action:"warning",expiresAt:null}]) {
    rows = [bad]
    await assert.rejects(client.list(), { code:"INVALID_RESPONSE" })
  }
})
