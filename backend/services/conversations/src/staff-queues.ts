import type {Pool} from 'pg'
import {textPurposeAllowed, type TextPolicy} from '../../../runtime/managed-text.mjs'
import {apnsTokenKey, keyFingerprint, pushTokenKey} from './chat-push.js'

const jobs = {
  text_reply:'generation_jobs', letter_reply:'letter_reply_jobs', offline_life:'offline_life_runs',
  gather_reply:'gather_reply_slots', photo_reply:'photo_reply_jobs', story_branch:'story_jobs',
} as const
type Purpose = keyof typeof jobs | 'encounters' | 'chat_push'
type Managed = 'text_reply'|'letter_reply'|'offline_life'
type ProcessState = {
  policy:TextPolicy|null
  completed:number
  revision?:string
  subscribed:Record<Managed,boolean>
  interrupted:Partial<Record<Managed,boolean>>
}
type RecordRow = {
  purpose:Purpose
  seen:Date|null
  at:Date
  waiting:number
  scheduled:number
  running:number|null
  expired:number|null
  retried:number|null
  oldest:Date|null
  next:Date|null
  failed:number|null
  blocked:number|null
  lastSuccess:Date|null
  plansDue:number|null
}

// Fixed identifiers only. No inbound request values become SQL. Aggregate in
// the worker's DB session so the console needs no read grant for conversations.
function counts(due:string, active:string|null, attempts?:string) {
  return `
    count(*) FILTER (WHERE state='queued' AND ${due}<=statement_timestamp())::int waiting,
    count(*) FILTER (WHERE state='queued' AND ${due}>statement_timestamp())::int scheduled,
    ${active ? `count(*) FILTER (WHERE state='${active}')::int` : 'NULL::int'} running,
    ${active ? `count(*) FILTER (WHERE state='${active}' AND lease_until<=statement_timestamp())::int` : 'NULL::int'} expired,
    ${attempts ? `count(*) FILTER (WHERE state='queued' AND ${attempts}>0)::int` : 'NULL::int'} retried,
    min(${due}) FILTER (WHERE state='queued' AND ${due}<=statement_timestamp()) oldest,
    min(${due}) FILTER (WHERE state='queued' AND ${due}>statement_timestamp()) AS next`
}

const query = `WITH queues AS (
  ${Object.entries(jobs).map(([purpose,table])=>`
  SELECT '${purpose}'::text purpose,
    ${counts(purpose==='text_reply'?'updated_at':'next_attempt_at','running','attempt_count')},
    count(*) FILTER (WHERE state='failed')::int failed,
    count(*) FILTER (WHERE state='blocked')::int blocked,
    max(updated_at) FILTER (WHERE state='succeeded') "lastSuccess"
    FROM ${table}
    WHERE state IN ('queued','running') OR updated_at BETWEEN statement_timestamp()-interval '24 hours' AND statement_timestamp()`).join('\n  UNION ALL')}
  UNION ALL
  SELECT 'encounters', ${counts('next_at',null)}, NULL, NULL, NULL
    FROM (SELECT next_at, 'queued'::text state FROM encounter_plans WHERE enabled) AS plans
  UNION ALL
  SELECT 'chat_push', ${counts('due_at','sending','attempts')}, NULL, NULL, NULL
    FROM chat_push_deliveries WHERE state IN ('queued','sending') AND expires_at>statement_timestamp()
), workers AS (
  SELECT purpose,max(heartbeat_at) seen FROM conversation_worker_presence
    WHERE (queue_schema=$1 OR purpose='encounters') AND heartbeat_at<=statement_timestamp() GROUP BY purpose
  UNION ALL
  SELECT 'chat_push',CASE WHEN count(*)=count(last_seen) THEN min(last_seen) END
  FROM (SELECT fingerprint, max(heartbeat_at) AS last_seen
    FROM unnest($2::text[]) AS expected(fingerprint)
    LEFT JOIN chat_push_worker ON key_fingerprint=fingerprint AND heartbeat_at<=statement_timestamp()
    GROUP BY fingerprint) AS active
)
SELECT queues.*,seen,statement_timestamp() AS at,
  CASE WHEN purpose='offline_life' THEN
    (SELECT count(*)::int FROM offline_life_plans WHERE enabled AND next_run_at<=statement_timestamp())
  END AS "plansDue"
  FROM queues LEFT JOIN workers USING(purpose) ORDER BY purpose`

export async function queueSnapshot(pool:Pick<Pool,'query'>, schema:string, current:()=>ProcessState) {
  const keys=[pushTokenKey(),apnsTokenKey()].flatMap(key=>key ? [keyFingerprint(key)] : [])
  const {rows}=await pool.query<RecordRow>(query,[schema,keys])
  const state=current()
  const at=rows[0].at
  const now=Date.now()
  return {at, rows:rows.map(({at:_,seen,purpose,...metrics})=>{
    let signal:string
    if (purpose==='text_reply' || purpose==='letter_reply' || purpose==='offline_life') {
      const fresh=state.completed>0 && state.completed<=now && now-state.completed<20000
      seen=state.completed>0 ? new Date(state.completed) : null
      if (!fresh) signal=seen?'stale':'unseen'
      else if (state.policy?.revision!==state.revision) signal='changing'
      else if (!textPurposeAllowed(state.policy,purpose)) signal='inactive'
      else if (!state.subscribed[purpose]) signal='changing'
      else signal=state.interrupted[purpose]?'interrupted':'recent'
    } else if (purpose==='chat_push' && process.env.FCM_ENABLED==='false' && process.env.APNS_ENABLED!=='true') signal='inactive'
    else if (!seen) signal='unseen'
    else signal=at.getTime()-seen.getTime()<(purpose==='chat_push'?60000:150000)?'recent':'stale'
    return {purpose,signal,seen,...metrics}
  })}
}

// Share only simultaneous reads. Never serve the previous answer after failure.
export function withQueueRead(command:(input:unknown)=>Promise<unknown>, snapshot:()=>Promise<unknown>) {
  let pending:Promise<unknown>|undefined
  return async (input:unknown) => {
    if (!input || typeof input!=='object' || !('action' in input) || input.action!=='queues') return command(input)
    if (!Object.hasOwn(input,'action') || Object.keys(input).length!==1 || Array.isArray(input)) return {error:'invalid'}
    pending ??= snapshot().catch(()=>({error:'unavailable'})).finally(()=>{pending=undefined})
    return pending
  }
}
