import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import vm from 'node:vm'
import ts from '../../node_modules/typescript/lib/typescript.js'
const source=ts.transpileModule(await readFile(new URL('../src/useThreadScroll.ts',import.meta.url),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText
async function harness(document,calm=true){
 let si=0,ri=0,ei=0,li=0,tid=0;const states=[],refs=[],effects=[],layouts=[],pending=[],layoutPending=[],timers=new Map(),listeners=new Map(),rows=[]
 const list={children:rows,clientHeight:400,scrollTop:0,scrollHeight:3000,querySelector(selector){return rows.find(row=>selector.includes('data-server-message-id')?selector.includes(row.serverId):selector.includes('"'+row.dataset.messageId+'"'))},querySelectorAll(){throw Error('Unexpected full history scan')},scrollTo({top}){this.scrollTop=top},addEventListener(n,f){listeners.set(n,f)},removeEventListener(n){listeners.delete(n)}}
 let observedResize
 class ResizeObserver {
  constructor(callback){this.callback=callback}
  observe(element){assert.equal(element,list);observedResize=this.callback}
  disconnect(){observedResize=undefined}
 }
 const context=vm.createContext({document,ResizeObserver,window:{innerHeight:640,setTimeout(fn,ms){timers.set(++tid,{fn,ms});return tid},clearTimeout(id){timers.delete(id)}}})
 const synthetic=values=>new vm.SyntheticModule(Object.keys(values),function(){for(const [k,v]of Object.entries(values))this.setExport(k,v)},{context})
 const effect=(storage,queue,index,fn,deps)=>{const old=storage[index];if(!old||deps.some((v,j)=>v!==old.deps[j]))queue.push(()=>{old?.cleanup?.();storage[index]={deps,cleanup:fn()}})}
 const imports={react:synthetic({useState(v){const i=si++;if(!(i in states))states[i]=v;return [states[i],v=>states[i]=typeof v==='function'?v(states[i]):v]},useRef(v){const i=ri++;return refs[i]??(refs[i]={current:v})},useEffect(fn,deps){effect(effects,pending,ei++,fn,deps)},useLayoutEffect(fn,deps){effect(layouts,layoutPending,li++,fn,deps)}}),'./ui':synthetic({fxPrefs:{calm}})}
 const module=new vm.SourceTextModule(source,{context});await module.link(n=>imports[n]);await module.evaluate()
 return {list,rows,timers,render(thread,focus,markRead,route){si=ri=ei=li=0;const result=module.namespace.useThreadScroll(thread,false,focus,markRead,route);result.scroller.current=list;while(layoutPending.length)layoutPending.shift()();while(pending.length)pending.shift()();return result},resized(){observedResize?.()},scroll(){listeners.get('scroll')?.()},interrupt(event){listeners.get(event)?.()},expire(){for(const [id,t]of [...timers]){timers.delete(id);t.fn()}},unmount(){layouts.forEach(e=>e.cleanup?.());effects.forEach(e=>e.cleanup?.());states.length=refs.length=layouts.length=effects.length=0}}
}

test('keyboard resize keeps a live thread at the bottom and preserves reading or search positions',async()=>{
 const h=await harness(),thread=[{id:1,kind:'him',serverId:'anchor',text:'fixture'}]
 h.rows.push({serverId:'anchor',dataset:{messageId:'1'},offsetTop:1200,offsetHeight:40})
 h.render(thread);h.list.scrollTop=2600;h.scroll()
 h.list.clientHeight=180;h.scroll();h.resized()
 assert.equal(h.list.scrollTop,h.list.scrollHeight)
 h.list.scrollTop=1100;h.scroll();h.list.clientHeight=400;h.resized()
 assert.equal(h.list.scrollTop,1100)
 h.render(thread,'anchor')
 const atAnchor=h.list.scrollTop
 h.list.clientHeight=200;h.resized();assert.equal(h.list.scrollTop,atAnchor)
 h.unmount()
 h.list.clientHeight=100;h.resized();assert.equal(h.list.scrollTop,atAnchor)
})

test('opening asynchronous history lands at the newest row before a user starts typing',async()=>{
 const h=await harness(undefined,false), scrolls=[]
 h.list.scrollTo=({top,behavior})=>{scrolls.push(behavior);h.list.scrollTop=top}
 const note={id:0,kind:'note',text:'notice'}
 const history=Array.from({length:40},(_,i)=>({id:i+1,kind:'him',text:'fixture'}))
 h.render([note]);h.render([note,...history])
 assert.equal(scrolls.at(-1),'auto')
 h.render([note,...history,{id:41,kind:'him',text:'new reply'}])
 assert.equal(scrolls.at(-1),'smooth')
 h.unmount()
})
test('a long mixed history measures only a logarithmic number of rows on scroll and preserves its photo anchor',async()=>{
 const h = await harness(), thread = []
 let measurements = 0, added = 0, top = 56
 for (let id=1; id<=4096; id++) {
   const photo = id%5 === 0, height = photo ? 217 : 44+id%90, start = top
   thread.push({id,kind:photo?'photo':'him'})
   h.rows.push({dataset:{messageId:String(id)},get offsetTop(){measurements++;return start+added},get offsetHeight(){measurements++;return height}})
   top += height + 12
 }
 h.rows.push({dataset:{},offsetTop:top,offsetHeight:64}) // optional encounter controls
 h.list.scrollHeight = top + 64
 h.render(thread)
 const photo = h.rows[3999]
 h.list.scrollTop = photo.offsetTop+20
 const before = h.list.scrollTop
 measurements = 0
 h.scroll()
 assert.ok(measurements < 32, String(measurements))
 added = 941
 h.rows.unshift({dataset:{messageId:'5000'},offsetTop:56,offsetHeight:929})
 h.render([{id:5000,kind:'him'},...thread])
 assert.equal(h.list.scrollTop,before+added)
 h.unmount()
})

test('returning from profile waits for the exact original across partial loads, remounts and changing local IDs',async()=>{
 const h=await harness(), route={key:{},owner:'a',person:1}
 const attach = (rows,target=route) => {
   h.rows.splice(0,h.rows.length,...rows)
   return h.render(rows.map(row=>({kind:'him',id:Number(row.dataset.messageId)})),undefined,undefined,target)
 }
 const row = (id,serverId,offsetTop) => ({
   serverId,dataset:{messageId:String(id),serverMessageId:serverId},offsetTop,offsetHeight:100,
 })
 const save = () => {
   attach([row(7,'original',441)])
   h.list.scrollTop=420
   h.scroll()
   h.unmount()
 }
 save()
 attach([row(7,'original',600)],{...route,key:{}})
 assert.equal(h.list.scrollTop,h.list.scrollHeight)
 h.unmount()
 attach([row(7,'different',410)])
 assert.equal(h.list.scrollTop,h.list.scrollHeight)
 h.unmount()
 attach([])
 const restored = attach([row(8,'original',600)])
 assert.equal(h.list.scrollTop,579)
 assert.equal(restored.following.current,false)
 attach([row(8,'original',800)])
 assert.equal(h.list.scrollTop,779)
 h.unmount()
 for(const target of [{...route,owner:'b'},{...route,person:2}]) {
   save()
   attach([row(8,'original',900)],target)
   assert.equal(h.list.scrollTop,h.list.scrollHeight)
   h.unmount()
 }
 for(const event of ['pointerdown','wheel','touchstart','keydown']) {
   save()
   attach([row(7,'different',410)])
   h.interrupt(event)
   h.list.scrollTop=392
   h.scroll()
   attach([row(7,'different',410),row(8,'original',800)])
   assert.equal(h.list.scrollTop,392,event)
   h.unmount()
 }
})

test('removing a reply does not treat the newly exposed outgoing tail as a fresh send',async()=>{
 const h=await harness()
 const mine={id:2,kind:'me'}
 h.rows.push({dataset:{messageId:'1'},offsetTop:480,offsetHeight:120})
 h.render([mine,{id:3,kind:'him'}])
 h.list.scrollTop=460;h.scroll()
 h.render([mine])
 assert.equal(h.list.scrollTop,460)
 h.unmount()
})
test('a slow UUID target centers only on DOM arrival and receives the full 2.2 second highlight once',async()=>{
 const h=await harness(),anchor='synthetic-uuid',empty=[];h.render(empty,anchor);h.render(empty,anchor);assert.equal(h.timers.size,0);assert.equal(h.list.scrollTop,0)
 const thread=[{id:1,kind:'him',serverId:anchor,text:'合成旧消息'}];h.rows.push({serverId:anchor,dataset:{messageId:'1'},offsetTop:1200,offsetHeight:60})
 h.render(thread,anchor);let state=h.render(thread,anchor);assert.equal(h.list.scrollTop,1030);assert.equal(state.highlighted,1);assert.equal([...h.timers.values()][0].ms,2200)
 h.expire();state=h.render(thread,anchor);assert.equal(state.highlighted,undefined);h.render([...thread],anchor);assert.equal(h.timers.size,0);h.unmount()
})
test('older/newer expansions and poll changes preserve the visible row; leaving anchor returns to recent',async()=>{
 const h=await harness(),anchor='synthetic-uuid',thread=[{id:1,kind:'him',serverId:anchor,text:'合成旧消息'}]
 h.rows.push({serverId:anchor,dataset:{messageId:'1'},offsetTop:1200,offsetHeight:60});h.render(thread,anchor);h.render(thread,anchor)
 h.list.scrollTop=1150;h.scroll();h.rows[0].offsetTop+=2000;h.list.scrollHeight+=2000;h.render([{id:2,kind:'me',text:'更早'},...thread],anchor);assert.equal(h.list.scrollTop,3150)
 h.render([...thread,{id:3,kind:'me',text:'更晚'}],anchor);assert.equal(h.list.scrollTop,3150)
 h.render([...thread,{id:4,kind:'me',text:'刚发送'}],undefined);assert.equal(h.list.scrollTop,h.list.scrollHeight);h.unmount()
})

test('read receipts only acknowledge visible replies in the focused, unobscured conversation', async () => {
 const doc = { visibilityState: 'hidden', hasFocus: () => true, elementFromPoint: () => null }
 const h = await harness(doc), seen = []
 const thread = [1,2,3].map(id => ({kind:'him',id,serverId:String(id),unreadReply:true,text:'fixture'}))
 h.list.getBoundingClientRect = () => ({top:0,bottom:500})
 for (const [index, message] of thread.entries()) {
  const top = [70,160,800][index]
  const row = {dataset:{messageId:message.serverId,serverMessageId:message.serverId},offsetTop:top,offsetHeight:50,
   getBoundingClientRect:()=>({top,bottom:top+50,left:10,width:120,height:50}),contains:el=>el===row}
  h.rows.push(row)
 }
 doc.elementFromPoint=(_x,y)=> y>150 ? {} : h.rows[0]
 h.render(thread,undefined,async ids=>{seen.push([...ids])})
 h.list.scrollTop = 0
 h.expire()
 assert.deepEqual(seen,[])
 doc.visibilityState='visible'
 h.rows[0].dataset.replyPacing='true'
 h.expire()
 assert.deepEqual(seen,[])
 delete h.rows[0].dataset.replyPacing
 h.expire()
 assert.deepEqual(seen,[['1']])
 h.unmount()
})
