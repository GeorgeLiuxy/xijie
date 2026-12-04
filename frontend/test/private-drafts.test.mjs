import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import vm from 'node:vm'
import ts from '../../node_modules/typescript/lib/typescript.js'
const compile=s=>ts.transpileModule(s,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText

async function loadChatDrafts(context) {
 const source=await readFile(new URL('../src/conversationHistory.ts',import.meta.url),'utf8')
 const chat=new vm.SourceTextModule(compile(source),{context})
 const hooks={useCallback:fn=>fn, useRef:value=>({current:value}), useEffect:fn=>fn(), useState:init=>[typeof init==='function'?init():init,()=>{}]}
 await chat.link(()=>new vm.SyntheticModule(Object.keys(hooks),function(){
  for(const [name,hook] of Object.entries(hooks)) this.setExport(name,hook)
 },{context}))
 await chat.evaluate()
 return chat.namespace
}

test('returning to a chat keeps unpersisted edits, dictation mode and clears until session storage recovers',async()=>{
 const saved=new Map(),listeners=new Map()
 let readBlocked=false,writeBlocked=false,removeBlocked=false
 const sessionStorage={
  getItem(key){if(readBlocked)throw Error('Read denied');return saved.get(key)??null},
  setItem(key,value){if(writeBlocked)throw Error('Quota exceeded');saved.set(key,value)},
  removeItem(key){if(removeBlocked)throw Error('Removal denied');saved.delete(key)},
 }
 const window={addEventListener:(event,fn)=>listeners.set(event,fn)}
 const load=()=>loadChatDrafts(vm.createContext({window,sessionStorage}))
 const chat=await load(),owner='account.a'
 const open=(thread='direct',id=owner)=>chat.useConversationDraft(id,thread,true)
 const textKey='xijie.conversation.draft.'+JSON.stringify([owner,'direct'])
 const modeKey='xijie.conversation.draft.'+JSON.stringify([owner,'direct','dictated'])
 saved.set(textKey,'older copy')
 assert.equal(open()[0],'older copy')
 readBlocked=true
 assert.equal(open()[0],'older copy')
 readBlocked=false
 writeBlocked=true
 open()[1]('new dictated paragraph',true)
 assert.equal(saved.get(textKey),'older copy')
 assert.equal(open()[0],'new dictated paragraph')
 assert.equal(open()[2],true)
 assert.equal(open('g:tide')[0],'')
 assert.equal(open('direct','account.b')[0],'')
 writeBlocked=false
 open()
 assert.equal(saved.get(textKey),'new dictated paragraph')
 assert.equal(saved.get(modeKey),'1')
 const refreshed=(await loadChatDrafts(vm.createContext({sessionStorage}))).useConversationDraft(owner,'direct',true)
 assert.equal(refreshed[0],'new dictated paragraph');assert.equal(refreshed[2],true)
 removeBlocked=true
 open()[1]('')
 assert.equal(open()[0],'')
 assert.equal(open()[2],false)
 assert.equal(saved.get(textKey),'new dictated paragraph')
 removeBlocked=false
 open()
 assert(!saved.has(textKey));assert(!saved.has(modeKey))
 open('g:tide')[1]('group message',true)
 open('direct','account.b')[1]('other owner')
 removeBlocked=true
 chat.clearConversationDraft(owner,'g:tide')
 assert.equal(open('g:tide')[0],'')
 open()[1]('new direct draft')
 listeners.get('xijie:private-drafts-erased')({detail:{accountId:'a'}})
 assert.equal(open()[0],'')
 assert.equal(open('direct','account.b')[0],'other owner')
 removeBlocked=false
 open('g:tide');open()
 assert.equal(saved.size,1)
})
test('verified local erasure prevents same-account conversation and letter drafts from returning from module memory',async()=>{
 const data=new Map(),listeners=new Map(),storage={get length(){return data.size},key:i=>[...data.keys()][i]??null,getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)},window={localStorage:storage,sessionStorage:storage,addEventListener(type,fn){if(!listeners.has(type))listeners.set(type,new Set());listeners.get(type).add(fn)},dispatchEvent(e){for(const fn of listeners.get(e.type)??[])fn(e);return true}}
 const context=vm.createContext({window,localStorage:storage,sessionStorage:storage,CustomEvent:class{constructor(type,init){this.type=type;this.detail=init.detail}},console})
 const chat=await loadChatDrafts(context)
 const rights=new vm.SourceTextModule(compile(await readFile(new URL('../src/auth/dataRightsClient.ts',import.meta.url),'utf8')),{context});await rights.link(()=>assert.fail('Unexpected runtime import'));await rights.evaluate()
 const account=randomUUID(),other=randomUUID(),owner='account.'+account,otherOwner='account.'+other
 chat.useConversationDraft(owner,'one',true)[1]('PRIVATE_CHAT_A');chat.useConversationDraft(owner,'two',false)[1]('PRIVATE_MEMORY_A');chat.useConversationDraft(otherOwner,'one',true)[1]('OTHER_CHAT_B')
 const source=await readFile(new URL('../src/person.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('person.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),handler=ast.statements.find(node=>ts.isIfStatement(node)&&node.getText(ast).includes('private-drafts-erased')&&node.getText(ast).includes('letterDrafts'))
 assert(handler);const letters=vm.runInContext(compile('const letterDrafts=new Map();\n'+handler.getText(ast)+'\nletterDrafts'),context);letters.set(JSON.stringify([owner,['server',randomUUID()]]),{value:{text:'PRIVATE_LETTER_A'}});letters.set(JSON.stringify([otherOwner,['server',randomUUID()]]),{value:{text:'OTHER_LETTER_B'}})
 rights.namespace.clearPrivateOperationDrafts(account)
 assert.equal(chat.useConversationDraft(owner,'one',true)[0],'');assert.equal(chat.useConversationDraft(owner,'two',false)[0],'');assert.equal(chat.useConversationDraft(otherOwner,'one',true)[0],'OTHER_CHAT_B');assert.equal(letters.size,1);assert.match([...letters.values()][0].value.text,/OTHER_LETTER_B/)
})
