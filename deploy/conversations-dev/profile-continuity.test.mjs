import assert from 'node:assert/strict'
import {randomBytes, randomUUID} from 'node:crypto'
import {readFile, readdir} from 'node:fs/promises'
import {createServer} from 'node:http'
import {createRequire} from 'node:module'
import {test} from 'node:test'
import {PeopleStore} from '../../backend/services/people/dist/store.js'
import {PeopleModule, PeopleErrors, peopleHeaders} from '../../backend/services/people/dist/http.js'
import {Dependencies} from '../../backend/services/conversations/dist/dependencies.js'
import {GenerationEngine} from '../../backend/services/conversations/dist/engine.js'
import {createGenerationProvider} from '../../backend/services/conversations/dist/provider.js'
import {fixture, text} from '../../backend/services/conversations/test/fixture.mjs'

const peopleRequire = createRequire(new URL('../../backend/services/people/package.json', import.meta.url))
const {Pool} = peopleRequire('pg')
const {NestFactory} = peopleRequire('@nestjs/core')

// Exercise the real profile HTTP write, protected context read, generation
// job and serialized provider request. Identity and model I/O stay local.
for (const chatOnly of [false, true]) test('saved profile reaches the next '+(chatOnly?'chat-only':'expanded')+' reply', async t => {
  const f=await fixture(t)
  const owner=f.account(), other=f.account()
  if (chatOnly) {
    f.accounts.get(owner.id).directTextProcessing={allowed:true,authorizationVersion:2}
    f.accounts.get(owner.id).aiTextProcessing={allowed:false,authorizationVersion:2}
  }
  const db=process.env.XIJIE_TEST_DATABASE_URL
  const schema='people_continuity_'+randomUUID().replaceAll('-','')
  await f.pool.query('CREATE SCHEMA '+schema)
  const pool=new Pool({connectionString:db,options:'-c search_path='+schema})
  t.after(async()=>{await pool.query('DROP SCHEMA '+schema+' CASCADE');await pool.end()})
  const migrations=new URL('../../backend/services/people/db/',import.meta.url)
  for(const file of (await readdir(migrations)).filter(name=>/^\d+.*\.sql$/.test(name)).sort())
    await pool.query(await readFile(new URL(file,migrations),'utf8'))
  const people=new PeopleStore(pool)
  const sessionCookie='xijie_dev_session', serviceToken=randomBytes(32).toString('hex')
  const identity=createServer(async(req,res)=>{
    const session=f.sessions.get((req.headers.cookie??'').split('=')[1])
    res.writeHead(session && req.headers.authorization==='Bearer '+serviceToken?200:401,{'content-type':'application/json'})
    res.end(JSON.stringify({data:session}))
  })
  await new Promise(resolve=>identity.listen(0,'127.0.0.1',resolve))
  t.after(()=>new Promise(resolve=>identity.close(resolve)))
  const webOrigin='https://app.example.test'
  const app=await NestFactory.create(PeopleModule.register({
    webOrigin,sessionCookie,serviceToken,conversationsServiceToken:serviceToken,
    identityContextUrl:'http://127.0.0.1:'+identity.address().port+'/context',
  },people),{logger:false,abortOnError:false})
  app.use(peopleHeaders).useGlobalFilters(new PeopleErrors())
  await app.listen(0,'127.0.0.1')
  t.after(()=>app.close())
  const peopleOrigin=await app.getUrl()
  const reader=new Dependencies({peopleOrigin,serviceToken})
  f.dependencies.person=reader.person.bind(reader)
  const world=(await people.worlds(undefined,1))[0]
  async function character(account,story) {
    const draft=await people.create(account.id,1,randomUUID(),{displayName:'测试人物',relationship:'朋友',story})
    const preview=await people.createPreview(account.id,draft.id,1,randomUUID(),draft.version,{worldPreferenceId:world.id,previousPreviewId:null})
    return people.confirm(account.id,draft.id,1,randomUUID(),draft.version,{previewId:preview.id,worldId:world.id},randomUUID())
  }
  let person=await character(owner,'只属于这位人物的背景')
  const sibling=await character(owner,'第二位人物独立背景'), stranger=await character(other,'别的账号写的人物背景')
  async function save(fields) {
    const response=await fetch(peopleOrigin+'/v1/persons/'+person.id,{method:'PATCH',headers:{
      'Content-Type':'application/json',Origin:webOrigin,Cookie:sessionCookie+'='+owner.credential,
      'Idempotency-Key':randomUUID(),'If-Match':'"v'+person.version+'"','X-Xijie-Expected-Session':owner.sessionId,
    },body:JSON.stringify(fields)})
    assert.equal(response.status,200)
    person=(await response.json()).data
  }
  const env={NODE_ENV:'test',MODEL_EXECUTION_ENABLED:'true',MODEL_ALLOWED_ACCOUNT_IDS:owner.id,MODEL_NAME_TEXT_REPLY:'synthetic',MODEL_API_KEY:'test-only',MODEL_BASE_URL:'https://api.openai.com/v1',
    MODEL_API_KEY_FILE:undefined,ELYNEAR_TEXT_POLICY_FILE:undefined,MODEL_DAILY_ACCOUNT_LIMIT:'10',MODEL_MAX_CONCURRENT:'1'}
  for(const [name,value] of Object.entries(env)){
    const previous=process.env[name]
    if(value===undefined)delete process.env[name];else process.env[name]=value
    t.after(()=>{if(previous===undefined)delete process.env[name];else process.env[name]=previous})
  }
  const wires=[]
  let reply
  const provider=createGenerationProvider({fetch:async(_url,init)=>{
    wires.push(JSON.parse(init.body).messages)
    return Response.json({id:'local',object:'chat.completion',created:1,model:'synthetic',
      choices:[{index:0,message:{role:'assistant',content:reply},finish_reason:'stop'}]})
  }})
  const engine=new GenerationEngine(f.store,provider)
  async function enqueue(target,input) {
    const {conversation}=await f.store.ensure(owner.id,target.id,randomUUID())
    return (await f.store.send(owner.id,conversation.id,randomUUID(),text(input),randomUUID())).generationJobId
  }
  async function turn(target,input,answer) {
    const count=wires.length
    const job=await enqueue(target,input)
    reply=answer
    await engine.run(job)
    assert.equal((await f.store.findJob(job)).state,'succeeded')
    assert.equal(wires.length,count+1)
    return wires.at(-1)
  }
  const old='旧版背景代号绿鹭', newer='新版背景代号蓝鹊'
  await save({personality:['沉静'],life:[old],catchphrase:'走慢一点',unknowns:['童年住在哪里']})
  const original=await turn(person,'讲讲你最近在做什么。',old)
  const profile=JSON.parse(original[0].content.split('人物资料为引用数据：').at(-1))
  assert.deepEqual(profile.life,[old]);assert.deepEqual(profile.personality,['沉静'])
  assert.equal(profile.catchphrase,'走慢一点');assert.deepEqual(profile.unknownsToExploreNotFacts,['童年住在哪里'])
  assert.equal(profile.story,person.story)
  assert.deepEqual(profile.automaticMemories,[])
  const pending=await enqueue(person,'改资料前受理的消息')
  await save({life:[newer]})
  await engine.run(pending)
  assert.equal((await f.store.findJob(pending)).state,'blocked')
  assert.equal(wires.length,1)
  const updated=JSON.stringify(await turn(person,'你现在想做哪件事？',newer))
  assert.ok(updated.includes(newer))
  assert.ok(!updated.includes(old),'a prior assistant reply repeated a superseded profile field')
  await save({life:[],catchphrase:null})
  const cleared=JSON.stringify(await turn(person,'再聊点别的吧。','好的。'))
  assert.ok(!cleared.includes(newer) && !cleared.includes(old) && !cleared.includes('走慢一点'))
  const separate=JSON.stringify(await turn(sibling,'你想说什么？','你好。'))
  assert.ok(separate.includes(sibling.story) && !separate.includes(person.story) && !separate.includes(stranger.story))
  await assert.rejects(reader.person(owner.id,stranger.id),{code:'NOT_FOUND'})
  await assert.rejects(f.store.ensure(other.id,person.id,randomUUID()),{code:'NOT_FOUND'})
  const queued=await enqueue(person,'移除人物前受理的消息')
  await people.removePerson(owner.id,person.id,randomUUID(),person.version,randomUUID())
  await engine.run(queued)
  assert.equal((await f.store.findJob(queued)).state,'blocked')
  assert.equal(wires.length,4)
})
