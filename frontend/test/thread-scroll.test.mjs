import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import vm from 'node:vm'
import ts from '../../node_modules/typescript/lib/typescript.js'
const source=ts.transpileModule(await readFile(new URL('../src/useThreadScroll.ts',import.meta.url),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText
async function harness(document,calm=true){
 let si=0,ri=0,ei=0,li=0,tid=0;const states=[],refs=[],effects=[],layouts=[],pending=[],layoutPending=[],timers=new Map(),listeners=new Map(),rows=[]
 const list={clientHeight:400,scrollTop:0,scrollHeight:3000,querySelector(selector){return rows.find(row=>selector.includes('data-server-message-id')?selector.includes(row.serverId):selector.includes('"'+row.dataset.messageId+'"'))},querySelectorAll(){return rows},scrollTo({top}){this.scrollTop=top},addEventListener(n,f){listeners.set(n,f)},removeEventListener(n){listeners.delete(n)}}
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
 return {list,rows,timers,render(thread,focus,markRead){si=ri=ei=li=0;const result=module.namespace.useThreadScroll(thread,false,focus,markRead);result.scroller.current=list;while(layoutPending.length)layoutPending.shift()();while(pending.length)pending.shift()();return result},resized(){observedResize?.()},scroll(){listeners.get('scroll')?.()},expire(){for(const [id,t]of [...timers]){timers.delete(id);t.fn()}},unmount(){effects.forEach(e=>e.cleanup?.())}}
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
