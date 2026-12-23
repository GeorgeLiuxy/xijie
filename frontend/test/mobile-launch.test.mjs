import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import vm from 'node:vm'
import ts from '../../node_modules/typescript/lib/typescript.js'

const code = ts.transpileModule(await readFile(new URL('../src/mobile/launch.ts', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText

async function openHome({ calm = false, reduced = false } = {}) {
  const frames = new Map(), timers = new Map()
  let nextId = 0, removed = 0
  const window = Object.assign(new EventTarget(), {
    matchMedia: () => ({ matches: reduced }),
    requestAnimationFrame(cb) { frames.set(++nextId, cb); return nextId },
    cancelAnimationFrame(id) { frames.delete(id) },
    setTimeout(cb) { timers.set(++nextId, cb); return nextId },
    clearTimeout(id) { timers.delete(id) },
  })
  const animation = {
    pause() { this.paused = true },
    cancel() { this.cancelled = true },
  }
  const layer = {
    dataset: {}, setAttribute() {}, querySelector: () => ({}),
    animate(steps, options) { Object.assign(animation, { steps, ...options }); return animation },
    remove() { removed++ },
  }
  const document = Object.assign(new EventTarget(), { querySelector: () => removed ? null : layer })
  const context = vm.createContext({ document, window })
  const launch = new vm.SourceTextModule(code, { context })
  await launch.link(() => new vm.SyntheticModule(['isNight', 'STORE'], function() {}, { context }))
  await launch.evaluate()
  const show = () => launch.namespace.finishNativeLaunch({ querySelector: () => null }, calm)
  show()
  const tick = time => {
    assert.equal(frames.size, 1)
    const [id, cb] = [...frames][0]
    frames.delete(id)
    cb(time)
  }
  const closed = () => {
    assert.equal(removed, 1)
    assert.equal(frames.size + timers.size, 0)
  }
  return { tick, show, closed, document, animation, timers }
}

test('a long first render cannot skip the home fade or restart it when the account resolves', async () => {
  const { tick, show, closed, animation } = await openHome()
  assert.equal(animation.paused, true)
  assert.equal(animation.steps[0].opacity, 1)
  assert.equal(animation.steps[1].opacity, 0)
  tick(0)
  tick(16)
  const before = animation.currentTime
  tick(196) // Pixel 8 can miss several frame callbacks during startup.
  assert(animation.currentTime > before && animation.currentTime - before <= animation.duration / 10)
  const after = animation.currentTime
  show()
  assert.equal(animation.currentTime, after)
  for (let t = 212; t < 600 && !animation.cancelled; t += 16) tick(t)
  closed()
})

test('touch and timeout can both dismiss the pending fade without leaving a frame behind', async () => {
  for (const byTouch of [true, false]) {
    const { tick, closed, document, animation, timers } = await openHome()
    tick(0)
    if (byTouch) assert(document.dispatchEvent(new Event('pointerdown', { cancelable: true })))
    else [...timers.values()][0]()
    assert.equal(animation.cancelled, true)
    closed()
  }
})

test('calm and reduced-motion launches do not schedule a fade', async () => {
  for (const options of [{ calm: true }, { reduced: true }]) {
    const { animation, closed } = await openHome(options)
    assert.equal(animation.steps, undefined)
    closed()
  }
})
