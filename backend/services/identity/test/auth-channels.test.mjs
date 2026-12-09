import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { NestFactory } from '@nestjs/core'
import { readConfig } from '../dist/config.js'
import { IdentityErrors, IdentityModule } from '../dist/http.js'
import { PasswordAuth } from '../dist/password.js'

test('delivery requires an explicit true flag, including with a mock connector', () => {
  const original = process.env
  try {
    process.env = {
      NODE_ENV: 'test', OIDC_CALLBACK_URL: 'http://localhost/v1/auth/callback',
      OIDC_ISSUER: 'http://localhost/oidc', OIDC_CLIENT_ID: 'fixture',
      OIDC_CLIENT_SECRET: 'fixture', DATABASE_URL: 'unused',
    }
    assert.equal(readConfig().smsDeliveryEnabled, false)
    process.env.OIDC_SMS_DELIVERY_ENABLED = 'true'
    assert.equal(readConfig().smsDeliveryEnabled, true)
    process.env.OIDC_SMS_DELIVERY_ENABLED = 'disabled'
    assert.throws(readConfig, /OIDC_SMS_DELIVERY_ENABLED/)
  } finally {
    process.env = original
  }
})

test('phone login, password and reset follow independent provider settings and delivery', async t => {
  const config = { issuer: new URL('https://issuer.invalid/oidc'), callbackUrl: 'https://app.invalid/v1/auth/callback', clientSecret: randomUUID(), smsDeliveryEnabled: false }
  const method = { identifier: 'phone', verificationCode: true, password: true }
  const experience = { signIn: { methods: [method] }, forgotPassword: { phone: true }, passwordPolicy: {} }
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url.href, 'https://issuer.invalid/api/.well-known/sign-in-exp')
    return Response.json(experience)
  })
  const service = new PasswordAuth({}, config, { useCredentialFences() {} }, {})
  t.after(() => service.close())
  const channels = async () => {
    const { enabled, smsEnabled, resetEnabled } = await service.policy()
    return { enabled, smsEnabled, resetEnabled }
  }
  assert.deepEqual(await channels(), { enabled: true, smsEnabled: false, resetEnabled: false })
  for (const purpose of ['manage', 'reset']) {
    await assert.rejects(service.start({ purpose }), { code: 'AUTH_PROVIDER_UNAVAILABLE' })
  }
  config.smsDeliveryEnabled = true
  assert.deepEqual(await channels(), { enabled: true, smsEnabled: true, resetEnabled: true })
  method.password = false
  assert.deepEqual(await channels(), { enabled: false, smsEnabled: true, resetEnabled: false })
  await assert.rejects(service.login({ purpose: 'switch' }), { code: 'AUTH_PROVIDER_UNAVAILABLE' })
  method.verificationCode = false
  assert.deepEqual(await channels(), { enabled: false, smsEnabled: false, resetEnabled: false })
  method.password = true
  assert.deepEqual(await channels(), { enabled: true, smsEnabled: false, resetEnabled: true })
  experience.forgotPassword.phone = false
  assert.deepEqual(await channels(), { enabled: true, smsEnabled: false, resetEnabled: false })
})

test('disabled delivery blocks requests to the provider even from an outdated client', async t => {
  const config = { origin: 'http://127.0.0.1', secure: false, smsDeliveryEnabled: false }
  let starts = 0
  const passwords = { policy: async () => ({ smsEnabled: false }) }
  const embedded = { start: async () => { starts++ } }
  const module = IdentityModule.register(config, {}, {}, {}, embedded, undefined, undefined, undefined, undefined, passwords)
  const app = await NestFactory.create(module, { logger: false })
  t.after(() => app.close())
  app.useGlobalFilters(new IdentityErrors())
  await app.listen(0, '127.0.0.1')
  const origin = await app.getUrl()
  for (const delivery of [false, true]) {
    config.smsDeliveryEnabled = delivery
    const response = await fetch(origin + '/v1/auth/sms-challenges', {
      method: 'POST', headers: { Origin: config.origin, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
      body: JSON.stringify({ dial: '+1', phone: '6505550101', purpose: 'sign_in' }),
    })
    assert.equal(response.status, 503)
    assert.equal((await response.json()).error.code, 'AUTH_PROVIDER_UNAVAILABLE')
  }
  assert.equal(starts, 0)
})
