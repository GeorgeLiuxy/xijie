import assert from 'node:assert/strict'
import { test } from 'node:test'
import { roleVoice } from '../src/mobile/roleVoice.ts'

test('existing relationships select a speaker without using a real name or pitch as gender', () => {
  for (const relation of ['父亲', '爸爸', '外公', '爷爷', '弟弟', '丈夫', ' GrandPa ', 'dad', 'Son']) {
    assert.equal(roleVoice({ relation }).voice, 'male')
  }
  for (const relation of ['母亲', '妈妈', '奶奶', '外婆', '女儿', '姐姐', '妻子', 'grandmother', 'Mom']) {
    assert.equal(roleVoice({ relation }).voice, 'female')
  }
  assert.equal(roleVoice({ relation: '兄弟姐妹', name: '哥哥' }).voice, 'male')
  assert.equal(roleVoice({ relation: '母亲', name: '爸爸' }).voice, 'female')
  for (const name of ['阿远', '朋友', '爸爸的朋友', 'Madison', '孩子', '伴侣', '老师']) {
    assert.equal(roleVoice({ name, realName: '爸爸', calledMe: '儿子', voiceTimbre: 'deep' }).source, 'default')
  }
})

test('manual voice overrides automatic selection per role and does not change the chosen style', () => {
  const a = { relation: '父亲', readingVoice: 'female', voiceTimbre: 'deep' }
  const b = { relation: '奶奶', readingVoice: 'male', voiceTimbre: 'bright' }
  assert.deepEqual(roleVoice(a), { voice: 'female', timbre: 'deep', source: 'manual' })
  assert.deepEqual(roleVoice(b), { voice: 'male', timbre: 'bright', source: 'manual' })
  assert.equal(roleVoice({ ...a, readingVoice: 'auto' }).voice, 'male')
  assert.equal(roleVoice({ ...b, readingVoice: 'auto' }).voice, 'female')
  assert.equal(roleVoice(a).voice, 'female')
})

test('automatic style follows remembered age without changing the selected speaker', () => {
  for (const [age, timbre] of [['child', 'bright'], ['youth', 'bright'], ['adult', 'warm'], ['elder', 'deep']]) {
    assert.deepEqual(roleVoice({ age, relation: '表哥' }), { voice: 'male', source: 'relationship', timbre })
    assert.deepEqual(roleVoice({ age, name: '表妹' }), { voice: 'female', source: 'relationship', timbre })
    assert.deepEqual(roleVoice({ age, relation: '朋友', readingVoice: 'male' }), { voice: 'male', source: 'manual', timbre })
    assert.equal(roleVoice({ age }).source, 'default')
  }
  assert.deepEqual(roleVoice(), { voice: 'female', source: 'default', timbre: 'warm' })
})

test('complete year spans take precedence over broad relationship age defaults', () => {
  for (const [years, timbre] of [
    ['1938 — 2021', 'deep'], ['1962–2022', 'deep'], ['1996 年至 2020 年', 'bright'],
    ['1952-2001', 'warm'], ['1970 to 2000', 'warm'], ['1980～2009', 'bright'],
  ]) {
    assert.equal(roleVoice({ age: 'elder', years, relation: '父亲' }).timbre, timbre)
  }
  for (const years of ['1938', '03-15', '约1998年', '2008—1992', '1996—2999', '1730-2000', '2014年到北京']) {
    assert.equal(roleVoice({ age: 'adult', years }).timbre, 'warm')
  }
})

test('explicit style including warm survives age edits, resetting to auto recomputes it', () => {
  for (const voiceTimbre of ['warm', 'bright', 'deep']) {
    const saved = JSON.parse(JSON.stringify({ relation: '父亲', readingVoice: 'auto', voiceTimbre, age: 'elder' }))
    assert.equal(roleVoice(saved).timbre, voiceTimbre)
    assert.equal(roleVoice({ ...saved, years: '2000-2012', readingVoice: 'female' }).timbre, voiceTimbre)
    assert.equal(roleVoice({ ...saved, voiceTimbre: null }).timbre, 'deep')
    assert.equal(roleVoice({ ...saved, years: '2000-2012', voiceTimbre: null }).timbre, 'bright')
  }
})
