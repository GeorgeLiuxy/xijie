import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { NestFactory } from '@nestjs/core'
import { IdentityErrors, IdentityModule } from '../dist/http.js'

test('phone entry points reject malformed mainland mobile numbers before contacting a provider', async t => {
  const config = { origin: 'http://127.0.0.1', secure: false, smsDeliveryEnabled: true }
  const calls = []
  const challenge = async ({ phone }) => { calls.push(phone); return { id: randomUUID() } }
  const passwords = { policy: async () => ({ smsEnabled: true }), start: challenge, login: async ({ phone }) => { calls.push(phone); return 'test-session' } }
  const module = IdentityModule.register(config, {}, {}, {}, { start: challenge }, undefined, undefined, undefined, undefined, passwords)
  const app = await NestFactory.create(module, { logger: false })
  t.after(() => app.close())
  app.useGlobalFilters(new IdentityErrors())
  await app.listen(0, '127.0.0.1')
  const origin = await app.getUrl()
  for (const [route, input, success] of [
    ['sms-challenges', { purpose: 'sign_in' }, 201],
    ['password-attempts', { purpose: 'sign_in', password: 'test-password' }, 200],
    ['password-challenges', { purpose: 'reset' }, 201],
  ]) {
    for (const [dial, phone, valid] of [
      ['+86', '1390000123', false], ['+86', '139000012345', false], ['+86', '8613900001234', false],
      ['+86', '13900001234', true], ['+852', '21234567', true], ['+1', '6505550101', true],
    ]) {
      const before = calls.length
      const response = await fetch(`${origin}/v1/auth/${route}`, {
        method: 'POST', headers: { Origin: config.origin, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
        body: JSON.stringify({ dial, phone, ...input }),
      })
      assert.equal(response.status, valid ? success : 400, route + ': ' + await response.text())
      assert.deepEqual(calls.slice(before), valid ? [dial + phone] : [])
    }
  }
})
