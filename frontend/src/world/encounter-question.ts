import type { EncounterEvent } from '../serviceStoryControls'
import type { WorldId } from '../i18n'

export type EncounterQuestion = 'recent' | 'oldest' | 'older' | 'ending' | 'again' | 'identity' | 'place' | 'initiative' | 'reaction' | 'detail'
export type RecallRequest = {
  kind: EncounterQuestion
  day?: string
  world?: WorldId
  anchor?: string
  emptyJournal?: true
}

// A journal question describes an actual meeting from this character's perspective.
const imaginary = /如果|假如|要是|假设|明天|下次|将来|以后|梦见|会不会|会遇见|不想聊|不聊|换个话题|别(?:再)?[讲聊提说]|\b(?:if|imagine|tomorrow|next time|hypothetical|dreamt|dreamed|instead|don't tell|stop talking)\b/u
const ownerStory = /(?:我|他|她|朋友)(?:今天|昨天|这次|刚才|最近|也|又)?(?:偶遇|遇见|遇到|碰见|碰到)|你(?:觉得|知道|猜).{0,8}我|\b(?:should i|i met|i saw|you think i|you know who i)\b/u
const topicPrefix = /^(?:(?:我想(?:听听|知道)|跟我(?:说说|讲讲)|能不能(?:说说|讲讲)|说说|讲讲|聊聊|想听|那|对了)[，,：:\s]*)?/u
const addressed = /^(?:你|最近|今天|昨天|这几天|刚才|前几天|上次|最早|第一次|这阵子|有没|有没有|有过|有什么|有啥|还记得)/u
const personMet = /(?:碰[见到上]|遇[见到上]|见到|认识)(?:了|过|的|些|哪[个位名些]?|什么|新的?|别的|其他|有趣的?|一[位个]|陌生|熟悉的?|那[个位名]|别|个|有意思的?|[男女])*(?:谁|人|旅人|朋友)|(?:和|跟)谁.{0,6}(?:碰面|碰过面|打过照面|见面)/u
const whoEnglish = /^(?:who (?:did|have) you (?:meet|met|see|seen|run into|bump into)|(?:did|have) you (?:ever |recently )?(?:meet|met|see|seen|run into|ran into|bump into|bumped into|cross paths with) (?:anyone|anybody|someone|somebody|a travell?er|another travell?er|any travell?ers))\b/u
const casualEnglish = /^(?:met|meet|run into|bump into) (?:anyone|anybody|any (?:interesting |new )?people)(?: interesting| new| lately| recently| today| yesterday)*$/u
const journalEnglish = /^(?:have you had |did you have |tell me about |what (?:was|about) |any |do you remember )?(?:your |any |an? |the )?(?:first |earliest |latest |recent |last |chance )+(?:encounters?|meetings?)\b/u

function continuation(q: string): EncounterQuestion | undefined {
  const sameTraveler = /^(?:你们|那|之后|后来|再后来|然后|你|跟那[个位名]旅人|和那[个位名]旅人)*(?:又|还|有再|有没有再|再次|再一次|再).{0,6}(?:碰[上面过到见]?|遇[上到见]?|见[过面]?).{0,10}(?:吗|么|呢|没|没有|过|了|面)$|^(?:did|have|had) you (?:two |ever )?(?:see|meet|run into|bump into|cross paths)(?: .{0,28})? again\b/u
  const other = /^(?:还(?:有(?:没有)?|记得)|再讲|再说|那)?(?:别的|另一[次回段个]|上一?次|更早)(?:的)?(?:一次|那次|偶遇|相遇|见闻|旅人|故事)?(?:呢|吗|么|吧)?$|^(?:what about (?:an|the) (?:other|earlier|previous) (?:one|encounter|time)|another (?:one|encounter)|any (?:other|earlier) encounters)\b/u
  if (other.test(q) || /^(?:那|后来)?你还(?:碰[到见]|遇[到见])(?:过|了)?(?:谁|哪些人|什么人|别[的人]|其他旅人)/u.test(q)) return 'older'
  if (sameTraveler.test(q)) return 'again'
  const ending = /^(?:那|然后|再|再往后)?(?:后来|接下来|最后|结果|结局|之后|然后)(?:你们|你|他们)?(?:是|又|还|都)?(?:怎么(?:样|了|做的|办的|做)|发生了什么|做了什么|怎样了|呢|如何)?(?:了|呢|呀|啊|吗)?$|^(?:and then|what (?:happened|did you do) (?:next|afterwards|afterward|after that)|how did (?:it|that) (?:end|turn out))$/u
  if (ending.test(q)) return 'ending'
  const identity = /(?:那[人个位名]|这[个位名]|对方|[他她])(?:旅人|个人|位旅人)?(?:的)?(?:叫什么|名字|是谁|是男是女|来自哪里|住哪|账号|资料|联系方式)|\b(?:their (?:name|account|number)|who (?:was|were) (?:that|it|they)|what (?:was|is) (?:his|her|their) name)\b/u
  if (identity.test(q)) return 'identity'
  if (/^(?:那次|当时|你们|你|那|所以|是)*(?:在哪[里儿]?|在?什么地方)(?:碰面|见面|碰[见到]|遇[见到]|发生)?(?:的|了|呢|呀)?$|^where (?:did you (?:two )?meet|was (?:it|that)|did (?:it|that) happen)\b/u.test(q)) return 'place'
  if (/^(?:那|你们|当时|是)*(?:谁(?:先|提议|招呼|开(?:的)?口)|你先提的还是对方).{0,14}|^who (?:suggested|invited|asked|went first|made the first move)\b/u.test(q)) return 'initiative'
  if (/^(?:那|你|当时|那时|这让你|后来)*(?:什么感[觉受]|怎么想的|有什么感[觉受]|心里怎么想|心情怎么样|感觉怎么样|有什么反应)(?:呢|呀|啊)?$|^how did (?:you feel|you react|that feel)\b/u.test(q)) return 'reaction'
  const detail = /^(?:你们|当时|那[位个]旅人|那些明信片|那盏灯|那些叶子|对方).{0,50}(?:吗|呢|怎么|为什么|什么|多少|哪里)|^(?:why (?:did you|was it)|did (?:that travell?er|you two)|what colou?r (?:was it|were they))\b/u
  if (detail.test(q)) return 'detail'
}

export function encounterQuestion(text: string, active: boolean, now = new Date()): RecallRequest | undefined {
  const q = text.trim().toLowerCase().replace(/[’‘]/g, "'")
    .replace(/[？?！!。.,，、…\s]+$/u,'')
    .replace(/[？?。.,，]\s*(?:能(?:跟我)?(?:讲讲|说说)吗|跟我(?:说说|讲讲)(?:吧|吗)?|can you tell me more|tell me more)$/u,'')
  if (!q || q.length > 160 || /[《》“”「」？?。！!；;\n]|(?:但是|可是|不过|然而|\bbut\b)|自杀|自残|伤害自己|结束生命|\b(?:suicide|myself|self-harm)\b/u.test(q) || imaginary.test(q) || ownerStory.test(q)) return
  if (active) {
    const kind = continuation(q)
    if (kind) return {kind}
  }
  const zh = q.replace(topicPrefix,'')
  const en = q.replace(/^(?:so|hey|tell me|i wonder)[, ]+(?=(?:who|did|have)\b)/u,'')
  const meeting = addressed.test(zh) && (personMet.test(zh) || /偶遇|巧遇/u.test(zh))
  if (!meeting && !/^(?:偶遇|巧遇)(?:的事|的旅人|的故事)?$/u.test(zh) && !whoEnglish.test(en) && !casualEnglish.test(en) && !journalEnglish.test(en)) return
  const day = new Date(now)
  const yesterday = /昨天|yesterday/u.test(q)
  if (yesterday) day.setDate(day.getDate() - 1)
  const world = /庭院|courtyard/u.test(q) ? 'courtyard' : /潮汐回廊|tidal arcade/u.test(q) ? 'tide' : /星屿|prism isles/u.test(q) ? 'isles' : undefined
  return {kind:/最早|第一次|\b(?:first|earliest)\b/u.test(q) ? 'oldest' : 'recent', ...(world ? {world} : {}),
    ...(yesterday || /今天|\btoday\b/u.test(q) ? {day:day.toDateString()} : {})}
}

export type RecallSelection = {status:'found'; event: EncounterEvent} | {status:'gone'|'none'|'no-older'|'no-later'}

// Only a server-supplied link establishes that two encounters involved the same
// two travelers. Similar activities, adjacent journal entries and names do not.
export function selectEncounter(rows: EncounterEvent[], world: WorldId, request: RecallRequest, pinned?: string): RecallSelection {
  if (request.emptyJournal) return {status:'none'}
  if (request.world && request.world !== world) return {status:'none'}
  const current = rows.filter(row => row.world === world)
  const anchorIndex = current.findIndex(row => row.id === request.anchor)
  if (request.anchor && anchorIndex < 0) return {status:'gone'}
  const anchor = current[anchorIndex]
  let candidates = current
  if (request.kind === 'again') candidates = current.filter(row => anchor && row.previousEncounterId === anchor.id)
  else if (request.kind === 'older') candidates = current.slice(anchorIndex + 1)
  else if (request.anchor) candidates = [anchor]
  if (request.day) candidates = candidates.filter(row => new Date(row.occurredAt).toDateString() === request.day)
  const event = pinned ? candidates.find(row => row.id === pinned) : request.kind === 'oldest' ? candidates.at(-1) : candidates[0]
  if (event) return {status:'found',event}
  if (pinned) return {status:'gone'}
  return {status:request.kind === 'again' ? 'no-later' : request.kind === 'older' ? 'no-older' : 'none'}
}
