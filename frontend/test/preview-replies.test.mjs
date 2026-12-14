import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deliverPreviewReplies, settleLocalReply } from '../src/previewReplies.ts'

test('local replies survive reopening, stay in their conversation, and are delivered once', () => {
  const pending = (id, kind, at) => ({
    id, kind, time: '10:00', pendingPreviewReply: { id: id + 100, at, time: '10:01', text: 'response ' + id },
  })
  const restored = JSON.parse(JSON.stringify({
    one: [pending(1, 'me', 10), pending(2, 'me', 20)],
    two: [pending(3, 'photo', 15)],
    legacy: [{ id: 4, kind: 'me', time: '09:00', text: 'older message' }],
  }))
  assert.equal(deliverPreviewReplies(restored, 9), restored)
  const first = deliverPreviewReplies(restored, 10)
  assert.deepEqual(Array.from(first.one, msg => msg.id), [1, 2, 101])
  assert.equal(first.two, restored.two)
  const final = deliverPreviewReplies(first, 30)
  assert.deepEqual(Array.from(final.one, msg => msg.id), [1, 2, 101, 102])
  assert.deepEqual(Array.from(final.two, msg => msg.id), [3, 103])
  assert.equal(final.legacy, restored.legacy)
  assert.equal(deliverPreviewReplies(final, 40), final)
})

test('an offline reply waits for inference and cannot reappear after deletion or duplicate completion', () => {
  const request = { id: 71, kind: 'me', time: '10:01', text: 'Hello', pendingPreviewReply: { id: 72, localGeneration: true, at: 10, time: '10:01', text: '' } }
  const initial = { a: [request], b: [] }
  const result = { text: 'Hello there', time: '10:02', at: 20 }
  assert.equal(deliverPreviewReplies(initial, 99), initial)
  assert.equal(settleLocalReply(initial, 'b', 71, 72, result), initial)
  assert.equal(settleLocalReply(initial, 'a', 71, 73, result), initial)
  const done = settleLocalReply(initial, 'a', 71, 72, result)
  assert.equal(done.a[0].pendingPreviewReply, undefined)
  assert.equal(done.a[1].text, result.text)
  assert.equal(settleLocalReply(done, 'a', 71, 72, result), done)
  assert.deepEqual(settleLocalReply({}, 'a', 71, 72, result), {})
  const failed = settleLocalReply(initial, 'a', 71, 72, { error: 'Unavailable' })
  assert.equal(failed.a[0].text, 'Hello')
  assert.equal(failed.a[1].kind, 'note')
})
