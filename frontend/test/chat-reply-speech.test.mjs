import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import vm from 'node:vm'
import ts from '../../node_modules/typescript/lib/typescript.js'

const source = file => readFile(new URL('../src/' + file, import.meta.url), 'utf8')
const compile = code => ts.transpileModule(code, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, module: ts.ModuleKind.ESNext },
}).outputText
const focus = await import('data:text/javascript,' + encodeURIComponent(compile(await source('mobile/audioFocus.ts'))))
const code = compile((await source('ChatReplySpeech.tsx')).replace(/^import .+\r?\n/gm, '')
  .replace('export function', 'function').replace('import.meta.env.VITE_CONVERSATIONS_SPEECH_ENABLED', 'enabled'))
const settle = () => new Promise(resolve => setImmediate(resolve))
const status = state => Response.json({ data: state ? { state } : null })
const wav = (length = 46) => new Response(new Uint8Array(46), { headers: { 'Content-Type': 'audio/wav', 'Content-Length': String(length) } })
const deny = (code, status = 403) => Response.json({ error: { code } }, { status })
const nodes = node => node && typeof node === 'object' ? [node, ...node.children.flatMap(nodes)] : []

function harness(respond, enabled = 'true', permission = async feature => feature) {
  const window = new EventTarget(), document = new EventTarget()
  const timers = new Map(), calls = [], revoked = [], states = [], refs = [], callbacks = []
  let now = 0, stateIndex, refIndex, callbackIndex, cleanup, made = 0, unauthorized = 0, stops = 0
  window.setTimeout = (fn, delay) => { timers.set(fn, delay); return fn }
  window.clearTimeout = fn => timers.delete(fn)
  const audio = { paused: true, src: '', getAttribute() { return this.src }, removeAttribute() { this.src = '' },
    pause() { this.paused = true }, load() {}, play() { assert.fail('the player must start manually') } }
  const app = vm.runInNewContext(code + '\nChatReplySpeech', {
    enabled, window, document, AbortController, AbortSignal, Headers, crypto, ...focus,
    React: { createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }) },
    useFeatureRequest: () => permission, ChatReplySpeechPermission: 'permission', isZh: () => true, useI18n: () => ({ lang: 'zh-CN' }),
    useState(value) {
      const i = stateIndex++
      if (!(i in states)) states[i] = value
      return [states[i], next => { states[i] = next }]
    },
    useRef(value) { return refs[refIndex++] ??= { current: value } },
    useCallback(fn) { return callbacks[callbackIndex++] ??= fn },
    useLayoutEffect(fn) { cleanup ??= fn() },
    performance: { now: () => now },
    URL: { createObjectURL() { return 'blob:' + ++made }, revokeObjectURL(url) { revoked.push(url) } },
    stopReading() { stops++; focus.stopOriginalVoice() },
    fetch(path, init) { calls.push({ path, ...init }); return respond(calls.length, path) },
  })
  const props = { sessionId: 'session', conversationId: 'talk', messageId: 'reply', messageVersion: 7, onUnauthorized() { unauthorized++ } }
  function render() {
    stateIndex = refIndex = callbackIndex = 0
    const root = app(props)
    if (!root) return []
    const tree = nodes(root.type(root.props)), player = tree.find(node => node.type === 'audio')
    if (player) { player.props.ref.current = audio; audio.src = player.props.src }
    return tree
  }
  const get = type => render().find(node => node.type === type)
  return { render, get, calls, timers, window, document, revoked, audio,
    get unauthorized() { return unauthorized }, get made() { return made }, get stops() { return stops },
    async click() { get('button').props.onClick(); await settle() },
    play() { const props = get('audio').props; audio.paused = false; props.onPlay({ currentTarget: audio }) },
    async tick(expected) {
      assert.equal(timers.size, 1)
      const [[fn, delay]] = timers
      assert.equal(delay, expected)
      now += delay
      fn()
      await settle()
    },
    hide(hidden = true) { document.hidden = hidden; document.dispatchEvent(new Event('visibilitychange')) },
    unmount() { cleanup?.() },
  }
}

test('an authorized ready reply uses the existing audio and native manual controls, with no generation', async () => {
  const h = harness((_, path) => path.endsWith('/audio') ? wav() : status('ready'))
  assert.equal(h.get('button').children[0], '听 AI 朗读')
  assert.equal(h.calls.length, 0)
  await h.click()
  assert.deepEqual(h.calls.map(c => c.path), ['/v1/conversations/talk/messages/reply/speech', '/v1/conversations/talk/messages/reply/speech/audio'])
  for (const request of h.calls) {
    assert.equal(request.method ?? 'GET', 'GET')
    assert.equal(request.headers.get('If-Match'), '"v7"')
    assert.equal(request.headers.get('X-Xijie-Expected-Session'), 'session')
    assert.equal(request.credentials, 'same-origin')
    assert.equal(request.cache, 'no-store')
    assert.equal(request.redirect, 'error')
  }
  const player = h.get('audio')
  assert.equal(player.props.controls, true)
  assert.equal(player.props.autoPlay, undefined)
  assert.equal(h.audio.paused, true)
  assert.equal(h.stops, 0)
  h.play()
  h.audio.pause()
  player.props.onPause({ currentTarget: h.audio })
  h.play()
  assert.equal(h.calls.length, 2)
  h.unmount()
  assert.equal(h.audio.paused, true)
  assert.deepEqual(h.revoked, ['blob:1'])
})

test('only a missing job is submitted, double taps share it and quick replies are checked earlier', async () => {
  const h = harness(n => [() => status(null), () => status('queued'), () => status('running'), () => status('ready'), wav][n - 1]())
  const button = h.get('button')
  button.props.onClick()
  button.props.onClick()
  await settle()
  assert.equal(h.calls.length, 2)
  assert.equal(h.calls[1].method, 'POST')
  assert.ok(h.calls[1].headers.get('Idempotency-Key'))
  assert.equal(h.calls[1].headers.get('If-Match'), '"v7"')
  assert.equal(h.calls[1].headers.get('X-Xijie-Expected-Session'), 'session')
  await h.tick(250)
  await h.tick(500)
  assert.equal(h.calls.length, 5)
  assert.ok(h.get('audio'))
  assert.equal(h.timers.size, 0)
  h.unmount()
})

test('an existing slow job has a bounded polling schedule and never creates another task', async () => {
  const h = harness(() => status('running'))
  await h.click()
  for (const delay of [250, 500, 1000, ...Array(14).fill(1800)]) await h.tick(delay)
  assert.equal(h.timers.size, 0)
  assert.equal(h.calls.length, 18)
  assert.equal(h.calls.some(c => c.method === 'POST'), false)
  assert.match(h.get('p').children[0], /稍后可再查看/)
  h.unmount()
})

test('hiding or leaving cancels the timer and returning requires a fresh user request', async () => {
  const h = harness(() => status('queued'))
  await h.click()
  assert.equal(h.timers.size, 1)
  h.hide()
  assert.equal(h.timers.size, 0)
  assert.equal(h.calls[0].signal.aborted, true)
  await h.click()
  h.hide(false)
  await settle()
  assert.equal(h.calls.length, 1)
  await h.click()
  assert.equal(h.calls.length, 2)
  h.unmount()
  await settle()
  assert.equal(h.timers.size, 0)
  assert.equal(h.calls[1].signal.aborted, true)
})

test('revocation during a read or download prevents late job creation and late audio', async () => {
  for (const downloading of [false, true]) {
    let finish
    const h = harness(n => n === 1 && downloading ? status('ready') : new Promise(resolve => { finish = resolve }))
    await h.click()
    h.window.dispatchEvent(new Event('xijie:consents-changed'))
    finish(downloading ? wav() : status(null))
    await settle()
    assert.equal(h.calls.length, downloading ? 2 : 1)
    assert.equal(h.calls.at(-1).signal.aborted, true)
    assert.equal(h.made, 0)
    assert.equal(h.get('button').props.disabled, false)
    h.unmount()
  }
})

test('leaving and consent changes purge prepared audio and prompt fresh authorization before replay', async () => {
  for (const event of ['pagehide', 'xijie:consents-changed', 'xijie:private-drafts-erased', 'visibilitychange']) {
    const h = harness(n => n === 1 ? status('ready') : n === 2 ? wav() : deny('REPLY_SPEECH_PERMISSION_REQUIRED'))
    await h.click()
    h.play()
    if (event === 'visibilitychange') { h.hide(); h.hide(false) }
    else h.window.dispatchEvent(new Event(event))
    assert.equal(h.audio.paused, true)
    assert.equal(h.audio.src, '')
    assert.equal(h.get('audio'), undefined)
    assert.deepEqual(h.revoked, ['blob:1'])
    assert.equal(h.calls.length, 2)
    await h.click()
    assert.ok(h.get('permission'))
    assert.equal(h.get('audio'), undefined)
    h.window.dispatchEvent(new Event('xijie:consents-changed'))
    assert.equal(h.calls.length, 3)
    h.unmount()
  }
})

test('manual speech shares playback focus with original clips and readers, and respects recording', async () => {
  const h = harness(n => n === 1 ? status('ready') : wav())
  let originalStopped = 0
  focus.registerOriginalVoice(() => { originalStopped++ })
  await h.click()
  assert.equal(originalStopped, 0)
  h.play()
  assert.equal(originalStopped, 1)
  assert.equal(h.stops, 1)
  focus.stopOriginalVoice()
  assert.equal(h.audio.paused, true)
  const owner = {}
  focus.beginChatRecording(owner)
  try {
    h.play()
    assert.equal(h.audio.paused, true)
    assert.equal(h.stops, 1)
  } finally { focus.endChatRecording(owner) }
  h.play()
  assert.equal(h.audio.paused, false)
  h.unmount()
})

test('feature gating, session expiry, mismatched audio and blocked jobs fail closed', async () => {
  const disabled = harness(() => assert.fail('disabled feature made a request'), 'false')
  assert.deepEqual(disabled.render(), [])
  for (const [respond, unauthorized] of [[() => deny('expired', 401), 1], [n => n === 1 ? status('ready') : wav(240), 0], [() => status('blocked'), 0]]) {
    const h = harness(respond)
    await h.click()
    assert.equal(h.unauthorized, unauthorized)
    assert.equal(h.made, 0)
    assert.equal(h.timers.size, 0)
    assert.equal(h.get('audio'), undefined)
    h.unmount()
  }
})

test('declining speech never starts a job or retrieves an audio file', async () => {
  const requested = []
  const h = harness(() => assert.fail('no speech requests'), 'true', async feature => { requested.push(feature) })
  await h.click()
  assert.deepEqual(requested, ['speech'])
  assert.equal(h.calls.length, 0)
  assert.equal(h.get('button').props.disabled, false)
})
