import 'reflect-metadata'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import pg from 'pg'
import { NestFactory } from '@nestjs/core'
import { PeopleStore } from '../dist/store.js'
import { PeopleModule, PeopleErrors, peopleHeaders } from '../dist/http.js'
import { exportPeople, erasePeople } from '../dist/data-rights.js'
import { snapshotInput } from '../dist/keepsakes.js'

const empty = { custom: [], bookmarks: [] }
const day = { id: randomUUID(), label: '第一次看海', person: randomUUID(), monthDay: '02-29' }
test('only explicit dates and opaque bookmark pairs can be saved', () => {
  for (const patch of [{ body: 'chat' }, { custom: [day,day] }, { custom: [{ ...day, monthDay: '02-30' }] },
    { custom: [{ ...day, extra: 'text' }] }, { custom: [{ ...day, label: ' '.repeat(3) }] },
    { bookmarks: [[day.person, 'private memory']] }, { bookmarks: [[day.person, day.id, 'extra']] },
    { bookmarks: [[day.person, day.id], [day.person, day.id]] }, { bookmarks: Array(1025).fill([]) }])
    assert.throws(() => snapshotInput({ ...empty, ...patch }), { code:'INVALID_ARGUMENT' })
})

test('manual snapshots enforce the session, grant, person ownership, revisions, retries, export and erasure', async t => {
  const connectionString = process.env.XIJIE_TEST_DATABASE_URL
  assert(connectionString)
  const schema = 'keepsake_' + randomUUID().replaceAll('-', '')
  const admin = new pg.Pool({connectionString}), pool = new pg.Pool({connectionString, options:'-c search_path='+schema})
  await admin.query('CREATE SCHEMA '+schema)
  t.after(async () => { await pool.end(); await admin.query('DROP SCHEMA '+schema+' CASCADE'); await admin.end() })
  for (const file of (await readdir(new URL('../db/',import.meta.url))).filter(n=>/^\d+.*\.sql$/.test(n)).sort())
    await pool.query(await readFile(new URL('../db/'+file,import.meta.url),'utf8'))
  const store = new PeopleStore(pool), account = randomUUID(), session = randomUUID()
  const world = (await store.worlds(undefined,1))[0]
  const draft = await store.create(account,1,randomUUID(),{displayName:'合成角色',relationship:'朋友',story:'虚构资料'})
  const preview = await store.createPreview(account,draft.id,1,randomUUID(),draft.version,{worldPreferenceId:world.id,previousPreviewId:null})
  const person = await store.confirm(account,draft.id,1,randomUUID(),draft.version,{previewId:preview.id,worldId:world.id},randomUUID())
  let current = account, allowed = true
  const identity = createServer((req,res) => {
    res.setHeader('Content-Type','application/json')
    res.end(JSON.stringify({data:{accountId:current,sessionId:session,expiresAt:'2099-01-01T00:00:00Z',storyStorage:{allowed,authorizationVersion:1}}}))
  })
  await new Promise(resolve=>identity.listen(0,'127.0.0.1',resolve))
  t.after(()=>new Promise(resolve=>identity.close(resolve)))
  const config = { identityContextUrl:new URL('http://127.0.0.1:'+identity.address().port+'/internal/v1/session-context'),
    serviceToken:'a'.repeat(64), sessionCookie:'xijie_dev_session', webOrigin:'http://127.0.0.1:4444', keepsakeSync:false }
  const app = await NestFactory.create(PeopleModule.register(config,store),{logger:false})
  app.use(peopleHeaders)
  app.useGlobalFilters(new PeopleErrors())
  await app.listen(0,'127.0.0.1')
  t.after(()=>app.close())
  const url = await app.getUrl() + '/v1/person-reminders/keepsakes'
  const headers = { cookie:'xijie_dev_session='+'A'.repeat(43),'X-Xijie-Expected-Session':session,Origin:config.webOrigin,'Content-Type':'application/json' }
  const read = () => fetch(url,{ headers })
  const put = (body,version,key=randomUUID(),extra={}) => fetch(url, { method:'PUT', body:JSON.stringify(body),
    headers:{ ...headers, 'If-Match':'"v'+version+'"', 'Idempotency-Key':key, ...extra } })
  const snapshot = { custom:[{ ...day, person:person.id }], bookmarks:[[person.id, randomUUID()]] }
  assert.equal((await read()).status,404)
  config.keepsakeSync = true
  assert.equal((await read()).headers.get('ETag'),'"v1"')
  assert.equal((await put(snapshot,1,randomUUID(),{Origin:'https://wrong.test'})).status,403)
  assert.equal((await put(snapshot,1,randomUUID(),{'X-Xijie-Expected-Session':randomUUID()})).status,401)
  assert.equal((await put(snapshot,1,randomUUID(),{'X-Xijie-Expected-Session':''})).status,400)
  const key = randomUUID()
  for (const r of await Promise.all([put(snapshot,1,key),put(snapshot,1,key)])) {
    assert.equal(r.status,200)
    assert.deepEqual((await r.json()).data, { ...snapshot, version:2, canSave:true })
  }
  assert.equal((await put(empty,1,key)).status,409)
  assert.equal((await put(empty,1)).status,409)
  assert.deepEqual((await exportPeople(pool,account,'account_data')).data.keepsakes,snapshot)
  current = randomUUID()
  assert.equal((await put(snapshot,1)).status,404)
  assert.deepEqual((await (await read()).json()).data,{ ...empty,version:1,canSave:true })
  current = account
  allowed = false
  assert.equal((await put(snapshot,2)).status,403)
  assert.equal((await put(empty,2)).status,200)
  allowed = true
  assert.equal((await put(snapshot,3)).status,200)
  await store.removePerson(account,person.id,randomUUID(),person.version,randomUUID())
  assert.deepEqual((await (await read()).json()).data,{ ...empty,version:5,canSave:true })
  assert.equal((await put(snapshot,5)).status,404)
  await erasePeople(pool,account,randomUUID())
  assert.equal((await pool.query('SELECT * FROM person_keepsakes')).rowCount,0)
  assert.equal((await put(empty,1)).status,404)
})
