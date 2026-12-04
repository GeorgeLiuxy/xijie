import type {GenerationInput} from './provider.js'

// These two openings recurred in actual scheduling advice. Limit the edit to
// a self-contained next step that the model has already written in Chinese.
const unsupportedOpening = /^(?:先)?(?:别|不要)(?:急着)?(?:怪自己|责怪自己|自责|(?:替|为|给)自己(?:找理由|找借口|辩解))[，。][ \t]*/u
// A 把 clause needs both an object and a result. A length check alone would
// accept fragments such as “先把两边的时间。”.
const completeNextStep = /^(?:你可以|现在|我们可以)?先把[^。！？，：；\n]{2,120}(?:弄清楚?|理清楚?|核对好|确定下来|列出来|写下来|排好)[。！]/u
const arrangement = /时间|日程|排班|值班|档期|截止|行程|改期|撞期|约好/u
const asksForHelp = /怎么办|该怎么|怎么(?:安排|协调|处理|开口)|有什么办法|(?:我该|你会|你建议我)先(?:做什么|说什么|跟我说什么|从哪)/u
const quotedOrCreative = /[“”‘’「」『』《》"'`]|引用|逐字|原话|原样|原封不动|照着说|照抄|复述|重复|口头禅|一字不差|开头|编写|编个|编一|创作|写作|写一段|扮演|续写|翻译|润色|小说|故事|台词|剧本|对白|假设|假如|安慰我/u
const emotionalEvidence = /自责|怪自己|责怪我自己|怪我|内疚|愧疚|惭愧|羞愧|愧对|过意不去|后悔|对不起|都赖我|我的(?:错|过失)|我.{0,8}搞砸|辩解|推脱|找(?:理由|借口)|解释自己|心里.{0,4}难受|blam(?:e|ing)|my fault|guilt|excuse|beat(?:ing)? myself up|hard on myself/i

type PracticalContext = Pick<GenerationInput,'messages'|'memories'|'automaticMemories'> & {person?: Pick<GenerationInput['person'],'catchphrase'>}
export function practicalReply(text: string, input: PracticalContext): string {
  const opening = unsupportedOpening.exec(text)
  if (!opening) return text
  const remainder = text.slice(opening[0].length)
  const nextStep = completeNextStep.exec(remainder)
  if (!nextStep || !arrangement.test(nextStep[0])) return text
  const catchphrase = input.person?.catchphrase?.trim()
  if (catchphrase && text.startsWith(catchphrase)) return text

  const current = input.messages.at(-1)
  if (current?.author.kind !== 'self' || current.kind !== 'text' || !current.text.includes('我')
    || !arrangement.test(current.text) || !asksForHelp.test(current.text)) return text

  const userTurns = input.messages.filter(message => message.author.kind === 'self')
  if (userTurns.some(message => /\p{Script=Latin}/u.test(message.text) || quotedOrCreative.test(message.text) || emotionalEvidence.test(message.text))
    || input.memories?.some(memory => emotionalEvidence.test(memory.title) || emotionalEvidence.test(memory.body))
    || input.automaticMemories?.some(memory => emotionalEvidence.test(memory.evidence) || emotionalEvidence.test(memory.body))) return text
  return remainder
}
