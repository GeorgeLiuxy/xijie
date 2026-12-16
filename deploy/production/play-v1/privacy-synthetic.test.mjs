import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { preparePrivacyNotice } from '../../../backend/services/identity/scripts/privacy-notice.mjs'
import { prepareSyntheticDisclosure, readBodies, verifySyntheticSnapshot } from './privacy-synthetic.mjs'

const dir = process.env.ELYNEAR_PRIVACY_SNAPSHOT ?? '.tmp/play-v1/privacy-disclosure/snapshot'
const skip = !process.env.ELYNEAR_PRIVACY_SNAPSHOT && !existsSync(dir)
  ? 'Provide the public v8 snapshot as described in privacy-synthetic.md' : false

test('rejects the separate personal-material candidate even though its version is also 9', async () => {
  const config = JSON.parse(await readFile(new URL('privacy.candidate.json', import.meta.url), 'utf8'))
  const other = preparePrivacyNotice(config)
  assert.equal(other.version, 9)
  assert.throws(() => verifySyntheticSnapshot({}, other.bodies, 9), /v9 SHA-256/)
  assert.throws(() => prepareSyntheticDisclosure(other.bodies), /v8 SHA-256/)
})

test('public v8 snapshot, disclosures and four synthetic-only policies', {skip}, async t => {
  const bodies = await readBodies(dir)
  const index = {}
  for (const lang of ['zh-CN', 'en'])
    index[lang] = JSON.parse(await readFile(join(dir, 'current.' + lang + '.json'), 'utf8')).data
  verifySyntheticSnapshot(index, bodies, 8)
  const {config, notice} = prepareSyntheticDisclosure(bodies)
  assert.equal(config.previousVersion, 8)
  assert.equal(config.photoReviewMode, 'manual')
  assert.equal(config.operationsAnalytics, true)
  assert.equal(notice.version, 9)
  const next = structuredClone(index)
  for (const rows of Object.values(next)) {
    const policy = rows.find(p => p.kind === 'privacy_notice')
    policy.version = 9
    policy.documentUrl = '/v1/policies/' + policy.id + '/9?locale=' + policy.locale
  }
  assert.equal(verifySyntheticSnapshot(next, notice.bodies, 9), notice.fingerprint)

  await t.test('both languages preserve limits, opt-in and mandatory photo review', () => {
    for (const lang of ['zh-CN', 'en']) {
      const body = notice.bodies[lang]
      for (const term of ['Google', 'Firebase', 'FCM']) assert.ok(body.includes(term))
      assert.match(body, lang === 'en' ? /synthetic test material only/ : /仅供使用虚构人物和合成资料/)
      assert.match(body, lang === 'en' ? /require a manual safety review/ : /须经人工安全审核/)
      assert.match(body, lang === 'en' ? /only after you opt in/ : /只有你主动开启后/)
      assert.match(body, lang === 'en' ? /Live payments are not enabled/ : /内测暂未开放真实支付/)
      assert.throws(() => prepareSyntheticDisclosure({...bodies, [lang]: bodies[lang] + ' altered'}), /v8 SHA-256/)
      assert.throws(() => verifySyntheticSnapshot(next, {...notice.bodies, [lang]: body + ' altered'}, 9), /v9 SHA-256/)
    }
  })

  await t.test('rejects scope, locale, contact, missing or duplicate entries and version drift', () => {
    for (const change of [
      rows => { rows.find(p => p.kind === 'private_photo_storage').materialScope = 'personal_material' },
      rows => { rows.find(p => p.kind === 'virtual_gift_storage').version++ },
      rows => { rows.find(p => p.kind === 'privacy_notice').locale = 'zh-CN' },
      rows => { rows.find(p => p.kind === 'privacy_notice').documentUrl = 'https://example.org' },
      rows => { rows.find(p => p.kind === 'private_story_storage').decisionRequired = false },
      rows => { rows.find(p => p.kind === 'privacy_notice').publicContact = 'https://example.org' },
      rows => rows.splice(rows.findIndex(p => p.kind === 'private_story_storage'), 1),
      rows => rows.push(rows.find(p => p.kind === 'private_person_photo_storage')),
    ]) {
      const altered = structuredClone(next)
      change(altered.en)
      assert.throws(() => verifySyntheticSnapshot(altered, notice.bodies, 9), /Unexpected en policy/)
    }
  })

  await t.test('Identity renders both privacy and account removal pages including retention', async () => {
    const {sendPublicPolicyPage} = await import('../../../backend/services/identity/dist/public-policy-page.js')
    const row = {version:9, public_contact:notice.publicContact, document_en:notice.bodies.en, document_zh_cn:notice.bodies['zh-CN']}
    for (const lang of ['zh-CN', 'en']) for (const page of ['privacy', 'delete-account']) {
      let status, html
      sendPublicPolicyPage({
        status(n){status=n; return this}, set(){return this}, type(){return this}, send(s){html=s},
      }, page, lang, row, true)
      assert.equal(status, 200)
      assert.ok(html.includes('/privacy-help'))
      assert.ok(html.includes(lang === 'en' ? 'linked delivery records' : '关联投递记录'))
      assert.ok(html.includes(page === 'privacy' ? 'Firebase' : '/?action=delete-account'))
    }
  })
})
