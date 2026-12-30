import "reflect-metadata"
import { strict as assert } from "node:assert"
import { execFile } from "node:child_process"
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto"
import { createServer } from "node:http"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { promisify } from "node:util"
import { test } from "node:test"
import { NestFactory } from "@nestjs/core"
import { fixture, text } from "./fixture.mjs"
import {
  ConversationErrors,
  ConversationsModule,
  conversationHeaders,
} from "../dist/http.js"
import { ChatPush, pushInput } from "../dist/chat-push.js"
import { ChatPushWorker, startChatPush } from "../dist/push-worker.js"
import { Dependencies } from "../dist/dependencies.js"
import { GenerationEngine } from "../dist/engine.js"
import { eraseConversations, exportConversations } from "../dist/data-rights.js"

const prefs = (overrides = {}) => ({
  token: "synthetic_" + randomUUID(),
  timeZone: "Asia/Shanghai",
  quietHours: null,
  mutedPersonIds: [],
  ...overrides,
})
async function setup(t) {
  const f = await fixture(t),
    owner = f.account(),
    other = f.account()
  await f.pool.query(
    await readFile(new URL("../db/028_chat_push.sql", import.meta.url), "utf8"),
  )
  f.dependencies.pushSession = async (account, id) =>
    [...f.sessions.values()].some(
      (s) => s.accountId === account && s.sessionId === id,
    )
  const key = randomBytes(32),
    api = new ChatPush(f.pool, f.dependencies, key)
  const installation = randomUUID(),
    initial = prefs(),
    sent = []
  const worker = new ChatPushWorker(
    f.pool,
    f.dependencies,
    key,
    async (data) => {
      sent.push(data)
      return "sent"
    },
  )
  const session = f.sessions.get(owner.credential)
  const bind = (data = initial, device = installation, s = session) =>
    api.change(s, device, randomUUID(), {
      kind: "bind",
      prefs: pushInput(data),
    })
  const { conversation } = await f.store.ensure(
    owner.id,
    owner.person.id,
    randomUUID(),
  )
  let n = 0
  async function reply() {
    const accepted = await f.store.send(
      owner.id,
      conversation.id,
      randomUUID(),
      text("Synthetic message " + ++n),
      randomUUID(),
    )
    const engine = new GenerationEngine(f.store, {
      async generate() {
        return { text: "A synthetic reply " + n }
      },
    })
    await engine.run(accepted.generationJobId)
    const result = await f.store.getJob(owner.id, accepted.generationJobId)
    assert.equal(result.state, "succeeded")
    await engine.run(accepted.generationJobId)
    return result.replyIds[0]
  }
  const due = () =>
    f.pool.query(
      "UPDATE chat_push_deliveries SET due_at=now()-interval '1 second' WHERE state='queued'",
    )
  const rows = async () =>
    (
      await f.pool.query(
        "SELECT * FROM chat_push_deliveries ORDER BY created_at",
      )
    ).rows
  return {
    f,
    owner,
    other,
    key,
    api,
    installation,
    initial,
    sent,
    worker,
    session,
    bind,
    conversation,
    reply,
    due,
    rows,
  }
}

test("push HTTP requires a live matching worker, bound session, origin and idempotent opt-in; stale writes cannot resurrect a binding", async (t) => {
  const { f, owner, other, key, api, installation, initial, worker } =
    await setup(t)
  const config = {
    webOrigin: "http://localhost",
    serviceToken: randomBytes(32).toString("hex"),
    queueSchema: f.queueSchema,
  }
  const envKeys = ["FCM_ENABLED", "XIJIE_PUSH_TOKEN_KEY"],
    prior = envKeys.map((k) => process.env[k])
  process.env.FCM_ENABLED = "true"
  process.env.XIJIE_PUSH_TOKEN_KEY = key.toString("hex")
  let app
  try {
    app = await NestFactory.create(
      ConversationsModule.register(config, f.store),
      { logger: false },
    )
  } finally {
    envKeys.forEach((k, i) => {
      if (prior[i] === undefined) delete process.env[k]
      else process.env[k] = prior[i]
    })
  }
  app.use(conversationHeaders)
  app.useGlobalFilters(new ConversationErrors())
  await app.listen(0, "127.0.0.1")
  t.after(() => app.close())
  const path = (await app.getUrl()) + "/v1/conversations/push/",
    device = "devices/" + installation
  const req = async (
    user = owner,
    method = "GET",
    body,
    headers = {},
    target = device,
  ) => {
    const result = await fetch(path + target, {
      method,
      headers: {
        Cookie: "xijie_dev_session=" + user.credential,
        "X-Xijie-Expected-Session": user.sessionId,
        "Content-Type": "application/json",
        Origin: config.webOrigin,
        "Idempotency-Key": randomUUID(),
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    return { status: result.status, ...(await result.json()) }
  }
  assert.equal(
    (await req(owner, "GET", null, {}, "availability")).data.available,
    false,
  )
  assert.equal((await req(owner, "PUT", initial)).status, 503)
  await worker.heartbeat()
  assert.equal(
    (await req(owner, "GET", null, {}, "availability")).data.available,
    true,
  )
  assert.equal(
    await new ChatPush(f.pool, f.dependencies, randomBytes(32)).available(),
    false,
  )
  assert.equal(
    (
      await req(owner, "GET", null, {
        "X-Xijie-Expected-Session": other.sessionId,
      })
    ).status,
    401,
  )
  assert.equal(
    (await req(owner, "PUT", initial, { Origin: "https://not-an-origin.test" }))
      .status,
    403,
  )
  for (const bad of [
    { token: "x y" },
    { timeZone: "Unknown/Nowhere" },
    { quietHours: { start: "23:59", end: "24:00" } },
    { quietHours: { start: "00:00", end: "00:00" } },
    { mutedPersonIds: ["invalid"] },
    { accountId: other.id },
  ]) {
    assert.equal((await req(owner, "PUT", { ...initial, ...bad })).status, 400)
  }
  const cmd = { "Idempotency-Key": randomUUID() }
  const first = await req(owner, "PUT", initial, cmd)
  assert.equal(first.status, 200)
  const bindingId = first.data.bindingId
  assert.ok(bindingId)
  assert.deepEqual((await req(owner, "PUT", initial, cmd)).data, first.data)
  assert.equal((await req(owner, "PUT", prefs(), cmd)).status, 409)
  assert.deepEqual((await req()).data, first.data)
  assert.equal((await req(other)).data.configured, false)
  assert.equal((await req(owner, "PUT", prefs())).status, 409)
  const next = prefs({
    expectedBindingId: bindingId,
    quietHours: { start: "22:00", end: "08:00" },
    mutedPersonIds: [owner.person.id],
  })
  const updated = await req(owner, "PUT", next)
  assert.notEqual(updated.data.bindingId, bindingId)
  assert.deepEqual(updated.data.quietHours, next.quietHours)
  assert.deepEqual(updated.data.mutedPersonIds, next.mutedPersonIds)
  assert.ok(!JSON.stringify(updated).includes(next.token))
  const cipher = (
    await f.pool.query("SELECT token_cipher FROM chat_push_bindings")
  ).rows[0].token_cipher
  assert.equal(cipher.includes(next.token), false)
  assert.equal(
    (await req(owner, "DELETE", null, { "If-Match": '"' + bindingId + '"' }))
      .status,
    409,
  )
  const remove = {
    "If-Match": '"' + updated.data.bindingId + '"',
    "Idempotency-Key": randomUUID(),
  }
  assert.equal(
    (await req(other, "DELETE", null, remove)).data.configured,
    false,
  )
  assert.equal((await req()).data.configured, true)
  assert.equal(
    (await req(owner, "DELETE", null, remove)).data.configured,
    false,
  )
  assert.equal(
    (await req(owner, "DELETE", null, remove)).data.configured,
    false,
  )
  assert.equal((await req(owner, "PUT", initial, cmd)).status, 409)
  assert.equal(
    (
      await req(owner, "PUT", {
        ...next,
        expectedBindingId: updated.data.bindingId,
      })
    ).status,
    409,
  )
  assert.equal((await req()).data.configured, false)
  await f.pool.query(
    "UPDATE chat_push_worker SET heartbeat_at=now()-interval '2 minutes'",
  )
  assert.equal(await api.available(), false)
})

test("only post-enrollment unseen private replies queue; burst coalescing, send lease and authenticated click", async (t) => {
  const {
    f,
    owner,
    other,
    api,
    worker,
    session,
    bind,
    conversation,
    reply,
    due,
    rows,
    sent,
    initial,
  } = await setup(t)
  await reply()
  await worker.heartbeat()
  const { bindingId } = await bind()
  assert.equal((await rows()).length, 0)
  await reply()
  const latest = await reply()
  const queued = await rows()
  assert.equal(queued.length, 1)
  assert.equal(queued[0].message_id, latest)
  assert.equal(await worker.runOne(), false)
  const click = { bindingId, deliveryId: queued[0].id }
  await assert.rejects(api.resolve(session, click), { status: 404 })
  await due()
  await Promise.all(Array.from({ length: 5 }, () => worker.runOne()))
  assert.deepEqual(sent, [{ token: initial.token, ...click }])
  assert.equal((await rows())[0].state, "sent")
  assert.deepEqual(await api.resolve(session, click), {
    conversationId: conversation.id,
    personId: owner.person.id,
    messageId: latest,
  })
  await assert.rejects(api.resolve(f.sessions.get(other.credential), click), {
    status: 404,
  })
  await assert.rejects(
    api.resolve(session, { ...click, bindingId: randomUUID() }),
    { status: 404 },
  )
  await f.pool.query(
    "UPDATE messages SET removed_at=clock_timestamp() WHERE id=$1",
    [latest],
  )
  await assert.rejects(api.resolve(session, click), { status: 404 })
  assert.equal(await worker.runOne(), false)
})

test("a worker claim never waits on the account fence held by a concurrent message commit", async (t) => {
  const { f, owner, worker, key, bind, reply, due } = await setup(t)
  await worker.heartbeat()
  await bind()
  await reply()
  await due()
  const writer = await f.pool.connect()
  const processor = await f.pool.connect()
  try {
    await writer.query("BEGIN")
    await writer.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('xijie:conversations:erasure:' || $1,0))",
      [owner.id],
    )
    await processor.query("BEGIN; SET LOCAL lock_timeout='500ms'")
    const isolated = new ChatPushWorker(processor, f.dependencies, key, async () => "sent")
    assert.equal(await isolated.runOne(), true)
  } finally {
    await Promise.all([writer.query("ROLLBACK"), processor.query("ROLLBACK")])
    writer.release()
    processor.release()
  }
})

test("live worker gate prevents backfill after shutdown and an explicit switch-off drops pending sends", async (t) => {
  const { f, api, key, worker, bind, reply, due, rows, sent } = await setup(t)
  const peer = new ChatPushWorker(f.pool, f.dependencies, key, async () => "sent")
  const wrong = new ChatPushWorker(f.pool, f.dependencies, randomBytes(32), async () => "sent")
  await worker.heartbeat()
  await peer.heartbeat()
  await wrong.heartbeat()
  await bind()
  await peer.retire()
  assert.equal(await api.available(), true)
  await reply()
  await due()
  await worker.runBatch()
  await reply()
  assert.deepEqual((await rows()).map(row => row.state), ["sent", "queued"])
  await worker.retire()
  assert.equal(await api.available(), false)
  const previous = process.env.FCM_ENABLED
  try {
    process.env.FCM_ENABLED = "false"
    const stop = await startChatPush(f.pool, f.dependencies)
    await stop()
  } finally {
    if (previous === undefined) delete process.env.FCM_ENABLED
    else process.env.FCM_ENABLED = previous
  }
  await reply()
  await worker.heartbeat()
  await f.pool.query("UPDATE chat_push_worker SET heartbeat_at=now()-interval '2 minutes'")
  await reply()
  await worker.heartbeat()
  await due()
  assert.equal(await worker.runBatch(), 0)
  assert.deepEqual((await rows()).map(row => row.state), ["sent"])
  await reply()
  await due()
  assert.equal(await worker.runOne(), true)
  assert.equal(sent.length, 2)
})

test("the managed text worker advertises and removes push readiness independently of the model switch", async (t) => {
  const { f, api, key } = await setup(t)
  const root = await mkdtemp(join(tmpdir(), "ely-text-push-"))
  t.after(async () => {
    assert.equal(dirname(root), resolve(tmpdir()))
    assert.ok(root.startsWith(join(tmpdir(), "ely-text-push-")))
    await rm(root, { recursive: true, force: true })
  })
  const privateKey = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey
  await writeFile(join(root, "text-master"), randomBytes(32), { mode: 0o600 })
  const file = join(root, "synthetic.json")
  await writeFile(file, JSON.stringify({
    type: "service_account", project_id: "synthetic-test", client_email: "local@synthetic.example.gserviceaccount.com",
    private_key_id: "synthetic", private_key: privateKey.export({ format: "pem", type: "pkcs8" }),
  }), { mode: 0o600 })
  const db = new URL(process.env.XIJIE_TEST_DATABASE_URL)
  db.searchParams.set("options", "-c search_path=" + f.schema)
  const env = {
    DATABASE_URL: db.href, CONVERSATIONS_QUEUE_SCHEMA: f.queueSchema,
    XIJIE_IDENTITY_URL: "http://127.0.0.1", XIJIE_PEOPLE_URL: "http://127.0.0.1",
    XIJIE_CONVERSATIONS_SERVICE_TOKEN: randomBytes(32).toString("hex"),
    CREDENTIALS_DIRECTORY: root, STATE_DIRECTORY: root, ELYNEAR_TEXT_POLICY_FILE: join(root, "live.json"),
    ELYNEAR_TEXT_SOCKET: process.platform === "win32" ? String.raw`\\.\pipe\ely-push-` + randomUUID() : join(root, "control.sock"),
    MODEL_EXECUTION_ENABLED: "false", FCM_ENABLED: "true", XIJIE_PUSH_TOKEN_KEY: key.toString("hex"),
    FCM_SERVICE_ACCOUNT_FILE: file,
  }
  // Run the same entrypoint as elynear-text-worker.service with a fresh,
  // inactive text policy and a synthetic key. Only the isolated DB is real.
  const script = `
    import pg from "pg"
    import {setTimeout as pause} from "node:timers/promises"
    globalThis.fetch = async () => { throw Error("Network is forbidden in this test") }
    await import("./dist/text-worker.js")
    const {controlRequest}=await import("../../../deploy/operations/control-socket.mjs")
    const {projectQueues}=await import("../../../deploy/operations/queues-api.mjs")
    const client = new pg.Client({ connectionString: process.env.DATABASE_URL })
    await client.connect()
    let ready = false
    try {
      for (let i = 0; i < 100; i++) {
        if ((await client.query("SELECT 1 FROM chat_push_worker")).rowCount) {
          const report=projectQueues(await controlRequest(process.env.ELYNEAR_TEXT_SOCKET,{action:"queues"}))
          ready = report.rows.find(r=>r.purpose==="text_reply").signal==="inactive" &&
            report.rows.find(r=>r.purpose==="chat_push").signal==="recent"
          break
        }
        await pause(30)
      }
    } finally {
      await client.end()
      process.emit("SIGTERM")
    }
    if (!ready) throw Error("No push heartbeat")
  `
  const result = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", script], {
    cwd: new URL("../", import.meta.url), env, windowsHide: true, timeout: 20000,
  })
  assert.match(result.stdout, /Text reply worker ready/)
  assert.equal(await api.available(), false)
  assert.equal((await f.pool.query("SELECT 1 FROM chat_push_worker")).rowCount, 0)
})

test("quiet times respect local midnight; later mute, read, deletion and session loss prevent dispatch", async (t) => {
  const {
    f,
    owner,
    worker,
    session,
    bind,
    conversation,
    reply,
    due,
    rows,
    sent,
    initial,
  } = await setup(t)
  await worker.heartbeat()
  const { bindingId } = await bind()
  const update = (patch) =>
    bind({ ...initial, expectedBindingId: bindingId, ...patch })
  const times = (
    await f.pool.query(`SELECT chat_push_quiet(moment,'Asia/Shanghai','22:00','08:00') AS muted
    FROM unnest(ARRAY['2026-12-01 13:59Z','2026-12-01 14:00Z','2026-12-01 23:59Z','2026-12-02 00:00Z']::timestamptz[]) moment`)
  ).rows
  assert.deepEqual(
    times.map((r) => r.muted),
    [false, true, true, false],
  )
  await reply()
  await update({ mutedPersonIds: [owner.person.id] })
  await reply()
  assert.deepEqual(await rows(), [])
  await update({})
  const read = await reply()
  await f.store.markRepliesRead(owner.id, conversation.id, [read])
  await due()
  await worker.runOne()
  assert.equal((await rows())[0].state, "discarded")
  const removed = await reply()
  await f.pool.query(
    "UPDATE messages SET removed_at=clock_timestamp() WHERE id=$1",
    [removed],
  )
  await due()
  await worker.runOne()
  const race = await reply()
  f.dependencies.pushSession = async () => {
    await f.store.markRepliesRead(owner.id, conversation.id, [race])
    return true
  }
  await due()
  await worker.runOne()
  await reply()
  f.dependencies.pushSession = async () => false
  await due()
  await worker.runOne()
  assert.deepEqual(await rows(), [])
  assert.equal(session.sessionId, owner.sessionId)
  assert.deepEqual(sent, [])
})

test("retry reuses one delivery ID, stale claims recover, and token rotation fences a late provider result", async (t) => {
  const { f, key, worker, bind, reply, due, rows, sent, initial } =
    await setup(t)
  await worker.heartbeat()
  const { bindingId } = await bind()
  await reply()
  await due()
  const retry = new ChatPushWorker(
    f.pool,
    f.dependencies,
    key,
    async (data) => {
      sent.push(data)
      return "retry"
    },
  )
  await retry.runOne()
  const item = (await rows())[0]
  assert.equal(item.state, "queued")
  assert.ok(item.due_at.getTime() - item.created_at.getTime() >= 59_000)
  await f.pool.query(
    "UPDATE chat_push_deliveries SET state='sending',lease_id=gen_random_uuid(),lease_until=now()-interval '5 seconds'",
  )
  await worker.runOne()
  assert.equal(sent.length, 2)
  assert.deepEqual(sent[0], sent[1])
  const next = await reply()
  await due()
  let replacement
  const rotate = new ChatPushWorker(f.pool, f.dependencies, key, async () => {
    replacement = await bind(prefs({ expectedBindingId: bindingId }))
    return "revoked"
  })
  await rotate.runOne()
  assert.notEqual(replacement.bindingId, bindingId)
  assert.deepEqual(await rows(), [])
  assert.equal(
    (await f.pool.query("SELECT id FROM chat_push_bindings")).rows[0].id,
    replacement.bindingId,
  )
  assert.ok(next && initial.token)
  await reply()
  await due()
  const invalid = new ChatPushWorker(
    f.pool,
    f.dependencies,
    key,
    async () => "revoked",
  )
  await invalid.runOne()
  assert.equal(
    (await f.pool.query("SELECT 1 FROM chat_push_bindings")).rowCount,
    0,
  )
})

test("switching accounts transfers an installation; export and erasure exclude all notification secrets", async (t) => {
  const {
    f,
    owner,
    other,
    api,
    worker,
    session,
    bind,
    reply,
    rows,
    initial,
    installation,
  } = await setup(t)
  await worker.heartbeat()
  const { bindingId } = await bind()
  await reply()
  const exported = await exportConversations(
    f.pool,
    f.dependencies,
    owner.id,
    "account_data",
  )
  assert.equal(exported.data.notifications.length, 1)
  assert.equal(JSON.stringify(exported).includes(initial.token), false)
  assert.equal(JSON.stringify(exported).includes(bindingId), false)
  assert.equal(JSON.stringify(exported).includes(installation), false)
  await assert.rejects(
    bind(initial, installation, f.sessions.get(other.credential)),
    { code: "PUSH_BINDING_CHANGED" },
  )
  await assert.rejects(
    bind(initial, randomUUID(), f.sessions.get(other.credential)),
    { code: "PUSH_BINDING_CHANGED" },
  )
  f.sessions.delete(owner.credential)
  const next = await bind(
    initial,
    installation,
    f.sessions.get(other.credential),
  )
  assert.notEqual(next.bindingId, bindingId)
  await assert.rejects(bind(initial), { code: "PUSH_BINDING_CHANGED" })
  assert.equal((await api.device(session, installation)).configured, false)
  assert.deepEqual(await rows(), [])
  await reply()
  assert.deepEqual(await rows(), [])
  await eraseConversations(f.pool, f.queueSchema, other.id, randomUUID())
  for (const table of [
    "chat_push_bindings",
    "chat_push_deliveries",
    "chat_push_commands",
  ])
    assert.equal(
      (
        await f.pool.query("SELECT 1 FROM " + table + " WHERE account_id=$1", [
          other.id,
        ])
      ).rowCount,
      0,
    )
})

test("multiple installations have independent quiet hours, retries and binding expiry", async (t) => {
  const { f, owner, key, worker, bind, reply, due, rows, sent } = await setup(t)
  await worker.heartbeat()
  const localTime = (offset) =>
    new Date(Date.now() + offset * 60_000).toISOString().slice(11, 16)
  await bind(
    prefs({
      timeZone: "UTC",
      quietHours: { start: localTime(-10), end: localTime(10) },
    }),
  )
  const second = await bind(prefs(), randomUUID()),
    third = await bind(prefs(), randomUUID())
  await reply()
  assert.equal((await rows()).length, 2)
  await due()
  assert.equal(await worker.runBatch(), 2)
  assert.deepEqual(
    new Set(sent.map((item) => item.bindingId)),
    new Set([second.bindingId, third.bindingId]),
  )
  await reply()
  const retried = []
  const retry = new ChatPushWorker(
    f.pool,
    f.dependencies,
    key,
    async (data) => {
      retried.push(data)
      return "retry"
    },
  )
  for (let attempt = 0; attempt < 4; attempt++) {
    await due()
    assert.equal(await retry.runBatch(), 2)
  }
  assert.equal(new Set(retried.map((data) => data.deliveryId)).size, 2)
  assert.equal(
    (await rows()).filter(
      (row) => row.state === "discarded" && row.attempts === 4,
    ).length,
    2,
  )
  await due()
  assert.equal(await retry.runBatch(), 0)
  await reply()
  await f.pool.query(
    "UPDATE chat_push_bindings SET session_expires_at=clock_timestamp()-interval '10 seconds' WHERE account_id=$1",
    [owner.id],
  )
  await due()
  await worker.runBatch()
  assert.equal(sent.length, 2)
  const previous = process.env.FCM_ENABLED
  try {
    process.env.FCM_ENABLED = "false"
    const stop = await startChatPush(f.pool, f.dependencies)
    await stop()
  } finally {
    if (previous === undefined) delete process.env.FCM_ENABLED
    else process.env.FCM_ENABLED = previous
  }
  assert.deepEqual(await rows(), [])
  assert.equal(
    (await f.pool.query("SELECT 1 FROM chat_push_bindings")).rowCount,
    0,
  )
})

test("the internal active-session check sends only owner and session IDs, refusing stale or ambiguous responses", async (t) => {
  const accountId = randomUUID(),
    sessionId = randomUUID(),
    serviceToken = randomBytes(32).toString("hex")
  const requests = []
  let response = { data: { active: true } },
    status = 200
  const server = createServer(async (req, res) => {
    let body = ""
    for await (const chunk of req) body += chunk
    requests.push({
      url: req.url,
      method: req.method,
      authenticated: req.headers.authorization === "Bearer " + serviceToken,
      cookie: req.headers.cookie,
      origin: req.headers.origin,
      body: JSON.parse(body),
    })
    res
      .writeHead(status, { "Content-Type": "application/json" })
      .end(JSON.stringify(response))
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  t.after(() => server.close())
  const deps = new Dependencies({
    identityOrigin: "http://127.0.0.1:" + server.address().port,
    serviceToken,
  })
  assert.equal(await deps.pushSession(accountId, sessionId), true)
  assert.deepEqual(requests[0], {
    url: "/internal/v1/conversations/push-session",
    method: "POST",
    authenticated: true,
    cookie: undefined,
    origin: undefined,
    body: { accountId, sessionId },
  })
  response = { data: { active: false } }
  assert.equal(await deps.pushSession(accountId, sessionId), false)
  response = { data: { active: "true" } }
  await assert.rejects(deps.pushSession(accountId, sessionId), { status: 503 })
  response = { data: { active: true } }
  status = 503
  await assert.rejects(deps.pushSession(accountId, sessionId), { status: 503 })
})

test("independent APNs and Android delivery, Apple device resolution and revocation", async t => {
  const { f, owner, other, key, worker, sent, bind, reply, due, conversation } = await setup(t)
  const config = { webOrigin: "http://localhost", serviceToken: randomBytes(32).toString("hex"), queueSchema: f.queueSchema }
  const env = { XIJIE_PUSH_TOKEN_KEY:key.toString("hex"), FCM_ENABLED:"true", APNS_ENABLED:"true", APNS_ENVIRONMENT:"sandbox" }
  const prev = Object.fromEntries(Object.keys(env).map(name=>[name,process.env[name]]))
  let app
  try {
    Object.assign(process.env,env)
    app = await NestFactory.create(ConversationsModule.register(config, f.store), {logger:false})
  } finally {
    for (const [name,value] of Object.entries(prev)) {
      if (value===undefined) delete process.env[name]
      else process.env[name]=value
    }
  }
  app.use(conversationHeaders)
  app.useGlobalFilters(new ConversationErrors())
  await app.listen(0,'127.0.0.1')
  t.after(()=>app.close())
  const {apnsTokenKey}=await import('../dist/chat-push.js')
  const apple=[],appleWorker=new ChatPushWorker(f.pool,f.dependencies,apnsTokenKey(env),async d=>{apple.push(d);return 'sent'})
  const base=(await app.getUrl())+'/v1/conversations/push/apns/'
  const target='devices/'+randomUUID(),token=randomBytes(32).toString('hex')
  async function req(path, method='GET', body, headers={}, session=owner, mode='sandbox'){
    const result=await fetch(base+mode+'/'+path, {method,headers:{Cookie:'xijie_dev_session='+session.credential,
      'X-Xijie-Expected-Session':session.sessionId,Origin:config.webOrigin,'Content-Type':'application/json',
      'Idempotency-Key':randomUUID(),...headers},body:body?JSON.stringify(body):undefined})
    return {status:result.status,...await result.json()}
  }
  await worker.heartbeat()
  assert.equal((await req('availability')).data.available,false)
  await appleWorker.heartbeat()
  assert.equal((await req('availability')).data.available,true)
  assert.equal((await req('availability','GET',null,{},owner,'production')).data.available,false)
  assert.equal((await req(target,'PUT',prefs())).status,400)
  assert.equal((await req(target,'PUT',prefs({token}),{},owner,'production')).status,503)
  const device=(await req(target,'PUT',prefs({token}))).data
  assert.equal(device.enabled,true)
  assert.equal(JSON.stringify(device).includes(token),false)
  await bind()
  const message=await reply()
  await due()
  await worker.runBatch()
  assert.equal(sent.length,1)
  assert.notEqual(sent[0].token,token)
  await appleWorker.runBatch()
  assert.equal(apple.length,1)
  assert.equal(apple[0].token,token)
  const {bindingId,deliveryId}=apple[0]
  assert.equal(bindingId,device.bindingId)
  assert.equal((await req('resolve','POST',{bindingId,deliveryId},{},other)).status,404)
  const linked=await req('resolve','POST',{bindingId,deliveryId})
  assert.deepEqual(linked.data,{conversationId:conversation.id,messageId:message,personId:owner.person.id})
  const off=await req(target,'DELETE',undefined,{'If-Match':'"'+bindingId+'"'})
  assert.equal(off.data.configured,false)
  assert.equal((await req('resolve','POST',{bindingId,deliveryId})).status,404)
  await reply();await due()
  assert.equal(await appleWorker.runBatch(),0)
  assert.equal(await worker.runBatch(),1)
})
