import assert from 'node:assert/strict'
import { test } from 'node:test'
import { encounterQuestion, selectEncounter } from '../src/world/encounter-question.ts'

test('only direct questions about the character’s actual meetings open a journal', () => {
  for (const text of ['最近遇见谁了？','你有没有碰到新朋友？','今天和谁打过照面？','第一次你遇见了谁？','说说最近的偶遇吧','有啥偶遇没？','你昨天遇见什么人了吗？','Who did you meet recently?', 'Did you run into anybody?', 'Any recent encounters?', 'Tell me about your first encounter.']) {
    assert.ok(encounterQuestion(text,false),text)
  }
  for (const text of ['你好！','你最近好吗','我今天碰见了一个朋友','你觉得我今天遇见谁了','我想知道你遇到了什么问题','你希望下次遇见谁','如果再遇见他，你会怎么想？','别再提偶遇了','上次我朋友碰见谁你猜','我喜欢《偶遇》这首歌','后来呢？','Tell me a joke','If you met someone, how would it feel?','Who will you meet tomorrow?', 'I met someone today', 'How have you been?', 'What happened next?']) {
    assert.equal(encounterQuestion(text,false),undefined,text)
  }
  const now = new Date(2026,0,1,0,3)
  for (const text of ['最近碰上哪位旅人？','你昨天遇见谁了？能跟我讲讲吗？','Met anyone interesting lately?','Bump into anybody recently?']) assert.ok(encounterQuestion(text,false),text)
  assert.equal(encounterQuestion('昨天遇见谁了？',false,now).day,new Date(2025,11,31).toDateString())
  assert.equal(encounterQuestion('Did you meet anyone today?',false,now).day,now.toDateString())
})

test('follow-ups bind to the open journal, while a new topic returns to chat', () => {
  for (const [kind, texts] of Object.entries({
    older:['另一回呢？','还有别的偶遇吗？','你还遇见过什么人？','Another encounter?'],
    ending:['那后来呢？','然后发生了什么？','最后怎么样了？','And then?','How did it turn out?'],
    again:['后来你们又碰见过吗？','你们还有再见面吗？','Did you see that traveler again?'],
    identity:['那位旅人叫什么？','对方的账号呢？','What was their name?'],
    initiative:['你们是谁先提议的？','Who suggested it?'],
    place:['那次在哪儿？','Where did you meet?'],
    reaction:['你当时什么感受？','How did you react?'],
    detail:['那盏灯是什么颜色？','Did that traveler laugh?'],
  })) for (const text of texts) assert.equal(encounterQuestion(text,true)?.kind,kind,text)
  for (const text of ['你听过《偶遇》这首歌吗？','你在哪里吃饭？','最近偶遇谁了？我现在想伤害自己。','Who did you see? But I have a different question.']) assert.equal(encounterQuestion(text,true),undefined,text)
  for (const text of ['最近电影看了吗？','那你今晚想吃什么','说说你最近在忙什么','你今天开不开心？','What would you like to eat?','Later, can we talk about my work?', '明天你们还会再碰见吗？']) assert.equal(encounterQuestion(text,true),undefined,text)
})

test('later meetings require a visible link to the original pair, including on revalidation', () => {
  const row=(id,world,previousEncounterId)=>({id,world,previousEncounterId,occurredAt:'2026-11-23T10:00:00Z'})
  const root=row('root','courtyard'),other=row('other','courtyard'),child=row('child','courtyard','root'),moved=row('away','tide','root')
  const rows=[other,moved,child,root]
  assert.deepEqual(selectEncounter(rows,'courtyard',{kind:'oldest'}),{status:'found',event:root})
  const request={kind:'again',anchor:root.id}
  assert.deepEqual(selectEncounter(rows,'courtyard',request),{status:'found',event:child})
  assert.deepEqual(selectEncounter(rows.filter(x=>x!==child),'courtyard',request),{status:'no-later'})
  assert.deepEqual(selectEncounter(rows.filter(x=>x!==root),'courtyard',request,child.id),{status:'gone'})
  assert.deepEqual(selectEncounter([other,{...child,previousEncounterId:undefined},root],'courtyard',request,child.id),{status:'gone'})
  assert.deepEqual(selectEncounter(rows,'tide',request,child.id),{status:'gone'})
  assert.deepEqual(selectEncounter(rows,'courtyard',{kind:'recent'},child.id),{status:'found',event:child})
  assert.deepEqual(selectEncounter(rows,'courtyard',{kind:'recent',day:new Date(2025,0,1).toDateString()}),{status:'none'})
  assert.deepEqual(selectEncounter(rows,'tide',encounterQuestion('你在日光庭院遇见过谁？',false)),{status:'none'})
  assert.deepEqual(selectEncounter(rows,'courtyard',{kind:'older',anchor:child.id}),{status:'found',event:root})
})
