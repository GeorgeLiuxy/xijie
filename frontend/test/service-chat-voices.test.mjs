import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'

const source = await readFile(new URL('../src/serviceChatVoices.ts', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source.replace(/^import .+\r?\n/gm, '').replace(/^export /gm, ''), {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText
const settle = () => new Promise(resolve => setImmediate(resolve))
const scope = () => ({ accountId: randomUUID(), sessionId: randomUUID(), conversationId: randomUUID(), onUnauthorized() {} })
const voice = (context, minute) => ({ id: randomUUID(), conversationId: context.conversationId, durationMs: 2200, createdAt: new Date(Date.UTC(2026, 11, 3, 12, minute)).toISOString() })
const page = (data, nextCursor = null) => Response.json({ data, meta: { nextCursor } })

function setup(fetch) {
  let notify = 0, state, reference, last, cleanup, dependencies
  const window = new EventTarget(), document = new EventTarget()
  const hook = vm.runInNewContext(`${compiled}\nuseServiceChatVoices`, {
    fetch, Headers, AbortController, AbortSignal, Blob, TypeError, window, document,
    fmtTime: () => '12:00', isZh: lang => lang === 'zh-CN', nid: () => ++notify,
    useState(initial) { state ??= initial; return [state, value => { state = value }] },
    useRef(initial) { reference ??= { current: initial }; return reference },
    useEffect(fn, deps) {
      if (dependencies?.every((value, index) => value === deps[index])) return
      cleanup?.()
      dependencies = [...deps]
      last = fn
    },
  })
  return {
    window, document,
    render(context) {
      const view = hook(context, 'zh-CN')
      if (last) { const next = last; last = undefined; cleanup = next() }
      return view
    },
    unmount() { cleanup?.() },
  }
}

test('failed first load exposes a retry and one successful retry fills the same conversation', async () => {
  const context = scope(), record = voice(context, 1)
  let count = 0
  const h = setup(async (_url, init) => {
    assert.equal(init.headers.get('X-Xijie-Expected-Session'), context.sessionId)
    if (++count === 1) throw new Error('offline')
    return page([record])
  })
  h.render(context)
  await settle()
  assert.match(h.render(context).loadError, /没加载/)
  await h.render(context).retryLoad()
  assert.equal(h.render(context).loadError, '')
  assert.equal(h.render(context).messages[0].voiceId, record.id)
  assert.equal(count, 2)
  h.unmount()
})

test('older-page failure keeps existing rows and retries the same cursor', async () => {
  const context = scope(), latest = voice(context, 2), older = voice(context, 1), urls = []
  const h = setup(async url => {
    urls.push(url)
    if (urls.length === 1) return page([latest], latest.id)
    if (urls.length === 2) return new Response(null, { status: 503 })
    return page([older])
  })
  h.render(context)
  await settle()
  await h.render(context).loadOlder()
  assert.equal(h.render(context).messages[0].voiceId, latest.id)
  assert.ok(h.render(context).loadError)
  await h.render(context).loadOlder()
  assert.equal(urls.length, 2)
  await h.render(context).retryLoad()
  assert.equal(urls[1], urls[2])
  assert.equal(h.render(context).messages.length, 2)
  assert.equal(h.render(context).loadError, '')
  h.unmount()
})

test('a restored chat scope never flashes voice messages from before access was lost', async () => {
  const context = scope(), record = voice(context, 1)
  let reads = 0
  const h = setup(async () => page(++reads === 1 ? [record] : []))
  h.render(context)
  await settle()
  assert.equal(h.render(context).messages.length, 1)
  assert.equal(h.render(undefined).messages.length, 0)
  assert.equal(h.render(context).messages.length, 0)
  await settle()
  assert.equal(h.render(context).messages.length, 0)
  assert.equal(reads, 2)
  h.unmount()
})

test('returning to the foreground reconciles removed voice messages', async () => {
  const context = scope(), record = voice(context, 1)
  let count = 0
  const h = setup(async () => page(++count === 1 ? [record] : []))
  h.render(context)
  await settle()
  assert.equal(h.render(context).messages.length, 1)
  h.document.hidden = true
  h.document.dispatchEvent(new Event('visibilitychange'))
  assert.equal(count, 1)
  h.document.hidden = false
  h.document.dispatchEvent(new Event('visibilitychange'))
  await settle()
  assert.equal(count, 2)
  assert.equal(h.render(context).messages.length, 0)
  h.unmount()
})

test('voice upload rejects oversize audio before any network write', async () => {
  const context = scope()
  let writes = 0
  const h = setup(async (_url, init) => { if (init.method === 'POST') writes++; return page([]) })
  h.render(context)
  await settle()
  await assert.rejects(h.render(context).send({ id: randomUUID(), durationMs: 2200, audio: new Blob([new Uint8Array(1024 * 1024 + 1)]) }), error => error.status === 413)
  assert.equal(writes, 0)
  h.unmount()
})
