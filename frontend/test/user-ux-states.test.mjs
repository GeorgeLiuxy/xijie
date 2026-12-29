import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {test} from 'node:test'
import vm from 'node:vm'
import ts from '../../node_modules/typescript/lib/typescript.js'
const compile=s=>ts.transpileModule(s,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None,jsx:ts.JsxEmit.React}}).outputText
async function functionSource(path,name){const source=await readFile(new URL(path,import.meta.url),'utf8'),ast=ts.createSourceFile(path,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),node=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name);assert(node);return node.getText(ast).replace(/^export\s+/,'')}
const nodes=n=>n&&typeof n==='object'?[n,...(n.props?.children??[]).flat(Infinity).flatMap(nodes)]:[]
const text=n=>typeof n==='string'?n:n&&typeof n==='object'?(n.props?.children??[]).flat(Infinity).map(text).join(''):''
const settle=async()=>{for(let i=0;i<8;i++)await new Promise(r=>setImmediate(r))}
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return{promise,resolve,reject}}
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
 const h=await reminderHarness({personId:'one',service});h.render();await settle();h.switch().props.onToggle();await settle();assert.equal(h.switch().props.on,true);h.find('刷新设置').props.onClick();await settle();assert.equal(writes,1);assert.equal(h.switch().props.on,true);h.unmount()
})
test('unavailable language choices cannot select an untranslated interface',async()=>{
 const source=await readFile(new URL('../src/i18n.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('i18n.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),definition=ast.statements.find(n=>ts.isVariableStatement(n)&&n.declarationList.declarations.some(d=>d.name.getText(ast)==='LANGS')).getText(ast).replace(/^export\s+/,'')
 const selected=[],context=vm.createContext({React:{createElement:(type,props,...children)=>({type,props:{...props,children}})},useI18n:()=>({lang:'zh-CN',setLang:x=>selected.push(x)}),isZh:()=>true,I:{Check:'Check'}})
 vm.runInContext(compile(definition+'\n'+await functionSource('../src/shell.tsx','LanguageOptions')+'\nglobalThis.component=LanguageOptions'),context)
 const tree=context.component({onSelect(){}})
 const buttons=nodes(tree).filter(n=>n.type==='button')
 assert.equal(buttons.length,2)
 assert.equal(buttons[0].props['aria-pressed'],true)
 assert.match(text(buttons[0]),/当前语言/)
 assert.equal(buttons[1].props['aria-pressed'],false)
 assert.deepEqual(nodes(tree).filter(n=>n.type==='li').map(n=>n.props.lang),['zh-TW','ja','ko'])
 buttons[1].props.onClick();assert.deepEqual(selected,['en'])
})
test('language detection uses an available translation instead of claiming unsupported Japanese, Korean or Traditional Chinese',async()=>{
 const source=await readFile(new URL('../src/i18n.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('i18n.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),definition=ast.statements.find(n=>ts.isVariableStatement(n)&&n.declarationList.declarations.some(d=>d.name.getText(ast)==='LANGS')).getText(ast).replace(/^export\s+/,'')
 const detector=await functionSource('../src/i18n.tsx','detectLang')
 for(const [saved,device,expected] of [['ja','ja-JP','en'],['ko','ko-KR','en'],['zh-TW','zh-TW','zh-CN'],[null,'zh-HK','zh-CN'],[null,'ja-JP','en'],['en','zh-CN','en']]){
  const context=vm.createContext({localStorage:{getItem:()=>saved},navigator:{language:device}})
  assert.equal(vm.runInContext(compile("const LANG_STORE='elysium.lang.v1';\n"+definition+'\n'+detector+'\ndetectLang()'),context),expected)
 }
})

test('phone region follows an explicit locale region or a previously selected country', async () => {
  const source = (await readFile(new URL('../src/i18n.tsx', import.meta.url), 'utf8')).replaceAll('import.meta.env?.VITE_XIJIE_AUTH_MODE', "'service'")
  const code = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React,
  } }).outputText
  const saved = new Map()
  const navigator = { language: 'en', languages: [] }
  const localStorage = { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value) }
  const context = { navigator, localStorage, require: () => ({ createContext: () => ({}) }), exports: {} }
  vm.runInNewContext(code, context)
  const { initialAuthCountry, rememberAuthCountry } = context.exports
  for (const [language, languages, iso, dial] of [
    ['zh-SG', [], 'SG', '+65'], ['en-SG', [], 'SG', '+65'],
    ['zh-Hans-SG', [], 'SG', '+65'], ['en-GB-u-hc-h23', [], 'GB', '+44'],
    ['en', ['en', 'en-SG'], 'SG', '+65'], ['zh', [], '', ''],
    ['en-u-ca-gregory', [], '', ''], ['en-IN', ['en-IN', 'en-US'], '', ''],
  ]) {
    Object.assign(navigator, { language, languages })
    assert.deepEqual([initialAuthCountry().iso, initialAuthCountry().dial], [iso, dial], language)
  }
  assert.equal(saved.size, 0)
  rememberAuthCountry('CA')
  navigator.language = 'en-GB'
  assert.equal(initialAuthCountry().iso, 'CA')
  assert.equal(initialAuthCountry().dial, '+1')
  localStorage.getItem = () => { throw new Error('Storage is blocked') }
  assert.equal(initialAuthCountry().iso, 'GB')
})

