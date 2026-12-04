import 'reflect-metadata'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { NestFactory } from '@nestjs/core'
import { fixture } from './fixture.mjs'
import { MemoriesModule, MemoryErrors, memoryHeaders } from '../dist/http.js'

test('two sessions can keep and find one unchanged personal message with the same provenance', async t => {
  const f = await fixture(t)
  const first = f.account(), other = f.account()
  const credential = randomUUID().replaceAll('-', '').padEnd(43, 'x')
  const second = { sid: randomUUID(), cookie: 'xijie_dev_session=' + credential }
  f.sessions.set(credential, { ...f.sessions.get(first.cookie.split('=')[1]), sessionId: second.sid })
  const source = f.sources.get(f.source(first).replyToMessageId)
  const webOrigin = 'http://127.0.0.1:5184'
  const app = await NestFactory.create(MemoriesModule.register({
    webOrigin, serviceToken: 'a'.repeat(64), conversationsToken: 'b'.repeat(64),
  }, f.store), { logger: false, abortOnError: false })
  app.use(memoryHeaders)
  app.useGlobalFilters(new MemoryErrors())
  await app.listen(0, '127.0.0.1')
  t.after(() => app.close())
  const origin = await app.getUrl()
  const path = '/v1/persons/' + first.person.id + '/memories'
  const get = (session, route) => fetch(origin + route, { headers: {
    Cookie: session.cookie, 'X-Xijie-Expected-Session': session.sid,
  } })
  const patch = (session, memory, changes, key = randomUUID()) => fetch(origin + path + '/' + memory.id, {
    method: 'PATCH',
    headers: {
      Cookie: session.cookie, 'X-Xijie-Expected-Session': session.sid,
      Origin: webOrigin, 'Content-Type': 'application/json', 'Idempotency-Key': key,
      'If-Match': '"v' + memory.version + '"',
    },
    body: JSON.stringify(changes),
  })
  const keep = (session, changes = {}, route = path) => fetch(origin + route, { method: 'POST', headers: {
    Cookie: session.cookie, 'X-Xijie-Expected-Session': session.sid,
    Origin: webOrigin, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID(),
  }, body: JSON.stringify({ clientMemoryId: randomUUID(), title: source.text, body: source.text,
    sourceMessageId: source.id, sourceMessageVersion: source.version, ...changes }) })

  const clientA = randomUUID(), clientB = randomUUID()
  const responses = await Promise.all([keep(first, {clientMemoryId: clientA}), keep(second, {clientMemoryId: clientB})])
  const [a, b] = await Promise.all(responses.map(async response => {
    assert.equal(response.status, 201)
    return (await response.json()).data
  }))
  assert.equal(a.id, b.id)
  assert.equal(a.body, source.text)
  assert.deepEqual(a.source, { kind: 'message', messageId: source.id, authorKind: 'self', createdAt: source.createdAt })
  assert.equal(((await (await keep(second)).json()).data).id, a.id)
  const records = (await (await get(second, path + '?include=body')).json()).data
  assert.deepEqual(records.map(row => row.id), [a.id])
  assert.deepEqual(records[0].source, a.source)
  const search = '/v1/search?scope=atlas&q=' + encodeURIComponent('河边散步')
  const hits = (await (await get(second, search)).json()).data.filter(row => row.kind === 'memory')
  assert.deepEqual(hits.map(row => row.memoryId), [a.id])
  assert.equal((await (await get(second, path + '/' + a.id)).json()).data.body, source.text)

  const blockedEdit = await patch(first, a, {body: '编辑后的正文不能成为原话'})
  assert.equal(blockedEdit.status, 409)
  assert.equal((await blockedEdit.json()).error.code, 'ORIGINAL_BODY_READ_ONLY')
  const editKey = randomUUID()
  const titleEdit = {title: '夏天的散步', body: source.text}
  const renameResponse = await patch(second, a, titleEdit, editKey)
  assert.equal(renameResponse.status, 200)
  const renamed = (await renameResponse.json()).data
  assert.equal(renamed.title, titleEdit.title)
  assert.equal(renamed.body, source.text)
  assert.equal((await (await patch(second, a, titleEdit, editKey)).json()).data.version, renamed.version)

  // Rows edited by the previous release still expose both authorized versions.
  const oldBody = '以前编辑过的记忆正文'
  await f.pool.query('UPDATE memories SET body=$2,version=version+1 WHERE id=$1', [a.id, oldBody])
  const reopened = (await (await get(second, path + '/' + a.id)).json()).data
  assert.equal(reopened.body, oldBody)
  assert.equal(reopened.source.originalBody, source.text)
  const keptAgain = (await (await keep(second)).json()).data
  assert.equal(keptAgain.id, a.id)
  assert.equal(keptAgain.source.originalBody, source.text)
  f.sources.delete(source.id)
  const missingSourceRead = (await (await get(second, path + '/' + a.id)).json()).data
  assert.equal(missingSourceRead.body, oldBody)
  assert.equal(missingSourceRead.source, undefined)
  assert.equal((await patch(first, missingSourceRead, {body: '在来源不可验证时不能改正文'})).status, 409)
  const titleWithoutSource = await patch(first, missingSourceRead, {title:'来源不可用时也可更正标题'})
  assert.equal(titleWithoutSource.status, 200)
  const latest = (await titleWithoutSource.json()).data
  assert.equal(latest.body, oldBody)
  f.sources.set(source.id, source)
  const emitted = await f.pool.query("SELECT count(*)::int AS n FROM outbox_events WHERE type='MemoryConfirmed.v1' AND account_id=$1", [first.id])
  assert.equal(emitted.rows[0].n, 1)
  for (const changes of [{body: 'Different words'}, {sourceMessageVersion: source.version + 1}])
    assert.equal((await keep(second, changes)).status, 409)
  assert.equal((await get(other, path + '/' + a.id)).status, 404)
  assert.equal((await keep(other, {}, '/v1/persons/' + other.person.id + '/memories')).status, 409)
  assert.equal((await (await get(other, search)).json()).data.some(row => row.memoryId === a.id), false)
  f.accounts.get(first.id).storyStorage.allowed = false
  assert.equal((await keep(second)).status, 403)
  assert.equal((await get(second, path + '/' + a.id)).status, 403)
  f.accounts.get(first.id).storyStorage.allowed = true
  await f.store.remove(first.id,first.person.id,a.id,randomUUID(),latest.version)
  await f.pool.query("UPDATE memory_commands SET created_at=clock_timestamp()-interval '9 days',expires_at=clock_timestamp()-interval '1 day' WHERE operation!='original_client'")
  await f.store.sweepCommands()
  for (const oldId of [clientA,clientB]) {
    assert.equal((await keep(second,{clientMemoryId:oldId})).status, 404)
    assert.equal((await keep(second,{clientMemoryId:oldId,title:'Different title'})).status, 409)
  }
  const newIntent = await keep(second)
  assert.equal(newIntent.status, 201)
  assert.notEqual((await newIntent.json()).data.id, a.id)

  const persona = f.source(first)
  const personaMemory = (await (await keep(first, {
    body: '从回复整理的记忆', sourceMessageId: persona.id, sourceMessageVersion: persona.version,
  })).json()).data
  const personaEdit = await patch(first, personaMemory, {body: '可以继续编辑整理过的记忆'})
  assert.equal(personaEdit.status, 200)
  assert.equal((await personaEdit.json()).data.body, '可以继续编辑整理过的记忆')
})
