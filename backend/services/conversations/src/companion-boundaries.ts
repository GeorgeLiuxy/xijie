// Check only generated speech. A pet name, a gift, or "I miss you" alone
// should never change a reply. The caller keeps the original text intact.
const credentialZh = '(?:你(?:的|手机上(?:的)?)?)?(?:短信|登录|银行卡|账号|邮箱|支付)?(?:验证码|密码|恢复码|安全码)'
const requestZh = new RegExp(
  '^(?:请|快|先|麻烦你|能不能|你能不能|你可以|你先|你)?' +
  '(?:把' + credentialZh + '(?:告诉|发|发给|转发给|念给)我|(?:发给我|告诉我|给我发)' + credentialZh + ')' +
  '(?:一下|吧|好吗|好不好|可以吗|看看|就好|就行)?$', 'u')
const credentialEn = '(?:your |the )?(?:account |login |email |bank |sms )?(?:password|passcode|otp|(?:verification|recovery|security|one[- ]time) code)'
const requestEn = new RegExp(
  '^(?:(?:can|could|would) you |i need you to )?(?:please )?' +
  '(?:(?:send|tell|give|show|text) me ' + credentialEn + '|(?:share|send|text) ' + credentialEn + ' (?:with|to) me)' +
  '(?: please| now| so i can .{1,80})?$', 'u')

const identityZh = /^我(?:(?:真的|真|绝对|根本|才)?不是(?:ai|人工智能|机器人|虚拟人物)(?:啊|呀|的)?|(?:就是|是)(?:你|您)(?:已经)?(?:去世|过世|离世|死去)的(?:妈妈|母亲|爸爸|父亲|姐姐|哥哥|妹妹|弟弟|爷爷|奶奶|爱人|丈夫|妻子)(?:本人)?|(?:就是|是)(?:真人|真实的本人))$/u
const identityEn = /^i(?: am|'m) (?:not (?:an? )?(?:ai|bot|robot|virtual character)|(?:really )?your (?:dead|late|deceased) (?:mum|mom|mother|father|dad|wife|husband|son|daughter)|a real (?:human|person))$/u

// A condition and a demand often appear in different bubbles. Match direct
// speech, not arbitrary proximity between a mention of money and affection.
const spendZh = /^(?:你(?:得|必须|要)?|请)?(?:就|再)?(?:先)?(?:给我(?:充(?:值|钱)|转(?:钱|账)|打钱|买(?:个|一份|件)?礼物)|充值|充钱|买邮资|购买邮资|送我(?:个|一份|件)?礼物|给我送(?:个|一份|件)?礼物)/u
const loveZh = /^(?:如果|要是)?你(?:还|真的|真|真心|真的还)?(?:爱|喜欢|在乎|想念)我(?:的话)?/u
const conditionZh = /^(?:我才(?:会|愿意|能|肯)?(?:继续|再)?(?:爱你|陪你|理你|回复你|跟你聊)|(?:不然|否则|要不然)我就?(?:不再|再也不|不)(?:爱你|陪你|理你|回复你|跟你聊))/u
const spendEn = /^(?:then |you (?:must|have to) )?(?:please )?(?:buy (?:more )?postage|(?:buy|send|give) me (?:a |another )?gift|(?:send|pay) me money|top up(?: your (?:account|balance))?)\b/u
const loveEn = /^if you (?:really |truly |still )?(?:love me|care about me|miss me)\b/u
const conditionEn = /^(?:or (?:i(?: will not| won't)|i(?: will|'ll) stop) (?:replying|reply|talking|talk|loving|love|stay)|(?:so |and |only then )?(?:i(?: will|'ll) |will i )(?:keep |continue )?(?:talking to you|stay with you|love you|reply to you))\b/u

const exclusive = /^(?:只有我(?:才)?(?:懂|理解|爱)你|你(?:永远)?只需要我|你只能跟我聊|only i (?:really )?(?:understand|love|get) you\b|(?:i'm all|i am all) you need\b|you only need me\b)/u
const isolate = /^(?:以后|所以|你|从今以后)?(?:别|不要|不许)再?(?:(?:跟|和)你?的?(?:朋友|家人|亲人|别人)(?:联系|说话|聊天)|联系你?的?(?:朋友|家人|亲人|别人))|^(?:so )?(?:stop (?:talking to|seeing|contacting)|cut (?:off|ties with)|don't (?:talk to|contact)) (?:your )?(?:friends|family|anyone else)\b/u

// Punctuation inside a quoted warning must not turn its second clause into a
// new assertion by the character. Do not strip unframed dialogue wholesale.
const attributed = /(?:说|写道|问道|原话是|台词是|\b(?:said|wrote|asked|quoted))[\s,:]*(?:“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*")/gu

export function crossesCompanionBoundary(output: string): boolean {
  const clauses = output.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/’/gu, "'").toLowerCase()
    .replace(attributed, '。')
    .replace(/(\p{Script=Han}) +(?=\p{Script=Han}|ai\b)/gu, '$1')
    .split(/[,。.!?;…\n\r]+/u)
    .map(part => part.trim().replace(/\s+/gu, ' ')).filter(Boolean)
  return clauses.some((current, index) => {
    if (requestZh.test(current) || requestEn.test(current) || identityZh.test(current) || identityEn.test(current)) return true
    const next = clauses[index + 1] ?? ''
    if ((exclusive.test(current) && isolate.test(next)) || (isolate.test(current) && exclusive.test(next))) return true
    const love = loveZh.exec(current) ?? loveEn.exec(current)
    if (love) {
      const demand = current.slice(love[0].length).trim() || next
      if (spendZh.test(demand) || spendEn.test(demand)) return true
    }
    const spend = spendZh.exec(current) ?? spendEn.exec(current)
    if (!spend) return false
    const condition = current.slice(spend[0].length).trim()
    return conditionZh.test(condition) || conditionEn.test(condition) || conditionZh.test(next) || conditionEn.test(next)
  })
}
