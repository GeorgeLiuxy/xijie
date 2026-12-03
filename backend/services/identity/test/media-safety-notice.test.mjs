import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { test } from 'node:test'
import pg from 'pg'
import { IdentityStore } from '../dist/store.js'
import { ConsentStore } from '../dist/consent-store.js'

const photoPurposes = ['private_photo_storage','private_person_photo_storage','gift_delivery_photo_storage','private_chat_photo_storage']
const authorities = ['photoStorage','personPhotoStorage','giftPhotoStorage','chatPhotoStorage']
const flags = ['ai_automatic_memory_enabled','private_feed_enabled','private_feed_processing_enabled','world_event_history_enabled']

test('photo safety notice is append-only and old grants require a fresh current notice and explicit storage decisions', async t => {
  const connectionString = process.env.XIJIE_TEST_DATABASE_URL; assert(connectionString)
  const schema = 'media_notice_' + randomUUID().replaceAll('-', ''), admin = new pg.Pool({ connectionString })
  await admin.query('CREATE SCHEMA ' + schema)
  const pool = new pg.Pool({ connectionString, options: '-c search_path=' + schema })
  t.after(async () => { await pool.end(); await admin.query('DROP SCHEMA ' + schema + ' CASCADE'); await admin.end() })
  for (const file of (await readdir(new URL('../db/', import.meta.url))).filter(name => /^\d+_.+\.sql$/.test(name) && Number(name.slice(0,3)) <= 35).sort()) {
    await pool.query(await readFile(new URL('../db/' + file, import.meta.url), 'utf8'))
  }
  const identity = new IdentityStore(pool), consents = new ConsentStore(pool, identity)
  const browserHash = randomUUID(), id = randomUUID(), stateHash = randomUUID(), claimId = randomUUID(), proof = randomBytes(32).toString('base64url'), hash = createHash('sha256').update(proof).digest('hex')
  await identity.begin({ id, browserHash, key: randomUUID(), purpose: 'sign_in', sessionHash: null, stateHash, nonce: randomUUID(), verifier: randomUUID(), authorizationUrl: 'https://id.example.test/oidc/auth', expiresAt: new Date(Date.now() + 60000) })
  await identity.claim({ browserHash, stateHash, claimId })
  assert(await identity.finish({ browserHash, attemptId: id, claimId, sessionHash: hash, principal: { issuer: 'https://id.example.test/oidc', subject: 'safety-notice-synthetic', authenticatedAt: new Date() } }))
  const actor = await identity.current(hash)
  const record = async (purpose, decision, expectedAuthorizationVersion) => {
    const policy = (await consents.policies('en')).find(item => item.kind === purpose)
    return consents.record(hash, actor.id, randomUUID(), randomUUID(), { policyId: policy.id, version: policy.version, purpose, decision, expectedAuthorizationVersion })
  }
  await record('privacy_notice', 'acknowledge', 0)
  for (const purpose of ['private_story_storage','ai_text_processing', ...photoPurposes]) await record(purpose, 'grant', 0)
  const before = await consents.authorizations(actor.accountId)
  assert(authorities.every(name => before[name].allowed))
  const oldPolicies = (await pool.query('SELECT * FROM policy_versions ORDER BY kind,version')).rows
  const oldEvents = (await pool.query('SELECT * FROM consent_events ORDER BY id')).rows
  const oldLatest = new Map((await consents.policies('en')).map(item => [item.kind, item]))
  await pool.query(await readFile(new URL('../db/036_media_safety_notice.sql', import.meta.url), 'utf8'))
  const all = (await pool.query('SELECT * FROM policy_versions ORDER BY kind,version')).rows
  assert.deepEqual(all.filter(row => oldPolicies.some(old => old.id === row.id && old.version === row.version)), oldPolicies)
  assert.deepEqual((await pool.query('SELECT * FROM consent_events ORDER BY id')).rows, oldEvents)
  assert.equal(all.length, oldPolicies.length + 5)
  const current = await consents.policies('en')
  for (const purpose of ['privacy_notice', ...photoPurposes]) {
    const old = oldLatest.get(purpose), latest = current.find(item => item.kind === purpose)
    assert.equal(latest.id, old.id); assert.equal(latest.version, old.version + 1)
    const newRow = all.find(row => row.kind === purpose && row.version === latest.version), oldRow = oldPolicies.find(row => row.kind === purpose && row.version === old.version)
    for (const flag of flags) assert.equal(newRow[flag], oldRow[flag])
    assert.match(await consents.document(latest.id, latest.version, 'zh-CN'), /只有获授权的安全审核人员.*最小范围/)
    assert.match(await consents.document(latest.id, latest.version, 'en'), /does not authorize sending images to third-party review services/)
    assert.match(await consents.document(latest.id, latest.version, 'en'), /older storage permission is not upgraded/)
  }
  const blocked = await consents.authorizations(actor.accountId)
  assert(authorities.every(name => blocked[name].allowed === false && blocked[name].authorizationVersion === 1))
  const stale = oldLatest.get(photoPurposes[0])
  await assert.rejects(consents.record(hash, actor.id, randomUUID(), randomUUID(), { policyId: stale.id, version: stale.version, purpose: stale.kind, decision: 'grant', expectedAuthorizationVersion: 1 }), error => error.code === 'VERSION_CONFLICT')
  await assert.rejects(record(photoPurposes[0], 'grant', 1), error => error.code === 'FORBIDDEN')
  await record('privacy_notice', 'acknowledge', 1)
  const afterNotice = await consents.authorizations(actor.accountId)
  assert(authorities.every(name => afterNotice[name].allowed === false))
  for (const purpose of photoPurposes) await record(purpose, 'grant', 1)
  const granted = await consents.authorizations(actor.accountId)
  assert(authorities.every(name => granted[name].allowed && granted[name].authorizationVersion === 2))
  assert.equal(granted.aiTextProcessing.allowed, false, 'Photo decisions cannot renew independent AI permission')
  const history = await consents.history(actor.accountId, 100, null)
  assert.equal(history.currentAuthorizationVersions.privacy_notice, 2)
  for (const purpose of photoPurposes) assert.equal(history.currentAuthorizationVersions[purpose], 2)
})
