import 'reflect-metadata'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { Readable } from 'node:stream'
import test from 'node:test'
import { NestFactory } from '@nestjs/core'
import { readAudio, voiceTranscriber, voiceTranscriptionOrigin } from '../../../runtime/voice-transcription.mjs'
import { ConversationError } from '../dist/contracts.js'
import { ConversationErrors, ConversationsModule, conversationHeaders } from '../dist/http.js'

test('the transcription transport is off by default and only accepts loopback origins', () => {
  assert.equal(voiceTranscriptionOrigin(' '), undefined)
  assert.equal(voiceTranscriptionOrigin('http://127.0.0.1:8796/'), 'http://127.0.0.1:8796')
  for (const value of ['http://example.invalid:8796', 'http://localhost:8796', 'http://127.0.0.1:0',
    'https://127.0.0.1:8796', 'http://different@127.0.0.1:8796', 'http://127.0.0.1:8796/path',
    'http://127.0.0.1:8796/?key=abc', 'http://127.0.0.1:8796/#abc']) {
    assert.throws(() => voiceTranscriber(value))
  }
})

test('transcription bounds both declared and streamed bytes before inference', async () => {
  const bytes = 3 * 1024 * 1024
  const input = (chunks, headers) => Object.assign(Readable.from(chunks), {
    headers: { 'content-type': 'audio/ogg', ...headers },
  })
  await assert.rejects(readAudio(input([], { 'content-length': String(bytes + 1) })), { status: 413 })
  await assert.rejects(readAudio(input([Buffer.alloc(bytes), Buffer.alloc(1)])), { status: 413 })
  assert.equal((await readAudio(input([Buffer.alloc(bytes)]))).audio.length, bytes)
})

test('STT enforces session, scope and concurrency and never forwards client credentials', async t => {
  const accountId = randomUUID(), sessionId = randomUUID()
  const env = { MODEL_EXECUTION_ENABLED: 'true', MODEL_ALLOWED_ACCOUNT_IDS: accountId, NODE_ENV: 'test' }
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key]
    process.env[key] = value
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous })
  }
  const received = []
  let status = 200, reply = '  synthetic words  ', stall
  const worker = createServer(async (req, res) => {
    const chunks = []
    for await (const bytes of req) chunks.push(bytes)
    received.push({ path: req.url, headers: req.headers, audio: Buffer.concat(chunks) })
    if (stall) await stall()
    res.writeHead(status, status === 307 ? { Location: '/unexpected' } : {})
    res.end(JSON.stringify({ text: reply, extra: 'omit me' }))
  })
  worker.listen(0, '127.0.0.1')
  await once(worker, 'listening')
  t.after(() => worker.close())
  const webOrigin = 'http://127.0.0.1:5184'
  const origin = 'http://127.0.0.1:' + worker.address().port
  let checks = 0, revokeAt = 0
  const store = { dependencies: {
    async session(cookie, expected) {
      if (++checks === revokeAt || cookie !== 'fixture=session' || expected !== sessionId)
        throw new ConversationError(401, 'UNAUTHENTICATED', 'Sign in')
      return { accountId, sessionId }
    },
  } }
  const server = async voiceTranscriptionOrigin => {
    const module = ConversationsModule.register({ webOrigin, voiceTranscriptionOrigin }, store)
    const app = await NestFactory.create(module, { logger: false })
    app.use(conversationHeaders)
    app.useGlobalFilters(new ConversationErrors())
    await app.listen(0, '127.0.0.1')
    t.after(() => app.close())
    return (await app.getUrl()) + '/v1/conversations/voice-transcriptions'
  }
  const url = await server(origin), off = await server()
  const audio = Buffer.from('synthetic audio')
  const send = (headers = {}, body = audio, endpoint = url) => fetch(endpoint, {
    method: 'POST', body, headers: { Origin: webOrigin, Cookie: 'fixture=session', Authorization: 'private',
      'X-Xijie-Expected-Session': sessionId, 'Content-Type': 'audio/webm; codecs=opus', ...headers },
  })
  assert.equal((await send({}, audio, off)).status, 503)
  assert.equal((await send({ Origin: 'https://other.example' })).status, 403)
  assert.equal((await send({ 'X-Xijie-Expected-Session': randomUUID() })).status, 401)
  assert.equal((await send({}, audio, url + '?unexpected=1')).status, 400)
  assert.equal((await send({ 'Content-Type': 'text/plain' })).status, 415)
  assert.equal((await send({ 'Content-Encoding': 'gzip' })).status, 415)
  assert.equal((await send({}, Buffer.alloc(0))).status, 422)
  process.env.MODEL_ALLOWED_ACCOUNT_IDS = randomUUID()
  assert.equal((await send()).status, 503)
  process.env.MODEL_ALLOWED_ACCOUNT_IDS = accountId
  process.env.MODEL_EXECUTION_ENABLED = 'false'
  assert.equal((await send()).status, 503)
  process.env.MODEL_EXECUTION_ENABLED = 'true'
  revokeAt = checks + 2
  assert.equal((await send()).status, 401)
  assert.equal(received.length, 0)
  revokeAt = checks + 3
  const expired = await send()
  assert.equal(expired.status, 401)
  assert.doesNotMatch(await expired.text(), /synthetic words/)
  assert.equal(received.length, 1)
  const result = await send()
  assert.equal(result.status, 200)
  assert.equal(result.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await result.json(), { data: { text: 'synthetic words' } })
  assert.equal(received[1].path, '/transcribe')
  assert.equal(received[1].headers['content-type'], 'audio/webm')
  assert.deepEqual(received[1].audio, audio)
  for (const name of ['cookie', 'authorization', 'origin', 'x-xijie-expected-session'])
    assert.equal(received[1].headers[name], undefined)
  for (const [workerStatus, expected] of [[422, 422], [429, 429], [500, 503], [307, 503]]) {
    status = workerStatus
    assert.equal((await send()).status, expected)
  }
  assert.equal(received.length, 6)
  status = 200
  reply = '   '
  assert.equal((await send()).status, 422)
  reply = 'x'.repeat(2001)
  assert.equal((await send()).status, 503)
  reply = 'x'.repeat(20000)
  assert.equal((await send()).status, 503)
  reply = 'ok'
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  stall = () => { entered.resolve(); return release.promise }
  const pending = send()
  await entered.promise
  try { assert.equal((await send()).status, 429) }
  finally { release.resolve() }
  assert.equal((await pending).status, 200)
  assert.equal((await send()).status, 200)
})
