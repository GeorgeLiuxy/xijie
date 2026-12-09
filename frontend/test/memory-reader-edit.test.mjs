import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import vm from 'node:vm'
import ts from '../../node_modules/typescript/lib/typescript.js'

async function compileComponent(file, name) {
  const source = await readFile(new URL('../src/' + file, import.meta.url), 'utf8')
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const declaration = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name)
  return ts.transpileModule(declaration.getText(ast).replace(/^export /, ''), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
  }).outputText
}

const [reader, sheet] = await Promise.all([
  compileComponent('MemoryReader.tsx', 'MemoryReader'),
  compileComponent('MemorySheet.tsx', 'MemorySheet'),
])
const element = (type, props, ...children) => ({ type, props: { ...props, children: children.flat() } })
function nodes(node) {
  return node && typeof node === 'object' ? [node, ...(node.props?.children ?? []).flatMap(nodes)] : []
}
function text(node) {
  return typeof node === 'string' ? node : (node?.props?.children ?? []).map(text).join('')
}
function button(tree, label) {
  return nodes(tree).find(node => node.type === 'button' && (text(node) === label || node.props['aria-label'] === label))
}

function harness() {
  let current
  const runtime = vm.createContext({
    React: { createElement: element, Fragment: 'Fragment' },
    useState(initial) {
      const scope = current
      const index = scope.stateIndex++
      if (!(index in scope.states)) scope.states[index] = initial
      return [scope.states[index], value => {
        scope.states[index] = typeof value === 'function' ? value(scope.states[index]) : value
      }]
    },
    useRef(initial) {
      const index = current.refIndex++
      return current.refs[index] ??= { current: initial }
    },
    useMemo(create, deps) {
      const index = current.refIndex++
      const previous = current.refs[index]
      if (!previous || deps.some((value, i) => value !== previous.deps[i])) {
        current.refs[index] = { deps, value: create() }
      }
      return current.refs[index].value
    },
    useEffect(callback, deps) {
      const index = current.effectIndex++
      const previous = current.effects[index]
      if (previous && deps.every((value, i) => value === previous.deps[i])) return
      previous?.cleanup?.()
      current.effects[index] = { deps, cleanup: callback() }
    },
    useI18n: () => ({ t: key => key, lang: 'zh-CN' }),
    isZh: () => true,
    fmtFullDate: () => '2026年11月16日',
    I: { X: 'Close', More: 'More' },
    Sheet: 'Sheet',
    ContextSheet: 'ContextSheet',
  })
  const components = vm.runInContext(sheet + '\n' + reader + '\n({ MemoryReader, MemorySheet })', runtime)
  return {
    components,
    renderer(Component) {
      const scope = { states: [], refs: [], effects: [] }
      return props => {
        scope.stateIndex = scope.refIndex = scope.effectIndex = 0
        current = scope
        return Component(props)
      }
    },
  }
}

test('the reader and edit sheet keep personal message text visible and limit changes to the title', async () => {
  const memory = {
    id: 1, serverId: 'saved', serverVersion: 1,
    title: '周末', body: '记错了，是周日',
    source: { kind: 'message', messageId: 'message', authorKind: 'self', originalBody: '周六去看海' },
  }
  const { components, renderer } = harness()
  const read = renderer(components.MemoryReader)
  const edits = []
  const props = {
    memory, personName: '小远', personId: 'person', onClose() {},
    service: {
      read: async () => memory,
      update: async (_personId, _memory, draft) => {
        edits.push(draft)
        return { ...draft, serverVersion: 2 }
      },
    },
  }
  read(props)
  await Promise.resolve()
  const opened = read(props)
  const article = nodes(opened).find(node => node.type === 'article')
  const original = article.props.children.find(node => node?.props?.className === 'memory-reader-original')
  const earlierEdit = nodes(article).find(node => node.type === 'section')
  assert.equal(text(original), '周六去看海')
  assert.equal(text(earlierEdit.props.children[0]), '此前编辑的内容')
  assert.equal(text(earlierEdit.props.children[1]), '记错了，是周日')
  button(opened, '记忆操作').props.onClick()
  button(read(props), '修改标题').props.onClick()
  const edit = nodes(read(props)).find(node => node.type === components.MemorySheet)
  assert.equal(edit.props.originalBodyReadOnly, true)
  const refreshing = read({ ...props, memory: { ...memory, serverVersion: 2 } })
  const pendingEdit = nodes(refreshing).find(node => node.type === components.MemorySheet)
  assert.equal(pendingEdit.props.originalBodyReadOnly, true)
  assert.equal(pendingEdit.props.title, '修改标题')
  const renderEdit = renderer(components.MemorySheet)
  let tree = renderEdit(edit.props)
  assert.equal(nodes(tree).some(node => node.type === 'textarea'), false)
  assert.match(text(tree), /周六去看海/)
  assert.doesNotMatch(text(tree), /记错了，是周日/)
  const title = nodes(tree).find(node => node.type === 'input')
  title.props.onChange({ target: { value: '第一次去海边' } })
  tree = renderEdit(edit.props)
  const save = button(tree.props.footer, 'common.save')
  assert.equal(save.props.disabled, false)
  save.props.onClick()
  assert.equal(edits[0].title, '第一次去海边')
  assert.equal(edits[0].body, '记错了，是周日')
  assert.equal(edits[0].source.originalBody, '周六去看海')

  const manual = renderer(components.MemorySheet)({
    title: '修改', draft: { id: 2, title: '手写', body: '仍可修改' }, editing: true, onClose() {},
  })
  const editableBody = nodes(manual).find(node => node.type === 'textarea')
  assert.equal(editableBody.props.value, '仍可修改')
  assert.equal(typeof editableBody.props.onChange, 'function')
})

const saved = { id: 7, serverId: 'row', serverVersion: 3, personServerId: 'owner', body: 'cached original', title: 'saved' }
const openProps = { memory: saved, personId: 'owner', personName: '阿澄', onClose() {} }

test('the reader never treats server content as a local preview when service or ownership is lost', async () => {
  const { components, renderer } = harness()
  const read = renderer(components.MemoryReader)
  const service = { read: async () => ({ ...saved, body: 'verified' }) }
  const props = { ...openProps, service }
  read(props)
  await Promise.resolve()
  assert.match(text(read(props)), /verified/)
  for (const change of [{ service: undefined }, { personId: undefined }, { personId: 'another' },
    { memory: { ...saved, serverId: undefined } }]) {
    let closed = 0
    const tree = read({ ...props, ...change, onClose() { closed++ } })
    assert.equal(nodes(tree).some(node => node.type === 'article'), false)
    assert.equal(closed, 1)
  }
  assert.match(text(read({ memory: { id: 1, body: 'local preview' }, personName: '阿澄' })), /local preview/)
})

test('a rejected, stale or mismatched service response cannot authorize the reader', async () => {
  for (const result of [Error('denied'), { ...saved, personServerId: 'another' },
    { ...saved, serverId: 'another' }, { ...saved, serverVersion: 2 }]) {
    const { components, renderer } = harness()
    const read = renderer(components.MemoryReader)
    let closed = 0
    const props = { ...openProps, onClose() { closed++ }, service: {
      read: async () => { if (result instanceof Error) throw result; return result },
    } }
    read(props)
    await Promise.resolve()
    assert.equal(closed, 1)
    assert.doesNotMatch(text(read(props)), /cached original/)
  }
})

test('an old edit or deletion cannot overwrite, reopen an action, or dismiss the next account’s reader', async () => {
  for (const action of ['edit', 'delete']) {
    const { components, renderer } = harness()
    const read = renderer(components.MemoryReader)
    let finish, closed = 0
    const pending = new Promise(resolve => { finish = resolve })
    const old = { ...openProps, service: { read: async () => saved, update: () => pending, remove: () => pending } }
    const next = { ...openProps, onClose() { closed++ }, service: { read: async () => ({ ...saved, body: 'new content' }) } }
    read(old)
    await Promise.resolve()
    button(read(old), '记忆操作').props.onClick()
    button(read(old), action === 'edit' ? 'mem.edit' : 'talk.delete').props.onClick()
    const tree = read(old)
    if (action === 'edit') {
      void nodes(tree).find(node => node.type === components.MemorySheet).props.onConfirm(saved)
    } else {
      const dialog = nodes(tree).find(node => node.type === 'Sheet')
      button(dialog.props.footer, 'del.confirm').props.onClick()
    }
    assert.doesNotMatch(text(read(next)), /cached original/)
    await Promise.resolve()
    finish(action === 'edit' ? saved : true)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(closed, 0)
    assert.match(text(read(next)), /new content/)
    button(read(next), '记忆操作').props.onClick()
    const current = read(next)
    assert.ok(button(current, 'mem.edit'))
    assert.equal(nodes(current).some(node => node.type === components.MemorySheet || node.props?.footer), false)
  }
})
