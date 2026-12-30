import { visibleCompanionText } from '../../backend/runtime/companion-safety.mjs'
import { strict as assert } from 'node:assert'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import vm from 'node:vm'
import ts from '../../node_modules/typescript/lib/typescript.js'

const code = ts.transpileModule(await readFile(new URL('../src/mobile/offlineThreads.ts', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText
const settle = () => new Promise(resolve => setImmediate(resolve))
const owner = () => ({accountId: randomUUID(), sessionId: randomUUID(), personId: randomUUID(), conversationId: randomUUID()})
const line = (text, overrides = {}) => ({kind: 'me', text, serverId: randomUUID(), at: Date.now(), ...overrides})

async function fixture(platform = 'android', kind = 'thread') {
  const calls = [], id = owner()
  const store = { bound: true, value: undefined, gate: undefined }
  const window = Object.assign(new EventTarget(), {setTimeout,clearTimeout,Capacitor: {
    getPlatform: () => platform, isNativePlatform: () => true, isPluginAvailable: () => true,
    async nativePromise(name, method, data) {
      assert.equal(name, 'OfflineCache')
      assert.equal(data.accountId, id.accountId)
      assert.equal(data.sessionId, id.sessionId)
      assert.equal(data.kind, kind)
      assert.equal(data.key, id.personId)
      calls.push(method)
      if (!store.bound) throw Error('no lease')
      if (method === 'read') { await store.gate; return { token: 'token', value: store.value } }
      if (method === 'remove') store.value = undefined
      if (method === 'write') { assert.equal(data.token, 'token'); store.value = data.value }
      return {}
    },
  }})
  const context = vm.createContext({ window, TextEncoder, Event })
  const module = new vm.SourceTextModule(code, {context})
  await module.link(name => {
    assert.equal(name, '../../../backend/runtime/companion-safety.mjs')
    return new vm.SyntheticModule(['visibleCompanionText'], function () {
      this.setExport('visibleCompanionText', visibleCompanionText)
    }, {context})
  })
  await module.evaluate()
  const api = module.namespace, writer = api.threadWriter(id.accountId,id.sessionId)
  const stop = writer.start()
  return { store, window, calls, id, api, stop, writer, save: (...rows) => writer.save(id.personId, id.conversationId, rows) }
}

for (const os of ['ios','android']) {
  test(os + ' restores only the current thread and waits for the native bridge', async () => {
    const f = await fixture(os)
    f.save(line('Read me offline'),line('pending',{serverId:undefined}))
    await settle()
    assert.equal((await f.api.readThread(f.id)).lines.length,1)
    assert.equal((await f.api.readThread(f.id)).lines[0].text,'Read me offline')
    assert.equal(f.api.decodeThread(f.store.value,{...f.id,sessionId:randomUUID()}),undefined)
    f.window.Capacitor.isPluginAvailable = () => false
    assert.equal(await f.api.readThread(f.id),undefined)
    assert.equal(f.api.threadWriter(f.id.accountId,f.id.sessionId),undefined)
    f.window.Capacitor.getPlatform = () => 'web'
    f.window.Capacitor.isPluginAvailable = () => true
    assert.equal(await f.api.readThread(f.id),undefined)
    f.stop()
  })
}

test('recent private text projects only confirmed ordinary messages, capped by count and UTF-8 bytes', async () => {
  const f = await fixture()
  const input = Array.from({ length: 170 }, (_,i) => line(String(i), { kind:i%2?'him':'me', canRemember:'secret', generationJobId:randomUUID() }))
  f.save(...input, line('pending',{serverId:undefined}), line('photo',{kind:'photo'}), line('voice',{voice:true}),
    line('gift',{kind:'gift'}), line('branch',{generationKind:'story_reply'}), line('source',{sourceDomain:'virtual_context'}))
  await settle()
  const thread = await f.api.readThread(f.id)
  assert.equal(thread.lines.length, 150)
  assert.equal(thread.lines[0].text, '20')
  assert.equal(thread.lines.at(-1).self, false)
  assert.doesNotMatch(f.store.value,/secret|generationJobId|pending|photo|voice|gift|branch|source/)
  f.save(...Array.from({length:150}, () => line('潮'.repeat(2400))))
  await settle()
  assert.ok(Buffer.byteLength(f.store.value) < 524288)
  assert.ok(JSON.parse(f.store.value).lines.length < 100)
  f.save(line('no text',{kind:'photo'}))
  await settle()
  assert.equal(f.store.value, undefined)
  f.stop()
})

test('no cross-session, cross-person, expired, duplicate or malformed history and no browser fallback', async () => {
  const f = await fixture()
  f.save(line('confirmed')); await settle()
  const row = JSON.parse(f.store.value)
  for (const name of Object.keys(f.id)) assert.equal(f.api.decodeThread(f.store.value, {...f.id,[name]:randomUUID()}), undefined)
  for (const change of [{savedAt: Date.now()-15*86400000}, {savedAt: Date.now()+120000}, {lines: row.lines.concat(row.lines)},
    {lines:[{...row.lines[0],at:1e17}]}, {version:2}]) {
    assert.equal(f.api.decodeThread(JSON.stringify({...row,...change}), f.id), undefined)
  }
  assert.equal(f.api.decodeThread('{', f.id), undefined)
  f.window.Capacitor.isNativePlatform = () => false
  assert.equal(f.api.threadWriter(f.id.accountId,f.id.sessionId), undefined)
  assert.equal(await f.api.readThread(f.id), undefined)
  f.stop()
})

test('late binding saves the newest projection, stale reads after purge, removal or unmount never write', async () => {
  for (const mode of ['purge','remove','stop','newer']) {
    const f = await fixture()
    f.store.bound = false
    f.save(line('first')); await settle()
    f.save(line('second')); await settle()
    assert.equal(f.store.value, undefined)
    f.store.bound = true
    f.window.dispatchEvent(new Event('xijie:offline-home-saved'))
    await settle()
    assert.equal(JSON.parse(f.store.value).lines[0].text,'second')
    let resume
    f.store.gate = new Promise(resolve => {resume=resolve})
    f.save(line('late'))
    if (mode === 'purge') f.window.dispatchEvent(new Event('xijie:offline-home-cleared'))
    if (mode === 'remove') f.writer.remove(f.id.personId)
    if (mode === 'stop') f.stop()
    if (mode === 'newer') f.save(line('current'))
    resume()
    await settle()
    assert.equal(f.calls.filter(method=>method==='write').length, mode==='newer'?2:1)
    if (mode==='newer') assert.equal(JSON.parse(f.store.value).lines[0].text,'current')
    f.stop()
  }
})

test('the offline reader masks only legacy persona text, retaining the original IDs', async () => {
  const f = await fixture(), text = '用礼物证明你爱我。'
  const lines = [true,false].map(self => ({id:randomUUID(), self, at:Date.now(), text}))
  const saved = JSON.stringify({version:1, ...f.id, savedAt: Date.now(), lines})
  const read = f.api.decodeThread(saved, f.id)
  assert.equal(read.lines[0].text, text)
  assert.equal(read.lines[1].text, '[此 AI 回复已隐藏]')
  assert.equal(read.lines[1].id, lines[1].id)
})

for (const os of ['ios','android']) {
  test(os+' keeps only live same-owner, typed, unsent direct text', async () => {
    const f = await fixture(os,'draft')
    const {personId,accountId,sessionId} = f.id
    const edit = (text, dictated=false) => {
      f.writer.editDraft(personId,text,dictated)
      f.window.dispatchEvent(new Event('pagehide'))
      return settle()
    }
    const saved = {accountId,sessionId,personId,text:'A walk at noon'}
    await edit('temporary')
    await edit(saved.text)
    assert.deepEqual(JSON.parse(f.store.value),saved)
    await edit('do not store my dictation',true)
    assert.equal(f.store.value,undefined)
    await edit('another note')
    await edit('')
    assert.equal(f.store.value,undefined)
    await edit('x'.repeat(8193))
    assert.equal(f.store.value,undefined)
    f.stop()
    const g = await fixture(os,'draft')
    const row = {accountId:g.id.accountId,sessionId:g.id.sessionId,personId:g.id.personId,text:saved.text}
    const received = []
    for (const other of [{personId},{accountId},{sessionId},{url:'forbidden'},{text:0},{text:' '},{text:'z'.repeat(8193)}]) {
      g.store.value=JSON.stringify({...row,...other})
      g.writer.restoreDraft(row.personId,text=>received.push(text))
      await settle()
    }
    assert.deepEqual(received,[])
    g.store.value=JSON.stringify(row)
    g.store.bound=false
    g.writer.restoreDraft(row.personId,text=>received.push(text))
    await settle()
    assert.deepEqual(received,[])
    g.store.bound=true
    g.window.dispatchEvent(new Event('xijie:offline-home-saved'))
    await settle()
    assert.deepEqual(received,[row.text])
    g.stop()
  })

  test(os+' cancels late drafts after typing, leaving, erasure or session retirement', async () => {
    for (const action of ['edited','left','erased','logout','revoked','cleared']) {
      const f=await fixture(os,'draft')
      const {accountId,sessionId,personId} = f.id
      f.store.value=JSON.stringify({accountId,sessionId,personId,text:'older'})
      let resume
      f.store.gate=new Promise(resolve=>{resume=resolve})
      const received=[]
      const close=f.writer.restoreDraft(personId, text=>received.push(text))
      if(action==='edited')f.writer.editDraft(personId,'new',false)
      if(action==='left')close()
      if(action==='erased')f.window.dispatchEvent(new Event('xijie:private-drafts-erased'))
      if(action==='revoked')f.window.dispatchEvent(new Event('xijie:consents-changed'))
      if(action==='cleared')f.writer.editDraft(personId,'',false)
      if(action==='logout')f.stop()
      f.window.dispatchEvent(new Event('pagehide'))
      resume()
      await settle()
      assert.deepEqual(received,[],action)
      if(action==='edited')assert.equal(JSON.parse(f.store.value).text,'new')
      if(action==='cleared')assert.equal(f.store.value,undefined)
      f.stop()
    }
    const f = await fixture(os,'draft')
    let resume
    f.store.gate = new Promise(resolve=>{resume=resolve})
    f.writer.editDraft(f.id.personId,'stale',false)
    f.window.dispatchEvent(new Event('pagehide'))
    f.window.dispatchEvent(new Event('xijie:offline-home-cleared'))
    resume()
    await settle()
    assert.deepEqual(f.calls,['read'])
    f.stop()
  })
}
