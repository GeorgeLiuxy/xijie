import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID as id } from 'node:crypto'
import vm from 'node:vm'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const scripts=await Promise.all(['serviceOrders','serviceSupport'].map(async name=>{
  const source=await readFile(new URL('../src/commerce/'+name+'.ts',import.meta.url),'utf8')
  return ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText
}))
const envelope=data=>new Response(JSON.stringify({data}))
const context=()=>({accountId:id(),sessionId:id(),onUnauthorized:assert.fail})
const item=()=>({ticket:'ELY-123456789012',version:1,issue:'missing',status:'received',outcome:null,deliveryId:null,
  openedAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:01:00Z'})
async function load(fetch) {
  const sandbox=vm.createContext({fetch,AbortController,DOMException,setTimeout,clearTimeout,URLSearchParams})
  const [orders,support]=scripts.map(code=>new vm.SourceTextModule(code,{context:sandbox}))
  await support.link(specifier=>{assert.equal(specifier,'./serviceOrders');return orders})
  await support.evaluate()
  return support.namespace
}

test('support submits only a structured issue and session, and never retains unrequested operator fields',async()=>{
  const ctx=context(),order=id(),key=id(),deliveryId=id(),calls=[]
  const api=await load(async(path,init)=>{
    calls.push(path)
    assert.equal(init.headers['X-Xijie-Expected-Session'],ctx.sessionId)
    assert.equal(init.headers['Idempotency-Key'],key)
    assert.equal(init.credentials,'same-origin')
    assert.equal(init.redirect,'error')
    assert.equal(init.cache,'no-store')
    assert.equal(init.referrerPolicy,'no-referrer')
    assert.equal(init.method,'POST')
    assert.deepEqual(JSON.parse(init.body),{version:0,issue:'delivery',deliveryId})
    return envelope({reference:order,enabled:true,item:{...item(),issue:'delivery',deliveryId,staff:'unexpected'}})
  })
  const write={key,body:{issue:'delivery',version:0,deliveryId,extra:'ignore'}}
  const signal=new AbortController().signal
  for(const bad of [{...write,key:'../other'},{key,body:{issue:'delivery',version:0}},
    {key,body:{issue:'balance',version:1,deliveryId}},{key,body:{issue:'missing',version:-1}}])
    await assert.rejects(api.supportCase(ctx,'order',order,signal,bad),{code:'INVALID_RESPONSE'})
  const response=await api.supportCase(ctx,'order',order,signal,write)
  assert.equal(response.item.deliveryId,deliveryId)
  assert.equal(response.item.staff,undefined)
  assert.deepEqual(calls,['/v1/orders/'+order+'/support'])
})

test('support rejects crossed references, incoherent results, stale acknowledgments and broken history cursors',async()=>{
  const ctx=context(),signal=new AbortController().signal,reference=id()
  let result
  const api=await load(()=>envelope(result))
  const read=write=>api.supportCase(ctx,'purchase',reference,signal,write)
  const valid={reference,enabled:true,item:item()}
  const malformed={code:'INVALID_RESPONSE'}
  for(const change of [{status:'resolved'},{outcome:'credited'},{issue:'delivery'},{deliveryId:id()},
    {issue:'missing',status:'resolved',outcome:'delivered'},{status:'resolved',outcome:'no_refund'},
    {ticket:'FIN-142'},{version:0},{updatedAt:'2025-01-01T00:00:00Z'}]){
    result={...valid,item:{...valid.item,...change}}
    await assert.rejects(read(),malformed)
  }
  result={...valid,reference:id()}
  await assert.rejects(read(),malformed)
  result=valid
  await assert.rejects(read({key:id(),body:{version:1,issue:'missing'}}),malformed)
  const row={...item(),purchaseId:id(),orderId:null}
  const history={items:[row],enabled:false,next:null}
  for(const invalid of [{...history,items:[row,row]},{...history,next:id()},{...history,items:[{...row,orderId:'wrong'}]}]){
    result=invalid
    await assert.rejects(api.supportHistory(ctx,signal),malformed)
  }
  result=history
  assert.equal((await api.supportHistory(ctx,signal)).items[0].ticket,row.ticket)
})

test('closing or switching accounts prevents late support reads and stale authentication failures',async()=>{
  for(const status of [200,401]){
    let done
    const waiting=new Promise(resolve=>{done=resolve})
    const api=await load(()=>waiting)
    const controller=new AbortController()
    const read=api.supportHistory(context(),controller.signal)
    controller.abort()
    done(new Response(JSON.stringify({data:{items:[],enabled:false,next:null}}),{status}))
    await assert.rejects(read,{name:'AbortError'})
  }
  let revoked=0
  const api=await load(()=>new Response(null,{status:401}))
  await assert.rejects(api.supportHistory({...context(),onUnauthorized:()=>revoked++},new AbortController().signal),{status:401})
  assert.equal(revoked,1)
})
