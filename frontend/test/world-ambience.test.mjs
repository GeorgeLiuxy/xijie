import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'

const source = await readFile(new URL('../src/world/useWorldAmbience.ts', import.meta.url), 'utf8')
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
})

function harness(hasSoundtrack = false) {
  const document = Object.assign(new EventTarget(), { hidden: false })
  const contexts = [], timers = new Set(), cleanups = []
  const param = () => ({
    value: 0, cancelScheduledValues() {},
    setValueAtTime(v) { this.value = v }, setTargetAtTime(v) { this.value = v },
  })
  const node = () => ({
    gain: param(), frequency: param(), playbackRate: param(), Q: param(),
    connect: next => next, disconnect() {}, start() {},
  })
  class AudioContext {
    state = 'suspended'
    currentTime = 0
    sampleRate = 100
    resumes = []
    constructor() { contexts.push(this) }
    createGain() { const gain = node(); this.master ??= gain.gain; return gain }
    createBuffer() { return { numberOfChannels: 2, getChannelData: () => new Float32Array(4) } }
    createOscillator = node
    createBiquadFilter = node
    createBufferSource = node
    change(state) { this.state = state; this.onstatechange?.() }
    resume() { return new Promise((resolve, reject) => this.resumes.push({ resolve, reject })) }
    async suspend() { this.change('suspended') }
    async close() { this.change('closed') }
  }
  const window = Object.assign(new EventTarget(), { AudioContext })
  let state
  const react = {
    useRef: current => ({ current }), useCallback: fn => fn,
    useEffect(fn) { const cleanup = fn(); if (cleanup) cleanups.push(cleanup) },
    useState(initial) {
      state = initial
      return [initial, value => { state = typeof value === 'function' ? value(state) : value }]
    },
  }
  const exports = {}
  vm.runInNewContext(outputText, {
    exports, require: () => react, window, document,
    setTimeout(fn) { timers.add(fn); return fn }, clearTimeout(fn) { timers.delete(fn) },
  })
  const { toggleAudio } = exports.useWorldAmbience('tide', 12, false, false, hasSoundtrack)
  return {
    contexts, toggleAudio, state: () => state, unmount: () => cleanups.forEach(fn => fn()),
    hide(hidden) { document.hidden = hidden; document.dispatchEvent(new Event('visibilitychange')) },
    finishFade() { for (const fn of timers) fn() },
  }
}

const settled = () => new Promise(resolve => setImmediate(resolve))

test('a soundtrack never unlocks a second ambient audio context', () => {
  const h = harness(true)
  h.toggleAudio()
  h.hide(true)
  h.hide(false)
  assert.equal(h.contexts.length, 0)
  assert.equal(h.state().audioOn, false)
  h.unmount()
})

test('visibility wins over a pending resume and a stale rejection cannot stop the next attempt', async () => {
  const h = harness()
  h.hide(true); h.hide(false)
  assert.equal(h.contexts.length, 0)
  h.toggleAudio()
  const [ctx] = h.contexts
  h.hide(true)
  h.hide(false)
  await settled()
  assert.equal(ctx.resumes.length, 2)
  ctx.change('running')
  ctx.resumes[1].resolve()
  ctx.resumes[0].reject(Error('stale'))
  await settled()
  assert.equal(h.state().audioOn, true)
  assert.equal(h.state().audioFailed, false)
  h.hide(true)
  assert.equal(ctx.master.value, 0)
  assert.equal(ctx.state, 'suspended')
  h.unmount()
  assert.equal(ctx.state, 'closed')
})

test('a rejected start can be retried and closing a visit invalidates late callbacks', async () => {
  const h = harness()
  h.toggleAudio()
  h.contexts[0].resumes[0].reject(Error('denied'))
  await settled()
  assert.ok(h.state().audioFailed)
  assert.equal(h.contexts[0].state, 'closed')
  h.toggleAudio()
  const ctx = h.contexts[1]
  assert.ok(!h.state().audioFailed)
  h.unmount()
  ctx.resumes[0].reject(Error('late'))
  h.hide(false)
  await settled()
  assert.equal(ctx.state, 'closed')
  assert.ok(!h.state().audioOn && !h.state().audioFailed)
})

test('interruptions update playback and a rapid restart cancels the old fade', async () => {
  const h = harness()
  h.toggleAudio()
  const [ctx] = h.contexts
  ctx.change('running'); ctx.resumes[0].resolve()
  await settled()
  ctx.change('interrupted')
  assert.ok(!h.state().audioOn)
  ctx.change('running')
  assert.ok(h.state().audioOn)
  h.toggleAudio(); h.toggleAudio(); h.finishFade()
  assert.equal(h.contexts.length, 1)
  assert.ok(h.state().audioOn)
  h.toggleAudio(); h.finishFade()
  assert.equal(ctx.state, 'closed')
  h.hide(true); h.hide(false)
  assert.ok(!h.state().audioOn)
  assert.equal(h.contexts.length, 1)
  h.unmount()
})
