import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import vm from 'node:vm'
import ts from '../../node_modules/typescript/lib/typescript.js'

const source = Object.fromEntries(await Promise.all(['consentPurposes', 'consentBundle'].map(async name => [name,
  ts.transpileModule(await readFile(new URL('../src/auth/' + name + '.ts', import.meta.url), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText,
])))
const json = (data, meta) => new Response(JSON.stringify({ data, ...(meta ? { meta } : {}) }), { headers: { 'Content-Type': 'application/json' } })
const deny = (status, code) => new Response(JSON.stringify({ error: { code } }), { status })
const copy = value => JSON.parse(JSON.stringify(value))
const storage = () => {
  const map = new Map()
  return { map, getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, value), removeItem: key => map.delete(key) }
}

async function harness(store = storage(), includeSpeech = false) {
  const calls = [], events = [], changes = [], changed = [], unauthorized = []
  let fetcher
  const sandbox = vm.createContext({
    fetch: (...args) => fetcher(...args), Headers, Response, AbortSignal, AbortController, DOMException, crypto: globalThis.crypto, Event,
    sessionStorage: store, window: { dispatchEvent: event => { events.push(event.type); changes.push(event) } },
  })
  const modules = Object.fromEntries(Object.entries(source).map(([name, code]) => [name, new vm.SourceTextModule(code, { context: sandbox })]))
  await modules.consentBundle.link(name => { assert.equal(name, './consentPurposes'); return modules.consentPurposes })
  await modules.consentBundle.evaluate()
  const definitions = copy(includeSpeech ? modules.consentPurposes.namespace.permissionOptions : modules.consentPurposes.namespace.consentPurposes)
  const purposes = ['privacy_notice', ...definitions.map(item => item.purpose)]
  const policies = new Map(purposes.map(kind => [kind, { id: randomUUID(), kind, version: 1, ...(kind === 'ai_text_processing' ? { privateFeedProcessingEnabled: true } : {}) }]))
  const accounts = new Map(), receipts = new Map(), writes = []
  const sessionId = randomUUID()
  let cookieSession = sessionId, afterPost, beforeFetch, metaTransform = value => value, policyTransform = value => value
  const state = id => {
    if (!accounts.has(id)) accounts.set(id, new Map())
    return accounts.get(id)
  }
  const record = (id, purpose) => state(id).get(purpose)
  const active = (id, purpose) => {
    const value = record(id, purpose), policy = policies.get(purpose)
    return value?.policyId === policy.id && value.version === policy.version ? value : undefined
  }
  const meta = id => {
    const currentAuthorizationVersions = {}, currentDecisions = {}, result = { currentAuthorizationVersions, currentDecisions }
    for (const purpose of purposes) {
      currentAuthorizationVersions[purpose] = record(id, purpose)?.authorizationVersion ?? 0
      const current = active(id, purpose)
      if (current) currentDecisions[purpose] = current.decision
    }
    const notice = active(id, 'privacy_notice')
    for (const { purpose, authority } of definitions) {
      const current = active(id, purpose)
      const allowed = !!notice && notice.decision === 'acknowledge' && current?.decision === 'grant' && current.noticeVersion === notice.authorizationVersion
      result[authority] = { allowed, authorizationVersion: currentAuthorizationVersions[purpose],
        ...(allowed && purpose === 'private_story_storage' ? { privateFeedAllowed: true } : {}),
        ...(allowed && purpose === 'ai_text_processing' ? { privateFeedProcessingAllowed: true } : {}),
      }
    }
    return metaTransform(result)
  }
  fetcher = async (path, init = {}) => {
    const headers = new Headers(init.headers), id = headers.get('X-Xijie-Expected-Session')
    assert.equal(init.credentials, 'same-origin')
    assert.equal(init.cache, 'no-store')
    const call = { path, method: init.method ?? 'GET', expectedSession: id, key: headers.get('Idempotency-Key'), ...(init.body ? { body: JSON.parse(init.body) } : {}) }
    calls.push(call)
    const override = await beforeFetch?.(call)
    if (override) return override
    if (path.startsWith('/v1/policies/current?locale=')) {
      const locale = path.split('locale=')[1]
      return json(policyTransform([...policies.values()].map(value => ({ ...value, documentUrl: '/v1/policies/' + value.id + '/' + value.version + '?locale=' + locale }))))
    }
    if (path.startsWith('/v1/policies/')) {
      const wanted = [...policies.values()].find(policy => path.startsWith('/v1/policies/' + policy.id + '/' + policy.version + '?locale='))
      return wanted ? new Response('Current policy for ' + wanted.kind, { headers: { 'Content-Type': 'text/plain' } }) : deny(404, 'NOT_FOUND')
    }
    if (id !== cookieSession) return deny(401, 'UNAUTHENTICATED')
    if (path === '/v1/accounts/me/consents?limit=1') return json([], meta(id))
    assert.equal(path, '/v1/accounts/me/consents')
    assert.equal(call.method, 'POST')
    const body = call.body, existing = receipts.get(id + ':' + call.key)
    if (existing) return JSON.stringify(existing.body) === JSON.stringify(body) ? json(existing.result) : deny(409, 'IDEMPOTENCY_CONFLICT')
    const policy = policies.get(body.purpose)
    if (!policy || body.policyId !== policy.id || body.version !== policy.version || body.expectedAuthorizationVersion !== (record(id, body.purpose)?.authorizationVersion ?? 0)) return deny(412, 'VERSION_CONFLICT')
    if (body.decision === 'grant' && active(id, 'privacy_notice')?.decision !== 'acknowledge') return deny(403, 'FORBIDDEN')
    const result = { id: randomUUID(), policyId: body.policyId, version: body.version, purpose: body.purpose, decision: body.decision, authorizationVersion: body.expectedAuthorizationVersion + 1, ...(body.grantScope ? { grantScope: body.grantScope } : {}) }
    state(id).set(body.purpose, { ...result, noticeVersion: body.decision === 'grant' ? record(id, 'privacy_notice').authorizationVersion : null })
    receipts.set(id + ':' + call.key, { body: copy(body), result })
    writes.push({ sessionId: id, body: copy(body), key: call.key })
    await afterPost?.(call, result)
    return json(result)
  }
  const context = (id = sessionId) => ({ sessionId: id, onUnauthorized: () => unauthorized.push(id), onChanged: () => changed.push(id) })
  const client = (id = sessionId, controller = new AbortController(), scope) => ({
    api: modules.consentBundle.namespace.consentBundle(context(id), controller.signal, 'zh-CN', scope), controller,
  })
  const seed = (purpose, id = sessionId) => {
    const policy = policies.get(purpose), version = (record(id, purpose)?.authorizationVersion ?? 0) + 1
    state(id).set(purpose, { policyId: policy.id, version: policy.version, purpose, decision: purpose === 'privacy_notice' ? 'acknowledge' : 'grant', authorizationVersion: version,
      noticeVersion: purpose === 'privacy_notice' ? null : record(id, 'privacy_notice').authorizationVersion })
  }
  const seedAll = (id = sessionId) => purposes.forEach(purpose => seed(purpose, id))
  return {
    client, sessionId, purposes, definitions, policies, store, calls, writes, changed, unauthorized, events, changes, seed, seedAll, record,
    scopes: Object.keys(modules.consentPurposes.namespace.featureUses),
    pendingKey: id => 'xijie.consent-bundle.intent.' + id,
    legacyKey: (id, purpose) => modules.consentPurposes.namespace.permissionIntentKey(id, purpose),
    set afterPost(value) { afterPost = value }, set beforeFetch(value) { beforeFetch = value },
    set metaTransform(value) { metaTransform = value }, set policyTransform(value) { policyTransform = value },
    switchSession(id) { cookieSession = id },
    async sendLegacy(id, key, body) { return fetcher('/v1/accounts/me/consents', { method: 'POST', headers: { 'X-Xijie-Expected-Session': id, 'Idempotency-Key': key }, body: JSON.stringify(body), credentials: 'same-origin', cache: 'no-store' }) },
  }
}

test('loading is read-only; one explicit agreement records all 19 real decisions and does not re-acknowledge on later use', async () => {
  const h = await harness(), { api } = h.client()
  const shown = await api.load()
  assert.equal(shown.complete, false)
  assert.equal(shown.documents.length, 19)
  assert.equal(h.calls.filter(call => call.method === 'POST').length, 0)
  assert.equal((await api.grant(shown)).complete, true)
  assert.equal(h.writes.length, 19)
  assert.equal(h.writes[0].body.purpose, 'privacy_notice')
  assert.equal(h.writes[0].body.decision, 'acknowledge')
  assert.equal(new Set(h.writes.map(call => call.key)).size, 19)
  assert.equal(new Set(h.writes.map(call => call.body.purpose)).size, 19)
  assert(h.writes.every(call => call.sessionId === h.sessionId && call.body.expectedAuthorizationVersion === 0))
  assert.equal(h.changed.length, 1)
  assert.equal(h.events.filter(name => name === 'xijie:consents-changed').length, 1)
  assert.equal(api.hasPending, false)
  assert.equal((await api.grant(await api.load())).complete, true)
  assert.equal(h.writes.length, 19)
  assert.equal(h.record(h.sessionId, 'privacy_notice').authorizationVersion, 1)
})

test('a current notice acknowledged elsewhere is reused while missing purposes receive independent grants', async () => {
  const h = await harness(); h.seed('privacy_notice')
  const { api } = h.client(), shown = await api.load()
  assert.equal(shown.noticeAcknowledged, true)
  assert.equal((await api.grant(shown)).complete, true)
  assert.equal(h.writes.length, 18)
  assert(h.writes.every(call => call.body.decision === 'grant'))
  assert.equal(h.record(h.sessionId, 'privacy_notice').authorizationVersion, 1)
})

test('a lost committed response resumes the original step identity after remount without duplicating any grant', async () => {
  const h = await harness(), target = 'virtual_gift_storage'
  let lose = true
  h.afterPost = call => { if (call.body.purpose === target && lose) { lose = false; throw TypeError('Lost accepted response') } }
  let { api } = h.client()
  await assert.rejects(api.grant(await api.load()), /Lost accepted response/)
  assert.equal(api.hasPending, true)
  const saved = JSON.parse(h.store.getItem(h.pendingKey(h.sessionId)))
  assert.equal(saved.steps[0].body.purpose, target)
  assert.equal(h.record(h.sessionId, target).authorizationVersion, 1)
  ;({ api } = h.client())
  assert.equal(api.hasPending, true)
  assert.equal((await api.retry()).complete, true)
  const sent = h.calls.filter(call => call.method === 'POST' && call.body.purpose === target)
  assert.equal(sent.length, 2)
  assert.equal(sent[0].key, sent[1].key)
  assert.deepEqual(sent[0].body, sent[1].body)
  assert.equal(h.writes.length, 19)
  assert.equal(api.hasPending, false)
  assert.equal(h.store.getItem(h.pendingKey(h.sessionId)), null)
})

test('changed policy requires a newly displayed statement and click; stale pending operations cannot grant its new scope', async () => {
  const h = await harness(), { api } = h.client(), shown = await api.load()
  h.policies.get('ai_text_processing').version++
  await assert.rejects(api.grant(shown), error => error.status === 412 && error.code === 'CONSENT_CHANGED')
  assert.equal(h.writes.length, 0)
  assert.equal(api.hasPending, false)
  let lose = true
  h.afterPost = () => { if (lose) { lose = false; throw TypeError('Lost notice response') } }
  await assert.rejects(api.grant(await api.load()), /Lost notice response/)
  const accepted = h.writes.length
  h.policies.get('private_person_voice_storage').version++
  await assert.rejects(api.retry(), error => error.status === 412 && error.code === 'CONSENT_CHANGED')
  assert.equal(api.hasPending, false)
  assert.equal(h.store.getItem(h.pendingKey(h.sessionId)), null)
  assert.equal(h.writes.length, accepted)
  assert.equal((await api.grant(await api.load())).complete, true)
  assert.equal(h.record(h.sessionId, 'private_person_voice_storage').version, 2)
  assert.equal(h.record(h.sessionId, 'privacy_notice').authorizationVersion, 1)
})

test('stored grant decisions do not override false authority after a notice renewal', async () => {
  const h = await harness(); h.seedAll(); h.seed('privacy_notice')
  const { api } = h.client(), shown = await api.load()
  assert.equal(shown.noticeAcknowledged, true)
  assert.equal(shown.complete, false)
  assert(h.definitions.every(({ purpose }) => shown.allowed[purpose] === false))
  assert.equal((await api.grant(shown)).complete, true)
  assert.equal(h.writes.length, 18)
  assert(h.writes.every(call => call.body.decision === 'grant' && call.body.expectedAuthorizationVersion === 1))
  assert.equal(h.record(h.sessionId, 'privacy_notice').authorizationVersion, 2)
})

test('a policy replaced during submission stops the remaining old-scope grants without declaring success', async () => {
  const h = await harness(), { api } = h.client()
  h.afterPost = call => { if (call.body.purpose === 'privacy_notice') h.policies.get('ai_text_processing').version++ }
  await assert.rejects(api.grant(await api.load()), error => error.status === 412 && error.code === 'VERSION_CONFLICT')
  assert.equal(api.hasPending, false)
  assert(h.writes.length > 1 && h.writes.length < 19)
  assert.equal(h.writes.filter(call => call.body.purpose === 'ai_text_processing').length, 0)
  assert.equal(h.changed.length, 0)
  assert.equal(h.events.length, 0)
  const reviewed = await api.load()
  assert.equal(reviewed.complete, false)
  assert.equal((await api.grant(reviewed)).complete, true)
  assert.equal(h.record(h.sessionId, 'ai_text_processing').version, 2)
  assert.equal(h.record(h.sessionId, 'privacy_notice').authorizationVersion, 1)
})

test('a failed final read keeps confirmation pending and retry verifies completion without repeating mutations', async () => {
  const h = await harness(), { api } = h.client()
  let fail = true
  h.beforeFetch = call => {
    if (fail && h.writes.length === 19 && call.path === '/v1/accounts/me/consents?limit=1') {
      fail = false; return deny(503, 'SERVICE_UNAVAILABLE')
    }
  }
  await assert.rejects(api.grant(await api.load()), error => error.status === 503)
  assert.equal(h.writes.length, 19)
  assert.equal(h.changed.length, 0)
  assert.equal(h.events.length, 0)
  assert.equal(api.hasPending, true)
  assert.equal(JSON.parse(h.store.getItem(h.pendingKey(h.sessionId))).steps.length, 0)
  const restored = h.client().api
  assert.equal((await restored.retry()).complete, true)
  assert.equal(h.writes.length, 19)
  assert.equal(h.changed.length, 1)
  assert.equal(h.events.length, 1)
  assert.equal(restored.hasPending, false)
})

test('abort after a possible commit stops later steps and a different session cannot resume that intent', async () => {
  const h = await harness(), { api, controller } = h.client()
  h.afterPost = () => controller.abort()
  await assert.rejects(api.grant(await api.load()), error => error.name === 'AbortError')
  assert.equal(h.writes.length, 1)
  assert.equal(h.changed.length, 0)
  assert.equal(h.events.length, 0)
  assert.equal(api.hasPending, true)
  const original = h.store.getItem(h.pendingKey(h.sessionId)), other = randomUUID()
  h.switchSession(other)
  const next = h.client(other).api
  assert.equal(next.hasPending, false)
  assert.equal((await next.load()).complete, false)
  await assert.rejects(next.retry(), error => error.code === 'CONSENT_INTENT_MISSING')
  assert.equal(h.store.getItem(h.pendingKey(h.sessionId)), original)
  assert.equal(h.writes.length, 1)
})

test('switching the cookie session rejects the old expected session before any later grant', async () => {
  const h = await harness(), { api } = h.client()
  h.afterPost = () => h.switchSession(randomUUID())
  await assert.rejects(api.grant(await api.load()), error => error.status === 401)
  assert.equal(h.writes.length, 1)
  assert.deepEqual(h.unauthorized, [h.sessionId])
  assert.equal(h.changed.length, 0)
  assert.equal(h.events.length, 0)
})

test('abort while decoding an old authorization error cannot notify the replacement session', async () => {
  const h = await harness(), { api, controller } = h.client()
  let decoding, finish
  const started = new Promise(resolve => { decoding = resolve })
  h.beforeFetch = call => {
    if (call.path === '/v1/accounts/me/consents?limit=1') return {
      ok: false, status: 401,
      json: () => { decoding(); return new Promise(resolve => { finish = resolve }) },
    }
  }
  const reading = api.load()
  await started
  controller.abort()
  finish({ error: { code: 'UNAUTHENTICATED' } })
  await assert.rejects(reading, error => error.name === 'AbortError')
  assert.equal(h.unauthorized.length, 0)
  assert.equal(h.writes.length, 0)
})

test('an unsubmitted legacy withdrawal is fenced by a new counter and only proven superseded keys are cleared', async () => {
  const h = await harness(); h.seedAll()
  const target = 'ai_text_processing', policy = h.policies.get(target), key = randomUUID()
  const body = { policyId: policy.id, version: policy.version, purpose: target, decision: 'revoke', expectedAuthorizationVersion: 1 }
  const oldKey = h.legacyKey(h.sessionId, target)
  h.store.setItem(oldKey, JSON.stringify({ decision: 'revoke', steps: [{ key, body }] }))
  const unknownKey = h.legacyKey(h.sessionId, 'person_voice_calls')
  h.store.setItem(unknownKey, JSON.stringify({ decision: 'revoke', steps: [{ key: randomUUID(), body: { ...body, purpose: 'person_voice_calls', policyId: h.policies.get('person_voice_calls').id, expectedAuthorizationVersion: 5 } }] }))
  const otherSessionKey = h.legacyKey(randomUUID(), target), malformedKey = h.legacyKey(h.sessionId, 'private_person_photo_storage')
  h.store.setItem(otherSessionKey, 'other session retained'); h.store.setItem(malformedKey, '{bad')
  const { api } = h.client(), shown = await api.load()
  assert.equal(shown.complete, false, 'a pending old withdrawal must leave the primary agreement action available')
  assert.equal((await api.grant(shown)).complete, true)
  assert.equal(h.record(h.sessionId, target).authorizationVersion, 2)
  assert.equal((await h.sendLegacy(h.sessionId, key, body)).status, 412)
  assert.equal(h.store.getItem(oldKey), null)
  assert.notEqual(h.store.getItem(unknownKey), null)
  assert.equal(h.store.getItem(otherSessionKey), 'other session retained')
  assert.equal(h.store.getItem(malformedKey), '{bad')
  assert.equal(h.record(h.sessionId, 'privacy_notice').authorizationVersion, 1)
})

test('a pending old notice acknowledgement is fenced before grants so it cannot invalidate the completed agreement later', async () => {
  const h = await harness(); h.seedAll()
  const purpose = 'private_story_storage', notice = h.policies.get('privacy_notice'), oldNoticeKey = randomUUID()
  const body = { policyId: notice.id, version: notice.version, purpose: 'privacy_notice', decision: 'acknowledge', expectedAuthorizationVersion: 1 }
  const key = h.legacyKey(h.sessionId, purpose)
  h.store.setItem(key, JSON.stringify({ decision: 'grant', steps: [{ key: oldNoticeKey, body }, { key: randomUUID(), body: { policyId: h.policies.get(purpose).id, version: 1, purpose, decision: 'grant', expectedAuthorizationVersion: 1 } }] }))
  const { api } = h.client(), shown = await api.load()
  assert.equal(shown.complete, false)
  assert.equal((await api.grant(shown)).complete, true)
  assert.equal(h.record(h.sessionId, 'privacy_notice').authorizationVersion, 2)
  assert.equal(h.writes.length, 19)
  assert.equal((await h.sendLegacy(h.sessionId, oldNoticeKey, body)).status, 412)
  assert.equal(h.store.getItem(key), null)
})

test('invalid policy metadata or missing authority cannot trigger any consent mutation', async () => {
  for (const broken of ['foreignDocument', 'missingAuthority', 'versionMismatch']) {
    const h = await harness(), { api } = h.client()
    if (broken === 'foreignDocument') h.policyTransform = values => values.map(value => value.kind === 'person_voice_calls' ? { ...value, documentUrl: 'https://elsewhere.example/policy' } : value)
    else h.metaTransform = value => { if (broken === 'missingAuthority') delete value.voiceCalls; else value.voiceCalls.authorizationVersion = 5; return value }
    await assert.rejects(api.load(), error => error.code === 'INVALID_RESPONSE')
    assert.equal(h.calls.filter(call => call.method === 'POST').length, 0)
    assert.equal(h.store.getItem(h.pendingKey(h.sessionId)), null)
  }
})

test('saving a character requests only the displayed storage purposes, even after an interrupted grant', async () => {
  const h = await harness()
  const open = scope => h.client(h.sessionId, new AbortController(), scope).api
  const story = open('story')
  const shown = await story.load()
  assert.deepEqual(Array.from(shown.documents, doc => doc.purpose), ['privacy_notice', 'private_story_storage'])
  let lost = false
  h.afterPost = call => {
    if (!lost && call.body.purpose === 'private_story_storage') { lost = true; throw TypeError('Lost response') }
  }
  await assert.rejects(story.grant(shown), /Lost response/)
  assert.equal(open('all').hasPending, false)
  assert.equal((await open('story').retry()).complete, true)
  assert.deepEqual(h.writes.map(write => write.body.purpose), ['privacy_notice', 'private_story_storage'])

  const photos = open('personPhotos')
  const snapshot = await photos.load()
  assert.equal(snapshot.complete, false)
  assert.equal((await photos.grant(snapshot)).complete, true)
  assert.deepEqual(h.writes.map(write => write.body.purpose), ['privacy_notice', 'private_story_storage', 'private_person_photo_storage'])
  assert.equal((await open('all').load()).complete, false)
})

test('private chat grants only direct text, requests production permission only when required and resumes a lost response', async () => {
  for (const production of [false, true]) {
    const h = await harness()
    h.seed('privacy_notice'); h.seed('private_story_storage')
    let available = false
    h.metaTransform = meta => {
      meta.requiresProductionModelConsent = production
      if (available !== undefined) meta.directChatModelAvailable = available
      meta.directTextProcessing = { ...meta.aiTextProcessing }
      if (h.record(h.sessionId, 'ai_text_processing')?.grantScope === 'direct_chat') {
        meta.aiTextProcessing = { allowed: false, authorizationVersion: meta.directTextProcessing.authorizationVersion }
      }
      return meta
    }
    const open = () => h.client(h.sessionId, new AbortController(), 'directChat').api
    const chat = open(), unavailable = await chat.load()
    assert.equal(unavailable.directChatModelAvailable, false)
    await assert.rejects(chat.grant(unavailable), error => error.code === 'DIRECT_CHAT_MODEL_UNAVAILABLE')
    assert.equal(h.writes.length, 0)
    available = production ? true : undefined
    const shown = await chat.load()
    const required = ['ai_text_processing', ...(production ? ['production_model_execution'] : [])]
    assert.deepEqual(Array.from(shown.documents, doc => doc.purpose), ['privacy_notice', ...required])
    assert.equal(h.writes.length, 0)
    h.afterPost = () => { h.afterPost = undefined; throw TypeError('Lost receipt') }
    await assert.rejects(chat.grant(shown), /Lost receipt/)
    available = false
    await assert.rejects(open().retry(), error => error.code === 'DIRECT_CHAT_MODEL_UNAVAILABLE')
    assert.equal(h.writes.length, 1)
    available = true
    assert.equal((await open().retry()).complete, true)
    assert.deepEqual(h.writes.map(write => write.body.purpose), required)
    assert.equal(h.writes[0].body.grantScope, 'direct_chat')
    assert.equal((await h.client().api.load()).complete, false)
    // An existing wider grant already covers chat. Reading or confirming chat leaves it untouched.
    h.seed('ai_text_processing')
    const again = open()
    assert.equal((await again.grant(await again.load())).complete, true)
    assert.equal(h.writes.length, required.length)
  }
})

test('older servers and revoked text storage cannot receive a broad fallback grant from a chat', async () => {
  const h = await harness()
  const chat = h.client(h.sessionId, new AbortController(), 'directChat').api
  await assert.rejects(chat.load(), error => error.code === 'DIRECT_CHAT_SCOPE_UNSUPPORTED')
  h.metaTransform = meta => ({...meta, requiresProductionModelConsent: true, directTextProcessing: meta.aiTextProcessing})
  await assert.rejects(chat.load(), error => error.code === 'DIRECT_CHAT_STORAGE_REQUIRED')
  assert.equal(h.writes.length, 0)
})

test('a chat permission sheet opened before withdrawal on another device cannot override that withdrawal', async () => {
  const h = await harness()
  h.seed('privacy_notice'); h.seed('private_story_storage'); h.seed('ai_text_processing')
  h.metaTransform = meta => ({...meta, requiresProductionModelConsent:true, directTextProcessing:meta.aiTextProcessing})
  const chat = h.client(h.sessionId, new AbortController(), 'directChat').api
  const shown = await chat.load()
  h.seed('ai_text_processing')
  h.record(h.sessionId, 'ai_text_processing').decision = 'revoke'
  await assert.rejects(chat.grant(shown), error => error.code === 'CONSENT_CHANGED')
  assert.equal(h.writes.length, 0)
})

function welcome(h, availability = true, production = true) {
  h.metaTransform = meta => {
    if (availability !== null) meta.directChatModelAvailable = availability
    meta.requiresProductionModelConsent = production
    meta.directTextProcessing = { ...meta.aiTextProcessing }
    if (h.record(h.sessionId, 'ai_text_processing')?.grantScope === 'direct_chat') {
      meta.aiTextProcessing = { allowed: false, authorizationVersion: meta.directTextProcessing.authorizationVersion }
    }
    return meta
  }
  return h.client(h.sessionId, new AbortController(), 'onboarding').api
}

test('first-use check reads just the signed-in account, ignores returning or revoked users and refuses missing evidence', async () => {
  const h = await harness(), api = welcome(h)
  assert.equal(await api.isFirstUse(), true)
  assert.deepEqual(h.calls.map(call => call.path), ['/v1/accounts/me/consents?limit=1'])
  assert.equal(h.calls[0].expectedSession, h.sessionId)
  for (const change of [
    meta => { delete meta.currentAuthorizationVersions.private_story_storage },
    meta => { meta.currentAuthorizationVersions.private_photo_storage = 1 },
    meta => { meta.currentDecisions.ai_text_processing = 'revoke' },
  ]) {
    h.metaTransform = meta => { change(meta); return meta }
    assert.equal(await api.isFirstUse(), false)
  }
  h.beforeFetch = () => json([{ id: randomUUID() }], { currentAuthorizationVersions: {
    privacy_notice: 0, private_story_storage: 0, ai_text_processing: 0,
  }, currentDecisions: {} })
  assert.equal(await api.isFirstUse(), false)
  assert.equal(h.writes.length, 0)
})

test('first agreement covers only story storage and eligible direct text chat, with an optional production grant', async () => {
  for (const production of [false, true]) {
    const h = await harness(), api = welcome(h, true, production)
    const shown = await api.load()
    assert.equal(shown.directChatModelAvailable, true)
    const purposes = ['privacy_notice', 'private_story_storage', 'ai_text_processing', ...(production ? ['production_model_execution'] : [])]
    assert.deepEqual(Array.from(shown.documents, d => d.purpose), purposes)
    assert.equal(h.writes.length, 0)
    assert.equal((await api.grant(shown)).complete, true)
    assert.equal(await api.isFirstUse(), false)
    assert.deepEqual(h.writes.map(w => w.body.purpose), purposes)
    assert.equal(h.writes[2].body.grantScope, 'direct_chat')
    assert(h.writes.every(w => w.sessionId === h.sessionId && w.body.expectedAuthorizationVersion === 0))
    assert.equal(h.calls.filter(c => c.path.startsWith('/v1/policies/') && !c.path.includes('/current')).length, purposes.length)
    for (const scope of ['story', 'directChat']) {
      const next = h.client(h.sessionId, new AbortController(), scope).api
      assert.equal((await next.load()).complete, true)
    }
    assert.equal((await h.client().api.load()).allowed.ai_text_processing, false)
    h.seed('ai_text_processing')
    const existing = await api.load()
    assert.equal((await api.grant(existing)).complete, true)
    assert.equal(h.writes.length, purposes.length)
    assert.equal(h.record(h.sessionId, 'ai_text_processing').grantScope, undefined)
  }
})

test('unavailable or unsupported private chat yields just storage and does not expand when service turns on', async () => {
  for (const availability of [false, null, 'unsupported']) {
    const h = await harness(), api = welcome(h, availability)
    if (availability === 'unsupported') h.metaTransform = meta => ({ ...meta, directChatModelAvailable: true })
    const shown = await api.load()
    assert.equal(shown.directChatModelAvailable, false)
    assert.deepEqual(Array.from(shown.documents, d => d.purpose), ['privacy_notice', 'private_story_storage'])
    welcome(h, true)
    assert.equal((await api.grant(shown)).complete, true)
    assert.deepEqual(h.writes.map(w => w.body.purpose), ['privacy_notice', 'private_story_storage'])
  }
})

test('only-save choice survives a lost response and never grants chat when the sheet reopens', async () => {
  const h = await harness(), api = welcome(h), shown = await api.load()
  h.afterPost = () => { h.afterPost = undefined; throw TypeError('Lost storage receipt') }
  await assert.rejects(api.grantStorage(shown), /Lost storage receipt/)
  const resume = welcome(h)
  assert.equal(await resume.isFirstUse(), true)
  assert.equal((await resume.load()).directChatModelAvailable, false)
  assert.equal((await resume.retry()).complete, true)
  assert.equal(await resume.isFirstUse(), false)
  assert.deepEqual(h.writes.map(w => w.body.purpose), ['privacy_notice', 'private_story_storage'])
  assert.equal(h.calls.filter(c => c.method === 'POST')[1].key, h.writes[0].key)
})

test('first agreement rejects a change in eligibility, withdrawal or policy, and cannot move to a different session', async () => {
  for (const mode of ['model', 'withdrawal', 'storage-policy', 'session']) {
    const h = await harness(), api = welcome(h), shown = await api.load()
    let submit = () => api.grant(shown)
    if (mode === 'model') welcome(h, false)
    if (mode === 'withdrawal') {
      h.seed('privacy_notice')
      h.seed('ai_text_processing')
      h.record(h.sessionId, 'ai_text_processing').decision = 'revoke'
    }
    if (mode === 'storage-policy') {
      h.policies.get('private_story_storage').version++
      submit = () => api.grantStorage(shown)
    }
    if (mode === 'session') {
      const other = randomUUID()
      h.switchSession(other)
      const next = h.client(other, new AbortController(), 'onboarding').api
      submit = () => next.grant(shown)
    }
    await assert.rejects(submit(), e => e.code === 'CONSENT_CHANGED')
    assert.equal(h.writes.length, 0)
  }
})

test('interrupted first agreement cannot resume AI work once chat is unavailable or storage was withdrawn', async () => {
  for (const mode of ['offline', 'withdraw']) {
    const h = await harness(), api = welcome(h)
    h.afterPost = call => { if (call.body.purpose === 'private_story_storage') throw TypeError('Lost response') }
    await assert.rejects(api.grant(await api.load()), /Lost response/)
    const next = welcome(h, mode !== 'offline')
    if (mode === 'withdraw') {
      h.seed('private_story_storage')
      h.record(h.sessionId, 'private_story_storage').decision = 'revoke'
    }
    await assert.rejects(next.retry(), e => e.code === 'CONSENT_CHANGED')
    assert.equal(next.hasPending, false)
    assert.deepEqual(h.writes.map(w => w.body.purpose), ['privacy_notice', 'private_story_storage'])
  }
})

test('photo-safety notice updates require a newly read explicit agreement without silently renewing any image or AI permission',async()=>{
 const h=await harness();h.seedAll();const {api}=h.client(),old=await api.load();assert.equal(old.complete,true)
 const updated=['privacy_notice','private_photo_storage','private_person_photo_storage','gift_delivery_photo_storage','private_chat_photo_storage']
 for(const purpose of updated)h.policies.get(purpose).version++
 const shown=await api.load();assert.equal(shown.complete,false);assert.equal(shown.noticeAcknowledged,false);assert.equal(h.writes.length,0)
 assert(h.definitions.every(({purpose})=>shown.allowed[purpose]===false))
 await assert.rejects(api.grant(old),e=>e.code==='CONSENT_CHANGED');assert.equal(h.writes.length,0)
 assert.equal((await api.grant(shown)).complete,true);assert.equal(h.writes.length,19)
 assert.equal(h.writes[0].body.purpose,'privacy_notice')
 for(const purpose of updated)assert.equal(h.record(h.sessionId,purpose).version,2)
 assert(h.writes.every(write=>write.body.expectedAuthorizationVersion===1))
})

test('a post photo choice grants only private post photo storage and never overrides a newer decision', async () => {
  const h = await harness()
  h.seed('privacy_notice')
  h.seed('private_story_storage')
  const { api } = h.client(undefined, undefined, 'postPhotos')
  const shown = await api.load()
  assert.deepEqual(Object.keys(shown.versions), ['privacy_notice', 'private_photo_storage'])
  assert.equal((await api.grant(shown)).complete, true)
  assert.deepEqual(h.writes.map(w => w.body.purpose), ['private_photo_storage'])
  await assert.rejects(api.grant(shown), error => error.code === 'CONSENT_CHANGED')
  assert.equal(h.writes.length, 1)
})

test('post photos never renew a changed privacy notice or override a pending withdrawal', async () => {
  const h = await harness()
  h.seedAll()
  const { api } = h.client(undefined, undefined, 'postPhotos')
  const purpose = 'private_photo_storage', policy = h.policies.get(purpose)
  const body = { purpose, policyId: policy.id, version: policy.version, expectedAuthorizationVersion: 1, decision: 'revoke' }
  h.store.setItem(h.legacyKey(h.sessionId, purpose), JSON.stringify({ decision: 'revoke', steps: [{ key: randomUUID(), body }] }))
  const shown = await api.load()
  assert.equal(shown.complete, false)
  await assert.rejects(api.grant(shown), error => error.code === 'POST_PHOTO_PENDING_PERMISSION')
  h.policies.get('privacy_notice').version++
  await assert.rejects(api.load(), error => error.code === 'POST_STORAGE_REQUIRED')
  assert.equal(h.writes.length, 0)
})

const story = 'private_story_storage', text = 'ai_text_processing', production = 'production_model_execution'
const featureCases = {
  storyAccess: ['private_story_storage'],
  postAccess: ['private_story_storage'],
  letter: ['private_letter_storage'], letterAccess: ['private_letter_storage'],
  letterReply: [story, 'private_letter_storage', 'person_letter_replies', production],
  gift: ['virtual_gift_storage'], giftPhoto: ['virtual_gift_storage', 'gift_delivery_photo_storage'],
  giftReturn: ['virtual_gift_storage', 'person_gift_returns', production],
  characterVoice: [story, 'private_person_voice_storage'], profilePhoto: [story, 'private_person_photo_storage'],
  chatPhoto: [story, 'private_chat_photo_storage', 'person_chat_image_replies', production],
  chatCamera: [story, 'private_chat_photo_storage', 'person_chat_image_replies', production],
  speech: [story, 'private_chat_reply_speech', production], voiceCall: [story, 'person_voice_calls', production],
  gather: [story, 'person_gather_replies', production], memories: [story, text, production],
  worldAction: [story, text, 'person_world_actions', production],
  storyBranch: [story, text, 'person_story_branches', production],
  offlineLife: [story, text, 'person_world_actions', 'person_offline_life', production],
}

test('chat can keep a valid legacy grant while private posts require an explicit current text decision', async () => {
  const h = await harness(undefined,true)
  h.seed('privacy_notice');h.seed('private_story_storage')
  h.metaTransform = meta => {
    if (meta.storyStorage.authorizationVersion === 1) delete meta.storyStorage.privateFeedAllowed
    return meta
  }
  const chat = h.client(undefined,undefined,'storyAccess').api
  const posts = h.client(undefined,undefined,'postAccess').api
  assert.equal(await chat.alreadyAllowed(),true)
  assert.equal((await chat.load()).complete,true)
  assert.equal(await posts.alreadyAllowed(),false)
  const review = await posts.load()
  assert.equal(review.previousTextGrant,true)
  assert.equal(review.complete,false)
  assert.equal(h.writes.length,0)
  assert.equal((await posts.grant(review)).complete,true)
  assert.equal(await posts.alreadyAllowed(),true)
  assert.deepEqual(h.writes.map(x=>x.body.purpose),['private_story_storage'])
})

test('every task requests only its own policies and gets explicit per-purpose receipts once', async t => {
  const expected = Object.keys(featureCases).sort()
  assert.deepEqual((await harness()).scopes.sort(), expected)
  for (const [scope, uses] of Object.entries(featureCases)) await t.test(scope, async () => {
    for (const productionRequired of [true, false]) {
      const h = await harness(undefined, true)
      h.metaTransform = value => ({...value, requiresProductionModelConsent: productionRequired})
      const { api } = h.client(undefined, undefined, scope)
      assert.equal(await api.alreadyAllowed(), false)
      const shown = await api.load()
      const needed = ['privacy_notice', ...uses.filter(use => use !== production || productionRequired)]
      assert.deepEqual(Array.from(shown.documents, d => d.purpose).sort(), needed.slice().sort())
      assert.equal(h.writes.length, 0)
      await assert.rejects(api.grant(copy(shown)), {code:'CONSENT_CHANGED'})
      assert.equal(h.writes.length, 0)
      assert.equal((await api.grant(shown)).complete, true)
      assert.deepEqual(h.writes.map(item => item.body.purpose).sort(), needed.slice().sort())
      assert.equal(new Set(h.writes.map(item => item.key)).size, needed.length)
      const next = h.client(undefined, undefined, scope).api
      const before = h.calls.length
      assert.equal(await next.alreadyAllowed(), true)
      assert.deepEqual(h.calls.slice(before).map(item => item.path), ['/v1/accounts/me/consents?limit=1'])
      assert.equal(h.writes.length, needed.length)
    }
  })
})

test('a letter reply upgrades only missing choices and never enables chat or other AI features', async () => {
  const h = await harness()
  h.seed('privacy_notice'); h.seed(story)
  const store = h.client(undefined, undefined, 'letter').api
  await store.grant(await store.load())
  assert.equal(await h.client(undefined, undefined, 'letterAccess').api.alreadyAllowed(),true)
  h.metaTransform = value => ({...value, requiresProductionModelConsent:true, letterReplyModelAvailable:true})
  const reply = h.client(undefined, undefined, 'letterReply').api
  assert.equal(await reply.alreadyAllowed(),false)
  await reply.grant(await reply.load())
  assert.deepEqual(h.writes.map(w => w.body.purpose),['private_letter_storage','person_letter_replies',production])
  assert.equal(await h.client(undefined, undefined, 'gather').api.alreadyAllowed(),false)
  assert.equal(await h.client(undefined, undefined, 'voiceCall').api.alreadyAllowed(),false)
})

test('unavailable, indeterminate, stale, cross-account and changed permissions cannot submit a new task', async () => {
  for (const scenario of ['unavailable','missing flag','new purposes','version','session','policy','revoking']) {
    const h=await harness(), purpose='private_letter_storage'
    h.seed('privacy_notice');h.seed(story);h.seed(purpose)
    let productionRequired=false, available=true
    h.metaTransform = value => ({...value,requiresProductionModelConsent:productionRequired,letterReplyModelAvailable:available})
    const {api}=h.client(undefined,undefined,'letterReply')
    const shown=await api.load()
    if(scenario==='unavailable')available=false
    if(scenario==='missing flag')productionRequired=undefined
    if(scenario==='new purposes')productionRequired=true
    if(scenario==='version')h.seed(story)
    if(scenario==='session')h.switchSession(randomUUID())
    if(scenario==='policy')h.policies.get(purpose).version++
    if(scenario==='revoking'){
      const body={purpose,policyId:h.policies.get(purpose).id,version:1,decision:'revoke',expectedAuthorizationVersion:1}
      h.store.setItem(h.legacyKey(h.sessionId,purpose),JSON.stringify({decision:'revoke',steps:[{key:randomUUID(),body}]}))
      assert.equal(await h.client(undefined,undefined,'letter').api.alreadyAllowed(),false)
    }
    await assert.rejects(api.grant(shown), error=>['FEATURE_UNAVAILABLE','INVALID_RESPONSE','CONSENT_CHANGED','UNAUTHENTICATED','FEATURE_PENDING_PERMISSION'].includes(error.code))
    assert.equal(h.writes.length,0,scenario)
  }
})

test('an interrupted AI letter grant reuses its receipt key without resending an unrelated consent',async()=>{
  const h=await harness()
  h.seed('privacy_notice');h.seed(story)
  h.metaTransform=value=>({...value,requiresProductionModelConsent:true})
  const first=h.client(undefined,undefined,'letterReply').api
  let lost=false
  h.afterPost=call=>{if(!lost&&call.body.purpose==='person_letter_replies'){lost=true;throw new TypeError('offline')}}
  await assert.rejects(first.grant(await first.load()),/offline/)
  assert.equal(first.hasPending,true)
  assert.equal(h.changed.length,0)
  const next=h.client(undefined,undefined,'letterReply').api
  assert.equal(await next.alreadyAllowed(),false)
  assert.equal((await next.retry()).complete,true)
  assert.deepEqual(h.writes.map(w=>w.body.purpose),['private_letter_storage','person_letter_replies',production])
  const attempts=h.calls.filter(c=>c.body?.purpose==='person_letter_replies')
  assert.equal(attempts.length,2)
  assert.equal(attempts[0].key,attempts[1].key)
  assert.equal(h.changed.length,1)
})

test('an explicit personal save never starts AI, never reopens a withdrawn purpose or acknowledges a notice', async t => {
  for (const [scope, purpose] of [['letter','private_letter_storage'], ['gift','virtual_gift_storage']]) {
    await t.test(scope, async () => {
      const h = await harness(undefined, true)
      const {api} = h.client(undefined, undefined, scope)
      assert.equal(await api.saveAsRequested(), false)
      assert.equal(h.writes.length, 0)
      h.seed('privacy_notice')
      assert.equal(await api.saveAsRequested(), true)
      assert.deepEqual(h.writes.map(w => w.body.purpose), [purpose])
      assert.equal(await api.saveAsRequested(), true)
      assert.equal(h.writes.length, 1)
      h.policies.get(purpose).version++
      assert.equal(await api.saveAsRequested(), false)
      assert.equal(h.writes.length, 1)
    })
    await t.test(scope + ' after withdrawal', async () => {
      const h = await harness(undefined, true)
      h.seed('privacy_notice')
      const key = scope === 'letter' ? 'letterStorage' : 'giftStorage'
      h.metaTransform = meta => {
        meta.currentDecisions[purpose] = 'revoke'
        meta.currentAuthorizationVersions[purpose] = 2
        meta[key] = {allowed:false, authorizationVersion:2}
        return meta
      }
      assert.equal(await h.client(undefined, undefined, scope).api.saveAsRequested(), false)
      assert.equal(h.writes.length, 0)
    })
  }
  const h = await harness(undefined, true)
  h.seed('privacy_notice')
  for (const scope of ['all', 'story', 'directChat', 'personPhotos', ...h.scopes.filter(s => s !== 'letter' && s !== 'gift')]) {
    assert.equal(await h.client(undefined, undefined, scope).api.saveAsRequested(), false, scope)
  }
  assert.equal(h.writes.length, 0)
})

test('keep chats only for new, unrelated letter or gift grants with stable privacy and chat access', async () => {
  for (const scenario of ['letter', 'gift', 'letterReply', 'renew', 'changed', 'noHistory', 'newNotice', 'unknown']) {
    const h = await harness(undefined, true)
    if (scenario !== 'newNotice') h.seed('privacy_notice')
    if (scenario !== 'noHistory' && scenario !== 'newNotice') h.seed(story)
    if (scenario === 'renew') {
      h.seed('private_letter_storage')
      h.record(h.sessionId, 'private_letter_storage').decision = 'revoke'
    }
    h.metaTransform = meta => {
      if (scenario !== 'unknown') meta.directTextProcessing = {...meta.aiTextProcessing}
      meta.requiresProductionModelConsent = true
      if (scenario === 'changed' && h.writes.length) {
        meta.storyStorage.authorizationVersion++
        meta.currentAuthorizationVersions[story]++
      }
      return meta
    }
    const scope = ['gift','letterReply'].includes(scenario) ? scenario : 'letter'
    const {api} = h.client(undefined, undefined, scope)
    await api.grant(await api.load())
    assert.equal(h.changes.length, 1)
    assert.equal(h.changes[0].retainChatCache, ['letter','gift','letterReply'].includes(scenario), scenario)
  }
})

test('a lost first-save response resumes only a confirmed grant for that purpose and current document', async () => {
  for (const scenario of ['confirmed', 'changed', 'withdrawn', 'stillMissing']) {
    const h = await harness(undefined, true), purpose = 'private_letter_storage'
    h.seed('privacy_notice')
    h.afterPost = () => { throw TypeError('offline') }
    if (scenario === 'stillMissing') h.beforeFetch = call => {
      if (call.method === 'POST') throw TypeError('offline')
    }
    const save = () => h.client(undefined, undefined, 'letter').api
    await assert.rejects(save().saveAsRequested(), /offline/)
    assert.equal(save().hasPending, true)
    if (scenario === 'changed') h.policies.get(purpose).version++
    if (scenario === 'withdrawn') {
      h.seed(purpose)
      h.record(h.sessionId, purpose).decision = 'revoke'
    }
    assert.equal(await save().saveAsRequested(), scenario === 'confirmed', scenario)
    assert.equal(save().hasPending, scenario !== 'confirmed')
    assert.equal(h.calls.filter(call => call.method === 'POST').length, 1)
    assert.equal(h.changes.length, scenario === 'confirmed' ? 1 : 0)
  }
})

test('only complete plain-text policy documents can reach the consent sheet or its session cache', async () => {
  for (const [type, body, status] of [
    ['application/json', '{"data":[]}', 200], ['text/html', '<html>Unavailable</html>', 200],
    ['text/plain', 'Partial text', 206], ['text/plain', '   ', 200], ['text/plain', 'x'.repeat(500001), 200],
  ]) {
    const h = await harness()
    const { api } = h.client(h.sessionId, new AbortController(), 'story')
    h.beforeFetch = ({ path }) => /^\/v1\/policies\/[a-f0-9-]+\//.test(path)
      ? new Response(body, { status, headers: { 'Content-Type': type } }) : undefined
    await assert.rejects(api.load(), error => error.status === 502 && error.code === 'INVALID_RESPONSE')
    h.beforeFetch = undefined
    const recovered = await api.load()
    assert.equal(recovered.documents.length, 2)
    assert.ok(recovered.documents.every(doc => doc.text === 'Current policy for ' + doc.purpose))
    assert.ok(h.calls.every(call => call.method === 'GET'))
  }
})
