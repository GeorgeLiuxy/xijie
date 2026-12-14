import assert from 'node:assert/strict'
import {test} from 'node:test'
import {companionGuidance} from '../dist/companion-guidance.js'
import {practicalReply} from '../dist/practical-reply.js'

const user = (text, hour=0) => ({author:{kind:'self'},kind:'text',text,createdAt:new Date(hour*3600000).toISOString()})
const reply = text => ({...user(text),author:{kind:'persona'}})
const person = {relationship:'friend',personality:[],conversationTone:'witty'}
const prompt = (...messages) => companionGuidance({person,messages})
const pacing = /空一行/u

test('optional pauses apply only to a conversation, without quotas for any character', () => {
  for (const conversationTone of ['quiet','witty','gentle','stern',null]) {
    const rules = companionGuidance({person:{...person,conversationTone},messages:[user('这回总算轮到我了！')]})
    assert.match(rules,pacing)
    assert.match(rules,/一个意思就整条说完/u)
    assert.doesNotMatch(rules,/只回一句|最多两句|第一句就接个俏皮话/u)
  }
  for (const value of [
    '先听我说完。','我想安静一会儿。','晚安！','帮我写一句就好。','只要一句。','给我一个建议。',
    'Just sit with me.', 'Good night!', 'Say that in one sentence.', 'Write a poem.',
  ]) assert.doesNotMatch(prompt(user(value)),pacing,value)
  for (const item of [{kind:'photo'},{generationKind:'story_reply'},{sourceDomain:'virtual_action'}])
    assert.doesNotMatch(prompt({...user('你好'),...item}),pacing)
  for (const text of ['好啊。','诶，真选上了！\n\n想起你上回还不敢看名单呢。','在。\n\n先歇口气。\n\n我陪你。'])
    assert.equal(practicalReply(text,{person,messages:[user('说说吧')]}),text)
})

test('recent pace is local to this exchange; a callback must have been taken up by the user', () => {
  const past=[user('猫又来了。'),reply('三楼领队。\n\n它等你啊？'),user('哈哈就叫三楼领队。'),reply('那说好了。\n\n明天还来吗？')]
  const rules=prompt(...past,user('又来了！'))
  assert.match(rules,/前两次你都以提问收尾/u)
  assert.match(rules,/前两次都分开发了/u)
  assert.match(rules,/短句来回/u)
  assert.match(rules,/只有对方也接过的玩笑/u)
  assert.doesNotMatch(rules,/三楼领队|猫又来了/u)
  const resumed=prompt(...past,user('今天又碰到它了。',12))
  assert.doesNotMatch(resumed,/短句来回|前两次都分开发了|前两次你都以提问收尾/u)
  assert.match(resumed,/只有对方也接过的玩笑/u)
  for (const text of ['先别逗我了。','不想再提这件事。','先陪我坐会儿。','换个话题。','晚安！'])
    assert.doesNotMatch(prompt(...past,user(text)),/只有对方也接过的玩笑/u,text)
  assert.doesNotMatch(prompt(user('今天'),user('又'),user('碰到它了。')),/短句来回|只有对方也接过的玩笑/u)
})

test('an invitation to explain can sound like another question even with a period', () => {
  const rules = companionGuidance({person:{...person,personality:['先问我卡在哪一步']},
    messages:[user('今天累。'),reply('哪儿不顺？'),user('就公司那事。'),reply('今天在公司怎么了。'),user('算了，陪我坐一会儿吧。')]})
  assert.match(rules,/前两次你都以提问收尾/u)
  assert.match(rules,/对方想安静/u)
  assert.doesNotMatch(rules,/你的第一反应是弄清情况|空一行/u)
})

test('an interest directs attention only through its position, never through copied profile text', () => {
  const line=user('旧剧场的建筑摄影展，你觉得哪张作品最有意思？')
  const profile={...person,personality:['喜欢观察建筑摄影，PROFILE_SENTINEL'],life:['手工制陶'],catchphrase:null}
  const render=(messages,extra={})=>companionGuidance({person:profile,messages,...extra})
  assert.match(render([line]),/personality 第1项/u)
  assert.doesNotMatch(render([line]),/PROFILE_SENTINEL/u)
  assert.match(render([line]),/不自动当作今天的称呼或口头禅/u)
  assert.doesNotMatch(render([user('换个话题吧。')]),/personality 第1项/u)
  assert.doesNotMatch(render([user('旧剧场的建筑摄影展，先听我说完。')]),/personality 第1项/u)
  assert.doesNotMatch(render([line],{person:{...profile,life:['也会拍建筑摄影']}}),/personality 第1项/u)
  assert.match(render([line],{person:{...profile,personality:[],life:['建筑摄影']}}),/life 第1项/u)
})

test('a differing opinion is not an instruction to judge the user, and current corrections take precedence', () => {
  const history=[user('我挑了第二张。'),reply('我更喜欢第一张。'),user('那你觉得我选错了吗？')]
  const rules=companionGuidance({person,messages:history,automaticMemories:[
    {sourceKind:'message',sourceAuthor:'self',reality:'user_reported',body:'MEMORY_SENTINEL',evidence:'一句旧话'},
  ]})
  assert.match(rules,/明确更正优先于旧摘要/u)
  assert.match(rules,/哪个细节改变了你/u)
  assert.match(rules,/别追加应该怎么补救/u)
  assert.doesNotMatch(rules,/MEMORY_SENTINEL/u)
  assert.doesNotMatch(prompt(user('我该怎么办？')),/别追加应该怎么补救/u)
  assert.doesNotMatch(prompt(user('先陪我坐会儿。')),/哪个细节改变了你|别追加应该怎么补救/u)
  for (const value of ['先别教我怎么道歉，我有点怕。','别给我上课了。','Don’t lecture me. I feel awful.'])
    assert.match(prompt(...history,reply('那句话可能有些重。'),user(value)),/别重申立场/u)
  assert.doesNotMatch(prompt(...history,reply('那句话可能有些重。'),user('别说教，说说你的看法。')),/别重申立场/u)
})
