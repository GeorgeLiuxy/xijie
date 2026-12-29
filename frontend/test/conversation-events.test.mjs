import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import vm from 'node:vm'
import ts from 'typescript'

const source = await readFile(new URL('../src/conversationEvents.ts', import.meta.url), 'utf8')
const network = new vm.Script(ts.transpileModule(await readFile(new URL('../src/mobile/connectivity.ts', import.meta.url), 'utf8'),
  {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText)
const script = new vm.Script(ts.transpileModule(source, {compilerOptions: {
  target:ts.ScriptTarget.ES2022, module:ts.ModuleKind.CommonJS,
}}).outputText)
const settle = () => new Promise(resolve => setImmediate(resolve))
const frame = type => 'data: ' + JSON.stringify({type}) + '\n\n'

// Exercise the real client against controllable HTTP chunks, a virtual clock
// and browser lifecycle events. No test uses the host's cookies or network.
function harness(visibilityState = 'visible') {
  const window = new EventTarget(), document = new EventTarget(), navigator = {onLine:true}
  document.visibilityState = visibilityState
  const requests = [], events = [], timers = new Map()
  let timer = 0, now = 0, denied = 0
  window.setTimeout = (fn, ms) => {
    const id = ++timer
    timers.set(id,{fn,due:now+ms})
    return id
  }
  window.clearTimeout = id => timers.delete(id)
  async function tick(ms) {
    const until = now+ms
    while (true) {
      const next = [...timers].filter(([,t]) => t.due<=until).sort((a,b)=>a[1].due-b[1].due)[0]
      if (!next) break
      timers.delete(next[0])
      now = next[1].due
      next[1].fn()
      await settle()
    }
    now = until
  }
  function fetch(url, options) {
    return new Promise((resolve,reject) => {
      const {signal} = options
      let writer
      const request = {
        url, options, signal,
        reply(status = 200, mime = 'text/event-stream; charset=utf-8', headers = {}) {
          const body = new ReadableStream({start(c) {writer=c}})
          resolve(new Response(body,{status,headers:{'Content-Type':mime,...headers}}))
        },
        send(value) { writer.enqueue(typeof value==='string' ? new TextEncoder().encode(value) : value) },
        end() { writer.close() },
        fail() { writer.error(new Error('connection reset')) },
      }
      signal.addEventListener('abort',() => {
        if (writer) writer.error(signal.reason)
        else reject(signal.reason)
      },{once:true})
      requests.push(request)
    })
  }
  const exports = {}, sessionId = randomUUID()
  const math = Object.create(Math)
  math.random = () => 0
  const connection = {}
  network.runInNewContext({exports:connection,window,document,navigator})
  script.runInNewContext({require(name){assert.equal(name,'./mobile/connectivity');return connection},exports,fetch,window,document,navigator,AbortController,TextDecoder,Math:math,Date:class extends Date { static now(){return now} }})
  const stream = exports.conversationEvents(sessionId)
  const unsubscribe = stream.listen(value => events.push(value))
  const stop = stream.start(() => { denied++ })
  return {window, document, navigator, sessionId, requests, events, tick, stream, unsubscribe, stop,
    denied:() => denied, visible(state) {
      document.visibilityState=state
      document.dispatchEvent(new Event('visibilitychange'))
    }}
}

test('same-session fetch decodes fragmented CRLF and multiple events, ignoring comments and ping', async () => {
  const app = harness(), req = app.requests[0]
  assert.equal(req.url,'/v1/conversations/changes')
  assert.equal(req.options.headers['X-Xijie-Expected-Session'],app.sessionId)
  assert.equal(req.options.headers.Accept,'text/event-stream')
  assert.equal(req.options.credentials,'same-origin')
  assert.equal(req.options.redirect,'error')
  assert.equal(req.options.cache,'no-store')
  assert.equal(app.stream.connected,false)
  req.reply()
  const bytes = new TextEncoder().encode(': 合成分块\r\ndata: {"type":"ready"}\r\n\r\n')
  for (const byte of bytes.subarray(0,-1)) req.send(Uint8Array.of(byte))
  await settle()
  assert.equal(app.stream.connected,false)
  req.send(bytes.subarray(-1))
  req.send(['messages','ping','jobs','reset','letters','calls'].map(frame).join(''))
  await settle()
  assert.equal(app.stream.connected,true)
  assert.deepEqual(app.events,['ready','messages','jobs','reset','letters','calls'])
  app.unsubscribe()
  req.send(frame('messages'))
  await settle()
  assert.equal(app.events.length,6)
  app.stop()
  assert.equal(req.signal.aborted,true)
  assert.equal(app.stream.connected,false)
})

test('background, offline, page hide and teardown release the active stream without duplicate resumes', async () => {
  const app = harness('hidden')
  assert.equal(app.requests.length,0)
  app.visible('visible')
  app.visible('visible')
  assert.equal(app.requests.length,1)
  app.requests[0].reply()
  app.requests[0].send(frame('ready'))
  await settle()
  app.visible('hidden')
  assert.equal(app.requests[0].signal.aborted,true)
  await app.tick(90000)
  assert.equal(app.requests.length,1)
  app.navigator.onLine=false
  app.visible('visible')
  assert.equal(app.requests.length,1)
  app.navigator.onLine=true
  app.window.dispatchEvent(new Event('online'))
  app.window.dispatchEvent(new Event('pageshow'))
  assert.equal(app.requests.length,2)
  app.requests[1].reply()
  app.requests[1].send(frame('ready'))
  // An unconsumed response from an obsolete connection must not set connected.
  app.window.dispatchEvent(new Event('pagehide'))
  await settle()
  assert.equal(app.stream.connected,false)
  app.window.dispatchEvent(new Event('pageshow'))
  app.requests[2].reply()
  app.requests[2].send(frame('ready'))
  await settle()
  app.navigator.onLine=false
  app.window.dispatchEvent(new Event('offline'))
  assert.equal(app.requests[2].signal.aborted,true)
  app.stop()
  app.navigator.onLine=true
  app.window.dispatchEvent(new Event('online'))
  app.visible('visible')
  await app.tick(100000)
  assert.equal(app.requests.length,3)
  assert.deepEqual(app.events,['ready','disconnected','ready','disconnected'])
})

test('a failed handshake backs off, ready resets the delay, EOF and a broken stream both reconnect', async () => {
  const app = harness()
  app.requests[0].reply(503,'application/json')
  await settle()
  await app.tick(1499)
  assert.equal(app.requests.length,1)
  await app.tick(1)
  app.requests[1].reply(502,'text/plain')
  await settle()
  await app.tick(2999)
  assert.equal(app.requests.length,2)
  await app.tick(1)
  for (const [i,method] of [[2,'end'],[3,'fail']]) {
    const req = app.requests[i]
    req.reply()
    req.send(frame('ready'))
    await settle()
    req[method]()
    await settle()
    assert.equal(app.stream.connected,false)
    await app.tick(1500)
    assert.equal(app.requests.length,i+2)
  }
  assert.deepEqual(app.events,['ready','disconnected','ready','disconnected'])
  app.stop()
})

test('silent handshake and missing heartbeats time out; a real ping extends the live deadline', async () => {
  const app = harness()
  await app.tick(12000)
  assert.equal(app.requests[0].signal.aborted,true)
  await app.tick(1500)
  const req = app.requests[1]
  req.reply()
  req.send(frame('ready'))
  await settle()
  await app.tick(49999)
  req.send(frame('ping'))
  await settle()
  await app.tick(49999)
  assert.equal(app.stream.connected,true)
  await app.tick(1)
  assert.equal(req.signal.aborted,true)
  assert.deepEqual(app.events,['ready','disconnected'])
  app.stop()
})

test('old routes and HTML fallbacks leave regular reads enabled without a reconnect loop', async () => {
  for (const status of [400,404,405,501,200]) {
    const app = harness()
    app.requests[0].reply(status,status===200?'text/html':'application/json')
    await settle()
    await app.tick(180000)
    assert.equal(app.requests.length,1)
    assert.equal(app.stream.connected,false)
    assert.equal(app.denied(),0)
    assert.deepEqual(app.events,[])
    app.stop()
  }
})

test('HTTP denial and in-stream revocation stop the old session even when the page resumes', async () => {
  for (const status of [401,403,200]) {
    const app = harness()
    app.requests[0].reply(status)
    if (status===200) app.requests[0].send(frame('ready')+frame('revoked')+frame('messages'))
    await settle()
    app.visible('hidden')
    app.visible('visible')
    await app.tick(90000)
    assert.equal(app.denied(),1)
    assert.equal(app.stream.connected,false)
    assert.equal(app.requests.length,1)
    assert.deepEqual(app.events,status===200?['ready']:[])
    app.stop()
  }
})

test('unknown, premature, malformed, and oversized frames cannot keep polling disabled', async () => {
  for (const packet of [frame('unknown'),'data: {broken\n\n','x'.repeat(2049),'x'.repeat(2049)+'\n\n']) {
    const app = harness()
    app.requests[0].reply()
    app.requests[0].send(frame('ready'))
    await settle()
    assert.equal(app.stream.connected,true)
    app.requests[0].send(packet)
    await settle()
    assert.deepEqual(app.events,['ready','disconnected'])
    assert.equal(app.stream.connected,false)
    app.stop()
  }
  const app = harness()
  app.requests[0].reply()
  app.requests[0].send(frame('messages')+frame('ready'))
  await settle()
  assert.equal(app.stream.connected,false)
  assert.deepEqual(app.events,[])
  app.stop()
})

test('a busy stream honors retry seconds and dates despite waking, hiding and reconnecting', async () => {
  for (const [status, header, delay] of [[503,'20',20000],[429,new Date(30000).toUTCString(),30000],[429,'invalid',2000]]) {
    const app=harness()
    app.requests[0].reply(status,'application/json',{'Retry-After':header})
    await settle()
    app.visible('hidden')
    app.visible('visible')
    app.window.dispatchEvent(new Event('online'))
    app.window.dispatchEvent(new Event('pageshow'))
    await app.tick(delay-1)
    assert.equal(app.requests.length,1)
    await app.tick(1)
    assert.equal(app.requests.length,2)
    app.stop()
    await app.tick(90000)
    assert.equal(app.requests.length,2)
  }
})
