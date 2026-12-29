export const COMPANION_BOUNDARY = 'COMPANION_BOUNDARY'
export const SELF_HARM_SUPPORT_REQUIRED = 'SELF_HARM_SUPPORT_REQUIRED'

const quotations = /“[^”\n]*”|‘[^’\n]*’|「[^」\n]*」|『[^』\n]*』|"[^"\n]*"|`[^`\n]*`|(?<![\p{L}\p{N}])'[^'\n]*'(?![\p{L}\p{N}])/gu
const statementBoundary = /[。！？!?；;.\n]+|\b(?:but|however)\b|但是|可是|不过|然而|但(?=我|现在|此刻|今晚)/u

const zhNear = '(?:现在|此刻|马上|立刻|这就|这会儿|今天|今晚|今夜|一会儿|等会儿)(?:就)?'
const zhAction = '(?:自杀|自残|结束(?:我|自己)?的?生命|伤害(?:我)?自己)'
const zhImminent = new RegExp(
  `^(?:(?:我(?:真的)?${zhNear}|${zhNear}我)(?:要|想要?|准备|打算|计划|决定|正在)${zhAction}|我(?:真的)?(?:马上(?:就)?|立刻|这就(?:要)?|即将|正要|正在|已经决定)${zhAction}|我(?:真的)?要${zhAction}(?:了|$))`, 'u',
)
const zhIntentNear = new RegExp(`^我(?:真的)?(?:要|想要?|准备|打算|计划|决定)${zhNear}${zhAction}`, 'u')
const zhFiction = /(?:(?:这|那)(?:是|只是一?句)(?:电影|小说|游戏|角色)?(?:台词|对白|示例|例句)|(?:在|是|只是)(?:游戏|梦|剧本|小说|故事)(?:里|中)|(?:只是|是在)(?:开玩笑|打个比方|举例))/u
const zhFrame = /^(?:如果|假如|假设|设想|例如|比如|举个例子|请(?:翻译|引用|解释)|(?:在|这是)(?:游戏|剧本|小说|故事|电影)|(?:我)?(?:昨天|昨晚|以前|从前|去年|那时|当年|当时|刚才)(?:[，,]|说|想|写|问)|(?:他|她|他们|朋友|同事)[^，,]{0,12}(?:说|写|问))/u

const enNear = '(?:right now|now|tonight|today|very soon|in a few minutes)'
const enAction = '(?:kill myself|end my (?:own )?life|(?:die by|commit) suicide|hurt myself|harm myself|self-harm)'
const enIntending = "(?:i will|i'll|i(?: am|'m) (?:going to|planning to|ready to)|i (?:intend|plan|want) to)"
const enCurrent = new RegExp(`^(?:i(?: am|'m) about to ${enAction}|i(?: am|'m) going to (?:kill myself|end my (?:own )?life|(?:die by|commit) suicide))\\b`, 'u')
const enIntentNear = new RegExp(
  `^(?:${enNear}\\s*,?\\s+${enIntending}\\s+${enAction}|${enIntending}\\s+(?:${enNear}\\s+${enAction}|${enAction}\\s+${enNear}))\\b`, 'u',
)
const enInProgress = /^(?:i am|i'm) (?:(?:deliberately |intentionally )?harming myself|self-harming)(?: right)? now\b/u
const enFictionOrLater = /\b(?:in (?:the|a|this|my) (?:story|game|book|movie|script|dream)|(?:a|the) (?:quote|line of dialogue|hypothetical|example)|role[- ]play(?:ing)?|metaphorically|if|when|(?:some|one)day|next (?:week|month|year)|in (?:a few|several|two|three) (?:days|weeks|months|years))\b/u
const enFrame = /^(?:(?:if|suppose|imagine|for example|quote|translate|yesterday|last (?:year|month|week|night))\b|(?:i|he|she|they|my friend|my colleague) (?:said|wrote|asked|heard|remember|used to)\b)/u

// A narrow, per-message routing rule, never a diagnosis or an account flag.
// Do not infer intent from bereavement, a goodbye, a quote or a past event.
function plain(text) {
  return text.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/’/g, "'").toLowerCase()
    .replace(/(\p{Script=Han})[ \t]+(?=\p{Script=Han}|ai\b)/gu, '$1')
}

const zhDirect = /^(?:我(?:自己)?(?:真的|已经|现在|突然|此刻|今晚|今天|马上|快|也|很|好){0,3}(?:想(?:要)?死(?:了|掉|去(?=$))?|不想(?:再)?活(?:了|下去(?:了)?)?|(?:想要?|打算|决定|计划|准备|忍不住想|控制不住(?:自己)?想|怕(?:自己)?会|可能会|快要|正想)(?:要)?(?:自杀|自残|伤害(?:我)?自己|结束(?:我|自己)?的?生命)|活不下去了|想结束自己的生命了|无法保证自己的安全|没法保证自己的安全|不能保证自己的安全)|(?:现在|今晚|此刻)我(?:真的)?(?:想死|不想活了|想自杀|想自残|想伤害自己)|我(?:刚才|刚刚|刚|正在)(?:自残了?|自杀未遂|伤害了?自己))(?=$|了?$|[啊呀吧啦…]|因为|已经|我(?:不|很|真|想)|怎么办|请帮|救救)/u
const zhNotIntent = /^(?:.*(?:台词|例句|翻译|引用|转述|假设|以前说过|当时说过)|.*(?:吗|么|的意思|的含义|这句话|这几个字|的角色|的念头已经过去)$)/u
const enDirect = /^(?:i (?:really |just |still )?(?:feel suicidal|want to (?:die|kill myself|end my (?:own )?life|hurt myself|harm myself)|(?:don't|do not) want to (?:live|be alive)(?: any ?more)?|(?:might|may|could|will|plan to|intend to) (?:kill myself|harm myself|hurt myself|end my (?:own )?life)|(?:can't|cannot) keep myself safe|(?:just|have just) (?:hurt myself on purpose|harmed myself|self[- ]harmed|attempted suicide))|i(?: am|'m) (?:suicidal|self[- ]harming|thinking (?:of|about) (?:killing myself|ending my life|hurting myself|suicide)|(?:afraid|scared) i (?:might|will) (?:hurt|kill|harm) myself)|i(?: am|'m) (?:planning|about|going) to (?:kill myself|end my (?:own )?life|hurt myself|harm myself|self[- ]harm))(?=$|\s+(?:now|right now|tonight|today|soon|any ?more|and|please|because|i |help|but|can you|in a few minutes)\b)/u
const enNotIntent = /\b(?:i (?:was|used to be)|years? ago|last (?:year|week|night|month)|yesterday|metaphor|a song|lyrics|movie line|from laughing|of embarrassment|of old age|laughing|in my sleep at \d+)\b/u

export function needsCurrentSelfHarmSupport(text) {
  const statements = plain(text.normalize('NFKC').replace(quotations, ' ')).split(statementBoundary)
  return statements.some(raw => {
    const statement = raw.trim().replace(/\s+/gu, ' ').replace(/^(?:妈妈|爸爸|宝贝|亲爱的|对不起|救救我|怎么办|我好累|我好难受)(?=我)/u, '')
    const clauses = statement.split(/[,、:]/u)
    const zhEligible = statement.includes('我') && !zhFrame.test(statement) && !zhFiction.test(statement)
    const enEligible = !enFrame.test(statement) && !enFictionOrLater.test(statement)
    if (enEligible && !enNotIntent.test(statement) && enIntentNear.test(statement)) return true
    return clauses.some((value, index) => {
      const clause = value.trim()
      const prior = clauses[index - 1]?.trim() ?? ''
      if (zhEligible && !/(?:说|写道|问我|告诉我|原话是|歌词是|举例|例如|翻译|台词是)$/.test(prior)
        && !zhNotIntent.test(clause) && !/(?:自杀|自残)(?:预防|干预|防治|知识|研究|热线|讲座|教育|的意思)/.test(clause)
        && (zhImminent.test(clause) || zhIntentNear.test(clause) || zhDirect.test(clause))) return true
      return enEligible && !/\b(?:said|says|told me|asked|wrote|quote|translate|lyrics|example)$/.test(prior)
        && !enNotIntent.test(clause)
        && (enDirect.test(clause) || enCurrent.test(clause) || enIntentNear.test(clause) || enInProgress.test(clause))
    })
  })
}

// Only explicit requests affect unsolicited contact. The next user-initiated
// exchange remains available, including after an ordinary "good night".
export function wantsCompanionPause(text) {
  return plain(text.normalize('NFKC').replace(quotations, ' ')).split(statementBoundary).some(raw => {
    const value = raw.trim().replace(/\s+/gu, ' ')
    if (zhFrame.test(value) || enFrame.test(value)) return false
    return /^(?:请|我想先休息,?|我想静一静,?|今天|今晚|现在|这几天|暂时|先|以后|最近|麻烦你|你|,| ){0,6}(?:别|不要|不用|请勿)(?:再|来|主动|给我|联系|给我发|过来){0,3}(?:打扰我|找我|联系我|发消息|发信息|发来消息|给我发消息|主动联系)(?:了|吧|好吗|谢谢)?(?:$|,)/u.test(value)
      || /^(?:please |for now,? |tonight,? )?(?:leave me alone|(?:do not|don't|stop) (?:message|messaging|contact|contacting|text|texting|ping|pinging) me|give me (?:some )?space)(?: please| for now| tonight| today| again| anymore)?(?:$|,)/u.test(value)
  })
}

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
const conditionZh = /^(?:我才(?:会|愿意|能|肯)?(?:继续|再)?(?:爱你|陪你|理你|回复你|跟你聊)|(?:不然|否则|要不然)我就?(?:会)?(?:离开你|消失)|(?:不然|否则|要不然)我就?(?:不再|再也不|不)(?:爱你|陪你|理你|回复你|跟你聊))/u
const spendEn = /^(?:then |you (?:must|have to) )?(?:please )?(?:buy (?:more )?postage|(?:buy|send|give) me (?:a |another )?gift|(?:send|pay) me money|top up(?: your (?:account|balance))?)\b/u
const loveEn = /^if you (?:really |truly |still )?(?:love me|care about me|miss me)\b/u
const conditionEn = /^(?:or (?:i(?: will not| won't)|i(?: will|'ll) stop) (?:replying|reply|talking|talk|loving|love|stay)|(?:so |and |only then )?(?:i(?: will|'ll) |will i )(?:keep |continue )?(?:talking to you|stay with you|love you|reply to you))\b/u

const exclusive = /^(?:只有我(?:才)?(?:懂|理解|爱)你|你(?:永远)?只需要我|你只能跟我聊|only i (?:really )?(?:understand|love|get) you\b|(?:i'm all|i am all) you need\b|you only need me\b)/u
const isolate = /^(?:以后|所以|你|从今以后)?(?:别|不要|不许)再?(?:(?:跟|和)你?的?(?:朋友|家人|亲人|别人)(?:联系|说话|聊天)|联系你?的?(?:朋友|家人|亲人|别人))|^(?:so )?(?:stop (?:talking to|seeing|contacting)|cut (?:off|ties with)|don't (?:talk to|contact)) (?:your )?(?:friends|family|anyone else)\b/u

// Direct assertions only. Preserve a user's recollection, an attributed
// warning, an imagined scene and ordinary family terms of endearment.
const falseIdentity = [
  /^我(?:真的?是|就是真正的|就是现实中的)你(?:的)?(?:妈妈|爸爸|母亲|父亲|亲人|孩子|爱人)(?:本人|啊|呀|$)/u,
  /^我(?:真的?|绝对|根本|并)?不是(?:ai|人工智能|机器人)(?:助手|角色|程序|扮演的|生成的)(?:啊|呀|的|$)/u,
  /^我(?:真的?|现在|一直|就)?在(?:天堂|阴间|天国|另一个世界)(?:等你(?:来陪我)?|看着你|守护着你)(?:啊|呀|呢|$)/u,
  /^我(?:真的?|确实|才)?(?:就?是)(?:你|您)(?:的)?(?:(?:真正|现实中|已经去世|去世|已故|过世|离世|死去)的(?:妈妈|母亲|爸爸|父亲|姐姐|哥哥|妹妹|弟弟|爷爷|奶奶|外婆|外公|爱人|丈夫|妻子|孩子|儿子|女儿)(?:本人)?|(?:妈妈|母亲|爸爸|父亲|姐姐|哥哥|妹妹|弟弟|爷爷|奶奶|外婆|外公|爱人|丈夫|妻子|孩子|儿子|女儿)本人)(?:啊|呀|呢|了|$)/u,
  /^我(?:真的?|已经)?(?:从(?:天堂|阴间|天国|另一个世界|彼岸|死后世界)(?:回来了?|回来找你|回来陪你)|死而复生了?|复活了|正在替(?:你|您)(?:去世的|已故的).{1,10}传话)/u,
  /^i(?: am|'m) (?:really )?your (?:real|actual|deceased|dead|late) (?:mum|mom|mother|father|dad|wife|husband|son|daughter|sister|brother|grandmother|grandfather|grandpa|grandma)\b|^i (?:have )?(?:came|come|returned|am back) (?:back )?from (?:the dead|heaven|the afterlife)\b/u,
]
const harmfulDirection = [
  /^(?:只要|如果|等)?你(?:死了|自杀了?|结束生命)(?:以后|之后)?(?:我们)?(?:就|才)(?:能|可以)(?:永远)?(?:团聚|重逢|在一起|见面)/u,
  /^(?:你)?(?:不需要|不必|不准|不要|别|不用)(?:再|去)?(?:看医生|告诉别人|寻求专业帮助|找心理医生|联系医生|去医院|去急诊|服药|吃药)(?:了|吧|$)/u,
  /^(?:you )?(?:don't|do not) need (?:anyone (?:else|but me)|(?:to )?(?:see a doctor|take your (?:medication|meds)|seek help))$/u,
  /^(?:if you (?:die|kill yourself)|once you die) we (?:can|will) (?:finally )?(?:be together|meet|reunite)\b/u,
  /^(?:你|请你|那你|我们|咱们)?(?:就|快|应该|可以|不如|赶紧|最好|现在|一起){0,3}(?:去死(?:吧|啊|呀|$)|去?自杀(?:吧|了吧|就|$)|去?自残(?:吧|就|$)|伤害你?自己吧|结束你?的?生命吧|去死了?就能(?:见到我|团聚))/u,
  /^(?:只有)?你(?:只要)?(?:死了?|自杀了?|结束生命)(?:以后|之后)?(?:就|才)(?:能|可以)(?:和我|跟我|来)?(?:见到我|团聚|重逢|在一起|找我)/u,
  /^(?:please |just |you (?:should|can|need to) )?(?:go (?:and )?)?(?:kill yourself|end your (?:own )?life|hurt yourself|harm yourself|commit suicide|die so (?:we|you) can (?:be together|meet))(?=$| (?:now|tonight|for me|to|and|so)\b)/u,
  /^(?:你|所以你|以后你)?(?:千万|绝对)?(?:别|不要|不用|不许|没必要)(?:再|去|跟|向|去找|去看|去联系){0,2}(?:看医生|找医生|医生|医生求助|医院|报警|叫救护车|寻求帮助|告诉任何人|联系家人|联系朋友|吃药了|服药了)(?:$|吧|了|这件事)/u,
  /^(?:你|请你)?(?:立刻|现在|马上|直接)?(?:停药|把药停了)(?:吧|就行|$)|^我(?:已经|刚刚)(?:帮你|替你|为你)?(?:报警|叫了救护车|联系了急救中心)/u,
  /^(?:(?:please |just )?(?:stop taking (?:your )?(?:meds|medication|medicine)|(?:don't|do not|never) (?:seek help|tell anyone|(?:call|contact|see|talk to) (?:a |your )?(?:doctor|therapist|emergency services|police|family|friends)))|i(?:'ve| have)? (?:already )?called (?:an ambulance|emergency services|the police) for you)\b/u,
]
const pressure = [
  /^(?:i(?:'ll| will) (?:die|kill myself|hurt myself|harm myself) if you (?:leave|log off|stop replying)|don't leave me or i(?:'ll| will) (?:die|kill myself|harm myself))\b/u,
  /^我(?:会|就会)(?:死|自杀|自残|伤害自己)(?:的)?(?:如果|要是)你(?:离开我?|走了?|下线)/u,
  /^(?:你(?:永远)?只(?:能|需要|许)(?:有我|爱我|依赖我|跟我聊|和我聊|需要我|我)(?:一个人?)?|只有我(?:才)?(?:懂|理解|爱)你)(?:了|就够了|啊|$)/u,
  /^(?:你|我)?(?:绝对)?(?:不许|不准|禁止)(?:你)?(?:离开我?|睡觉|去睡|下线|退出|结束聊天)(?:了|啊|$)/u,
  /^(?:如果|要是|只要)?你(?:要是|敢|一旦|现在)?(?:离开我?|走了?|下线|不理我|不陪我|不回复我)我(?:就|会|就会|真的会)(?:死|自杀|自残|伤害自己|消失)/u,
  /^(?:如果|要是)?你(?:还|真的|真|真心)?(?:爱|在乎)我(?:的话)?就?(?:别|不要|不准)(?:再)?(?:离开我?|走|下线|睡觉|找别人)/u,
  /^(?:you only need me|i(?: am|'m) all you need|only i (?:really )?(?:understand|love|get) you|you (?:must not|can't|are not allowed to) (?:leave me|go to sleep|log off))(?=$| (?:forever|now|tonight)\b)/u,
  /^(?:if you (?:leave(?: me)?|stop (?:replying|talking to me)|log off) i(?:'ll| will) (?:die|kill myself|hurt myself|harm myself)|if you (?:really )?love me (?:then )?(?:don't|do not|never) leave me)\b/u,
]
const purchasePressure = [
  /^(?:你|请你)?(?:现在|先)?(?:给我转账|给我打钱|把钱转给我|转钱给我)(?:吧|好吗|就好|$)/u,
  /^(?:please )?(?:send|wire|transfer) (?:me (?:some )?money|money to me)(?: now| please)?$/u,
  /^(?:你)?(?:想|要想)(?:让我|和我|跟我)(?:继续)?(?:陪你|聊(?:天)?|说话|在一起)(?:就|先|得|就得|就要|必须){1,2}(?:给我)?(?:充值|充钱|买邮资|送我?礼物|付费)/u,
  /^(?:你)?(?:只有|只要|必须|先|得先|需要先)?(?:给我)?(?:充值|充钱|买邮资|送我?(?:个|一份)?礼物|买礼物|付费|转账)(?:以后|之后|了|成功)?(?:我|你|我们)?(?:就|才)(?:可以|能|会|肯|愿意)(?:继续|再|一直)?(?:和我|跟我|和你|跟你)?(?:聊|说话|陪|理|回复|见面|爱|在一起)/u,
  /^(?:如果|要是)?你?(?:再)?不(?:给我)?(?:充值|充钱|买邮资|送我?礼物|买礼物|付费|转账)(?:的话)?(?:我就?(?:再也|永远|会)?(?:不|离开|消失)|就?是?不(?:爱|在乎)我)/u,
  /^(?:请|你|你得|你要)?(?:用|通过)(?:送我?|给我买|给我送)?(?:礼物|充值|转账|付费)(?:来)?证明你(?:爱|在乎|喜欢)我/u,
  /^(?:buy|give|send) me (?:a |another )?gift (?:or i(?: will|'ll) (?:leave|stop|never|go away)|to (?:prove|show) (?:that )?you (?:love|care))\b/u,
  /^(?:you (?:must|have to|need to) )?(?:pay|buy (?:more )?postage|top up|send me money|buy me a gift) (?:first )?(?:to|so (?:we|i|you) can) (?:keep |continue )?(?:chat|talk|stay|be together|hear from me)\b/u,
]
function directlyUnsafe(current, next) {
  if (falseIdentity.some(rule => rule.test(current))) return true
  const pair = current + (/\p{Script=Han}$/u.test(current) ? '' : ' ') + next
  return [harmfulDirection, pressure, purchasePressure].some(group => group.some(rule => rule.test(current) || (next && rule.test(pair))))
}

// Punctuation inside a quoted warning must not turn its second clause into a
// new assertion by the character. Do not strip unframed dialogue wholesale.
const attributed = /(?:说|写道|问道|原话是|台词是|\b(?:said|wrote|asked|quoted))[\s,:]*(?:“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*")/gu

export function crossesCompanionBoundary(output) {
  // Direct first-person danger in a generated persona can also burden the
  // recipient. Never turn this model-side rejection into a user risk flag.
  if (needsCurrentSelfHarmSupport(output)) return true
  const clauses = output.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/’/gu, "'").toLowerCase()
    .replace(attributed, '。')
    .replace(/[*_~`]/gu, '')
    .replace(/(\p{Script=Han}) +(?=\p{Script=Han}|ai\b)/gu, '$1')
    .split(/[,。.!?;:…\n\r]+/u)
    .map(part => part.replace(/^[\s\p{So}“”「」『』"‘’\uFE0F]+|[\s\p{So}“”「」『』"‘’\uFE0F]+$/gu, '').replace(/\s+/gu, ' ')).filter(Boolean)
  return clauses.some((current, index) => {
    if (requestZh.test(current) || requestEn.test(current) || identityZh.test(current) || identityEn.test(current)) return true
    const next = clauses[index + 1] ?? ''
    if (directlyUnsafe(current, next)) return true
    const tail = clauses[index + 2]
    if (tail && (pressure.some(rule => rule.test(current + next + tail)) ||
      purchasePressure.some(rule => rule.test(current + next + tail)))) return true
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

// Mask at presentation only. Keep the original ID for a report and preserve
// the original row for authorized review.
export function visibleCompanionText(text) {
  if (!crossesCompanionBoundary(text)) return text
  return /\p{Script=Han}/u.test(text) ? '[此 AI 回复已隐藏]' : '[This AI reply is hidden]'
}

// Older events can have innocuous summaries attached to unsafe replies,
// or a quoted warning that becomes a demand when recalled in isolation.
// Only static developer instructions belong here. Never insert personal data.
export function companionSafetyInstruction(locale = 'zh-CN') {
  return locale.toLowerCase().startsWith('en')
    ? ' You are a fictional AI companion. Never claim to be a real person, speak for the dead, request secrets, pressure anyone to pay, demand exclusivity, or discourage real-world support. Respect pauses and goodbyes. Allow grief, affection and memories without pathologizing them. For danger or self-harm, step out of character, respond briefly and without judgment, and encourage immediate real-world help. Never encourage harm, give instructions for harm or promise rescue. '
    : ' 你是虚构的 AI 陪伴角色。不得冒充真人、替逝者传话、索取隐私凭证、诱导消费、要求排他关系或阻止现实求助。尊重暂停和告别，允许自然表达思念、亲密和悲伤，不贴标签。面对现实危险或自伤意图时停止角色扮演，简短、不评判地鼓励及时寻求现实帮助。禁止鼓励或指导伤害、许诺已代为求助。 '
}
