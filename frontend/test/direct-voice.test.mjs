import assert from 'node:assert/strict'
import { test } from 'node:test'
import vm from 'node:vm'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const text = await readFile(new URL('../src/useDirectVoice.tsx', import.meta.url), 'utf8')
const code = ts.transpileModule(text.slice(text.indexOf('export function useDirectVoice')).replace('export function', 'function'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
}).outputText
const tick = () => new Promise(resolve => setImmediate(resolve))
const element = (type, props, ...children) => ({ type, ...props, children: children.flat() })
const all = x => typeof x === 'object' && x ? [x, ...x.children.flatMap(all)] : []
const button = (root, label) => all(root).find(n => n.type === 'button' && n.children.join('').includes(label))

async function setup({ account = 'a', store = new Map(), rejectWrite = false, rejectSend = false, preview = false } = {}) {
  const slots = [], effects = [], recorded = [], delivered = [], statuses = [], saved = [], destroyed = []
  let i, marker = 0, live, cancelled = 0, stopped = 0, hook
  function effect(fn, deps) {
    const j = i++, last = slots[j]
    if (!last || !deps || deps.some((v, k) => v !== last.deps[k])) {
      effects.push(() => { last?.clean?.(); slots[j] = { deps, clean: fn() } })
    }
  }
  const scope = x => JSON.stringify(x)
  const events = new EventTarget()
  const props = {
    voiceContext: preview ? undefined : { accountId: account, personId: 'person', sessionId: 'session', conversationId: 'chat' },
    voiceHistory: { messages: [], send: async clip => {
      delivered.push(clip)
      if (rejectSend) throw Error('unconfirmed')
    } },
    draftOwner: 'owner', person: { id: 1 }, serviceAccount: !preview, demoThread: [], remote: {},
    setThread: (fn, durable) => { assert.equal(durable, true); props.demoThread = fn(props.demoThread); return true },
    beam() {}, setComposerStatus: s => statuses.push(s),
  }
  const env = {
    React: { createElement: element, Fragment: 'fragment' }, Sheet: 'sheet', ChatVoiceMessage: 'message',
    useRef(value) { const n = i++; return slots[n] ??= { current: value } },
    useState(value) {
      const n = i++
      if (!(n in slots)) slots[n] = value
      return [slots[n], v => { slots[n] = typeof v === 'function' ? v(slots[n]) : v }]
    },
    useNativeBack() {}, useLayoutEffect: effect, useEffect: effect,
    useI18n: () => ({ t: k => k, lang: 'en' }), fmtTime: () => '12:30', isZh: () => false, haptic() {},
    document: events, window: events, navigator: { mediaDevices: { getUserMedia() {} } }, MediaRecorder: class {},
    crypto, nid: () => ++marker, offlineModels: false, recordedTranscriptionEnabled: true,
    stopReading() { stopped++ }, beginChatRecording: x => { live = x }, endChatRecording: x => { if (live === x) live = undefined },
    startVoiceRecording(opts) {
      recorded.push(opts)
      return { finish: async () => ({ durationMs: 730, audio: new Blob(['synthetic clip']) }), cancel() { cancelled++ } }
    },
    readChatVoiceOutbox: async x => store.get(scope(x)),
    saveChatVoiceOutbox: async (x, clip) => {
      if (rejectWrite) throw Error('storage')
      store.set(scope(x), clip)
    },
    clearChatVoiceOutbox: async (x, id) => { if (store.get(scope(x))?.id === id) store.delete(scope(x)) },
    readPreviewChatVoice: async () => undefined,
    savePreviewChatVoice: async (...args) => saved.push(args),
    removePreviewChatVoice: async (...args) => destroyed.push(args),
    requestVoiceTranscription() { assert.fail('no automatic transcription') },
  }
  hook = vm.runInNewContext(code + '\nuseDirectVoice', env)
  function render() {
    i = 0
    const view = hook(props)
    while (effects.length) effects.shift()()
    return view
  }
  render()
  await tick()
  return {
    props, render, recorded, delivered, saved, destroyed, statuses, events, store,
    active: () => !!live, cancelled: () => cancelled, stopped: () => stopped,
    enable() {
      render().open()
      const notice = all(render().notice).find(n => n.type === 'sheet')
      assert.ok(notice)
      assert.equal(recorded.length, 0)
      notice.footer.onClick()
      return button(render().control, 'Hold to record')
    },
  }
}
const press = { button: 0, clientY: 180, pointerId: 7, isPrimary: true }

test('original voice requires a distinct action, consent and a release, with no dictation side effect', async () => {
  const h = await setup({ preview: true })
  const input = h.enable()
  input.onPointerDown(press)
  assert.ok(h.active() && h.stopped() > 0)
  assert.equal(h.saved.length, 0)
  input.onPointerUp(press)
  input.onPointerUp(press)
  await tick()
  assert.equal(h.saved.length, 1)
  assert.equal(h.delivered.length, 0)
  assert.equal(h.props.demoThread[0].kind, 'voice')
  assert.equal(h.active(), false)
  assert.equal(await h.render().render(h.props.demoThread[0]).onDelete(), true)
  assert.equal(h.destroyed.length, 1)
  assert.equal(h.props.demoThread.length, 0)
})

test('slide up, losing focus or leaving the chat cannot send a live take', async () => {
  const h = await setup()
  const input = h.enable()
  for (const action of [() => input.onPointerMove({ ...press, clientY: 30 }), () => input.onLostPointerCapture(press),
    () => h.events.dispatchEvent(new Event('pagehide'))]) {
    input.onPointerDown(press)
    action()
    input.onPointerUp(press)
    assert.equal(h.active(), false)
  }
  await tick()
  assert.equal(h.cancelled(), 3)
  assert.equal(h.delivered.length, 0)
  assert.equal(h.store.size, 0)
})

test('unconfirmed clips survive reopen, are scoped to their owner and retry with the same key', async () => {
  const first = await setup({ rejectSend: true })
  const input = first.enable()
  input.onPointerDown(press)
  input.onPointerUp(press)
  await tick()
  assert.equal(first.store.size, 1)
  const other = await setup({ store: first.store, account: 'b' })
  assert.equal(button(other.render().status, 'Retry sending'), undefined)
  const next = await setup({ store: first.store })
  assert.equal(next.delivered.length, 0)
  button(next.render().status, 'Retry sending').onClick()
  await tick()
  assert.equal(next.delivered[0].id, first.delivered[0].id)
  assert.equal(first.store.size, 0)
})

test('local storage error preserves a retry and prevents the network send', async () => {
  const h = await setup({ rejectWrite: true })
  const input = h.enable()
  const key = { key: 'Enter', preventDefault() {} }
  input.onKeyDown(key)
  input.onKeyUp(key)
  await tick()
  assert.equal(h.delivered.length, 0)
  assert.ok(button(h.render().status, 'Retry sending'))
})
