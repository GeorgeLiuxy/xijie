import {loadConnectivity} from './load-connectivity.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import vm from 'node:vm'
import ts from '../../node_modules/typescript/lib/typescript.js'
const code=ts.transpileModule(await readFile(new URL('../src/auth/AiTextPermission.tsx',import.meta.url),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText
const settle=async()=>{for(let i=0;i<7;i++)await new Promise(r=>setImmediate(r))}
const element=(type,props,...children)=>({type,props:{...props,children:children.flat()}})
const all=node=>node&&typeof node==='object'?[node,...(node.props?.children??[]).flatMap(all)]:[]
const text=node=>typeof node==='string'?node:node&&typeof node==='object'?(node.props?.children??[]).map(text).join(''):''
async function harness(purpose,authorityName,componentName,chatOnly=false,failures=[],documentReplies=[]){
 const timers=new Map();let timerId=0
 let si=0,ri=0,ei=0,version=chatOnly?1:0,allowed=false;const states=[],refs=[],effects=[],pending=[],storage=new Map(),posts=[],listeners=new Map(),sessionId=randomUUID()
 const policy={id:randomUUID(),kind:purpose,version:1},privacy={id:randomUUID(),kind:'privacy_notice',version:1}
 const add=(n,f)=>{const group=listeners.get(n)??new Set();group.add(f);listeners.set(n,group)},remove=(n,f)=>listeners.get(n)?.delete(f)
 const fetcher=async(path,init)=>{
  assert.equal(init.headers.get('X-Xijie-Expected-Session'),sessionId)
  if(init.method==='POST'){const body=JSON.parse(init.body);posts.push(body);version++;chatOnly=false;allowed=body.decision==='grant';return new Response(JSON.stringify({data:{id:randomUUID(),purpose,decision:body.decision,authorizationVersion:version}}))}
  if(path.startsWith('/v1/policies/current') && failures.length) return new Response(null,{status:failures.shift()})
  if(path.startsWith('/v1/policies/current'))return new Response(JSON.stringify({data:[privacy,policy].map(p=>({...p,documentUrl:'/v1/policies/'+p.id+'/1?locale=zh-CN'}))}))
  if(path.startsWith('/v1/accounts/me/consents'))return new Response(JSON.stringify({data:[],meta:{currentAuthorizationVersions:{privacy_notice:1,ai_text_processing:0,private_story_storage:0,[purpose]:version},currentDecisions:{privacy_notice:'acknowledge',...(version?{[purpose]:allowed||chatOnly?'grant':'revoke'}:{})},[authorityName]:{allowed,authorizationVersion:version},...(purpose==='ai_text_processing'?{directTextProcessing:{allowed:allowed||chatOnly,authorizationVersion:version}}:{})}}))
  return documentReplies.shift() ?? new Response('当前独立政策正文')
 }
 const context=vm.createContext({React:{createElement:element},fetch:fetcher,Headers,AbortSignal,AbortController,DOMException,crypto:globalThis.crypto,Event,sessionStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},window:{setInterval:()=>1,clearInterval(){},setTimeout:(run,delay)=>{timers.set(++timerId,{run,delay});return timerId},clearTimeout:id=>timers.delete(id),addEventListener:add,removeEventListener:remove,dispatchEvent(event){for(const f of listeners.get(event.type)??[])f()}},document:{visibilityState:'visible',addEventListener:add,removeEventListener:remove}})
 const synthetic=values=>new vm.SyntheticModule(Object.keys(values),function(){for(const [k,v]of Object.entries(values))this.setExport(k,v)},{context})
 const imports={react:synthetic({useState(v){const i=si++;if(!(i in states))states[i]=typeof v==='function'?v():v;return [states[i],v=>states[i]=typeof v==='function'?v(states[i]):v]},useRef(v){const i=ri++;return refs[i]??(refs[i]={current:v})},useEffect(fn,deps){const i=ei++,old=effects[i];if(!old||deps.some((v,j)=>v!==old.deps[j]))pending.push(()=>{old?.cleanup?.();effects[i]={deps,cleanup:fn()}})}}),'../i18n':synthetic({useI18n:()=>({lang:'zh-CN'}),isZh:()=>true})}
 const purposes=new vm.SourceTextModule(ts.transpileModule(await readFile(new URL('../src/auth/consentPurposes.ts',import.meta.url),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText,{context});await purposes.link(()=>assert.fail('Unexpected purpose import'));await purposes.evaluate()
 imports['../mobile/connectivity']=await loadConnectivity(context)
 const module=new vm.SourceTextModule(code,{context});await module.link(n=>n==='./consentPurposes'?purposes:imports[n]);await module.evaluate()
 return {posts,timers,render(){si=ri=ei=0;const group=module.namespace[componentName]({sessionId,onUnauthorized(){throw Error('unexpected auth')}}),wrapper=componentName==='AiTextPermission'?group.props.children[0]:group,tree=wrapper.type(wrapper.props);while(pending.length)pending.shift()();return tree},unmount(){effects.forEach(e=>e.cleanup?.())}}
}
test('speech choice recovers from a 503 without Retry-After, never replaying consent or enabling playback',async()=>{
 for(const status of [503,429,403]){
  const h=await harness('private_chat_reply_speech','chatReplySpeech','ChatReplySpeechPermission',false,[status])
  h.render();await settle()
  const error=text(h.render())
  assert.match(error,/暂时无法核实/)
  assert.doesNotMatch(error,/未开启|已允许|已撤回/)
  assert.equal(h.timers.size,status===403?0:1)
  if(status!==403){
   const [{run,delay}]=h.timers.values()
   assert.ok(delay >= (status===429?4900:1000))
   if(status===503){run();await settle();assert.match(text(h.render()),/未开启/)}
  }
  assert.deepEqual(h.posts,[])
  h.unmount()
  assert.equal(h.timers.size,0)
 }
})
test('settings shows a private-chat grant and lets its owner withdraw it without enabling wider processing',async()=>{
 for(const [button,decision] of [['撤回人物文字私聊授权','revoke'],['扩大到文字与记忆处理','grant']]){
  const h=await harness('ai_text_processing','aiTextProcessing','AiTextPermission',true)
  h.render();await settle();const tree=h.render()
  assert.match(text(tree),/当前仅允许人物文字私聊/);assert.equal(h.posts.length,0)
  if(decision==='grant'){
    const radios=all(tree).filter(n=>n.type==='input'&&n.props.type==='radio')
    assert.equal(radios.length,2);assert.equal(radios[0].props.checked,true)
    radios[1].props.onChange()
    assert.equal(h.posts.length,0)
  }
  const click=label=>all(h.render()).find(node=>node.type==='button'&&text(node)===label).props.onClick()
  click(button)
  if(decision==='revoke'){
    assert.equal(h.posts.length,0);click('保留当前选择');assert.equal(h.posts.length,0)
    click(button);click('确认撤回')
  }
  await settle();assert.equal(h.posts.length,1)
  assert.equal(h.posts[0].purpose,'ai_text_processing');assert.equal(h.posts[0].decision,decision);assert.equal(h.posts[0].expectedAuthorizationVersion,1)
  assert.doesNotMatch(text(h.render()),/当前仅允许人物文字私聊/);h.unmount()
 }
})
test('letter storage, letter replies and gathering replies use separate original privacy regions and independent grants',async()=>{
 for(const [purpose,authority,component,region,grant,revoke]of [
  ['private_letter_storage','letterStorage','LetterStoragePermission','书信保存授权','允许保存书信','撤回书信保存授权'],
  ['person_letter_replies','letterReplies','LetterRepliesPermission','AI书信回信授权','允许AI书信回信','撤回AI书信回信授权'],
  ['person_gather_replies','gatherReplies','GatherRepliesPermission','AI围坐回应授权','允许AI围坐回应','撤回AI围坐回应授权'],
  ['private_chat_photo_storage','chatPhotoStorage','ChatPhotoStoragePermission','聊天照片保存授权','允许保存聊天照片','撤回聊天照片保存授权'],
  ['person_chat_image_replies','chatImageReplies','ChatImageRepliesPermission','AI看图回应授权','允许AI看图回应','撤回AI看图回应授权'],
  ['person_world_actions','worldActionProcessing','WorldActionPermission','世界行动授权','允许世界行动','撤回世界行动授权'],
 ]){
  const h=await harness(purpose,authority,component);h.render();await settle();let tree=h.render();assert.equal(tree.props['aria-label'],region);assert(text(tree).includes('当前独立政策正文'));assert(text(tree).includes(purpose==='private_letter_storage'?'保存时选择':'未开启'))
  assert.equal(h.posts.length,0)
  const action=all(tree).find(n=>n.type==='button'&&text(n)===grant);assert(action);action.props.onClick();await settle();tree=h.render();assert.equal(h.posts.length,1);assert.equal(h.posts[0].purpose,purpose);assert.equal(h.posts[0].expectedAuthorizationVersion,0);assert(text(tree).includes('已允许'));assert(all(tree).some(n=>n.type==='button'&&text(n)===revoke))
  if(purpose==='person_world_actions'){
   assert(text(tree).includes('OpenAI'));assert(text(tree).includes('不会自动珍藏'));assert(text(tree).includes('再次同意不会自动重做已停止的操作'))
   all(tree).find(n=>n.type==='button'&&text(n)===revoke).props.onClick();assert.equal(h.posts.length,1)
   all(h.render()).find(n=>n.type==='button'&&text(n)==='确认撤回').props.onClick();await settle();assert.equal(h.posts.length,2);assert.equal(h.posts[1].purpose,purpose);assert.equal(h.posts[1].decision,'revoke');assert.equal(h.posts[1].expectedAuthorizationVersion,1);assert(text(h.render()).includes('已撤回'))
  }
  h.unmount()
 }
})

test('a settings sheet cannot act on a JSON envelope instead of policy text and can retry without writing', async () => {
  const invalid = Response.json({ data: [], meta: {} })
  const h = await harness('private_chat_reply_speech','chatReplySpeech','ChatReplySpeechPermission',false,[],[invalid])
  h.render()
  await settle()
  const unavailable = h.render()
  assert.match(text(unavailable), /暂时无法核实/)
  assert.doesNotMatch(text(unavailable), /data|开启朗读|当前独立政策正文/)
  const buttons = all(unavailable).filter(n => n.type === 'button')
  assert.deepEqual(buttons.map(text), ['重新读取'])
  buttons[0].props.onClick()
  await settle()
  const shown = text(h.render())
  assert.match(shown, /当前独立政策正文/)
  assert.doesNotMatch(shown, /暂时无法核实/)
  assert.deepEqual(h.posts, [])
  h.unmount()
})
