import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {test} from 'node:test'
import vm from 'node:vm'
import ts from '../../node_modules/typescript/lib/typescript.js'
const compile=s=>ts.transpileModule(s,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None,jsx:ts.JsxEmit.React}}).outputText
async function functionSource(path,name){const source=await readFile(new URL(path,import.meta.url),'utf8'),ast=ts.createSourceFile(path,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),node=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name);assert(node);return node.getText(ast)}
const nodes=n=>n&&typeof n==='object'?[n,...(n.props?.children??[]).flat(Infinity).flatMap(nodes)]:[]
const text=n=>typeof n==='string'?n:n&&typeof n==='object'?(n.props?.children??[]).flat(Infinity).map(text).join(''):''
const settle=async()=>{for(let i=0;i<8;i++)await new Promise(r=>setImmediate(r))}
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return{promise,resolve,reject}}
const dictionary = { exports: {}, require: id => id === 'react' ? {createContext: () => null} : {} }
const i18nSource = (await readFile(new URL('../src/i18n.tsx', import.meta.url), 'utf8')).replaceAll('import.meta.env?.VITE_XIJIE_AUTH_MODE', "'service'")
vm.runInNewContext(ts.transpileModule(i18nSource, {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.React}}).outputText, dictionary)
const { TONES, translate, isZh } = dictionary.exports

test('material advice uses only the exact published purpose and falls back for incomplete or ambiguous records',async()=>{
  const source=await readFile(new URL('../src/auth/MaterialGuidance.tsx',import.meta.url),'utf8')
  const {outputText}=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.React}})
  const module={exports:{},require:()=>({})}
  vm.runInNewContext(outputText,module)
  const advice=module.exports.materialGuidance
  const story={kind:'private_story_storage',materialScope:'personal_material'}
  const photo={kind:'private_photo_storage',materialScope:'synthetic_only'}
  assert.equal(advice('post',[story,photo],true),'请只填写你有权在此保存的文字。动态配图仅限合成测试图。')
  assert.match(advice('personPhoto',[photo],false),/unconfirmed/)
  assert.match(advice('story',[story,story],false),/unconfirmed/)
  assert.match(advice('gift',[{kind:'virtual_gift_storage',materialScope:'future'}],true),/尚未确认/)
  assert.equal(advice('post',[story,{...photo,materialScope:'personal_material'}],false),'Use text and photos you have permission to store here.')
})
test('login documents read both shipped terms verbatim and distinguish a missing file from a service outage', async () => {
  const source = await functionSource('../src/auth/LoginDocument.tsx', 'readDocument')
  let respond
  const read = vm.runInNewContext(compile(source.replace('import.meta.env.BASE_URL', "'/preview/'")) + '\nreadDocument', {
    fetch: (path, init) => respond(path, init),
  })
  const signal = new AbortController().signal
  for (const locale of ['zh-CN', 'en']) {
    const body = await readFile(new URL('../public/legal/terms.' + locale + '.txt', import.meta.url), 'utf8')
    respond = (path, init) => {
      assert.equal(path, '/preview/legal/terms.' + locale + '.txt')
      assert.equal(init.credentials, 'omit')
      return new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
    }
    assert.equal(await read('terms', locale, signal), body)
  }
  respond = () => new Response(null, { status: 404 })
  assert.equal(await read('terms', 'en', signal), null)
  respond = () => new Response(null, { status: 503 })
  await assert.rejects(read('terms', 'en', signal))
})

test('editing a long story keeps its final paragraphs in both person editors', async () => {
  const context = vm.createContext({
    React: { createElement: (type, props, ...children) => ({ type, props: { ...props, children } }) },
    useI18n: () => ({ lang: 'zh-CN', t: key => key }),
    useState: value => [value, () => {}], useRef: () => ({}), useEffect() {},
    I: { Mic: 'Mic', MicOff: 'MicOff' }, Chip: 'Chip', MaterialGuidance:'MaterialGuidance', field: '', personStoryLimit: 20_000, offlineModels:false,
  })
  vm.runInContext(compile(await functionSource('../src/seek.tsx', 'NodeEditor') + '\nglobalThis.editor = NodeEditor'), context)
  for (const mode of ['preview', 'service']) {
    const original = '摆渡口的老船。\n\n' + '🎐小巷'.repeat(400) + '\n最后一页。'
    let draft = { story: original }
    const service = mode === 'service' ? { setField: (key, value) => { draft = { ...draft, [key]: value } } } : undefined
    const render = () => context.editor({ k: 'story', d: draft, setD: update => { draft = update(draft) }, service, storyExcess: 0 })
    const edit = nodes(render()).find(node => node.type === 'textarea')
    const corrected = original.replace('老船', '木船')
    edit.props.onChange({ target: { value: corrected } })
    assert.equal(nodes(render()).find(node => node.type === 'textarea').props.value, corrected, mode)
  }
})

test('offline dictation appends to the latest long draft and drops late words when the sheet closes', async () => {
  const source = await functionSource('../src/seek.tsx','NodeEditor')
  for (const mode of ['append', 'closed', 'service', 'missing pack']) {
    const pending=deferred(), cleanup=[], updates=[]
    let recordings=0
    let signal
    let draft={story:'老街'.repeat(600)}
    const context=vm.createContext({
      React:{createElement:(type,props,...children)=>({type,props:{...props,children}})},
      useI18n:()=>({lang:'zh-CN',t:key=>key}), I:{ Mic:'Mic',MicOff:'MicOff' },
      useState:value=>[value,x=>updates.push(x)], useRef:value=>({current:value}), useEffect(fn){cleanup.push(fn())},
      offlineModels:true,localTranscription:mode!=='missing pack',Chip:'Chip',MaterialGuidance:'MaterialGuidance',field:'',
      document:{addEventListener(){},removeEventListener(){}}, navigator:{},window:{},AbortController,clearInterval(){},
      startVoiceRecording:()=>{recordings++;return {finish:async()=>({audio:'clip'}),cancel(){}}},
      requestVoiceTranscription(audio,controller){assert.equal(audio,'clip');signal=controller;return pending.promise},
    })
    vm.runInContext(compile(source+'\nglobalThis.editor=NodeEditor'),context)
    const editor=context.editor({k:'story', d:draft, setD:fn=>{draft=fn(draft)},service:mode==='service'?{}:undefined,storyExcess:0})
    const mic=nodes(editor).find(n=>n.type==='button' && text(n)==='seek.story.dictate')
    if(mode==='service'||mode==='missing pack'){
      assert.doesNotMatch(text(editor), /暂未开放/)
      mic.props.onClick()
      assert.match(updates.at(-1), /直接输入/)
      assert.equal(recordings,0)
      assert.equal(signal,undefined)
      assert.equal(draft.story, '老街'.repeat(600))
      continue
    }
    mic.props.onClick()
    mic.props.onClick()
    await settle()
    const revised=draft.story+'，补一个字。'
    draft={story:revised}
    if(mode==='closed')cleanup.forEach(fn=>fn?.())
    assert.equal(signal.aborted,mode==='closed')
    pending.resolve('我回来了。')
    await settle()
    assert.equal(draft.story,mode==='closed'?revised:revised+'\n我回来了。')
  }
})

test('returning to a character puts the right material scope before each editable service field', async () => {
  const componentSource = await Promise.all(['GearSheet','EditProfile','AddInline'].map(name =>
    functionSource('../src/PersonSettings.tsx', name).then(source => source.replace(/^export\s+/, ''))))
  let states = [], cursor = 0
  const context = vm.createContext({
    React: { Fragment: 'Fragment', createElement: (type, props, ...children) => ({type, props:{...props,children}}) },
    useI18n: () => ({lang:'en',t:key=>key}), isZh:()=>false,
    useState(value) { const i=cursor++; if (!(i in states)) states[i]=value; return [states[i], v=>{states[i]=v}] },
    useRef: value=>({current:value}), useEffect() {}, clarity:()=>[], FACE_ALBUM:[], WORLD_IDS:[],
    useFeatureRequest:()=>async feature=>feature,
    MaterialGuidance:'MaterialGuidance', Sheet:'Sheet', Lens:'Lens', ArcRing:'ArcRing', TONES,
    GearGroup:'GearGroup', Row:'Row', I:{}, Switch:'Switch', offlineModels:false,
  })
  vm.runInContext(compile(componentSource.join('\n') + '\nglobalThis.components = {GearSheet,EditProfile,AddInline}'), context)
  const {GearSheet, EditProfile, AddInline} = context.components
  const person = {name:'Character', relation:'Friend', catchphrase:'', world:'courtyard', personality:[], life:[], unknowns:[]}
  function assertScope(parts, inputs, field, serviceMode) {
    const scope = parts.find(node=>node.type==='MaterialGuidance')
    assert.ok(inputs.length)
    assert.equal(scope?.props.field, serviceMode ? field : undefined)
    for (const input of inputs) {
      assert.equal(input.props['aria-describedby'], scope?.props.id)
      if (serviceMode) assert.ok(scope.props.id && parts.indexOf(scope)<parts.indexOf(input))
    }
  }
  for (const serviceMode of [true,false]) {
    states=[]
    const managed = serviceMode ? {} : undefined
    function settings() { cursor=0; return nodes(GearSheet({person, people:[], managed, serviceAccount:serviceMode})) }
    const gear=settings()
    assertScope(gear, gear.filter(node=>node.type==='input' && node.props.type==='file'), 'personPhoto', serviceMode)
    for (const title of ['gear.tone','gear.life','gear.unknown']) {
      settings().find(node=>node.type==='GearGroup' && node.props.title===title).props.action.props.onClick()
      const detail=settings().find(node=>node.type===AddInline)
      const parts=nodes(AddInline(detail.props))
      assertScope(parts,parts.filter(node=>node.type==='input'),'story',serviceMode)
    }
    settings().find(node=>node.type==='GearGroup' && node.props.title==='gear.profile').props.action.props.onClick()
    const editor=settings().find(node=>node.type===EditProfile)
    states=[]; cursor=0
    const parts=nodes(EditProfile(editor.props))
    assertScope(parts,parts.filter(node=>node.type==='input'),'story',serviceMode)
  }
})
async function characterSettings(person, managed, lang='en', other={}, offlineModels=false) {
  const states=[]; let cursor=0
  const context=vm.createContext({
    React:{Fragment:'Fragment',createElement:(type,props,...children)=>({type,props:{...props,children}})},
    useI18n:()=>({lang,t:(key,params)=>translate(lang,key,params)}),isZh,TONES,
    useState(initial){const i=cursor++;if(!(i in states))states[i]=initial;return[states[i],value=>{states[i]=value}]},
    useRef:value=>({current:value}),useEffect(){},clarity:()=>[], FACE_ALBUM:[], WORLD_IDS:[],
    useFeatureRequest:()=>other.requestPermission??(async feature=>feature),socialPhotoDataUrl:async()=> 'data:test',
    Sheet:'Sheet',Lens:'Lens',ArcRing:'ArcRing',GearGroup:'GearGroup',Row:'Row',I:{},Switch:'Switch',
    Toast:'Toast',AddInline:'AddInline',MaterialGuidance:'MaterialGuidance',window:{setTimeout(){}},mediaReviewMessage:()=>null,
    offlineModels,localReader:true,ReferenceVoice:'ReferenceVoice',ReadingVoicePicker:'ReadingVoicePicker',
  })
  const src = await Promise.all(['managementFailure', 'GearSheet'].map(name => functionSource('../src/PersonSettings.tsx',name)))
  vm.runInContext(compile(src.join('\n').replace(/^export\s+/m,''))+'\nglobalThis.gear=GearSheet',context)
  return ()=>{cursor=0;return nodes(context.gear({person,managed,people:[],serviceAccount:true,...other}))}
}

test('offline voice controls bind the preview identity and disappear on any service profile', async () => {
  const person={name:'Kai',localId:'role-a',relation:'Friend',world:'courtyard',personality:[],life:[],unknowns:[]}
  const patches=[]
  for(const [offline,serviceAccount,managed] of [[true,false,undefined],[true,true,undefined],[true,false,{}],[false,false,undefined]]){
    const gear=await characterSettings(person,managed,'en',{serviceAccount,voiceOwner:'owner-a',onUpdate:patch=>patches.push(patch)},offline)
    const reference=gear().find(n=>n.type==='ReferenceVoice')
    const picker=gear().find(n=>n.type==='ReadingVoicePicker')
    if(!offline||serviceAccount||managed){assert.equal(reference,undefined);assert.equal(picker,undefined);continue}
    assert.equal(reference.props.owner,'owner-a')
    assert.equal(reference.props.localId,person.localId)
    picker.props.onChange('male')
    picker.props.onTimbre('deep')
    assert.deepEqual(JSON.parse(JSON.stringify(patches)),[{readingVoice:'male'},{voiceTimbre:'deep'}])
  }
})

test('a saved habit can be corrected, retried after a failed save, and removed without changing its neighbors', async () => {
  let fail=true
  const person={name:'Kai',relation:'Friend',world:'courtyard',personality:['Quiet','Likes to listen'],life:[],unknowns:[]}
  const patches=[]
  const managed={async save(patch){patches.push(Array.from(patch.personality));if(fail)throw Error('offline');person.personality=Array.from(patch.personality)}}
  const view=await characterSettings(person,managed)
  const button=label=>view().find(n=>n.props?.['aria-label']===label)
  const edit=()=>view().find(n=>n.type==='AddInline')
  button('Edit habit, Quiet').props.onClick()
  edit().props.setValue('Quiet around strangers')
  edit().props.onDone();await settle()
  assert.equal(edit().props.value,'Quiet around strangers')
  assert.ok(view().some(n=>n.props?.role==='alert'))
  fail=false;edit().props.onDone();await settle()
  assert.deepEqual(person.personality,['Quiet around strangers','Likes to listen'])
  button('Edit habit, Quiet around strangers').props.onClick()
  view().find(n=>n.type==='button'&&text(n)==='Remove this habit').props.onClick();await settle()
  assert.deepEqual(patches,[['Quiet around strangers','Likes to listen'],['Quiet around strangers','Likes to listen'],['Likes to listen']])
})

test('chat tone follows each saved profile, preserves a habit edit and recovers from a failed write and version conflict', async () => {
  const person={name:'Kai',relation:'Friend',world:'courtyard',personality:['Listens first'],life:[],unknowns:[],conversationTone:'quiet'}
  const writes=[], waiting=deferred()
  const managed={
    async save(patch) {
      writes.push({...patch})
      if (writes.length===1) await waiting.promise
      if (writes.length===3) throw {code:'VERSION_CONFLICT'}
      Object.assign(person,patch)
    },
    async reload(){person.conversationTone='stern'},
  }
  const view=await characterSettings(person,managed)
  const select=()=>view().find(n=>n.type==='select').props
  const choose=value=>select().onChange({target:{value}})
  const button=label=>view().find(n=>n.type==='button'&&text(n)===label).props
  const edit=()=>view().find(n=>n.type==='AddInline').props
  assert.deepEqual(view().filter(n=>n.type==='option').map(n=>[n.props.value,text(n)]),[
    ['', 'Use profile'],['gentle','Gentle'],['witty','Witty'],['quiet','Reserved'],['stern','Precise'],
  ])
  view().find(n=>n.props?.['aria-label']==='Edit habit, Listens first').props.onClick()
  edit().setValue('Listens before offering help')
  choose('quiet');choose('witty')
  assert.equal(select().disabled,true)
  assert.equal(select().value,'quiet')
  assert.equal(edit().busy,true)
  assert.match(text(view().find(n=>n.props?.role==='status')),/Witty/)
  waiting.reject(Error('offline'));await settle()
  assert.equal(select().value,'quiet')
  assert.equal(select().disabled,false)
  button('Retry “Witty”').onClick();await settle()
  assert.equal(select().value,'witty')
  assert.equal(edit().value,'Listens before offering help')
  choose('');await settle()
  assert.equal(select().disabled,true)
  button('Reload profile').onClick();await settle()
  assert.equal(select().value,'stern')
  choose('');await settle()
  assert.equal(select().value,'')
  assert.equal(edit().value,'Listens before offering help')
  assert.deepEqual(writes,['witty','witty',null,null].map(conversationTone=>({conversationTone})))
  const reopened=await characterSettings(person,managed,'zh-CN')
  assert.equal(reopened().find(n=>n.type==='select').props.value,'')
  assert.deepEqual(reopened().filter(n=>n.type==='option').map(text),['跟随描述','温和','风趣','寡言','严谨'])
})

test('no real account falls back to changing its tone locally while disconnected', async () => {
  const person={name:'Kai',relation:'Friend',world:'courtyard',personality:[],life:[],unknowns:[]}
  const patches=[], onUpdate=patch=>patches.push({...patch})
  for (const serviceAccount of [true,false]) {
    const view=await characterSettings(person,undefined,'zh-CN',{serviceAccount,onUpdate})
    view().find(n=>n.type==='select').props.onChange({target:{value:'gentle'}})
    await settle()
    assert.deepEqual(patches,serviceAccount?[]:[{conversationTone:'gentle'}])
    assert.match(view().find(n=>n.type==='Toast').props.text,serviceAccount?/暂时无法使用/:/已保存/)
  }
})

async function reminderHarness(initial){
 let si=0,ri=0,ei=0,props=initial;const states=[],refs=[],effects=[],queued=[]
 const context=vm.createContext({React:{createElement:(type,props,...children)=>({type,props:{...props,children}})},Switch:'Switch',useI18n:()=>({lang:'zh-CN',t:k=>k}),useState(v){const i=si++;if(!(i in states))states[i]=typeof v==='function'?v():v;return[states[i],v=>states[i]=typeof v==='function'?v(states[i]):v]},useRef(v){const i=ri++;return refs[i]??(refs[i]={current:v})},useEffect(fn,deps){const i=ei++,old=effects[i];if(!old||deps.some((v,j)=>v!==old.deps[j]))queued.push(()=>{old?.cleanup?.();effects[i]={deps:[...deps],cleanup:fn()}})}})
 vm.runInContext(compile(await functionSource('../src/profile.tsx','PersonReminder')+'\nglobalThis.component=PersonReminder'),context)
 const render=(next={})=>{props={...props,...next};si=ri=ei=0;const tree=context.component(props);while(queued.length)queued.shift()();return tree}
 const find=label=>{const node=nodes(render()).find(n=>n.type==='button'&&text(n)===label);assert(node,'Missing button '+label);return node}
 return{render,find,switch:()=>nodes(render()).find(n=>n.type==='Switch'),unmount:()=>effects.forEach(e=>e?.cleanup?.())}
}
test('an unread reminder setting is shown as loading or unavailable rather than a false Off switch',async()=>{
 const read=deferred();const h=await reminderHarness({personId:'one',service:{setting:()=>read.promise}})
 h.render();assert.equal(h.switch(),undefined);assert(text(h.render()).includes('正在加载提醒设置'))
 read.reject(Error('offline'));await settle();assert.equal(h.switch(),undefined);assert(text(h.render()).includes('提醒设置暂时不可用'));assert(h.find('刷新设置'));h.unmount()
})
test('switching person or service cannot display a late reminder setting from the previous scope',async()=>{
 const a=deferred(),b=deferred(),serviceA={setting:()=>a.promise},serviceB={setting:()=>b.promise}
 const h=await reminderHarness({personId:'one',service:serviceA});h.render();h.render({service:serviceB});b.resolve({personId:'one',enabled:true,version:2});await settle();assert.equal(h.switch().props.on,true)
 a.resolve({personId:'one',enabled:false,version:1});await settle();assert.equal(h.switch().props.on,true)
 const c=deferred();h.render({personId:'two',service:{setting:()=>c.promise}});assert.equal(h.switch(),undefined);h.unmount();c.resolve({personId:'two',enabled:false});await settle()
})
test('Retry saving keeps the original intended reminder value after an unknown response',async()=>{
 const desired=[],service={setting:async()=>({personId:'one',enabled:false,version:1}),set:async(setting,enabled)=>{desired.push(enabled);if(desired.length===1)throw{pendingEnabled:enabled};return{...setting,enabled,version:2}}}
 const h=await reminderHarness({personId:'one',service});h.render();await settle();h.switch().props.onToggle();await settle();assert.equal(h.switch().props.on,false);h.find('重试保存').props.onClick();await settle();assert.deepEqual(desired,[true,true]);assert.equal(h.switch().props.on,true);h.unmount()
})
test('refreshing after a reminder conflict reads the latest choice without toggling it again',async()=>{
 let reads=0,writes=0;const service={setting:async()=>({personId:'one',enabled:++reads>1,version:reads}),set:async()=>{writes++;throw{code:'VERSION_CONFLICT'}}}
 const h=await reminderHarness({personId:'one',service});h.render();await settle();h.switch().props.onToggle();await settle();assert.equal(h.switch().props.on,true);h.find('刷新设置').props.onClick();await settle();assert.equal(writes,1);assert.equal(reads,3);assert.equal(h.switch().props.on,true);h.unmount()
})
test('language choices name the current language and separate future translations from actionable buttons',async()=>{
 const source=await readFile(new URL('../src/i18n.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('i18n.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),definition=ast.statements.find(n=>ts.isVariableStatement(n)&&n.declarationList.declarations.some(v=>v.name.getText(ast)==='LANGS'));assert(definition)
 const selected=[];let closed=0;const context=vm.createContext({React:{createElement:(type,props,...children)=>({type,props:{...props,children}})},useI18n:()=>({lang:'zh-CN',setLang:v=>selected.push(v)}),isZh:l=>l.startsWith('zh'),I:{Check:'check'}})
 vm.runInContext(compile(definition.getText(ast).replace(/^export\s+/,'')+'\n'+await functionSource('../src/shell.tsx','LanguageOptions')+'\nglobalThis.component=LanguageOptions'),context)
 const panel=context.component({onSelect:()=>closed++}),buttons=nodes(panel).filter(n=>n.type==='button')
 assert.deepEqual(buttons.map(b=>b.props.key).sort(),['en','zh-CN'])
 for(const button of buttons)assert.equal(button.props['aria-pressed'],button.props.key==='zh-CN')
 assert(text(panel).includes('暂未提供的语言'))
 const listed=nodes(panel).filter(n=>n.type==='li')
 assert.equal(listed.length,3)
 for(const item of listed){assert(item.props.lang);assert(!item.props.onClick);assert(!['en','zh-CN'].includes(item.props.lang))}
 assert.equal(selected.length,0);buttons.find(b=>b.props.key==='en').props.onClick();assert.deepEqual(selected,['en']);assert.equal(closed,1)
})

test('adding a character photo asks only on selection and declining keeps it off the server',async()=>{
 const person={name:'Kai',serverId:'person',relation:'Friend',world:'courtyard',personality:[],life:[],unknowns:[]}
 for(const granted of [false,true]){
  const prompts=[],uploads=[]
  const gear=await characterSettings(person,{replacePhotos:async photos=>{uploads.push([...photos])}},'en',{
   requestPermission:async feature=>{prompts.push(feature);return granted?feature:undefined}
  })
  const field=gear().find(v=>v.type==='input'&&v.props.type==='file')
  assert.deepEqual(prompts,[])
  const target={files:[{}],value:'photo.png'}
  field.props.onChange({target,currentTarget:target})
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(prompts,['profilePhoto'])
  assert.deepEqual(uploads,granted?[['data:test']]:[])
 }
})

test('Find them preserves pasted and composing names at the service limit', async () => {
  const context = vm.createContext({
    React: { createElement: (type, props, ...children) => ({ type, props: { ...props, children } }) },
    useI18n: () => ({ lang: 'en', t: key => key }), field: '', MaterialGuidance:'Guidance',
    useState: value => [value, () => {}], useRef: () => ({}), useEffect() {},
    peopleFieldLimits: { displayName: 80, realName: 80 },
  })
  vm.runInContext(compile(await functionSource('../src/seek.tsx','NodeEditor')+'\nglobalThis.editor=NodeEditor'),context)
  for (const mode of ['preview','service']) {
    let draft = { called:'', realName:'' }
    const service = mode === 'service' ? { setField: (key, value) => {
      assert.equal(key, 'displayName')
      draft.called = value
    } } : undefined
    const inputs=()=>nodes(context.editor({ k:'name', d:draft, setD:change=>{ draft=change(draft) }, service }))
      .filter(node=>node.type==='input').map(node=>node.props)
    for (const value of [10,11,14,80,81].map(length=>'A'.repeat(length)).concat(['Anne-Marie Élodie','苏格兰🌿','e\u0301👩‍👧','铃'.repeat(79)+'🌿','李shang'])) {
      for (const index of [0,1]) {
        const edit = inputs()[index]
        assert.equal(edit.maxLength, undefined)
        edit.onChange({target:{value}, nativeEvent:{isComposing:value==='李shang'}})
        assert.equal(inputs()[index].value, value)
        assert.equal(inputs()[index]['aria-invalid'], [...value].length>80)
      }
    }
  }
})

test('leaving a date by close or back only keeps explicitly paused work and never saves implicitly',async()=>{
  let paused,closed=0,saves=0
  let states=[],index=0
  const context=vm.createContext({
    crypto:{randomUUID:()=> 'new-id'},React:{createElement:(type,props,...children)=>({type,props:{...props,children}})},
    useI18n:()=>({lang:'en',t:key=>key}),isZh, ContextSheet:'sheet', I:{Back:'Back',X:'X'},
    validMonthDay:()=>true, padDate:x=>('0'+x).slice(-2), personKey:p=>p.serverId,
    useDateDraft:()=>({value:paused,change:value=>{paused=value},complete:()=>{paused=undefined}}),
    useBrowserBackStep(){},
    useState(v){const id=index++; if(!(id in states))states[id]=typeof v==='function'?v():v
      return [states[id],value=>{states[id]=value}]},
  })
  vm.runInContext(compile(await functionSource('../src/ImportantDays.tsx','DayEditor')+'\nglobalThis.editor=DayEditor'),context)
  const props={initial:'new',owner:{accountId:'a'},people:[{serverId:'p'}],onClose:()=>closed++,update:()=>{saves++;return true}}
  const render=()=>{index=0;return context.editor(props)}
  const click=label=>nodes(render()).find(n=>n.type==='button'&&text(n)===label).props.onClick()
  const input=()=>nodes(render()).find(n=>n.type==='input').props
  input().onChange({target:{value:'Island'}})
  render().props.onClose()
  assert.equal(closed,0)
  render().props.onClose()
  assert.equal(input().value,'Island')
  nodes(render()).find(n=>n.props?.['data-context-close']).props.onClick()
  click('Keep for this session')
  assert.equal(closed,1); assert.equal(saves,0)
  states=[]
  assert.equal(input().value,'Island')
  render().props.onClose()
  click('Keep editing')
  assert.equal(input().value,'Island')
  render().props.onClose()
  click('Discard changes')
  states=[]
  assert.equal(input().value,''); assert.equal(saves,0)
  input().onChange({target:{value:'Sunrise'}})
  render().props.onClose()
  click('Keep for this session')
  states=[]
  click('Save on this device')
  assert.equal(saves,1);assert.equal(paused,undefined)
})
