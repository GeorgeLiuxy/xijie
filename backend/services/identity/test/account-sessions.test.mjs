import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { test } from 'node:test'
import pg from 'pg'
import { AccountSessions } from '../dist/account-sessions.js'
import { IdentityStore } from '../dist/store.js'

async function setup(t) {
  const connectionString = process.env.XIJIE_TEST_DATABASE_URL
  assert.ok(connectionString)
  const schema = 'devices_' + randomUUID().replaceAll('-', '')
  const admin = new pg.Pool({ connectionString })
  await admin.query('CREATE SCHEMA ' + schema)
  const pool = new pg.Pool({connectionString,options:'-c search_path=' + schema})
  t.after(async()=>{
    await pool.end()
    await admin.query('DROP SCHEMA ' + schema + ' CASCADE')
    await admin.end()
  })
  const dir = new URL('../db/',import.meta.url)
  for (const file of (await readdir(dir)).filter(f=>/^\d+_.+\.sql$/.test(f)).sort()) {
    await pool.query(await readFile(new URL(file,dir),'utf8'))
  }
  const store = new IdentityStore(pool)
  const manager = new AccountSessions(store)
  async function begin(browserHash,sessionHash=null) {
    const id = randomUUID(), stateHash = randomUUID(), claimId = randomUUID()
    await store.begin({
      id,browserHash,sessionHash,purpose:sessionHash?'switch':'sign_in',key:randomUUID(),stateHash,
      nonce:randomUUID(),verifier:randomUUID(),authorizationUrl:'https://id.example.org/auth',
      expiresAt:new Date(Date.now()+60000),
    })
    assert.ok(await store.claim({browserHash,stateHash,claimId}))
    return {browserHash,attemptId:id,claimId}
  }
  async function login(subject,platform,browserHash=randomUUID()) {
    const attempt = await begin(browserHash)
    const hash = randomUUID()
    await pool.query('UPDATE auth_attempts SET login_platform=$1 WHERE id=$2',[platform,attempt.attemptId])
    const principal = {issuer:'https://id.example.org',subject,authenticatedAt:new Date()}
    assert.equal(await store.finish({...attempt,principal,sessionHash:hash}),true)
    return {hash,browserHash,...await store.current(hash)}
  }
  const recent = id => pool.query('UPDATE app_sessions SET reauthenticated_at=clock_timestamp() WHERE id=$1',[id])
  return {pool,store,manager,login,recent,begin}
}

test('active sessions are scoped, expected-session bound and free of credentials',async t=>{
  const {manager,login,pool,recent} = await setup(t)
  const a = await login('first','android')
  const b = await login('first',null)
  const other = await login('second','ios')
  const expired = await login('first','web')
  await pool.query("UPDATE app_sessions SET created_at=now()-interval '10 hours',expires_at=now()-interval '1 hour' WHERE id=$1",[expired.id])
  const data = await manager.list(a.hash,a.id)
  assert.equal(data.canRevoke,false)
  assert.deepEqual(data.devices.map(({id,current,platform})=>({id,current,platform})),[
    {id:a.id,current:true,platform:'android'},{id:b.id,current:false,platform:'unknown'},
  ])
  for (const item of data.devices) {
    assert.deepEqual(Object.keys(item).sort(),['createdAt','current','expiresAt','id','platform'])
    assert.ok(Date.parse(item.expiresAt)>Date.parse(item.createdAt))
  }
  for (const expected of [undefined,b.id,other.id]) {
    await assert.rejects(manager.list(a.hash,expected),{code:'UNAUTHENTICATED'})
    await assert.rejects(manager.revoke(a.hash,expected,expired.id),{code:'UNAUTHENTICATED'})
  }
  await assert.rejects(manager.revoke(a.hash,a.id,a.id.toUpperCase()),{code:'INVALID_ARGUMENT'})
  await assert.rejects(manager.revoke(a.hash,a.id,b.id),{code:'REAUTHENTICATION_REQUIRED'})
  await pool.query("UPDATE app_sessions SET reauthenticated_at=now()-interval '11 minutes' WHERE id=$1",[a.id])
  await assert.rejects(manager.revoke(a.hash,a.id,b.id),{code:'REAUTHENTICATION_REQUIRED'})
  await recent(a.id)
  assert.equal((await manager.list(a.hash,a.id)).canRevoke,true)
  for (const id of [other.id,expired.id,randomUUID()]) await assert.rejects(manager.revoke(a.hash,a.id,id),{code:'NOT_FOUND'})
  assert.equal((await manager.list(other.hash,other.id)).devices.length,1)
})

test('remote sign-out cancels old exchanges and retries cannot revoke a later owner of the device',async t=>{
  const {manager,store,login,pool,recent,begin} = await setup(t)
  const a = await login('first','android')
  const b = await login('first','ios')
  const pending = await begin(b.browserHash,b.hash)
  await recent(a.id)
  assert.deepEqual(await manager.revoke(a.hash,a.id,b.id),{status:'revoked'})
  assert.equal(await store.current(b.hash),null)
  assert.equal((await manager.list(a.hash,a.id)).devices.length,1)
  assert.deepEqual((await pool.query('SELECT state,exchange_claim_id,pkce_verifier FROM auth_attempts WHERE id=$1',[pending.attemptId])).rows[0],
    {state:'cancelled',exchange_claim_id:null,pkce_verifier:null})
  const next = await login('second','web',b.browserHash)
  const nextPending = await begin(next.browserHash,next.hash)
  assert.deepEqual(await manager.revoke(a.hash,a.id,b.id),{status:'revoked'})
  assert.equal((await store.current(next.hash)).id,next.id)
  assert.equal((await pool.query('SELECT state FROM auth_attempts WHERE id=$1',[nextPending.attemptId])).rows[0].state,'pending')
})

test('reciprocal revocations serialize, only one active initiator wins',async t=>{
  const {manager,store,login,recent} = await setup(t)
  const a = await login('first','ios')
  const b = await login('first','web')
  await recent(a.id)
  await recent(b.id)
  const outcomes = await Promise.allSettled([manager.revoke(a.hash,a.id,b.id),manager.revoke(b.hash,b.id,a.id)])
  assert.equal(outcomes.filter(outcome=>outcome.status==='fulfilled').length,1)
  assert.equal(outcomes.find(outcome=>outcome.status==='rejected').reason.code,'UNAUTHENTICATED')
  assert.equal((await Promise.all([store.current(a.hash),store.current(b.hash)])).filter(Boolean).length,1)
})
