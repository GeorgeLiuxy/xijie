import { randomUUID } from "node:crypto"
import type { Pool } from "pg"
import { ConversationError } from "./contracts.js"
import type { ContextProvider } from "./dependencies.js"
import { apnsTokenKey, keyFingerprint, pushTokenKey, unseal } from "./chat-push.js"
import { createFcmSender, type PushSender } from "./fcm.js"
import { createApnsSender, type ApnsSender } from "./apns.js"

type Lease = {
  id: string
  account_id: string
  binding_id: string
  person_id: string
  person_access_version: number
  lease_id: string
  attempts: number
  session_id: string
  account_version: number
  story_version: number
}

async function expire(pool: Pool) {
  await pool.query(
    "DELETE FROM chat_push_deliveries WHERE expires_at<=clock_timestamp()",
  )
  await pool.query(
    "DELETE FROM chat_push_commands WHERE created_at<clock_timestamp()-interval '7 days'",
  )
  await pool.query(
    "DELETE FROM chat_push_bindings WHERE session_expires_at<=clock_timestamp()",
  )
  await pool.query(
    "DELETE FROM chat_push_worker WHERE heartbeat_at<clock_timestamp()-interval '10 minutes'",
  )
}

export class ChatPushWorker {
  private readonly workerId = randomUUID()
  private readonly fingerprint: string
  constructor(
    private readonly pool: Pool,
    private readonly deps: ContextProvider,
    private readonly key: Buffer,
    private readonly send: PushSender,
  ) {
    this.fingerprint = keyFingerprint(key)
  }

  async heartbeat() {
    await this.pool.query(
      `INSERT INTO chat_push_worker(worker_id,key_fingerprint,heartbeat_at) VALUES($1,$2,clock_timestamp())
      ON CONFLICT(worker_id) DO UPDATE SET heartbeat_at=excluded.heartbeat_at`,
      [this.workerId, this.fingerprint],
    )
  }

  async retire() {
    await this.pool.query("DELETE FROM chat_push_worker WHERE worker_id=$1", [this.workerId])
  }

  private async claim(limit: number): Promise<Lease[]> {
    const result = await this.pool.query<Lease>(
      `WITH candidate AS (
      SELECT d.id,b.session_id,b.account_version,b.story_version FROM chat_push_deliveries d
      JOIN chat_push_bindings b ON b.id=d.binding_id AND b.account_id=d.account_id
      WHERE b.key_fingerprint=$1 AND d.expires_at>now() AND d.attempts<4 AND
        ((d.state='queued' AND d.due_at<=now()) OR (d.state='sending' AND d.lease_until<=now()))
      ORDER BY d.due_at,d.id LIMIT $2 FOR UPDATE OF d SKIP LOCKED
    )
    UPDATE chat_push_deliveries d SET state='sending',attempts=d.attempts+1,lease_id=gen_random_uuid(),lease_until=clock_timestamp()+interval '60 seconds'
    FROM candidate c WHERE d.id=c.id RETURNING d.id,d.account_id,d.binding_id,d.person_id,d.person_access_version,
      d.lease_id,d.attempts,c.session_id,c.account_version,c.story_version`,
      [this.fingerprint, limit],
    )
    return result.rows
  }

  private async eligible(lease: Lease) {
    const result = await this.pool.query<{
      id: string
      account_id: string
      installation_id: string
      session_id: string
      token_cipher: Buffer
    }>(
      `
      SELECT b.id,b.account_id,b.installation_id,b.session_id,b.token_cipher FROM chat_push_deliveries d
      JOIN chat_push_bindings b ON b.id=d.binding_id AND b.account_id=d.account_id
      JOIN messages m ON m.account_id=d.account_id AND m.conversation_id=d.conversation_id AND m.id=d.message_id
      JOIN messages parent ON parent.account_id=m.account_id AND parent.conversation_id=m.conversation_id AND parent.id=m.reply_to_message_id
      JOIN generation_jobs j ON j.account_id=m.account_id AND j.id=m.generation_job_id AND j.reply_id=m.id
      WHERE d.id=$1 AND d.lease_id=$2 AND d.state='sending' AND d.lease_until>clock_timestamp()+interval '20 seconds'
        AND d.expires_at>clock_timestamp() AND b.session_expires_at>clock_timestamp()
        AND NOT (d.person_id=ANY(b.muted_people))
        AND NOT chat_push_quiet(clock_timestamp(),b.time_zone,b.quiet_start,b.quiet_end)
        AND j.state='succeeded' AND j.person_id=d.person_id AND m.speaker_person_id=d.person_id
        AND parent.removed_at IS NULL AND parent.author_kind='self' AND m.removed_at IS NULL
        AND m.version=d.message_version AND m.kind='text' AND m.author_kind='persona'
        AND m.source_domain='private_text' AND m.conversation_kind='direct' AND NOT m.reply_seen
        AND NOT EXISTS(SELECT FROM chat_push_deliveries other WHERE other.binding_id=d.binding_id
          AND other.conversation_id=d.conversation_id AND other.created_at>d.created_at)`,
      [lease.id, lease.lease_id],
    )
    return result.rows[0]
  }

  private async deliver(
    lease: Lease,
    signal?: AbortSignal,
  ): Promise<Awaited<ReturnType<PushSender>>> {
    if (!(await this.eligible(lease))) return "failed"
    const person = await this.deps.person(lease.account_id, lease.person_id)
    if (
      person.accountId !== lease.account_id ||
      person.id !== lease.person_id ||
      person.status !== "active" ||
      person.accessVersion !== lease.person_access_version
    )
      return "failed"
    if (!this.deps.pushSession) return "retry"
    if (!(await this.deps.pushSession(lease.account_id, lease.session_id)))
      return "revoked"
    const account = await this.deps.account(lease.account_id)
    if (
      account.accountId !== lease.account_id ||
      account.status !== "active" ||
      account.accessVersion !== lease.account_version ||
      !account.storyStorage.allowed ||
      account.storyStorage.authorizationVersion !== lease.story_version
    )
      return "revoked"
    // RPCs can take seconds. Recheck current visibility, lease, read status,
    // binding, quiet time and mute rules after them, before leaving the service.
    const binding = await this.eligible(lease)
    if (!binding) return "failed"
    if (signal?.aborted) return "retry"
    let token: string
    try {
      token = unseal(this.key, binding)
    } catch {
      return "failed"
    }
    return this.send(
      { token, bindingId: binding.id, deliveryId: lease.id },
      signal,
    )
  }

  private async process(lease: Lease, signal?: AbortSignal) {
    let outcome: Awaited<ReturnType<PushSender>>
    try {
      outcome = await this.deliver(lease, signal)
    } catch (error) {
      outcome =
        error instanceof ConversationError &&
        [401, 403, 404].includes(error.status)
          ? "failed"
          : "retry"
    }
    if (outcome === "revoked") {
      // A delayed UNREGISTERED from an old token cannot remove its replacement.
      await this.pool.query(
        `DELETE FROM chat_push_bindings b USING chat_push_deliveries d
        WHERE b.id=d.binding_id AND b.account_id=d.account_id AND d.id=$1 AND d.lease_id=$2 AND d.lease_until>now()`,
        [lease.id, lease.lease_id],
      )
    } else {
      const state =
        outcome === "sent"
          ? "sent"
          : (outcome === "retry" || outcome === "defer") && lease.attempts < 4
            ? "queued"
            : "discarded"
      const backoff =
        (outcome === "defer" ? 900 : 60 * 2 ** (lease.attempts - 1)) + Math.floor(Math.random() * 16)
      await this.pool.query(
        `UPDATE chat_push_deliveries SET state=$3,lease_id=NULL,lease_until=NULL,
        due_at=CASE WHEN $3='queued' THEN now()+$4*interval '1 second' ELSE due_at END,
        expires_at=CASE WHEN $3='sent' THEN now()+interval '48 hours' ELSE expires_at END
        WHERE id=$1 AND lease_id=$2 AND lease_until>now()`,
        [lease.id, lease.lease_id, state, backoff],
      )
    }
  }

  async runBatch(signal?: AbortSignal, limit: 1 | 4 = 4) {
    if (signal?.aborted) return 0
    const leases = await this.claim(limit)
    const work = await Promise.allSettled(
      leases.map((lease) => this.process(lease, signal)),
    )
    const failure = work.find((result) => result.status === "rejected")
    if (failure) throw failure.reason
    return leases.length
  }

  async runOne(signal?: AbortSignal) {
    return (await this.runBatch(signal, 1)) === 1
  }
}

// The generation worker stays usable without push credentials or during a
// rolling migration. Never create a public API endpoint for a push test.
export async function startChatPush(pool: Pool, deps: ContextProvider) {
  const installed = (
    await pool.query(
      "SELECT to_regclass('chat_push_bindings') IS NOT NULL AS present",
    )
  ).rows[0].present
  if (!installed) return
  const workers: ChatPushWorker[] = []
  const fcmKey = pushTokenKey(), appleKey = apnsTokenKey()
  const disabled = process.env.FCM_ENABLED === "false" && process.env.APNS_ENABLED !== "true"
  let apns: ApnsSender | undefined
  if (fcmKey) {
    try {
      const send = await createFcmSender()
      if (send) workers.push(new ChatPushWorker(pool, deps, fcmKey, send))
    } catch { console.error("FCM disabled: invalid sender configuration.") }
  }
  if (appleKey) {
    try {
      apns = await createApnsSender()
      if (apns) workers.push(new ChatPushWorker(pool, deps, appleKey, apns))
    } catch { console.error("APNs disabled: invalid sender configuration.") }
  }
  const life = new AbortController()
  const active = new Set<Promise<void>>()
  function track(work: Promise<unknown>) {
    const task = work
      .then(() => {})
      .catch(() => {
        console.error("Device notification work was interrupted.")
      })
      .finally(() => active.delete(task))
    active.add(task)
  }
  async function clean() {
    await expire(pool)
    // An explicit opt-out discards unfinished notifications. A crash or a
    // routine worker restart must still allow durable retries. A second worker
    // with the same key may remain live during a rolling restart.
    if (disabled) {
      await pool.query(`DELETE FROM chat_push_deliveries d USING chat_push_bindings b
        WHERE d.binding_id=b.id AND d.state IN ('queued','sending')
        AND NOT EXISTS (SELECT 1 FROM chat_push_worker w WHERE w.key_fingerprint=b.key_fingerprint
          AND w.heartbeat_at>clock_timestamp()-interval '60 seconds')`)
    }
  }
  const cleanup = setInterval(() => track(clean()), 60_000).unref()
  track(clean())
  const timers = workers.flatMap(worker => {
    track(worker.heartbeat())
    const heart = setInterval(() => track(worker.heartbeat()), 20_000).unref()
    let draining = false
    const tick = setInterval(() => {
      if (life.signal.aborted || draining) return
      draining = true
      track(worker.runBatch(life.signal).finally(() => { draining = false }))
    }, 1000).unref()
    return [heart, tick]
  })
  return async () => {
    clearInterval(cleanup)
    for (const timer of timers) clearInterval(timer)
    life.abort()
    await Promise.all(active)
    apns?.close()
    for (const worker of workers) {
      // A failed database connection must not prevent the main worker exiting.
      // Lost heartbeats become stale after 60 seconds independently.
      await worker.retire().catch(() => console.error("Notification heartbeat cleanup failed."))
    }
  }
}
