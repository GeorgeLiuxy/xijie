import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import ts from '../../node_modules/typescript/lib/typescript.js'

const compile = async name => ts.transpileModule(await readFile(new URL(`../src/${name}.ts`, import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText
const jsUrl = code => 'data:text/javascript,' + encodeURIComponent(code)
const offline = (await compile('mobile/offlineModels')).replace("'./audioFocus'", JSON.stringify(jsUrl(await compile('mobile/audioFocus'))))
const source = (await compile('recordedVoiceInput'))
  .replace("'./mobile/offlineModels'", JSON.stringify(jsUrl(offline)))
  .replace("'./personVoiceRecorder'", JSON.stringify(jsUrl(await compile('personVoiceRecorder'))))
  .replace("'./voiceInput'", JSON.stringify(jsUrl(await compile('voiceInput'))))
const { startVoiceRecording, requestVoiceTranscription } = await import(jsUrl(source))

function recordingFixture(permission) {
  let stoppedTracks = 0
  const stream = { getTracks: () => [{ stop() { stoppedTracks++ } }] }
  class Recorder {
    state = 'inactive'
    mimeType = 'audio/webm;codecs=opus'
    start() { this.state = 'recording' }
    stop() {
      this.state = 'inactive'
      this.ondataavailable({ data: new Blob(['audio']) })
      this.onstop()
    }
  }
  return {
    open() {
      return startVoiceRecording({
        mediaDevices: { getUserMedia: async () => { await permission; return stream } },
        Recorder, onLimit() {}, onError() {},
      })
    },
    get stoppedTracks() { return stoppedTracks },
  }
}

test('releasing during the permission prompt discards the capture before the microphone starts', async t => {
  let permit
  const transport = t.mock.method(globalThis, 'fetch', () => { throw Error('must not upload') })
  const f = recordingFixture(new Promise(resolve => { permit = resolve }))
  const take = f.open()
  await assert.rejects(take.finish(), { code: 'NO_SPEECH' })
  permit()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.stoppedTracks, 1)
  assert.equal(transport.mock.callCount(), 0)
})

test('release returns the real recorded bytes and their duration without uploading them', async t => {
  const transport = t.mock.method(globalThis, 'fetch', () => { throw Error('must not upload') })
  let now = 100
  t.mock.method(performance, 'now', () => now)
  const f = recordingFixture(Promise.resolve())
  const take = f.open()
  await new Promise(resolve => setImmediate(resolve))
  now = 540
  const clip = await take.finish()
  assert.equal(clip.audio.type, 'audio/webm;codecs=opus')
  assert.equal(await clip.audio.text(), 'audio')
  assert.equal(clip.durationMs, 440)
  assert.equal(f.stoppedTracks, 1)
  assert.equal(transport.mock.callCount(), 0)
})

test('an explicit transcription request uploads to the first-party endpoint with the current session', async t => {
  const transport = t.mock.method(globalThis, 'fetch', async (path, init) => {
    assert.equal(path, '/v1/conversations/voice-transcriptions')
    assert.equal(init.method, 'POST')
    assert.equal(init.credentials, 'same-origin')
    assert.equal(init.redirect, 'error')
    assert.equal(init.headers.get('Content-Type'), 'audio/webm')
    assert.equal(init.headers.get('X-Xijie-Expected-Session'), 'signed-in-session')
    assert.equal(await init.body.text(), 'audio')
    return Response.json({ data: { text: '这个结果来自转写' } })
  })
  const audio = new Blob(['audio'], { type: 'audio/webm;codecs=opus' })
  const session = { sessionId: 'signed-in-session', onUnauthorized() {} }
  assert.equal(await requestVoiceTranscription(audio, new AbortController().signal, session), '这个结果来自转写')
  assert.equal(transport.mock.callCount(), 1)
})

test('preview omits the service session header and gives failures without placeholder text', async t => {
  const response = t.mock.method(globalThis, 'fetch', async (_path, init) => {
    assert.equal(init.headers.has('X-Xijie-Expected-Session'), false)
    return new Response(null, { status: 422 })
  })
  const audio = new Blob(['sample'], { type: 'audio/mp4' })
  await assert.rejects(requestVoiceTranscription(audio, new AbortController().signal), { code: 'NO_SPEECH' })
  assert.equal(response.mock.callCount(), 1)
})

test('canceling an explicit transcription ignores a late answer', async t => {
  let complete, signal
  const response = new Promise(resolve => { complete = resolve })
  t.mock.method(globalThis, 'fetch', (_path, init) => { signal = init.signal; return response })
  const controller = new AbortController()
  const audio = new Blob(['audio'], { type: 'audio/webm' })
  const finish = requestVoiceTranscription(audio, controller.signal)
  await new Promise(resolve => setImmediate(resolve))
  controller.abort()
  assert.equal(signal.aborted, true)
  complete(Response.json({ data: { text: '这条结果已经过期' } }))
  await assert.rejects(finish, { name: 'AbortError' })
})

test('bundled Android converts stereo to mono PCM on device and never uploads on failure or cancellation', async () => {
  const local = offline.replaceAll("import.meta.env?.VITE_XIJIE_AUTH_MODE", "'preview'").replaceAll('import.meta.env?.VITE_XIJIE_OFFLINE_MODELS', "'true'")
  const code = (await compile('recordedVoiceInput'))
    .replace("'./mobile/offlineModels'", JSON.stringify(jsUrl(local)))
    .replace("'./personVoiceRecorder'", JSON.stringify(jsUrl(await compile('personVoiceRecorder'))))
    .replace("'./voiceInput'", JSON.stringify(jsUrl(await compile('voiceInput'))))
  const { requestVoiceTranscription: transcribe } = await import(jsUrl(code))
  const saved = { window: globalThis.window, context: globalThis.OfflineAudioContext, fetch: globalThis.fetch }
  let uploads = 0, calls = 0
  try {
    globalThis.fetch = () => { uploads++; throw Error('unexpected upload') }
    globalThis.OfflineAudioContext = class {
      async decodeAudioData() {
        return { length: 3, numberOfChannels: 2, sampleRate: 16000, getChannelData: i => [1, -1, i ? 0 : 1] }
      }
    }
    globalThis.window = { Capacitor: { getPlatform: () => 'android', async nativePromise(plugin, method, args) {
      assert.equal(plugin, 'LocalVoice')
      assert.equal(method, 'transcribe')
      assert.equal(args.sampleRate, 16000)
      assert.deepEqual([...Buffer.from(args.pcm, 'base64')], [255, 127, 0, 128, 0, 64])
      if (++calls > 1) throw { code: 'NO_SPEECH' }
      return { text: ' Hello ' }
    } } }
    const audio = new Blob(['sample'])
    const controller = new AbortController()
    assert.equal(await transcribe(audio, controller.signal), 'Hello')
    await assert.rejects(transcribe(audio, controller.signal), { code: 'NO_SPEECH' })
    controller.abort()
    await assert.rejects(transcribe(audio, controller.signal), { name: 'AbortError' })
    assert.equal(uploads, 0)
    assert.equal(calls, 2)
  } finally {
    globalThis.window = saved.window
    globalThis.OfflineAudioContext = saved.context
    globalThis.fetch = saved.fetch
  }
})

test('signed Android packs are independent, with no silent upload or clone fallback on a missing dependency', async () => {
  const flags = offline.replaceAll("import.meta.env?.VITE_XIJIE_AUTH_MODE", "'preview'").replaceAll(/import\.meta\.env\?\.VITE_XIJIE_(?:OFFLINE_MODELS|SPLIT_MODELS|LOCAL_CHAT)/g, "'true'")
  const url = jsUrl(flags)
  const api = await import(url)
  const { requestVoiceTranscription } = await import(jsUrl((await compile('recordedVoiceInput'))
    .replace("'./mobile/offlineModels'", JSON.stringify(url))
    .replace("'./personVoiceRecorder'", JSON.stringify(jsUrl(await compile('personVoiceRecorder'))))
    .replace("'./voiceInput'", JSON.stringify(jsUrl(await compile('voiceInput'))))))
  const saved = { window: globalThis.window, fetch: globalThis.fetch }
  let packs = {}, calls = 0, uploads = 0
  try {
    globalThis.window = { Capacitor: { getPlatform: () => 'android', nativePromise: async (plugin, method) => {
      assert.deepEqual([plugin, method], ['LocalVoice', 'modelPacks'])
      calls++
      if (!packs) throw Error('unavailable')
      return packs
    } } }
    globalThis.fetch = () => { uploads++; throw Error('not authorized') }
    const state = () => [api.localTranscription, api.localReader, api.localClone, api.localChat]
    assert.deepEqual(state(), [false, false, false, false])
    await api.detectModelPacks()
    await assert.rejects(requestVoiceTranscription(new Blob(['hello']), new AbortController().signal), { code: 'RECOGNITION_UNAVAILABLE' })
    assert.equal(uploads, 0)
    assert.equal(calls, 1)
    packs = { voice: true, clone: true, chat: 'true' }
    await api.detectModelPacks()
    assert.deepEqual(state(), [true, false, false, false])
    packs = { tts: true, clone: true, chat: true, voice: true }
    await api.detectModelPacks()
    assert.deepEqual(state(), [true, true, true, true])
    packs = null
    await api.detectModelPacks()
    assert.deepEqual(state(), [false, false, false, false])
  } finally { Object.assign(globalThis, saved) }
})
