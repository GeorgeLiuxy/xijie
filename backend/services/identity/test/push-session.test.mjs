import 'reflect-metadata'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { NestFactory } from '@nestjs/core'
import pg from 'pg'
import { IdentityErrors, IdentityModule, identityHeaders } from '../dist/http.js'
import { IdentityStore } from '../dist/store.js'

const token = () => randomBytes(32).toString('hex')

async function endpoint(t, store, config) {
  const app = await NestFactory.create(IdentityModule.register(config, store, {}, {}), { logger: false, abortOnError: false })
  app.use(identityHeaders)
  app.useGlobalFilters(new IdentityErrors())
  await app.listen(0, '127.0.0.1')
  t.after(() => app.close())
  const url = await app.getUrl() + '/internal/v1/conversations/push-session'
  return async (body, headers = {}, suffix = '') => {
    const response = await fetch(url + suffix, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
    })
    assert.equal(response.headers.get('cache-control'), 'no-store')
    return { status: response.status, body: await response.json() }
  }
}

test('only Conversations may check a push session and failures expose no credentials', async t => {
  const config = { conversationsServiceToken: token(), socialServiceToken: token() }
  const headers = { Authorization: 'Bearer ' + config.conversationsServiceToken }
  const body = { accountId: randomUUID(), sessionId: randomUUID() }
  let calls = 0
  const store = { pushSessionActive: async () => { calls++; throw new Error(headers.Authorization) } }
  const post = await endpoint(t, store, config)
  const disabled = await endpoint(t, store, { socialServiceToken: config.socialServiceToken })
  assert.equal((await disabled(body, headers)).status, 404)
  for (const authorization of ['', 'Bearer not-a-token', 'Bearer ' + config.socialServiceToken, 'Bearer ' + token()]) {
    assert.equal((await post(body, { Authorization: authorization })).status, 403)
  }
  for (const browser of [{ Origin: 'https://example.test' }, { Cookie: 'session=test' }, { 'Sec-Fetch-Site': 'same-origin' }]) {
    assert.equal((await post(body, { ...headers, ...browser })).status, 404)
  }
  assert.equal((await post(body, headers, '?extra=1')).status, 404)
  for (const invalid of [{}, [body], { accountId: body.accountId }, { ...body, other: true },
    { ...body, accountId: 1 }, { ...body, sessionId: 'bad' }]) {
    assert.equal((await post(invalid, headers)).status, 400)
  }
  assert.equal(calls, 0)
  const logs = []
  t.mock.method(console, 'error', (...args) => logs.push(args))
  const error = await post(body, headers)
  assert.equal(calls, 1)
  assert.equal(error.status, 500)
  assert.equal(error.body.data, undefined)
  assert.equal(JSON.stringify([error, logs]).includes(config.conversationsServiceToken), false)
})

async function login(store, subject, previous, pending) {
  const browserHash = previous?.browserHash ?? randomUUID()
  const attemptId = randomUUID(), stateHash = randomUUID(), claimId = randomUUID(), sessionHash = token()
  await store.begin({ id: attemptId, browserHash, key: randomUUID(), purpose: previous ? 'switch' : 'sign_in',
    sessionHash: previous?.sessionHash ?? null, stateHash, nonce: randomUUID(), verifier: randomUUID(),
    authorizationUrl: 'https://id.example.test/auth', expiresAt: new Date(Date.now() + 60_000) })
  await pending?.()
  assert.equal((await store.claim({ browserHash, stateHash, claimId })).id, attemptId)
  assert.equal(await store.finish({ browserHash, attemptId, claimId, sessionHash,
    principal: { issuer: 'https://id.example.test', subject, authenticatedAt: new Date() } }), true)
  const { id: sessionId, accountId } = await store.current(sessionHash)
  return { accountId, sessionId, sessionHash, browserHash }
}

test('push eligibility follows the exact current session, account access and live suspensions', async t => {
  const connectionString = process.env.XIJIE_TEST_DATABASE_URL
  assert.ok(connectionString, 'Use an isolated PostgreSQL test database.')
  const schema = 'push_session_' + randomUUID().replaceAll('-', '')
  const admin = new pg.Pool({ connectionString })
  const pool = new pg.Pool({ connectionString, options: '-c search_path=' + schema })
  t.after(async () => {
    await pool.end()
    try { await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE') } finally { await admin.end() }
  })
  await admin.query('CREATE SCHEMA ' + schema)
  for (const name of ['001_identity.sql', '045_governance.sql']) {
    await pool.query(await readFile(new URL('../db/' + name, import.meta.url), 'utf8'))
  }
  const store = new IdentityStore(pool)
  const config = { conversationsServiceToken: token() }
  const post = await endpoint(t, store, config)
  const check = async ({ accountId, sessionId }, active) => {
    const result = await post({ accountId, sessionId }, { Authorization: 'Bearer ' + config.conversationsServiceToken })
    assert.deepEqual(result, { status: 200, body: { data: { active } } })
  }
  const first = await login(store, 'first')
  const other = await login(store, 'first')
  await check(first, true)
  await check({ ...first, sessionId: randomUUID() }, false)
  const next = await login(store, 'next', first, () => check(first, true))
  await check(first, false)
  await check(other, true)
  await check(next, true)
  await check({ ...next, accountId: first.accountId }, false)
  await store.logout(next.sessionHash)
  await check(next, false)

  const slot = await pool.query('SELECT slot_id FROM app_sessions WHERE id=$1', [other.sessionId])
  const slotId = slot.rows[0].slot_id
  await pool.query('UPDATE app_session_slots SET generation=0 WHERE id=$1', [slotId])
  await check(other, false)
  await pool.query('UPDATE app_session_slots SET generation=1 WHERE id=$1', [slotId])
  await check(other, true)

  const args = [other.accountId]
  await pool.query(`INSERT INTO governance_actions(account_id,source_type,source_id,subject_type,subject_id,source_version,action,reason,expires_at)
    VALUES ($1,'report',gen_random_uuid(),'post',gen_random_uuid(),1,'suspend','test',now()+interval '1 hour')`, args)
  await check(other, false)
  await pool.query("UPDATE governance_actions SET appeal_note='test', appeal_decision='accept', resolution_reason='test'")
  await check(other, true)
  await pool.query("UPDATE governance_actions SET appeal_decision='reject', released=true")
  await check(other, true)
  await pool.query("UPDATE governance_actions SET released=false, expires_at=now()-interval '1 hour'")
  await check(other, true)
  await pool.query("UPDATE governance_actions SET action='restrict', expires_at=now()+interval '1 hour'")
  await check(other, true)

  await pool.query("UPDATE accounts SET status='restricted' WHERE id=$1", args)
  await check(other, false)
  await pool.query("UPDATE accounts SET status='active', access_version=access_version+1 WHERE id=$1", args)
  await check(other, false)
  await pool.query('UPDATE accounts SET access_version=access_version-1 WHERE id=$1', args)
  await pool.query("UPDATE auth_identities SET status='disabled' WHERE account_id=$1", args)
  await check(other, false)
  await pool.query("UPDATE auth_identities SET status='active' WHERE account_id=$1", args)
  await check(other, true)
  await pool.query("UPDATE app_sessions SET created_at=now()-interval '2 days', expires_at=now()-interval '1 day' WHERE id=$1", [other.sessionId])
  await check(other, false)
})
