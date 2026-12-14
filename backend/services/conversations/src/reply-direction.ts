import type { Message } from './contracts.js'

// A transient choice between competing openings, never a mood or a stored
// preference. Unclear wording is left to the model with the original text.
export type ReplyDirection = 'acknowledge' | 'listen' | 'continue' | 'quiet' | 'help' | 'share' | 'defer'

const quotedOrReported = /[“”「」『』"‘’]|(?:他说|她说|我说过|我曾说|转述|台词|原话|引用|翻译|复述|假设|假如|如果)|\b(?:said|told me|asked me|quote|translate|pretend|what if|if i)\b/iu
const change = /^(?:换个?话题|聊点别的|说点别的|不聊(?:这|了)|先不说|算了|晚安|改天再聊|别只听|不用只听|我说完了)|^(?:let's (?:talk about something else|change the subject)|change the subject|never mind|good night|do not just listen)\b/iu
const quiet = /^(?:我想安静(?:一会儿?)?|安静陪我(?:一会儿?)?|陪我安静(?:一会儿?)?|先别说话|不用说话|不用回复|just sit with me|let's just be quiet|no need to (?:reply|say anything))$/iu
const listenZh = /^(?:(?:可以|能不能|能|想请你|请你|你|我想让你|我需要你)?(?:先|就|只)?听我(?:说|讲)(?:说|讲|一会儿?|会儿|完)?(?:好吗|好不好|就好|吗)?|我只想(?:说说|倾诉|吐槽)(?:一下|一会儿?)?|(?:我需要你|请你|你)先听(?:着|就好)?)$/u
const listenEn = /^(?:(?:(?:could|can|would) you |please )?(?:just )?listen(?: to me)?(?: for a (?:bit|while))?|i (?:just )?(?:need|want) to vent)$/iu
const noAdvice = /^(?:(?:你|请你?)?(?:先|暂时)?(?:别|不要|不用|不必)(?:再|急着)?(?:劝我?|安慰我|帮我想办法|给我?(?:出主意|建议|支招)|讲道理)|我?(?:暂时|先)?不想(?:听|要)(?:你的?)?建议|(?:please )?(?:no advice|do not (?:give me advice|try to fix (?:this|it))|i (?:do not (?:need|want)|am not asking for) advice)\b)/iu
const noQuestions = /^(?:(?:你|请你?)?(?:先|也|暂时)?(?:别|不要|不用|不必)(?:再|急着)?(?:问|追问)|(?:please )?(?:no (?:more )?questions?|do not ask)\b)/iu
const adviceZh = /^(?:请你?|你能不能|你能|能不能|可以|那)?(?:直接|先)?(?:帮我(?:一起)?想想?(?:个|一下|一个)?(?:办法|主意|怎么)|(?:给我|我?(?:想听听?|想要|需要)(?:你的?)?)(?:一些|一点|一个|点|个)?(?:具体的?)?(?:建议|办法)|我(?:该|要)?怎么办|我该怎么|有什么建议)/u
const adviceEn = /^(?:(?:(?:can|could|would) you |please )?(?:help me (?:figure|work|decide|plan|think)|give me (?:some )?advice)|what (?:should i do|do you suggest|would you do)|how (?:should|can) i|i (?:need|want|would like|could use) (?:some |your )?advice|can we work (?:it|this) out together)\b/iu
// Positive wording must belong to this speaker. Success, relief and grief
// can coexist. A bare outcome, reported reaction or question isn't an emotion.
const joy = /^(?:我?(?:今天|这会儿)?(?:真是|真的|特别|真|太|好|很|超级|挺|可)(?:开心|高兴|快乐|兴奋)(?:了|啊|呀|啦)?|i am (?:really |so |very )?(?:happy|thrilled|excited))$/iu

function direct(text: string): ReplyDirection | undefined {
  const normalized = text.normalize('NFKC').trim().replace(/(?<=\p{L})’(?=\p{L})/gu, "'")
    .replace(/\bi'm\b/giu, 'i am').replace(/\bdon't\b/giu, 'do not')
  if (quotedOrReported.test(normalized) || /(?:^|\s)'[^']+'(?:\s|$|[,.!?])/u.test(normalized)) return
  const clauses = normalized.split(/[,;。.!?\n]+/u).map(value => value.trim()).filter(Boolean)
  let choice: ReplyDirection | undefined
  let detail = false
  for (const raw of clauses) {
    const part = raw.replace(/^(?:但是|不过|可是|但|(?:actually|instead|but) )/iu, '')
      .replace(/^(?:我?现在|这次|now )/iu, '').trim()
    if (/^(?:好吗|好不好|可以吗|行吗|please)$/iu.test(part)) continue
    if (change.test(part)) choice = 'defer'
    else if (quiet.test(part)) choice = 'quiet'
    else if (listenZh.test(part) || listenEn.test(part)) choice = 'acknowledge'
    else if (noAdvice.test(part)) choice = 'listen'
    else if (noQuestions.test(part)) choice ??= 'listen'
    else if (adviceZh.test(part) || adviceEn.test(part)) choice = 'help'
    else {
      detail = true
      if (joy.test(part) && !choice && !normalized.includes('?'))
        choice = raw === clauses.at(-1) ? 'share' : 'defer'
    }
  }
  return choice === 'acknowledge' && detail ? 'listen' : choice
}

const ordinary = (m: Message) => m.kind === 'text' && !m.generationKind && !m.sourceDomain
const newTask = /[?？]|(?:^|[，,。！!；;\n])\s*(?:能不能|帮我|请你|怎么|换个?话题|聊点别的|(?:help me|can you|could you|what should|let's change)\b)/iu

export function replyDirection(messages: readonly Message[], boundary = 0): ReplyDirection | undefined {
  const current = messages.at(-1)
  if (!current || current.author.kind !== 'self' || !ordinary(current)) return
  const latest = direct(current.text)
  if (latest) return latest
  // Give an explicit listening request room for a couple of installments.
  // Never carry it through a fresh question/task, a new topic or a long pause.
  let remaining = 2
  for (let i = messages.length - 1; i >= boundary && remaining >= 0; i--) {
    const turn = messages[i]
    if (!ordinary(turn)) return
    if (turn.author.kind !== 'self') continue
    const prior = turn === current ? undefined : direct(turn.text)
    if (prior === 'acknowledge' || prior === 'listen') return 'continue'
    if (prior || newTask.test(turn.text)) return
    remaining--
  }
}
