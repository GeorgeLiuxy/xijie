import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { configuredTextModel, modelAccountIds, modelApiKey } from '../../../runtime/model-execution.mjs'
import type { AccountContext } from './dependencies.js'
import type { EncounterStore } from './encounter-store.js'

const routes = {
  gather_reply: 'gatherReplyModelAvailable',
  photo_reply: 'photoReplyModelAvailable',
  story_branch: 'storyBranchModelAvailable',
} as const
type Reply = keyof typeof routes
type Purpose = Reply | 'encounters'
const replies = Object.keys(routes) as Reply[]
const recent = "heartbeat_at > clock_timestamp() - interval '150 seconds' AND heartbeat_at <= clock_timestamp()"

// A managed text process never registers any of these general-purpose readers.
function configuredReplies(): Reply[] {
  if (process.env.ELYNEAR_TEXT_POLICY_FILE !== undefined || process.env.MODEL_EXECUTION_ENABLED !== 'true' ||
      (process.env.NODE_ENV === 'production' && process.env.MODEL_PRODUCTION_APPROVED !== 'true') ||
      !modelAccountIds().length || !process.env.MODEL_BASE_URL || !modelApiKey()) return []
  const endpoint = new URL(process.env.MODEL_BASE_URL)
  if (endpoint.protocol !== 'https:' || endpoint.hostname !== 'api.openai.com' || endpoint.port ||
      endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
      endpoint.pathname.replace(/\/$/, '') !== '/v1') return []
  return replies.filter(purpose => !!configuredTextModel(purpose))
}

export async function restrictToLiveWorkers(pool: Pool, schema: string, account: AccountContext) {
  if (!replies.some(purpose => account[routes[purpose]] === true)) return account
  const { rows } = await pool.query<{purpose: Reply}>(
    "SELECT DISTINCT purpose FROM conversation_worker_presence WHERE queue_schema=$1 AND purpose<>'encounters' AND " + recent, [schema])
  const result = { ...account }
  for (const purpose of replies) {
    if (!rows.some(row => row.purpose === purpose)) result[routes[purpose]] = false
  }
  return result
}

export async function schedulingAvailable(db: Pool | PoolClient) {
  // Encounters use the plans table directly. They are independent of pg-boss.
  const result = await db.query("SELECT 1 FROM conversation_worker_presence WHERE purpose='encounters' AND " + recent + ' LIMIT 1')
  return result.rowCount === 1
}

export function workerPresence(pool: Pool, schema: string) {
  const id = randomUUID()
  return {
    async beat(purposes: Purpose[]) {
      if (!purposes.length) return
      await pool.query(`INSERT INTO conversation_worker_presence(worker_id,queue_schema,purpose)
        SELECT $1,$2,unnest($3::text[])
        ON CONFLICT (worker_id,purpose) DO UPDATE SET heartbeat_at=EXCLUDED.heartbeat_at`, [id,schema,purposes])
      await pool.query("DELETE FROM conversation_worker_presence WHERE heartbeat_at < clock_timestamp() - interval '10 minutes'")
    },
    async retire() { await pool.query('DELETE FROM conversation_worker_presence WHERE worker_id=$1', [id]) },
  }
}

// Runs only after all subscriptions are ready. Encounter freshness comes from
// completed cycles, independently of the timer that checks reply subscriptions.
export function startGeneralWorkerHealth(pool: Pool, schema: string, encounters: Pick<EncounterStore, 'runCycle'>,
    intervals = { first: 1000, next: 60000, busy: 1000 }) {
  const presence = workerPresence(pool, schema)
  const subscribed = configuredReplies()
  let stopped = false, timer: NodeJS.Timeout | undefined
  let walking: Promise<void> | undefined, writing: Promise<void> | undefined
  const pulse = () => {
    if (stopped || writing || !subscribed.length) return
    writing = presence.beat(subscribed)
      .catch(() => console.error('Reply worker heartbeat failed.'))
      .finally(() => { writing = undefined })
  }
  const schedule = (delay: number) => {
    timer = setTimeout(() => {
      if (stopped) return
      let next = intervals.next
      walking = encounters.runCycle().then(async result => {
        if (result.full) next = intervals.busy
        if (!stopped) await presence.beat(['encounters'])
      }).catch(() => console.error('World encounter scheduling was interrupted.')).finally(() => {
        walking = undefined
        if (!stopped) schedule(next)
      })
    }, delay).unref()
  }
  pulse()
  const heartbeat = setInterval(pulse, 30000).unref()
  schedule(intervals.first)
  return async () => {
    stopped = true
    clearTimeout(timer)
    clearInterval(heartbeat)
    await Promise.all([walking, writing])
    await presence.retire().catch(() => console.error('Worker presence cleanup failed.'))
  }
}
