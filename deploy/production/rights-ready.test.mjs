import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {validateRightsDeployment, checkDatabase, checkRoutes, prepareQueue} from './rights-ready.mjs'

const fixture = () => {
  const domains = ['people','conversations','memories','social','media','gifts']
  const secret = () => randomBytes(32).toString('hex')
  const env = {DATA_RIGHTS_ENABLED:'true', DATABASE_URL:'postgres://fixture@localhost/test',
    OIDC_ISSUER:'https://login.example.test/oidc', OIDC_CALLBACK_URL:'https://app.example.test/v1/auth/callback',
    XIJIE_DATA_RIGHTS_SERVICE_TOKEN:secret(), DATA_EXPORT_ENCRYPTION_KEY:secret(),
    XIJIE_IDENTITY_URL:'https://identity.private.test'}
  const services = domains.map(service=>{
    const k = 'XIJIE_'+service.toUpperCase()
    env[k+'_SERVICE_TOKEN']=secret()
    env[k+'_URL']='https://'+service+'.private.test'
    return {service,entry:'main',env:{[k+'_SERVICE_TOKEN']:env[k+'_SERVICE_TOKEN'],
      XIJIE_DATA_RIGHTS_SERVICE_TOKEN:env.XIJIE_DATA_RIGHTS_SERVICE_TOKEN,XIJIE_IDENTITY_URL:env.XIJIE_IDENTITY_URL}}
  })
  return [{service:'identity',entry:'main',env},{service:'identity',entry:'rights-worker',env:{...env}},...services]
}

test('seven service APIs and a matching worker are sufficient for first-party access',()=>{
  const items=fixture()
  validateRightsDeployment(items)
  assert.throws(()=>validateRightsDeployment(items.filter(item=>item.entry==='main')),/Missing.*worker/)
  for (const item of items.filter(p=>p.service!=='identity')) {
    assert.throws(()=>validateRightsDeployment(items.filter(p=>p!==item)),/Require one API/)
    const changed=structuredClone(items)
    changed.find(v=>v.service===item.service).env.XIJIE_DATA_RIGHTS_SERVICE_TOKEN='c'.repeat(64)
    assert.throws(()=>validateRightsDeployment(changed),/Mismatched service credentials/)
  }
  for (const k of ['DATABASE_URL','XIJIE_PEOPLE_URL','XIJIE_MEDIA_URL','XIJIE_GIFTS_URL','DATA_EXPORT_ENCRYPTION_KEY',
    'XIJIE_DATA_RIGHTS_SERVICE_TOKEN','DATA_RIGHTS_ENABLED','DATA_RIGHTS_QUEUE_SCHEMA','OIDC_ISSUER']) {
    const changed=fixture()
    changed[1].env[k]='other'
    assert.throws(()=>validateRightsDeployment(changed),undefined,k)
  }
})
test('reject reused keys, public or duplicate origins and a mismatched Identity return route',()=>{
  for (const mutate of [
    ([api])=>api.env.XIJIE_DATA_RIGHTS_SERVICE_TOKEN=api.env.DATA_EXPORT_ENCRYPTION_KEY,
    ([api,,peer])=>peer.env.UNRELATED_SECRET=api.env.DATA_EXPORT_ENCRYPTION_KEY,
    ([,,peer])=>peer.env.DATA_EXPORT_ENCRYPTION_KEY='d'.repeat(64),
    ([api])=>api.env.XIJIE_PEOPLE_URL=api.env.XIJIE_SOCIAL_URL,
    ([api])=>api.env.XIJIE_PEOPLE_URL='https://app.example.test',
    ([api])=>api.env.XIJIE_GIFTS_URL='http://gifts.private.test',
    ([api])=>api.env.XIJIE_MEDIA_URL='https://disabled.invalid',
    ([,,peer])=>peer.env.XIJIE_IDENTITY_URL='https://unrelated.private.test',
    ([api])=>api.env.DATA_RIGHTS_QUEUE_SCHEMA='public',
  ]) {
    const items=fixture()
    mutate(items)
    assert.throws(()=>validateRightsDeployment(items),e=>!e.message.includes(items[0].env.DATA_EXPORT_ENCRYPTION_KEY))
  }
})

test('database probes roll back read-only checks and cannot waive undeleted external identities',async()=>{
  const env=fixture()[1].env
  const sql=[]
  let count=0, unknown=0, grants=[], ready=true, owner=true
  const db={async query(s,params){
    sql.push(s)
    if(s.includes('pg_namespace'))return {rows:[{safe:owner}]}
    if(s.includes('jsonb_to_recordset')){
      const checks=JSON.parse(params[0])
      assert.ok(checks.some(({name,op})=>name==='outbox_events'&&op==='INSERT'))
      assert.ok(checks.some(({name,op})=>name==='account_credentials'&&op==='DELETE'))
      return {rows:grants,rowCount:grants.length}
    }
    if(s.includes('auth_identities')) {
      assert.match(s,/a\.status <> 'deleted'/)
      assert.doesNotMatch(s,/i\.status/)
      return {rows:[{n:count,unknown}]}
    }
    if(s.includes('.queue'))return {rowCount:ready?1:0}
    assert.ok(['BEGIN READ ONLY','ROLLBACK'].includes(s))
  }}
  await checkDatabase(db,env)
  ready=false
  await assert.rejects(checkDatabase(db,env),/queue missing/)
  await checkDatabase(db,env,true)
  count=1
  await assert.rejects(checkDatabase(db,env,true),/provider deletion/)
  Object.assign(env,{LOGTO_MANAGEMENT_DELETE_USERS:'true',LOGTO_MANAGEMENT_CLIENT_ID:'id',LOGTO_MANAGEMENT_CLIENT_SECRET:'fixture'})
  await checkDatabase(db,env,true)
  unknown=1
  await assert.rejects(checkDatabase(db,env,true),/Unsupported external/)
  grants=[{name:'account_credentials',op:'DELETE'}]
  await assert.rejects(checkDatabase(db,env,true),/account_credentials.DELETE/)
  owner=false
  await assert.rejects(checkDatabase(db,env,true),/non-superuser/)
  assert.equal(sql.filter(s=>s==='BEGIN READ ONLY').length,sql.filter(s=>s==='ROLLBACK').length)
})

test('grant template and read-only preflight cover erasure helpers, triggers, slot locks and exports', async()=>{
  const source=await readFile(new URL('./rights-grants.sql',import.meta.url),'utf8')
  const statements=source.replace(/--[^\n]*/g,'').split(';').map(s=>s.trim()).filter(Boolean)
  assert.equal(statements.shift(),'BEGIN')
  assert.equal(statements.shift(),'GRANT USAGE ON SCHEMA public TO xijie_identity_app')
  assert.equal(statements.pop(),'COMMIT')
  const grants=[]
  for(const statement of statements){
    const [,ops,names]=statement.match(/^GRANT (.+) ON ([\s\S]+) TO xijie_identity_app$/)
    for(const table of names.split(/,\s*/)){
      assert.match(table,/^public\.[a-z_]+$/)
      if(table==='public.app_session_slots')assert.equal(ops,'SELECT, UPDATE (updated_at)')
      for(const op of ops.split(', '))grants.push(table.slice(7)+'.'+op.replace(' (updated_at)',''))
    }
  }
  const env=fixture()[1].env
  let withheld
  const db={async query(sql,params){
    if(sql.includes('pg_namespace'))return {rows:[{safe:true}]}
    if(sql.includes('jsonb_to_recordset')){
      assert.match(sql,/WHEN name='app_session_slots' AND op='UPDATE'\s+THEN has_any_column_privilege/)
      const checks=JSON.parse(params[0])
      assert.deepEqual(checks.map(({name,op})=>name+'.'+op).sort(),grants.slice().sort())
      const rows=checks.filter(({name,op})=>name+'.'+op===withheld)
      return {rows,rowCount:rows.length}
    }
    if(sql.includes('auth_identities'))return {rows:[{n:0,unknown:0}]}
    assert.ok(['BEGIN READ ONLY','ROLLBACK'].includes(sql))
  }}
  await checkDatabase(db,env,true)
  const erasures=['model_memory_account_days','account_google_emails','content_reports','governance_actions',
    'referral_attributions','referral_join_intents','referral_reward_receipts','referral_commands','referral_links']
  for(withheld of ['service_terms_documents.SELECT','app_session_slots.UPDATE',
    ...erasures.flatMap(name=>[name+'.SELECT',name+'.DELETE'])]){
    await assert.rejects(checkDatabase(db,env,true),{message:'Missing Identity privileges: '+withheld})
    await assert.rejects(checkDatabase(db,env),{message:'Missing Identity privileges: '+withheld})
  }
})

test('queue bootstrap never requests CREATE SCHEMA or dispatches work',async()=>{
  let stopped=0
  class Queue {
    constructor(o){assert.equal(o.createSchema,false);assert.equal(o.schema,'identity_rights_queue')}
    on(){}
    async start(){}
    async createQueue(name,options){assert.equal(name,'data-rights.process.v1');assert.equal(options.expireInSeconds,120)}
    async stop(){stopped++}
  }
  const env=fixture()[1].env
  await prepareQueue(Queue,env)
  await assert.rejects(prepareQueue(class extends Queue {async start(){throw Error('test failure')}},env))
  assert.equal(stopped,2)
})

test('read-only internal probes require authorization, distinct validation responses and no redirects',async()=>{
  const env=fixture()[0].env
  const res=(status,code)=>Response.json({error:{code}},{status})
  const calls=[]
  await checkRoutes(env,async(url,init)=>{
    assert.equal(init.redirect,'error')
    assert.equal(init.method,'GET')
    assert.ok(!/erase/.test(url))
    const domain=new URL(url).hostname.split('.')[0]
    const header=init.headers.Authorization
    calls.push({domain,header})
    if(!header)return res(403,'FORBIDDEN')
    if(domain==='identity')return res(404,'NOT_FOUND')
    assert.equal(header,'Bearer '+env.XIJIE_DATA_RIGHTS_SERVICE_TOKEN)
    return ['people','memories','conversations'].includes(domain)?res(400,'INVALID_ARGUMENT'):res(422,'VALIDATION_FAILED')
  })
  assert.equal(calls.length,19)
  assert.equal(new Set(calls.filter(v=>v.domain==='identity' && v.header).map(v=>v.header)).size,6)
  for (const fake of [async()=>res(404,'NOT_FOUND'),async()=>res(400,'INVALID_ARGUMENT'),async()=>{throw Error(env.XIJIE_DATA_RIGHTS_SERVICE_TOKEN)}])
    await assert.rejects(checkRoutes(env,fake),e=>/TLS/.test(e.message) && !e.message.includes(env.XIJIE_DATA_RIGHTS_SERVICE_TOKEN))
})
