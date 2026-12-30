import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {test} from 'node:test'
import vm from 'node:vm'
import ts from '../../node_modules/typescript/lib/typescript.js'
const source=await readFile(new URL('../src/commerce/serviceOrders.ts',import.meta.url),'utf8')
const code=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText
const envelope=(data,meta)=>new Response(JSON.stringify({data,...(meta?{meta}:{})}),{headers:{'Content-Type':'application/json'}})
const context=()=>({accountId:randomUUID(),sessionId:randomUUID(),onUnauthorized(){}})
const order=()=>({orderId:randomUUID(),productSnapshot:{id:'historical-item',version:1,name:'当时的商品名称',units:40,assetType:'postage',assetId:'postage',price:{amount:600,currency:'CNY'},channel:'server-channel'},pricingSource:'server_quote',price:{amount:600,currency:'CNY'},paidAmount:null,channel:'server-channel',status:'awaiting_payment',paymentState:'awaiting_payment',fulfillmentStatus:'not_eligible',refundStatus:'none',attemptSummary:null,refund:null,createdAt:'2026-11-15T00:00:00.000Z',updatedAt:'2026-11-15T00:00:00.000Z',version:1})
async function harness(fetch){const sandbox=vm.createContext({fetch,URLSearchParams,AbortController,DOMException,setTimeout,clearTimeout,localStorage:{getItem(){throw Error('Preview storage forbidden')}},sessionStorage:{getItem(){throw Error('Preview storage forbidden')}}});const module=new vm.SourceTextModule(code,{context:sandbox});await module.link(()=>{throw Error('Unexpected import')});await module.evaluate();return module.namespace}
const deferred=()=>{let resolve;return{promise:new Promise(r=>resolve=r),resolve:value=>resolve(value)}}
test('orders use only session-bound GETs, preserve server snapshots and page with the server cursor',async()=>{
 const first=order(),second=order(),calls=[],ctx=context(),api=await harness(async(path,init)=>{calls.push({path,init});return envelope([calls.length===1?first:second],{nextCursor:calls.length===1?first.orderId:null})}),client=api.createOrdersClient(ctx)
 const a=await client.list(),b=await client.list(a.meta.nextCursor)
 assert.equal(a.data[0].productSnapshot.name,first.productSnapshot.name);assert.equal(b.data[0].orderId,second.orderId);assert.equal(b.meta.nextCursor,null)
 assert.equal(calls[0].path,'/v1/orders?limit=20');assert.equal(calls[1].path,'/v1/orders?limit=20&cursor='+first.orderId)
 for(const {init}of calls){assert.equal(init.method,'GET');assert.equal(init.credentials,'same-origin');assert.equal(init.cache,'no-store');assert.equal(init.redirect,'error');assert.equal(init.headers['X-Xijie-Expected-Session'],ctx.sessionId);assert.equal(init.body,undefined)}
 assert.deepEqual(Object.keys(client).sort(),['activate','dispose','list','playCatalog','read'])
})
test('server empty orders are valid while malformed, repeated and foreign detail identities fail without preview fallback',async()=>{
 let value={data:[],meta:{nextCursor:null}},api=await harness(async()=>new Response(JSON.stringify(value))),client=api.createOrdersClient(context())
 assert.equal((await client.list()).data.length,0)
 const a=order()
 for(const bad of [{data:[a],meta:{}},{data:[a,a],meta:{nextCursor:null}},{data:[a],meta:{nextCursor:randomUUID()}},{data:[{...a,paidAmount:{amount:1,currency:'CNY'}}],meta:{nextCursor:null}}]){value=bad;await assert.rejects(client.list(),e=>e.code==='INVALID_RESPONSE')}
 value={data:[a],meta:{nextCursor:a.orderId}};await assert.rejects(client.list(a.orderId),e=>e.code==='INVALID_RESPONSE')
 value={data:a};await assert.rejects(client.read(randomUUID()),e=>e.code==='INVALID_RESPONSE')
 await assert.rejects(client.read('../orders'),e=>e.code==='INVALID_ARGUMENT')
})
test('dispose and account switch fence late success and late unauthorized responses even if fetch ignores abort',async()=>{
 const waiting=deferred(),ctx=context();let unauthorized=0;ctx.onUnauthorized=()=>unauthorized++
 const api=await harness(()=>waiting.promise),old=api.createOrdersClient(ctx),pending=old.list();old.dispose();old.activate()
 waiting.resolve(new Response(JSON.stringify({error:{code:'UNAUTHORIZED'}}),{status:401}));await assert.rejects(pending,e=>e.name==='AbortError');assert.equal(unauthorized,0)
 const success=deferred(),other=context(),calls=[],nextApi=await harness(async(path,init)=>{calls.push(init.headers['X-Xijie-Expected-Session']);return calls.length===1?success.promise:envelope([],{nextCursor:null})})
 const previous=nextApi.createOrdersClient(ctx),current=nextApi.createOrdersClient(other),late=previous.list();previous.dispose()
 assert.equal((await current.list()).data.length,0);success.resolve(envelope([order()],{nextCursor:null}));await assert.rejects(late,e=>e.name==='AbortError');assert.deepEqual(calls,[ctx.sessionId,other.sessionId])
})
test('cancel during response decoding and live authorization failures never return cached orders',async()=>{
 const body=deferred(),api=await harness(async()=>({ok:true,status:200,json:()=>body.promise})),client=api.createOrdersClient(context()),controller=new AbortController(),pending=client.list(undefined,controller.signal)
 await new Promise(r=>setImmediate(r));controller.abort();body.resolve({data:[order()],meta:{nextCursor:null}});await assert.rejects(pending,e=>e.name==='AbortError')
 let unauthorized=0;const errorApi=await harness(async()=>new Response(JSON.stringify({error:{code:'UNAUTHORIZED'}}),{status:401}))
 await assert.rejects(errorApi.createOrdersClient({...context(),onUnauthorized:()=>unauthorized++}).list(),e=>e.status===401);assert.equal(unauthorized,1)
})
test('paid and refund projections preserve actual server fields and reject fictional price or status combinations',async()=>{
 const value=order();Object.assign(value,{paidAmount:value.price,paymentState:'paid',status:'fulfilled',fulfillmentStatus:'fulfilled',refundStatus:'requested',refund:{refundId:randomUUID(),status:'review',failureCode:'REFUND_REQUIRES_REVIEW'}})
 const api=await harness(async()=>envelope(value)),result=await api.createOrdersClient(context()).read(value.orderId)
 assert.equal(result.refund.status,'review');assert.equal(result.productSnapshot.units,40);assert.equal(result.channel,'server-channel')
 value.status='refunded';assert.throws(()=>api.validateOrder(value),e=>e.code==='INVALID_RESPONSE');value.refund.status='refunded';value.refundStatus='refunded';assert.equal(api.validateOrder(value).status,'refunded')
 value.price={amount:999,currency:'CNY'};assert.throws(()=>api.validateOrder(value),e=>e.code==='INVALID_RESPONSE')
})
const element=(type,props,...children)=>({type,props:{...props,children:children.flat()}})
const nodes=node=>node&&typeof node==='object'?[node,...(node.props?.children??[]).flatMap(nodes)]:[]
const plain=node=>typeof node==='string'?node:node&&typeof node==='object'?(node.props?.children??[]).map(plain).join(' '):''
test('service entry never calls the preview component and remounts on account or session change',async()=>{
 const src=await readFile(new URL('../src/commerce/CheckoutPreview.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('checkout.tsx',src,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX)
 const fn=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='CheckoutPreview').getText(ast).replace('export ','')
 const forMode=mode=>vm.runInNewContext(ts.transpileModule(fn.replaceAll('import.meta.env?.VITE_XIJIE_AUTH_MODE',JSON.stringify(mode)),{compilerOptions:{target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.React}}).outputText+'\nCheckoutPreview',{React:{createElement:element},ServiceCheckout:'ServiceCheckout',PreviewCheckoutContent:'PreviewCheckoutContent'})
 const render=forMode('service')
 const ctx=context(),props={owner:'must-not-read-preview',initialView:'orders',onClose(){},onUnavailable(){},serviceContext:ctx},tree=render(props)
 assert.equal(tree.type,'ServiceCheckout');assert.equal(tree.props.initialView,'orders');assert.notEqual(render({...props,serviceContext:{...ctx,sessionId:randomUUID()}}).props.key,tree.props.key)
 assert.equal(render({...props,serviceContext:undefined}),null)
 assert.equal(forMode('preview')({...props,serviceContext:undefined}).type,'PreviewCheckoutContent')
})
test('original order list separates loading and failure from a real empty result, and offers no simulated payment actions',async()=>{
 const src=await readFile(new URL('../src/commerce/ServiceOrderHistory.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('orders.tsx',src,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX)
 const fn=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='ServiceOrderHistory').getText(ast).replace('export ','')
 const compiled=ts.transpileModule(fn,{compilerOptions:{target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.React}}).outputText
 let state=[],index=0;const scope={React:{createElement:element},useI18n:()=>({lang:'zh-CN'}),isZh:()=>true,useRef:v=>({current:v}),useMemo:fn=>fn(),useCallback:fn=>fn,useEffect(){},useLayoutEffect(){},useState:v=>[state[index++]??v,()=>{}],createOrdersClient:()=>({}),playOrderNote:(await harness()).playOrderNote,OrderServiceError:class extends Error{},ContextSheet:'ContextSheet',CaretRight:'CaretRight',Check:'Check',Clock:'Clock',Receipt:'Receipt',WarningCircle:'WarningCircle',X:'X'}
 let availability='open'
 scope.usePurchaseEntry=()=>({status:availability})
 scope.orderProductName=(await harness()).orderProductName
 scope.usePlayBilling=()=>({client:null,state:{phase:'idle',busy:false}})
 scope.orderIndicator=value=>value.status
 scope.OrderStatusIcon='OrderStatusIcon'
 scope.RecordHelp='RecordHelp'
 scope.SupportHistory='SupportHistory'
 const render=vm.runInNewContext(compiled+'\nServiceOrderHistory',scope),props={context:context(),onClose(){},onUnavailable(){}}
 const tree=values=>{index=0;state=values;return render(props)}
 assert.match(plain(tree([[],null,false,null,null,true,false])),/正在查询/);assert.doesNotMatch(plain(tree([[],null,false,null,null,true,false])),/还没有订单/)
 assert.match(plain(tree([[],null,false,null,null,false,true])),/暂时无法查看/);assert.doesNotMatch(plain(tree([[],null,false,null,null,false,true])),/还没有订单/)
 const empty=tree([[],null,true,null,null,false,false]);assert.match(plain(empty),/还没有订单/);assert.equal(nodes(empty).find(n=>n.type==='button'&&plain(n)==='购买').props.onClick()??null,null)
 availability='closed'
 const closed=tree([[],null,true,null,null,false,false])
 assert.match(plain(closed),/购买暂未开放/);assert.doesNotMatch(plain(closed),/创建订单后/)
 assert.equal(nodes(closed).some(n=>n.type==='button'&&plain(n)==='购买'),false)
 const a=order(),detail=tree([[a],null,true,a.orderId,a,false,false]);assert.match(plain(detail),/当时的商品名称/);assert.match(plain(detail),/收银台支付/);assert.doesNotMatch(plain(detail),/server-channel/);assert.doesNotMatch(plain(detail),/模拟付款|演示邮资|App Store|微信支付/)
 const other = order()
 other.productSnapshot.units = 73
 const history = tree([[a, other], null, true, null, null, false, false])
 const rows = nodes(history).filter(node => node.type === 'button' && plain(node).includes(a.productSnapshot.name))
 assert.equal(rows.length, 2)
 assert.match(plain(rows[0]), /40 邮资/)
 assert.match(plain(rows[1]), /73 邮资/)
 assert.equal(nodes(detail).filter(n=>n.type==='button'&&plain(n)==='查询订单进度').length,1)
 Object.assign(a,{status:'fulfilled',paymentState:'paid',paidAmount:a.price});const paid=plain(tree([[a],null,true,a.orderId,a,false,false]));assert.match(paid,/付款已确认/);assert.doesNotMatch(paid,/邮资已到账|邮资已发放/)
 scope.isZh=()=>false
 scope.useI18n=()=>({lang:'en'})
 a.channel='google-play'
 Object.assign(a.productSnapshot,{id:'postage-40',channel:a.channel,name:'40 邮资'})
 for (const id of [null,a.orderId]) {
  const english=plain(tree([[a],null,true,id,a,false,false]))
  assert.match(english,/40 postage units/)
  assert.doesNotMatch(english,/邮资/)
 }
})

test('Play catalogue is read-only and carries the verified session, independent of hosted products',async()=>{
  const ctx=context(), calls=[], product={id:'postage-40',productId:'postage_40',version:1,units:40,purchasable:false}
  const api=await harness(async(path,init)=>{calls.push({path,init});return envelope([product])})
  const client=api.createOrdersClient(ctx)
  const data=await client.playCatalog(new AbortController().signal)
  assert.equal(data[0].productId,product.productId)
  assert.equal(calls.length,1)
  const {path,init}=calls[0]
  assert.equal(path,'/v1/play/products')
  assert.equal(init.method,'GET');assert.equal(init.body,undefined)
  assert.equal(init.headers['X-Xijie-Expected-Session'],ctx.sessionId)
  assert.equal(init.redirect,'error');assert.equal(init.cache,'no-store')
})


test('Play order notices distinguish review, partial reversal and final refund and stay off other channels',async()=>{
 const api=await harness(),v=order(),cn=zh=>zh
 v.playStatus='refunded'
 assert.throws(()=>api.validateOrder(v),e=>e.code==='INVALID_RESPONSE')
 v.channel=v.productSnapshot.channel='google-play'
 v.status=v.fulfillmentStatus='fulfilled';v.paymentState='paid';v.paidAmount=v.price
 for (const [status,label] of Object.entries({review:'订单核对中',partial:'Google Play 已部分退款',refunded:'退款已确认',confirming:'邮资已到账，商店确认中'})) {
  v.playStatus=status
  assert.equal(api.playOrderNote(api.validateOrder(v),cn),label)
 }
 v.playStatus='unknown'
 assert.throws(()=>api.validateOrder(v),e=>e.code==='INVALID_RESPONSE')
})

test('Play item names are localized for display without changing historical snapshots', async () => {
 const api=await harness(),v=order()
 Object.assign(v.productSnapshot,{id:'postage-40',name:'40 邮资'})
 assert.equal(api.orderProductName(v,false),'40 邮资')
 v.channel=v.productSnapshot.channel='google-play'
 assert.equal(api.orderProductName(v,false),'40 postage units')
 assert.equal(api.orderProductName(v,true),'40 邮资')
 assert.equal(v.productSnapshot.name,'40 邮资')
 v.productSnapshot.name='历史名称'
 assert.equal(api.orderProductName(v,false),'历史名称')
})

test('invalid refund and Play status combinations cannot present an unpaid order as credited or refunded',async()=>{
 const api=await harness(),v=order()
 for(const status of ['reserved','pending','review','refunded','failed']) {
   const ref={status,refundId:randomUUID(),failureCode:null}
   const refundStatus=['reserved','review'].includes(status)?'requested':status
   assert.throws(()=>api.validateOrder({...v,refund:ref,refundStatus,status:status==='refunded'?'refunded':v.status}),{code:'INVALID_RESPONSE'})
 }
 v.channel=v.productSnapshot.channel='google-play'
 for(const playStatus of ['ready','confirming','refunded','partial'])assert.throws(()=>api.validateOrder({...v,playStatus}),{code:'INVALID_RESPONSE'})
})

test('malformed unauthorized messages still retire the live session without showing cached orders',async()=>{
 let unauthorized=0
 const api=await harness(async()=>new Response('invalid',{status:401}))
 await assert.rejects(api.createOrdersClient({...context(),onUnauthorized:()=>unauthorized++}).list(),{status:401})
 assert.equal(unauthorized,1)
})

test('untrusted retry headers cannot impose arbitrary wait periods or appear in payment copy',async()=>{
 const api=await harness()
 for(const header of ['0','3600000','-1','0.5','not-a-delay']) {
   const e=api.OrderServiceError.fromResponse(new Response(null,{status:429,headers:{'Retry-After':header}}),'CHECKOUT_LIMITED')
   assert.equal(e.retryAt,undefined)
   assert(!api.checkoutPause(true,e.retryAt).includes(header))
 }
 assert.match(api.checkoutPause(true,Date.now()+90000),/2 分钟/)
 assert.match(api.checkoutPause(false,Date.now()+90000),/2 minutes/)
})

test('Apple orders stay readable on either phone and never expose hosted card or Google payment actions', async()=>{
  const api=await harness()
  const money={amount:299,currency:'SGD'}
  const v=order()
  Object.assign(v,{channel:'app-store',paymentState:'paid',fulfillmentStatus:'fulfilled',price:money,paidAmount:money,
    status:'fulfilled',appStoreStatus:'ready',attemptSummary:{attemptId:randomUUID(),status:'succeeded'}})
  Object.assign(v.productSnapshot,{id:'postage-40',name:'40 邮资',price:money,channel:'app-store'})
  assert.equal(api.orderProductName(api.validateOrder(v),false),'40 postage units')
  for(const [status,text] of [['review','Order under review'],['refunded','Refund confirmed']]){
    v.appStoreStatus=status
    assert.equal(api.playOrderNote(api.validateOrder(v),(_,en)=>en),text)
  }
  for(const fields of [{appStoreStatus:undefined},{appStoreStatus:'used'},{playStatus:'ready'},
    {attemptSummary:{...v.attemptSummary,launch:{type:'redirect',url:'https://test.invalid'}}},
    {productSnapshot:{...v.productSnapshot,units:41}}])assert.throws(()=>api.validateOrder({...v,...fields}))
})
