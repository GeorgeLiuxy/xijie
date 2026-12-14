import assert from 'node:assert/strict'
import { test } from 'node:test'
import { replyDirection } from '../dist/reply-direction.js'
import { practicalReply } from '../dist/practical-reply.js'

const user = text => ({ kind: 'text', author: { kind: 'self' }, text })
const persona = text => ({ ...user(text), author: { kind: 'persona' } })

test('a change of mind, a specific question and a request for silence take precedence in either language', () => {
  const examples = [
    ['帮我想办法。等等，先别给我建议。', 'listen'],
    ['先别给我建议。现在我想听听你的建议。', 'help'],
    ['别问我原因，直接给我一个建议。', 'help'],
    ['我只想吐槽一下。', 'acknowledge'],
    ['我想安静一会儿。', 'quiet'],
    ['I’m not asking for advice.', 'listen'],
    ['I don’t want advice. Can you just listen?', 'acknowledge'],
    ['Please just listen. Actually, what would you do?', 'help'],
    ['I could use some advice. Actually, no advice today.', 'listen'],
    ['Can we work it out together?', 'help'],
    ['No questions, please.', 'listen'],
    ['No need to reply.', 'quiet'],
  ]
  for (const [text, expected] of examples) assert.equal(replyDirection([user(text)]), expected, text)
})

test('quotations, third parties, outcomes and unspoken feelings do not establish a request or invite celebration', () => {
  const neutral = [
    '把“给我点建议”翻译成英文。', '朋友说「先听我说完。」', '如果我说别问我原因呢？',
    '她想听你的建议。', '她很开心。', '方案终于通过了。', '我并不开心。', '我真开心吗？',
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
