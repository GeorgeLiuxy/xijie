import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import vm from 'node:vm'
import ts from '../../node_modules/typescript/lib/typescript.js'

const source = file => readFile(new URL('../src/' + file, import.meta.url), 'utf8')
const compile = text => ts.transpileModule(text, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText
const serviceCode = compile(await source('serviceLetters.ts'))
const profile = ts.createSourceFile('profile.tsx', await source('profile.tsx'), ts.ScriptTarget.Latest, true)
const readingCode = compile(profile.statements.filter(node =>
  ts.isFunctionDeclaration(node) && ['focusReply', 'watchReplyBodies'].includes(node.name?.text)
).map(node => node.getText(profile)).join('\n'))
const now = '2026-12-01T07:00:00Z'
const context = { accountId: randomUUID(), personId: randomUUID(), sessionId: randomUUID(), onUnauthorized() {} }
const row = sequence => ({
  id: randomUUID(), personId: context.personId, clientLetterId: randomUUID(), body: '原信', createdAt: now, version: 1,
  replyMode: 'now', reply: { id: randomUUID(), body: '回信', createdAt: now, aiGenerated: true, sequence }, unread: true,
})

function fixture(records) {
  const posts = [], storage = new Map()
  let failNext = false
  const api = {}
  vm.runInNewContext(serviceCode, {
    exports: api, require: () => ({}), crypto: globalThis.crypto, AbortController, Headers, URLSearchParams, TextEncoder,
    DOMException, setTimeout, clearTimeout,
    sessionStorage: { setItem: (key, value) => storage.set(key, value), getItem: key => storage.get(key), removeItem: key => storage.delete(key) },
    fetch: async (path, init) => {
      if (!init.method) return Response.json({ data: records, meta: { nextCursor: null } })
      assert.equal(path, '/v1/persons/' + context.personId + '/letters/read')
      assert.equal(init.headers.get('X-Xijie-Expected-Session'), context.sessionId)
      const { throughReplyId } = JSON.parse(init.body)
      posts.push({ throughReplyId, key: init.headers.get('Idempotency-Key') })
      if (failNext) { failNext = false; throw Error('lost response') }
      return Response.json({ data: { lastReadReplyId: throughReplyId, readAt: now } })
    },
  })
  return { posts, open: () => api.createLetterService(context, () => {}), fail: () => { failNext = true } }
}

test('arrival order governs the cursor even when scrolling the letterbox newest first', async () => {
  const first = row('9'), second = row('10'), third = row('100000000000000001')
  const { posts, open } = fixture([third, first, second])
  const service = open()
  await service.refresh()
  const seen = new Set([third.reply.id])
  await service.markRead(service.snapshot, seen)
  assert.equal(posts.length, 0)
  seen.add(first.reply.id)
  const stale = service.snapshot
  await service.markRead(stale, seen)
  assert.deepEqual(posts.map(p => p.throughReplyId), [first.reply.id])
  assert.deepEqual(Array.from(service.snapshot.records, r => r.unread), [true, false, true])
  seen.add(second.reply.id)
  await service.markRead(stale, seen)
  assert.equal(posts.length, 1)
  await service.markRead(service.snapshot, seen)
  assert.equal(posts[1].throughReplyId, third.reply.id)
  assert.ok(service.snapshot.records.every(r => !r.unread))
  service.dispose()
})

test('a scoped retry after reopening cannot cover an unseen gap or a newly arrived reply', async () => {
  const first = row('11'), second = row('12'), newest = row('13')
  const records = [second, first]
  const { posts, open, fail } = fixture(records)
  const initial = open()
  await initial.refresh()
  const allShown = new Set(records.map(r => r.reply.id))
  fail()
  await initial.markRead(initial.snapshot, allShown)
  assert.ok(initial.snapshot.readError)
  initial.dispose()
  records.unshift(newest)
  const reopened = open()
  await reopened.refresh()
  await reopened.markRead(reopened.snapshot, new Set([first.reply.id]))
  assert.equal(posts.length, 1)
  await reopened.markRead(reopened.snapshot, allShown)
  assert.equal(posts.length, 2)
  assert.deepEqual(posts[0], posts[1])
  assert.deepEqual(Array.from(reopened.snapshot.records, r => r.unread), [true, false, false])
  reopened.dispose()
})

function readingFixture() {
  let tick, time = 0, focused = false, scrolled = false, covered = false, hidden = false
  let rect = { top: 800, bottom: 860 }
  const body = {
    getBoundingClientRect: () => ({ ...rect, height: rect.bottom - rect.top, left: 8, right: 240 }),
    contains: node => node === body,
  }
  const reply = {
    dataset: { letterReply: 'original' }, querySelector: selector => selector === '[data-reply-body]' ? body : null,
    scrollIntoView(options) { scrolled = options.block === 'start' },
    focus(options) { focused = options.preventScroll },
  }
  const viewport = new EventTarget()
  viewport.getBoundingClientRect = () => ({ top: 80, bottom: 600 })
  const list = {
    parentElement: viewport, closest: () => null,
    querySelectorAll: selector => selector === '[data-letter-reply]' ? [reply] : [],
  }
  const events = { addEventListener() {}, removeEventListener() {} }
  const { focusReply, watchReplyBodies } = vm.runInNewContext(readingCode + '\n({ focusReply, watchReplyBodies })', {
    performance: { now: () => time },
    document: { ...events, get visibilityState() { return hidden ? 'hidden' : 'visible' }, hasFocus: () => true,
      elementFromPoint: () => covered ? null : body },
    window: { ...events, innerHeight: 640, setInterval: fn => { tick = fn }, clearInterval: () => { tick = null } },
  })
  assert.equal(focusReply(list, 'other'), false)
  assert.ok(focusReply(list, 'original') && focused && scrolled)
  const received = []
  const close = watchReplyBodies(list, [{ letterId: 'original', id: 'reply' }], new Set(), ids => received.push(...ids))
  return {
    received,
    pause(ms, options = {}) {
      if (options.rect) rect = options.rect
      hidden = !!options.hidden
      covered = !!options.covered
      if (options.scrolling) viewport.dispatchEvent(new Event('scroll'))
      time += ms
      tick()
    },
    close() { close(); assert.equal(tick, null) },
  }
}

test('only a foreground, unobscured reply body counts, and closing cancels observation', () => {
  const { received, pause, close } = readingFixture()
  pause(1000); pause(1000)
  pause(250, { rect: { top: 95, bottom: 155 } })
  pause(1000, { hidden: true })
  pause(1000, { covered: true })
  pause(250); pause(250)
  assert.deepEqual(received, [])
  pause(500)
  assert.deepEqual(received, ['reply'])
  close()
})

test('a long reply must come to rest even when it fills the viewport for the entire scroll', () => {
  const { received, pause, close } = readingFixture()
  for (let top = 0; top >= -1000; top -= 100) {
    pause(250, { rect: { top, bottom: top + 1900 } })
  }
  assert.deepEqual(received, [])
  pause(500)
  // Movement between samples can bring the exact same lines back under the reader.
  pause(250, { scrolling: true })
  pause(500)
  assert.deepEqual(received, [])
  pause(250)
  assert.deepEqual(received, ['reply'])
  close()
})
