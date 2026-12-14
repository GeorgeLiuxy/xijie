import 'reflect-metadata'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { NestFactory } from '@nestjs/core'
import { preparePrivacyNotice } from '../scripts/privacy-notice.mjs'
import { IdentityErrors, IdentityModule, identityHeaders } from '../dist/http.js'

function release(publicContact, previousVersion = 5, operationsAnalytics) {
  const value = preparePrivacyNotice({
    publicContact, previousVersion, operationsAnalytics,
    'zh-CN': { operator: '隔离测试机构', dataUses: '保存在本机', recipientsAndRegions: '不离开测试环境', retention: '测试结束时清除。\n\n第二段保留说明。' },
    en: { operator: 'QA & Review', dataUses: 'Local records', recipientsAndRegions: 'Test environment', retention: 'Remove after testing.\n\nSecond paragraph.' },
  })
  return { version: value.version, document_en: value.bodies.en, document_zh_cn: value.bodies['zh-CN'], public_contact: publicContact }
}

async function server(t, state) {
  const config = { origin: 'http://127.0.0.1', secure: false }
  const module = IdentityModule.register(config, {}, {}, { publicPrivacyNotice: async () => state.current }, undefined, state.rights)
  const app = await NestFactory.create(module, { logger: false })
  t.after(() => app.close())
  app.use(identityHeaders)
  app.useGlobalFilters(new IdentityErrors())
  await app.listen(0, '127.0.0.1')
  return (await app.getUrl()) + '/v1/policies/'
}

test('both policy pages link to localized support and only an enabled deletion page offers self-service', async t => {
  const current = release('https://app.reunion.chat/privacy-help')
  for (const rights of [undefined, {}]) {
    const root = await server(t, { current, rights })
    for (const locale of ['zh-CN', 'en']) {
      for (const path of ['privacy', 'delete-account']) {
        const res = await fetch(root + path + '?locale=' + locale)
        assert.equal(res.status, 200)
        const html = await res.text()
        assert.ok(html.includes('href="https://app.reunion.chat/privacy-help?locale=' + locale + '"'))
        assert.equal(html.includes('href="/?action=delete-account"'), !!rights && path === 'delete-account')
        assert.doesNotMatch(html, /<form|<script|<input|<iframe/)
      }
    }
  }
})

test('anonymous HTML follows the live privacy publication and opens a contact channel without submitting data', async t => {
  const domain = 'qa-' + randomUUID() + '.org'
  const state = { current: release('privacy+rights@' + domain) }
  const root = await server(t, state)
  for (const locale of ['en', 'zh-CN']) {
    const cn = locale === 'zh-CN'
    for (const path of ['privacy', 'delete-account']) {
      const res = await fetch(root + path + '?locale=' + locale)
      assert.equal(res.status, 200)
      assert.equal(res.headers.get('cache-control'), 'no-store')
      assert.equal(res.headers.get('content-language'), locale)
      assert.equal(res.headers.get('referrer-policy'), 'no-referrer')
      assert.equal(res.headers.get('set-cookie'), null)
      assert.match(res.headers.get('content-type'), /^text\/html/)
      const html = await res.text()
      const hash = createHash('sha256').update(html.match(/<style>([\s\S]*?)<\/style>/)[1]).digest('base64')
      assert.ok(res.headers.get('content-security-policy').includes("style-src 'sha256-" + hash + "'"))
      assert.match(res.headers.get('content-security-policy'), /frame-ancestors 'none'/)
      assert.ok(html.includes('href="?locale=' + (cn ? 'en' : 'zh-CN') + '"'))
      assert.ok(html.includes('/v1/policies/' + (path === 'privacy' ? 'delete-account' : 'privacy') + '?locale=' + locale))
      assert.doesNotMatch(html, /<form|<script|<input|<iframe/)
      assert.ok(html.includes(cn ? '第二段保留说明。' : 'Second paragraph.'))
      if (path === 'privacy') {
        assert.ok(html.includes(cn ? '隔离测试机构' : 'QA &amp; Review'))
        assert.ok(html.includes(cn ? '西界隐私政策 · 第 6 版' : 'Privacy Policy · Version 6'))
      } else {
        assert.ok(html.includes('href="mailto:privacy%2Brights@' + domain + '?subject='))
        assert.ok(html.includes(cn ? '我 → 账号管理 → 注销账号' : 'Me → Manage account → Delete account'))
      }
    }
  }
  state.current = release('https://' + domain + '/request?type=privacy&lang=en', 6)
  const updated = await (await fetch(root + 'delete-account?locale=en')).text()
  assert.ok(updated.includes('href="https://' + domain + '/request?type=privacy&amp;lang=en"'))
  assert.doesNotMatch(updated, /mailto:/)
  assert.equal((await fetch(root + 'delete-account', { method: 'POST' })).status, 404)
  assert.equal((await fetch(root + 'delete-account?locale=en&locale=zh-CN')).status, 400)
})

test('reviewed operations disclosures reach both languages and the deletion page without changing previous releases', async t => {
  const contact = 'rights@qa-' + randomUUID() + '.org'
  const state = { current: release(contact, 5, true) }
  assert.deepEqual(release(contact, 5, false), release(contact))
  assert.throws(() => release(contact, 5, 'false'), /boolean/)
  assert.doesNotMatch(release(contact).document_en, /Usage analytics/)
  const root = await server(t, state)
  for (const locale of ['zh-CN', 'en']) {
    const zh = locale === 'zh-CN'
    for (const path of ['privacy', 'delete-account']) {
      const res = await fetch(root + path + '?locale=' + locale)
      assert.equal(res.status, 200)
      const html = await res.text()
      assert.match(html, zh ? /30 个自然日/ : /30 calendar days/)
      assert.match(html, zh ? /2 分钟/ : /two minutes/)
      if (path === 'privacy') {
        assert.match(html, zh ? /使用统计默认关闭/ : /Usage analytics are off by default/)
        assert.match(html, zh ? /不包含对话或回忆/ : /no chats or memories/)
      }
    }
  }
})

test('an absent, development, unsafe or inconsistent notice cannot advertise a deletion destination', async t => {
  const state = { current: null }
  const root = await server(t, state)
  const valid = release('privacy@qa-' + randomUUID() + '.org')
  const unsafe = text => ({
    ...valid, public_contact: text,
    document_en: valid.document_en.replace(valid.public_contact, text),
    document_zh_cn: valid.document_zh_cn.replace(valid.public_contact, text),
  })
  for (const current of [null, { ...valid, public_contact: null }, { ...valid, document_en: 'Development only' },
    { ...valid, document_zh_cn: valid.document_zh_cn.replace(valid.public_contact, 'other') },
    { ...valid, version: 9 }, unsafe('javascript:alert(1)'), unsafe('https://example.org/'),
    unsafe('https://127.0.0.1/'), unsafe('https://user:pass@domain.org/'), unsafe('a@domain.org?bcc=a@domain.org')]) {
    state.current = current
    for (const path of ['privacy', 'delete-account']) {
      const res = await fetch(root + path + '?locale=en')
      assert.equal(res.status, 503)
      assert.doesNotMatch(await res.text(), /mailto:|https:|javascript:|Development only|@qa-/)
    }
  }
  state.current = { ...valid, document_en: valid.document_en.replace('Remove after testing.', '<script>alert(1)</script>') }
  for (const path of ['privacy', 'delete-account']) {
    const res = await fetch(root + path + '?locale=en')
    assert.equal(res.status, 200)
    const html = await res.text()
    assert.doesNotMatch(html, /<script>/)
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
  }
})
