import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {mkdtemp,writeFile,rm} from 'node:fs/promises'
import {resolve,join,dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
import {spawnSync} from 'node:child_process'
import {plan, validatePlayWorkers, validatePlayDeployment} from './launch.mjs'

test('Enabled Play payments require a matching settlement worker', () => {
 const api={service:'gifts',entry:'main',env:{GIFTS_GOOGLE_PLAY_PAYMENTS_ENABLED:'true',GIFTS_GOOGLE_PLAY_VERIFICATION_MODE:'test'}}
 const worker={...api,entry:'worker'}
 assert.throws(()=>validatePlayWorkers([api]),/settlement worker/)
 assert.throws(()=>validatePlayWorkers([api,{...worker,env:{...api.env,GIFTS_GOOGLE_PLAY_VERIFICATION_MODE:'live'}}]),/mismatch/)
 assert.doesNotThrow(()=>validatePlayWorkers([api,worker]))
})
test('Play checks the packaged origin, all API origins, login handoff and web cashier isolation', () => {
  const origin = 'https://app.links-fixture.com'
  const items = ['identity','people','conversations','memories','social','media','gifts'].map(service => ({
    service, entry: 'main', env: service === 'identity' ? {
      OIDC_CALLBACK_URL: origin + '/v1/auth/callback', OIDC_GOOGLE_ENABLED: 'true', OIDC_NATIVE_HANDOFF_ENABLED: 'true'
    } : { [service.toUpperCase() + '_WEB_ORIGIN']: origin }
  }))
  assert.throws(() => validatePlayDeployment(items.slice(0, -1), origin), /gifts/)
  assert.throws(() => validatePlayDeployment(items, origin), /workers/)
  const identity = items[0].env
  Object.assign(identity, {
    OIDC_ISSUER:'https://auth.links-fixture.com/oidc', DATA_RIGHTS_ENABLED:'true',
    CONTENT_REPORTS_ENABLED:'true', DATA_EXPORT_ENCRYPTION_KEY:'key',
    XIJIE_DATA_RIGHTS_SERVICE_TOKEN:'rights', XIJIE_CONTENT_REVIEW_SERVICE_TOKEN:'reports'
  })
  for (const {service,env} of items.slice(1)) {
    const prefix = 'XIJIE_'+service.toUpperCase()
    identity[prefix+'_URL'] = 'https://'+service+'.links-fixture.com'
    env[prefix+'_SERVICE_TOKEN'] = identity[prefix+'_SERVICE_TOKEN'] = service
    env.XIJIE_DATA_RIGHTS_SERVICE_TOKEN = 'rights'
    if (['conversations','social'].includes(service)) env.XIJIE_CONTENT_REVIEW_SERVICE_TOKEN = 'reports'
  }
  items.push({service:'identity',entry:'reports-worker',env:{...identity}},
    {service:'identity',entry:'rights-worker',env:{...identity,LOGTO_MANAGEMENT_DELETE_USERS:'true',
      LOGTO_MANAGEMENT_CLIENT_ID:'fixture',LOGTO_MANAGEMENT_CLIENT_SECRET:'fixture'}})
  validatePlayDeployment(items, origin)
  for (const [index,key] of [[8,'LOGTO_MANAGEMENT_DELETE_USERS'],[8,'XIJIE_MEDIA_URL'],
    [8,'DATA_EXPORT_ENCRYPTION_KEY'],[8,'DATA_RIGHTS_QUEUE_SCHEMA'],[7,'CONTENT_REPORTS_ENABLED'],
    [1,'XIJIE_PEOPLE_SERVICE_TOKEN'],[2,'XIJIE_CONTENT_REVIEW_SERVICE_TOKEN'],[6,'XIJIE_DATA_RIGHTS_SERVICE_TOKEN']]) {
    const invalid = structuredClone(items)
    invalid[index].env[key] = 'different'
    assert.throws(() => validatePlayDeployment(invalid, origin), /deletion|report|connection/)
  }
  assert.throws(() => validatePlayDeployment(items, 'https://other.links-fixture.com'), /login/)
  assert.throws(() => validatePlayDeployment(items, 'https://app.example.test'))
  assert.throws(() => validatePlayDeployment([...items, { service:'gifts', entry:'worker', env:{ GIFTS_COMMERCE_ENABLED:'true' } }], origin), /checkout/)
  items[1].env.PEOPLE_WEB_ORIGIN = 'https://other.links-fixture.com'
  assert.throws(() => validatePlayDeployment(items, origin), /people/)
  items[0].env.OIDC_NATIVE_HANDOFF_ENABLED = 'false'
  assert.throws(() => validatePlayDeployment(items, origin), /handoff/)
})

test('production planning rejects ambient secrets, public bind, shared databases and reused role tokens without starting any service',async()=>{
 const base=resolve(dirname(fileURLToPath(import.meta.url)),'../../.tmp'),dir=await mkdtemp(join(base,'production-plan-')),config=join(dir,'runtime.json'),env=join(dir,'people.env')
 const token=randomBytes(32).toString('hex'),body=['NODE_ENV=production','DATABASE_URL=postgres://synthetic:unusable@127.0.0.1:1/production_plan_only','PEOPLE_WEB_ORIGIN=https://app.example.test','XIJIE_IDENTITY_URL=https://identity.example.test','XIJIE_PEOPLE_SERVICE_TOKEN='+token].join('\n')
 const manifest={version:1,processes:[{id:'people-api',service:'people',entry:'main',envFile:env,enabled:true}]}
 try{
  await writeFile(config,JSON.stringify(manifest),{mode:0o600});await writeFile(env,body,{mode:0o600})
  const items=await plan(config);assert.equal(items.length,1);assert.equal(items[0].env.MODEL_API_KEY,undefined)
  assert.equal(items[0].entry,'main')
  assert.equal(items[0].executable,join(items[0].cwd,'dist','main.js'))
  await writeFile(env,body+'\nXIJIE_LOGIN_POLICY_TOKEN='+token)
  await assert.rejects(plan(config),/identity login policy credential/)
  await writeFile(env,body+'\nXIJIE_ACCOUNT_SECRET='+token)
  await assert.rejects(plan(config),/belong to the identity service/)
  await writeFile(env,body)
  const checked=spawnSync(process.execPath,['deploy/production/launch.mjs','check','--config',config],{cwd:resolve(base,'..'),encoding:'utf8'});assert.equal(checked.status,0,checked.stderr);assert.match(checked.stdout,/No network/)
  for(const [suffix,pattern]of [['\nPEOPLE_HOST=0.0.0.0',/loopback/],['\nNODE_TLS_REJECT_UNAUTHORIZED=0',/TLS/],['\nMODEL_API_KEY=secret',/MODEL_API_KEY_FILE/],['\nXIJIE_MEMORIES_SERVICE_TOKEN='+token,/independent/]]){await writeFile(env,body+suffix);await assert.rejects(plan(config),pattern)}
  await writeFile(env,body);await writeFile(config,JSON.stringify({...manifest,processes:[...manifest.processes,{id:'arbitrary',service:'identity',entry:'shell',envFile:env,enabled:true}]}));await assert.rejects(plan(config),/runtime process/)
 }finally{assert.equal(dirname(dir),base);assert.ok(dir.startsWith(join(base,'production-plan-')));await rm(dir,{recursive:true,force:true})}
})

test('static check covers deferred voice and report/operator configuration before any database or provider connection',async()=>{
 const base=resolve(dirname(fileURLToPath(import.meta.url)),'../../.tmp'),dir=await mkdtemp(join(base,'production-plan-')),config=join(dir,'runtime.json'),env=join(dir,'service.env'),operators=join(dir,'operators.json'),token=randomBytes(32).toString('hex'),other=randomBytes(32).toString('hex')
 const common='NODE_ENV=production\nDATABASE_URL=postgres://synthetic:unusable@127.0.0.1:1/preflight_only\n',check=()=>spawnSync(process.execPath,['deploy/production/launch.mjs','check','--config',config],{cwd:resolve(base,'..'),encoding:'utf8',timeout:5000}),manifest=service=>({version:1,processes:[{id:service+'-api',service,entry:'main',envFile:env,enabled:true}]})
 try{
  await writeFile(config,JSON.stringify(manifest('conversations')),{mode:0o600});const voice=common+'CONVERSATIONS_WEB_ORIGIN=https://app.example.test\nXIJIE_IDENTITY_URL=https://identity.example.test\nXIJIE_PEOPLE_URL=https://people.example.test\nXIJIE_CONVERSATIONS_SERVICE_TOKEN='+token;await writeFile(env,voice,{mode:0o600});assert.equal(check().status,0)
  for(const invalid of ['VOICE_CALL_MAX_SECONDS=121','VOICE_CALLS_ENABLED=maybe','VOICE_MODEL=unrelated-model','MODEL_BASE_URL=https://other.example.test/v1','MODEL_API_KEY_FILE=relative.key']){await writeFile(env,voice+'\n'+invalid);const result=check();assert.equal(result.status,1,invalid);assert.match(result.stderr,/Configuration validation failed/)}
  await writeFile(config,JSON.stringify(manifest('identity')),{mode:0o600});const identity=common+'OIDC_CALLBACK_URL=https://app.example.test/v1/auth/callback\nOIDC_ISSUER=https://login.example.test/oidc\nOIDC_CLIENT_ID=synthetic\nOIDC_CLIENT_SECRET=synthetic';await writeFile(env,identity);assert.equal(check().status,0)
  for(const invalid of ['CONTENT_REPORTS_ENABLED=maybe','CONTENT_REPORTS_ENABLED=true','XIJIE_LOGIN_POLICY_TOKEN=short',
    'XIJIE_ACCOUNT_SECRET=short','XIJIE_ACCOUNT_SECRET='+token+'\nXIJIE_LOGIN_POLICY_TOKEN='+token,
    'XIJIE_ACCOUNT_PASSWORDLESS_EMAIL_ENABLED=true',
    'XIJIE_ACCOUNT_PASSWORDLESS_EMAIL_ENABLED=maybe',
    'XIJIE_ACCOUNT_SECRET='+token+'\nXIJIE_ACCOUNT_RESEND_API_KEY=re_'+other,
    'XIJIE_ACCOUNT_SECRET='+token+'\nXIJIE_ACCOUNT_EMAIL_FROM=accounts@mail.example.test',
    'XIJIE_ACCOUNT_SECRET='+token+'\nXIJIE_ACCOUNT_EMAIL_URL=https://mail.example.test',
    'XIJIE_ACCOUNT_EMAIL_URL=https://mail.example.test\nXIJIE_ACCOUNT_EMAIL_TOKEN='+other,
    'XIJIE_ACCOUNT_SECRET='+token+'\nXIJIE_ACCOUNT_EMAIL_URL=http://mail.example.test\nXIJIE_ACCOUNT_EMAIL_TOKEN='+other,
    'XIJIE_LOGIN_POLICY_TOKEN='+token+'\nXIJIE_PEOPLE_SERVICE_TOKEN='+token]){
      await writeFile(env,identity+'\n'+invalid)
      assert.equal(check().status,1,invalid.split('\n').map(line=>line.split('=')[0]).join(', '))
  }
  await writeFile(env,identity+'\nXIJIE_ACCOUNT_SECRET='+token+'\nXIJIE_ACCOUNT_EMAIL_URL=https://mail.example.test\nXIJIE_ACCOUNT_EMAIL_TOKEN='+other)
  assert.equal(check().status,0)
  await writeFile(env,identity+'\nXIJIE_ACCOUNT_SECRET='+token+'\nXIJIE_ACCOUNT_EMAIL_URL=https://mail.example.test\nXIJIE_ACCOUNT_EMAIL_TOKEN='+other+'\nXIJIE_ACCOUNT_PASSWORDLESS_EMAIL_ENABLED=true')
  assert.equal(check().status,0)
  await writeFile(env,identity+'\nXIJIE_ACCOUNT_SECRET='+token+'\nXIJIE_ACCOUNT_RESEND_API_KEY=re_'+other+'\nXIJIE_ACCOUNT_EMAIL_FROM=accounts@mail.example.test\nXIJIE_ACCOUNT_PASSWORDLESS_EMAIL_ENABLED=true')
  assert.equal(check().status,0)
  await writeFile(env,identity+'\nXIJIE_LOGIN_POLICY_TOKEN='+token)
  assert.equal(check().status,0)
  await writeFile(operators,JSON.stringify([{id:'local-synthetic-reviewer',tokenHash:'a'.repeat(64),scopes:['reports:read','reports:resolve']}]),{mode:0o600});const valid=identity+'\nCONTENT_REPORTS_ENABLED=true\nXIJIE_CONTENT_REVIEW_SERVICE_TOKEN='+other+'\nCONTENT_REVIEW_OPERATORS_FILE='+operators+'\nXIJIE_CONVERSATIONS_URL=https://conversations.example.test\nXIJIE_SOCIAL_URL=https://social.example.test';await writeFile(env,valid);assert.equal(check().status,0)
  await writeFile(operators,JSON.stringify([{id:'local-synthetic-reviewer',tokenHash:'a'.repeat(64),scopes:['arbitrary:admin']}]),{mode:0o600});assert.equal(check().status,1)
 }finally{assert.equal(dirname(dir),base);assert.ok(dir.startsWith(join(base,'production-plan-')));await rm(dir,{recursive:true,force:true})}
})
