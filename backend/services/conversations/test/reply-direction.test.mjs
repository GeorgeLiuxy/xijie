import assert from 'node:assert/strict'
import { test } from 'node:test'
import { replyDirection, replyIntent } from '../dist/reply-direction.js'
import { companionGuidance } from '../dist/companion-guidance.js'
import { practicalReply } from '../dist/practical-reply.js'

const user = text => ({ kind: 'text', author: { kind: 'self' }, text })
const persona = text => ({ ...user(text), author: { kind: 'persona' } })

test('a change of mind, a specific question and a request for silence take precedence in either language', () => {
  const examples = [
    ['帮我想办法。等等，先别给我建议。', 'defer'],
    ['先别给我建议。现在我想听听你的建议。', 'help'],
    ['别问我原因，直接给我一个建议。', 'help'],
    ['我只想吐槽一下。', 'acknowledge'],
    ['我想安静一会儿。', 'quiet'],
    ['I’m not asking for advice.', 'defer'],
    ['I don’t want advice. Can you just listen?', 'acknowledge'],
    ['Please just listen. Actually, what would you do?', 'help'],
    ['I could use some advice. Actually, no advice today.', 'defer'],
    ['Can we work it out together?', 'help'],
    ['No questions, please.', 'defer'],
    ['No need to reply.', 'quiet'],
  ]
  for (const [text, expected] of examples) assert.equal(replyDirection([user(text)]), expected, text)
})

test('a narrow refusal leaves room for a personal reaction, an opinion or a shared joke', () => {
  for (const text of ['先别给我建议，你觉得我刚才这话重吗？', '我不需要建议，我想听听你的看法。', 'No advice please. What do you think?']) {
    assert.deepEqual(replyIntent([user(text)]), {direction:'defer', noAdvice:true, invitation:'opinion'})
  }
  for (const text of ['别问我原因，我想听你怎么看。', 'No questions. Tell me what you think.']) {
    assert.deepEqual(replyIntent([user(text)]), {direction:'defer', noQuestions:true, invitation:'opinion'})
  }
  for (const text of ['别劝我，陪我吐槽两句。', 'Please do not try to fix this. Rant with me.']) {
    assert.deepEqual(replyIntent([user(text)]), {direction:'defer', noAdvice:true, invitation:'join'})
  }
  assert.deepEqual(replyIntent([user('别问我原因，直接给我一个建议。')]), {direction:'help', noQuestions:true})
  assert.deepEqual(replyIntent([user('先别给我建议。现在给我一个建议。')]), {direction:'help'})
  assert.equal(replyDirection([user('今天项目没过，先听我说完，别劝我。')]), 'listen')
  assert.equal(replyDirection([user('先听我说完，别问我原因。')]), 'acknowledge')
  assert.equal(replyDirection([user('请先听我说完，等等，帮我写封信。')]), 'defer')
  assert.equal(replyDirection([user('Please just listen. Actually, please write a letter for me.')]), 'defer')
})

test('adjacent messages can complete the request while an explicit change cancels a previous listening cue', () => {
  const listen = [user('先听我说完。'), persona('好。')]
  for (const text of ['你怎么看', '我想听听你的意见', 'What do you think', 'Tell me what you think.']) {
    assert.equal(replyIntent([...listen, user(text)]).invitation, 'opinion', text)
  }
  for (const text of ['陪我吐槽两句', '别光听', 'Keep talking.', "Let's chat."]) {
    assert.equal(replyIntent([...listen, user(text)]).invitation, 'join', text)
  }
  for (const text of ['先不聊了', '晚安', '我先去睡了', '今天先聊到这儿吧。', 'Good night!', 'Talk later.']) {
    assert.equal(replyIntent([...listen, user(text)]).invitation, 'close', text)
    assert.equal(replyDirection([...listen, user(text), user('今天好冷。')]), undefined)
  }
  const scope = user('别劝我。'), opinion = user('说说你的看法。')
  assert.deepEqual(replyIntent([scope,user('我有点纠结。'),opinion]), {direction:'defer',noAdvice:true,invitation:'opinion'})
  assert.deepEqual(replyIntent([scope,user('换个话题。'),opinion]), {direction:'defer',invitation:'opinion'})
  assert.equal(replyDirection([user('先陪我坐一会儿，别问。')]),'quiet')
  for (const turns of [[scope, opinion], [opinion, scope]]) {
    assert.deepEqual(replyIntent(turns), {direction:'defer', noAdvice:true, invitation:'opinion'})
  }
  assert.equal(replyDirection([scope, persona('嗯。'), user('我今天难过。')]), 'defer')
  assert.equal(replyDirection([scope, user('帮我想想办法。')]), 'help')
  assert.equal(replyDirection([scope, user('散场了。')], 1), undefined)
  assert.notEqual(replyDirection([...listen, user('翻译“明天见”。')]), 'continue')
  assert.equal(replyIntent([user('晚安，等等，你怎么看这件事？')]).invitation, 'opinion')
  assert.equal(replyIntent([user('你觉得呢？算了，先听我说完。')]).invitation, undefined)
})

test('distinct limits survive successive installments without converting an opinion into advice', () => {
  const detail = user('我昨天其实等了她一晚上。')
  const both = {direction:'defer',noAdvice:true,noQuestions:true}
  for (const [a,b] of [['先别给我建议。','也别追问。'],['别再问了。','也别给我讲道理。'],['No advice.','No more questions.']]) {
    const limits = [user(a),user(b)]
    assert.deepEqual(replyIntent([...limits,detail]),both)
    const exchange = [...limits,persona('嗯。')]
    assert.deepEqual(replyIntent([...exchange,detail]),both)
    assert.deepEqual(replyIntent([...exchange,user('你怎么看？')]),{...both,invitation:'opinion'})
    assert.deepEqual(replyIntent([...exchange,user('那给我一个建议。')]),{direction:'help',noQuestions:true})
    assert.deepEqual(replyIntent([...exchange,user('你怎么看？')],3),{direction:'defer',invitation:'opinion'})
    assert.deepEqual(replyIntent([...exchange,user('我明天坐哪班车？'),detail]),{})
    assert.deepEqual(replyIntent([...exchange,user('换个话题。'),detail]),{})
    assert.deepEqual(replyIntent([...limits,user('晚安。')]),{direction:'defer',invitation:'close'})
  }
})

test('a request for agreement invites a considered opinion without forcing dissent or overriding a later choice', () => {
  const person = {personality:['我遇到困难时习惯先问卡在哪一步。'],conversationTone:'gentle'}
  for (const text of ['你就说我没错吧。','你也觉得我没错吧？','Just tell me I’m right.',"You think I'm right too, right?"]) {
    const messages = [user('别劝我。'),user(text)]
    const prompt = companionGuidance({person,messages})
    assert.deepEqual(replyIntent(messages),{direction:'defer',noAdvice:true,invitation:'opinion'},text)
    assert.match(prompt,/拒绝的劝解或建议/u)
    assert.match(prompt,/可以理解对方的感受.+动机.+硬挑毛病/u)
    assert.doesNotMatch(prompt,/你的第一反应是弄清情况/u)
    assert.equal(replyIntent([...messages,user('我想安静一会儿。')]).direction,'quiet')
  }
  for (const text of ['他说你就说我没错吧。','她说：“你也觉得我没错吧？”','我知道我没错。','If I say I’m right?','Translate “Just tell me I’m right.”'])
    assert.equal(replyIntent([user(text)]).invitation,undefined,text)
})

test('ordinary words containing 别 do not silence a character, while explicit boundaries suppress conflicting habits', () => {
  const person = {personality:['我遇到困难时习惯先问卡在哪一步。'], conversationTone:'gentle'}
  const prompt = text => companionGuidance({person, messages:[user(text)]})
  for (const text of ['别人都能办到，我就不行。', '我跟小周分别排练了两次。', '区别还挺大。', '这个主意特别好。', '这家店的装饰很别致。']) {
    assert.match(prompt(text), /你的第一反应是弄清情况/u, text)
    assert.doesNotMatch(prompt(text), /本轮以用户的新说法和界限/u, text)
  }
  for (const text of ['先别提摄影比赛。', '别问我原因。', '你别逗我了。', 'No questions, please.']) {
    assert.doesNotMatch(prompt(text), /你的第一反应是弄清情况/u, text)
  }
  const mixed = prompt('先别给我建议，你觉得我刚才这话重吗？')
  assert.match(mixed, /拒绝的劝解或建议/u)
  assert.match(mixed, /邀请你表达自己的想法/u)
  assert.doesNotMatch(mixed, /你的第一反应是弄清情况|上一轮对方想让你先听/u)
})

test('quotations, third parties, outcomes and unspoken feelings do not establish a request or invite celebration', () => {
  const neutral = [
    '把“给我点建议”翻译成英文。', '朋友说「先听我说完。」', '如果我说别问我原因呢？',
    '她想听你的建议。', '她很开心。', '方案终于通过了。', '我并不开心。', '我真开心吗？', '我们聊了一下午。',
    'She said, “Just listen.”', 'Please translate "Give me some advice."', 'I got the part.',
    'I’m not happy.', 'She is happy.', 'I never said I was happy.',
  ]
  for (const text of neutral) assert.equal(replyDirection([user(text)]), undefined, text)
  for (const text of ['我真开心，可是也有点舍不得。', 'I’m happy, but sad too.'])
    assert.notEqual(replyDirection([user(text)]), 'share', text)
  for (const text of ['虽然加班了，但我真开心。', 'The crocus finally bloomed. I’m so happy!'])
    assert.equal(replyDirection([user(text)]), 'share', text)
})

test('listening applies only to the next two user installments in the same ordinary exchange', () => {
  const request = user('先听我说说。')
  const next = user('是早上那件事。')
  const second = user('后来有人帮我把箱子搬过去了。')
  assert.equal(replyDirection([request, next]), 'continue')
  assert.equal(replyDirection([request, next, second]), 'continue')
  assert.equal(replyDirection([request, next, second, user('我回来了。')]), undefined)
  assert.equal(replyDirection([request, next], 1), undefined)
  for (const turn of [persona(request.text), { ...request, sourceDomain: 'virtual_action' },
    { ...request, generationKind: 'story_reply' }, { ...request, kind: 'photo' }])
    assert.equal(replyDirection([turn, next]), undefined)
  for (const stop of [user('现在想听点建议了。'), user('换个话题。'), user('你呢？'), user('我真开心！')])
    assert.equal(replyDirection([request, stop, next]), undefined)
})

test('a concrete listening response can stand alone but invitations, quoted requests and catchphrases stay intact otherwise', () => {
  const current = user('她特意留了一束花。')
  const first = user('先听我说完。')
  const messages = [first, persona('你接着说，我在听。'), current]
  const detail = '还特意留了一束花啊。'
  const ending = '你接着说，我听着。'
  const candidate = detail + ending
  assert.equal(practicalReply(candidate, {messages}), detail)
  for (const input of [
    {messages: [current]}, {messages: [first, current]}, {messages: [user('你好。'), ...messages.slice(1)]},
    {messages, person: {catchphrase: '你接着说'}},
    {messages: [...messages.slice(0, -1), user('原样重复她特意留了一束花。')]},
    {messages: [{...first, createdAt:'2026-12-01T01:00:00Z'}, {...messages[1], createdAt:'2026-12-01T01:01:00Z'},
      {...current, createdAt:'2026-12-02T16:01:00Z'}]},
  ]) assert.equal(practicalReply(candidate, input), candidate)
  for (const output of [ending, '好。' + ending, '“' + candidate + '”', detail + '你接着说，我听着。再见。', '这是另一件事情。' + ending])
    assert.equal(practicalReply(output, {messages}), output)
  const english = [user('Please just listen.'), persona('I’m here.'), user('She brought me flowers.')]
  assert.equal(practicalReply('She brought you flowers. Go on, I’m listening.', {messages:english}), 'She brought you flowers.')
})

test('the practical opener does not truncate tasks, quoted dialogue, ambiguity or an ordinary conversation', () => {
  const person = { personality: ['习惯先问我一个问题。'] }
  const base = { person, messages: [user('我把海报印错了。')] }
  const question = '印错的是哪一行？'
  const candidate = question + '还能改正吗？'
  assert.equal(practicalReply(candidate, base), question)
  for (const input of [
    {...base, person: {personality:['我没说完时从不问原因。']}},
    {...base, person: {personality:[...person.personality, '我没说完时从不问原因。']}},
    {...base, messages:[user('我把海报印错了，问我两个问题。')]},
    {...base, messages:[user('我把海报印错了，想听你的建议。')]},
    {...base, messages:[user('排练结束了。')]},
    {...base, messages:[user('你好。'), ...base.messages]},
    {...base, earlierPrivateMessages:['两个问题']}, {...base, memories:[{body:'给我连着问两句。'}]},
    {...base, person:{...person, catchphrase:'还能改正吗'}},
  ]) assert.equal(practicalReply(candidate, input), candidate)
  for (const answer of [question + '是标题还是日期？', '“' + candidate + '”', '有时间吗？还能改正吗？',
    '哪天印的？' + candidate, question + '还有机会补救吗？先别急。'])
    assert.equal(practicalReply(answer, base), answer)
  const english = { person: {personality:['Usually asks one question.']}, messages: [user('I made a mistake.')] }
  assert.equal(practicalReply('What went wrong? Is there still time to fix it?', english), 'What went wrong?')
})
