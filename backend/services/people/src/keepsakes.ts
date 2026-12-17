import { createHash } from 'node:crypto'
import type { Pool } from 'pg'
import { PeopleError, invalid, notFound, uuid } from './contracts.js'

type Snapshot = {
  custom: { id: string; person: string; label: string; monthDay: string }[]
  bookmarks: [string, string][]
}
type Revision = Snapshot & { version: number }
type Row = Revision & { last_request: string | null; request_hash: string | null }

function identifier(value: unknown): string {
  if (typeof value !== 'string' || !uuid.test(value)) throw invalid()
  return value.toLowerCase()
}

export function snapshotInput(value: unknown): Snapshot {
  if (!value || typeof value !== 'object' || Object.keys(value).sort().join('|') !== 'bookmarks|custom') throw invalid()
  const { custom, bookmarks } = value as Snapshot
  if (!Array.isArray(custom) || !Array.isArray(bookmarks) || custom.length > 256 || bookmarks.length > 1024) throw invalid()
  const days = custom.map(day => {
    if (!day || Object.keys(day).sort().join('|') !== 'id|label|monthDay|person') throw invalid()
    const { label, monthDay } = day
    if (typeof label !== 'string' || !label.trim() || label.length > 32 || /[\x00-\x1f\x7f]/.test(label) ||
      typeof monthDay !== 'string' || !/^\d{2}-\d{2}$/.test(monthDay)) throw invalid()
    const [m,d] = monthDay.split('-').map(Number)
    const date = new Date(Date.UTC(2000, m - 1, d))
    if (date.getUTCMonth() + 1 !== m || date.getUTCDate() !== d) throw invalid()
    return { id: identifier(day.id), person: identifier(day.person), label, monthDay }
  })
  const pairs = bookmarks.map((pair): [string, string] => {
    if (!Array.isArray(pair) || pair.length !== 2) throw invalid()
    return [identifier(pair[0]), identifier(pair[1])]
  })
  if (new Set(days.map(d => d.id)).size !== days.length ||
    new Set(pairs.map(p => p.join('.'))).size !== pairs.length) throw invalid()
  return { custom: days, bookmarks: pairs }
}

export async function readSnapshot(pool: Pool, account: string): Promise<Revision> {
  const result = await pool.query<Revision>('SELECT version,custom,bookmarks FROM person_keepsakes WHERE account_id=$1', [account])
  return result.rows[0] ?? { version: 1, custom: [], bookmarks: [] }
}

export async function writeSnapshot(pool: Pool, account: string, key: string, expected: number, next: Snapshot) {
  const hash = createHash('sha256').update(JSON.stringify([expected, next])).digest('hex')
  const db = await pool.connect()
  try {
    await db.query('BEGIN')
    // The existing person update and account deletion triggers acquire this same lock.
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('xijie:people:erasure:' || $1,0))", [account])
    const previous = (await db.query<Row>('SELECT * FROM person_keepsakes WHERE account_id=$1 FOR UPDATE', [account])).rows[0]
    if (previous?.last_request === key) {
      if (hash !== previous.request_hash) throw new PeopleError(409, 'IDEMPOTENCY_CONFLICT', 'The request key was already used.')
      await db.query('COMMIT')
      return { version: previous.version, custom: previous.custom, bookmarks: previous.bookmarks }
    }
    if ((previous?.version ?? 1) !== expected) throw new PeopleError(409, 'VERSION_CONFLICT', 'Refresh the saved copy before continuing.')
    // References never grant access to a memory. Only the memory service may resolve them.
    const people = new Set([...next.custom.map(d => d.person), ...next.bookmarks.map(pair => pair[0])])
    if (people.size) {
      const found = await db.query("SELECT id FROM persons WHERE account_id=$1 AND status='active' AND id=ANY($2::uuid[])", [account, [...people]])
      if (found.rowCount !== people.size) throw notFound()
    }
    const version = expected + 1
    await db.query(`INSERT INTO person_keepsakes(account_id,version,custom,bookmarks,last_request,request_hash)
      VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(account_id) DO UPDATE SET version=excluded.version,
      custom=excluded.custom,bookmarks=excluded.bookmarks,last_request=excluded.last_request,request_hash=excluded.request_hash`,
      [account, version, JSON.stringify(next.custom), JSON.stringify(next.bookmarks), key, hash])
    await db.query('COMMIT')
    return { version, ...next }
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  } finally { db.release() }
}
