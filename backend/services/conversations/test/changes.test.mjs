import 'reflect-metadata'
import { strict as assert } from 'node:assert'
import { randomBytes, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { NestFactory } from '@nestjs/core'
import { ConversationChanges } from '../dist/changes.js'
import { GenerationEngine } from '../dist/engine.js'
import { ConversationsModule, ConversationErrors, conversationHeaders } from '../dist/http.js'
import { fixture, text, eventually, sleep } from './fixture.mjs'

async function exercise(t, work) {
  const f = await fixture(t)
  const config = {webOrigin:'http://localhost', serviceToken:randomBytes(32).toString('hex'), queueSchema:f.queueSchema}
  const app = await NestFactory.create(ConversationsModule.register(config, f.store), {logger:false})
  app.use(conversationHeaders)
  app.useGlobalFilters(new ConversationErrors())
  await app.listen(0, '127.0.0.1')
  const hub = app.get(ConversationChanges)
  const url = await app.getUrl() + '/v1/conversations/changes'
  const controllers = []
  const get = async (owner, params = '', headers = {}) => {
    const ctl = new AbortController()
    controllers.push(ctl)
    const response = await fetch(url + params, {signal:ctl.signal, headers: {
      Cookie: 'xijie_dev_session=' + owner.credential,
      'X-Xijie-Expected-Session':owner.sessionId, ...headers,
    }})
    return {response, ctl}
  }
  async function open(owner) {
    const {response, ctl} = await get(owner)
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type'), /^text\/event-stream/)
    assert.match(response.headers.get('cache-control'), /no-store/)
    const events = [], state = {done:false, error:null}
    const read = async () => {
      let buffer = ''
      try {
        for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
          buffer += chunk
          while (buffer.includes('\n\n')) {
            const boundary = buffer.indexOf('\n\n')
            const frame = buffer.slice(0, boundary)
            buffer = buffer.slice(boundary+2)
            assert.match(frame, /^data: \{"type":"(?:ready|messages|reset|jobs|ping|letters|calls|revoked)"\}$/)
            events.push(JSON.parse(frame.slice(6)).type)
          }
        }
        assert.equal(buffer, '')
      } catch (error) {
        if (!ctl.signal.aborted) state.error = error
      } finally { state.done = true }
    }
    void read()
    const take = async (...expected) => {
      await eventually(() => events.length >= expected.length || state.done)
      if (state.error) throw state.error
      assert.deepEqual(events.splice(0, expected.length).sort(), expected.sort())
    }
    await take('ready')
    return {events, take, stop:() => ctl.abort(), ended:async () => {
      await eventually(() => state.done)
      if (state.error) throw state.error
      assert.deepEqual(events, [])
    }}
  }
  async function migrate() {
    for (const file of ['026_chat_voice_messages','027_conversation_changes']) {
      await f.pool.query(await readFile(new URL('../db/'+file+'.sql', import.meta.url), 'utf8'))
    }
  }
  try { await work({f,hub,get,open,migrate}) }
  finally {
    for (const controller of controllers) controller.abort()
    await app.close()
  }
}

test('no stream without session, grant and migration; stream degrades on listener failure and recovers', t => exercise(t, async ({f,hub,get,migrate,open}) => {
  const a = f.account(), b = f.account()
  assert.equal((await get(a,'',{'X-Xijie-Expected-Session':''})).response.status,400)
  assert.equal((await get(a,'?accountId='+b.id)).response.status,400)
  assert.equal((await get(a,'',{'X-Xijie-Expected-Session':b.sessionId})).response.status,401)
  assert.equal((await get(a,'',{Origin:'https://invalid.test'})).response.status,403)
  assert.equal((await get(a)).response.status,503)
  assert.equal(hub.client,undefined)
  await migrate()
  f.sessions.get(b.credential).storyStorage = {allowed:false,authorizationVersion:2}
  assert.equal((await get(b)).response.status,403)
  const s = await open(a)
  const connection = hub.client
  await hub.heartbeat(connection)
  await s.take('ping')
  await connection.query('UNLISTEN *')
  await hub.heartbeat(connection)
  await s.ended()
  assert.equal(hub.client,undefined)
  const recovered = await open(a)
  assert.notEqual(hub.client,connection)
  recovered.stop()
  await eventually(() => !hub.client)
}))

test('committed UI hints are account-scoped, coalesced and content-free; read receipts differ from edits and removals', t => exercise(t, async ({f,hub,migrate,open}) => {
  await migrate()
  const a = f.account(), b = f.account()
  const {conversation:{id}} = await f.store.ensure(a.id, a.person.id, randomUUID())
  const [s, peer, other] = await Promise.all([open(a),open(a),open(b)])
  const connection = hub.client
  const first = await f.store.send(a.id,id,randomUUID(),text('First synthetic message'),randomUUID())
  await s.take('messages')
  await peer.take('messages')
  peer.stop()
  await eventually(() => [...hub.subscriptions.values()].every(set => set.size===1))
  const engine = new GenerationEngine(f.store,{async generate(){ return {text:'Synthetic response'} }})
  await engine.run(first.generationJobId)
  await s.take('messages','jobs')
  const reply = (await f.store.getJob(a.id,first.generationJobId)).replyIds[0]
  await f.store.markRepliesRead(a.id,id,[reply])
  await s.take('messages')
  const db = await f.pool.connect()
  try {
    await db.query('BEGIN')
    await db.query('UPDATE messages SET removed_at=clock_timestamp() WHERE id=$1',[reply])
    await db.query('ROLLBACK')
  } finally { db.release() }
  await sleep(100)
  assert.deepEqual(s.events,[])
  await f.pool.query("UPDATE messages SET reply_seen=false,text='changed' WHERE id=$1",[reply])
  await s.take('reset')
  await f.pool.query('UPDATE messages SET removed_at=clock_timestamp(), version=version+1 WHERE id=$1',[reply])
  await s.take('reset')
  const second = await f.store.send(a.id,id,randomUUID(),text('Synthetic pending reply'),randomUUID())
  await s.take('messages')
  await f.pool.query("UPDATE generation_jobs SET state='failed',failure_code='SYNTHETIC_ERROR' WHERE id=$1",[second.generationJobId])
  await s.take('jobs')
  await f.pool.query("UPDATE generation_jobs SET state='queued',failure_code=null WHERE id=$1",[second.generationJobId])
  await s.take('jobs')
  await hub.heartbeat(connection)
  await other.take('ping')
  await s.take('ping')
  assert.equal(hub.client,connection)
  s.stop()
  other.stop()
  await eventually(() => !hub.client && !hub.subscriptions.size)
}))

test('letter and call changes reach authorized subscribers; withdrawal, session loss and expiry fence subsequent events', t => exercise(t, async ({f,hub,migrate,open}) => {
  await migrate()
  const a = f.account(), b = f.account()
  f.accounts.get(a.id).letterStorage={allowed:true,authorizationVersion:1}
  const {conversation:{id}} = await f.store.ensure(a.id, a.person.id, randomUUID())
  const first = await open(a)
  const second = await open(b)
  await f.store.letters.create(a.id,a.person.id,randomUUID(),{clientLetterId:randomUUID(),body:'Synthetic letter',replyMode:'none'},randomUUID())
  await first.take('letters')
  await f.pool.query(`INSERT INTO call_sessions(id,account_id,conversation_id,person_id,session_id,person_version,
    person_access_version,account_access_version,storage_version,voice_version,idempotency_key,max_seconds,model,expires_at)
    VALUES ($1,$2,$3,$4,$5,1,1,1,1,1,$6,60,'synthetic',clock_timestamp()+interval '1 minute')`,
    [randomUUID(),a.id,id,a.person.id,a.sessionId,randomUUID()])
  await first.take('calls')
  f.accounts.get(a.id).letterStorage = {allowed:false,authorizationVersion:2}
  await f.pool.query('DELETE FROM letters WHERE account_id=$1',[a.id])
  await first.take('revoked')
  await first.ended()
  f.sessions.delete(b.credential)
  await hub.heartbeat(hub.client)
  await second.take('revoked')
  await second.ended()
  await eventually(() => !hub.client)
  const c = f.account()
  f.sessions.get(c.credential).expiresAt=new Date(Date.now()+900).toISOString()
  const expiring=await open(c)
  await expiring.take('revoked')
  await expiring.ended()
  await eventually(() => !hub.client)
}))
