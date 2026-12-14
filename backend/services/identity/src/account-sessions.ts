import type { PoolClient } from 'pg'
import { PasswordError } from './password-provider.js'
import { IdentityStore, StoreError } from './store.js'

type DeviceRow = {
  id: string
  platform: 'web' | 'ios' | 'android' | 'unknown'
  created_at: Date
  expires_at: Date
}
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i
const unauthenticated = () => new StoreError('UNAUTHENTICATED')
const missing = () => new PasswordError(404, 'NOT_FOUND')

// Reuse the same freshness boundary as export and erasure. A normal sign-in
// timestamp (even a recent one) is not a substitute for an explicit recheck.
async function recent(db: PoolClient, id: string): Promise<boolean> {
  const result = await db.query(
    `SELECT 1 FROM app_sessions WHERE id=$1 AND status='active' AND expires_at>clock_timestamp()
       AND reauthenticated_at BETWEEN clock_timestamp()-interval '10 minutes'
                                 AND clock_timestamp()+interval '30 seconds'`, [id],
  )
  return result.rowCount === 1
}

export class AccountSessions {
  constructor(private readonly store: IdentityStore) {}

  async list(hash: string, expected: string | undefined) {
    if (!expected) throw unauthenticated()
    return this.store.withLockedSession(hash, expected, async (db, session) => {
      // Platform is the login client's declared class, never proof of device ownership.
      const rows = await db.query<DeviceRow>(
        `SELECT s.id, COALESCE(t.login_platform,'unknown') AS platform, s.created_at, s.expires_at
         FROM app_sessions s
         JOIN auth_attempts t ON t.id=s.auth_attempt_id
         JOIN auth_identities i ON i.id=s.auth_identity_id AND i.account_id=s.account_id
         JOIN accounts a ON a.id=s.account_id
         WHERE s.account_id=$1 AND s.status='active' AND s.expires_at>clock_timestamp()
           AND a.status='active' AND s.account_access_version=a.access_version AND i.status='active'
         ORDER BY (s.id=$2) DESC, s.created_at DESC, s.id`,
        [session.accountId, session.id],
      )
      if (rows.rows[0]?.id !== session.id) throw unauthenticated()
      return {
        devices: rows.rows.map(row => ({
          id: row.id, platform: row.platform, createdAt: row.created_at.toISOString(),
          expiresAt: row.expires_at.toISOString(), current: row.id === session.id,
        })),
        canRevoke: await recent(db, session.id),
      }
    })
  }

  async revoke(hash: string, expected: string | undefined, sessionId: string) {
    if (!expected) throw unauthenticated()
    if (!uuid.test(sessionId) || sessionId.toLowerCase() === expected.toLowerCase()) {
      throw new PasswordError(400, 'INVALID_ARGUMENT')
    }
    const db = await this.store.pool.connect()
    let discard = false
    try {
      await db.query('BEGIN')
      const caller = await this.store.current(hash, db)
      if (!caller || caller.id !== expected) throw unauthenticated()
      // Lock both browser slots in deterministic order *before* the account.
      // Taking the target slot after withLockedSession would deadlock with a
      // concurrent switch or reciprocal remote logout.
      await db.query(
        `SELECT id FROM app_session_slots WHERE id IN (
           SELECT slot_id FROM app_sessions WHERE account_id=$1 AND id IN ($2,$3) AND status='active'
         ) ORDER BY id FOR UPDATE`, [caller.accountId, caller.id, sessionId],
      )
      await db.query('SELECT id FROM accounts WHERE id=$1 FOR UPDATE', [caller.accountId])
      const current = await this.store.current(hash, db)
      if (!current || current.id !== caller.id || current.accountId !== caller.accountId) throw unauthenticated()
      if (!await recent(db, current.id)) throw new PasswordError(403, 'REAUTHENTICATION_REQUIRED')
      const target = (await db.query<{slot_id:string; status:string}>(
        `SELECT s.slot_id,s.status FROM app_sessions s
         JOIN auth_identities i ON i.id=s.auth_identity_id AND i.account_id=s.account_id
         JOIN accounts a ON a.id=s.account_id
         WHERE s.id=$1 AND s.account_id=$2 AND s.id<>$3 AND s.expires_at>clock_timestamp()
           AND s.status IN ('active','revoked') AND s.account_access_version=a.access_version
           AND i.status='active' FOR UPDATE OF s`, [sessionId, current.accountId, current.id],
      )).rows[0]
      if (!target) throw missing()
      // A retry after a successful revocation must never log out the next user
      // of the same device, nor interrupt their in-flight sign-in.
      if (target.status === 'active') {
        await db.query(
          "UPDATE app_sessions SET status='revoked',revoked_at=clock_timestamp(),reauthenticated_at=NULL WHERE id=$1",
          [sessionId],
        )
        await db.query('UPDATE app_session_slots SET generation=generation+1,updated_at=clock_timestamp() WHERE id=$1', [target.slot_id])
        await db.query(
          `UPDATE auth_attempts SET state=CASE WHEN expires_at<=clock_timestamp() THEN 'expired' ELSE 'cancelled' END,
             finished_at=clock_timestamp(),nonce=NULL,pkce_verifier=NULL,authorization_url=NULL,
             exchange_claim_id=NULL,exchange_lease_until=NULL
           WHERE slot_id=$1 AND state='pending'`, [target.slot_id],
        )
      }
      await db.query('COMMIT')
      return {status:'revoked' as const}
    } catch (error) {
      try { await db.query('ROLLBACK') } catch { discard = true }
      throw error
    } finally { db.release(discard) }
  }
}
