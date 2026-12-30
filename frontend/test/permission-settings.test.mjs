import assert from 'node:assert/strict'
import {test} from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import {readFile} from 'node:fs/promises'
import {loadConnectivity} from './load-connectivity.mjs'

const settle=()=>new Promise(ok=>setImmediate(ok))
const nodes=n=>n&&typeof n==='object'?[n,...(n.props?.children??[]).flat(Infinity).flatMap(nodes)]:[]
const props=(tree,id)=>nodes(tree).find(n=>n.props?.['data-choice']===id)?.props
const code=async name=>ts.transpileModule(await readFile(new URL('../src/auth/'+name,import.meta.url),'utf8'),
  {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.React}}).outputText
const purposes={},source=await code('PermissionSettings.tsx')
vm.runInNewContext(await code('consentPurposes.ts'),{exports:purposes})
const options=purposes.permissionOptions
function snapshot(){
  const meta={currentAuthorizationVersions:{},currentDecisions:{}},policies=[]
  for(const {purpose,authority} of options) {
    meta[authority]={allowed:false,authorizationVersion:0}
    meta.currentAuthorizationVersions[purpose]=0
    policies.push({kind:purpose,version:1})
  }
  const set=(purpose,decision,allowed,extra={})=>{
    meta.currentAuthorizationVersions[purpose]=2
    meta.currentDecisions[purpose]=decision
    meta[options.find(row=>row.purpose===purpose).authority]={allowed,authorizationVersion:2,...extra}
  }
  set('private_story_storage','grant',false)
  set('private_person_photo_storage','revoke',false)
  set('ai_text_processing','grant',false)
  meta.directTextProcessing={allowed:true,authorizationVersion:2}
  set('person_letter_replies','grant',true)
  return {meta,policies,set}
}
async function harness(fetch) {
  const window=new EventTarget(),document=new EventTarget(),calls=[],state=[],effects=[],refs=[]
  Object.assign(window,{setTimeout,clearTimeout})
  const context=vm.createContext({AbortSignal,AbortController,window,document,Event,Response,fetch:(path,options)=>{
    calls.push({path,options})
    return fetch(path,options)
  }})
  let index=0,back
  const hooks={
    useRef(v){return refs[index++]??={current:v}},
    useState(v){const i=index++;if(!(i in state))state[i]=v;return [state[i],n=>{state[i]=n}]},
    useEffect(fn,deps){const i=index++,last=effects[i];if(!last||deps.some((d,j)=>last.deps[j]!==d)){
      last?.cleanup?.();effects[i]={deps,cleanup:fn()}
    }},
  }
  const deps={
    react:hooks,'../mobile/connectivity':(await loadConnectivity(context)).namespace,
    '../i18n':{useI18n:()=>({lang:'en'}),isZh:()=>false},
    '../mobile/back':{useNativeBack(fn,enabled){back=enabled?fn:undefined},useBrowserBackStep(){}},
    './AiTextPermission':{TextPermission:'detail'},'./consentPurposes':purposes,
    './PrivacyStatement':{documentTitles:Object.fromEntries(options.map(p=>[p.purpose,[p.purpose,p.purpose]]))},
  }
  const api={}
  Object.assign(context,{React:{createElement:(type,p,...children)=>({type,props:{...p,children}})},exports:api,require:id=>deps[id]})
  vm.runInContext(source,context)
  return {api,window,calls,back:()=>back?.(),render(){index=0;return api.PermissionSettings({sessionId:'current'})},
    dispose(){effects.forEach(e=>e.cleanup?.())}}
}
test('each documented purpose has an independent state, with no guessed speech or inherited AI access',async()=>{
  const {api}=await harness(),{meta,policies}=snapshot()
  assert.equal(options.length,19)
  const states=api.overview(meta,policies)
  assert.equal(states.private_story_storage,'review')
  assert.equal(states.ai_text_processing,'chat')
  assert.equal(states.private_person_photo_storage,'stopped')
  assert.equal(states.person_letter_replies,'on')
  assert.equal(states.private_chat_reply_speech,'off')
  assert.equal(states.private_letter_storage,'onSave')
  assert.equal(states.virtual_gift_storage,'onSave')
  meta.chatReplySpeech.authorizationVersion=10
  assert.equal(api.overview(meta,policies).private_chat_reply_speech,'unknown')
  delete meta.chatReplySpeech
  assert.equal(api.overview(meta,policies).private_chat_reply_speech,'unknown')
  assert.equal(api.overview(meta,policies.slice(0,-1)).private_chat_reply_speech,'unavailable')
  assert.equal(api.overview(meta,[...policies,policies[0]]).private_story_storage,'unknown')
  meta.directTextProcessing.authorizationVersion=1
  assert.equal(api.overview(meta,policies).ai_text_processing,'review')
})
test('review stays first, all 19 uses are reachable by feature, back and recovery never write',async t=>{
  const {meta,policies}=snapshot()
  let first=true
  const h=await harness(async path=>first?new Response(null,{status:503}):Response.json(path.includes('/consents')?{meta}:{data:policies}))
  t.after(h.dispose)
  h.render();await settle()
  assert.equal(props(h.render(),'private_story_storage'),undefined)
  first=false;h.window.dispatchEvent(new Event('online'));await settle()
  const view=h.render()
  assert.equal(nodes(view).find(n=>n.props?.['data-choice'])?.props['data-choice'],'private_story_storage')
  assert.equal(nodes(view).some(n=>n.type==='select'),false)
  props(view,'all').onClick()
  const all=h.render()
  for(const {purpose} of options) assert.equal(nodes(all).filter(n=>n.props?.['data-choice']===purpose).length,1,purpose)
  props(all,'private_chat_reply_speech').onClick()
  assert.equal(nodes(h.render()).find(n=>n.type==='detail').props.purpose,'private_chat_reply_speech')
  h.back()
  assert.ok(props(h.render(),'private_chat_reply_speech'))
  h.back()
  assert.ok(props(h.render(),'all'))
  delete meta.chatReplySpeech
  h.window.dispatchEvent(new Event('xijie:consents-changed'));await settle()
  assert.equal(props(h.render(),'private_chat_reply_speech').disabled,true)
  assert.equal(h.calls.length,6)
  for(const {options} of h.calls){
    assert.equal(options.method??'GET','GET')
    assert.equal(options.headers['X-Xijie-Expected-Session'],'current')
  }
})
test('a delayed permission summary cannot overwrite newer consent or restore withdrawn access',async t=>{
  const {meta,policies,set}=snapshot()
  let resolve,old=true
  const stale=new Promise(done=>resolve=done)
  const h=await harness(async path=>path.includes('/policies')?Response.json({data:policies}):old?stale:Response.json({meta}))
  t.after(h.dispose)
  h.render()
  const previous=Response.json({meta})
  old=false;set('private_story_storage','grant',true,{privateFeedAllowed:true})
  h.window.dispatchEvent(new Event('xijie:consents-changed'));await settle()
  resolve(previous);await settle()
  assert.equal(h.calls[0].options.signal.aborted,true)
  assert.equal(props(h.render(),'private_story_storage').children[1].props.children[0],'Allowed')
})

for (const platform of ['android','ios']) test(platform+' device shortcut is opt-in, fixed destination and leaves choices unchanged',async t=>{
  const {meta,policies}=snapshot(),actions=[]
  const h=await harness(async path=>Response.json(path.includes('/consents')?{meta}:{data:policies}))
  t.after(h.dispose)
  const link=()=>nodes(h.render()).find(n=>n.type==='button' && n.props.children.includes(platform==='ios'?'Open Settings':'Open app settings'))
  h.render();await settle()
  assert.equal(link(),undefined)
  let fail=true
  h.window.Capacitor={isNativePlatform:()=>true,getPlatform:()=>platform,isPluginAvailable:name=>name==='WindowSurface',
    nativePromise:async (...args)=>{actions.push(args);if(fail)throw Error('No handler')}}
  const initial=link()
  assert.equal(actions.length,0)
  const reads=h.calls.length
  await initial.props.onClick()
  assert.equal(nodes(h.render()).some(n=>n.props?.role==='alert'),true)
  fail=false
  await link().props.onClick()
  assert.equal(nodes(h.render()).some(n=>n.props?.role==='alert'),false)
  assert.equal(h.calls.length,reads)
  assert.equal(actions.length,2)
  for(const args of actions)assert.deepEqual(JSON.parse(JSON.stringify(args)),['WindowSurface','openPermissionSettings',{}])
})
