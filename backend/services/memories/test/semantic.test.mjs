import assert from 'node:assert/strict'
import {test} from 'node:test'
import {readFile} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {fixture,input} from './automatic-fixture.mjs'
import {MemoryStore} from '../dist/store.js'
import {AutomaticMemoryStore} from '../dist/automatic-store.js'
import {AutomaticMemoryEngine} from '../dist/automatic-engine.js'
import {SemanticRecall,selectContext,embeddingModel} from '../dist/semantic.js'

const db = {skip: process.env.XIJIE_TEST_PGVECTOR !== '1'}
const real = {skip: !!db.skip || process.env.XIJIE_TEST_ENCODER !== '1'}
const vector = n => Array.from({length:384},(_,i)=>Number(n===i))
const mock = (t,fn) => t.mock.method(globalThis,'fetch',async(url,init)=>{
  assert.equal(url,'http://127.0.0.1:53149/embed')
  assert.equal(init.redirect,'error')
  const {kind,texts}=JSON.parse(init.body)
  return Response.json({model:embeddingModel,vectors:await fn(kind,texts)})
})
async function setup(t) {
  const f=await fixture(t)
  await f.pool.query(await readFile(new URL('../db/semantic/001_person_index.sql',import.meta.url),'utf8'))
  const index=new SemanticRecall(f.pool)
  await index.ready()
  const store=new MemoryStore(f.pool,f.dependencies,undefined,index)
  const save=(a,text,title='生活')=>store.create(a.id,a.person.id,randomUUID(),{...input(text),title})
  const search=async(a,q)=>(await store.context(a.id,a.person.id,q)).memories
  const indexed=async()=>(await f.pool.query('SELECT source_id, source_version, model FROM memory_semantic_index ORDER BY source_id')).rows
  return {...f,store,index,save,search,indexed}
}

test('explicit matches survive a full result set with both a preference and an open topic',()=>{
  const rows=Array.from({length:12},(_,n)=>({id:String(n),version:1,body:'无关内容'}))
  rows[10].body='我希望你先听我说完，不要急着给建议。'
  rows[11].body='我还在等摄影比赛的结果。'
  const hits=[{...rows[9],similarity:1},{...rows[6],version:2,similarity:1}]
  const chosen=selectContext(rows,hits,8,r=>Number(r.id)<8?85:0,r=>r.body,4,'摄影比赛')
  assert.equal(chosen.length,8)
  assert.equal(chosen[0].id,'0')
  assert.ok(chosen.includes(rows[10]) && chosen.includes(rows[11]))
  assert.ok(!chosen.includes(rows[9]))
  const flat=rows.map((r,i)=>({...r,similarity:0.865-i*0.0001}))
  for (const q of ['晚上好','今天外面飘着雪']) {
    assert.deepEqual(selectContext(rows,flat,8,()=>0,r=>r.body,4,q),[rows[10]])
  }
})

test('cold fallback, hybrid ordering, scope isolation, edit, removal and account erasure',db,async t=>{
  const f=await setup(t),a=f.account(),b=f.account(),c={...a,person:{...a.person,id:randomUUID()}}
  f.people.set(c.person.id,c.person)
  const match=await f.save(a,'秋天捡到的金色树叶')
  for(let i=0;i<6;i++)await f.save(a,'日记 '+i)
  const foreign=await f.save(b,'秘密甲'),sibling=await f.save(c,'秘密乙')
  const calls=mock(t,async(kind,texts)=>texts.map(text=>vector(kind==='query'||text.includes('金色')?0:1)))
  assert.ok(!(await f.search(a,'枫林')).some(m=>m.id===match.id))
  await f.index.idle()
  assert.equal((await f.indexed()).length,7)
  assert.ok(!JSON.stringify(calls.mock.calls.map(c=>c.arguments)).includes('秘密'))
  const result=await f.search(a,'枫林')
  assert.equal(result[0].id,match.id)
  assert.ok(!result.some(m=>m.id===foreign.id||m.id===sibling.id))
  assert.deepEqual(Object.keys(result[0]).sort(),['body','id','title','version'])
  assert.equal((await f.search(a,'日记 5'))[0].body,'日记 5')
  await f.index.idle()
  const changed=await f.store.patch(a.id,a.person.id,match.id,randomUUID(),match.version,{body:'新的原文'})
  assert.ok(!(await f.indexed()).some(r=>r.source_id===match.id))
  await f.search(a,'新的原文');await f.index.idle()
  assert.equal((await f.indexed()).find(r=>r.source_id===match.id).source_version,changed.version)
  await f.store.remove(a.id,a.person.id,changed.id,randomUUID(),changed.version)
  assert.ok(!(await f.indexed()).some(r=>r.source_id===match.id))
  await f.pool.query('DELETE FROM memories WHERE account_id=$1',[a.id])
  assert.deepEqual(await f.indexed(),[])
})

test('a stalled refresh cannot hold the next reply or restore a deleted fact',db,async t=>{
  const f=await setup(t),a=f.account()
  const old=await f.save(a,'稻田里的小狗')
  const keep=await f.save(a,'海边散步')
  let release,stall=false
  const gate=new Promise(resolve=>{release=resolve})
  mock(t,async(kind,texts)=>{
    if(kind==='passage'&&stall)await gate
    return texts.map(()=>vector(0))
  })
  await f.search(a,'海边');await f.index.idle()
  const edited=await f.store.patch(a.id,a.person.id,old.id,randomUUID(),old.version,{body:'稻田里的风车'})
  stall=true
  let timer
  try {
    const result=await Promise.race([f.search(a,'海边散步'),
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('stalled refresh blocked search')),1800)})])
    assert.equal(result[0].id,keep.id)
    await f.store.remove(a.id,a.person.id,edited.id,randomUUID(),edited.version)
  } finally {
    clearTimeout(timer);release();await f.index.idle()
  }
  assert.deepEqual((await f.indexed()).map(row=>row.source_id),[keep.id])
})

test('a first-person quotation from a saved reply cannot label the user’s own preference',async t=>{
  const f=await fixture(t),a=f.account()
  const text='我希望你先听我说完，不要急着给建议。'
  const source=f.source(a)
  const copy=await f.store.create(a.id,a.person.id,randomUUID(),{...input(text),sourceMessageId:source.id,sourceMessageVersion:1})
  const original=await f.store.create(a.id,a.person.id,randomUUID(),input(text))
  const rows=(await f.store.context(a.id,a.person.id,text)).memories
  assert.equal(rows.find(m=>m.id===copy.id).userPreference,undefined)
  assert.equal(rows.find(m=>m.id===original.id).userPreference,'listen')
})

test('revocation during query encoding fails closed for only that account',db,async t=>{
  const f=await setup(t),a=f.account(),b=f.account()
  await f.save(a,'晴天')
  await f.save(b,'海边')
  let queries=0
  mock(t,async(kind,texts)=>{
    if(kind==='query' && ++queries===1)f.accounts.get(a.id).aiTextProcessing.allowed=false
    return texts.map(()=>vector(0))
  })
  await f.search(a,'甲');await f.search(b,'乙');await f.index.idle()
  await assert.rejects(f.search(a,'甲'),{code:'SOURCE_CHANGED'})
  await f.search(b,'乙');await f.index.idle()
  assert.equal(queries,2)
})

test('no indexing without the grant, after revocation in flight or after a concurrent edit',db,async t=>{
  const f=await setup(t),a=f.account(),account=f.accounts.get(a.id)
  const m=await f.save(a,'初始资料')
  let calls=0
  mock(t,async(kind,texts)=>{
    calls++
    if(calls===1)account.aiTextProcessing.allowed=false
    if(calls===2)await f.store.patch(a.id,a.person.id,m.id,randomUUID(),1,{body:'修改后的内容'})
    return texts.map(()=>vector(0))
  })
  account.aiTextProcessing.allowed=false
  await f.search(a,'初始');await f.index.idle()
  assert.equal(calls,0)
  for(const v of [2,3]){
    account.aiTextProcessing={allowed:true,authorizationVersion:v}
    await f.search(a,'初始');await f.index.idle()
    assert.deepEqual(await f.indexed(),[])
  }
  assert.equal(calls,2)
})

test('malformed vectors do not break an exact lookup or write a partial index',db,async t=>{
  const f=await setup(t),a=f.account()
  const entry=await f.save(a,'杭州之行')
  mock(t,async()=>[[0,1]])
  assert.equal((await f.search(a,'杭州之行'))[0].id,entry.id)
  await f.index.idle()
  assert.deepEqual(await f.indexed(),[])
  assert.equal((await f.search(a,'杭州之行'))[0].id,entry.id)
})

test('automatic memory uses corrected wording only, revalidates sources and drops withdrawn embeddings',db,async t=>{
  const f=await setup(t),a=f.account()
  const store=new AutomaticMemoryStore(f.pool,f.dependencies,{async send(){}},f.index)
  const m={id:randomUUID(),accountId:a.id,personId:a.person.id,conversationId:randomUUID(),version:1,
    createdAt:new Date().toISOString(),sequence:'1',text:'我喜欢蓝色。',aiAuthorizationVersion:1,context:[]}
  f.dependencies.automaticMessage=async()=>structuredClone(m)
  f.dependencies.validAutomaticRefs=async(_aid,_pid,refs)=>refs.filter(r=>r.id===m.id&&r.version===m.version)
  const {jobId}=await store.ingest('conversations',{eventId:randomUUID(),accountId:a.id,personId:a.person.id,
    sourceKind:'message',sourceId:m.id,sourceVersion:1,change:'upsert',occurredAt:m.createdAt})
  const job=await store.findJob(jobId)
  await new AutomaticMemoryEngine(store,{async generate(){return {facts:[
    {topic:'偏好',body:m.text,evidence:m.text,timeDescription:'',supersedes:[]}]}}})
    .run({jobId,dispatchId:job.dispatch_id,dispatchGeneration:job.dispatch_generation})
  const passages=[]
  mock(t,async(kind,texts)=>{if(kind==='passage')passages.push(...texts);return texts.map(()=>vector(1))})
  const search=()=>store.context(a.id,a.person.id,'颜色')
  assert.deepEqual(await search(),[])
  await f.index.idle()
  assert.equal((await f.indexed()).length,1)
  const [entry]=await search()
  await store.control(a.id,a.person.id,entry.id,randomUUID(),1,{body:'我最喜欢绿色。',topic:'颜色'})
  assert.deepEqual(await f.indexed(),[])
  assert.equal((await search())[0].body,'我最喜欢绿色。')
  await f.index.idle()
  assert.deepEqual(passages,['偏好\n我喜欢蓝色。','颜色\n我最喜欢绿色。'])
  m.version++
  assert.deepEqual(await search(),[])
  await f.index.idle()
  m.version--
  await store.control(a.id,a.person.id,entry.id,randomUUID(),2)
  assert.deepEqual(await f.indexed(),[])
  assert.deepEqual(await search(),[])
  await f.index.idle()
})

test('real multilingual encoder and pgvector retrieve an older Chinese memory for an English question',real,async t=>{
  const f=await setup(t),a=f.account()
  const target=await f.save(a,'我们在海边收养了一只小猫，给它取名叫米糕。','那只小动物')
  for(const line of ['我在准备下周的展览。','下班路上买了面包。','我今天去上钢琴课。','傍晚在河边散步。','明天我要去上海出差。','刚刚看了一场电影。'])await f.save(a,line)
  const q='What did we name the kitten we adopted by the sea?'
  assert.ok(!(await f.search(a,q)).some(x=>x.id===target.id))
  await f.index.idle()
  assert.equal((await f.indexed()).length,7)
  const result=await f.search(a,q)
  await f.index.idle()
  assert.equal(result[0].id,target.id)
  const corrected=await f.store.patch(a.id,a.person.id,target.id,randomUUID(),target.version,
    {body:'我们在海边收养了一只小猫，给它取名叫青橙。'})
  const first=await f.search(a,'我们在海边收养的那只小猫叫什么名字？请只说名字。')
  await f.index.idle()
  assert.equal(first[0]?.id,target.id)
  assert.equal(first[0]?.version,corrected.version)
  assert.equal(first[0]?.body,corrected.body)
})
