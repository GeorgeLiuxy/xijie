const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readRecords, addRecord, removeRecord } = require('../miniprogram/journal')

function device() {
  let saved = ''
  return {
    getStorageSync: () => structuredClone(saved),
    setStorageSync(_, value) { saved = structuredClone(value) },
  }
}

test('保存、重开、重复保存、删除仅作用于指定手记', () => {
  const storage = device()
  const first = { id: 'a', time: 100, text: '老院子的树' }
  const second = { id: 'b', time: 200, text: '一起散步' }
  assert.deepEqual(readRecords(storage), [])
  addRecord(storage, first)
  addRecord(storage, second)
  addRecord(storage, second)
  assert.deepEqual(readRecords(storage), [second, first])
  assert.throws(() => addRecord(storage, { ...first, text: '不同内容' }))
  removeRecord(storage, second.id)
  assert.deepEqual(readRecords(storage), [first])
})

test('空间不足和损坏的旧数据都不能覆盖已保存内容', () => {
  const storage = device()
  const original = { id: 'a', time: 100, text: '留在这里' }
  addRecord(storage, original)
  const full = { ...storage, setStorageSync() { throw new Error('quota') } }
  assert.throws(() => addRecord(full, { id: 'b', time: 101, text: '新的一篇' }))
  assert.throws(() => removeRecord(full, 'a'))
  assert.deepEqual(readRecords(storage), [original])
  storage.setStorageSync('', { unreadable: true })
  assert.throws(() => addRecord(storage, original))
  assert.deepEqual(storage.getStorageSync(), { unreadable: true })
})
