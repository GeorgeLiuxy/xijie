import 'reflect-metadata'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import test from 'node:test'
import { NestFactory } from '@nestjs/core'
import { ConversationErrors, ConversationsModule, conversationHeaders } from '../dist/http.js'
import { eraseConversations, exportConversations } from '../dist/data-rights.js'
import { fixture } from './fixture.mjs'

function wave() {
  const audio = Buffer.alloc(44 + 32_000)
  audio.write('RIFF', 0)
  audio.writeUInt32LE(audio.length - 8, 4)
  audio.write('WAVEfmt ', 8)
  audio.writeUInt32LE(16, 16)
  audio.writeUInt16LE(1, 20)
  audio.writeUInt16LE(1, 22)
  audio.writeUInt32LE(16_000, 24)
  audio.writeUInt32LE(32_000, 28)
  audio.writeUInt16LE(2, 32)
  audio.writeUInt16LE(16, 34)
  audio.write('data', 36)
  audio.writeUInt32LE(32_000, 40)
  return audio
}

test('private chat voice sends once, paginates with other sessions, and disappears after deletion or erasure', async t => {
  const f = await fixture(t)
  await f.pool.query(await readFile(new URL('../db/026_chat_voice_messages.sql', import.meta.url), 'utf8'))
  const owner = f.account(), other = f.account()
  const conversation = (await f.store.ensure(owner.id, owner.person.id, randomUUID())).conversation.id
  const secondSession = { sessionId: randomUUID(), credential: randomUUID() }
  f.sessions.set(secondSession.credential, { ...f.sessions.get(owner.credential), sessionId: secondSession.sessionId })
  const webOrigin = 'http://127.0.0.1:5184'
  const config = { webOrigin, chatVoiceMessagesEnabled: true }
  const app = await NestFactory.create(ConversationsModule.register(config, f.store), { logger: false })
  app.use(conversationHeaders)
  app.useGlobalFilters(new ConversationErrors())
  await app.listen(0, '127.0.0.1')
  t.after(() => app.close())
  const url = (await app.getUrl()) + `/v1/conversations/${conversation}/voice-messages`
  const headers = actor => ({ Origin: webOrigin, Cookie: 'xijie_dev_session=' + actor.credential, 'X-Xijie-Expected-Session': actor.sessionId })
  const audio = wave(), messageId = randomUUID()
  const send = (extra = {}, body = audio) => fetch(url, {
    method: 'POST', body, headers: {
      ...headers(owner), 'Idempotency-Key': messageId, 'Content-Type': 'audio/wav', 'X-Xijie-Voice-Duration-Ms': '1000', 'X-Xijie-Voice-Storage': 'v1', ...extra,
    },
  })
  const read = (path = '', actor = secondSession) => fetch(url + path, { headers: headers(actor) })
  const remove = id => fetch(url + '/' + id, { method: 'DELETE', headers: headers(owner) })

  assert.equal((await send({ Origin: 'https://wrong.example' })).status, 403)
  assert.equal((await send({ 'X-Xijie-Voice-Storage': 'v0' })).status, 400)
  assert.equal((await send({ 'X-Xijie-Expected-Session': randomUUID() })).status, 401)
  assert.equal((await send({ 'X-Xijie-Voice-Duration-Ms': '22001' })).status, 400)
  assert.equal((await send({ 'X-Xijie-Voice-Duration-Ms': '249' })).status, 400)
  const tooLarge = await new Promise((resolve, reject) => {
    const request = httpRequest(url, { method: 'POST', headers: { ...headers(owner), 'Idempotency-Key': messageId, 'Content-Type': 'audio/wav', 'X-Xijie-Voice-Duration-Ms': '1000', 'X-Xijie-Voice-Storage': 'v1', 'Content-Length': String(1024 * 1024 + 1) } }, response => {
      response.resume()
      resolve(response.statusCode)
    })
    request.on('error', reject)
    request.flushHeaders()
  })
  assert.equal(tooLarge, 413)
  assert.equal((await send({}, Buffer.from('invalid WAV'))).status, 415)
  assert.deepEqual((await (await read()).json()).data, [])
  const attempts = await Promise.all([send(), send(), send()])
  assert.deepEqual(attempts.map(response => response.status).sort(), [200, 200, 201])
  const acceptedResponse = attempts.find(response => response.status === 201)
  const accepted = (await acceptedResponse.json()).data
  for (const retry of attempts.filter(response => response.status === 200)) assert.deepEqual((await retry.json()).data, accepted)
  assert.equal((await f.pool.query('SELECT count(*) FROM conversation_voice_messages')).rows[0].count, '1')
  assert.equal(accepted.id, messageId)
  assert.equal(accepted.conversationId, conversation)
  assert.equal(accepted.durationMs, 1000)
  const replay = await send()
  assert.equal(replay.status, 200)
  assert.deepEqual((await replay.json()).data, accepted)
  assert.equal((await send({ 'X-Xijie-Voice-Duration-Ms': '1100' })).status, 409)
  const amended = Buffer.from(audio)
  amended[amended.length - 1] = 1
  assert.equal((await send({}, amended)).status, 409)
  assert.equal((await read('', other)).status, 404)
  assert.equal((await read(`/${messageId}/audio`, other)).status, 404)
  assert.equal((await send(headers(other))).status, 404)
  assert.equal((await fetch(url + '/' + messageId, { method: 'DELETE', headers: headers(other) })).status, 404)
  const playback = await read(`/${messageId}/audio`)
  assert.equal(playback.headers.get('content-type'), 'audio/wav')
  assert.equal(playback.headers.get('cache-control'), 'private, no-store')
  assert.deepEqual(Buffer.from(await playback.arrayBuffer()), audio)
  assert.equal((await f.pool.query('SELECT count(*) FROM messages')).rows[0].count, '0')
  assert.equal((await f.pool.query('SELECT count(*) FROM generation_jobs')).rows[0].count, '0')
  config.chatVoiceMessagesEnabled = false
  assert.equal((await read()).status, 404)
  assert.equal((await send()).status, 404)
  assert.equal((await exportConversations(f.pool, f.dependencies, owner.id, 'account_data')).data.voiceMessages.length, 1)
  config.chatVoiceMessagesEnabled = true

  const account = f.dependencies.account
  let accountChecks = 0
  try {
    f.dependencies.account = async id => {
      const value = await account(id)
      if (++accountChecks === 2) value.storyStorage = { allowed: false, authorizationVersion: 2 }
      return value
    }
    assert.equal((await read(`/${messageId}/audio`)).status, 403)
    assert.equal(accountChecks, 2)
  } finally {
    f.dependencies.account = account
  }

  const exported = await exportConversations(f.pool, f.dependencies, owner.id, 'account_data')
  assert.equal(exported.data.voiceMessages[0].id, messageId)
  assert.deepEqual(Buffer.from(exported.data.voiceMessages[0].audio, 'base64'), audio)
  assert.deepEqual((await exportConversations(f.pool, f.dependencies, other.id, 'account_data')).data.voiceMessages, [])
  const restoredId = randomUUID()
  assert.equal((await send({ 'Idempotency-Key': restoredId })).status, 201)
  await f.pool.query('UPDATE conversation_voice_messages SET recovery_blocked=true WHERE id=$1', [restoredId])
  assert.equal((await read(`/${restoredId}/audio`)).status, 404)
  assert.equal((await send({ 'Idempotency-Key': restoredId })).status, 404)
  assert.deepEqual((await (await read()).json()).data, [accepted])
  assert.deepEqual((await exportConversations(f.pool, f.dependencies, owner.id, 'interaction_data')).data.voiceMessages, exported.data.voiceMessages)
  await f.pool.query(`INSERT INTO conversation_voice_messages(account_id,conversation_id,id,duration_ms,mime_type,content_digest,audio)
    SELECT $1,$2,gen_random_uuid(),1000,'audio/wav',$3,$4 FROM generate_series(1,50)`,
  [owner.id, conversation, createHash('sha256').update(audio).digest('hex'), audio])
  const firstPage = await (await read()).json()
  assert.equal(firstPage.data.length, 50)
  assert.equal(firstPage.meta.nextCursor, firstPage.data[49].id)
  assert.equal((await remove(firstPage.meta.nextCursor)).status, 204)
  assert.deepEqual(await (await read('?after=' + firstPage.meta.nextCursor)).json(), { data: [accepted], meta: { nextCursor: null } })

  f.accounts.get(owner.id).storyStorage = { allowed: false, authorizationVersion: 2 }
  assert.equal((await send({ 'Idempotency-Key': randomUUID() })).status, 403)
  assert.equal((await read(`/${messageId}/audio`)).status, 403)
  assert.equal((await read()).status, 403)
  assert.equal((await remove(messageId)).status, 204)
  f.accounts.get(owner.id).storyStorage = { allowed: true, authorizationVersion: 3 }
  assert.equal((await remove(messageId)).status, 204)
  assert.equal((await remove(messageId)).status, 204)
  assert.equal((await read(`/${messageId}/audio`)).status, 404)
  assert.equal((await send()).status, 404)
  assert.equal((await f.pool.query('SELECT audio FROM conversation_voice_messages WHERE id=$1', [messageId])).rows[0].audio, null)
  assert.equal((await exportConversations(f.pool, f.dependencies, owner.id, 'account_data')).data.voiceMessages.some(message => message.id === messageId), false)
  await f.pool.query(`INSERT INTO conversation_voice_messages(account_id,conversation_id,id,duration_ms,mime_type,content_digest,audio)
    SELECT $1,$2,gen_random_uuid(),1000,'audio/wav',$3,repeat('a',1048576)::bytea FROM generate_series(1,16)`,
  [owner.id, conversation, createHash('sha256').update(audio).digest('hex')])
  await assert.rejects(exportConversations(f.pool, f.dependencies, owner.id, 'account_data'), { code: 'EXPORT_TOO_LARGE', status: 413 })
  await eraseConversations(f.pool, f.queueSchema, owner.id, randomUUID())
  assert.equal((await f.pool.query('SELECT count(*) FROM conversation_voice_messages WHERE account_id=$1', [owner.id])).rows[0].count, '0')
  assert.equal((await read()).status, 404)
})
