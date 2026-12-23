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

function harness(permission = async feature => feature) {
  let current
  const window = new EventTarget()
  class MemoryCandidateError extends Error {}
  const runtime = vm.createContext({
    window, AbortController, crypto, MemoryCandidateError, useBrowserBackStep() {}, useFeatureRequest: () => permission,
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
    MemoryBookmarkAction: 'MemoryBookmarkAction',
    ContextSheet: 'ContextSheet',
  })
  const components = vm.runInContext(sheet + '\n' + reader + '\n({ MemoryReader, MemorySheet })', runtime)
  return {
    components, window, MemoryCandidateError,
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

test('a chat quote requires an explicit tap and copies the visible original, capped by code point', async () => {
  const { components, renderer } = harness()
  const read = renderer(components.MemoryReader)
  const memory = { id: 1, serverId: 'saved', serverVersion: 1, title: '夏天', body: '后来编辑过',
    source: { kind: 'message', authorKind: 'self', originalBody: '周六去看海' } }
  const drafts = []
  const props = { memory, personName: '小远', personId: 'person', onClose() {},
    service: { read: async () => memory }, onQuote: draft => drafts.push(draft) }
  assert.equal(button(read(props), '引用到聊天草稿'), undefined)
  await Promise.resolve()
  const opened = read(props)
  assert.deepEqual(drafts, [])
  button(opened, '引用到聊天草稿').props.onClick()
  assert.deepEqual(drafts, ['「周六去看海」\n'])
  assert.equal(button(read({ ...props, onQuote: undefined }), '引用到聊天草稿'), undefined)
  const body = '水'.repeat(99) + '🌊岸'
  const local = read({ ...props, memory: { id: 2, title: '海边', body }, personId: undefined, service: undefined })
  button(local, '引用开头到草稿').props.onClick()
  assert.equal(drafts[1], '「' + '水'.repeat(99) + '🌊…」\n')
})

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

const settle = () => new Promise(resolve => setImmediate(resolve))
function chooser(permission) {
  const { components, renderer, MemoryCandidateError } = harness(permission)
  const sheet = renderer(components.MemorySheet)
  let resolve, reject, closed = 0, submit = () => false
  const pending = new Promise((ok, fail) => { resolve = ok; reject = fail })
  const reports = [], saves = [], jobs = []
  const props = {
    title:'珍藏', draft: {id:0, title:'来自聊天', body:'原来的回复'},
    preparation:{ service: {prepareCandidate:()=>{jobs.push(1);return pending}, report:message=>reports.push(message)},
      personId:'person', source:{sourceMessageId:'message', sourceMessageVersion:1} },
    onClose(){closed++}, onConfirm(value,selection){saves.push({value,selection});return submit()},
  }
  const render=()=>sheet(props)
  const click=label=>{
    const tree=render(), control=button(tree,label)??button(tree.props.footer,label)
    assert.ok(control,label)
    assert.ok(!control.props.disabled,label)
    control.props.onClick()
  }
  const edit=body=>{
    click('mem.edit')
    nodes(render()).find(n=>n.type==='textarea').props.onChange({target:{value:body}})
    click('mem.editDone')
  }
  render()
  return {render,click,edit,saves,reports,MemoryCandidateError,props,jobs,
    ready:async()=>{resolve({title:'建议标题',body:'整理后的内容',id:'candidate',version:3});await settle()},
    fail:async()=>{reject(Error('offline'));await settle()}, submit:fn=>{submit=fn},get closed(){return closed}}
}

test('a suggestion never replaces the displayed reply or changes the default save binding', async () => {
  const h=chooser()
  h.click('请 AI 整理')
  await h.ready()
  assert.match(text(h.render()),/原来的回复/)
  assert.doesNotMatch(text(h.render()),/整理后的内容/)
  h.click('mem.confirm')
  await settle()
  assert.equal(h.saves[0].value.body,'原来的回复')
  assert.equal(h.saves[0].selection,undefined)
  h.click('AI 整理稿')
  h.edit('编辑后的整理稿')
  h.click('这句 AI 回复')
  assert.match(text(h.render()),/原来的回复/)
  h.edit('编辑后的回复')
  h.click('AI 整理稿')
  assert.match(text(h.render()),/编辑后的整理稿/)
  h.click('mem.confirm')
  await settle()
  assert.equal(h.saves[1].selection.candidateId,'candidate')
  assert.equal(h.saves[1].selection.candidateVersion,3)
  h.click('这句 AI 回复')
  h.click('mem.confirm')
  assert.equal(h.saves[2].value.body,'编辑后的回复')
  assert.equal(h.saves[2].selection,undefined)
})

test('edits, saving, failures and a changed service keep late drafts out of the active choice',async()=>{
  for (const mode of ['edit','saving','failure','session']) {
    const h=chooser()
    h.click('请 AI 整理');await settle()
    if (mode==='edit') h.edit('还在编辑')
    if (mode==='saving') {
      h.submit(()=>new Promise(()=>{}))
      h.click('mem.confirm')
    }
    if (mode==='session') {
      h.props.preparation={...h.props.preparation,service:{prepareCandidate:async()=>undefined}}
      h.render()
    }
    if(mode==='failure')await h.fail()
    else await h.ready()
    assert.match(text(h.render()),mode==='edit'?/还在编辑/:/原来的回复/)
    assert.equal(button(h.render(),'AI 整理稿'),undefined)
    assert.equal(h.closed,0)
  }
})

test('expired AI draft recovery stays with its version and cannot alter the original choice',async()=>{
  const h=chooser()
  h.click('请 AI 整理')
  await h.ready()
  h.click('AI 整理稿')
  h.submit(()=>{throw new h.MemoryCandidateError()})
  h.click('mem.confirm')
  await settle()
  h.click('这句 AI 回复')
  assert.equal(button(h.render().props.footer,'按手写保存'),undefined)
  h.click('AI 整理稿')
  h.submit(()=>false)
  h.click('按手写保存')
  await settle()
  assert.equal(h.saves[1].selection.kind,'manual')
  h.click('mem.confirm')
  assert.equal(h.saves[2].selection.intentId,h.saves[1].selection.intentId)
})

test('echo sources are read-only, with exact ownership, body and version checks',async()=>{
  for (const change of [{serverVersion:4},{serverVersion:2},{serverId:'other'},{personServerId:'other'},
    {personServerId:undefined},{body:'cached original but edited'},null,{}]) {
    const { components,renderer }=harness()
    const read=renderer(components.MemoryReader)
    let closed=0
    const props={...openProps,echoExcerpt:'cached',service:{read:async()=>change&&{...saved,...change,
      source:{kind:'message',authorKind:'self',originalBody:'different text'}}},onClose(){closed++},onWriteLetter:assert.fail}
    assert.doesNotMatch(text(read(props)),/cached original/)
    await settle()
    const view=read(props)
    const match=change!==null&&!Object.keys(change).length
    assert.equal(closed,match?0:1)
    assert.equal(text(view).includes('cached original'),match)
    assert.doesNotMatch(text(view),/different text/)
    assert.equal(button(view,'记忆操作'),undefined)
    assert.equal(button(view,'用这段回忆写信'),undefined)
  }
})

test('a consent change removes an open echo and fences a late read',async()=>{
  for (const pending of [true,false]) {
    const { components,renderer,window }=harness()
    const read=renderer(components.MemoryReader)
    let closed=0,finish
    const props={...openProps,echoExcerpt:'cached',service:{read:()=>new Promise(resolve=>{finish=resolve})},onClose(){closed++}}
    read(props)
    if(!pending){finish(saved);await settle();assert.match(text(read(props)),/cached original/)}
    window.dispatchEvent(new Event('xijie:consents-changed'))
    if(pending){finish(saved);await settle()}
    assert.equal(closed,1)
    assert.doesNotMatch(text(read(props)),/cached original/)
  }
})

test('an echo describes its confirmed source without claiming a handwritten or verbatim original', async () => {
  for (const [origin, source, label] of [
    ['manual', undefined, '珍藏的记忆'],
    ['manual', {kind: 'message'}, '来自聊天'],
    ['manual', {kind: 'message', authorKind: 'self'}, '来自我发的消息'],
    ['ai_candidate', {kind: 'message'}, 'AI 整理，经你确认'],
    ['import', undefined, '从文件导入'],
    ['shared_contribution', {kind: 'shared_contribution'}, '来自共同回忆册'],
  ]) {
    const { components, renderer } = harness()
    const read = renderer(components.MemoryReader)
    const props = { ...openProps, echoExcerpt: 'cached', service: { read: async () => ({ ...saved, origin, source }) } }
    read(props)
    await settle()
    assert.ok(text(read(props)).includes(label), label)
  }
})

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

test('opening or declining AI never processes the reply and keeping the original stays available', async () => {
  const prompts=[]
  const h=chooser(async feature=>{prompts.push(feature)})
  await settle()
  assert.deepEqual(prompts,[])
  assert.equal(h.jobs.length,0)
  h.click('请 AI 整理');await settle()
  assert.deepEqual(prompts,['memories'])
  assert.equal(h.jobs.length,0)
  assert.deepEqual(h.reports,[])
  h.click('mem.confirm');await settle()
  assert.equal(h.saves[0].value.body,'原来的回复')
  assert.equal(h.saves[0].selection,undefined)
})
