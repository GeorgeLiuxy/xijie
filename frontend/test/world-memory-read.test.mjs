import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'

// Exercise the component's actual selection and verification code, including the
// interval between rendering another page and running the old effect's cleanup.
const source = await readFile(new URL('../src/world/WorldView.tsx', import.meta.url), 'utf8')
const selection = source.slice(source.indexOf('  const selectedMemory ='), source.indexOf('  const near ='))
const { outputText } = ts.transpileModule(`function render(active, view, memoryService, onView) {
  ${selection}
  return memory?.body
}`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } })
const changed = (a, b) => !a || a.length !== b.length || a.some((v, i) => !Object.is(v, b[i]))
const settle = () => new Promise(resolve => setImmediate(resolve))
const item = id => ({ id, serverId: 'row-' + id, serverVersion: 2, personServerId: 'owner', title: 'Title', body: 'cached' })
const person = { id: 1, serverId: 'owner', memories: [item(10), item(11)] }
const first = { near: true, personId: 1, memoryId: 10 }

function harness() {
  let index = 0
  const hooks = [], effects = [], requests = [], routes = []
  const read = (owner, record) => new Promise((resolve, reject) => requests.push({ owner, record, resolve, reject }))
  const service = { read }
  const render = vm.runInNewContext(outputText + '\nrender', {
    useRef(initial) { return hooks[index++] ??= { current: initial } },
    useState(initial) {
      const i = index++
      hooks[i] ??= { value: initial }
      return [hooks[i].value, value => { hooks[i].value = value }]
    },
    useMemo(create, deps) {
      const i = index++
      if (changed(hooks[i]?.deps, deps)) hooks[i] = { deps, value: create() }
      return hooks[i].value
    },
    useEffect(fn, deps) {
      const i = index++
      if (changed(hooks[i]?.deps, deps)) effects.push(() => {
        hooks[i]?.cleanup?.()
        hooks[i] = { deps, cleanup: fn() }
      })
    },
  })
  function flush() { while (effects.length) effects.shift()() }
  return {
    requests, routes, service, flush,
    show(view = first, owner = person, api = service, commit = true) {
      index = 0
      const body = render(owner, view, api, next => routes.push(next))
      if (commit) flush()
      return body
    },
    close() { hooks.forEach(h => h.cleanup?.()) },
  }
}

test('reopening the same memory hides its earlier body until a fresh read succeeds', async () => {
  const h = harness()
  assert.equal(h.show(), undefined)
  h.requests[0].resolve({ ...item(10), body: 'verified' })
  await settle()
  assert.equal(h.show(), 'verified')
  assert.equal(h.show({ ...first, quiet: true }), 'verified')
  assert.equal(h.requests.length, 1)
  h.show({ ...first, memoryId: undefined })
  assert.equal(h.show(), undefined)
  assert.equal(h.requests.length, 2)
  assert.equal(h.show({ ...first, quiet: true }), undefined)
  h.requests[1].resolve(undefined)
  await settle()
  assert.equal(h.routes.length, 1)
  assert.deepEqual({ ...h.routes[0] }, { ...first, quiet: true, memoryId: undefined })
  h.close()
})

test('a late success or denial cannot change another page, account, version or unmounted visit', async () => {
  for (const change of ['page', 'account', 'version', 'unmount']) {
    for (const deny of [false, true]) {
      const h = harness()
      h.show()
      const view = change === 'page' ? { ...first, memoryId: 11 } : first
      const owner = change === 'version' ? { ...person, memories: [{ ...item(10), serverVersion: 3 }] } : person
      const api = change === 'account' ? { ...h.service } : h.service
      if (change === 'unmount') h.close()
      else assert.equal(h.show(view, owner, api, false), undefined)
      if (deny) h.requests[0].reject(Error('stale'))
      else h.requests[0].resolve({ ...item(10), body: 'old' })
      await settle()
      assert.deepEqual(h.routes, [])
      if (change === 'unmount') continue
      h.flush()
      assert.equal(h.show(view, owner, api), undefined)
      const request = h.requests[1]
      request.resolve({ ...request.record, body: 'new' })
      await settle()
      assert.equal(h.show(view, owner, api), 'new')
      h.close()
    }
  }
})

test('rejection, missing records and mismatched owner, identity or version fail closed, local previews still work', async () => {
  for (const bad of [Error('denied'), item(11), { ...item(10), personServerId: 'other' }, { ...item(10), serverVersion: 1 }]) {
    const h = harness()
    h.show()
    if (bad instanceof Error) h.requests[0].reject(bad)
    else h.requests[0].resolve(bad)
    await settle()
    assert.equal(h.show(), undefined)
    assert.equal(h.routes.length, 1)
    assert.equal(h.routes[0].memoryId, undefined)
    h.close()
  }
  const h = harness()
  assert.equal(h.show(first, { ...person, memories: [] }), undefined)
  assert.equal(h.requests.length, 0)
  assert.equal(h.routes[0].memoryId, undefined)
  assert.equal(h.show(first, { id: 1, memories: [{ id: 10, body: 'local' }] }, null), 'local')
  h.close()
})

test('a missing service never opens a server-owned memory as a local preview or leaves the reader pending', () => {
  for (const record of [item(10), { id: 10, body: 'untrusted cached copy' }]) {
    const h = harness()
    assert.equal(h.show(first, { ...person, memories: [record] }, null), undefined)
    assert.equal(h.requests.length, 0)
    assert.deepEqual({ ...h.routes[0] }, { ...first, memoryId: undefined })
    h.close()
  }
})
