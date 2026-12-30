import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  randomUUID,
} from "node:crypto"
import type { Pool } from "pg"
import { ConversationError, invalid, notFound, uuid } from "./contracts.js"
import type { ContextProvider, SessionContext } from "./dependencies.js"

const conflict = () =>
  new ConversationError(
    409,
    "PUSH_BINDING_CHANGED",
    "This notification preference has changed.",
  )
const unavailable = () =>
  new ConversationError(
    503,
    "CHAT_PUSH_UNAVAILABLE",
    "Device notifications are temporarily unavailable.",
  )
const inactive = () =>
  new ConversationError(
    403,
    "STORAGE_PERMISSION_REQUIRED",
    "Current conversation access is required.",
  )
const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/
function record(
  value: unknown,
  allowed: string[],
): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).every((k) => allowed.includes(k))
  )
}
export function pushTokenKey(env = process.env) {
  const raw = env.XIJIE_PUSH_TOKEN_KEY
  return env.FCM_ENABLED === "true" && raw && /^[0-9a-f]{64}$/iu.test(raw)
    ? Buffer.from(raw, "hex")
    : undefined
}
// Keep the existing FCM bindings intact. A worker may only claim rows
// sealed for its own provider and APNs environment.
export function apnsTokenKey(env = process.env) {
  const raw = env.XIJIE_PUSH_TOKEN_KEY
  const mode = env.APNS_ENVIRONMENT
  if (env.APNS_ENABLED !== 'true' || !raw || !/^[0-9a-f]{64}$/iu.test(raw) ||
      (mode !== 'sandbox' && mode !== 'production')) return
  return createHmac('sha256', Buffer.from(raw, 'hex'))
    .update('chat-push:apns:v1:' + mode).digest()
}

export function keyFingerprint(key: Buffer) {
  return createHmac("sha256", key).update("chat-push:worker:v1").digest("hex")
}
type Owner = {
  id: string
  account_id: string
  session_id: string
  installation_id: string
}
type Binding = Owner & {
  token_hash: string
  story_version: number
  account_version: number
  time_zone: string
  quiet_start: string | null
  quiet_end: string | null
  muted_people: string[]
}
type Prefs = {
  token: string
  timeZone: string
  start: string | null
  end: string | null
  muted: string[]
  expected?: string
}
type Mutation =
  | { kind: "bind"; prefs: Prefs }
  | { kind: "remove"; expected: string }

function aad(binding: Owner) {
  return Buffer.from(
    JSON.stringify([
      "chat-push:v1",
      binding.id,
      binding.account_id,
      binding.session_id,
      binding.installation_id,
    ]),
  )
}

function seal(key: Buffer, binding: Owner, token: string) {
  const iv = randomBytes(12),
    cipher = createCipheriv("aes-256-gcm", key, iv)
  cipher.setAAD(aad(binding))
  return Buffer.concat([
    iv,
    cipher.update(token, "ascii"),
    cipher.final(),
    cipher.getAuthTag(),
  ])
}

export function unseal(key: Buffer, binding: Owner & { token_cipher: Buffer }) {
  const bytes = binding.token_cipher,
    cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12))
  cipher.setAAD(aad(binding))
  cipher.setAuthTag(bytes.subarray(-16))
  return Buffer.concat([
    cipher.update(bytes.subarray(12, -16)),
    cipher.final(),
  ]).toString("ascii")
}

export function pushInput(value: unknown): Prefs {
  if (
    !record(value, [
      "token",
      "timeZone",
      "quietHours",
      "mutedPersonIds",
      "expectedBindingId",
    ])
  )
    throw invalid()
  const {
    token,
    timeZone,
    quietHours: quiet,
    mutedPersonIds: ids,
    expectedBindingId: expected,
  } = value
  if (
    typeof token !== "string" ||
    !/^[\x21-\x7e]{1,4096}$/.test(token) ||
    typeof timeZone !== "string" ||
    timeZone.length > 80 ||
    !/^[A-Za-z0-9_+/-]+$/.test(timeZone) ||
    !Array.isArray(ids) ||
    ids.length > 1000 ||
    !ids.every((id) => typeof id === "string" && uuid.test(id)) ||
    (expected !== undefined &&
      (typeof expected !== "string" || !uuid.test(expected)))
  )
    throw invalid()
  let start: string | null = null,
    end: string | null = null
  if (quiet !== null) {
    if (
      !record(quiet, ["start", "end"]) ||
      typeof quiet.start !== "string" ||
      typeof quiet.end !== "string" ||
      !clock.test(quiet.start) ||
      !clock.test(quiet.end) ||
      quiet.start === quiet.end
    )
      throw invalid()
    start = quiet.start
    end = quiet.end
  }
  return {
    token,
    timeZone,
    start,
    end,
    muted: [...new Set<string>(ids.map((id) => id.toLowerCase()))].sort(),
    expected: expected?.toLowerCase(),
  }
}

function preferences(row: Binding | undefined, available: boolean) {
  if (!row) return { configured: false, available }
  return {
    configured: true,
    available,
    bindingId: row.id,
    enabled: true,
    timeZone: row.time_zone,
    quietHours:
      row.quiet_start && row.quiet_end
        ? { start: row.quiet_start.slice(0, 5), end: row.quiet_end.slice(0, 5) }
        : null,
    mutedPersonIds: row.muted_people,
  }
}

const columns =
  "id,account_id,session_id,installation_id,token_hash,story_version,account_version,time_zone,quiet_start,quiet_end,muted_people"

export class ChatPush {
  constructor(
    private readonly pool: Pool,
    private readonly deps: ContextProvider,
    private readonly key?: Buffer,
  ) {}

  private async installed() {
    return (
      (
        await this.pool.query(
          "SELECT to_regclass('chat_push_bindings') IS NOT NULL AS present",
        )
      ).rows[0].present === true
    )
  }
  async available() {
    if (!this.key || !(await this.installed())) return false
    return (
      (
        await this.pool.query(
          "SELECT 1 FROM chat_push_worker WHERE key_fingerprint=$1 AND heartbeat_at>clock_timestamp()-interval '60 seconds' LIMIT 1",
          [keyFingerprint(this.key)],
        )
      ).rowCount === 1
    )
  }

  private async authority(session: SessionContext) {
    const account = await this.deps.account(session.accountId)
    if (
      account.accountId !== session.accountId ||
      account.status !== "active" ||
      !account.storyStorage.allowed ||
      !session.storyStorage.allowed ||
      account.storyStorage.authorizationVersion !==
        session.storyStorage.authorizationVersion
    )
      throw inactive()
    return account
  }

  async device(session: SessionContext, installation: string) {
    if (!(await this.installed())) return preferences(undefined, false)
    const available = await this.available()
    if (!session.storyStorage.allowed) return preferences(undefined, available)
    const account = await this.authority(session)
    const row = (
      await this.pool.query<Binding>(
        `SELECT ${columns} FROM chat_push_bindings
      WHERE installation_id=$1 AND account_id=$2 AND session_id=$3 AND session_expires_at>clock_timestamp()
        AND account_version=$4 AND story_version=$5`,
        [
          installation,
          session.accountId,
          session.sessionId,
          account.accessVersion,
          account.storyStorage.authorizationVersion,
        ],
      )
    ).rows[0]
    return preferences(row, available)
  }

  async change(
    session: SessionContext,
    installation: string,
    command: string,
    action: Mutation,
  ) {
    const prefs = action.kind === "bind" ? action.prefs : undefined
    const expected =
      action.kind === "remove" ? action.expected : action.prefs.expected
    const available = await this.available()
    if (prefs && (!available || !this.key)) throw unavailable()
    if (!prefs && !(await this.installed()))
      return preferences(undefined, false)
    const { accountId, sessionId } = session
    const account = prefs ? await this.authority(session) : undefined
    const tokenHash =
      prefs &&
      createHmac("sha256", this.key!)
        .update("token:" + prefs.token)
        .digest("hex")
    // A delayed registration from a previous login must never take a device
    // back from a new active session. Check foreign owners outside the SQL
    // transaction and accept only these exact, retired binding IDs inside it.
    const retired = new Set<string>()
    if (tokenHash) {
      const others = (
        await this.pool.query<Owner & { expired: boolean }>(
          `SELECT id,account_id,session_id,
        session_expires_at<=now() AS expired FROM chat_push_bindings
        WHERE (installation_id=$1 OR token_hash=$2) AND (account_id<>$3 OR session_id<>$4)`,
          [installation, tokenHash, accountId, sessionId],
        )
      ).rows
      for (const binding of others) {
        if (
          binding.expired ||
          (await this.deps.pushSession?.(
            binding.account_id,
            binding.session_id,
          )) === false
        )
          retired.add(binding.id)
        else throw conflict()
      }
    }
    const digest = createHmac("sha256", command)
      .update(
        JSON.stringify([
          installation,
          action.kind,
          expected,
          tokenHash,
          prefs?.timeZone,
          prefs?.start,
          prefs?.end,
          prefs?.muted,
        ]),
      )
      .digest("hex")
    const db = await this.pool.connect()
    try {
      await db.query("BEGIN")
      // Match the order of account erasure and reply commits before touching
      // any device row. Holding a device while waiting for the fence can deadlock.
      await db.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('xijie:conversations:erasure:' || $1,0))",
        [accountId],
      )
      // Serialise transfers across accounts, token rotations and command retries.
      for (const name of [installation, command, tokenHash]
        .filter((k): k is string => !!k)
        .sort())
        await db.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1,6437028))",
          [name],
        )
      const receipt = (
        await db.query(
          "SELECT digest,binding_id FROM chat_push_commands WHERE account_id=$1 AND session_id=$2 AND command_id=$3",
          [accountId, sessionId, command],
        )
      ).rows[0]
      const affected = (
        await db.query<Binding>(
          `SELECT ${columns} FROM chat_push_bindings
        WHERE installation_id=$1 OR token_hash=$2 ORDER BY id FOR UPDATE`,
          [installation, tokenHash ?? null],
        )
      ).rows
      const prior = affected.find(
        (binding) => binding.installation_id === installation,
      )
      const owned =
        prior?.account_id === accountId && prior.session_id === sessionId
      if (receipt) {
        if (receipt.digest !== digest)
          throw new ConversationError(
            409,
            "IDEMPOTENCY_CONFLICT",
            "This command was used with different preferences.",
          )
        if ((owned ? prior.id : null) !== receipt.binding_id) throw conflict()
        await db.query("COMMIT")
        return preferences(owned ? prior : undefined, available)
      }
      let row: Binding | undefined
      if (!prefs) {
        if (owned && prior.id !== expected) throw conflict()
        if (owned)
          await db.query(
            "DELETE FROM chat_push_bindings WHERE id=$1 AND account_id=$2",
            [prior.id, accountId],
          )
      } else {
        if (expected && (!owned || prior.id !== expected)) throw conflict()
        if (
          affected.some(
            (binding) =>
              !retired.has(binding.id) &&
              (binding.account_id !== accountId ||
                binding.session_id !== sessionId),
          )
        )
          throw conflict()
        if (owned && !expected && prior.token_hash !== tokenHash)
          throw conflict()
        if (
          !(
            await db.query("SELECT 1 FROM pg_timezone_names WHERE name=$1", [
              prefs.timeZone,
            ])
          ).rowCount
        )
          throw invalid()
        const reuse =
          owned &&
          prior.token_hash === tokenHash &&
          prior.story_version === account!.storyStorage.authorizationVersion &&
          prior.account_version === account!.accessVersion
        if (
          expected &&
          owned &&
          (prior.account_version !== account!.accessVersion ||
            prior.story_version !== account!.storyStorage.authorizationVersion)
        )
          throw conflict()
        if (!reuse) {
          await db.query(
            "DELETE FROM chat_push_bindings WHERE id=ANY($1::uuid[])",
            [affected.map((binding) => binding.id)],
          )
          const id = randomUUID()
          const token = seal(
            this.key!,
            {
              id,
              account_id: accountId,
              session_id: sessionId,
              installation_id: installation,
            },
            prefs.token,
          )
          row = (
            await db.query<Binding>(
              `INSERT INTO chat_push_bindings(
            id,account_id,installation_id,session_id,session_expires_at,account_version,story_version,
            token_hash,token_cipher,time_zone,quiet_start,quiet_end,muted_people,key_fingerprint)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING ${columns}`,
              [
                id,
                accountId,
                installation,
                sessionId,
                session.expiresAt,
                account!.accessVersion,
                account!.storyStorage.authorizationVersion,
                tokenHash,
                token,
                prefs.timeZone,
                prefs.start,
                prefs.end,
                prefs.muted,
                keyFingerprint(this.key!),
              ],
            )
          ).rows[0]
        } else {
          row = (
            await db.query<Binding>(
              `UPDATE chat_push_bindings SET time_zone=$2,quiet_start=$3,quiet_end=$4,
            muted_people=$5,updated_at=clock_timestamp(),session_expires_at=$6 WHERE id=$1 RETURNING ${columns}`,
              [
                prior.id,
                prefs.timeZone,
                prefs.start,
                prefs.end,
                prefs.muted,
                session.expiresAt,
              ],
            )
          ).rows[0]
          await db.query(
            `DELETE FROM chat_push_deliveries WHERE binding_id=$1 AND state IN ('queued','sending')
            AND (person_id=ANY($2::uuid[]) OR chat_push_quiet(clock_timestamp(),$3,$4,$5))`,
            [prior.id, prefs.muted, prefs.timeZone, prefs.start, prefs.end],
          )
        }
      }
      await db.query(
        "INSERT INTO chat_push_commands(account_id,session_id,command_id,digest,binding_id) VALUES($1,$2,$3,$4,$5)",
        [accountId, sessionId, command, digest, row?.id ?? null],
      )
      await db.query("COMMIT")
      return preferences(row, available)
    } catch (error) {
      await db.query("ROLLBACK")
      throw error
    } finally {
      db.release()
    }
  }

  async resolve(session: SessionContext, input: unknown) {
    if (
      !record(input, ["bindingId", "deliveryId"]) ||
      typeof input.bindingId !== "string" ||
      !uuid.test(input.bindingId) ||
      typeof input.deliveryId !== "string" ||
      !uuid.test(input.deliveryId)
    )
      throw invalid()
    if (!(await this.installed()) || !session.storyStorage.allowed)
      throw notFound()
    const lookup = async () =>
      (
        await this.pool.query<{
          person_id: string
          conversation_id: string
          message_id: string
          account_version: number
          story_version: number
          person_access_version: number
        }>(
          `SELECT d.person_id,d.conversation_id,d.message_id,d.person_access_version,b.account_version,b.story_version
      FROM chat_push_deliveries d JOIN chat_push_bindings b ON b.account_id=d.account_id AND b.id=d.binding_id
      JOIN messages m ON m.account_id=d.account_id AND m.id=d.message_id AND m.conversation_id=d.conversation_id
      WHERE d.id=$1 AND b.id=$2 AND b.account_id=$3 AND b.session_id=$4 AND d.state IN('sending','sent')
        AND b.session_expires_at>clock_timestamp() AND d.expires_at>clock_timestamp() AND m.removed_at IS NULL
        AND m.version=d.message_version AND m.source_domain='private_text' AND m.speaker_person_id=d.person_id`,
          [
            input.deliveryId,
            input.bindingId,
            session.accountId,
            session.sessionId,
          ],
        )
      ).rows[0]
    const row = await lookup()
    if (!row) throw notFound()
    const person = await this.deps.person(session.accountId, row.person_id)
    const account = await this.authority(session)
    if (
      person.accountId !== session.accountId ||
      person.id !== row.person_id ||
      person.status !== "active" ||
      row.account_version !== account.accessVersion ||
      row.story_version !== account.storyStorage.authorizationVersion ||
      row.person_access_version !== person.accessVersion ||
      !(await lookup())
    )
      throw notFound()
    return {
      conversationId: row.conversation_id,
      personId: row.person_id,
      messageId: row.message_id,
    }
  }
}
