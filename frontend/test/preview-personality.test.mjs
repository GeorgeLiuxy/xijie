import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {test} from 'node:test'
import {createRequire} from 'node:module'
import vm from 'node:vm'
import ts from 'typescript'

const require=createRequire(import.meta.url)

test('local replies survive reopening, stay in their conversation, and are delivered once', async () => {
  const { deliverPreviewReplies } = await load('../src/previewReplies.ts')
  const pending = (id, kind, at) => ({
    id, kind, time: '10:00', pendingPreviewReply: { id: id + 100, at, time: '10:01', text: 'response ' + id },
  })
  const restored = JSON.parse(JSON.stringify({
    one: [pending(1, 'me', 10), pending(2, 'me', 20)],
    two: [pending(3, 'photo', 15)],
    legacy: [{ id: 4, kind: 'me', time: '09:00', text: 'older message' }],
  }))
  assert.equal(deliverPreviewReplies(restored, 9), restored)
  const first = deliverPreviewReplies(restored, 10)
  assert.deepEqual(Array.from(first.one, msg => msg.id), [1, 2, 101])
  assert.equal(first.two, restored.two)
  const final = deliverPreviewReplies(first, 30)
  assert.deepEqual(Array.from(final.one, msg => msg.id), [1, 2, 101, 102])
  assert.deepEqual(Array.from(final.two, msg => msg.id), [3, 103])
  assert.equal(final.legacy, restored.legacy)
  assert.equal(deliverPreviewReplies(final, 40), final)
})

async function load(path,imports={}) {
  const source=(await readFile(new URL(path,import.meta.url),'utf8')).replaceAll('import.meta.env?.VITE_XIJIE_AUTH_MODE', "'preview'")
  const {outputText}=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.React}})
  const exports={}
  vm.runInNewContext(outputText,{exports,require:id=>imports[id]??require(id)})
  return exports
}
test('preview creation uses authored traits at every age, and local replies respect the current message', async () => {
  const shared='../../backend/services/people/src/profile-clues'
  const {parseStory,buildReply,AGE_OF_REL,worldWeather}=await load('../src/i18n.tsx',{[shared]:await load(shared+'.ts')})
  const source=await readFile(new URL('../src/seek.tsx',import.meta.url),'utf8')
  const ast=ts.createSourceFile('seek.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX)
  const search=(node,key)=>ts.isVariableDeclaration(node)&&node.name.getText(ast)===key ? node.initializer : ts.forEachChild(node,child=>search(child,key))
  const finish=search(ast,'finish'), age=search(ast,'readingAge');assert(finish && age)
  const js=ts.transpileModule('const readingAge = '+age.getText(ast)+'; ('+finish.getText(ast)+')()', {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText
  const buildPerson=(story,faceAge,localReading=false)=>vm.runInNewContext(js,{
    d:{story,called:'Test',realName:'',faceAge,faces:[],voice:localReading?6:0,birthday:'',years:'',place:''},tone:'quiet',relKey:'custom',custom:'',calledMe:'',
    localReading,readingVoice:'female',timbre:'bright',
    nid:()=>1,line:'',face:'',keywords:[],lang:'zh-CN',world:'courtyard',AGE_OF_REL,worldWeather,parseStory,
  })
  for(const age of ['child','elder']){
    const person=buildPerson('他通常先听我说完。\n口头禅：「慢慢来」',age)
    assert.deepEqual(Array.from(person.personality),['他通常先听我说完'])
    assert.equal(person.catchphrase,'慢慢来')
    assert.equal(person.conversationTone,'quiet')
    assert.equal(person.age,age)
    assert.equal('readingVoice' in person,false)
    const offline=buildPerson('自己的文字。',age,true)
    assert.equal(offline.readingVoice,'female')
    assert.equal(offline.voiceTimbre,'bright')
    assert.equal(offline.hasVoice,false)
    assert.deepEqual(Array.from(buildPerson('他来看过我一次。',age).personality),[])
  }
  const person={...buildPerson('只有一次经历。','adult'),memories:[{title:'PRIVATE MEMORY SENTINEL'}]}
  for(const [lang,input,expected] of [
    ['zh-CN','我本来以为工作面试砸了，结果我被录取了！','成了。真替你高兴。'],
    ['zh-CN','我面试没过，先别劝我。','嗯，你说。我听着。'],
    ['zh-CN','我刚忙完，今天真的好开心！','听你这么说，我也高兴。'],
    ['zh-CN','先别劝我，算了，我现在想听听你的建议。','好。你最想先理清哪件事？'],
    ['zh-CN','虽然还在烦，我们聊点别的吧。','好，那我们聊点别的。'],
    ['en','I was exhausted, but I got the job!','You did it. I\'m glad for you.'],
    ['en','I was stressed. Can we change the subject?', "Sure. Let's talk about something else."],
  ]) assert.equal(buildReply(lang,person,input).text,expected)
  for(const [lang,input] of [
    ['zh-CN','我没被录取。'],['zh-CN','如果我被录取了呢？'],['zh-CN','我朋友被录取了。'],
    ['zh-CN','我不想听你的建议。'],['en',"I didn't get the job."],['en','I got in trouble.'],
    ['en','He said "I got accepted."'],['en','An unrelated post.'],
  ]){
    const reply=buildReply(lang,person,input)
    assert.doesNotMatch(reply.text,/真替你高兴|glad for you|happy for you|PRIVATE MEMORY SENTINEL|嗯，你说|你最想先理清/u)
    assert.equal(reply.remember,undefined)
  }
  assert.equal(buildReply('zh-CN',person,'请记住：我喜欢周五自己做饭').remember.body,'我喜欢周五自己做饭')
  assert.equal(buildReply('zh-CN',person,'我吃过饭了。').remember,undefined)
})
