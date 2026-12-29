import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

const source = await readFile(new URL('../src/world/WorldJournal.tsx', import.meta.url), 'utf8')
const { outputText } = ts.transpileModule(source, { fileName: 'WorldJournal.tsx', compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
} })
const access = ts.transpileModule(await readFile(new URL('../src/MemoryAccess.tsx',import.meta.url),'utf8'), {
  fileName:'MemoryAccess.tsx', compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}
}).outputText
const require = createRequire(import.meta.url)
const settle = () => new Promise(resolve => setImmediate(resolve))
const person = { id: 1, serverId: 'A', serverVersion: 1, name: '阿舟', world: 'tide', sourceStory: 'cached', memories: [] }
const peer = { ...person, id: 2, serverId: 'B', name: '青禾', memories: Array.from({ length: 30 }, (_, id) => ({ id, title: 'other' })) }

// Run the actual directory and reader with controlled refresh, permission and visibility changes.
function journal(overrides = {}) {
  const api = {}, requests = [], document = new EventTarget()
  const read = (owner, signal) => new Promise((resolve, reject) => requests.push({ owner, signal, resolve, reject }))
  const props = { residents: [person], initialPerson: person, readPersonStory: read, ...overrides }
  let index, hooks, page = [], directory = []
  const set = initial => typeof initial === 'function' ? initial() : initial
  const cleanup = slots => slots.forEach(slot => slot.cleanup?.())
  const modules = {
    'react/jsx-runtime': require('react/jsx-runtime'),
    react: {
      useState(initial) {
        const slot = hooks[index++] ??= { value: set(initial) }
        return [slot.value, next => { slot.value = typeof next === 'function' ? next(slot.value) : next }]
      },
      useRef: initial => hooks[index++] ??= { current: initial },
      useEffect(fn, deps) {
        const i = index++
        if (hooks[i] && deps.every((value, j) => Object.is(value, hooks[i].deps[j]))) return
        hooks[i]?.cleanup?.()
        hooks[i] = { deps, cleanup: fn() }
      },
    },
    '../i18n': { isZh: () => true, useI18n: () => ({ t: key => key }) },
    '../mobile/back': { useBrowserBackStep() {} }, '../mobile/ContextSheet': { ContextSheet: 'page' },
    '../ui': { Sheet: 'index', I: { Chevron: 'svg', Back: 'svg', X: 'svg' } },
    '../fx': { Lens: 'img' }, '@phosphor-icons/react': { ArrowUpRight: 'svg', BookOpenText: 'svg', PencilSimpleLine: 'svg' },
  }
  modules['../MemoryAccess'] = {}
  runInNewContext(access, { exports: modules['../MemoryAccess'], require: id => id === './i18n' ? modules['../i18n'] : id === './auth/FeatureConsent' ? {useFeatureRequest: () => props.review} : modules[id] })
  runInNewContext(outputText, { exports: api, require: id => modules[id], document, window: { setTimeout }, clearTimeout, AbortController })
  function show(change) {
    hooks = directory; index = 0
    let tree = api.WorldJournal(Object.assign(props, change))
    if (typeof tree.type === 'function') {
      hooks = page; index = 0
      tree = tree.type(tree.props)
    } else { cleanup(page); page = [] }
    const actions = {}
    function visit(node) {
      if (Array.isArray(node)) return node.map(visit).join('')
      if (!node?.props) return typeof node === 'string' ? node : ''
      if (node.type === modules['../MemoryAccess'].MemoryAccess) return visit(node.type(node.props))
      const body = visit(node.props.children)
      if (node.type === 'button') actions[body] = node.props.onClick
      return body
    }
    return { text: visit(tree), actions }
  }
  function hidden(value) { document.hidden = value; document.dispatchEvent(new Event('visibilitychange')) }
  return { show, requests, hidden, close() { cleanup(page); cleanup(directory) } }
}

test('explicitly choose between a resident with no saved memories and one with thirty, without exposing either story', () => {
  const h = journal({ residents: [peer, person], initialPerson: undefined })
  assert.doesNotMatch(h.show().text, /other|cached|读原文/)
  h.show().actions['阿舟']()
  assert.match(h.show().text, /读原文.*去说说话/)
  assert.doesNotMatch(h.show().text, /other|cached/)
  h.show().actions['换个人']()
  h.show().actions['青禾']()
  assert.equal(h.show().text.match(/other/g).length, 30)
  assert.equal(h.requests.length, 0)
  h.close()
})

test('guest, empty story and missing authorization callback never fall back to a service profile cache', () => {
  for (const props of [{ guest: true }, { readPersonStory: undefined, local: true }, { residents: [{ ...person, sourceStory: '  ' }] }]) {
    const h = journal(props)
    assert.doesNotMatch(h.show().text, /cached|读原文/)
    h.close()
  }
})

test('the invitation returns to its host while an empty personal journal offers separate write and chat actions', () => {
  const calls = []
  const handlers = { onSeek: () => calls.push('return'), onWriteMemory: id => calls.push('write ' + id), onTalk: id => calls.push('talk ' + id) }
  const guest = journal({ ...handlers, guest: true, guestReturnLabel: '回到邀请' })
  assert.doesNotMatch(guest.show().text, /阿舟|写一段手记|去说说话|登录后继续/)
  guest.show().actions['回到邀请']()
  guest.close()
  const h = journal(handlers)
  h.show().actions['写一段手记']()
  h.show().actions['去说说话']()
  assert.deepEqual(calls, ['return', 'write 1', 'talk 1'])
  assert.equal(h.requests.length, 0)
  assert.doesNotMatch(h.show({ residents: [{ ...person, memoryReadState: 'loading' }] }).text, /写一段手记/)
  assert.doesNotMatch(h.show({ residents: [{ ...person, memoryReadState: 'error' }] }).text, /写一段手记/)
  const updated = h.show({ residents: [{ ...person, memories: [{ id: 9, title: '今天的事', body: 'secret' }] }] })
  assert.match(updated.text, /今天的事/)
  assert.doesNotMatch(updated.text, /secret|去说说话/)
  assert.equal(updated.text.match(/写一段手记/g).length, 1)
  updated.actions['写一段手记']()
  assert.deepEqual(calls, ['return', 'write 1', 'talk 1', 'write 1'])
  h.close()
})

test('open, foreground and reopen independently authorize each page and discard delayed or denied reads', async () => {
  const h = journal()
  h.show().actions['阿舟人物故事读原文']()
  assert.doesNotMatch(h.show().text, /cached/)
  assert.equal(h.requests[0].owner, person)
  h.requests[0].resolve('first')
  await settle()
  assert.match(h.show().text, /first/)
  h.hidden(true)
  assert.doesNotMatch(h.show().text, /first|cached/)
  h.hidden(false)
  h.show().actions['手记目录']()
  h.show().actions['阿舟人物故事读原文']()
  assert.equal(h.requests[1].signal.aborted, true)
  h.requests[1].resolve('stale')
  assert.doesNotMatch(h.show().text, /cached|first|stale/)
  h.requests[2].reject({ status: 403 })
  await settle()
  assert.match(h.show().text, /暂时无法查看/)
  assert.doesNotMatch(h.show().text, /cached|first|stale/)
  h.close()
})

test('retry is explicit and version, identity or authorization changes remove the reader immediately', async () => {
  for (const change of [{ residents: [peer] }, { residents: [{ ...person, serverVersion: 2 }] }, { readPersonStory: async () => 'new' }]) {
    const h = journal()
    h.show().actions['阿舟人物故事读原文']()
    h.show()
    h.requests[0].reject(new Error('offline'))
    await settle()
    h.show().actions['再试一次']()
    h.show()
    h.requests[1].resolve('verified')
    await settle()
    assert.match(h.show().text, /verified/)
    assert.doesNotMatch(h.show(change).text, /cached|verified|new/)
    assert.equal(h.requests[1].signal.aborted, true)
    h.close()
  }
})

test('the journal offers storage details only on a restricted read with no diary write or AI continuation',()=>{
 const requests=[]
 const h=journal({residents:[{...person,memoryReadState:'permission'}],review:(...args)=>requests.push(args)})
 const page=h.show()
 assert.doesNotMatch(page.text,/重试|手记目录为空|写一段手记/)
 assert.equal(requests.length,0)
 page.actions['查看保存说明']()
 assert.deepEqual(requests,[['storyAccess','review']])
 h.close()
})
