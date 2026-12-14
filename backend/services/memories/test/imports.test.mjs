import 'reflect-metadata'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {NestFactory} from '@nestjs/core'
import {fixture,input} from './fixture.mjs'
import {MemoryImports,memoryImportInput} from '../dist/imports.js'
import {backgroundExcerpt} from '../dist/background-excerpt.js'
import {ReferralQualification} from '../dist/referrals.js'
import {MemoryDataRights} from '../dist/data-rights.js'
import {MemoriesModule,MemoryErrors,memoryHeaders} from '../dist/http.js'
const batch=()=>({batchId:randomUUID(),sourceSha256:'a'.repeat(64),items:[{itemId:randomUUID(),title:'合成导入A',body:'文件里的原文。'},{itemId:randomUUID(),title:'合成导入B',body:'另一段原文。'}]})
test('private conversation context immediately resolves a relevant passage of confirmed background text',async t=>{
 const f=await fixture(t),a=f.account(),b=f.account(),imports=new MemoryImports(f.store)
 const secondPerson={...a.person,id:randomUUID()};f.people.set(secondPerson.id,secondPerson)
 const padding='窗边有一排安静的椅子。🪴'.repeat(180)
 const intro='开场安排在蓝色大厅。'
 const middle='The observatory passphrase is Alpine Finch. '+'夜间巡查照明。'.repeat(140)+'本段到此为止。'
 const ending='归还望远镜的地点是银杏渡口。'
 const long=[intro,padding,middle,padding,ending].join('\n')
 const save=(user,person,texts)=>imports.create(user,person,randomUUID(),1,{...batch(),
    items:texts.map(body=>({itemId:randomUUID(),title:'活动记录',body}))})
 await save(a.id,a.person.id,['更早的文件内容'])
 const {items:[first,second]}=await save(a.id,a.person.id,['本次导入的第一篇。',long])
 await save(a.id,secondPerson.id,['第二位人物的独立文件。'])
 await save(b.id,b.person.id,['另一个账号的私人文件。'])
 const context=async query=>(await f.store.context(a.id,a.person.id,query)).memories
 for (const [query,sentence] of [['开场安排',intro],['What is the observatory passphrase?','The observatory passphrase is Alpine Finch.'],['归还望远镜的地点是哪里？',ending]]) {
   const result=(await context(query)).find(r=>r.id===second.memoryId)
   assert.equal(result?.body,sentence,query)
   assert.ok(long.includes(result.body) && [...result.body].length<=1200 && !/\p{Surrogate}/u.test(result.body))
 }
 // An explicit reference follows the current person's actual latest import
 // receipt and its original item order, regardless of newer manual memories.
 const manual=await f.store.create(a.id,a.person.id,randomUUID(),input(padding+'\nThe coordinator is Arwen Birch.'))
 assert.ok((await context('who is the coordinator')).find(r=>r.id===manual.id).body.includes('Arwen Birch'))
 const firstQuestion='刚刚导入的资料开头写了什么？',lastQuestion='What is the last paragraph of the document I just imported?'
 assert.deepEqual((await context(firstQuestion)).map(r=>[r.id,r.body]),[[first.memoryId,'本次导入的第一篇。']])
 assert.deepEqual((await context(lastQuestion)).map(r=>r.id),[second.memoryId])
 assert.ok((await context(lastQuestion))[0].body.endsWith(ending))
 assert.deepEqual(await context('最后一段说了什么？'),[])
 assert.deepEqual(await context('他刚导入的资料结尾写了什么？'),[])
 await assert.rejects(f.store.context(b.id,a.person.id,lastQuestion),{status:404})
 assert.deepEqual((await f.store.context(a.id,secondPerson.id,lastQuestion)).memories.map(r=>r.body),['第二位人物的独立文件。'])
 f.accounts.get(a.id).aiTextProcessing.allowed=false
 await assert.rejects(context(lastQuestion),{code:'AI_PERMISSION_REQUIRED'})
 f.accounts.get(a.id).aiTextProcessing.allowed=true
 const newEnd='归还望远镜的地点改为桃树码头。'
 const updated=await f.store.patch(a.id,a.person.id,second.memoryId,randomUUID(),1,{body:long.replace(ending,newEnd)})
 const current=(await context(lastQuestion))[0]
 assert.equal(current.version,updated.version);assert.ok(current.body.endsWith(newEnd)&&!current.body.includes(ending))
 await f.store.remove(a.id,a.person.id,second.memoryId,randomUUID(),updated.version)
 assert.deepEqual(await context(lastQuestion),[])
 assert.ok(!(await context('归还望远镜')).some(r=>r.id===second.memoryId))
 f.accounts.get(a.id).storyStorage.allowed=false
 await assert.rejects(context(firstQuestion),{status:403})
})
test('chat supplies only the records relevant to the actual questions, including distinct topics and older details',async t=>{
 const f=await fixture(t),a=f.account()
 const save=async(title,body)=>(await f.store.create(a.id,a.person.id,randomUUID(),{...input(body),title})).id
 const pass=await save('排练手记','南侧排练室的开门暗号是银杏七号。')
 const meeting=await save('约定','我把这周碰头的地方叫作松针邮局。')
 const key=await save('画室备用钥匙','画室的备用钥匙平时放在蓝瓷糖罐里。钥匙上挂着一枚云雀形状的铜牌。')
 const cover=await save('值班记录','画室值班本封面的图案名叫杉影格。')
 await save('你好','你好是那封信的开头。后来海边的房子改建了。')
 const ids=async(q)=>(await f.store.context(a.id,a.person.id,q)).memories.map(row=>row.id).sort()
 for(const q of ['给刚烤好的柠檬蛋糕写一句菜单介绍。','那后来呢？','你好！','我今天有点累。'])
   assert.deepEqual(await ids(q),[],q)
 assert.deepEqual(await ids('说回南侧排练室，开门暗号到底是什么？'),[pass])
 assert.deepEqual(await ids('我把这周碰头的地方叫作松针邮局。画室的备用钥匙放哪里了？'),[key])
 assert.deepEqual(await ids('我把这周碰头的地方叫作松针邮局。画室的备用钥匙放哪里了'),[key])
 assert.deepEqual(await ids('那上面挂着的铜牌是什么形状的？'),[key])
 assert.deepEqual(await ids('那上面挂着的铜牌是什么形状的'),[key])
 const excerpt=async(q)=>(await f.store.context(a.id,a.person.id,q)).memories.find(row=>row.id===key)?.body
 assert.equal(await excerpt('我给集合点起了名字。画室的备用钥匙放哪里了？'),'画室的备用钥匙平时放在蓝瓷糖罐里。')
 assert.equal(await excerpt('那上面挂着的铜牌是什么形状的'),'钥匙上挂着一枚云雀形状的铜牌。')
 assert.deepEqual(await ids('回到这周的安排，我给碰头的地方取了什么名，画室的备用钥匙又放在哪里？'),[key,meeting].sort())
 assert.deepEqual(await ids('画室值班本封面的图案叫什么名字？'),[cover])
 await f.store.remove(a.id,a.person.id,cover,randomUUID(),1)
 assert.deepEqual(await ids('画室值班本封面的图案叫什么名字？'),[])
 assert.ok((await ids('')).length>0)
})
test('single and compound questions quote the requested attributes, retaining antecedents, qualifications and explicit full text',()=>{
 const where='The spare studio key is kept in a blue jar.',tag='The brass tag is shaped like a lark.'
 const noise='The workshop lights are green.'
 const body=[where,noise,tag].join(' ')
 assert.equal(backgroundExcerpt(body,'Where is the spare studio key?'),where)
 assert.equal(backgroundExcerpt(body,'What shape is the brass tag?'),tag)
 assert.equal(backgroundExcerpt(body,'Where is the spare studio key and what shape is the brass tag?'),where+'\n'+tag)
 assert.equal(backgroundExcerpt(body,'Please read the entire document about the spare studio key.'),body)
 const context='画室有一把备用钥匙。它平时放在蓝瓷糖罐里。隔壁周三不营业。'
 assert.equal(backgroundExcerpt(context,'画室的备用钥匙放哪里了'),'画室有一把备用钥匙。\n它平时放在蓝瓷糖罐里。')
 const negative='画室的备用钥匙不在前台。更正，钥匙已经放回前台了。灯罩是蓝色。'
 assert.equal(backgroundExcerpt(negative,'画室的备用钥匙在哪儿？'),'画室的备用钥匙不在前台。\n更正，钥匙已经放回前台了。')
})
test('memory imports commit one atomic, permanently idempotent batch, retain provenance and never award referral qualification',async t=>{
 const f=await fixture(t),a=f.account(),b=f.account(),imports=new MemoryImports(f.store),value=memoryImportInput(batch()),key=randomUUID()
 const result=await imports.create(a.id,a.person.id,key,1,value);assert.equal(result.itemCount,2);assert(result.items.every(v=>v.status==='active'))
 assert.deepEqual(await imports.create(a.id,a.person.id,key,1,value),result)
 assert.equal((await f.pool.query("SELECT 1 FROM memories WHERE account_id=$1 AND origin='import'",[a.id])).rowCount,2)
 const events=(await f.pool.query("SELECT payload FROM outbox_events WHERE account_id=$1 AND type='MemoryConfirmed.v1'",[a.id])).rows;assert.equal(events.length,2);assert(events.every(v=>v.payload.origin==='import'&&v.payload.qualifiesForReferral===false&&v.payload.echoAiAuthorizationVersion===0))
 assert.equal((await new ReferralQualification(f.store).get(a.id)).qualification,null)
 await assert.rejects(imports.create(b.id,a.person.id,randomUUID(),1,value),{code:'NOT_FOUND'})
 await assert.rejects(imports.create(a.id,a.person.id,key,1,{...value,sourceSha256:'b'.repeat(64)}),{code:'IDEMPOTENCY_CONFLICT'})
 await assert.rejects(imports.create(a.id,a.person.id,randomUUID(),1,value),{code:'IDEMPOTENCY_CONFLICT'})
 await assert.rejects(imports.create(a.id,a.person.id,randomUUID(),2,batch()),{code:'VERSION_CONFLICT'})
 const removed=result.items[0];await f.store.remove(a.id,a.person.id,removed.memoryId,randomUUID(),1)
 const replay=await imports.create(a.id,a.person.id,key,1,value);assert.equal(replay.items[0].status,'removed');assert.equal(replay.items[0].version,2);assert.equal((await f.store.list(a.id,a.person.id,undefined,100,true)).length,1)
 await f.pool.query("UPDATE memory_commands SET expires_at=clock_timestamp()-interval '1second',created_at=clock_timestamp()-interval '2seconds' WHERE account_id=$1",[a.id]);await f.store.sweepCommands();assert.deepEqual(await imports.create(a.id,a.person.id,key,1,value),replay)
 await assert.rejects(f.pool.query('UPDATE memory_import_batches SET item_count=1 WHERE account_id=$1',[a.id]),{code:'23514'})
 await assert.rejects(f.pool.query('DELETE FROM memory_import_items WHERE account_id=$1',[a.id]),{code:'23514'})
 await f.store.create(a.id,a.person.id,randomUUID(),input('真正手动珍藏之后才有邀请资格'))
 assert.equal((await new ReferralQualification(f.store).get(a.id)).qualification.origin,'manual')
})
test('an item/event failure rolls back the entire import, cursor, receipt and no native orphan import can commit',async t=>{
 const f=await fixture(t),a=f.account(),imports=new MemoryImports(f.store),value=batch();value.items[1].title='Forcefail'
 await f.pool.query("CREATE FUNCTION import_test_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.title='Forcefail' THEN RAISE EXCEPTION 'isolated failure'; END IF; RETURN NEW; END; $$; CREATE TRIGGER import_test_fail BEFORE INSERT ON memories FOR EACH ROW EXECUTE FUNCTION import_test_fail()")
 await assert.rejects(imports.create(a.id,a.person.id,randomUUID(),1,value));for(const table of ['memories','memory_import_batches','memory_import_items','outbox_events','memory_account_cursors'])assert.equal((await f.pool.query('SELECT 1 FROM '+table+' WHERE account_id=$1',[a.id])).rowCount,0,table)
 await f.pool.query('DROP TRIGGER import_test_fail ON memories; DROP FUNCTION import_test_fail()')
 const okay=await imports.create(a.id,a.person.id,randomUUID(),1,batch());assert.equal(okay.itemCount,2)
 await assert.rejects(f.pool.query("INSERT INTO memories(account_id,person_id,client_memory_id,request_hash,confirmed_seq,title,body,origin,created_at,confirmed_at,updated_at) VALUES($1,$2,$3,$4,100,'orphan','orphan','import',now(),now(),now())",[a.id,a.person.id,randomUUID(),'c'.repeat(64)]),{code:'23514'})
})

test('a person change during the committed import withholds stale acknowledgement and retries only the accepted batch',async t=>{
 const f=await fixture(t),a=f.account(),imports=new MemoryImports(f.store),value=batch(),key=randomUUID(),original=f.dependencies.person;let reads=0
 f.dependencies.person=async(...args)=>{if(++reads===3)f.people.get(a.person.id).version=2;return original(...args)}
 await assert.rejects(imports.create(a.id,a.person.id,key,1,value),{code:'SOURCE_CHANGED'})
 assert.equal((await f.pool.query('SELECT 1 FROM memories WHERE account_id=$1',[a.id])).rowCount,2)
 const retry=await imports.create(a.id,a.person.id,key,1,value);assert.equal(retry.itemCount,2);assert.equal((await f.pool.query('SELECT 1 FROM memories WHERE account_id=$1',[a.id])).rowCount,2)
})
test('import parsing and HTTP require exact bounded originals, account session, origin and person version',async t=>{
 for(const change of [{items:[]},{items:Array.from({length:51},()=>({itemId:randomUUID(),title:'t',body:'b'}))},{sourceSha256:'fake'},{other:1},{items:[{itemId:randomUUID(),title:'t',body:'\ud800'}]},{items:[{itemId:randomUUID(),title:'t'.repeat(121),body:'b'}]}])assert.throws(()=>memoryImportInput({...batch(),...change}),{code:'INVALID_ARGUMENT'})
 const f=await fixture(t),a=f.account(),value=batch(),app=await NestFactory.create(MemoriesModule.register({webOrigin:'http://localhost:4444',serviceToken:'a'.repeat(64)},f.store),{logger:false});app.use(memoryHeaders);app.useGlobalFilters(new MemoryErrors());await app.listen(0,'127.0.0.1');t.after(()=>app.close());const base=await app.getUrl(),path='/v1/persons/'+a.person.id+'/memory-imports',headers={cookie:a.cookie,Origin:'http://localhost:4444','Content-Type':'application/json','X-Xijie-Expected-Session':a.sid,'Idempotency-Key':randomUUID(),'If-Match':'"v1"'}
 let r=await fetch(base+path,{method:'POST',headers,body:JSON.stringify(value)});assert.equal(r.status,200);const first=(await r.json()).data;assert.equal(first.itemCount,2)
 r=await fetch(base+path,{method:'POST',headers,body:JSON.stringify(value)});assert.equal(r.status,200);assert.deepEqual((await r.json()).data,first)
 r=await fetch(base+path,{method:'POST',headers:{...headers,Origin:'https://wrong.test'},body:JSON.stringify(value)});assert.equal(r.status,403)
 const noExpected={...headers};delete noExpected['X-Xijie-Expected-Session'];r=await fetch(base+path,{method:'POST',headers:noExpected,body:JSON.stringify(value)});assert.equal(r.status,400)
 const noMatch={...headers};delete noMatch['If-Match'];r=await fetch(base+path,{method:'POST',headers:noMatch,body:JSON.stringify(value)});assert.equal(r.status,428)
 f.accounts.get(a.id).storyStorage.allowed=false;r=await fetch(base+path,{method:'POST',headers,body:JSON.stringify(value)});assert.equal(r.status,403)
})
test('import receipts join export and erasure; removed persons and delayed import writes remain fenced',async t=>{
 const f=await fixture(t),a=f.account(),imports=new MemoryImports(f.store),value=batch();await imports.create(a.id,a.person.id,randomUUID(),1,value)
 const requests=new Map(),rid=randomUUID(),rights=new MemoryDataRights(f.pool,f.dependencies);f.dependencies.dataRequest=async id=>requests.get(id)
 requests.set(rid,{requestId:rid,accountId:a.id,kind:'export',scope:'account_data',status:'processing',accountStatus:'active',accountAccessVersion:1})
 const exported=await rights.export(a.id,rid,'account_data');assert.equal(exported.data.importReceipts[0].batchId,value.batchId);assert(exported.data.memories.every(v=>v.origin==='import'))
 const erasure=randomUUID();requests.set(erasure,{requestId:erasure,accountId:a.id,kind:'delete_account',scope:'account_data',status:'processing',accountStatus:'deletion_pending',accountAccessVersion:2});await rights.erase(a.id,erasure)
 for(const table of ['memories','memory_import_batches','memory_import_items'])assert.equal((await f.pool.query('SELECT 1 FROM '+table+' WHERE account_id=$1',[a.id])).rowCount,0)
 await assert.rejects(imports.create(a.id,a.person.id,randomUUID(),1,batch()),e=>e.code==='42501'||e.code==='NOT_FOUND')
 const other=f.account();f.people.get(other.person.id).status='removed';await assert.rejects(imports.create(other.id,other.person.id,randomUUID(),1,batch()),{code:'NOT_FOUND'})
})
