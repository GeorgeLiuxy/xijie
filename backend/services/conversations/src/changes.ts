import { createHash } from 'node:crypto'
import type { Response } from 'express'
import type { Pool, PoolClient } from 'pg'
import { ConversationError, unauthorized } from './contracts.js'
import type { ContextProvider } from './dependencies.js'

const heartbeatMs = 20_000
const unavailable = () => new ConversationError(503, 'CHANGES_UNAVAILABLE', 'Conversation updates are temporarily unavailable.')
const sources = [
  'messages', 'story_messages', 'conversation_voice_messages', 'generation_jobs', 'photo_reply_jobs',
  'gather_reply_jobs', 'gather_reply_slots', 'story_jobs', 'letters', 'letter_replies',
  'letter_read_cursors', 'letter_reply_jobs', 'call_sessions',
]
// Do not claim that the stream is live during a rolling deployment without
// the matching migration, or after a pooled connection has lost its LISTEN.
const health = `SELECT 'xijie_chat_' || md5(current_schema()) AS channel,
  EXISTS(SELECT FROM pg_listening_channels() AS listening(name)
         WHERE name = 'xijie_chat_' || md5(current_schema())) AS listening
  FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname=current_schema() AND c.relname=ANY($1::text[]) AND t.tgname='conversation_change'
    AND t.tgenabled IN ('O','A') HAVING count(*) = cardinality($1::text[])`

type Change = 'messages' | 'reset' | 'jobs' | 'letters' | 'calls' | 'ping'
type Subscriber = { queue: (event: Change) => void; close: () => void }
type Authority = { key: string; expires: number; revision: string; letters: boolean }
function write(response: Response, type: Change | 'ready' | 'revoked') {
  // A slow reader can catch up via normal reads on reconnect. Never keep a
  // backlog of user activity or let a clogged socket hold resources forever.
  if (response.destroyed || response.writableEnded) return false
  if (response.write('data: ' + JSON.stringify({ type }) + '\n\n')) return true
  response.destroy()
  return false
}

export class ConversationChanges {
  private readonly subscriptions = new Map<string, Set<Subscriber>>()
  private client?: PoolClient
  private connecting?: Promise<void>
  private timer?: NodeJS.Timeout
  private stopped = false

  constructor(private readonly pool: Pool, private readonly dependencies: ContextProvider) {}

  private async authorize(cookie: string, expected: string): Promise<Authority> {
    const session = await this.dependencies.session(cookie, expected)
    const expires = Date.parse(session.expiresAt)
    if (session.sessionId !== expected || !Number.isFinite(expires) || expires <= Date.now()) throw unauthorized()
    if (!session.storyStorage.allowed) throw new ConversationError(403, 'STORAGE_PERMISSION_REQUIRED', 'Conversation access is required.')
    const account = await this.dependencies.account(session.accountId)
    if (account.accountId !== session.accountId || account.status !== 'active' || !account.storyStorage.allowed ||
        account.storyStorage.authorizationVersion !== session.storyStorage.authorizationVersion || expires <= Date.now()) throw unauthorized()
    const grants = [account.storyStorage, account.aiTextProcessing, account.directTextProcessing,
      account.productionModelExecution, account.letterStorage, account.letterReplies, account.giftStorage,
      account.giftReturns, account.chatPhotoStorage, account.chatImageReplies, account.gatherReplies,
      account.storyBranches, account.voiceCalls, account.worldActionProcessing, account.offlineLife]
    return {
      key: createHash('sha256').update(account.accountId).digest('hex'), expires,
      revision: JSON.stringify([account.accessVersion, ...grants.map(grant => grant && [grant.allowed, grant.authorizationVersion])]),
      letters: account.letterStorage?.allowed === true,
    }
  }

  // One session-affine connection per service instance, not one per phone.
  private async listen() {
    const db = await this.pool.connect()
    const lost = () => this.disconnect(db)
    db.on('error', lost)
    db.on('end', lost)
    try {
      const channel = (await db.query(health, [sources])).rows[0]?.channel
      if (typeof channel !== 'string' || !/^xijie_chat_[0-9a-f]{32}$/.test(channel)) throw unavailable()
      await db.query('LISTEN ' + channel)
      if (this.stopped || !(await db.query(health, [sources])).rows[0]?.listening) throw unavailable()
      db.on('notification', notice => {
        if (db !== this.client || notice.channel !== channel) return
        const match = /^([a-f0-9]{64}):(messages|reset|jobs|letters|calls)$/.exec(notice.payload ?? '')
        if (!match) return
        for (const subscriber of this.subscriptions.get(match[1]) ?? []) subscriber.queue(match[2] as Change)
      })
      this.client = db
      this.timer = setInterval(() => void this.heartbeat(db), heartbeatMs)
      this.timer.unref()
    } catch (error) {
      db.release(true)
      throw error
    }
  }

  private async heartbeat(db: PoolClient) {
    const timeout = setTimeout(() => this.disconnect(db), 8_000)
    try {
      const row = (await db.query(health, [sources])).rows[0]
      if (this.client !== db) return
      if (!row?.listening) return this.disconnect(db)
      for (const group of this.subscriptions.values()) for (const subscriber of group) subscriber.queue('ping')
    } catch {
      this.disconnect(db)
    } finally {
      clearTimeout(timeout)
    }
  }

  private disconnect(db: PoolClient) {
    if (this.client !== db) return
    this.client = undefined
    clearInterval(this.timer)
    // Destroy the physical connection instead of returning LISTEN state to
    // the shared query pool. The next subscriber must establish a new lease.
    db.release(true)
    for (const group of this.subscriptions.values()) for (const subscriber of group) subscriber.close()
  }

  async open(cookie: string, expected: string, response: Response) {
    const initial = await this.authorize(cookie, expected)
    if (this.stopped || response.destroyed) throw unavailable()
    if (!this.client) {
      this.connecting ??= this.listen().finally(() => { this.connecting = undefined })
      try { await this.connecting } catch { throw unavailable() }
    }
    const db = this.client
    if (!db) throw unavailable()
    if (this.stopped || response.destroyed || initial.expires <= Date.now()) {
      if (!this.subscriptions.size) this.disconnect(db)
      throw initial.expires <= Date.now() ? unauthorized() : unavailable()
    }

    const group = this.subscriptions.get(initial.key) ?? new Set<Subscriber>()
    const pending = new Set<Change>()
    let closed = false, checking = false
    let timer: NodeJS.Timeout | undefined
    let expiry: NodeJS.Timeout | undefined
    const close = () => {
      if (closed) return
      closed = true
      clearTimeout(timer)
      clearTimeout(expiry)
      group.delete(subscriber)
      if (!group.size) this.subscriptions.delete(initial.key)
      if (!this.subscriptions.size) this.disconnect(db)
      if (!response.destroyed && !response.writableEnded) response.end()
    }
    const revoke = () => {
      if (!closed) write(response, 'revoked')
      close()
    }
    const schedule = () => {
      if (!closed && !checking && !timer && pending.size) timer = setTimeout(flush, 20)
    }
    const flush = async () => {
      timer = undefined
      checking = true
      const batch = [...pending]
      pending.clear()
      try {
        const current = await this.authorize(cookie, expected)
        if (closed) return
        if (current.key !== initial.key || current.revision !== initial.revision) return revoke()
        for (const event of batch) {
          if (event === 'letters' && !current.letters) continue
          if (event === 'messages' && batch.includes('reset')) continue
          if (!write(response, event)) return close()
        }
      } catch (error) {
        if (error instanceof ConversationError && [401,403,404].includes(error.status)) revoke()
        else close()
      } finally {
        checking = false
        schedule()
      }
    }
    const subscriber: Subscriber = {
      close,
      queue(event) {
        pending.add(event)
        schedule()
      },
    }
    group.add(subscriber)
    this.subscriptions.set(initial.key, group)
    response.once('close', close)
    response.once('error', close)
    const left = initial.expires - Date.now()
    if (left <= 2_147_483_647) expiry = setTimeout(revoke, left)
    response.status(200).set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'private, no-store, no-transform',
      'X-Accel-Buffering': 'no',
      'X-Content-Type-Options': 'nosniff',
    })
    if (!write(response, 'ready')) close()
  }

  onModuleDestroy() {
    this.stopped = true
    if (this.client) this.disconnect(this.client)
    return this.connecting?.catch(() => {})
  }
}
