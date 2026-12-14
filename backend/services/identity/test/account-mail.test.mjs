import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { accountEmailSender } from '../dist/account-mail.js'

const valid = {
  XIJIE_ACCOUNT_RESEND_API_KEY: 're_a_synthetic_local_key',
  XIJIE_ACCOUNT_EMAIL_FROM: 'accounts@send.example.org',
}
const message = {to:'visitor@example.org', purpose:'login', code:'004219', expiresIn:600, challengeId:randomUUID()}

test('only one complete transactional email transport can be configured', () => {
  assert.equal(accountEmailSender({}), undefined)
  for (const env of [
    { XIJIE_ACCOUNT_RESEND_API_KEY: valid.XIJIE_ACCOUNT_RESEND_API_KEY },
    { XIJIE_ACCOUNT_EMAIL_FROM: valid.XIJIE_ACCOUNT_EMAIL_FROM },
    { ...valid, XIJIE_ACCOUNT_EMAIL_FROM: 'a@example.org\nb@example.org' },
    { ...valid, XIJIE_ACCOUNT_EMAIL_FROM: 'sender@example.org,second@example.org' },
    { ...valid, XIJIE_ACCOUNT_EMAIL_FROM: 'onboarding@resend.dev', NODE_ENV:'production' },
    { ...valid, XIJIE_ACCOUNT_RESEND_API_KEY: 're_spaces and newline\n' },
    { ...valid, XIJIE_ACCOUNT_EMAIL_URL:'https://gateway.example.org' },
    { ...valid, XIJIE_ACCOUNT_EMAIL_TOKEN:'test-gateway-token' },
  ]) assert.throws(() => accountEmailSender(env), { message:'Invalid account email delivery configuration' })
})

test('each purpose has an English and Chinese email with a single recipient and purpose-specific subject', async t => {
  const send = accountEmailSender(valid)
  const wire = t.mock.method(globalThis,'fetch',async () => Response.json({id:randomUUID()}))
  const subjects = new Set()
  for (const locale of [undefined,'zh-CN']) {
    for (const purpose of ['register','bind','recover','login','reauthenticate','set-password']) {
      const challengeId = randomUUID()
      await send({...message,challengeId,purpose,locale})
      const [endpoint,init] = wire.mock.calls.at(-1).arguments
      const body = JSON.parse(init.body)
      assert.equal(endpoint,'https://api.resend.com/emails')
      assert.equal(init.method,'POST')
      assert.equal(init.redirect,'error')
      assert.equal(init.headers.Authorization,'Bearer '+valid.XIJIE_ACCOUNT_RESEND_API_KEY)
      assert.equal(init.headers['Idempotency-Key'],'account-code/'+challengeId)
      assert.equal(body.from,'Elynear <'+valid.XIJIE_ACCOUNT_EMAIL_FROM+'>')
      assert.deepEqual(body.to,[message.to])
      assert.match(body.text,/004219/)
      assert.match(body.text,locale ? /10 分钟/ : /10 minutes/)
      assert.ok(!body.subject.includes(message.code))
      assert.deepEqual(Object.keys(body).sort(),['from','subject','text','to'])
      subjects.add(body.subject)
    }
  }
  assert.equal(subjects.size,12)
})

test('an uncertain acceptance retries the identical message once with the original challenge key', async t => {
  const send = accountEmailSender(valid)
  let attempts = 0
  const wire = t.mock.method(globalThis,'fetch',async () => {
    if (++attempts===1) throw Error('test interrupted response')
    return Response.json({id:randomUUID()})
  })
  await send(message)
  assert.equal(wire.mock.callCount(),2)
  const [first,second] = wire.mock.calls.map(call=>call.arguments[1])
  assert.equal(first.body,second.body)
  assert.deepEqual(first.headers,second.headers)
  wire.mock.mockImplementation(async () => Response.json({message:'sensitive provider details'},{status:401}))
  await assert.rejects(send(message),{code:'AUTH_PROVIDER_UNAVAILABLE',message:'AUTH_PROVIDER_UNAVAILABLE'})
  assert.equal(wire.mock.callCount(),3)
  wire.mock.mockImplementation(async () => Response.json({}))
  await assert.rejects(send(message),{code:'AUTH_PROVIDER_UNAVAILABLE',message:'AUTH_PROVIDER_UNAVAILABLE'})
  assert.equal(wire.mock.callCount(),5)
})

test('custom gateway retains its four wire fields when a localized challenge is sent',async t => {
  const send = accountEmailSender({XIJIE_ACCOUNT_EMAIL_URL:'https://gateway.example.org/otp',XIJIE_ACCOUNT_EMAIL_TOKEN:'synthetic-gateway-token'})
  const wire = t.mock.method(globalThis,'fetch',async()=>new Response(null,{status:202}))
  await send({...message,locale:'zh-CN'})
  const [,init] = wire.mock.calls[0].arguments
  const {challengeId,...legacy} = message
  assert.deepEqual(JSON.parse(init.body),legacy)
  assert.equal(init.headers['Idempotency-Key'],undefined)
})
