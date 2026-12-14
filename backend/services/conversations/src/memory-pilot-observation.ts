import {Pool, type PoolClient} from 'pg'
import {rename,writeFile,rm} from 'node:fs/promises'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {readMemoryPolicy, type MemoryPolicy} from '../../../runtime/memory-policy.mjs'
import {eligibleModelAccounts} from '../../../runtime/model-execution.mjs'

// A reference records what the model received. It cannot establish whether
// the generated wording was helpful. Human feedback is assessed separately.
async function countAccounts(db:PoolClient, accounts:string[], activatedAt:number, cutoff:number) {
  const {rows} = await db.query(`
    WITH pilot_jobs AS MATERIALIZED (
      SELECT account_id, conversation_id, created_at, memory_context_refs
      FROM generation_jobs
      WHERE account_id=ANY($1::uuid[]) AND created_at BETWEEN $2 AND $3
        AND state='succeeded' AND NOT direct_chat_only AND conversation_kind='direct'
    ), returns AS (
      SELECT account_id, min(created_at) AS first_chat, max(created_at)-min(created_at) AS span
      FROM pilot_jobs GROUP BY account_id
    ), recall AS (
      SELECT j.account_id, max(least(j.created_at - m.created_at, j.created_at - r.first_chat)) AS age
      FROM pilot_jobs j
      JOIN returns r ON r.account_id=j.account_id AND j.created_at>=r.first_chat + interval '24 hours'
      CROSS JOIN LATERAL jsonb_array_elements(j.memory_context_refs) ref
      JOIN messages m ON m.account_id=j.account_id AND m.conversation_id=j.conversation_id
        AND m.id=CASE WHEN (ref->>'sourceId') ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$'
          THEN (ref->>'sourceId')::uuid END
        AND m.version::text=ref->>'sourceVersion' AND jsonb_typeof(ref->'sourceVersion')='number'
        AND m.created_at >= $2 AND m.removed_at IS NULL AND m.author_kind='self'
      WHERE ref->>'kind'='automatic' AND ref->>'sourceKind'='message'
      GROUP BY j.account_id
    )
    SELECT count(*)::int AS participants,
      count(*) FILTER (WHERE span>=interval '24 hours')::int AS "returnedDay",
      count(*) FILTER (WHERE span>=interval '168 hours')::int AS "returnedWeek",
      count(*) FILTER (WHERE span>=interval '24 hours' AND age>=interval '24 hours')::int AS "recalledDay",
      count(*) FILTER (WHERE span>=interval '168 hours' AND age>=interval '168 hours')::int AS "recalledWeek"
    FROM returns LEFT JOIN recall USING(account_id)
  `,[accounts,new Date(activatedAt),new Date(cutoff)])
  return rows[0] as Record<'participants'|'returnedDay'|'returnedWeek'|'recalledDay'|'recalledWeek',number>
}

export async function observe(db:PoolClient, policy:MemoryPolicy,
  getPage=(after?:string)=>eligibleModelAccounts('memories','automatic_memory',after),
  isCurrent=()=>readMemoryPolicy()?.revision === policy.revision) {
  const generatedAt=Date.now()
  const report={revision:policy.revision,generatedAt,participants:0,returnedDay:0,returnedWeek:0,recalledDay:0,recalledWeek:0}
  if (policy.scopeMode !== 'all_authorized') {
    return {...report,...await countAccounts(db,policy.accounts,policy.activatedAt,generatedAt)}
  }
  let after:string|undefined
  do {
    if (!isCurrent()) throw new Error('Observation scope changed')
    const {items,nextCursor}=await getPage(after)
    const last=items.at(-1)
    if (nextCursor && ((after && nextCursor<=after) || (last && nextCursor<last))) {
      throw new Error('Invalid observation cursor')
    }
    if (items.length) {
      const counts=await countAccounts(db,items,policy.activatedAt,generatedAt)
      for (const key of Object.keys(counts) as (keyof typeof counts)[]) report[key]+=counts[key]
    }
    after=nextCursor??undefined
  } while (after)
  if (!isCurrent()) throw new Error('Observation scope changed')
  return report
}

async function run() {
  const output=process.env.ELYNEAR_MEMORY_OBSERVATION_FILE
  if (!output || resolve(output)!==output) throw new Error('Missing observation path')
  const policy=readMemoryPolicy()
  if (!policy) { await rm(output,{force:true}); return }
  const pool=new Pool({connectionString:process.env.DATABASE_URL,connectionTimeoutMillis:3000,statement_timeout:8000})
  try {
    const db=await pool.connect()
    let report
    try {report=await observe(db,policy)} finally {db.release()}
    if(readMemoryPolicy()?.revision!==policy.revision) return
    await writeFile(output+'.new',JSON.stringify(report),{mode:0o640})
    await rename(output+'.new',output)
  } finally {await pool.end()}
}
if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href)
  run().catch(()=>{console.error('Memory pilot observation unavailable');process.exitCode=1})
