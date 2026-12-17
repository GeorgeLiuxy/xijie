import type { Pool, PoolClient } from 'pg'
import type { JobRow } from './store.js'
import type { Message } from './contracts.js'
import {ConversationError} from './contracts.js'
import { needsCurrentSelfHarmSupport } from './conversation-safety.js'

// An old assistant answer can quote a user turn other than its direct parent.
// After erasure keep the visible transcript unchanged, but do not reintroduce
// potentially derived text on later turns, including via an in-flight reply.
// Both callers bind the account and conversation as $1 and $2. Compute one
// erasure watermark per read rather than scanning the thread for each reply.
export const privateReplyCurrent = `(m.author_kind='self' OR m.created_at > COALESCE((
  SELECT max(erased.removed_at) FROM messages erased
  WHERE erased.account_id=$1 AND erased.conversation_id=$2 AND erased.removed_at IS NOT NULL
    AND erased.author_kind='self' AND erased.kind='text' AND erased.source_domain='private_text'
),'-infinity'::timestamptz))`

// World-action transactions have their own versioned event checks. For
// ordinary text, exclude earlier answers that may quote a since-erased turn.
export async function currentExpandedInputs(db: Pool, job: JobRow, inputs: Pick<Message,'id'|'version'>[]) {
  const {rows}=await db.query<{id:string;version:number}>(`SELECT m.id,m.version FROM messages m
    WHERE m.account_id=$1 AND m.conversation_id=$2 AND m.id=ANY($3::uuid[]) AND m.removed_at IS NULL
      AND EXISTS (SELECT 1 FROM generation_jobs WHERE id=$4 AND state IN ('running','succeeded') AND attempt_id=$5)
      AND ${privateReplyCurrent}`,[job.account_id,job.conversation_id,inputs.map(item=>item.id),job.id,job.attempt_id])
  const versions=new Map(rows.map(row=>[row.id,row.version]))
  return inputs.every(item=>versions.get(item.id)===item.version)
}

export async function currentPrivateInputs(db: Pool | PoolClient, job: JobRow, inputs: Pick<Message,'id'|'version'>[]) {
  const result = await db.query<{id: string; version: number}>(
    `SELECT m.id,m.version FROM messages m JOIN generation_jobs j
        ON j.account_id=m.account_id AND j.conversation_id=m.conversation_id AND j.id=m.generation_job_id
     WHERE m.account_id=$1 AND m.conversation_id=$2 AND m.id=ANY($3::uuid[])
       AND j.person_id=$4 AND j.direct_chat_only AND j.ai_authorization_version=$5 AND j.authorization_version=$6
       AND m.removed_at IS NULL AND m.kind='text' AND m.source_domain='private_text' AND m.photo_reply_job_id IS NULL
       AND (m.author_kind='self' OR j.person_version=$7)
       AND EXISTS (SELECT 1 FROM generation_jobs WHERE id=$8 AND state IN ('running','succeeded') AND attempt_id=$9)
       AND ${privateReplyCurrent}`,
    [job.account_id,job.conversation_id,inputs.map(item => item.id),job.person_id,job.ai_authorization_version,job.authorization_version,job.person_version,job.id,job.attempt_id],
  )
  const versions = new Map(result.rows.map(row => [row.id,row.version]))
  return versions.size === inputs.length && inputs.every(item => versions.get(item.id) === item.version)
}

// Limit degraded replies to user-authored originals already in the authorized
// recent window. Never search further back to replace missing memory.
export async function recentUserOriginals(db: Pool, job: JobRow, messages: readonly Message[]) {
  const originals=messages.filter(message=>message.author.kind==='self')
  const result=await db.query<{id:string;version:number;removed_at:Date|null}>(`
    SELECT m.id,m.version,m.removed_at FROM messages m JOIN generation_jobs j
      ON j.account_id=m.account_id AND j.conversation_id=m.conversation_id AND j.source_message_id=m.id AND j.id=m.generation_job_id
    WHERE m.account_id=$1 AND m.conversation_id=$2 AND m.id=ANY($3::uuid[]) AND j.person_id=$4
      AND j.authorization_version=$5 AND j.ai_authorization_version=$6 AND NOT j.direct_chat_only
      AND j.account_access_version=$7 AND j.person_access_version=$8 AND j.world_action_authorization_version IS NULL
      AND m.source_domain='private_text' AND m.conversation_kind='direct' AND m.kind='text' AND m.author_kind='self'
      AND m.photo_reply_job_id IS NULL`,[job.account_id,job.conversation_id,originals.map(item=>item.id),job.person_id,
    job.authorization_version,job.ai_authorization_version,job.account_access_version,job.person_access_version])
  const rows=new Map(result.rows.map(row=>[row.id,row]))
  const selected=originals.filter(item=>rows.has(item.id))
  if (!selected.some(item=>item.id===job.source_message_id) ||
      selected.some(item=>rows.get(item.id)!.removed_at!==null || rows.get(item.id)!.version!==item.version)) {
    throw new ConversationError(409,'CONTEXT_REVOKED','A recent user message was removed or changed.')
  }
  return selected
}

// On-demand quotations, never extracted facts. No second model call or copied archive.
type Quote = Pick<Message, 'id' | 'version' | 'sequence' | 'text'>
type QuoteTurn = Quote & {parts?: Quote[]}
const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' })
const common = new Set((
  '我们 你们 他们 自己 我家 我们家 我的 你的 那只 这只 一只 那个 这个 一个 那次 这次 之前 上次 以前 后来 现在 最近 ' +
  '今天 昨天 明天 刚才 早上 晚上 时候 一起 终于 已经 还是 正在 一直 可以 可能 真的 什么 为什么 怎样 怎么 哪里 哪个 多少 ' +
  '记得 记住 记忆 忘记 说过 提过 说的 告诉 知道 名字 叫做 事情 结果 消息 觉得 有点 心情 开心 难过 想念 喜欢 聊聊 你好 晚安 谢谢 ' +
  'the and but are was were for that this those these from with you your our she they them how who when why what where which ' +
  'have had has did does about remember recall called name named tell said told last time today yesterday tomorrow now still again ' +
  'please just really feel felt sad happy hello thanks something anything news'
).split(' '))
const recall = /记得|还记|那只|那次|之前|上回|上次|后来|提过|说过|叫什么|有结果了|还叫|\b(?:recall|remember|last time|mentioned|told you|used to|what was|what did)\b/iu
const leaveAlone = /别再?提|不想(?:再)?(?:说|聊|提|回忆)|不要(?:再)?(?:提|说|聊|记)|忘(?:了它|掉|了吧)|\b(?:forget|don['’]t (?:mention|bring up)|do not (?:mention|bring up))\b/iu
// Only an explicit request in the user's own voice can suppress optional
// quotations. Do not treat "I forgot", reported speech or reminders as one.
const stopRecall = /(?:^|[，,。.!！?？;；\n])\s*(?:请?你?(?:以后|先)?(?:别|不要|不用)再?(?:提(?!前|高|供|醒|交|议)|聊|说起|记住)|我不想再?(?:聊|提|说起|回忆)|请?忘掉|(?:please )?(?:(?:don['’]t|do not) (?:mention|bring up|talk about)|forget about|stop (?:bringing up|talking about))\b)/iu
// An earlier question asking for the same missing information isn't evidence.
const recallQuestion = /^(?:你?还?记得|(?:do you |can you )?(?:still )?(?:remember|recall)\b)[^。.!！?？\n]*(?:[吗么][。.]?|[?？])$/iu
const correction = /^(?:(?:不对|其实|等等|抱歉|对了|后来)[，,。 ]*)?(?:更正|说错|我说错|记错|我记错|改口|改名|名字改|现在改叫|最后定了叫|应该是|不是.{1,24}而是|actually\b|correction\b|i meant\b|we renamed\b|i renamed\b|now (?:it's|called)\b)/iu

export function conversationTopics(value: string) {
  const terms = new Set<string>()
  for (const {segment, isWordLike} of segmenter.segment(value.normalize('NFKC').toLowerCase())) {
    if (!isWordLike || common.has(segment) || !/\p{L}/u.test(segment)) continue
    if (segment.length < (/\p{Script=Han}/u.test(segment) ? 2 : 3)) continue
    terms.add(segment)
    if (terms.size === 24) break
  }
  return terms
}

export function selectPrivateQuotes(query: string, newestFirst: readonly QuoteTurn[], recent: readonly Message[] = []): Quote[] {
  if (leaveAlone.test(query) || stopRecall.test(query)) return []
  const wanted = conversationTopics(query)
  if (!wanted.size) return []
  const explicit = recall.test(query)
  // Scan only the authorized history we already have. A newer refusal can
  // block older quotations, never the user's subsequent words or live turns.
  const withheld = new Set<string>()
  const declined = new Set<string>()
  let stopAfter: bigint | undefined
  function rememberBoundary(row: QuoteTurn) {
    const request = stopRecall.exec(row.text)
    if (!request) return false
    const subject = row.text.slice(request.index + request[0].length).split(/[，,。.!！?？;；\n]/u,1)[0].trim()
    if (/^(?:了|了吧|这件事了?|那件事了?|it(?: again)?|that(?: again)?)?$/iu.test(subject)) {
      stopAfter = BigInt(row.parts?.[0]?.sequence ?? row.sequence)
    } else {
      for (const term of conversationTopics(subject)) withheld.add(term)
    }
    declined.add(row.id)
    return true
  }
  for (const message of recent) if (message.author.kind === 'self') rememberBoundary(message)
  const selected = new Set<QuoteTurn>()
  let remaining = 3
  for (let i = 0; i < newestFirst.length && remaining; i++) {
    const row = newestFirst[i]
    if (rememberBoundary(row)) continue
    if (stopAfter !== undefined && stopAfter - BigInt(row.sequence) <= 2n) {
      declined.add(row.id)
      continue
    }
    if (recallQuestion.test(row.text.trim())) continue
    let hits = 0
    const terms = conversationTopics(row.text)
    for (const term of terms) if (wanted.has(term)) hits++
    if (hits < (explicit ? 1 : 2)) continue
    // Follow successive subjectless corrections, even when one turn joined
    // several messages. Count original messages, not synthetic joined turns.
    // Never squeeze an obsolete name in by discarding the latest correction.
    let start = i
    while (start > 0) {
      const next = newestFirst[start - 1]
      if (BigInt(next.parts?.[0]?.sequence ?? next.sequence) - BigInt(newestFirst[start].sequence) > 2n ||
          !correction.test(next.text.trim())) break
      start--
    }
    const chain = newestFirst.slice(start, i + 1).filter(item => !selected.has(item))
    const cost = chain.reduce((sum,item) => sum + (item.parts?.length ?? 1),0)
    if (cost > remaining || chain.some(item => declined.has(item.id) || !item.text || item.text.length > 240 ||
        needsCurrentSelfHarmSupport(item.text) || [...conversationTopics(item.text)].some(term => withheld.has(term)))) continue
    for (const item of chain) selected.add(item)
    remaining -= cost
  }
  return newestFirst.filter(item => selected.has(item)).reverse().flatMap(item => item.parts ?? [item])
}

export async function earlierPrivateText(pool: Pool, job: JobRow, messages: readonly Message[], query = messages.at(-1)?.text ?? '') {
  const first = messages[0], source = messages.at(-1)
  if (!job.direct_chat_only || !first || first.sequence === '1' || !source || source.id !== job.source_message_id ||
      source.author.kind !== 'self' || leaveAlone.test(query) || stopRecall.test(query) || !conversationTopics(query).size) return []
  // Bound the indexed scan even on a very long thread. Only successful first-party
  // private turns can be recalled, never assistant guesses or photo captions.
  const result = await pool.query<Quote & {state: string; joined: string[] | null}>(
    `SELECT m.id,m.version,m.sequence,m.text,j.state,e.payload->'joinedSourceIds' AS joined FROM messages m
     JOIN generation_jobs j ON j.account_id=m.account_id AND j.conversation_id=m.conversation_id
        AND j.id=m.generation_job_id AND j.source_message_id=m.id
     LEFT JOIN outbox_events e ON e.account_id=m.account_id AND e.aggregate_id=m.id
        AND e.type='MessageAccepted.v1' AND e.aggregate_version=m.version
     WHERE m.account_id=$1 AND m.conversation_id=$2 AND j.person_id=$3
       AND m.sequence < $4::bigint AND m.sequence >= $4::bigint - 512
       AND m.removed_at IS NULL AND m.author_kind='self' AND m.kind='text'
       AND m.conversation_kind='direct' AND m.source_domain='private_text' AND m.photo_reply_job_id IS NULL
       AND j.direct_chat_only AND j.ai_authorization_version=$5 AND j.authorization_version=$6
       AND j.state IN ('succeeded','canceled') AND j.failure_code IS NULL
     ORDER BY m.sequence DESC LIMIT 128`,
    [job.account_id,job.conversation_id,job.person_id,first.sequence,job.ai_authorization_version,job.authorization_version],
  )
  // Match a joined turn as a whole. Canceled rows can only be retrieved as
  // members of a successful turn. Send and revalidate every original ID.
  const rows = new Map(result.rows.map(item => [item.id,item]))
  const turns: QuoteTurn[] = []
  for (const tail of result.rows) {
    if (tail.state !== 'succeeded') continue
    const prior = (tail.joined ?? []).flatMap(id=>{
      const item = rows.get(id)
      return item?.state === 'canceled' ? [item] : []
    })
    if (prior.length !== (tail.joined?.length ?? 0)) continue
    const parts = [...prior,tail]
    turns.push({...tail,parts,text:parts.map(item=>item.text).join(' ')})
  }
  return selectPrivateQuotes(query,turns,messages)
}
