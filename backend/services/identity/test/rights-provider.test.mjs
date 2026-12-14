import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RightsDependencies } from '../dist/rights-provider.js'
import { readRightsConfig } from '../dist/rights-config.js'

const config = {
  issuer: new URL('https://id.example.test/oidc'),
  deleteProviderUsers: true,
  managementClientId: 'fixture-client',
  managementClientSecret: 'fixture-secret',
  managementResource: 'https://default.logto.app/api',
}
const identity = { issuer: config.issuer.href, subject: 'fixture-user' }
const failed = { status: 503, code: 'IDENTITY_PROVIDER_DELETE_FAILED' }

test('production rights require private, independent service routes and credentials, even with local accounts only', () => {
  const previous=process.env
  const env={NODE_ENV:'production',DATA_RIGHTS_ENABLED:'true',XIJIE_DATA_RIGHTS_SERVICE_TOKEN:'a'.repeat(64),DATA_EXPORT_ENCRYPTION_KEY:'b'.repeat(64)}
  for (const domain of ['PEOPLE','CONVERSATIONS','MEMORIES','SOCIAL','MEDIA','GIFTS']) env['XIJIE_'+domain+'_URL']='https://'+domain.toLowerCase()+'.internal.example'
  const read=changes=>{
    process.env={...env,...changes}
    return readRightsConfig({...config,origin:'https://app.example.test'})
  }
  try {
    assert.equal(read({}).deleteProviderUsers,false)
    assert.equal(read({DATA_RIGHTS_ENABLED:'false',XIJIE_GIFTS_URL:undefined}).enabled,false)
    for (const invalid of [
      {DATA_RIGHTS_ENABLED:'tru'}, {XIJIE_PEOPLE_URL:undefined}, {XIJIE_MEDIA_URL:undefined},
      {XIJIE_SOCIAL_URL:env.XIJIE_GIFTS_URL},{XIJIE_MEDIA_URL:'https://app.example.test'},
      {XIJIE_GIFTS_URL:config.issuer.origin}, {XIJIE_CONVERSATIONS_URL:'http://127.0.0.1:3103'},
      {DATA_EXPORT_ENCRYPTION_KEY:'A'.repeat(64)}, {XIJIE_ACCOUNT_SECRET:'B'.repeat(64)},
      {XIJIE_PEOPLE_SERVICE_TOKEN:env.XIJIE_DATA_RIGHTS_SERVICE_TOKEN},
    ]) assert.throws(()=>read(invalid))
  } finally {process.env=previous}
})

test('a cross-domain or malformed erasure acknowledgement cannot complete a service checkpoint', async () => {
  const row={account_id:'fixture',id:'receipt'}
  const result={accountId:row.account_id,requestId:row.id,alreadyErased:false,erasedAt:new Date().toISOString()}
  const adapter = patch=>new RightsDependencies({...config,peopleUrl:new URL('https://people.internal.example')},async()=>Response.json({data:{...result,...patch}}))
  for (const invalid of [{domain:'memories'},{accountId:'other'},{erasedAt:1},{requestId:'another'}])
    await assert.rejects(adapter(invalid).erase('people',row),{code:'DEPENDENCY_UNAVAILABLE'})
  for (const valid of [{},{domain:'people'}])
    assert.equal((await adapter(valid).erase('people',row)).erasedAt,result.erasedAt)
})

test('Gifts acknowledgements cannot expose arbitrary ledger or payment data via a public receipt', async () => {
  const row={account_id:'fixture',id:'receipt'}
  const adapter=financialRetention=>new RightsDependencies({...config,giftsUrl:new URL('https://gifts.internal.example')},async()=>Response.json({
    data:{accountId:row.account_id,requestId:row.id,alreadyErased:false,erasedAt:new Date().toISOString(),
      checkedAt:new Date().toISOString(),allowed:true,financialRetention}
  }))
  for(const details of [{status:'none'},{status:'retained',archiveId:'292787c8-4e6f-488e-856b-150975a0509b',policyVersion:'internal-1',retainUntil:new Date().toISOString()}]){
    const service=adapter({...details,raw:'private receipt data'})
    assert.deepEqual((await service.financialPreflight(row)).financialRetention,details)
    assert.deepEqual((await service.erase('gifts',row)).financialRetention,details)
  }
  await assert.rejects(adapter({status:'retained'}).erase('gifts',row),{code:'DEPENDENCY_UNAVAILABLE'})
})
// Logto 1.46 GET and DELETE /api/users/:userId for a nonexistent id.
const missing = () => Response.json(
  { code: 'entity.not_found', message: 'The resource does not exist.' }, { status: 404 },
)

function provider(...responses) {
  const calls = []
  const adapter = new RightsDependencies(config, async (url, init) => {
    calls.push([url.href, init.method, init.redirect, init.headers.Authorization])
    if (calls.length === 1) return Response.json({ access_token: 'fixture', token_type: 'Bearer' })
    return responses.shift()
  })
  return { adapter, calls }
}

test('a successful Logto delete needs no read, a retry verifies absence at the same user URL', async () => {
  const first = provider(new Response(null, { status: 204 }))
  await first.adapter.deleteProviderIdentity(identity)
  assert.equal(first.calls.length, 2)
  const retry = provider(missing(), missing())
  await retry.adapter.deleteProviderIdentity(identity)
  assert.deepEqual(retry.calls.slice(1), ['DELETE', 'GET'].map(method => [
    'https://id.example.test/api/users/fixture-user', method, 'error', 'Bearer fixture',
  ]))
})

test('unrecognized 404s and gateway failures never complete deletion or trigger a second request', async () => {
  for (const response of [
    new Response(null, { status: 404 }),
    new Response('Not Found', { status: 404 }),
    new Response('<html>Not Found</html>', { status: 404, headers: { 'Content-Type': 'text/html' } }),
    new Response('{"code":"entity.not_found"}', { status: 404 }),
    new Response('{', { status: 404, headers: { 'Content-Type': 'application/json' } }),
    Response.json({ code: 'route.not_found' }, { status: 404 }),
    Response.json({ code: 'entity.not_found' }, { status: 403 }),
    new Response(null, { status: 502 }),
  ]) {
    const { adapter, calls } = provider(response)
    await assert.rejects(adapter.deleteProviderIdentity(identity), failed)
    assert.equal(calls.length, 2)
  }
})

test('an existing user, ambiguous 404 or unavailable confirmation must leave deletion retryable', async () => {
  for (const response of [
    Response.json({ id: identity.subject }),
    new Response('Not Found', { status: 404 }),
    Response.json({ code: 'unauthorized' }, { status: 401 }),
    new Response(null, { status: 503 }),
  ]) {
    const { adapter, calls } = provider(missing(), response)
    await assert.rejects(adapter.deleteProviderIdentity(identity), failed)
    assert.equal(calls.length, 3)
  }
})

test('malformed subjects cannot change the management URL', async () => {
  for (const subject of ['', '.', '..', '../users', 'a/b', 'a\\b', '%2e%2e', 'x'.repeat(129)]) {
    const { adapter, calls } = provider()
    await assert.rejects(adapter.deleteProviderIdentity({ ...identity, subject }), failed)
    assert.equal(calls.length, 0)
  }
})
