import type { Pool } from 'pg'
import type { AccountContext, PersonContext } from './dependencies.js'
import { interactionPreference, pendingUpdate } from '../../../runtime/companion-cues.mjs'
import { chatEvidenceMatcher } from './search.js'
import { MemoryError } from './contracts.js'

type Kind = 'cherished' | 'automatic'
type Scope = {account: AccountContext, person: PersonContext}
type Hit = {id: string, version: number, similarity: number}
type Ref = Pick<Hit, 'id' | 'version'>
type Job = {kind: Kind, accountId: string, personId: string, grant: string,
  authorize: () => Promise<Scope>, valid: (refs: Ref[]) => Promise<Ref[]>}
export const embeddingModel = 'multilingual-e5-small-q8-761b726d-v1'
const encoder = 'http://127.0.0.1:53149/embed'
const source = {
  cherished: {table: 'memories', filter: "e.removed_at IS NULL AND e.origin <> 'shared_contribution'",
    text: "e.title || E'\\n' || left(e.body,1200)"},
  automatic: {table: 'automatic_memory_entries', filter: "e.state='active'",
    text: "coalesce(e.corrected_topic,e.topic) || E'\\n' || coalesce(e.corrected_body,e.body)"},
}

function grantKey(kind: Kind, accountId: string, personId: string, {account, person}: Scope) {
  const ai = account.aiTextProcessing
  if (account.status !== 'active' || person.status !== 'active' || account.accountId !== accountId ||
      person.accountId !== accountId || person.id !== personId || !account.storyStorage.allowed || !ai?.allowed ||
      (kind === 'automatic' && ai.automaticMemoryAllowed !== true)) return
  const versions = [account.accessVersion, person.accessVersion, account.storyStorage.authorizationVersion, ai.authorizationVersion]
  if (versions.every(n => Number.isSafeInteger(n) && n > 0)) return versions.join('/')
}

async function encode(kind: 'query' | 'passage', texts: string[]) {
  const response = await fetch(encoder, {method:'POST', redirect:'error', headers:{'content-type':'application/json'},
    body:JSON.stringify({kind,texts}), signal:AbortSignal.timeout(kind === 'query' ? 650 : 12000)})
  if (!response.ok) throw new Error('Encoder unavailable')
  const {model, vectors} = await response.json() as {model: unknown, vectors: unknown}
  if (model !== embeddingModel || !Array.isArray(vectors) || vectors.length !== texts.length ||
    !vectors.every(v => Array.isArray(v) && v.length === 384 && v.every(Number.isFinite) &&
      Math.abs(Math.hypot(...v)-1) < 0.002)) throw new Error('Invalid local embedding')
  return vectors.map(v => JSON.stringify(v))
}

// The queue keeps only scope, not messages. A cold first read returns lexical
// results. Re-read current sources on dispatch and again before committing.
export class SemanticRecall {
  private readonly pending = new Map<string, {job: Job, done: Promise<void>, finish: () => void}>()
  private processing?: Promise<void>
  private stopped = false
  private retryAt = 0
  constructor(private readonly pool: Pool) {}
  async ready() {
    await this.pool.query('SELECT embedding OPERATOR(public.<=>) embedding FROM memory_semantic_index LIMIT 0')
  }
  async idle() { await this.processing }
  async stop() { this.stopped = true; await this.idle() }
  private pause() {
    if (Date.now() >= this.retryAt) console.warn('Memory semantic search paused. Lexical retrieval remains available.')
    this.retryAt = Date.now() + 30000
  }
  private schedule(job: Job) {
    const key = [job.kind,job.accountId,job.personId].join('/')
    if (this.stopped) return
    const queued = this.pending.get(key)
    if (queued) return queued.job.grant === job.grant ? queued.done : undefined
    if (this.pending.size >= 32) return
    let finish!: () => void
    const done = new Promise<void>(resolve => { finish = resolve })
    this.pending.set(key,{job,done,finish})
    this.processing ??= new Promise<void>(resolve => setImmediate(resolve))
      .then(async () => {
        for (const [id, current] of this.pending) {
          if (this.stopped || Date.now() < this.retryAt) break
          try { await this.backfill(current.job) }
          catch { /* Revocation or source loss drops only this person's work. */ }
          finally { this.pending.delete(id); current.finish() }
        }
      }).finally(() => {
        for (const pending of this.pending.values()) pending.finish()
        this.pending.clear()
        this.processing=undefined
      })
    return done
  }

  async search(kind: Kind, accountId: string, personId: string, query: string,
    scope: Scope, authorize: Job['authorize'], valid: Job['valid']): Promise<Hit[]> {
    const grant = grantKey(kind,accountId,personId,scope)
    if (!grant || this.stopped || Date.now() < this.retryAt || !query.trim() || [...query].length > 4000) return []
    const {table,filter} = source[kind]
    let candidates: Hit[] = []
    try {
      const args = [accountId,personId,kind,grant,embeddingModel]
      const where = 'v.account_id=$1 AND v.person_id=$2 AND v.kind=$3 AND v.grant_key=$4 AND v.model=$5'
      const warm = await this.pool.query('SELECT 1 FROM memory_semantic_index v WHERE '+where+' LIMIT 1',args)
      const refreshed = this.schedule({kind,accountId,personId,grant,authorize,valid})
      if (!warm.rowCount) return []
      // An edit evicts the old vector synchronously. Give this person's small
      // incremental refresh a head start alongside query encoding. Never wait
      // for the entire queue or block a reply on a stalled encoder.
      const budget = Date.now() + 220
      const [vector] = await encode('query',[query])
      const remaining = budget - Date.now()
      if (refreshed && remaining > 0) {
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          await Promise.race([refreshed, new Promise<void>(resolve => { timer = setTimeout(resolve,remaining) })])
        } finally { clearTimeout(timer) }
      }
      // Exact cosine distance inside the indexed person partition. Approximate
      // global top-k followed by tenant filtering can miss a small person's rows.
      const hits = await this.pool.query<Hit>(`SELECT e.id,e.version,
        1-(v.embedding OPERATOR(public.<=>) $6::public.vector) AS similarity
        FROM memory_semantic_index v JOIN ${table} e
          ON e.account_id=v.account_id AND e.person_id=v.person_id AND e.id=v.source_id AND e.version=v.source_version
        WHERE ${where} AND ${filter} ORDER BY similarity DESC,e.id LIMIT 24`,[...args,vector])
      candidates = hits.rows
    } catch { this.pause() }
    if (grantKey(kind,accountId,personId,await authorize()) !== grant)
      throw new MemoryError(409,'SOURCE_CHANGED','The private memory authority changed.')
    return candidates
  }

  private async backfill(job: Job) {
    const {accountId,personId,kind,grant,authorize,valid} = job
    const current = async () => {
      if (this.stopped) return
      const scope = await authorize()
      if (grantKey(kind,accountId,personId,scope) === grant) return scope
    }
    const {table,filter,text} = source[kind]
    const args = [accountId,personId,kind,grant,embeddingModel]
    // Keyset pagination advances past invalidated automatic sources as well.
    let after: string | null = null
    while (!this.stopped) {
      const scope = await current()
      if (!scope) return
      const {account,person}=scope
      const extra = kind==='automatic' ? [account.accessVersion,person.accessVersion,
        account.storyStorage.authorizationVersion,account.aiTextProcessing.authorizationVersion,person.version] : []
      const eligible = kind==='automatic' ? `AND e.account_access_version=$7 AND e.person_access_version=$8
        AND e.authorization_version=$9 AND e.ai_authorization_version=$10
        AND (e.source_kind='message' OR (e.source_id=$2 AND e.source_version=$11))
        AND EXISTS (SELECT FROM automatic_memory_sources s WHERE s.id=e.source_record_id
          AND s.state='active' AND s.source_version=e.source_version)` : ''
      const page: {rows:Ref[]} = await this.pool.query<Ref>(`SELECT e.id,e.version FROM ${table} e
        WHERE e.account_id=$1 AND e.person_id=$2 AND ${filter} ${eligible} AND ($6::uuid IS NULL OR e.id>$6)
          AND NOT EXISTS (SELECT FROM memory_semantic_index v WHERE v.account_id=$1 AND v.person_id=$2
            AND v.kind=$3 AND v.source_id=e.id AND v.source_version=e.version AND v.grant_key=$4 AND v.model=$5)
        ORDER BY e.id LIMIT 16`,[...args,after,...extra])
      if (!page.rows.length) return
      after = page.rows.at(-1)!.id
      const refs = await valid(page.rows)
      if (!refs.length) continue
      const documents = await this.pool.query<Ref & {body:string}>(`SELECT e.id,e.version,${text} AS body
        FROM ${table} e JOIN jsonb_to_recordset($3::jsonb) r(id uuid, version integer)
          ON r.id=e.id AND r.version=e.version WHERE e.account_id=$1 AND e.person_id=$2 AND ${filter}`,
        [accountId,personId,JSON.stringify(refs)])
      if (!documents.rows.length || !await current()) return
      let vectors: string[]
      try { vectors = await encode('passage',documents.rows.map(d => d.body)) }
      catch { this.pause(); return }
      const stillValid = await valid(refs)
      if (!await current()) return
      const rows = documents.rows.flatMap(({id,version},i) =>
        stillValid.some(r => r.id===id && r.version===version) ? [{id,version,embedding:vectors[i]}] : [])
      if (rows.length) await this.pool.query(`WITH locked AS MATERIALIZED (
        SELECT e.id,e.version,r.embedding FROM ${table} e JOIN jsonb_to_recordset($6::jsonb)
          r(id uuid,version integer,embedding text) ON r.id=e.id AND r.version=e.version
        WHERE e.account_id=$1 AND e.person_id=$2 AND ${filter} ORDER BY e.id FOR SHARE OF e)
        INSERT INTO memory_semantic_index(account_id,person_id,kind,source_id,source_version,grant_key,model,embedding)
        SELECT $1,$2,$3,id,version,$4,$5,embedding::public.vector FROM locked
        ON CONFLICT(account_id,person_id,kind,source_id) DO UPDATE SET source_version=excluded.source_version,
          grant_key=excluded.grant_key,model=excluded.model,embedding=excluded.embedding`,[...args,JSON.stringify(rows)])
      if (page.rows.length < 16) return
    }
  }
}

// Vector rank proposes candidates, never facts. Explicit matches keep priority.
// Use only the newest clear interaction preference, and never expose raw scores.
export function selectContext<T extends Ref>(rows: T[], hits: Hit[], limit: number,
  lexical: (row:T)=>number, body:(row:T)=>string, fallback: number, query: string) {
  const visible = new Map(rows.map(row=>[row.id,row.version]))
  const usable = hits.filter(h=>visible.get(h.id)===h.version && Number.isFinite(h.similarity))
  const rank = new Map(usable.map((hit,i) => [hit.id,{...hit,i}]))
  // E5 has a high baseline even for unrelated inputs. A weak tie or a
  // greeting is not permission to pull a sensitive memory into a new topic.
  const baseline = usable[Math.floor(usable.length/2)]?.similarity ?? 0
  const floor = usable.length >= 3 ? Math.max(0.76,baseline+0.012) : 0.88
  const greeting = /^(?:你好|您好|嗨|早安|早上好|下午好|晚上好|在吗|在不在|hello|hi|hey|good (?:morning|evening))[\s。！!?,，？~～]*$/iu.test(query.trim())
  const scored = rows.map(row => {
    const hit = rank.get(row.id)
    const semantic = hit && hit.i<3 && hit.similarity>=floor ? 1/(1+hit.i) : 0
    return {row, score:greeting?0:lexical(row)+semantic}
  })
  const matches = scored.filter(s=>s.score>0).sort((a,b)=>b.score-a.score)
  const selected = (query.trim() ? matches.slice(0,limit) : scored.slice(0,fallback)).map(s=>s.row)
  if (query.trim() && limit>=3) {
    const preference = rows.find(row=>interactionPreference(body(row)))
    const relevant = chatEvidenceMatcher(query)
    const open = greeting ? undefined : rows.find(row=>pendingUpdate(body(row)) && relevant(body(row))>0)
    const reserved = [preference,open].filter((r):r is T => !!r)
    for (const item of reserved) if (!selected.includes(item)) {
      if (selected.length===limit) {
        const replace=selected.findLastIndex(r=>!reserved.includes(r))
        if (replace===-1) break
        selected.splice(replace,1)
      }
      selected.push(item)
    }
  }
  return selected.slice(0,limit)
}
