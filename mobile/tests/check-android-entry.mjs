// Evaluate the same read-only entry checks as the iOS Simulator test in
// the WebView of the disposable debug AVD. No connection to a desktop tab.
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

const [debugPort, webPort, mode] = process.argv.slice(2)
const stages = {
  entry: ['checkPairedEntry', 'Google + Apple'],
  returning: ['checkPairedSession', 'Call preview'],
  finish: ['finishPairedSession', 'Chat + Moments + Privacy + Wallet'],
}
assert.ok(Object.hasOwn(stages, mode))
const [method, expected] = stages[mode]
for (const p of [debugPort, webPort]) assert.match(p, /^[1-9]\d{1,4}$/)
const page = 'http://127.0.0.1:' + webPort + '/'
const host = '127.0.0.1:' + debugPort
let target
for (let n=0; n<80 && !target; n++) {
  try {
    const response = await fetch('http://'+host+'/json/list', {redirect:'error',signal:AbortSignal.timeout(1000)})
    target = (await response.json()).find(t => t.type === 'page' && t.url === page)
  } catch { /* WebView process still starting. */ }
  if (!target) await delay(250)
}
assert.ok(target, 'Local app WebView is unavailable')
assert.ok(target.webSocketDebuggerUrl.startsWith('ws://'+host+'/devtools/page/'))
const ws = new WebSocket(target.webSocketDebuggerUrl)
let sequence = 0
// A new WebView target can be listed under the final URL while its current
// document is still about:blank. Poll a read-only predicate across navigation.
// Never repeat an interaction or inject a harness into the wrong page.
async function evaluate(expression, timeout) {
  const id = ++sequence
  let timer
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(Error('Timed out waiting for the app WebView')), timeout + 1000)
      ws.onerror = () => reject(Error('Lost debug WebView'))
      ws.onclose = () => reject(Error('App closed while checking the WebView'))
      ws.onmessage = event => {
        const reply = JSON.parse(event.data)
        if (reply.id !== id) return
        const details = reply.result?.exceptionDetails
        if (reply.error || details) {
          reject(Error(reply.error?.message || details?.exception?.description || 'Entry failed'))
        } else resolve(reply.result.result.value)
      }
      ws.send(JSON.stringify({id, method:'Runtime.evaluate',
        params:{expression, awaitPromise:true, returnByValue:true, timeout}}))
    })
  } finally {
    clearTimeout(timer)
  }
}
try {
  await new Promise((resolve, reject) => {
    ws.onopen = resolve
    ws.onerror = () => reject(Error('WebView did not accept a local connection'))
  })
  const ready = 'location.href===' + JSON.stringify(page) + ' && typeof window.' + method + '==="function"'
  const deadline = Date.now() + 20000
  for (;;) {
    try {
      if (await evaluate(ready, 3000)) break
    } catch (error) {
      if (!/context was destroyed|cannot find context/i.test(error.message)) throw error
    }
    if (Date.now() >= deadline) throw Error('App did not reach the expected local test page')
    await delay(160)
  }
  const [checked, frame] = await evaluate('(async()=>{if(!(' + ready + '))throw Error("Unexpected navigation");' +
    'const value=await window.' + method + '();return [value,window.pairedCallFrame??null]})()', 90000)
  assert.equal(checked, expected)
  if (mode === 'returning') {
    assert.ok(frame?.length === 3 && frame.every(x => Number.isFinite(x) && x > 0 && x < 1))
    console.log('Connect bounds', JSON.stringify(frame))
  }
  console.log('Android WebView passed', checked)
} finally {
  ws.close()
}
