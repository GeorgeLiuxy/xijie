// Run from the candidate Identity service directory, as its runtime account.
// Dependencies come from its lockfile. This file can be staged independently of the repository.
import {createRequire} from 'node:module'
import {resolve} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {randomUUID} from 'node:crypto'

const domains = ['people','conversations','memories','social','media','gifts']
const role = domain => 'XIJIE_' + domain.toUpperCase() + '_SERVICE_TOKEN'
const endpoint = domain => 'XIJIE_' + domain.toUpperCase() + '_URL'
const token = 'XIJIE_DATA_RIGHTS_SERVICE_TOKEN'
const key = 'DATA_EXPORT_ENCRYPTION_KEY'
const schemaOf = env => env.DATA_RIGHTS_QUEUE_SCHEMA ?? 'identity_rights_queue'
const isKey = v => typeof v === 'string' && /^[0-9a-f]{64}$/i.test(v)
class CheckError extends Error {}
function check(condition, message) { if (!condition) throw new CheckError(message) }

function origin(value) {
  let url
  try { url = new URL(value) } catch {}
  check(url?.protocol === 'https:' && !url.username && !url.password && url.pathname === '/' &&
    !url.search && !url.hash && !url.hostname.endsWith('.invalid'), 'Invalid internal HTTPS origin')
  return url.origin
}
function credentials(env) {
  check(env.DATA_RIGHTS_ENABLED === 'true', 'Enable data rights in both API and worker')
  const s = schemaOf(env)
  check(/^[a-z_][a-z0-9_]{0,62}$/.test(s) && !/^(public$|pg_|information_schema$)/.test(s), 'Use a dedicated queue schema')
  for (const name of [token, key]) {
    const secret = env[name]
    check(isKey(secret) && !Object.entries(env).some(([k,v])=>k !== name && v?.toLowerCase() === secret.toLowerCase()),
      'Provide a dedicated ' + name)
  }
}
function routes(env) {
  const urls = domains.map(d => origin(env[endpoint(d)]))
  check(new Set(urls).size === domains.length, 'Distinct service origins required')
  for (const k of ['OIDC_CALLBACK_URL','OIDC_ISSUER']) {
    if (!env[k]) continue
    const publicSite = new URL(env[k]).origin
    check(!urls.includes(publicSite) && (!env.XIJIE_IDENTITY_URL || origin(env.XIJIE_IDENTITY_URL)!==publicSite),
      'A public app or login origin cannot be an internal route')
  }
  const tokens = domains.map(d=>env[role(d)])
  check(tokens.every(isKey) && new Set(tokens.map(t=>t.toLowerCase())).size === domains.length, 'Missing or reused domain service token')
  return urls
}
export function validateRightsDeployment(items) {
  const api = service => {
    const entries = items.filter(p=>p.service===service && p.entry==='main')
    check(entries.length===1,'Require one API for '+service)
    return entries[0].env
  }
  const identity = api('identity')
  credentials(identity)
  const urls = routes(identity)
  const workers = items.filter(p=>p.service==='identity' && p.entry==='rights-worker')
  check(workers.length>0,'Missing data rights worker')
  for (const {env} of workers) {
    credentials(env)
    for (const name of [token,key,'DATABASE_URL','OIDC_ISSUER',...domains.map(endpoint)]) {
      check(identity[name]?.trim() && env[name]===identity[name], 'Worker mismatch for '+name)
    }
    check(schemaOf(identity)===schemaOf(env),'Mismatched queue schema')
  }
  const destinations = new Set()
  for (const domain of domains) {
    const env = api(domain)
    check(env[token]===identity[token] && env[role(domain)]===identity[role(domain)], 'Mismatched service credentials for '+domain)
    destinations.add(origin(env.XIJIE_IDENTITY_URL))
  }
  check(destinations.size===1 && !urls.some(u=>destinations.has(u)) &&
    (!identity.XIJIE_IDENTITY_URL || destinations.has(origin(identity.XIJIE_IDENTITY_URL))), 'Invalid return route to Identity')
  routes({...identity, XIJIE_IDENTITY_URL:[...destinations][0]})
  for (const {service,env} of items) {
    check(service==='identity' || env[key]===undefined,'Export key outside Identity')
    for (const [name,value] of Object.entries(env)) {
      if (name!==key && name!==token && isKey(value)) check(![identity[token],identity[key]].some(v=>v.toLowerCase()===value.toLowerCase()), 'Credential reuse across services')
    }
  }
}

// Read the contract of the application tables without reading any content or taking write locks.
const permissions = {
  'SELECT INSERT UPDATE':['data_requests'],
  'SELECT INSERT':['data_request_receipts','data_rights_commands'],
  'INSERT':['outbox_events'],
  'SELECT INSERT DELETE':['data_exports','data_export_grants'],
  'SELECT UPDATE':['accounts','auth_identities','auth_attempts','app_sessions','app_session_slots'],
  'SELECT':['service_terms_documents'],
  'SELECT DELETE':['account_credentials','account_auth_receipts','account_terms_receipts','auth_sms_challenges',
    'auth_password_challenges','auth_password_logins','auth_credential_fences','native_auth_handoffs',
    'current_consents','consent_events','account_profile_commands','model_executions','model_execution_days',
    'model_memory_account_days','content_reports','governance_actions','referral_attributions',
    'referral_join_intents','referral_reward_receipts','referral_commands','referral_links',
    // clear_disabled_google_identity runs with the caller's rights on every disabled identity.
    'account_google_emails']
}
// Match RightsEngine: a native Google binding is removed in Identity. A
// separate Logto identity on the same account still requires provider deletion.
export async function checkExternalIdentities(db, env) {
  const counts = await db.query(`SELECT count(*)::int AS n,
     count(*) FILTER (WHERE rtrim(i.issuer,'/') <> rtrim($1::text,'/'))::int AS unknown
     FROM auth_identities i JOIN accounts a ON a.id=i.account_id
     WHERE a.status <> 'deleted' AND i.issuer NOT IN ('urn:elynear:account', 'https://accounts.google.com')`,[env.OIDC_ISSUER ?? ''])
  const {n,unknown} = counts.rows[0]
  check(unknown===0,'Unsupported external identity issuer on an undeleted account')
  check(!n || (env.LOGTO_MANAGEMENT_DELETE_USERS==='true' && env.LOGTO_MANAGEMENT_CLIENT_ID?.trim() &&
    env.LOGTO_MANAGEMENT_CLIENT_SECRET?.trim()), 'External identities require verified provider deletion on the worker')
}
export async function checkDatabase(db, env, bootstrap=false) {
  credentials(env)
  const schema = schemaOf(env)
  await db.query('BEGIN READ ONLY')
  try {
    const result = await db.query(`SELECT n.nspowner = r.oid AND NOT r.rolsuper AS safe
      FROM pg_namespace n JOIN pg_roles r ON r.rolname=current_user WHERE n.nspname=$1`,[schema])
    check(result.rows[0]?.safe,'Pre-create the dedicated schema owned by the non-superuser runtime role')
    const required = Object.entries(permissions).flatMap(([ops,names])=>names.flatMap(name=>ops.split(' ').map(op=>({name,op}))))
    // withLockedSession takes FOR UPDATE on the slot without changing it. PostgreSQL
    // accepts UPDATE on any one column for that lock. Other updates write data.
    const missing = await db.query(`SELECT name,op FROM jsonb_to_recordset($1::jsonb) AS req(name text,op text)
      WHERE (CASE WHEN name='app_session_slots' AND op='UPDATE'
        THEN has_any_column_privilege(current_user, to_regclass('public.' || name), op)
        ELSE has_table_privilege(current_user, to_regclass('public.' || name), op) END) IS NOT TRUE`,[JSON.stringify(required)])
    check(!missing.rowCount, 'Missing Identity privileges: '+missing.rows.map(r=>r.name+'.'+r.op).join(', '))
    await checkExternalIdentities(db,env)
    if (!bootstrap) {
      // Schema name is validated and lower-case. No user-controlled query text.
      const q = await db.query(`SELECT 1 FROM "${schema}".queue WHERE name='data-rights.process.v1'`)
      check(q.rowCount===1,'Data rights queue missing')
    }
  } finally { await db.query('ROLLBACK') }
}
export async function prepareQueue(PgBoss, env) {
  credentials(env)
  const boss = new PgBoss({connectionString:env.DATABASE_URL, schema:schemaOf(env), createSchema:false,
    schedule:false, supervise:false})
  let interrupted = false
  boss.on('error',()=>{interrupted=true})
  try {
    await boss.start()
    await boss.createQueue('data-rights.process.v1',{retryLimit:3,retryDelay:2,expireInSeconds:120,deleteAfterSeconds:86400})
    check(!interrupted,'Queue initialization interrupted')
  } finally { await boss.stop() }
}

// Use malformed, read-only requests. An authenticated validation error is distinct
// from a missing route. An anonymous caller must not reach the same validator.
export async function checkRoutes(env, send=fetch) {
  credentials(env)
  const urls=routes(env), identity=origin(env.XIJIE_IDENTITY_URL)
  check(!urls.includes(identity),'Identity cannot share a destination with a domain')
  async function probe(label,url,secret,status,code) {
    let r
    try {
      r=await send(url,{method:'GET',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(6500),
        headers:secret?{Authorization:'Bearer '+secret}:{}})
      const result=await r.json()
      check(r.status===status && result?.error?.code===code, label+' returned an unexpected response')
    } catch { throw new CheckError('Check TLS, route and authorization for '+label) }
  }
  for (const [i,d] of domains.entries()) {
    const path=urls[i]+'/internal/v1/accounts/'+randomUUID()+'/data-export?scope=invalid'
    const argumentError=['people','conversations','memories'].includes(d)
    await probe(d+' anonymous',path,null,403,'FORBIDDEN')
    await probe(d,path,env[token],argumentError?400:422,argumentError?'INVALID_ARGUMENT':'VALIDATION_FAILED')
    await probe(d+' callback',identity+'/internal/v1/data-requests/'+randomUUID()+'/context',env[role(d)],404,'NOT_FOUND')
  }
  await probe('anonymous context',identity+'/internal/v1/data-requests/'+randomUUID()+'/context',null,403,'FORBIDDEN')
}
async function main() {
  const [command,...rest]=process.argv.slice(2), env=process.env
  check(['check-routes','check-db','prepare-queue'].includes(command) && rest.length===0,
    'Run from Identity service: rights-ready.mjs check-db|check-routes|prepare-queue')
  check(env.NODE_ENV==='production' && env.NODE_TLS_REJECT_UNAUTHORIZED!=='0','Verified production TLS required')
  if (command==='check-routes') {
    await checkRoutes(env)
    console.log('Internal read-only probes passed. Erase operations were not called.')
    return
  }
  check(!!env.DATABASE_URL,'Missing database configuration')
  const load=createRequire(resolve('package.json'))
  const db=new (load('pg').Client)({connectionString:env.DATABASE_URL,connectionTimeoutMillis:5000,statement_timeout:8000})
  await db.connect()
  try {
    const prepare=command==='prepare-queue'
    await checkDatabase(db,env,prepare)
    if (prepare) {
      const {PgBoss}=await import(pathToFileURL(load.resolve('pg-boss')).href)
      await prepareQueue(PgBoss,env)
      await checkDatabase(db,env)
    }
    console.log('Identity database grants, provider prerequisites and queue verified. Worker execution still needs an end-to-end check.')
  } finally { await db.end() }
}
if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  main().catch(e=>{
    console.error(e instanceof CheckError?e.message:'Data rights readiness failed. Verify the service directory, dependencies, database role and queue.')
    process.exitCode=1
  })
}
