import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const source = await readFile(new URL('../src/mobile/callAudio.ts',import.meta.url),'utf8')
const code = ts.transpileModule(source,{ compilerOptions: { target:ts.ScriptTarget.ES2022, module:ts.ModuleKind.ESNext } }).outputText
const {callAudio} = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
globalThis.window = Object.assign(new EventTarget(), {setTimeout,clearTimeout})

for (const platform of ['ios','android']) {
  const bridge = request => ({
    getPlatform: () => platform, isNativePlatform: () => true, isPluginAvailable: name => name === 'CallAudio',
    nativePromise(name,method,data) { assert.equal(name,'CallAudio'); return request(method,data) },
  })
  test(platform+' reflects real devices, ignores stale callbacks and stops once when earphones disconnect',async()=>{
    const signal = new AbortController(), events = [], calls = []
    const route = callAudio(signal.signal,value=>events.push(value),()=>events.push('stop'),bridge(async(method,data)=>{
      calls.push([method,data])
      if(method==='begin')return {route:'receiver',switchable:true}
      if(method==='select')return {route:data.speaker?'speaker':'receiver',switchable:true}
    }))
    await route.start()
    const id=calls[0][1].id
    await route.speaker(true)
    function send(detail) { window.dispatchEvent(new CustomEvent('xijie:call-audio',{detail})) }
    send({id:crypto.randomUUID(),interrupted:true})
    send({id,route:'external',switchable:true})
    send({id,interrupted:true})
    send({id,route:'receiver',switchable:true})
    route.close()
    signal.abort()
    assert.deepEqual(events,[{route:'receiver',switchable:true},{route:'speaker',switchable:true},
      {route:'external',switchable:false},'stop'])
    assert.deepEqual(calls,[['begin',{id}],['select',{id,speaker:true}],['end',{id}]])
  })

  test(platform+' an interruption during setup cannot start another route or reopen the mic',async()=>{
    let resolve, ended = 0
    const stop=new AbortController()
    const route=callAudio(stop.signal,assert.fail,assert.fail,bridge(async method=>{
      if(method==='end'){ended++;return}
      assert.equal(method,'begin')
      return new Promise(r=>{resolve=r})
    }))
    const started=route.start()
    await route.speaker(false)
    stop.abort()
    resolve({route:'receiver',switchable:true})
    await started
    assert.equal(ended,1)
  })

  test(platform+' denied audio focus causes immediate, reversible call shutdown',async()=>{
    let stopped=0
    const changes=[]
    const route=callAudio(new AbortController().signal,assert.fail,()=>stopped++,bridge(async method=>{
      changes.push(method)
      if(method==='begin')throw Error('unavailable')
    }))
    await route.start()
    assert.equal(stopped,1)
    assert.deepEqual(changes,['begin','end'])
    assert.equal(callAudio(new AbortController().signal,assert.fail,assert.fail,
      {...bridge(assert.fail),isPluginAvailable:()=>false}),undefined)
  })
}
