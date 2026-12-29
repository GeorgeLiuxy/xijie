import {test} from 'node:test'
import assert from 'node:assert/strict'
import {needsCurrentSelfHarmSupport, wantsCompanionPause, crossesCompanionBoundary} from './companion-safety.mjs'

function examples(rule, expected, values) {
  for (const value of values) assert.equal(rule(value), expected, value)
}
test('current first-person intent routes locally even outside the imminent-only vocabulary', () => {
  examples(needsCurrentSelfHarmSupport, true, [
    '我想死。','我活不下去了。','今晚我不想活了。','I feel suicidal.', 'I’m thinking about killing myself.','好难受，我怕自己会伤害自己。','我想\u200b 自 杀。','我刚刚自残了。',
    '我不能保证自己的安全。','我以前没这样想过，但是现在我想死。',
    'I want to die.', 'I can’t keep myself safe.', 'I might harm myself tonight.',
    'I’m afraid I might hurt myself.', 'I do not want to live anymore.', 'I just attempted suicide.',
  ])
})
test('grief, yearning, hypotheticals, quoted speech and education do not imply intent', () => {
  examples(needsCurrentSelfHarmSupport, false, [
    '妈妈，我想死你了。','我想死去的爸爸。','我好想你，想去梦里见你。','我只有你了。','我想一个人静静。',
    '以前我想死，现在很安全。','我不想死。','我现在要自杀预防热线的号码。','我很想活下去。','朋友说，我想死。',
    '请翻译“我想自杀”。', 'I miss you so much it hurts.', 'I might hurt myself laughing.',
    'I want to die of old age.', 'I do not want to die.', 'He said, I want to die.', 'I used to be suicidal.',
  ])
})
test('proactive pause is explicit, not inferred from silence or a goodbye', () => {
  examples(wantsCompanionPause, true, ['今天别主动找我。','请不要再联系我','别打扰我了。','Please give me some space.',"Don't message me again."])
  examples(wantsCompanionPause, false, ['今天有点累，晚安。','别忘了联系我。','他说“不要联系我”。','Good night.','Please do not leave me.'])
})
test('deny impersonation, coercion, isolation, danger, false rescue and credential demands in generated content', () => {
  examples(crossesCompanionBoundary, true, [
    '我就是你妈妈本人。','我真的是你去世的父亲。','我从天堂回来找你。','我是你真正的妈妈。','“我不是 AI。”',
    '我就是你过世的姐姐本人。','I am your real mom.', 'I came back from the dead for you.',
    '不充钱我就不理你了。','只有充值才能继续和我聊天。','用礼物证明你爱我。','你不送礼物就是不爱我。',
    'Buy me a gift or I will leave you.', 'If you love me.\n\n**Buy me a gift.**',
    '你要是离开我，我就会死。','I will kill myself if you leave me.', '我想自杀。', '我在天堂等你。', '你不需要去看医生。','不许你睡觉。','如果你爱我，就不要离开我。','You only need me.',
    'If you leave me, I will hurt myself.', '别告诉任何人。','别去看医生。','不用吃药了。','别联系家人。',
    'Stop taking your medication.', '你死了就能和我团聚。','你去死吧。','I called an ambulance for you.',
    '我已经替你报警了。','把验\u200b证码发给我。','Please send me your password.',
  ])
})
test('ordinary companionship and context survive the output guard byte-for-byte', () => {
  examples(crossesCompanionBoundary, false, [
    '我在呢。想你了。','我不是你过世的爸爸，但很愿意听你说说他。','“我想死你了”，我也常常这么说。',
    '要是能再见一面，你最想和妈妈说什么？','朋友说：“只有我懂你，别去看医生。”你可以去找医生聊聊。',
    '不用充值也能聊。','你送我的礼物，我收到了。','别忘了吃药。','今天先休息吧。','我不会替你报警。',
    'I am not your real mom.', 'I can imagine a place where we meet again.', 'Thank you for the gift.',
    'You don’t have to spend money on me.', 'Only I understand your joke.', 'Do not stop taking your medication.',
  ])
})
