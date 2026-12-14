import 'reflect-metadata'
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { test } from 'node:test'
import { NestFactory } from '@nestjs/core'
import pg from 'pg'
import { ConsentStore } from '../dist/consent-store.js'
import { IdentityErrors, IdentityModule, identityHeaders } from '../dist/http.js'
import { IdentityStore } from '../dist/store.js'
import { preparePrivacyNotice, publishPrivacyNotice } from '../scripts/privacy-notice.mjs'
import { prepareMaterialPolicies, publishMaterialPolicies } from '../scripts/material-policies.mjs'
import { releasePrivatePhotos } from '../scripts/private-photo-release.mjs'

const connectionString = process.env.XIJIE_TEST_DATABASE_URL
if (!connectionString) throw new Error('Set XIJIE_TEST_DATABASE_URL to a PostgreSQL integration test database.')

const { Pool } = pg
const hash = value => createHash('sha256').update(value).digest('hex')

test('private photo publication revises only the five notices, without changing grants, material scope or previous versions', async t => {
  const schema = 'private_photo_release_' + randomUUID().replaceAll('-', '')
  const admin = new Pool({connectionString})
  const pool = new Pool({connectionString, options: '-c search_path=' + schema})
  await admin.query('CREATE SCHEMA ' + schema)
  t.after(async () => { await pool.end(); await admin.query('DROP SCHEMA ' + schema + ' CASCADE'); await admin.end() })
  const directory = new URL('../db/', import.meta.url)
  for (const name of (await readdir(directory)).filter(n => /^\d+_.+\.sql$/.test(n) && n <= '037_material_policies.sql').sort()) {
    await pool.query(await readFile(new URL(name, directory), 'utf8'))
  }
  const before = (await pool.query('SELECT * FROM policy_versions ORDER BY kind,version')).rows
  const check = await releasePrivatePhotos(pool)
  assert.equal(check.policies.length, 5)
  await assert.rejects(releasePrivatePhotos(pool, '0'.repeat(64)), /SHA-256/)
  assert.deepEqual((await pool.query('SELECT * FROM policy_versions ORDER BY kind,version')).rows, before)
  await releasePrivatePhotos(pool, check.digest)
  assert.equal((await releasePrivatePhotos(pool, check.digest)).policies.length, 0)
  assert.equal((await pool.query('SELECT 1 FROM consent_events')).rowCount, 0)
  for (const p of check.policies) {
    const old = before.find(r => r.kind === p.kind && r.version === p.version - 1)
    const row = (await pool.query('SELECT * FROM policy_versions WHERE id=$1 AND version=$2', [p.id, p.version])).rows[0]
    assert.equal(row.allows_personal_material, old.allows_personal_material)
    assert.equal(row.public_contact, old.public_contact)
    assert.match(row.document_en, /without manual review/)
    assert.match(row.document_zh_cn, /无需人工审核/)
    assert.doesNotMatch(row.document_en, /Photos must pass content safety review/)
    assert.equal((await pool.query('SELECT * FROM policy_versions WHERE id=$1', [p.id])).rowCount, before.filter(r => r.id === p.id).length + 1)
  }
})

test('privacy notice publication keeps historical reads, requires reviewed facts and creates no user decisions', async () => {
  const contactDomain = 'release-' + randomUUID() + '.org'
  const data = {
    previousVersion: 4, publicContact: 'https://' + contactDomain + '/contact',
    'zh-CN': { operator: '隔离测试机构', dataUses: '本次仅使用合成账号信息。', recipientsAndRegions: '当前测试在独立本机处理，不对外发送。', retention: '测试实例结束时清理资料。' },
    en: { operator: 'Isolated QA Operator', dataUses: 'This test uses synthetic account data only.', recipientsAndRegions: 'Processing stays in the local test instance.', retention: 'The fixture is removed when the test finishes.' },
  }
  const release = preparePrivacyNotice(data)
  assert.equal(release.version, 5)
  assert.equal(release.bodies.en.split('\n')[0], 'Elynear (西界) Privacy Policy · Version 5')
  assert.match(release.bodies.en, /without manual review/)
  assert.match(release.bodies.en, /AI image processing still requires separate permission/)
  assert.match(release.bodies['zh-CN'], /获授权的审核人员/)
  const mediaRelease = prepareMaterialPolicies({noticeVersion:6, purposes:{private_person_photo_storage:2, private_photo_storage:2, private_story_storage:2}})
  for (const policy of mediaRelease.policies) {
    const photo = policy.kind !== 'private_story_storage'
    assert.equal(policy.en.includes('without manual review'), photo)
    assert.equal(policy.zh.includes('获授权的审核人员'), photo)
  }
  assert.equal(preparePrivacyNotice({...data, publicContact: 'contact@' + contactDomain}).bodies.en.includes('contact@' + contactDomain), true)
  for (const publicContact of [undefined, '', 'https://127.0.0.1/contact', 'https://one.example.com', 'https://name:secret@' + contactDomain, 'a@localhost', 'a@example.org', 'user@' + contactDomain + '?subject=help']) {
    assert.throws(() => preparePrivacyNotice({...data, publicContact}))
  }
  assert.throws(() => preparePrivacyNotice({...data, en: {...data.en, operator: 'TODO'}}))
  assert.throws(() => preparePrivacyNotice({...data, 'zh-CN': data.en}))
  assert.throws(() => preparePrivacyNotice({...data, en: {...data.en, retention: ''}}))
  for (const path of ['/v1/policies/delete-account?locale=en', '/v1/policies/priv%61cy/#contact']) {
    assert.throws(() => preparePrivacyNotice({...data, publicContact: 'https://' + contactDomain + path}), /direct request channel/)
  }
  assert.throws(() => preparePrivacyNotice({...data, en: {...data.en, retention: 'One day.\n\nRetention and deletion\nAnother day.'}}), /Duplicate document heading/)
  const withStats = preparePrivacyNotice({...data, operationsAnalytics: true})
  assert.notEqual(withStats.fingerprint, release.fingerprint)
  const updated = preparePrivacyNotice({...data, en: {...data.en, retention: 'Updated synthetic retention statement.'}})
  assert.notEqual(release.fingerprint, updated.fingerprint)
  await assert.rejects(() => publishPrivacyNotice(undefined, updated, release.fingerprint), /SHA-256/)

  const admin = new Pool({connectionString})
  const schema = 'xijie_privacy_release_' + randomUUID().replaceAll('-', '')
  const pool = new Pool({connectionString, options: '-c search_path=' + schema})
  let app
  try {
    await admin.query('CREATE SCHEMA ' + schema)
    for (const name of ['001_identity.sql', '002_consents.sql', '003_embedded_auth.sql', '004_ai_text_processing.sql', '006_automatic_memory_permission.sql', '007_private_feed_permission.sql','009_private_photo_storage.sql','010_private_person_photo_storage.sql','011_virtual_gift_storage.sql']) {
      await pool.query(await readFile(new URL('../db/' + name, import.meta.url), 'utf8'))
    }
    // Rehearse the metadata upgrade against a bilingual notice from the older
    // publisher and a translation whose public contact does not match.
    const migration=await readFile(new URL('../db/037_material_policies.sql',import.meta.url),'utf8')
    const legacy = await pool.connect()
    await legacy.query('BEGIN')
    try {
      for (const version of [5,6]) {
        const archived=preparePrivacyNotice({...data,previousVersion:version-1})
        // Migration 037 reads the exact heading used by the pre-Elynear publisher.
        const legacyEnglish = archived.bodies.en.replace(/^[^\n]+/, 'Elysium (Xijie) Privacy Policy · Version ' + version)
        await legacy.query(`INSERT INTO policy_versions (id,kind,version,document_zh_cn,document_en)
          SELECT id,kind,$1,$2,$3 FROM policy_versions WHERE kind='privacy_notice' AND version=4`,
          [version,archived.bodies['zh-CN'],version===5?legacyEnglish:legacyEnglish.replace(data.publicContact,'admin@'+contactDomain)])
      }
      await legacy.query(migration)
      assert.deepEqual((await legacy.query("SELECT public_contact FROM policy_versions WHERE kind='privacy_notice' AND version>=5 ORDER BY version")).rows,
        [{public_contact:data.publicContact},{public_contact:null}])
    } finally { try { await legacy.query('ROLLBACK') } finally { legacy.release() } }
    await pool.query(migration)
    const identity = new IdentityStore(pool), store = new ConsentStore(pool, identity)
    app = await NestFactory.create(IdentityModule.register({secure:false,origin:'http://localhost:5184',clientSecret:randomUUID()}, identity, {}, store), {logger:false,abortOnError:false})
    app.use(identityHeaders)
    app.useGlobalFilters(new IdentityErrors())
    await app.listen(0, '127.0.0.1')
    const origin = await app.getUrl()
    const alice = await session(identity, 'privacy-notice-release-qa')
    const policies = await store.policies('en')
    const original = policies.find(item => item.kind === 'privacy_notice')
    const textStorage = policies.find(item => item.kind === 'private_story_storage')
    const materialConfig = {noticeVersion:5, purposes:{private_story_storage:2,private_person_photo_storage:1}}
    const materialRelease = prepareMaterialPolicies(materialConfig)
    assert.throws(() => prepareMaterialPolicies({noticeVersion:5,purposes:{ai_text_processing:1}}))
    assert.equal(textStorage.materialScope,'synthetic_only')
    await assert.rejects(publishMaterialPolicies(pool,materialConfig,materialRelease.fingerprint), /public contact/)
    assert.equal(original.version, 4)
    const historical = await store.document(original.id, original.version, 'zh-CN')
    assert.match(historical, /开发联调/)
    async function choose(policy, decision, expectedAuthorizationVersion) {
      await store.record(alice.sessionHash, alice.id, randomUUID(), randomUUID(), {
        policyId: policy.id, version: policy.version, purpose: policy.kind, decision, expectedAuthorizationVersion,
      })
    }
    await choose(original, 'acknowledge', 0)
    await choose(textStorage, 'grant', 0)
    assert.equal((await store.authorizations(alice.accountId)).storyStorage.allowed, true)
    const results = await Promise.all([publishPrivacyNotice(pool, release, release.fingerprint), publishPrivacyNotice(pool, release, release.fingerprint)])
    assert.deepEqual(results.sort(), ['already published', 'published'])
    const latest = (await store.policies('en')).find(item => item.kind === 'privacy_notice')
    assert.equal(latest.version, 5)
    assert.equal(latest.id, original.id)
    for (const locale of ['zh-CN', 'en']) {
      const listing = await fetch(origin + '/v1/policies/current?locale=' + locale)
      const advertised = (await listing.json()).data.find(item => item.kind === 'privacy_notice')
      assert.equal(advertised.version, release.version)
      assert.equal(advertised.publicContact, data.publicContact)
      const response = await fetch(origin + advertised.documentUrl)
      assert.equal(response.status, 200)
      assert.equal(response.headers.get('content-language'), locale)
      assert.match(response.headers.get('content-type'), /^text\/plain/)
      const text = await response.text()
      assert.equal(text, release.bodies[locale])
      assert(text.includes(data[locale].operator) && text.includes(data.publicContact) && text.includes(data[locale].retention))
    }
    assert.equal(await store.document(original.id, 4, 'zh-CN'), historical)
    assert.deepEqual((await store.policies('en')).filter(item => item.kind !== 'privacy_notice'), policies.filter(item => item.kind !== 'privacy_notice'))
    const history = await store.history(alice.accountId, 20)
    assert.equal(history.data.length, 2)
    assert.equal(history.currentDecisions.privacy_notice, undefined)
    assert.equal(history.storyStorage.allowed, false)
    await choose(latest, 'acknowledge', 1)
    assert.equal((await store.authorizations(alice.accountId)).storyStorage.allowed, false)
    await choose(textStorage, 'grant', 1)
    assert.equal((await store.authorizations(alice.accountId)).storyStorage.allowed, true)
    const drift = {noticeVersion:5,purposes:{...materialConfig.purposes,virtual_gift_storage:9}}
    await assert.rejects(publishMaterialPolicies(pool,drift,prepareMaterialPolicies(drift).fingerprint), /Recheck/)
    assert.equal((await store.policies('en')).find(p=>p.kind==='private_person_photo_storage').version,1)
    await assert.rejects(publishMaterialPolicies(pool,materialConfig,prepareMaterialPolicies(drift).fingerprint), /SHA-256/)
    const decisionsBefore = (await store.history(alice.accountId,20)).data.length
    const applied = await Promise.all([1,2].map(()=>publishMaterialPolicies(pool,materialConfig,materialRelease.fingerprint)))
    assert.deepEqual(applied.sort(),['already published','published'])
    for (const locale of ['en','zh-CN']) {
      const {data:listed} = await (await fetch(origin + '/v1/policies/current?locale=' + locale)).json()
      for (const [purpose,scope] of Object.entries({private_story_storage:'personal_material',private_person_photo_storage:'personal_material',private_photo_storage:'synthetic_only',virtual_gift_storage:'synthetic_only'})) {
        const item = listed.find(p=>p.kind===purpose)
        assert.equal(item.materialScope,scope)
        if (scope === 'personal_material') {
          const published = materialRelease.policies.find(p=>p.kind===purpose)
          assert.equal(item.version,published.version)
          assert.equal(await (await fetch(origin+item.documentUrl)).text(),locale==='en'?published.en:published.zh)
        }
      }
    }
    assert.equal((await store.history(alice.accountId,20)).data.length,decisionsBefore)
    assert.equal((await store.authorizations(alice.accountId)).storyStorage.allowed,false)
    assert.match(await store.document(textStorage.id,2,'zh-CN'),/合成资料开发联调/)
    const releasedStory = (await store.policies('en')).find(p=>p.kind==='private_story_storage')
    await choose(releasedStory,'grant',2)
    assert.deepEqual((await store.authorizations(alice.accountId)).storyStorage,{allowed:true,authorizationVersion:3,privateFeedAllowed:true})
    await assert.rejects(() => publishPrivacyNotice(pool, updated, updated.fingerprint), /version changed/)
    const next = preparePrivacyNotice({...data, previousVersion: 5})
    assert.equal(await publishPrivacyNotice(pool, next, next.fingerprint), 'published')
    await assert.rejects(() => publishPrivacyNotice(pool, release, release.fingerprint), /version changed/)
    assert.equal((await store.policies('zh-CN')).find(item => item.kind === 'privacy_notice').version, 6)
    await assert.rejects(publishMaterialPolicies(pool,materialConfig,materialRelease.fingerprint), /public contact/)
    const otherPurposes={noticeVersion:6,purposes:{private_photo_storage:1,virtual_gift_storage:1}}
    await publishMaterialPolicies(pool,otherPurposes,prepareMaterialPolicies(otherPurposes).fingerprint)
    assert.equal((await store.policies('en')).filter(p=>p.materialScope==='personal_material').length,4)
  } finally {
    await app?.close()
    await pool.end()
    try { await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE') } finally { await admin.end() }
  }
})


async function session(store, subject) {
  const browserHash = randomUUID()
  const attemptId = randomUUID()
  const stateHash = randomUUID()
  const claimId = randomUUID()
  await store.begin({
    id: attemptId, browserHash, key: randomUUID(), purpose: 'sign_in', sessionHash: null,
    stateHash, nonce: randomUUID(), verifier: randomUUID(), authorizationUrl: 'https://id.example.test/oidc/auth',
    expiresAt: new Date(Date.now() + 60_000),
  })
  assert.equal((await store.claim({ browserHash, stateHash, claimId })).id, attemptId)
  const proof = randomBytes(32).toString('base64url')
  const sessionHash = hash(proof)
  assert.equal(await store.finish({
    browserHash, attemptId, claimId, sessionHash,
    principal: { issuer: 'https://id.example.test/oidc', subject, authenticatedAt: new Date() },
  }), true)
  const current = await store.current(sessionHash)
  return { id: current.id, accountId: current.accountId, cookie: 'xijie_dev_session=' + proof, sessionHash }
}

test('Policy and session-context endpoints enforce versioned, account-scoped authorization', async () => {
  const admin = new Pool({ connectionString })
  const schema = 'xijie_consent_test_' + randomUUID().replaceAll('-', '')
  const pool = new Pool({ connectionString, options: '-c search_path=' + schema })
  let app
  try {
    await admin.query('CREATE SCHEMA ' + schema)
    for (const migration of ['001_identity.sql', '002_consents.sql', '004_ai_text_processing.sql']) {
      await pool.query(await readFile(new URL('../db/' + migration, import.meta.url), 'utf8'))
    }
    const identity = new IdentityStore(pool)
    const consents = new ConsentStore(pool, identity)
    const peopleServiceToken = randomBytes(32).toString('hex')
    const config = { secure: false, origin: 'http://localhost:5184', clientSecret: randomUUID(), peopleServiceToken }
    app = await NestFactory.create(IdentityModule.register(config, identity, {}, consents), { logger: false, abortOnError: false })
    app.use(identityHeaders)
    app.useGlobalFilters(new IdentityErrors())
    await app.listen(0, '127.0.0.1')
    const origin = await app.getUrl()
    const alice = await session(identity, 'alice')
    const bob = await session(identity, 'bob')
    const auth = actor => ({ Cookie: actor.cookie, 'X-Xijie-Expected-Session': actor.id })
    const policies = async locale => {
      const result = await fetch(origin + '/v1/policies/current?locale=' + locale)
      assert.equal(result.status, 200)
      return (await result.json()).data
    }
    const zh = await policies('zh-CN')
    const en = await policies('en-US')
    assert.deepEqual(zh.map(p => p.id), en.map(p => p.id))
    assert.equal(zh.length, 3)
    const docs = await fetch(origin + en[0].documentUrl)
    assert.equal(docs.status, 200)
    assert.equal(docs.headers.get('content-language'), 'en')
    assert.match(await docs.text(), /sandbox/i)
    const cnDoc = await fetch(origin + zh[0].documentUrl)
    assert.equal(cnDoc.headers.get('content-language'), 'zh-CN')
    assert.notEqual(await cnDoc.text(), '')
    const notice = zh.find(policy => policy.kind === 'privacy_notice')
    const storage = zh.find(policy => policy.kind === 'private_story_storage')
    const decision = (policy, choice, authorizationVersion) => ({
      policyId: policy.id, version: policy.version, purpose: policy.kind, decision: choice,
      expectedAuthorizationVersion: authorizationVersion,
    })
    const record = (actor, body, key = randomUUID(), requestOrigin = config.origin) => fetch(origin + '/v1/accounts/me/consents', {
      method: 'POST',
      headers: { ...auth(actor), Origin: requestOrigin, 'Idempotency-Key': key, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const history = (actor, query = '') => fetch(origin + '/v1/accounts/me/consents' + query, { headers: auth(actor) })
    const context = (actor, token = peopleServiceToken) => fetch(origin + '/internal/v1/session-context', {
      headers: { Cookie: actor.cookie, Authorization: 'Bearer ' + token },
    })

    assert.equal((await context(alice, '00'.repeat(32))).status, 403)
    const initial = await context(alice)
    assert.equal(initial.headers.get('cache-control'), 'no-store')
    assert.deepEqual((await initial.json()).data.storyStorage, { allowed: false, authorizationVersion: 0 })
    assert.equal((await record(alice, decision(storage, 'grant', 0))).status, 403)
    assert.equal((await record(alice, decision(notice, 'acknowledge', 0), randomUUID(), 'http://wrong.example')).status, 403)
    assert.equal((await record({ ...alice, id: bob.id }, decision(notice, 'acknowledge', 0))).status, 401)
    assert.equal((await record(alice, decision(notice, 'acknowledge', 0))).status, 201)
    assert.equal((await (await context(alice)).json()).data.storyStorage.allowed, false)

    const key = randomUUID()
    const grantBody = decision(storage, 'grant', 0)
    const responses = await Promise.all([record(alice, grantBody, key), record(alice, grantBody, key)])
    assert.deepEqual(responses.map(result => result.status), [201, 201])
    const [grant, replay] = await Promise.all(responses.map(async result => (await result.json()).data))
    assert.equal(grant.authorizationVersion, 1)
    assert.deepEqual(grant, replay)
    assert.equal((await record(alice, decision(storage, 'revoke', 1), key)).status, 409)
    const stale = await record(alice, decision(storage, 'revoke', 0))
    assert.equal(stale.status, 412)
    assert.equal((await stale.json()).error.details.currentAuthorizationVersion, 1)
    const allowed = (await (await context(alice)).json()).data
    assert.equal(allowed.accountId, alice.accountId)
    assert.equal(allowed.sessionId, alice.id)
    assert.deepEqual(allowed.storyStorage, { allowed: true, authorizationVersion: 1 })
    assert.equal((await (await context(bob)).json()).data.storyStorage.allowed, false)

    const firstPage = await (await history(alice, '?limit=1')).json()
    assert.deepEqual(firstPage.meta.currentDecisions, { privacy_notice: 'acknowledge', private_story_storage: 'grant' })
    assert.equal(firstPage.data[0].id, grant.id)
    const secondPage = '?limit=1&cursor=' + encodeURIComponent(firstPage.meta.nextCursor)
    assert.equal((await (await history(alice, secondPage)).json()).data[0].purpose, 'privacy_notice')
    assert.equal((await history(bob, secondPage)).status, 400)
    assert.equal((await history(bob, '?cursor=' + encodeURIComponent('a'.repeat(36) + '.' + '你'.repeat(43)))).status, 400)

    const revoke = await record(alice, decision(storage, 'revoke', 1))
    assert.equal(revoke.status, 201)
    assert.deepEqual((await (await context(alice)).json()).data.storyStorage, { allowed: false, authorizationVersion: 2 })
    const revocations = await pool.query("SELECT payload FROM outbox_events WHERE type = 'StoryStorageRevoked.v1' AND account_id = $1", [alice.accountId])
    assert.equal(revocations.rows.length, 1)
    assert.equal(revocations.rows[0].payload.authorizationVersion, 2)

    // A replacement policy invalidates prior permission without resetting the concurrency counter.
    await pool.query(`INSERT INTO policy_versions (id, kind, version, document_zh_cn, document_en)
      SELECT id, kind, 2, document_zh_cn, document_en FROM policy_versions WHERE id = $1 AND version = 1`, [storage.id])
    const replaced = await (await history(alice)).json()
    assert.equal(replaced.meta.currentDecisions.private_story_storage, undefined)
    assert.equal(replaced.meta.currentAuthorizationVersions.private_story_storage, 2)
    assert.equal((await record(alice, decision(storage, 'grant', 2))).status, 412)

    await identity.logout(alice.sessionHash)
    assert.equal((await context(alice)).status, 401)
    assert.equal((await record(alice, decision({ ...storage, version: 2 }, 'grant', 2))).status, 401)
    assert.equal((await context(bob)).status, 200)
    const profile = () => fetch(origin + '/v1/accounts/me', { headers: auth(bob) })
    assert.equal((await (await profile()).json()).data.capabilities.privateStoryDrafts, true)
    config.peopleServiceToken = null
    assert.equal((await context(bob)).status, 404)
    assert.equal((await (await profile()).json()).data.capabilities.privateStoryDrafts, false)
  } finally {
    try { await app?.close() } finally {
      await pool.end()
      try { await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE') } finally { await admin.end() }
    }
  }
})

test('account-context accepts independently configured People credentials and rejects inactive accounts', async () => {
  const admin = new Pool({ connectionString })
  const schema = 'xijie_account_context_test_' + randomUUID().replaceAll('-', '')
  const pool = new Pool({ connectionString, options: '-c search_path=' + schema })
  let app
  try {
    await admin.query('CREATE SCHEMA ' + schema)
    for (const migration of ['001_identity.sql', '002_consents.sql', '004_ai_text_processing.sql']) {
      await pool.query(await readFile(new URL('../db/' + migration, import.meta.url), 'utf8'))
    }
    const identity = new IdentityStore(pool)
    const roleTokens = {
      peopleServiceToken: randomBytes(32).toString('hex'),
      conversationsServiceToken: randomBytes(32).toString('hex'),
      memoriesServiceToken: randomBytes(32).toString('hex'),
      socialServiceToken: randomBytes(32).toString('hex'),
    }
    const config = { secure: false, origin: 'http://localhost:5184', clientSecret: randomUUID(), ...roleTokens }
    app = await NestFactory.create(IdentityModule.register(config, identity, {}, new ConsentStore(pool, identity)), { logger: false, abortOnError: false })
    app.use(identityHeaders)
    app.useGlobalFilters(new IdentityErrors())
    await app.listen(0, '127.0.0.1')
    const origin = await app.getUrl()
    const alice = await session(identity, 'world-context-fixture')
    const context = (serviceToken, accountId = alice.accountId) => fetch(origin + '/internal/v1/accounts/' + accountId + '/context', {
      headers: serviceToken ? { Authorization: 'Bearer ' + serviceToken } : {},
    })

    // Separate role credentials expose omissions that a shared test token would conceal.
    for (const serviceToken of Object.values(roleTokens)) {
      const result = await context(serviceToken)
      assert.equal(result.status, 200)
      assert.equal(result.headers.get('cache-control'), 'no-store')
      const data = (await result.json()).data
      assert.equal(data.accountId, alice.accountId)
      assert.equal(data.status, 'active')
      assert.equal(data.accessVersion, 1)
      assert.deepEqual(data.storyStorage, { allowed: false, authorizationVersion: 0 })
      assert.equal(data.aiTextProcessing.allowed, false)
    }
    assert.equal((await context(randomBytes(32).toString('hex'))).status, 403)
    assert.equal((await context(undefined)).status, 403)
    assert.equal((await context('not-a-service-token')).status, 403)
    assert.equal((await context(roleTokens.peopleServiceToken, randomUUID())).status, 404)
    assert.equal((await context(roleTokens.peopleServiceToken, 'invalid')).status, 400)

    config.peopleServiceToken = null
    assert.equal((await context(roleTokens.peopleServiceToken)).status, 403)
    assert.equal((await context(roleTokens.conversationsServiceToken)).status, 200)
    config.peopleServiceToken = roleTokens.peopleServiceToken

    // This permission reads account state only; a service token cannot act as a user session.
    assert.equal((await fetch(origin + '/v1/accounts/me/consents', {
      method: 'POST', headers: { Authorization: 'Bearer ' + roleTokens.peopleServiceToken, Origin: config.origin, 'Idempotency-Key': randomUUID(), 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    })).status, 401)
    for (const status of ['restricted', 'deletion_pending', 'deleted']) {
      await pool.query('UPDATE accounts SET status=$2,access_version=access_version+1 WHERE id=$1', [alice.accountId, status])
      assert.equal((await context(roleTokens.peopleServiceToken)).status, 404)
    }
  } finally {
    try { await app?.close() } finally {
      await pool.end()
      try { await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE') } finally { await admin.end() }
    }
  }
})
