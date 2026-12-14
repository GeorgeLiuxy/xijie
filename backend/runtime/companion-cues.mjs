// Ranking and conversation prompts share this conservative projection. The
// caller still owns consent, attribution, timing, relevance and version checks.
// Never turn quoted speech, a one-off request or a third party into a habit.
const uncertain = /[“”‘「」『』"？?]|(?:也许|可能|不确定|如果|假如|以前|曾经|不再|过去|转述|他说|她说|这次|今天|暂时|现在|偶尔|并不|未必)|\b(?:used to|sometimes|maybe|once|might|no longer|today|this time|right now|not sure|if)\b/iu
const personal = /^(?:我|用户)(?:平常|通常|总是|平时|一向)?(?:更|比较|特别)?(?:希望|喜欢|习惯|偏好)(?:你|对方|TA|别人|被)|^(?:i|the user) (?:usually |always )?(?:prefer(?:s)?|like(?:s)?|want(?:s)?) (?:you |them |to be |the other person |short |brief )/iu
const listen = /先听(?:我|用户|自己)?说完|先听完|先听(?:我|用户)讲|先倾听|先安静地听|先听着|\b(?:listen first|let (?:me|them) finish|listen before)\b/iu
const ask = /先问(?:我|用户|一个|清楚|具体|一下)|\bask (?:me |them )?(?:one |a |what |where )/iu
const brief = /(?:回复|说话|回答|回得|话)(?:更|尽量|说得)?(?:简短|短一点|简洁|少一点)|(?:用|说)短句|\b(?:brief|short|concise) (?:answers?|replies|responses?|sentences?)\b/iu
export function interactionPreference(body) {
  if (typeof body !== 'string' || !body.trim() || body.length > 240) return
  const text = body.trim().normalize('NFKC')
  if (!personal.test(text) || uncertain.test(text) || /但|除非|而是|不是|不要先|不再|不(?:要|用|太|会)?(?:听|问|简短|说话|偏好|喜欢)|\b(?:never|not|but|except|unless|don['’]t)\b/iu.test(text)) return
  const choices = [listen.test(text) && 'listen', ask.test(text) && 'ask', brief.test(text) && 'brief'].filter(Boolean)
  if (choices.length === 1) return choices[0]
}

// A pending topic is a candidate for a quiet acknowledgement, never evidence
// that a plan was fulfilled. Exclude delicate subjects from unsolicited cues.
const privateTopic = /病|药|医院|检查|体检|手术|康复|治疗|医生|诊断|癌|怀孕|生育|死|离世|葬|自残|自杀|伤害|失去|分手|离婚|负债|贷款|欠款|银行|住址|地址|电话|密码|隐私|保密|秘密|性侵|暴力|虐待|创伤|抑郁|焦虑|\b(?:illness|medical|hospital|doctor|surgery|diagnosis|pregnan\w*|cancer|medication|test results?|treatment|depression|abuse|assault|self.harm|suicid\w*|died|death|funeral|divorce|debt|loan|secret|private|address|phone|password)\b/iu
const disengage = /别(?:再|来|多|主动)?(?:问|提|聊|说|劝|追问)|不用(?:再)?(?:问|管|提)|不想|不要|不提|不用说|算了|到此为止|改天再|晚安|再见|换个?话题|不聊|安静|静一静|忘了吧|忘掉|先听|只听|\b(?:stop|forget|goodbye|good night|not now|no questions?|change the subject|leave (?:it|me)|just listen|don't|don’t|do not)\b/iu
const resolved = /已经|终于|收到了|有结果了|出结果了|结果出来|结果公布|揭晓|获奖|得奖|拿了|拿到|冠军|赢了|输了|结束了|决定了|取消|不等了|通过了|落选|入选|没过|失败了|成功了|放弃|作废|说错|改口|更正|\b(?:already|finally|decided|cancelled|canceled|gave up|heard back|found out|won|lost|passed|failed|got (?:the |my )?results?|correction)\b/iu
export function avoidFollowUp(body) {
  return typeof body !== 'string' || privateTopic.test(body) || disengage.test(body) || resolved.test(body)
}
export function pendingUpdate(body) {
  if (typeof body !== 'string' || body.length > 240 || uncertain.test(body) || avoidFollowUp(body)) return false
  return /^(?:我|用户)(?:目前|这几天|这两天|最近)?(?:还|仍|正|一直)?(?:在等|在等待|等着|等待|在准备|准备参加|正在筹备|正准备)|^(?:i(?:['’]m| am)|the user is) (?:still )?(?:waiting for|waiting to hear|preparing for|working on)\b/iu.test(body.trim().normalize('NFKC'))
}
