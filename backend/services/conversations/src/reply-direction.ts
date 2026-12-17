import type { Message } from './contracts.js'

// A transient choice between competing openings, never a mood or a stored
// preference. Unclear wording is left to the model with the original text.
export type ReplyDirection = 'acknowledge' | 'listen' | 'continue' | 'quiet' | 'help' | 'share' | 'defer'
type Intent = {
  direction?: ReplyDirection
  noAdvice?: boolean
  noQuestions?: boolean
  invitation?: 'opinion' | 'join' | 'close'
}

const quotedOrReported = /[“”「」『』"‘’]|(?:他说|她说|我说过|我曾说|转述|台词|原话|引用|翻译|复述|假设|假如|如果)|\b(?:said|told me|asked me|quote|translate|pretend|what if|if i)\b/iu
const change = /^(?:换个?话题|聊点别的|说点别的|不聊(?:这|了)|先不说|算了|别只听|不用只听|我说完了)|^(?:let's (?:talk about something else|change the subject)|change the subject|never mind|do not just listen|i am done talking)\b/iu
const close = /^(?:(?:那|今天)?(?:我(?:们)?)?先?(?:晚安|拜拜|再见|改天再聊|不聊了|聊到这(?:里|儿)?|到此为止|去睡了)(?:吧|啦|啊|呀)?|(?:good ?night|goodbye|bye(?: bye)?|talk (?:to you )?(?:later|tomorrow)|let's stop here))$/iu
const opinion = /^(?:(?:那|所以|请)?你(?:自己)?(?:觉得|怎么看|怎么想|会怎么选|喜欢哪|呢)|(?:我?想|让我)听听?你(?:自己)?(?:的?(?:看法|想法|意见|感受)|怎么看|怎么想)|(?:说说|讲讲|告诉我)你(?:自己)?(?:的?(?:看法|想法|意见|感受)|怎么看|怎么想)|(?:what (?:do you (?:think|make of)|about you|is your (?:take|opinion))|how do you feel|tell me what you think|i(?: would)? (?:want|like) to hear (?:your|what you))\b)/iu
const join = /^(?:(?:你|请|我想让你|我只想让你)?(?:陪我|一起|咱们|我们|跟我)(?:一起)?(?:吐槽|聊聊|聊(?:点|会|一会)|说说|想象|畅想|脑补|开玩笑)(?!了|过)|你(?:也|接着|继续)说|(?:别|不要|不用)(?:光|只)听|我不想你停(?:下来)?|(?:keep (?:talking|going)|let's (?:chat|imagine|joke|rant)|(?:chat|laugh|joke|rant) with me|do not stop talking)\b)/iu
const quiet = /^(?:我想安静(?:一会儿?)?|安静陪我(?:一会儿?)?|陪我安静(?:一会儿?)?|(?:先|就|只要)?陪我(?:安静地?)?坐一?会儿?(?:就好|吧)?|先别说话|不用说话|不用回复|just sit with me|let's just be quiet|no need to (?:reply|say anything))$/iu
const listenZh = /^(?:(?:可以|能不能|能|想请你|请你?|你|我想让你|我需要你)?(?:先|就|只)?听我(?:说|讲)(?:说|讲|一会儿?|会儿|完)?(?:好吗|好不好|就好|吗)?|我只想(?:说说|倾诉|吐槽)(?:一下|一会儿?)?|(?:我需要你|请你?|你)先听(?:着|就好)?)$/u
const listenEn = /^(?:(?:(?:could|can|would) you |please )?(?:just )?listen(?: to me)?(?: for a (?:bit|while))?|i (?:just )?(?:need|want) to vent)$/iu
const noAdvice = /^(?:(?:你|请你?)?(?:先|也|暂时)?(?:别|不要|不用|不必)(?:再|急着)?(?:劝我?|安慰我|帮我想办法|给我?(?:出主意|建议|支招|上课|讲道理)|提建议|讲道理|说教|教我(?:怎么|应该|该|如何)|告诉我(?:应该|该怎么))|我?(?:暂时|先)?不(?:想听|想要|需要)(?:你的?)?建议|(?:please )?(?:no advice|do not (?:give me advice|try to fix (?:this|it)|lecture me|tell me what to do)|i (?:do not (?:need|want)|am not asking for) (?:any )?advice)\b)/iu
// Inviting agreement still calls for the character's own perspective. Keep
// this narrow: a request for comfort or an account of someone else's words
// does not ask us to adjudicate a disagreement.
const seekAgreement = /^(?:你(?:也|肯定也|是不是也)(?:觉得|认为)我(?:没错|是对的|做得对|说得对)(?:对吧|吧|吗)?|(?:你|请你)?就(?:直接)?说我(?:没错|是对的|对不对|做得对)(?:吧|就好|就行)?|(?:please )?(?:just )?(?:tell me|say) (?:that )?i(?: am|'m) right|you (?:also )?(?:think|agree) (?:that )?i(?: am|'m) right(?: too)?)$/iu
const noQuestions = /^(?:(?:你|请你?)?(?:先|也|暂时)?(?:别|不要|不用|不必)(?:再|急着)?(?:问|追问)|(?:please )?(?:no (?:more )?questions?|do not ask)\b)/iu
const adviceZh = /^(?:请你?|你能不能|你能|能不能|可以|那)?(?:直接|先)?(?:帮我(?:一起)?想想?(?:个|一下|一个)?(?:办法|主意|怎么)|(?:给我|我?(?:想听听?|想要|需要)(?:你的?)?)(?:一些|一点|一个|点|个)?(?:具体的?)?(?:建议|办法)|我(?:该|要)?怎么办|我该怎么|有什么建议)/u
const adviceEn = /^(?:(?:(?:can|could|would) you |please )?(?:help me (?:figure|work|decide|plan|think)|give me (?:some )?advice)|what (?:should i do|do you suggest|would you do)|how (?:should|can) i|i (?:need|want|would like|could use) (?:some |your )?advice|can we work (?:it|this) out together)\b/iu
const taskRequest = /^(?:能不能|帮我|请你|翻译|代写|请?写一|(?:help me|can you|could you|please write|translate|rewrite)\b)/iu
// Positive wording must belong to this speaker. Success, relief and grief
// can coexist. A bare outcome, reported reaction or question isn't an emotion.
const joy = /^(?:我?(?:今天|这会儿)?(?:真是|真的|特别|真|太|好|很|超级|挺|可)(?:开心|高兴|快乐|兴奋)(?:了|啊|呀|啦)?|i am (?:really |so |very )?(?:happy|thrilled|excited))$/iu

function direct(text: string): Intent {
  const normalized = text.normalize('NFKC').trim().replace(/(?<=\p{L})’(?=\p{L})/gu, "'")
    .replace(/\bi'm\b/giu, 'i am').replace(/\bdon't\b/giu, 'do not')
  if (quotedOrReported.test(normalized) || /(?:^|\s)'[^']+'(?:\s|$|[,.!?])/u.test(normalized)) return {}
  const clauses = normalized.split(/[,;。.!?\n]+/u).map(value => value.trim()).filter(Boolean)
  const intent: Intent = {}
  let detail = false
  for (const raw of clauses) {
    const part = raw.replace(/^(?:但是|不过|可是|但|(?:actually|instead|but) )/iu, '')
      .replace(/^(?:我?现在|这次|now )/iu, '').trim()
    if (/^(?:好吗|好不好|可以吗|行吗|please)$/iu.test(part)) continue
    // Declining advice and declining questions are independent of asking
    // someone to listen in silence. Preserve compatible requests in either order.
    if (noAdvice.test(part)) {
      intent.noAdvice = true
      if (!intent.direction || intent.direction === 'help') intent.direction = 'defer'
    } else if (noQuestions.test(part)) {
      intent.noQuestions = true
      intent.direction ??= 'defer'
    } else if (adviceZh.test(part) || adviceEn.test(part)) {
      intent.direction = 'help'
      delete intent.noAdvice
      delete intent.invitation
    } else if (quiet.test(part) || listenZh.test(part) || listenEn.test(part)) {
      intent.direction = quiet.test(part) ? 'quiet' : 'acknowledge'
      delete intent.invitation
    } else if (opinion.test(part) || seekAgreement.test(part) || join.test(part)) {
      intent.direction = 'defer'
      intent.invitation = join.test(part) ? 'join' : 'opinion'
    } else if (close.test(part) || change.test(part) || taskRequest.test(part)) {
      intent.direction = 'defer'
      if (close.test(part) && raw === clauses.at(-1)) intent.invitation = 'close'
      else delete intent.invitation
    } else {
      detail = true
      if (joy.test(part) && !intent.direction && !normalized.includes('?'))
        intent.direction = raw === clauses.at(-1) ? 'share' : 'defer'
    }
  }
  if (intent.direction === 'acknowledge' && detail) intent.direction = 'listen'
  return intent
}

const ordinary = (m: Message) => m.kind === 'text' && !m.generationKind && !m.sourceDomain
const newTask = /[?？]|(?:^|[，,。！!；;\n])\s*(?:能不能|帮我|请你|怎么|翻译|代写|换个?话题|聊点别的|(?:help me|can you|could you|what should|let's change|translate|rewrite)\b)/iu

export function replyDirection(messages: readonly Message[], boundary = 0): ReplyDirection | undefined {
  return replyIntent(messages, boundary).direction
}

export function replyIntent(messages: readonly Message[], boundary = 0): Intent {
  const current = messages.at(-1)
  if (!current || current.author.kind !== 'self' || !ordinary(current)) return {}
  const latest = direct(current.text)
  if (latest.direction) {
    // Retain compatible limits in an uninterrupted burst ("no advice" /
    // "what do you think?"). Stop when they change the topic or say goodbye.
    if (latest.invitation === 'close' || latest.direction === 'defer' && !latest.invitation && !latest.noAdvice && !latest.noQuestions) return latest
    let answered = false
    for (let i = messages.length - 2, left = 2; i >= boundary && left; i--) {
      const previous = messages[i]
      if (!ordinary(previous)) break
      // A brief acknowledgement doesn't cancel a limit when the user then
      // asks for a view. Don't revive an invitation that was already answered.
      if (previous.author.kind !== 'self') {
        if (answered || (!latest.invitation && latest.direction !== 'help')) break
        answered = true
        continue
      }
      left--
      const prior = direct(previous.text)
      if (prior.invitation === 'close' || prior.direction === 'defer' && !prior.invitation && !prior.noAdvice && !prior.noQuestions) break
      if (prior.noQuestions) latest.noQuestions = true
      if (prior.noAdvice && latest.direction !== 'help') latest.noAdvice = true
      if (!answered && latest.direction === 'defer' && !latest.invitation && prior.invitation) latest.invitation = prior.invitation
      if (prior.direction && prior.direction !== 'defer' || !prior.direction && newTask.test(previous.text)) break
    }
    return latest
  }
  if (newTask.test(current.text)) return latest
  // Give an explicit listening request room for a couple of installments.
  // Never carry it through a fresh question/task, a new topic or a long pause.
  let remaining = 2
  for (let i = messages.length - 2; i >= boundary && remaining > 0; i--) {
    const turn = messages[i]
    if (!ordinary(turn)) break
    if (turn.author.kind !== 'self') continue
    const prior = direct(turn.text)
    if (prior.invitation === 'close') break
    if (prior.noAdvice) latest.noAdvice = true
    if (prior.noQuestions) latest.noQuestions = true
    if (prior.direction === 'acknowledge' || prior.direction === 'listen') return { ...latest, direction: 'continue' }
    if (prior.noAdvice || prior.noQuestions) {
      latest.direction = 'defer'
      remaining--
      continue
    }
    if (prior.direction || newTask.test(turn.text)) break
    remaining--
  }
  return latest
}
