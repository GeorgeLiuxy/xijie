import { createHash } from 'node:crypto'
import type { Request } from 'express'
import type { Pool, PoolClient } from 'pg'
import { readAudio, TranscriptionProblem } from '../../../runtime/voice-transcription.mjs'
import { ConversationError, invalid, notFound } from './contracts.js'
import type { ContextProvider } from './dependencies.js'

const pageSize = 50
const maxBytes = 1024 * 1024
const forbidden = () => new ConversationError(403, 'STORAGE_PERMISSION_REQUIRED', 'Private conversation storage permission is required.')
const changed = () => new ConversationError(409, 'AUTHORIZATION_CHANGED', 'Access to this conversation changed.')

export type ChatVoiceMessage = { id: string; conversationId: string; durationMs: number; createdAt: string }
type VoiceRow = { id: string; conversation_id: string; duration_ms: number; created_at: Date }
type ExistingVoiceRow = VoiceRow & { content_digest: string; mime_type: string; removed_at: Date | null; recovery_blocked: boolean }
type AudioRow = { audio: Buffer; mime_type: string }
type Database = Pool | PoolClient
type Access = { personId: string; personAccessVersion: number; accountAccessVersion: number; storageVersion: number }

const dto = (row: VoiceRow): ChatVoiceMessage => ({ id: row.id, conversationId: row.conversation_id, durationMs: row.duration_ms, createdAt: row.created_at.toISOString() })
const sameAccess = (a: Access, b: Access) => a.personId === b.personId && a.personAccessVersion === b.personAccessVersion && a.accountAccessVersion === b.accountAccessVersion && a.storageVersion === b.storageVersion

function audioFormat(contentType: string, audio: Buffer) {
  const signature = (start: number, end: number) => audio.toString('latin1', start, end)
  if ((contentType === 'audio/webm' || contentType === 'video/webm') && audio.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) return 'audio/webm'
  if (contentType === 'audio/ogg' && signature(0, 4) === 'OggS') return 'audio/ogg'
  if ((contentType === 'audio/mp4' || contentType === 'video/mp4') && signature(4, 8) === 'ftyp') return 'audio/mp4'
  if ((contentType === 'audio/wav' || contentType === 'audio/x-wav') && signature(0, 4) === 'RIFF' && signature(8, 12) === 'WAVE') return 'audio/wav'
  throw new ConversationError(415, 'UNSUPPORTED_VOICE_AUDIO', 'This voice recording format is unsupported.')
}

export async function readChatVoiceAudio(request: Request) {
  const deadline = setTimeout(() => request.destroy(), 10_000)
  deadline.unref()
  try {
    const { contentType, audio } = await readAudio(request, maxBytes)
    return { mimeType: audioFormat(contentType, audio), audio, digest: createHash('sha256').update(audio).digest('hex') }
  } catch (error) {
    if (error instanceof TranscriptionProblem) {
      if (error.status === 422) throw invalid()
      throw new ConversationError(error.status, error.code, error.message)
    }
    throw error
  } finally {
    clearTimeout(deadline)
    if (!request.readableEnded && request.res && !request.res.headersSent) request.res.setHeader('Connection', 'close')
  }
}

export class ChatVoiceMessages {
  constructor(private readonly pool: Pool, private readonly dependencies: ContextProvider) {}

  async access(accountId: string, conversationId: string, db: Database = this.pool, requireStorage = true): Promise<Access> {
    const target = (await db.query<{ person_id: string }>(`SELECT person_id FROM conversations
      WHERE account_id=$1 AND id=$2 AND kind='direct'
      AND NOT EXISTS(SELECT 1 FROM account_erasure_fences WHERE account_id=$1 AND erased_at IS NOT NULL)`, [accountId, conversationId])).rows[0]
    if (!target) throw notFound()
    const [account, person] = await Promise.all([this.dependencies.account(accountId), this.dependencies.person(accountId, target.person_id)])
    if (account.accountId !== accountId || account.status !== 'active' || person.accountId !== accountId || person.id !== target.person_id || person.status !== 'active') throw notFound()
    if (requireStorage && !account.storyStorage.allowed) throw forbidden()
    return { personId: person.id, personAccessVersion: person.accessVersion, accountAccessVersion: account.accessVersion, storageVersion: account.storyStorage.authorizationVersion }
  }

  private async confirm(before: Access, accountId: string, conversationId: string, db?: Database, requireStorage = true) {
    if (!sameAccess(before, await this.access(accountId, conversationId, db, requireStorage))) throw changed()
  }

  private async transaction<T>(accountId: string, operate: (db: PoolClient) => Promise<T>) {
    const db = await this.pool.connect()
    try {
      await db.query('BEGIN')
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended('xijie:conversations:erasure:' || $1,0))", [accountId])
      const value = await operate(db)
      await db.query('COMMIT')
      return value
    } catch (error) {
      await db.query('ROLLBACK')
      throw error
    } finally {
      db.release()
    }
  }

  async save(accountId: string, conversationId: string, id: string, durationMs: number, content: Awaited<ReturnType<typeof readChatVoiceAudio>>, before: Access) {
    return this.transaction(accountId, async db => {
      await this.confirm(before, accountId, conversationId, db)
      const existing = (await db.query<ExistingVoiceRow>(`SELECT id,conversation_id,created_at,duration_ms,mime_type,content_digest,removed_at,recovery_blocked
        FROM conversation_voice_messages WHERE account_id=$1 AND conversation_id=$2 AND id=$3`, [accountId, conversationId, id])).rows[0]
      if (existing) {
        if (existing.removed_at || existing.recovery_blocked) throw notFound()
        if (existing.content_digest !== content.digest || existing.duration_ms !== durationMs || existing.mime_type !== content.mimeType)
          throw new ConversationError(409, 'IDEMPOTENCY_CONFLICT', 'The message ID has different input.')
        return { message: dto(existing), created: false }
      }
      const inserted = (await db.query<VoiceRow>(`INSERT INTO conversation_voice_messages(account_id,conversation_id,id,duration_ms,mime_type,content_digest,audio)
        VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id,conversation_id,created_at,duration_ms`,
      [accountId, conversationId, id, durationMs, content.mimeType, content.digest, content.audio])).rows[0]
      return { message: dto(inserted), created: true }
    })
  }

  async list(accountId: string, conversationId: string, after: string | undefined) {
    const before = await this.access(accountId, conversationId)
    const boundary = after ? (await this.pool.query<{ sequence: string }>(`SELECT sequence FROM conversation_voice_messages
      WHERE account_id=$1 AND conversation_id=$2 AND id=$3`, [accountId, conversationId, after])).rows[0]?.sequence : undefined
    if (after && !boundary) throw notFound()
    const rows = (await this.pool.query<VoiceRow>(`SELECT id,conversation_id,created_at,duration_ms FROM conversation_voice_messages
      WHERE account_id=$1 AND conversation_id=$2 AND removed_at IS NULL AND NOT recovery_blocked AND ($3::bigint IS NULL OR sequence<$3)
      ORDER BY sequence DESC LIMIT $4`, [accountId, conversationId, boundary ?? null, pageSize + 1])).rows
    await this.confirm(before, accountId, conversationId)
    const page = rows.slice(0, pageSize)
    return { data: page.map(dto), meta: { nextCursor: rows.length > pageSize ? page.at(-1)!.id : null } }
  }

  async read(accountId: string, conversationId: string, id: string, confirmSession: () => Promise<unknown>) {
    const before = await this.access(accountId, conversationId)
    const live = 'account_id=$1 AND conversation_id=$2 AND id=$3 AND removed_at IS NULL AND NOT recovery_blocked'
    const args = [accountId, conversationId, id]
    const row = (await this.pool.query<AudioRow>(`SELECT audio,mime_type FROM conversation_voice_messages WHERE ${live}`, args)).rows[0]
    if (!row) throw notFound()
    await Promise.all([this.confirm(before, accountId, conversationId), confirmSession()])
    if (!(await this.pool.query(`SELECT 1 FROM conversation_voice_messages WHERE ${live}`, args)).rowCount) throw notFound()
    return row
  }

  async remove(accountId: string, conversationId: string, id: string) {
    const before = await this.access(accountId, conversationId, this.pool, false)
    await this.transaction(accountId, async db => {
      await this.confirm(before, accountId, conversationId, db, false)
      const existing = (await db.query<{ removed_at: Date | null }>(`SELECT removed_at FROM conversation_voice_messages
        WHERE account_id=$1 AND conversation_id=$2 AND id=$3`, [accountId, conversationId, id])).rows[0]
      if (!existing) throw notFound()
      if (existing.removed_at) return
      await db.query(`UPDATE conversation_voice_messages SET removed_at=GREATEST(created_at,clock_timestamp()),audio=NULL
        WHERE account_id=$1 AND conversation_id=$2 AND id=$3`, [accountId, conversationId, id])
    })
  }
}
