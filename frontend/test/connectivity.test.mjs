import assert from 'node:assert/strict'
import {test} from 'node:test'
import vm from 'node:vm'
import {loadConnectivity} from './load-connectivity.mjs'

function deferred() {
  let resolve
  const ready=new Promise(ok=>resolve=ok)
  return {ready,resolve}
}
const settle=()=>new Promise(ok=>setImmediate(ok))
async function harness(online=true){
  const window=new EventTarget(),document=new EventTarget(),navigator={onLine:online}
  const timers=new Map()
  let now=100,seq=0
  document.visibilityState='visible'
  window.setTimeout=(fn,delay)=>{timers.set(++seq,{fn,at:now+delay});return seq}
  window.clearTimeout=id=>timers.delete(id)
  const math=Object.create(Math);math.random=()=>0
  const network=(await loadConnectivity(vm.createContext({window,document,navigator,AbortController,Event,Math:math,
    Date:class extends Date{static now(){return now}}}))).namespace
  async function tick(delay) {
    const until=now+delay
    for(let i=0;i<100;i++){
      const event=[...timers].sort((a,b)=>a[1].at-b[1].at)[0]
      if(!event||event[1].at>until){now=until;return}
      now=event[1].at;timers.delete(event[0]);event[1].fn();await settle()
    }
    assert.fail('unbounded timer loop')
  }
  function show(visible){
    document.visibilityState=visible?'visible':'hidden'
    document.dispatchEvent(new Event('visibilitychange'))
  }
  return {network,window,navigator,show,timers,tick}
}

test('route changes retire one in-flight GET, ignore late results, and never synthesize browser online',async()=>{
  const h=await harness(false),reads=[]
  const unwatch=h.network.watchNetworkHints()
  let wake=0,browser=0
  h.window.addEventListener(h.network.serviceReached,()=>wake++)
  h.window.addEventListener('online',()=>browser++)
  const poll=h.network.foregroundReads(async signal=>{
    const gate=deferred();reads.push({gate,signal})
    await gate.ready
    if(!signal.aborted) h.network.recordReachability()
    return 'done'
  },{offline:true})
  assert.equal(h.network.offlineHint(),true)
  for(let i=0;i<12;i++)h.window.dispatchEvent(new Event(h.network.routeChanged))
  assert.equal(reads.length,1)
  assert.equal(reads[0].signal.aborted,true)
  reads[0].gate.resolve()
  await h.tick(180)
  h.window.dispatchEvent(new Event('focus'))
  assert.equal(reads.length,2);assert.equal(wake,0)
  reads[1].gate.resolve()
  await settle()
  assert.equal(h.network.offlineHint(),false)
  assert.equal(h.navigator.onLine,false);assert.equal(wake,1);assert.equal(browser,0)
  poll.stop();unwatch()
  assert.equal(h.timers.size,0)
})
test('retries back off in the foreground, pause while hidden and stop on a permission refusal',async()=>{
  const h=await harness()
  let calls=0
  const poll=h.network.foregroundReads(async()=> ++calls<5 ? {} : 'stop')
  await settle();assert.equal(calls,1)
  await h.tick(999);assert.equal(calls,1)
  await h.tick(1);assert.equal(calls,2)
  await h.tick(1999);assert.equal(calls,2)
  await h.tick(1);assert.equal(calls,3)
  h.show(false);await h.tick(90000)
  assert.equal(calls,3);assert.equal(h.timers.size,0)
  h.show(true);await settle();assert.equal(calls,4)
  await h.tick(8000);assert.equal(calls,5)
  for(const event of ['focus','online','pageshow',h.network.routeChanged])h.window.dispatchEvent(new Event(event))
  await h.tick(100000);assert.equal(calls,5)
  poll.retry();await settle();assert.equal(calls,6)
  poll.stop()
})
test('Retry-After is a lower bound even during foreground and network churn, and 401/403 never back off',async()=>{
  const h=await harness()
  let calls=0
  for(const status of [401,403,404,409,412,501])assert.equal(h.network.transientRead(status),false)
  for(const status of [0,408,429,502,503,504])assert.equal(h.network.transientRead(status),true)
  const poll=h.network.foregroundReads(async()=>{
    calls++
    return {retryAt:h.network.readNotBefore(new Response('',{status:429,headers:{'Retry-After':'10'}}))}
  })
  await settle()
  h.show(false);h.show(true);poll.retry();h.window.dispatchEvent(new Event('online'))
  await h.tick(9999);assert.equal(calls,1)
  await h.tick(1);assert.equal(calls,2)
  poll.stop()
  await h.tick(90000);assert.equal(calls,2)
})
