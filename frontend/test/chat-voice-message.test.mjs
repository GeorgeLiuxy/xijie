import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import vm from 'node:vm'
import ts from '../../node_modules/typescript/lib/typescript.js'

const focusCode = ts.transpileModule(await readFile(new URL('../src/mobile/audioFocus.ts', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText
const audioFocus = await import('data:text/javascript,' + encodeURIComponent(focusCode))
const cacheCode = ts.transpileModule(await readFile(new URL('../src/localVoiceTranscripts.ts', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText
function localSession() {
  const window = new EventTarget(), cache = {}, timers = new Map()
  let now = 0
  vm.runInNewContext(cacheCode, {
    window, exports: cache, Date: { now: () => now },
    crypto: { subtle: { async digest(algorithm, bytes) {
      assert.equal(algorithm, 'SHA-256')
      return createHash('sha256').update(new Uint8Array(bytes)).digest()
    } } },
    setTimeout(fn, ms) { timers.set(fn, now + ms); return fn },
    clearTimeout(fn) { timers.delete(fn) },
  })
  return { window, cache, timers, advance(ms) { now += ms } }
}
const source = (await readFile(new URL('../src/ChatVoiceMessage.tsx', import.meta.url), 'utf8'))
  .replace(/^import .+\r?\n/gm, '').replace('export function', 'function')
const compiled = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
}).outputText
const nodes = node => node && typeof node === 'object' ? [node, ...node.children.flatMap(nodes)] : []
const settle = () => new Promise(resolve => setImmediate(resolve))

function harness(props, session) {
  let stateIndex, refIndex, callbackIndex, effectIndex, pendingEffects, clips = 0, now = 0, timerId = 0
  let nativeBack, readingStops = 0
  const menuFocuses = [], playFocuses = [], portalHosts = [], transcriptScrolls = []
  const states = [], refs = [], callbacks = [], effects = [], revoked = []
  const document = new EventTarget(), window = session?.window ?? new EventTarget()
  window.innerHeight = 700
  const timers = new Map()
  const setTimeout = (callback, delay) => { timers.set(++timerId, { callback, at: now + delay }); return timerId }
  const clearTimeout = id => timers.delete(id)
  function advance(ms) {
    const end = now + ms
    for (const [id, task] of [...timers].sort(([, a], [, b]) => a.at - b.at)) {
      if (task.at > end || !timers.delete(id)) continue
      now = task.at
      task.callback()
    }
    now = end
  }
  const bounds = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height })
  const host = { clientWidth: 360, clientHeight: 660, getBoundingClientRect: () => bounds(0, 0, 360, 660) }
  const bubble = { closest: selector => selector === '.person-space' ? host : null, getBoundingClientRect: () => bounds(175, 420, 165, 38) }
  const panel = { getBoundingClientRect: () => bounds(0, 0, 124, 42), querySelector: () => ({ focus: options => menuFocuses.push(options) }) }
  const play = { focus: options => playFocuses.push(options) }
  const audio = { paused: true, src: '', play() { this.paused = false; return Promise.resolve() }, pause() { this.paused = true }, removeAttribute() { this.src = '' } }
  function useEffect(callback, dependencies) {
    const index = effectIndex++, before = effects[index]
    if (before && dependencies?.every((value, at) => value === before.dependencies?.[at])) return
    pendingEffects.push(() => { before?.cleanup?.(); effects[index] = { dependencies, cleanup: callback() } })
  }
  const app = vm.runInNewContext(compiled + '\nChatVoiceMessage', {
    AbortController, document, window, setTimeout, clearTimeout, ...audioFocus, ...session?.cache,
    stopReading() { readingStops++; audioFocus.stopOriginalVoice() },
    performance: { now: () => now },
    React: { createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() }) },
    createPortal: (element, host) => { portalHosts.push(host); return element },
    URL: { createObjectURL: () => 'blob:' + ++clips, revokeObjectURL: url => revoked.push(url) },
    useI18n: () => ({ lang: 'zh-CN' }), isZh: () => true, I: { Voice: 'voice-icon', Captions: 'captions-icon' }, Pause: 'pause',
    useId: () => 'voice',
    useNativeBack(handler, enabled) { nativeBack = enabled ? handler : undefined },
    useRef(value) { const index = refIndex++; return refs[index] ??= { current: value } },
    useCallback(callback) { const index = callbackIndex++; return callbacks[index] ??= callback },
    useEffect,
    useLayoutEffect: useEffect,
    useState(value) {
      const index = stateIndex++
      if (!(index in states)) states[index] = value
      return [states[index], next => { states[index] = typeof next === 'function' ? next(states[index]) : next }]
    },
  })
  function render() {
    stateIndex = refIndex = callbackIndex = effectIndex = 0
    pendingEffects = []
    const tree = nodes(app({ durationMs: 7500, time: '10:00', ...props }))
    tree.find(n => n.type === 'audio').props.ref.current = audio
    tree.find(n => n.props.className === 'chat-voice-bubble').props.ref.current = bubble
    tree.find(n => n.props.className === 'chat-voice-play').props.ref.current = play
    const menu = tree.find(n => n.props.id === 'voice-menu')
    const transcript = tree.find(n => n.props.id === 'voice-text')
    if (menu?.props.ref) menu.props.ref.current = panel
    if (transcript?.props.ref) transcript.props.ref.current = { scrollIntoView(options) { transcriptScrolls.push(options) } }
    pendingEffects.forEach(commit => commit())
    return tree
  }
  return { render, document, revoked, audio, advance, host, menuFocuses, playFocuses, portalHosts, transcriptScrolls, get readingStops() { return readingStops },
    nativeBack: () => nativeBack?.(), unmount: () => effects.forEach(effect => effect.cleanup?.()) }
}

test('original voice loads only on Play and stops when the app is hidden', async () => {
  let reads = 0, conversions = 0
  const h = harness({ load: async () => { reads++; return new Blob(['voice']) }, onTranscribe: async () => { conversions++; return 'transcript' } })
  const play = h.render().find(node => node.props['aria-label'] === '播放语音，8 秒')
  assert.ok(play)
  assert.equal(reads, 0)
  play.props.onClick()
  await settle()
  assert.equal(reads, 1)
  assert.equal(conversions, 0)
  assert.equal(h.audio.paused, false)
  assert.ok(h.render().some(node => node.props['aria-label'] === '暂停语音'))
  h.document.hidden = true
  h.document.dispatchEvent(new Event('visibilitychange'))
  assert.equal(h.audio.paused, true)
  h.unmount()
  assert.deepEqual(h.revoked, ['blob:1'])
})

const button = (tree, label) => tree.find(node => node.type === 'button' && node.children.join('') === label)
const transcriptionButton = (tree, label) => tree.find(node => node.props.className === 'chat-voice-transcribe' && node.props['aria-label'] === label)
const more = tree => tree.find(node => node.props['aria-label'] === '语音消息更多操作')
const play = tree => tree.find(node => node.props.className === 'chat-voice-play')
const menu = tree => tree.find(node => node.props.id === 'voice-menu')
const pointer = (position = {}) => ({ pointerId: 12, button: 0, isPrimary: true, clientX: 60, clientY: 40, ...position })
const click = { detail: 1 }

test('account-backed audio clears on background and every new playback rechecks access', async () => {
  let reads = 0, removed = false
  const h = harness({ revalidateAudio: true, load: async () => {
    reads++
    if (removed) throw new Error('Voice message was deleted on another device')
    return new Blob(['voice'])
  } })
  play(h.render()).props.onClick(click)
  await settle()
  assert.equal(h.audio.src, 'blob:1')
  play(h.render()).props.onClick(click)
  assert.equal(h.audio.paused, true)
  play(h.render()).props.onClick(click)
  await settle()
  assert.equal(reads, 2)
  assert.equal(h.audio.src, 'blob:2')
  h.document.hidden = true
  h.document.dispatchEvent(new Event('visibilitychange'))
  assert.equal(h.audio.src, '')
  assert.deepEqual(h.revoked, ['blob:1', 'blob:2'])
  h.document.hidden = false
  removed = true
  play(h.render()).props.onClick(click)
  await settle()
  assert.equal(reads, 3)
  assert.equal(h.audio.paused, true)
  assert.equal(h.audio.src, '')
  h.unmount()
})

test('account-backed media reuses one immediate gesture after the browser blocks newly downloaded audio', async () => {
  let reads = 0, playbackCalls = 0
  const h = harness({ revalidateAudio: true, load: async () => { reads++; return new Blob(['voice']) } })
  h.audio.play = function () {
    if (++playbackCalls === 1 || playbackCalls === 3) return Promise.reject(new DOMException('Gesture needed', 'NotAllowedError'))
    this.paused = false
    return Promise.resolve()
  }
  play(h.render()).props.onClick(click)
  await settle()
  assert.ok(h.render().some(node => node.children.includes('语音已准备好，请再点一次播放。')))
  h.advance(1000)
  play(h.render()).props.onClick(click)
  await settle()
  assert.equal(reads, 1)
  assert.equal(h.audio.paused, false)
  play(h.render()).props.onClick(click)
  play(h.render()).props.onClick(click)
  await settle()
  assert.equal(reads, 2)
  h.advance(5001)
  play(h.render()).props.onClick(click)
  await settle()
  assert.equal(reads, 3)
  assert.equal(h.audio.paused, false)
  h.unmount()
})

test('new account-backed transcription rechecks audio even when playback already loaded it', async () => {
  let reads = 0, conversions = 0
  const h = harness({ revalidateAudio: true, load: async () => {
    if (++reads === 2) throw new Error('Storage access was withdrawn')
    return new Blob(['voice'])
  }, onTranscribe: async () => { conversions++; return '识别文字' } })
  play(h.render()).props.onClick(click)
  await settle()
  transcriptionButton(h.render(), '转文字').props.onClick()
  await settle()
  assert.equal(reads, 2)
  assert.equal(conversions, 0)
  h.unmount()
})

test('one click on the compact transcription icon opens the result and later toggles reuse it', async () => {
  const audio = new Blob(['voice'])
  let conversions = 0
  const h = harness({ load: async () => audio, onTranscribe: async clip => { assert.equal(clip, audio); conversions++; return '识别文字' }, onDelete: () => true })
  let tree = h.render()
  assert.equal(more(tree).props['aria-expanded'], false)
  assert.equal(tree.some(node => node.props.id === 'voice-menu'), false)
  assert.equal(conversions, 0)
  const bubble = tree.find(node => node.props.className === 'chat-voice-bubble')
  const transcribe = transcriptionButton(nodes(bubble), '转文字')
  assert.ok(transcribe)
  assert.equal(transcribe.props.title, '转文字')
  assert.equal(button(nodes(bubble), '转文字'), undefined)
  assert.ok(nodes(transcribe).some(node => node.type === 'captions-icon' && node.props['aria-hidden']))
  transcribe.props.onClick()
  const pending = transcriptionButton(h.render(), '转写中…')
  assert.equal(pending.props.disabled, true)
  await settle()
  tree = h.render()
  const transcript = tree.find(node => node.props.id === 'voice-text')
  assert.ok(transcript)
  assert.ok(nodes(transcript).some(node => node.children.includes('识别文字')))
  assert.equal(more(tree).props['aria-expanded'], false)
  const hide = transcriptionButton(tree, '收起文字')
  assert.ok(tree.indexOf(hide) < tree.indexOf(transcript))
  assert.equal(hide.props['aria-expanded'], true)
  assert.equal(hide.props['aria-controls'], transcript.props.id)
  assert.equal(h.transcriptScrolls.length, 1)
  assert.equal(h.transcriptScrolls[0].block, 'nearest')
  hide.props.onClick()
  tree = h.render()
  assert.equal(tree.some(node => node.props.id === 'voice-text'), false)
  transcriptionButton(tree, '查看文字').props.onClick()
  tree = h.render()
  assert.ok(tree.some(node => node.props.id === 'voice-text'))
  assert.equal(conversions, 1)
  assert.equal(h.transcriptScrolls.length, 2)
  h.unmount()
})

test('a failed conversion can be retried directly while the original voice stays available', async () => {
  let conversions = 0
  const h = harness({ load: async () => new Blob(['voice']), onTranscribe: async () => {
    if (++conversions === 1) throw new Error('Provider unavailable')
    return '重试后识别文字'
  } })
  transcriptionButton(h.render(), '转文字').props.onClick()
  await settle()
  let tree = h.render()
  assert.ok(tree.some(node => node.children.some(child => typeof child === 'string' && child.includes('暂时无法转文字'))))
  assert.ok(tree.some(node => node.props['aria-label'] === '播放语音，8 秒'))
  const retry = transcriptionButton(tree, '转文字')
  assert.ok(retry)
  retry.props.onClick()
  await settle()
  tree = h.render()
  assert.equal(conversions, 2)
  assert.ok(tree.some(node => node.children.includes('重试后识别文字')))
  h.unmount()
})

test('the more menu still requires a separate deletion confirmation', async () => {
  let deletions = 0
  const audio = new Blob(['voice'])
  const h = harness({ load: async () => audio, onTranscribe: async () => { throw new Error('Deletion must not transcribe') }, onDelete: () => { deletions++; return true } })
  const initial = h.render()
  assert.equal(button(initial, '删除'), undefined)
  more(initial).props.onClick()
  const opened = h.render()
  const menu = opened.find(node => node.props.id === 'voice-menu')
  assert.ok(menu)
  assert.equal(h.portalHosts[0], h.host)
  assert.equal(h.menuFocuses.length, 1)
  assert.ok(button(nodes(menu), '转文字'))
  button(opened, '删除').props.onClick()
  assert.equal(deletions, 0)
  button(h.render(), '删除').props.onClick()
  await settle()
  assert.equal(deletions, 1)
  h.unmount()
})

test('holding the playback bubble opens the actions without playing after release', async () => {
  let reads = 0
  const h = harness({ load: async () => { reads++; return new Blob(['voice']) }, onDelete: () => true })
  play(h.render()).props.onPointerDown(pointer())
  h.advance(479)
  assert.equal(menu(h.render()), undefined)
  h.advance(1)
  const opened = h.render()
  assert.ok(menu(opened))
  assert.equal(more(opened).props['aria-expanded'], true)
  assert.equal(h.portalHosts[0], h.host)
  play(opened).props.onPointerUp(pointer())
  play(opened).props.onClick(click)
  await settle()
  assert.ok(menu(h.render()))
  assert.equal(reads, 0)
  assert.equal(h.audio.paused, true)
  assert.equal(h.nativeBack(), true)
  assert.equal(menu(h.render()), undefined)
  assert.equal(h.playFocuses.length, 1)
  h.unmount()
})

test('moving at least ten pixels or canceling the pointer prevents opening the voice menu', async () => {
  let reads = 0
  const h = harness({ load: async () => { reads++; return new Blob(['voice']) }, onDelete: () => true })
  const playback = play(h.render())
  playback.props.onPointerDown(pointer())
  h.advance(300)
  playback.props.onPointerMove(pointer({ clientX: 70 }))
  h.advance(300)
  playback.props.onPointerUp(pointer({ clientX: 70 }))
  playback.props.onClick(click)
  assert.equal(menu(h.render()), undefined)

  playback.props.onPointerDown(pointer())
  h.advance(300)
  playback.props.onPointerCancel(pointer())
  h.advance(300)
  await settle()
  assert.equal(menu(h.render()), undefined)
  assert.equal(reads, 0)
  assert.equal(h.audio.paused, true)
  h.unmount()
})

test('a short tap plays the original audio and clears the pending hold', async () => {
  let reads = 0
  const h = harness({ load: async () => { reads++; return new Blob(['voice']) }, onDelete: () => true })
  const playback = play(h.render())
  playback.props.onPointerDown(pointer())
  h.advance(90)
  playback.props.onPointerUp(pointer())
  playback.props.onClick(click)
  await settle()
  h.advance(600)
  assert.equal(menu(h.render()), undefined)
  assert.equal(reads, 1)
  assert.equal(h.audio.paused, false)
  h.unmount()
})

test('keyboard users can open the actions via Shift+F10 or the focused fallback', () => {
  const h = harness({ load: async () => { throw new Error('Menu must not play') }, onDelete: () => true })
  const initial = h.render()
  assert.match(more(initial).props.className, /\bsr-only\b.*\bfocus:not-sr-only\b/)
  let prevented = false
  play(initial).props.onKeyDown({ key: 'F10', shiftKey: true, preventDefault: () => { prevented = true } })
  assert.equal(prevented, true)
  const opened = menu(h.render())
  assert.ok(opened)
  opened.props.onKeyDown({ key: 'Escape', stopPropagation() {} })
  const closed = h.render()
  assert.equal(menu(closed), undefined)
  more(closed).props.onClick()
  assert.ok(menu(h.render()))
  h.unmount()
})

test('the browser context-menu event opens the voice actions without playing audio', async () => {
  let reads = 0, prevented = false
  const h = harness({ load: async () => { reads++; return new Blob(['voice']) }, onDelete: () => true })
  play(h.render()).props.onContextMenu({ preventDefault: () => { prevented = true } })
  assert.equal(prevented, true)
  const opened = h.render()
  assert.ok(menu(opened))
  play(opened).props.onClick(click)
  await settle()
  assert.ok(menu(h.render()))
  assert.equal(reads, 0)
  h.unmount()
})

test('unmount aborts pending audio reads, and late audio never creates a URL', async () => {
  let signal, complete
  const pending = new Promise(resolve => { complete = resolve })
  const h = harness({ load: token => { signal = token; return pending } })
  h.render().find(node => node.props['aria-label'] === '播放语音，8 秒').props.onClick()
  assert.equal(signal.aborted, false)
  h.unmount()
  assert.equal(signal.aborted, true)
  complete(new Blob(['late voice']))
  await settle()
  assert.equal(h.audio.src, '')
  assert.deepEqual(h.revoked, [])
})

test('original playback takes focus once and a new reader cancels even an in-flight voice load', async () => {
  let complete
  const h = harness({ load: () => new Promise(resolve => { complete = resolve }) })
  play(h.render()).props.onClick(click)
  assert.equal(h.readingStops, 1)
  audioFocus.stopOriginalVoice()
  complete(new Blob(['late voice']))
  await settle()
  assert.equal(h.audio.paused, true)
  assert.equal(h.audio.src, '')
  assert.equal(play(h.render()).props['aria-label'], '播放语音，8 秒')
  h.unmount()
})

test('a stale unmount does not detach the next player, and recording blocks playback', async () => {
  const first = harness({ load: async () => new Blob(['first']) })
  const next = harness({ load: async () => new Blob(['next']) })
  play(first.render()).props.onClick(click)
  await settle()
  play(next.render()).props.onClick(click)
  await settle()
  assert.equal(first.audio.paused, true)
  assert.equal(next.audio.paused, false)
  first.unmount()
  audioFocus.stopOriginalVoice()
  assert.equal(next.audio.paused, true)
  const recording = {}
  audioFocus.beginChatRecording(recording)
  try {
    audioFocus.endChatRecording({})
    play(next.render()).props.onClick(click)
    await settle()
    assert.equal(next.audio.paused, true)
    assert.equal(next.readingStops, 1)
  } finally {
    audioFocus.endChatRecording(recording)
  }
  play(next.render()).props.onClick(click)
  await settle()
  assert.equal(next.audio.paused, false)
  next.unmount()
})

test('incoming voice uses its original clip on demand and never offers deletion or auto-transcription', async () => {
  const audio = new Blob(['incoming'], { type: 'audio/webm' })
  let reads = 0, transcriptions = 0
  const h = harness({
    direction: 'incoming', load: async () => { reads++; return audio },
    onTranscribe: async clip => { assert.equal(clip, audio); transcriptions++; return '我回来了' },
    onDelete: () => { assert.fail('an incoming clip must not be deleted as the user’s recording') },
  })
  let tree = h.render()
  assert.equal(tree[0].props['data-direction'], 'incoming')
  assert.equal(tree[0].props['aria-label'], '收到的语音')
  assert.equal(reads, 0)
  assert.equal(transcriptions, 0)
  assert.equal(h.readingStops, 0)
  more(tree).props.onClick()
  tree = h.render()
  assert.equal(button(tree, '删除'), undefined)
  button(tree, '转文字').props.onClick()
  await settle()
  tree = h.render()
  assert.equal(transcriptions, 1)
  assert.equal(h.audio.paused, true)
  assert.equal(h.readingStops, 0)
  assert.ok(tree.some(node => node.children.includes('我回来了')))
  play(tree).props.onClick(click)
  await settle()
  assert.equal(h.audio.paused, false)
  assert.equal(reads, 1)
  assert.equal(transcriptions, 1)
  h.unmount()
})

test('legacy recordings with no direction remain outgoing and retain their delete action', () => {
  const h = harness({ load: async () => new Blob(['old']), onDelete: () => true })
  const tree = h.render()
  assert.equal(tree[0].props['data-direction'], 'outgoing')
  more(tree).props.onClick()
  assert.ok(button(h.render(), '删除'))
  h.unmount()
})

const transcriptOf = h => h.render().find(node => node.props.id === 'voice-text')?.children[0]
async function requestText(h) {
  transcriptionButton(h.render(), '转文字').props.onClick()
  await settle()
  return transcriptOf(h)
}

test('an explicit long-press action reuses only a matching local clip after returning to chat', async () => {
  const session = localSession()
  let reads = 0, conversions = 0, bytes = 'abc'
  const props = {
    localTranscriptKey: 'owner1/person1/message1/voice1',
    load: async () => { reads++; return new Blob([bytes]) },
    onTranscribe: async () => '识别' + ++conversions,
  }
  const first = harness(props, session)
  play(first.render()).props.onPointerDown(pointer())
  first.advance(480)
  assert.equal(reads, 0)
  button(first.render(), '转文字').props.onClick()
  await settle()
  assert.equal(transcriptOf(first), '识别1')
  first.unmount()

  const next = harness(props, session)
  assert.equal(transcriptOf(next), undefined)
  assert.equal(reads, 1)
  assert.equal(await requestText(next), '识别1')
  assert.equal(reads, 2)
  assert.equal(conversions, 1)
  transcriptionButton(next.render(), '收起文字').props.onClick()
  bytes = 'xyz'
  assert.equal(await requestText(next), '识别2')
  next.unmount()

  for (const localTranscriptKey of ['owner2/person1/message1/voice1', 'owner1/person1/message2/voice1']) {
    const other = harness({ ...props, localTranscriptKey }, session)
    const before = conversions
    assert.equal(await requestText(other), '识别' + (before + 1))
    other.unmount()
  }
})

test('consent, erasure, logout and page exit drop cached text even with the chat unmounted', async () => {
  const session = localSession()
  let conversions = 0
  const props = { localTranscriptKey: 'owner/message', load: async () => new Blob(['a']), onTranscribe: async () => String(++conversions) }
  for (const event of ['xijie:consents-changed', 'xijie:private-drafts-erased', 'xijie:voice-transcripts-cleared', 'pagehide']) {
    const h = harness(props, session)
    const before = conversions
    assert.equal(await requestText(h), String(before + 1))
    h.unmount()
    assert.equal(session.timers.size, 1)
    session.window.dispatchEvent(new Event(event))
    assert.equal(session.timers.size, 0)
  }
  const h = harness(props, session)
  assert.equal(await requestText(h), '5')
  session.window.dispatchEvent(new Event('xijie:consents-changed'))
  assert.equal(transcriptOf(h), undefined)
  h.unmount()
})

test('late recognition after revocation cannot repopulate a message and deleting drops its result', async () => {
  const session = localSession()
  let finish, signal, count = 0
  const props = { localTranscriptKey: 'owner/message', load: async () => new Blob(['a']), onDelete: () => true,
    onTranscribe: async (_, token) => { signal = token; return ++count === 1 ? new Promise(resolve => { finish = resolve }) : String(count) } }
  const h = harness(props, session)
  assert.equal(await requestText(h), undefined)
  session.window.dispatchEvent(new Event('xijie:private-drafts-erased'))
  assert.equal(signal.aborted, true)
  finish('late')
  await settle()
  assert.equal(transcriptOf(h), undefined)
  assert.equal(session.timers.size, 0)
  assert.equal(await requestText(h), '2')
  more(h.render()).props.onClick()
  button(h.render(), '删除').props.onClick()
  button(h.render(), '删除').props.onClick()
  await settle()
  assert.equal(transcriptOf(h), undefined)
  h.unmount()
  const reopened = harness(props, session)
  assert.equal(await requestText(reopened), '3')
  reopened.unmount()
})

test('the local cache expires without sliding and excludes failed, empty and excess results', async () => {
  const session = localSession()
  const { transcribeLocalClip } = session.cache
  const signal = new AbortController().signal
  let calls = 0
  const request = (key, fn = async () => String(++calls)) => transcribeLocalClip(key, new Blob(['a']), signal, fn)
  await assert.rejects(request('same', async () => { throw Error('busy') }))
  assert.equal(await request('same', async () => '   '), '')
  assert.equal(session.timers.size, 0)
  assert.equal(await request('same'), '1')
  session.advance(4 * 60_000)
  assert.equal(await request('same'), '1')
  session.advance(60_000)
  assert.equal(await request('same'), '2')
  for (let i = 0; i < 32; i++) await request(String(i))
  assert.equal(session.timers.size, 32)
  assert.equal(await request('same'), '35')
  for (const timer of session.timers.keys()) timer()
  assert.equal(session.timers.size, 0)
})

test('service-backed captions bypass the local cache and recheck permission after being hidden', async () => {
  const session = localSession()
  let reads = 0
  const props = { localTranscriptKey: 'same', load: async () => new Blob(['a']), onTranscribe: async () => 'local' }
  const local = harness(props, session)
  assert.equal(await requestText(local), 'local')
  local.unmount()
  const service = harness({ ...props, revalidateAudio: true,
    load: async () => ++reads === 1 ? new Blob(['a']) : undefined,
    onTranscribe: async () => 'remote' }, session)
  assert.equal(await requestText(service), 'remote')
  transcriptionButton(service.render(), '收起文字').props.onClick()
  assert.equal(await requestText(service), undefined)
  assert.equal(reads, 2)
  service.unmount()
})

test('a service transcript is removed on backgrounding and a failed access check cannot restore it', async () => {
  let reads = 0
  const service = harness({ revalidateAudio: true,
    load: async () => ++reads === 1 ? new Blob(['a']) : undefined,
    onTranscribe: async () => 'private' })
  assert.equal(await requestText(service), 'private')
  service.document.hidden = true
  service.document.dispatchEvent(new Event('visibilitychange'))
  service.document.hidden = false
  assert.equal(transcriptOf(service), undefined)
  assert.equal(await requestText(service), undefined)
  assert.equal(reads, 2)
  service.unmount()
})

test('a failed fingerprint never prevents local recognition or permits an unverified cache hit', async () => {
  const { cache, timers } = localSession()
  let count = 0
  const recognize = async () => String(++count)
  const clip = new Blob(['a']), signal = new AbortController().signal
  assert.equal(await cache.transcribeLocalClip('key', clip, signal, recognize), '1')
  clip.arrayBuffer = async () => { throw Error('unavailable') }
  assert.equal(await cache.transcribeLocalClip('key', clip, signal, recognize), '2')
  assert.equal(await cache.transcribeLocalClip('key', clip, signal, recognize), '3')
  assert.equal(timers.size, 1)
})
