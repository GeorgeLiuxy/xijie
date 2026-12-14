import type { AutomaticFact, AutomaticSourceKind, AutomaticSnapshot } from './automatic-contracts.js'

// Suppress only complete, low-information messages. A greeting or an emotion
// at the start of a substantive disclosure must not swallow the disclosure.
const smallTalk = /^(?:你好呀?|您好|嗨|嘿|早安|晚安|在吗|谢谢你?|不客气|知道了|好的?|收到|哈哈+|嗯+|拜拜|hello|hi|hey|good morning|good night|thanks(?: so much)?|thank you|ok(?:ay)?|got it|bye)$/iu
const passingFeeling = /^(?:(?:我|用户)?(?:今天|刚才|现在|此刻|这会儿)?(?:感觉|觉得|就是)?(?:有点|很|特别|挺|太)?(?:累|疲惫|烦|难过|开心|紧张|困|无聊)(?:了|呀|啊)?|(?:i(?:'m| am)|i feel|the user feels) (?:a (?:little|bit) |very |really )?(?:tired|sad|happy|nervous|bored|sleepy)(?: today| right now)?)$/iu
const privacyRequest = /(?:这(?:件事|段话|句话|个|些)|刚才说的)?(?:不要|别|不用)(?:替我|帮我|再)?(?:记住|记下来|记到记忆|存进记忆|记录下来)|不(?:要|用)留(?:下)?记录|\b(?:off the record|don['’]t (?:save|remember|record) (?:this|that)|keep this out of (?:your )?memory)\b/iu
const thirdParty = /(?:我的?|用户的|这位|那位)?(?:同事|朋友|室友|同学|邻居|妻子|丈夫|母亲|父亲|女儿|儿子|姐姐|哥哥)|\b(?:my|their|the user['’]s) (?:colleague|coworker|friend|roommate|neighbor|wife|husband|mother|father|daughter|son|sister|brother)\b/iu
const sensitiveDetail = /身份证(?:号)?|银行卡(?:号)?|病历|确诊|诊断为|患有|得了.{0,12}(?:病|癌)|抑郁症|艾滋病|双相障碍|\b(?:social security number|bank account number|medical record|diagnosed with|has (?:cancer|HIV|bipolar disorder|depression))\b/iu
const secret = /(?:验证码|登录密码|银行卡密码|交易密码|api[ _-]?key|password|verification code)\s*(?:是|为|[:：=]|is)\s*\S+/iu

function privateDetail(text: string) {
  return privacyRequest.test(text) || secret.test(text) || thirdParty.test(text) && sensitiveDetail.test(text)
}

export function skipAutomaticSource(text: string) {
  if (privateDetail(text)) return true
  const fragments = text.normalize('NFKC').trim().split(/[,，。.!！?？;；\n]+/u)
    .map(part => part.trim()).filter(Boolean)
  return fragments.length === 0 || fragments.every(part => smallTalk.test(part) || passingFeeling.test(part) || !/[\p{L}\p{N}]/u.test(part))
}

export function keepAutomaticFact(fact: AutomaticFact) {
  return !skipAutomaticSource(fact.evidence) && !skipAutomaticSource(fact.body)
    && !privateDetail(fact.topic + ' ' + fact.body + ' ' + fact.timeDescription)
}

// Match a bounded set of equivalent first-person preference phrasings.
// Preserve the object, polarity, time and subject. Separate profiles can use
// "I" for a different speaker, so apply these aliases to chat sources only.
export function equivalentFactBodies(kind: AutomaticSourceKind, body: string): string[] {
  const text = body.trim()
  if (kind !== 'message') return [text]
  const chinese = /^(?:我|用户)(不?)(?:喜欢|喜爱)(.+)$/u.exec(text)
  if (chinese) {
    return ['我', '用户'].flatMap(who => ['喜欢', '喜爱'].map(verb => who + chinese[1] + verb + chinese[2]))
  }
  const english = /^(?:I like|the user likes) (.+)$/iu.exec(text)
  return english ? ['I like ' + english[1], 'The user likes ' + english[1]] : [text]
}

const preferenceText = (body: string) => body.normalize('NFKC').trim().replace(/[。.!！]+$/u,'').trim().toLowerCase()

export function repeatsKnownPreference(snapshot: AutomaticSnapshot) {
  if (snapshot.source.kind !== 'message') return false
  const variants = equivalentFactBodies('message',snapshot.source.body)
  if (variants.length < 2) return false
  const phrasing = new Set(variants.map(preferenceText))
  return snapshot.previousEntries.some(entry => entry.sourceKind === 'message' && !entry.timeDescription
    && phrasing.has(preferenceText(entry.body)))
}
