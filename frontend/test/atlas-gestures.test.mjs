import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'

async function compile(name) {
  const source = await readFile(new URL(`../src/atlas/${name}.ts`, import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  return (imports, globals = {}) => {
    const exports = {}
    vm.runInNewContext(outputText, { exports, require: id => imports[id], ...globals })
    return exports
  }
}

const motion = (await compile('atlasMotion'))({})
const dragModule = await compile('useAtlasDrag')
const transitionModule = await compile('worldTransition')

function gesture({ stage = true, unknown = false, disabled = false } = {}) {
  const actions = []
  const captures = new Set()
  const surface = {
    dataset: {}, style: { setProperty() {}, removeProperty() {} },
    setPointerCapture: id => captures.add(id), hasPointerCapture: id => captures.has(id),
    releasePointerCapture: id => captures.delete(id),
  }
  const react = { useRef: current => ({ current }), useLayoutEffect: fn => fn() }
  const { useAtlasDrag } = dragModule({ react, './atlasMotion': motion }, {
    Element: class {}, performance, requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    setTimeout: () => 1, clearTimeout() {},
  })
  const drag = useAtlasDrag({
    index: 1, count: 4, step: 196, disabled, paint() {},
    onSpread: unknown ? undefined : () => actions.push('enter'),
    onSelect: index => actions.push(index),
  })
  const bindings = drag.bind(1, stage)
  let timeStamp = 0
  function send(type, id, x, y = 100) {
    bindings[`onPointer${type}`]({
      pointerId: id, pointerType: 'touch', isPrimary: id === 1, button: 0,
      currentTarget: surface, target: surface, clientX: x, clientY: y, timeStamp: timeStamp += 16,
    })
  }
  function blocked(detail) {
    let prevented = false
    drag.onClickCapture({ detail, preventDefault: () => { prevented = true }, stopPropagation() {} })
    return prevented
  }
  return { send, actions, captures, blocked }
}

test('spreading supersedes a slide, commits once on release and guards only pointer clicks', () => {
  const { send, actions, captures, blocked } = gesture()
  send('Down', 1, 150)
  send('Move', 1, 120)
  send('Down', 2, 210)
  send('Move', 2, 260)
  assert.deepEqual(actions, [])
  send('Up', 1, 120)
  send('Up', 2, 260)
  assert.deepEqual(actions, ['enter'])
  assert.equal(captures.size, 0)
  assert.ok(blocked(1))
  assert.ok(!blocked(0))
})

test('small, reversed, cancelled and third-finger gestures restore the selected planet', () => {
  for (const mode of ['small', 'reverse', 'cancel', 'third']) {
    const { send, actions, captures, blocked } = gesture()
    send('Down', 1, 140)
    send('Down', 2, 220)
    if (mode !== 'small') send('Move', 2, 280)
    if (mode === 'third') send('Down', 3, 180)
    if (mode === 'cancel') send('Cancel', 1, 140)
    send('Up', 2, mode === 'small' || mode === 'reverse' ? 231 : 280)
    send('Up', 1, 140)
    assert.deepEqual(actions, [], mode)
    assert.equal(captures.size, 0)
    assert.ok(blocked(1))
    send('Down', 1, 185)
    assert.ok(!blocked(1))
    send('Up', 1, 106)
    assert.deepEqual(actions, [2])
  }
})

test('the ruler, unknown world and open search never enter on spread', () => {
  for (const config of [{ stage: false }, { unknown: true }, { disabled: true }]) {
    const { send, actions } = gesture(config)
    send('Down', 1, 140)
    send('Down', 2, 220)
    send('Up', 2, 280)
    send('Up', 1, 100)
    assert.deepEqual(actions, [])
  }
})

test('reduced motion, missing browser support and a skipped capture all navigate exactly once', async () => {
  for (const mode of ['calm', 'reduced', 'missing', 'skip', 'throw']) {
    const dataset = {}
    const document = { documentElement: { dataset } }
    let calls = 0, starts = 0
    if (mode !== 'missing') document.startViewTransition = update => {
      starts++
      if (mode === 'throw') throw Error('unavailable')
      update()
      return { ready: Promise.reject(Error('skipped')), finished: Promise.resolve() }
    }
    const { transitionAtlasWorld } = transitionModule({
      'react-dom': { flushSync: fn => fn() }, '../ui': { fxPrefs: { calm: mode === 'calm' } },
    }, { document, window: { matchMedia: () => ({ matches: mode === 'reduced' }) } })
    transitionAtlasWorld('out', () => { calls++ })
    await Promise.resolve()
    assert.equal(calls, 1, mode)
    assert.equal(starts, mode === 'skip' || mode === 'throw' ? 1 : 0)
    assert.deepEqual(dataset, {})
  }
})
