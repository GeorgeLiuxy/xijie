import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { GenerationEngine } from '../dist/engine.js'
import { fixture, text } from './fixture.mjs'

test('reading one reply never marks a skipped, foreign or later reply read', async t => {
  const f = await fixture(t), owner = f.account(), other = f.account()
  const { conversation } = await f.store.ensure(owner.id, owner.person.id, randomUUID())
  const { id } = conversation
  const engine = new GenerationEngine(f.store, { async generate() { return { text: 'A synthetic reply.' } } })
  async function exchange() {
    const sent = await f.store.send(owner.id, id, randomUUID(), text('A synthetic message.'), randomUUID())
    await engine.run(sent.generationJobId)
    return (await f.store.getJob(owner.id, sent.generationJobId)).replyIds[0]
  }
  const first = await exchange(), second = await exchange()
  const status = async () => (await f.store.summaries(owner.id)).find(row => row.conversationId === id)
  assert.equal((await status()).firstUnreadReplyId, first)
  await assert.rejects(f.store.markRepliesRead(other.id, id, [first]), error => error.status === 404)
  await f.store.markRepliesRead(owner.id, id, [second])
  await f.store.markRepliesRead(owner.id, id, [second])
  assert.equal((await status()).firstUnreadReplyId, first)
  const context = await f.store.historyContext(owner.id, id, first, 10)
  assert.equal(context.items.find(row => row.id === first).unreadReply, true)
  assert.equal(context.items.find(row => row.id === second).unreadReply, undefined)
  await f.store.markRepliesRead(owner.id, id, [first])
  assert.equal((await status()).firstUnreadReplyId, undefined)
  const third = await exchange()
  assert.equal((await status()).firstUnreadReplyId, third)
})
