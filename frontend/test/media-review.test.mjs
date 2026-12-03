import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import vm from 'node:vm'
import ts from '../../node_modules/typescript/lib/typescript.js'

const code = ts.transpileModule(await readFile(new URL('../src/serviceMedia.ts', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText
const json = data => new Response(JSON.stringify({ data }))
const purposes = ['post_attachment', 'person_photo', 'gift_delivery_photo', 'conversation_attachment']

async function fixture(purpose, storage = new Map()) {
  const id = randomUUID(), target = randomUUID(), conversationId = randomUUID(), slot = randomUUID(), operation = randomUUID(), calls = []
  let status = 'awaiting_upload', failureCode
  const dto = () => ({ id, purpose, status, failureCode, mimeType: status === 'ready' ? 'image/webp' : 'image/jpeg', byteSize: 4,
    version: status === 'ready' ? 3 : 2, authorizationVersion: 1, width: 24, height: 24,
    createdAt: '2026-11-26T00:00:00Z', updatedAt: '2026-11-26T00:00:00Z' })
  const context = vm.createContext({ crypto: globalThis.crypto, Blob, Headers, Response, AbortController, AbortSignal, DOMException, TextEncoder, atob,
    setTimeout, clearTimeout, sessionStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) },
    fetch: async (path, init = {}) => {
      calls.push({ path, method: init.method ?? 'GET' })
      if (path === '/v1/media') return json({ media: dto(), upload: { id: slot, method: 'PUT', url: '/v1/media/' + id + '/uploads/' + slot,
        requiredHeaders: { 'Content-Type': 'image/jpeg' }, expiresAt: '2099-01-01T00:00:00Z' } })
      if (path.endsWith('/uploads/' + slot)) return new Response(null, { status: 204 })
      if (path.endsWith('/complete')) { status = 'verifying'; failureCode = 'MEDIA_REVIEW_PENDING'; return json(dto()) }
      if (path === '/v1/media/' + id) return json(dto())
      throw Error('Unexpected request ' + path)
    },
  })
  const module = new vm.SourceTextModule(code, { context }); await module.link(() => { throw Error('Unexpected import') }); await module.evaluate()
  const api = module.namespace, accountId = randomUUID(), sessionId = randomUUID()
  const client = () => new api.MediaClient({ accountId, sessionId, live: () => true, onUnauthorized() {} }, purpose, conversationId)
  return { api, client, calls, storage, id, target, operation, prepared: await api.preparePhotos(['data:image/jpeg;base64,dGVzdA==']),
    decision(nextStatus, code) { status = nextStatus; failureCode = code } }
}

test('all four photo purposes preserve one upload while manual review is pending and resume only after approval', async t => {
  for (const purpose of purposes) await t.test(purpose, async () => {
    const f = await fixture(purpose), first = f.client()
    await assert.rejects(first.upload(f.prepared, f.target, f.operation), error => error.status === 423 && error.code === 'MEDIA_REVIEW_PENDING')
    const journal = [...f.storage.values()]; assert.equal(journal.length, 1); assert.equal(JSON.parse(journal[0]).mediaId, f.id)
    first.dispose()
    const resumed = f.client()
    await assert.rejects(resumed.upload(f.prepared, f.target, f.operation), error => error.code === 'MEDIA_REVIEW_PENDING')
    assert.equal(f.calls.filter(c => c.path === '/v1/media').length, 1)
    assert.equal(f.calls.filter(c => c.method === 'PUT').length, 1)
    assert.equal(f.calls.filter(c => c.path.endsWith('/complete')).length, 1)
    f.decision('ready')
    assert.deepEqual(Array.from(await resumed.upload(f.prepared, f.target, f.operation)), [f.id])
    assert.equal(f.calls.filter(c => c.method === 'PUT').length, 1)
    resumed.dispose()
  })
})

test('a rejected photo cannot allocate a new object on retry under any photo purpose', async t => {
  for (const purpose of purposes) await t.test(purpose, async () => {
    const f = await fixture(purpose), client = f.client()
    await assert.rejects(client.upload(f.prepared, f.target, f.operation), error => error.code === 'MEDIA_REVIEW_PENDING')
    f.decision('rejected', 'CONTENT_REJECTED')
    for (let attempt = 0; attempt < 2; attempt++) await assert.rejects(client.upload(f.prepared, f.target, f.operation), error => error.code === 'CONTENT_REJECTED')
    assert.equal(f.calls.filter(c => c.path === '/v1/media').length, 1)
    assert.equal(f.calls.filter(c => c.method === 'PUT').length, 1)
    assert.equal(f.storage.size, 1)
    client.dispose()
  })
})

test('review outages keep the pending allocation and legacy descriptors cannot bypass review through describe', async () => {
  const f = await fixture('person_photo'), client = f.client()
  await assert.rejects(client.upload(f.prepared, f.target, f.operation), error => error.code === 'MEDIA_REVIEW_PENDING')
  await assert.rejects(client.describe(f.id), error => error.code === 'MEDIA_REVIEW_PENDING')
  f.decision('verifying', 'MEDIA_REVIEW_UNAVAILABLE')
  await assert.rejects(client.upload(f.prepared, f.target, f.operation), error => error.status === 503 && error.code === 'MEDIA_REVIEW_UNAVAILABLE')
  f.decision('verifying')
  await assert.rejects(client.describe(f.id), error => error.code === 'PHOTO_NOT_READY')
  assert.equal(f.calls.filter(c => c.path === '/v1/media').length, 1)
  assert.equal(f.storage.size, 1)
  client.dispose()
})

test('review feedback distinguishes waiting, rejection and unavailable service in both languages', async () => {
  const f = await fixture('post_attachment')
  for (const zh of [true, false]) {
    assert.match(f.api.mediaReviewMessage('MEDIA_REVIEW_PENDING', zh), zh ? /审核.*内容已保留/ : /review.*input is kept/i)
    assert.match(f.api.mediaReviewMessage('MEDIA_REVIEW_UNAVAILABLE', zh), zh ? /暂时不可用.*尚未完成/ : /unavailable.*not complete/i)
    assert.match(f.api.mediaReviewMessage('CONTENT_REJECTED', zh), zh ? /未通过.*更换照片/ : /not pass.*another photo/i)
    assert.doesNotMatch(f.api.mediaReviewMessage('CONTENT_REJECTED', zh, false), /内容已保留|input is kept/i)
  }
  assert.equal(f.api.mediaReviewMessage('UNRELATED', true), undefined)
})
