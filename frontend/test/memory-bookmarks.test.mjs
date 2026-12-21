import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import vm from 'node:vm'
import ts from '../../node_modules/typescript/lib/typescript.js'

const code = ts.transpileModule(await readFile(new URL('../src/MemoryBookmarks.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText
function fixture() {
  const storage = new Map(), exports = {}, ref = {}
  let current, blocked = false, full = false
  const localStorage = {
    getItem(key) { if (blocked) throw Error('blocked'); return storage.get(key) ?? null },
    setItem(key, value) { if (full) throw Error('quota'); storage.set(key, value) },
    removeItem(key) { storage.delete(key) },
  }
  const react = {
    createContext: () => ({ Provider: 'Provider' }), useContext: () => current,
    useMemo: fn => fn(), useRef: () => ref, useEffect: fn => fn(),
    useSyncExternalStore: (_, read) => read(),
  }
  vm.runInNewContext(code, { exports, localStorage, EventTarget, Event, window: new EventTarget(),
    require: mod => mod === 'react' ? react : mod === 'react/jsx-runtime' ? { jsx: (_, props) => props } : {},
  })
  return {
    storage, block: () => { blocked = true }, fill: () => { full = true },
    render(props) {
      current = exports.MemoryBookmarks(props).value
      return current
    },
    latest: () => exports.useLatestMemoryBookmark(),
    bookmarks: person => exports.useBookmarkedMemories(person).memories,
  }
}

function directory() {
  const serverId = randomUUID()
  const person = { id: 44, serverId, name: 'Private name', memoryReadState: 'ready',
    memories: [1, 2].map(id => ({ id, personServerId: serverId, serverId: randomUUID(), serverVersion: 1,
      title: 'Private heading', body: 'Private words' })) }
  const accountId = randomUUID()
  return { input: { accountId, people: [person], ready: true, service: {} }, person,
    key: 'xijie.memory.bookmark.v1.' + accountId + '.items', one: person.memories[0], two: person.memories[1] }
}

test('bookmarks store only IDs and survive fresh objects and edits, in manual selection order', () => {
  const f = fixture(), { input, person, key, one, two } = directory()
  const opened = f.render(input)
  assert.equal(opened.change({ ...two, personServerId: randomUUID() }, true), false)
  assert.equal(opened.change({ ...two, serverVersion: 2 }, true), false)
  assert.equal(f.storage.size, 0)
  assert.ok(opened.change({ ...one }, true))
  assert.ok(opened.change({ ...two }, true))
  assert.deepEqual(JSON.parse(f.storage.get(key)), [[person.serverId, two.serverId], [person.serverId, one.serverId]])
  const revised = { ...two, id: 87, serverVersion: 3, body: 'New wording' }
  const changed = { ...person, memories: [one, revised] }
  const current = f.render({ ...input, people: [changed] })
  assert.equal(f.latest().memory, revised)
  assert.equal(current.marked({ ...revised }), true)
  assert.deepEqual(Array.from(f.bookmarks(changed), item => item.id), [87, one.id])
  assert.ok(current.change(revised, false))
  f.render(input)
  assert.equal(f.latest().memory, one)
})

test('unloaded, failed and denied directories never expose cached contents or erase a bookmark prematurely', () => {
  const f = fixture(), { input, person, key, one } = directory()
  f.render(input).change(one, true)
  for (const state of ['loading', 'error']) {
    const unavailable = { ...person, memoryReadState: state }
    f.render({ ...input, people: [unavailable] })
    assert.equal(f.bookmarks(unavailable).length, 0)
    assert.equal(f.latest()?.person, state === 'loading' ? unavailable : undefined)
    assert.equal(f.latest()?.memory, undefined)
    assert.ok(f.storage.has(key))
  }
  f.render({ ...input, ready: false, people: [] })
  assert.equal(f.latest(), undefined)
  assert.ok(f.storage.has(key))
  f.render({ ...input, people: [], complete: false })
  assert.equal(f.latest(), undefined)
  assert.ok(f.storage.has(key))
  assert.ok(f.render(input).marked(one))
  f.render({ ...input, people: [{ ...person, memories: [] }] })
  assert.equal(f.storage.has(key), false)
  f.render(input).change(one, true)
  f.render({ ...input, people: [] })
  assert.equal(f.storage.has(key), false)
})

test('another account, an erased account or inaccessible storage cannot reuse an active bookmark', () => {
  const f = fixture(), { input, key, one } = directory()
  const opened = f.render(input)
  assert.ok(opened.change(one, true))
  f.render({ ...input, accountId: randomUUID() })
  assert.equal(f.latest(), undefined)
  assert.equal(opened.change(one, true), false)
  const returned = f.render(input)
  assert.ok(returned.marked(one))
  f.storage.set('xijie.private-drafts-erased.' + input.accountId, '1')
  f.storage.delete(key)
  assert.equal(returned.change(one, true), false)
  assert.equal(f.render(input).unavailable, true)
  assert.equal(f.latest(), undefined)
  const unavailable = fixture()
  unavailable.fill()
  assert.equal(unavailable.render(input).change(one, true), false)
  assert.equal(unavailable.latest(), undefined)
  unavailable.block()
  assert.equal(unavailable.render(input).unavailable, true)
})

test('local preview bindings need the original memory object and never fall back to a server identity', () => {
  const f = fixture()
  const m = { id: 122, body: 'Local words' }
  const p = { localId: randomUUID(), id: 202, memories: [m] }
  const input = { previewSession: randomUUID(), people: [p], ready: true }
  const preview = f.render(input)
  assert.equal(preview.change({ ...m }, true), false)
  assert.ok(preview.change(m, true))
  f.render(input)
  assert.equal(f.latest().memory, m)
  f.render({ ...input, previewSession: randomUUID() })
  assert.equal(f.latest(), undefined)
  assert.equal(f.render({ ...input, accountId: randomUUID() }), null)
  assert.equal(f.render({ ...input, service: {} }), null)
})
