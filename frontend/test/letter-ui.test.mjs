import { needsCurrentSelfHarmSupport } from '../../backend/runtime/companion-safety.mjs'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import vm from 'node:vm'
import ts from '../../node_modules/typescript/lib/typescript.js'
const personSource=await readFile(new URL('../src/person.tsx',import.meta.url),'utf8')
const compile=source=>ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText
const ast=ts.createSourceFile('person.tsx',personSource,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX)
const fn=name=>{let value;function visit(node){if(ts.isFunctionDeclaration(node)&&node.name?.text===name)value=node.getText(ast).replace(/^export /,'');ts.forEachChild(node,visit)}visit(ast);assert(value);return value}
const defer=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}}
const settle=async()=>{for(let i=0;i<5;i++)await new Promise(r=>setImmediate(r))}
const element=(type,props,...children)=>({type,props:{...props,children:children.flat()}})
const all=node=>node&&typeof node==='object'?[node,...(node.props?.children??[]).flatMap(all)]:[]
const text=node=>typeof node==='string'?node:node&&typeof node==='object'?(node.props?.children??[]).map(text).join(''):''
const labels={'letter.to':'致 合成人物','letter.ph':'写下想说的话…','letter.reply':'请 TA 回信','letter.reply.ai':'AI 撰写','letter.when.morning':'明早送达','letter.when.now':'即刻','letter.seal':'封存','letter.kept':'已收进你们的信匣','common.close':'关闭'}
test('only the server reply can be reported and a restricted reply keeps its original letter',()=>{
 const seen=[],h=componentHarness('LetterCard',{useContentReports:()=>({open:(target,preview)=>seen.push({target,preview})})})
 const l={id:1,serverId:randomUUID(),text:'原信不应传给审核',date:'今天',wantReply:true,reply:'虚构回复',replyCreatedAt:1234}
 const render=value=>h.render({l:value,person:{name:'合成人物'}})
 const action=tree=>all(tree).find(n=>n.type==='button'&&text(n)==='举报回信')
 assert.equal(action(render(l)),undefined)
 const serverReplyId=randomUUID()
 action(render({...l,serverReplyId})).props.onClick({stopPropagation(){}})
 assert.equal(seen[0].target.subjectType,'message')
 assert.equal(seen[0].target.subjectId,serverReplyId)
 assert.equal(seen[0].preview.text,l.reply)
 assert.equal(seen[0].preview.at,l.replyCreatedAt)
 assert.ok(!JSON.stringify(seen).includes(l.text))
 const hidden=render({...l,reply:undefined,replyState:'blocked',replyFailure:{code:'CONTENT_RESTRICTED'}})
 assert.equal(action(hidden),undefined)
 assert.ok(text(hidden).includes(l.text)&&text(hidden).includes('已隐藏')&&!text(hidden).includes(l.reply))
 h.unmount()
})
function componentHarness(name,extra={}){
 let si=0,ri=0,ei=0,tid=0;const states=[],refs=[],effects=[],pending=[],timers=new Map();let haptics=0
 const hooks={useState(v){const i=si++;if(!(i in states))states[i]=typeof v==='function'?v():v;return [states[i],v=>states[i]=typeof v==='function'?v(states[i]):v]},useRef(v){const i=ri++;return refs[i]??(refs[i]={current:v})},useEffect(fn,deps){const i=ei++,old=effects[i];if(!old||deps.some((v,j)=>v!==old.deps[j]))pending.push(()=>{old?.cleanup?.();effects[i]={deps,cleanup:fn()}})},useContext:()=>false}
 const context=vm.createContext({...hooks,needsCurrentSelfHarmSupport,SafetySupport:'SafetySupport',React:{createElement:element},useContentReports:()=>undefined,useI18n:()=>({lang:'zh-CN',t:k=>labels[k]??k}),useStatusTone(){},NightCtx:{},letterDrafts:new Map(),useNativeBack(){},isZh:()=>true,letterMessage:()=> '封存结果尚未确认，信的内容已保留',letterView:value=>({id:1,text:value.body}),nid:()=>1,fmtDate:()=> '2026年11月13日',nextMorning:()=>1,isTomorrow:()=>false,fxPrefs:{calm:false},haptic(){haptics++},chime(){},I:{X:'X'},WorldScene:'WorldScene',Arrival:'Arrival',LetterGlyph:'LetterGlyph',Switch:'Switch',Toast:'Toast',Lens:'Lens',window:{setTimeout(fn,ms){timers.set(++tid,{fn,ms});return tid}},clearTimeout:id=>timers.delete(id),...extra})
 const component=vm.runInContext(compile(fn(name))+'\n'+name,context)
 return {render(props){si=ri=ei=0;const result=component(props);while(pending.length)pending.shift()();return result},timers,get haptics(){return haptics},unmount(){effects.forEach(e=>e.cleanup?.())}}
}

test('the original composer plays no success before server acceptance and never saves a local service letter',async()=>{
 const gate=defer();let pending=false,localWrites=0,closed=0
 const service={snapshot:{status:'ready'},draft:()=>({text:'专用合成原信',wantReply:false,when:'morning'}),pending:()=>pending?{}:undefined,saveDraft(){},send(){pending=true;return gate.promise}}
 const props={person:{name:'合成人物',world:'courtyard'},draftKey:'synthetic',serviceAccount:true,service,onSent(){localWrites++},onClose(){closed++}},h=componentHarness('LetterComposerView')
 let tree=h.render(props);all(tree).find(n=>n.props?.className?.includes('letter-seal')).props.onClick();tree=h.render(props)
 assert.equal(h.haptics,0);assert.equal(h.timers.size,0);assert.equal(all(tree).find(n=>n.type==='textarea').props.readOnly,true);assert.equal(all(tree).find(n=>n.props?.className?.includes('letter-seal')).props['aria-busy'],true)
 gate.resolve({body:'专用合成原信'});await settle();tree=h.render(props);assert.equal(h.haptics,1);assert.deepEqual([...h.timers.values()].map(x=>x.ms),[650,1500,2900]);assert.equal(localWrites,0)
 ;[...h.timers.values()].find(x=>x.ms===1500).fn();tree=h.render(props);assert(all(tree).some(n=>n.type==='Toast'&&n.props.text==='已收进你们的信匣'));assert.equal(localWrites,0);assert.equal(closed,0);h.unmount()
})

test('an unknown sealing result keeps the original draft and close action; an unmounted composer ignores late success',async()=>{
 for(const unmount of [false,true]){
  const gate=defer();let closed=0
  const service={draft:()=>({text:'保留完整原信',wantReply:true,when:'now'}),pending:()=>({}),saveDraft(){},send:()=>gate.promise}
  const props={person:{name:'合成人物',world:'courtyard'},draftKey:'synthetic',serviceAccount:true,service,onSent(){throw Error('local success forbidden')},onClose(){closed++}},h=componentHarness('LetterComposerView')
  let tree=h.render(props);all(tree).find(n=>n.props?.className?.includes('letter-seal')).props.onClick()
  if(unmount){h.unmount();gate.resolve({body:'保留完整原信'});await settle();assert.equal(h.timers.size,0);assert.equal(h.haptics,0)}
  else {gate.reject(new Error('unknown'));await settle();tree=h.render(props);assert.equal(all(tree).find(n=>n.type==='textarea').props.value,'保留完整原信');assert.equal(all(tree).find(n=>n.props?.className?.includes('letter-seal')).props.disabled,false);const close=all(tree).find(n=>n.type==='button'&&n.props['aria-label']==='关闭');assert.equal(close.props.disabled,false);close.props.onClick();assert.equal(closed,1);assert.equal(h.haptics,0);h.unmount()}
 }
})

test('reopening the composer follows one actual service submission, including late acceptance and definite or uncertain failures',async t=>{
 const source=await readFile(new URL('../src/serviceLetters.ts',import.meta.url),'utf8')
 const serviceCode=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText
 const submit=tree=>all(tree).find(n=>n.props?.className?.includes('letter-seal'))
 const field=tree=>all(tree).find(n=>n.type==='textarea')
 const success=tree=>all(tree).some(n=>n.type==='Toast'&&n.props.text==='已收进你们的信匣')
 for(const outcome of ['accepted','paused','lost','withdrawn','wrong-id'])await t.test(outcome,async()=>{
  const gate=defer(),storage=new Map(),posts=[],owner={accountId:randomUUID(),personId:randomUUID(),sessionId:randomUUID(),onUnauthorized(){}}
  const fetch=async(_url,init)=>{
   if(!init.method)return Response.json({data:[],meta:{nextCursor:null}})
   const body=JSON.parse(init.body)
   posts.push(body)
   if(posts.length===1){
    await gate.promise
    if(outcome==='lost')throw Error('Connection lost')
    if(outcome==='paused')return Response.json({error:{code:'MODEL_EXECUTION_UNAVAILABLE'}},{status:409})
    if(outcome==='withdrawn')return Response.json({error:{code:'LETTER_STORAGE_PERMISSION_REQUIRED'}},{status:403})
   }
   return Response.json({data:{id:randomUUID(),personId:owner.personId,...body,
    ...(outcome==='wrong-id'&&posts.length===1?{clientLetterId:randomUUID()}:{}),
    createdAt:'2026-12-01T10:00:00Z',version:1,unread:false}})
  }
  const {createLetterService}=vm.runInNewContext(serviceCode+'\nexports',{exports:{},require:()=>({}),fetch,
   Headers,AbortController,DOMException,TextEncoder,URLSearchParams,crypto:globalThis.crypto,setTimeout,clearTimeout,
   sessionStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)}})
  const service=createLetterService(owner,()=>{}),draft={text:'这一封只寄一次',wantReply:true,when:'now'}
  await service.refresh()
  service.saveDraft(draft)
  let closes=0
  const props={draftKey:'one',serviceAccount:true,service,person:{name:'合成人物'},onClose(){closes++},onSent(){assert.fail('No local delivery')}}
  const first=componentHarness('LetterComposerView')
  submit(first.render(props)).props.onClick()
  all(first.render(props)).find(n=>n.props?.['aria-label']==='关闭').props.onClick()
  first.unmount()
  const next=componentHarness('LetterComposerView')
  const pending=next.render(props)
  assert.equal(field(pending).props.readOnly,true)
  assert.equal(submit(pending).props.disabled,true)
  assert.equal(service.inFlight().key,posts[0].clientLetterId)
  gate.resolve()
  await settle()
  const current=next.render(props)
  assert.equal(posts.length,1)
  assert.equal(service.inFlight(),undefined)
  assert.equal(first.timers.size,0)
  assert.equal(success(current),outcome==='accepted')
  if(outcome==='accepted'){
   assert.equal(submit(current).props.disabled,true)
   submit(pending).props.onClick()
   submit(current).props.onClick()
   await settle()
   assert.equal(posts.length,1)
   assert.equal(service.draft().text,'')
   ;[...next.timers.values()].find(timer=>timer.ms===1400).fn()
   assert.equal(closes,2)
  }else if(outcome==='paused'){
   assert.equal(field(current).props.readOnly,false)
   assert.equal(field(current).props.value,draft.text)
   field(current).props.onChange({target:{value:'我改了主意'}})
   const radio=all(current).find(n=>n.type==='input'&&n.props.type==='radio'&&n.props.value==='save')
   assert.equal(radio.props.checked,false)
   radio.props.onChange()
   submit(next.render(props)).props.onClick()
   await settle()
   assert.equal(posts[1].body,'我改了主意')
   assert.equal(posts[1].replyMode,'none')
   assert.notEqual(posts[1].clientLetterId,posts[0].clientLetterId)
  }else{
   assert.equal(field(current).props.readOnly,true)
   assert.equal(service.pending().key,posts[0].clientLetterId)
   assert.equal(submit(current).props.disabled,false)
   submit(current).props.onClick()
   await settle()
   assert.deepEqual(posts,[posts[0],posts[0]])
  }
  next.unmount()
  service.dispose()
 })
})

test('a memory enters the verified letter draft only after selection and keeps existing text',()=>{
 const drafts=[]
 const service={draft:()=>({text:'已经写下的开头',wantReply:true,when:'morning'}),pending:()=>undefined,saveDraft:value=>drafts.push(value)}
 const h=componentHarness('LetterComposerView')
 const body='🌙'.repeat(600)+'最后一句'
 const ref={id:'19cf2d67-e418-4f62-8af3-08aba4e038e9',version:2}
 const props={person:{name:'合成人物',world:'courtyard'},draftKey:'synthetic',serviceAccount:true,service,memory:{title:'那年夏天',body,serverId:ref.id,serverVersion:ref.version},onSent(){throw Error('unexpected send')},onClose(){}}
 const addButton=tree=>all(tree).find(node=>node.type==='button'&&text(node).includes('带入开头 600 字'))
 let tree=h.render(props)
 assert.equal(all(tree).find(node=>node.type==='textarea').props.value,'已经写下的开头')
 assert.equal(drafts.length,0)
 addButton(tree).props.onClick()
 tree=h.render(props)
 assert.equal(drafts.length,1)
 assert.deepEqual([drafts[0].text,drafts[0].wantReply,drafts[0].when],['已经写下的开头\n\n'+'🌙'.repeat(600),true,'morning'])
 assert.equal(drafts[0].sourceMemory.id,ref.id)
 assert.equal(drafts[0].sourceMemory.version,ref.version)
 assert.equal(all(tree).find(node=>node.type==='button'&&text(node)==='已带入正文').props.disabled,true)
 all(tree).find(node=>node.type==='button'&&text(node)==='取消关联').props.onClick()
 assert.equal(drafts[1].sourceMemory,undefined)
 assert.equal(drafts[1].text,drafts[0].text)
 service.pending=()=>({})
 const other={...props,memory:{title:'另一页',body:'不同的原文'}}
 tree=h.render(other)
 assert.equal(all(tree).find(node=>node.type==='button'&&text(node)==='带入正文').props.disabled,true)
 assert.equal(drafts.length,2)
})

test('the original letter card renders actual failed/stopped/pending states and never treats the browser clock as a reply',()=>{
 const h=componentHarness('LetterCard'),base={id:1,serverId:randomUUID(),text:'原信',date:'日期',wantReply:true,replyAt:1}
 const failed=h.render({l:{...base,replyState:'failed'},person:{}});assert(text(failed).includes('回信暂未完成'));assert(!text(failed).includes('letter.pending'))
 const stopped=h.render({l:{...base,replyState:'blocked'},person:{}});assert(text(stopped).includes('本次回信已停止'))
 const queued=h.render({l:{...base,replyState:'queued'},person:{}});assert(text(queued).includes('正在等待回信'));assert(!text(queued).includes('真实回信'))
 const completed=h.render({l:{...base,replyState:'succeeded',reply:'真实回信'},person:{}});assert(text(completed).includes('真实回信'));assert(!text(completed).includes('正在等待回信'));h.unmount()
})

test('the scheduled letter updates at the deadline without inventing a reply',()=>{
 let now=Date.parse('2026-12-12T23:59:55Z')
 class Clock extends Date {static now(){return now}}
 const h=componentHarness('LetterCard',{Date:Clock,useI18n:()=>({lang:'zh-CN',t:(key,args)=>args?.when??key})})
 const l={id:1,serverId:randomUUID(),text:'渡船',date:'日期',wantReply:true,replyState:'queued',replyAt:now+5000,timeZone:'Asia/Shanghai'}
 const read=()=>text(h.render({l,person:{}}))
 assert.match(read(),/08:00/)
 const alarm=[...h.timers.values()].find(t=>t.ms>=5000&&t.ms<=5100)
 assert.ok(alarm)
 now+=5500
 alarm.fn()
 assert.match(read(),/正在等待回信/)
 l.replyState='running'
 assert.match(read(),/正在处理回信/)
 l.replyState='blocked'
 assert.match(read(),/已停止/)
 assert.match(read(),/渡船/)
 h.unmount()
})
