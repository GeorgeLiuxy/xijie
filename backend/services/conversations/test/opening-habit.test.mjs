import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chatReplyStyle, openingHabit } from '../dist/person-reply-style.js'
import { practicalReply } from '../dist/practical-reply.js'

test('recognizes a complete habit in the applicable setting, including an explicit refusal to press', () => {
  for (const entry of [
    '我没说完时从不问原因。', '她平时会先听我说完。', '先听完', '等我说完', '不追问',
    'She usually listens first.', 'Waits for me to finish.', 'He never presses for details.',
  ]) assert.equal(openingHabit([entry]), 'listen', entry)
  for (const entry of [
    '我遇到困难时习惯先问卡在哪一步。', '习惯先问我一个问题。', '先问我卡在哪里',
    '她通常先问一个具体问题。', 'Usually asks one question.', 'They usually ask one practical question.',
  ]) assert.equal(openingHabit(['喜欢画画', entry]), 'ask', entry)
})

test('does not assign someone else’s behavior or a different audience to this conversation', () => {
  for (const entry of [
    '我习惯先问一个问题。', '我遇到困难时，我习惯先问卡在哪一步。', '我的同事通常会先听我说完。',
    '她对客人通常先问一个问题。', '她通常先问我妹妹。', '他平时先听完别人的意见。',
    '她说，先听我说完。', '他问我：“你通常先问一个问题吗？”',
    'I usually ask one question.', 'My sister usually listens first.', 'She always asks a coworker.',
    'He usually asks one question at work.', 'They often say “She listens first.”',
  ]) assert.equal(openingHabit([entry]), undefined, entry)
})

test('keeps negation, qualifications and conflicting entries intact in either order', () => {
  for (const entry of [
    '他不习惯先问我问题', '她从来不会先听我说完。', '她通常先问我，但我难过时只听。',
    '她有空时习惯先问一个问题。', '如果她先听我说完，我就愿意说。', '以前先问我，现在不问了。',
    'She rarely listens first.', 'She never listens first.', 'She usually asks one question unless I’m upset.',
    'When she’s at work, she always asks one question.', 'She listens first but only on weekends.',
  ]) assert.equal(openingHabit([entry]), undefined, entry)
  for (const pair of [
    ['先听我说完', '先问我卡在哪里'], ['先问我一个问题', '现在不再先问我问题'],
    ['He usually listens first.', 'He no longer listens first.'],
  ]) {
    assert.equal(openingHabit(pair), undefined)
    assert.equal(openingHabit([...pair].reverse()), undefined)
  }
})

test('ambiguous traits neither impose an opening nor trim a follow-up in post-processing', () => {
  const person = { personality: ['她对客人通常先问一个问题。'], relationship: '朋友' }
  const messages = [{kind: 'text', author: {kind: 'self'}, text: '我把海报印错了。'}]
  assert.doesNotMatch(chatReplyStyle(person, messages), /你的第一反应是/u)
  const answer = '印错的是哪一行？还能改正吗？'
  assert.equal(practicalReply(answer, {person, messages}), answer)
})
