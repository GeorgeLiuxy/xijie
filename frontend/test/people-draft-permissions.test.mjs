import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import vm from 'node:vm'
import ts from '../../node_modules/typescript/lib/typescript.js'

const json = (data, meta) => new Response(JSON.stringify({ data, ...(meta ? { meta } : {}) }))
const denied = status => new Response('{}', { status })
const defer = () => { let resolve; const promise = new Promise(value => { resolve = value }); return { promise, resolve } }
const consent = (allowed = true) => ({
  currentAuthorizationVersions: { privacy_notice: 1, private_story_storage: 1 },
  currentDecisions: { privacy_notice: 'acknowledge', private_story_storage: 'grant' },
  storyStorage: { allowed, authorizationVersion: 1, ...(allowed ? { privateFeedAllowed: true } : {}) },
  personPhotoStorage: { allowed, authorizationVersion: 1 },
})
const policies = ['privacy_notice', 'private_story_storage'].map(kind => ({ id: randomUUID(), kind, version: 1, documentUrl: '/v1/policies/' + kind }))
const savedDraft = body => ({ id: randomUUID(), status: 'draft', version: 1, updatedAt: new Date().toISOString(), media: [], ...body })
const code = ts.transpileModule(await readFile(new URL('../src/auth/PeopleDraftExperience.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.React },
}).outputText

// Exercise the real draft hook and Sheet element contract with controlled I/O.
// The shared statement's own agreement client and actual device are separate checks.
async function harness(fetcher, options = {}) {
  let stateIndex = 0, refIndex = 0, effectIndex = 0, unauthorized = 0
  const states = [], refs = [], effects = [], pending = [], calls = [], previews = []
  const createElement = (type, props, ...children) => ({ type, props: { ...props, children: children.length === 1 ? children[0] : children } })
  const context = vm.createContext({
    fetch: async (path, init) => { calls.push({ path, ...init, method: init?.method ?? 'GET' }); return fetcher(path, init) },
    Headers, URL, URLSearchParams, AbortController, DOMException, crypto: globalThis.crypto,
    location: { origin: 'http://localhost' }, document: { visibilityState: 'hidden', addEventListener() {}, removeEventListener() {} },
    window: { setTimeout: options.setTimeout ?? setTimeout, clearTimeout }, clearTimeout, console, React: { createElement },
  })
  const synthetic = values => new vm.SyntheticModule(Object.keys(values), function () { for (const [key, value] of Object.entries(values)) this.setExport(key, value) }, { context })
  class MediaError extends Error { constructor(status) { super('Controlled media failure'); this.status = status } }
  function Sheet() {}
  function PrivacyStatement() {}
  const imports = {
    react: synthetic({
      useCallback: value => value,
      useState(initial) { const i = stateIndex++; if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial; return [states[i], value => { states[i] = typeof value === 'function' ? value(states[i]) : value }] },
      useRef(initial) { const i = refIndex++; return refs[i] ?? (refs[i] = { current: initial }) },
      useEffect(fn, deps) { const i = effectIndex++, old = effects[i]; if (!old || deps.some((value, j) => value !== old.deps[j])) pending.push(() => { old?.cleanup?.(); effects[i] = { deps, cleanup: fn() } }) },
    }),
    '../i18n': synthetic({ useI18n: () => ({ lang: 'zh-CN' }), isZh: () => true, WORLD_IDS: ['courtyard'] }),
    '../ui': synthetic({ Sheet }), './PrivacyStatement': synthetic({ PrivacyStatement }),
    '../serviceMedia': synthetic({ MediaError, mediaReviewMessage: () => undefined, preparePhotos: async photos => photos, socialPhotoDataUrl: async () => 'data:image/png;base64,cGhvdG8=' }),
    '../servicePersonPhotos': synthetic({ usePersonPhotoMedia: () => ({ urls: {}, client: options.client ?? (options.photoDenied ? { upload: async () => { throw Object.assign(new MediaError(403), { code: 'PERSON_PHOTO_STORAGE_PERMISSION_REQUIRED' }) } } : undefined) }), personPhotos: value => value.media ?? [] }),
    '../guestJournal': synthetic(Object.fromEntries(['prepareGuestPersonDraft','readGuestJournal','recordGuestPersonDraft'].map(key => [key, () => assert.fail('A normal draft must not touch guest storage')]))),
  }
  const module = new vm.SourceTextModule(code, { context })
  await module.link(spec => imports[spec] ?? Promise.reject(new Error('Unexpected import ' + spec))); await module.evaluate()
  const scope = { accountId: randomUUID(), sessionId: randomUUID(), ...options.scope, onUnauthorized: () => { unauthorized++ } }
  const h = {
    scope, calls, previews, PrivacyStatement, Sheet,
    render(service = scope, flush = true) { stateIndex = refIndex = effectIndex = 0; const value = module.namespace.usePeopleDraft(service, options.onClose ?? (() => {}), '', value => previews.push(value), '', options.shelf); if (flush) h.flush(); return value },
    flush() { while (pending.length) pending.shift()() },
    sheets(api) { return module.namespace.PeopleDraftSheets({ draft: api, night: false }) },
    unmount() { effects.forEach(value => value?.cleanup?.()) },
    get unauthorized() { return unauthorized },
  }
  return h
}
const descendants = value => !value || typeof value !== 'object' ? [] : Array.isArray(value) ? value.flatMap(descendants) : [value, ...descendants(value.props?.children)]
function fill(h) { let api = h.render(); api.setField('displayName', '合成人物'); api.setField('story', '保留的原始故事'); return h.render() }
function statement(h, api) {
  const sheet = h.sheets(api), all = descendants(sheet), statements = all.filter(node => node.type === h.PrivacyStatement)
  assert.equal(sheet.type, h.Sheet); assert.equal(sheet.props.title, api.photoPermission ? '保存人物照片' : '保存人物资料')
  const later = sheet.props.footer
  assert.equal(later.type, 'button'); assert.equal(later.props.type, 'button')
  assert(later.props.children.includes('稍后决定，返回编辑'))
  assert.equal(later.props.onClick, api.photoPermission ? api.closePhotoPermission : api.dismissPermission)
  assert.equal(statements.length, 1)
  assert.equal(all.filter(node => node.type === 'input' && node.props.type === 'checkbox').length, 0)
  assert.equal(statements[0].props.sessionId, h.scope.sessionId)
  assert.equal(statements[0].props.key, h.scope.sessionId)
  return statements[0]
}

test('the picker retries the failed save rather than listing drafts again', async () => {
  let saves = 0, lists = 0
  const h = await harness(async (path, init) => {
    if (path.startsWith('/v1/person-drafts?')) { lists++; return json([], { nextCursor: null }) }
    if (path === '/v1/accounts/me/consents') return json([], consent())
    if (path === '/v1/person-drafts' && ++saves === 1) throw new TypeError('Receipt lost')
    return json(savedDraft(JSON.parse(init.body)))
  })
  fill(h).openPicker()
  await new Promise(resolve => setImmediate(resolve))
  await h.render().saveDraft()
  const retry = descendants(h.sheets(h.render())).find(node => node.type === 'button' && node.props.children === '重试')
  assert.ok(retry)
  await retry.props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(lists, 1)
  assert.equal(saves, 2)
  assert.equal(h.render().dirty, false)
  assert.equal(h.calls.filter(c => c.method === 'POST')[0].headers.get('Idempotency-Key'), h.calls.filter(c => c.method === 'POST')[1].headers.get('Idempotency-Key'))
  h.unmount()
})

test('editing after an uncertain create recovers its identity and never creates a second draft', async () => {
  let created
  const h = await harness(async (path, init) => {
    if (path === '/v1/accounts/me/consents') return json([], consent())
    if (!created) { created = savedDraft(JSON.parse(init.body)); throw new TypeError('Receipt lost') }
    if (init.method === 'PATCH') return json({ ...created, ...JSON.parse(init.body), version: 2 })
    return json(created)
  })
  await fill(h).saveDraft()
  h.render().setField('story', '新增的内容')
  await h.render().saveDraft()
  assert.equal(h.calls.filter(c => c.method !== 'GET').length, 1, 'never silently transmit text the user has edited')
  const recovery = h.render().feedback.recover
  assert.equal(recovery.label, '重试上次保存')
  await recovery.run()
  await recovery.run()
  const writes = h.calls.filter(c => c.method !== 'GET')
  assert.equal(writes.length, 2)
  assert.equal(writes[0].body, writes[1].body)
  assert.equal(writes[0].headers.get('Idempotency-Key'), writes[1].headers.get('Idempotency-Key'))
  assert.equal(h.render().fields.story, '新增的内容')
  if (h.render().dirty) await h.render().saveDraft()
  assert.equal(h.calls.at(-1).path, '/v1/person-drafts/' + created.id)
  assert.equal(h.calls.at(-1).method, 'PATCH')
  assert.equal(h.calls.at(-1).headers.get('If-Match'), '"v1"')
  assert.equal(h.render().dirty, false)
  h.unmount()
})

test('a stalled request releases the form, keeps input and does not resubmit on its own', async () => {
  const entered = defer()
  let timeout, failure = true, submissions = 0
  const h = await harness(async (path, init) => {
    if (path === '/v1/accounts/me/consents') return json([], consent())
    submissions++
    if (!failure) return json(savedDraft(JSON.parse(init.body)))
    entered.resolve()
    return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)))
  }, { setTimeout: (fn, ms) => { assert.equal(ms, 12000); timeout = fn; return 1 } })
  const pending = fill(h).saveDraft()
  await entered.promise
  assert.equal(h.render().busy, true)
  timeout(); await pending
  assert.equal(h.render().busy, false)
  assert.equal(h.render().fields.story, '保留的原始故事')
  assert.equal(h.render().feedback.kind, 'error')
  assert.equal(submissions, 1)
  failure = false
  await h.render().saveDraft()
  assert.equal(submissions, 2)
  assert.equal(h.render().dirty, false)
  h.unmount()
})

test('pausing retains original retry identity in one session, never saves on mount and respects discard', async () => {
  let closed = 0, failed = true
  const shelf = { value: undefined, change(value) { this.value = value }, complete() { this.value = undefined } }
  const keys = []
  const fetcher = async (path, init) => {
    if (path === '/v1/accounts/me/consents') return json([], consent())
    keys.push(init.headers.get('Idempotency-Key'))
    if (failed) throw new TypeError('Lost receipt')
    return json(savedDraft(JSON.parse(init.body)))
  }
  const first = await harness(fetcher, { shelf, onClose: () => closed++ })
  await fill(first).saveDraft()
  first.render().close()
  first.render().pauseSearch()
  assert.equal(closed, 1)
  assert.ok(shelf.value)
  first.unmount()
  for (const scope of [{ ...first.scope, sessionId: randomUUID() }, { ...first.scope, accountId: randomUUID() }]) {
    const other = await harness(fetcher, { shelf, scope })
    assert.equal(other.render().fields.story, '')
    assert.ok(shelf.value)
    other.unmount()
  }
  const next = await harness(fetcher, { shelf, scope: first.scope, onClose: () => closed++ })
  assert.equal(next.render().fields.story, '保留的原始故事')
  assert.equal(next.calls.length, 0)
  assert.equal(shelf.value, undefined)
  failed = false
  await next.render().saveDraft()
  assert.equal(keys.length, 2)
  assert.equal(keys[0], keys[1])
  next.render().setField('story', '放弃新编辑')
  next.render().close()
  next.render().discardEdits()
  assert.equal(closed, 2)
  assert.equal(shelf.value, undefined)
  next.unmount()
})

test('a photo alone cannot start a service preview and a story can start without photos', async () => {
  const h = await harness(async route => { throw Error('Unexpected route ' + route) })
  let api = h.render()
  api.setField('displayName', '阿远')
  api.setField('story', '  ')
  api = h.render()
  await api.addPhotos([new File(['photo'], 'photo.png', { type: 'image/png' })])
  api = h.render()
  assert.equal(api.photos.length, 1)
  assert.equal(api.canPreview, false)
  await api.saveDraft('preview')
  api = h.render()
  assert.equal(api.feedback.kind, 'error')
  assert.equal(h.calls.length, 0)
  assert.equal(api.photos.length, 1)
  api.removePhoto(0)
  api.setField('story', 'TA 常在窗边看书。')
  api = h.render()
  assert.equal(api.photos.length, 0)
  assert.equal(api.canPreview, true)
  h.unmount()
})

test('one statement resumes the original save or preview only after a fresh authoritative read, without another grant', async t => {
  for (const mode of ['save', 'preview']) await t.test(mode, async () => {
    let allowed = false, draft
    const world = randomUUID(), preview = randomUUID()
    const h = await harness(async (route, init) => {
      if (route === '/v1/accounts/me/consents') return json([], consent(allowed))
      if (route.startsWith('/v1/policies/current')) return json(policies)
      if (route === '/v1/person-drafts' && init.method === 'POST') { draft = savedDraft(JSON.parse(init.body)); return json(draft) }
      if (route === '/v1/worlds') return json([{ id: world, code: 'courtyard', enabled: true }])
      if (route.endsWith('/previews') && init.method === 'POST') { assert.equal(JSON.parse(init.body).worldPreferenceId, world); return json({ id: preview }) }
      if (route.endsWith('/previews/' + preview)) return json({ id: preview, status: 'succeeded', renderMode: 'user_input', draftVersion: 1, suggestedWorldId: world })
      throw Error('Unexpected route ' + route)
    })
    let api = fill(h); await api.saveDraft(mode, 'courtyard'); api = h.render()
    assert.equal(api.permission.mode, mode); assert.equal(h.calls.filter(call => call.method !== 'GET').length, 0)
    const component = statement(h, api), before = h.calls.length
    assert.equal(component.props.scope, 'story')
    allowed = true; await component.props.onAgreed(); api = h.render()
    assert.equal(h.calls[before].path, '/v1/accounts/me/consents')
    assert.equal(h.calls.filter(call => call.path === '/v1/person-drafts' && call.method === 'POST').length, 1)
    assert.equal(h.calls.filter(call => call.path === '/v1/accounts/me/consents' && call.method === 'POST').length, 0)
    assert.equal(api.fields.story, '保留的原始故事'); assert.equal(api.permission, null)
    assert.equal(api.journey?.preview.id, mode === 'preview' ? preview : undefined)
    assert.deepEqual(h.previews, mode === 'preview' ? ['courtyard'] : [])
    assert(h.calls.every(call => call.headers.get('X-Xijie-Expected-Session') === h.scope.sessionId))
    h.unmount()
  })
})

test('a grant decision alone, stale notice or stale authorization cannot resume a draft', async t => {
  const states = {
    allowedFalse: { ...consent(), storyStorage: { allowed: false, authorizationVersion: 1, privateFeedAllowed: true } },
    privateFeedFalse: { ...consent(), storyStorage: { allowed: true, authorizationVersion: 1, privateFeedAllowed: false } },
    noticeMissing: { ...consent(), currentDecisions: { private_story_storage: 'grant' } },
    noticeVersionZero: { ...consent(), currentAuthorizationVersions: { privacy_notice: 0, private_story_storage: 1 } },
    authorityVersionChanged: { ...consent(), storyStorage: { allowed: true, authorizationVersion: 2, privateFeedAllowed: true } },
  }
  for (const [name, current] of Object.entries(states)) await t.test(name, async () => {
    let state = consent(false)
    const h = await harness(async route => route === '/v1/accounts/me/consents' ? json([], state) : route.startsWith('/v1/policies/current') ? json(policies) : assert.fail('No write without current authority'))
    let api = fill(h); await api.saveDraft('preview'); api = h.render(); state = current
    await api.confirmAgreement(); api = h.render()
    assert.equal(api.permission.mode, 'preview'); assert.equal(api.fields.story, '保留的原始故事'); assert.equal(api.feedback.kind, 'error')
    assert.equal(h.calls.filter(call => call.method !== 'GET').length, 0); h.unmount()
  })
})

test('closing the statement preserves the draft and retires an already captured continuation', async () => {
  const h = await harness(async route => route === '/v1/accounts/me/consents' ? json([], consent(false)) : json(policies))
  let api = fill(h); await api.saveDraft('preview'); api = h.render(); const old = statement(h, api).props.onAgreed
  h.sheets(api).props.onClose(); const before = h.calls.length; await old(); api = h.render()
  assert.equal(h.calls.length, before); assert.equal(api.permission, null); assert.equal(api.fields.displayName, '合成人物'); assert.equal(api.fields.story, '保留的原始故事'); assert.equal(api.dirty, true); h.unmount()
})

test('rapid agreement callbacks serialize one continuation, and the completed callback cannot save twice', async () => {
  const gate = defer(); let reads = 0
  const h = await harness(async (route, init) => {
    if (route === '/v1/accounts/me/consents') return ++reads === 1 ? json([], consent(false)) : gate.promise
    if (route.startsWith('/v1/policies/current')) return json(policies)
    if (route === '/v1/person-drafts') return json(savedDraft(JSON.parse(init.body)))
    throw Error(route)
  })
  let api = fill(h); await api.saveDraft(); api = h.render(); const callback = api.confirmAgreement
  const first = callback(), second = callback(); gate.resolve(json([], consent())); await Promise.all([first, second]); await callback()
  assert.equal(h.calls.filter(call => call.method === 'POST').length, 1); assert.equal(reads, 2); h.unmount()
})

test('401 during agreement readback reports unauthorized and keeps entered fields', async () => {
  let reads = 0
  const h = await harness(async route => route === '/v1/accounts/me/consents' ? ++reads === 1 ? json([], consent(false)) : denied(401) : json(policies))
  let api = fill(h); await api.saveDraft(); api = h.render(); await api.confirmAgreement(); api = h.render()
  assert.equal(h.unauthorized, 1); assert.equal(api.fields.story, '保留的原始故事'); assert.equal(api.permission.mode, 'save'); assert.equal(h.calls.filter(call => call.method !== 'GET').length, 0); h.unmount()
})

test('a failed agreement read can be retried in the same mode without another grant or lost input', async () => {
  let reads = 0
  const h = await harness(async (route, init) => {
    if (route === '/v1/accounts/me/consents') return ++reads === 1 ? json([], consent(false)) : reads === 2 ? denied(503) : json([], consent())
    if (route.startsWith('/v1/policies/current')) return json(policies)
    if (route === '/v1/person-drafts') return json(savedDraft(JSON.parse(init.body)))
    throw Error(route)
  })
  let api = fill(h); await api.saveDraft(); api = h.render(); await api.confirmAgreement(); api = h.render()
  assert.equal(api.permission.mode, 'save'); assert.equal(api.fields.story, '保留的原始故事'); assert.equal(api.feedback.kind, 'error')
  assert.equal(h.calls.filter(call => call.method !== 'GET').length, 0)
  await api.confirmAgreement(); api = h.render(); assert.equal(api.permission, null); assert.equal(api.dirty, false)
  assert.equal(h.calls.filter(call => call.method === 'POST').length, 1); assert.equal(h.calls.filter(call => call.path === '/v1/accounts/me/consents' && call.method === 'POST').length, 0); h.unmount()
})

test('an old-session agreement cannot continue before effect cleanup or after a late read', async () => {
  const gate = defer(), started = defer(); let reads = 0
  const h = await harness(async route => {
    if (route === '/v1/accounts/me/consents') { if (++reads === 1) return json([], consent(false)); started.resolve(); return gate.promise }
    return json(policies)
  })
  let api = fill(h); await api.saveDraft('preview'); api = h.render(); const old = api, continuing = old.confirmAgreement(); await started.promise
  const next = { ...h.scope, sessionId: randomUUID() }; h.render(next, false)
  const before = h.calls.length; await old.confirmAgreement(); old.agreementContext.onUnauthorized(); assert.equal(h.calls.length, before); assert.equal(h.unauthorized, 0)
  gate.resolve(json([], consent())); await continuing
  api = h.render(next); assert.equal(h.calls.filter(call => call.method !== 'GET').length, 0); assert.equal(h.previews.length, 0); assert.equal(api.fields.story, '保留的原始故事'); h.unmount()
})

test('advanced management still withdraws with the original version and returns to the draft picker', async () => {
  let current = consent()
  const h = await harness(async (route, init) => {
    if (route === '/v1/accounts/me/consents' && init.method === 'POST') { const body = JSON.parse(init.body); assert.equal(body.purpose, 'private_story_storage'); assert.equal(body.decision, 'revoke'); assert.equal(body.expectedAuthorizationVersion, 1); assert.equal(body.policyId, policies[1].id); current = { ...consent(false), currentAuthorizationVersions: { privacy_notice: 1, private_story_storage: 2 }, currentDecisions: { privacy_notice: 'acknowledge', private_story_storage: 'revoke' }, storyStorage: { allowed: false, authorizationVersion: 2 } }; return json({}) }
    if (route === '/v1/accounts/me/consents') return json([], current)
    if (route.startsWith('/v1/policies/current')) return json(policies)
    throw Error(route)
  })
  let api = fill(h); await api.openPermissions(); api = h.render(); const sheet = h.sheets(api)
  assert.equal(api.permission.mode, 'manage'); assert.equal(descendants(sheet).filter(node => node.type === h.PrivacyStatement).length, 0)
  await api.withdrawPermission(); api = h.render(); assert.equal(api.permission.consent.currentDecisions.private_story_storage, 'revoke'); assert.equal(h.calls.filter(call => call.method === 'POST').length, 1)
  api.dismissPermission(); api = h.render(); assert.equal(api.picker, true); assert.equal(api.fields.story, '保留的原始故事'); h.unmount()
})

test('a pending photo is queued without making a second upload or blocking a text preview', async () => {
  const mediaId = randomUUID(), world = randomUUID(), preview = randomUUID()
  let draft, uploads = 0, selection
  const h = await harness(async (route, init) => {
    if (route === '/v1/accounts/me/consents') return json([], consent())
    if (route === '/v1/person-drafts') { draft = savedDraft(JSON.parse(init.body)); return json(draft) }
    if (route === '/v1/person-drafts/' + draft.id) {
      selection = JSON.parse(init.body)
      return json({ ...draft, version: 2, photoUpdate: 'pending', mediaIds: [] })
    }
    if (route === '/v1/worlds') return json([{ id: world, code: 'courtyard', enabled: true }])
    if (route.endsWith('/previews')) return json({ id: preview })
    if (route.endsWith('/' + preview)) return json({ id: preview, status: 'succeeded', renderMode: 'user_input', draftVersion: 2, suggestedWorldId: world })
    throw Error(route)
  }, { client: { upload: async (_, id, key, pending) => { uploads++; assert.equal(id, draft.id); pending(mediaId); return [] } } })
  let api = fill(h); await api.addPhotos([{}]); api = h.render()
  await api.saveDraft('preview'); api = h.render()
  assert.equal(uploads, 1)
  assert.deepEqual(selection, { mediaIds: [mediaId], allowPending: true })
  assert.deepEqual(h.previews, ['courtyard'])
  assert.equal(api.photos.length, 0)
  h.unmount()
})

test('photo agreement checks consent before any upload and resumes the original selection only after confirmation', async () => {
  let photoAllowed = false, uploads = 0
  const mediaId = randomUUID()
  const h = await harness(async (route, init) => {
    if (route === '/v1/accounts/me/consents') return json([], { ...consent(), personPhotoStorage: { allowed: photoAllowed, authorizationVersion: 1 } })
    if (route === '/v1/person-drafts') return json(savedDraft(JSON.parse(init.body)))
    if (route.startsWith('/v1/person-drafts/') && init.method === 'PATCH') return json({ ...savedDraft({displayName:'TA',story:'保留的原始故事'}), id:route.split('/').pop(), version:2, media:[{id:mediaId}], mediaIds:[mediaId] })
    throw Error(route)
  }, { client: { upload: async () => { uploads++; return [mediaId] } } })
  let api = fill(h); await api.addPhotos([{}]); api = h.render(); await api.saveDraft(); api = h.render()
  assert(api.photoPermission); statement(h, api); assert.equal(uploads,0); assert.equal(h.calls.filter(c=>c.method==='POST').length,0)
  await api.confirmPhotoAgreement(); api = h.render(); assert(api.photoPermission); assert.equal(api.feedback.kind, 'error')
  photoAllowed = true; const before = h.calls.length; await api.confirmPhotoAgreement(); api = h.render()
  assert.equal(h.calls[before].path, '/v1/accounts/me/consents'); assert.equal(api.photoPermission, undefined); assert.equal(uploads,1); assert.equal(api.photos[0].id,mediaId); assert.equal(api.fields.story, '保留的原始故事')
  assert.equal(h.calls.filter(call => call.method === 'POST').length, 1); h.unmount()
})

test('a lost draft receipt after agreeing to photos can be retried from the same picker with the original key', async () => {
  let allowed = false, saves = 0, uploads = 0
  const mediaId = randomUUID()
  const h = await harness(async (route, init) => {
    if (route.startsWith('/v1/person-drafts?')) return json([], { nextCursor: null })
    if (route === '/v1/accounts/me/consents') return json([], { ...consent(), personPhotoStorage: { allowed, authorizationVersion: 1 } })
    if (route === '/v1/person-drafts') {
      if (++saves === 1) throw new TypeError('Receipt lost')
      return json(savedDraft(JSON.parse(init.body)))
    }
    if (init.method === 'PATCH') return json({ ...savedDraft({displayName:'TA',story:'保留的原始故事'}), id:route.split('/').pop(), version:2, media:[{id:mediaId}], mediaIds:[mediaId] })
    throw Error(route)
  }, { client: { upload: async () => { uploads++; return [mediaId] } } })
  await fill(h).addPhotos([{}])
  h.render().openPicker()
  await new Promise(resolve => setImmediate(resolve))
  await h.render().saveDraft()
  const agree = statement(h, h.render()).props.onAgreed
  allowed = true
  await agree()
  const failed = h.render()
  assert.equal(failed.photos.length, 1)
  assert.equal(failed.fields.story, '保留的原始故事')
  const retry = descendants(h.sheets(failed)).find(node => node.type === 'button' && node.props.children === '重试')
  assert.ok(retry)
  await retry.props.onClick()
  const writes = h.calls.filter(call => call.method === 'POST')
  assert.equal(writes.length, 2)
  assert.equal(writes[0].headers.get('Idempotency-Key'), writes[1].headers.get('Idempotency-Key'))
  assert.equal(h.render().photos[0].id, mediaId)
  assert.equal(uploads, 1)
  h.unmount()
})

test('closing the photo statement aborts its continuation and keeps the selected photo and original draft', async () => {
  const gate = defer(), started = defer(); let reads = 0
  const h = await harness(async (route, init) => {
    if (route === '/v1/accounts/me/consents') { if (++reads === 1) return json([], consent()); started.resolve(); return gate.promise }
    if (route === '/v1/person-drafts') return json(savedDraft(JSON.parse(init.body)))
    throw Error(route)
  }, { photoDenied: true })
  let api = fill(h); await api.addPhotos([{}]); api = h.render(); await api.saveDraft(); api = h.render()
  const originalPhotos = [...api.photos], callback = statement(h, api).props.onAgreed, continuing = callback(); await started.promise
  api = h.render(); api.closePhotoPermission(); const before = h.calls.length; await callback(); gate.resolve(json([], consent())); await continuing; api = h.render()
  assert.equal(h.calls.length, before); assert.equal(api.photoPermission, undefined); assert.equal(api.busy, false); assert.equal(api.fields.story, '保留的原始故事'); assert.deepEqual(Array.from(api.photos), originalPhotos)
  assert.equal(h.calls.filter(call => call.method === 'POST').length, 1); h.unmount()
})

test('a first save with photos explains text and the chosen photos once, before saving either', async () => {
  let allowed=false, uploads=0
  const mediaId=randomUUID()
  const h=await harness(async (path,init)=>{
    if(path==='/v1/accounts/me/consents')return json([], {...consent(allowed),personPhotoStorage:{allowed,authorizationVersion:allowed?1:0}})
    if(path.startsWith('/v1/policies/current'))return json(policies)
    if(path==='/v1/person-drafts')return json(savedDraft(JSON.parse(init.body)))
    if(path.startsWith('/v1/person-drafts/')&&init.method==='PATCH')return json({...savedDraft({displayName:'TA',story:'保留的原始故事'}),id:path.split('/').pop(),version:2,media:[{id:mediaId}],mediaIds:[mediaId]})
    throw Error(path)
  },{client:{upload:async()=>{uploads++;return[mediaId]}}})
  let api=fill(h)
  await api.addPhotos([{}]);api=h.render();await api.saveDraft();api=h.render()
  const view=statement(h,api)
  assert.equal(view.props.scope,'personPhotos')
  assert.equal(uploads,0)
  assert.equal(h.calls.filter(c=>c.method!=='GET').length,0)
  allowed=true
  await view.props.onAgreed();api=h.render()
  assert.equal(api.photoPermission,undefined)
  assert.equal(api.permission,null)
  assert.equal(api.photos[0].id,mediaId)
  assert.equal(uploads,1)
  assert.equal(h.calls.filter(c=>c.method==='POST').length,1)
  h.unmount()
})
