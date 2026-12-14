import {readFile,stat,lstat} from 'node:fs/promises'
import {resolve,dirname,isAbsolute} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {parseEnv} from 'node:util'
import {spawn} from 'node:child_process'
import {publicAppOrigin} from './android-links.mjs'
import {validateRightsDeployment} from './rights-ready.mjs'

const repo=resolve(dirname(fileURLToPath(import.meta.url)),'../..')
const entrypoints={identity:['main','rights-worker','reports-worker'],people:['main'],conversations:['main','worker'],memories:['main','worker','automatic-worker'],social:['main','echo-worker','albums-worker'],media:['main','worker'],gifts:['main','worker','return-worker']}
const inherited=['PATH','Path','SystemRoot','WINDIR','COMSPEC','TEMP','TMP','HOME','USERPROFILE']
export async function plan(filename){
 const configPath=resolve(filename),manifest=JSON.parse(await readFile(configPath,'utf8'))
 if(manifest.version!==1||!Array.isArray(manifest.processes)||manifest.processes.length>25||Object.keys(manifest).some(k=>!['version','processes'].includes(k)))throw new Error('Invalid runtime manifest')
 const result=[],ids=new Set(),databases=new Map(),serviceDatabases=new Map(),ports=new Set(),roleTokens=new Map(),tokenRoles=new Map()
 for(const p of manifest.processes){
  if(Object.keys(p).some(k=>!['id','service','entry','envFile','enabled'].includes(k))||typeof p.id!=='string'||!/^[a-z][a-z0-9-]{0,49}$/.test(p.id)||ids.has(p.id)||typeof p.enabled!=='boolean'||!entrypoints[p.service]?.includes(p.entry)||typeof p.envFile!=='string')throw new Error('Invalid or duplicate runtime process')
  ids.add(p.id);if(!p.enabled)continue
  const envPath=isAbsolute(p.envFile)?p.envFile:resolve(dirname(configPath),p.envFile),info=await lstat(envPath)
  if(!info.isFile()||info.isSymbolicLink()||info.size>65536||process.platform!=='win32'&&(info.mode&0o077)!==0)throw new Error('Runtime environment must be a private regular file')
  const env=Object.fromEntries(inherited.filter(k=>process.env[k]!==undefined).map(k=>[k,process.env[k]]))
  Object.assign(env,parseEnv(await readFile(envPath,'utf8')))
  if(env.NODE_ENV!=='production'||env.NODE_TLS_REJECT_UNAUTHORIZED==='0')throw new Error('Runtime requires verified production TLS')
  if(env.MODEL_API_KEY)throw new Error('Production model credentials must use MODEL_API_KEY_FILE')
  const kind=p.service.toUpperCase(),host=env[kind+'_HOST']??'127.0.0.1'
  if(!['127.0.0.1','::1','localhost'].includes(host))throw new Error('The host launcher only permits loopback API listeners')
  if(p.entry==='main'){
   const port=Number(env[kind+'_PORT']??({identity:3101,people:3102,conversations:3103,memories:3104,social:3105,media:3106,gifts:3107}[p.service]))
   if(!Number.isSafeInteger(port)||port<1024||port>65535||ports.has(port))throw new Error('Invalid or shared API listener')
   ports.add(port)
  }
  const database=new URL(env.DATABASE_URL??'');if(!['postgres:','postgresql:'].includes(database.protocol)||!database.pathname.slice(1)||database.hash||database.search)throw new Error('A dedicated service database is required')
  const destination=database.hostname+':'+(database.port||5432)+database.pathname,other=databases.get(destination)
  if(other&&other!==p.service)throw new Error('Different services must not share a database')
  if(serviceDatabases.has(p.service)&&serviceDatabases.get(p.service)!==destination)throw new Error('A service and its workers must use the same dedicated database')
  serviceDatabases.set(p.service,destination)
  databases.set(destination,p.service)
  if(env.XIJIE_LOGIN_POLICY_TOKEN !== undefined &&
    (p.service !== 'identity' || !/^[a-f0-9]{64}$/.test(env.XIJIE_LOGIN_POLICY_TOKEN))) throw new Error('Invalid identity login policy credential')
  if (p.service !== 'identity' && ['XIJIE_ACCOUNT_SECRET','XIJIE_ACCOUNT_EMAIL_URL','XIJIE_ACCOUNT_EMAIL_TOKEN','XIJIE_ACCOUNT_PASSWORDLESS_EMAIL_ENABLED','XIJIE_ACCOUNT_RESEND_API_KEY','XIJIE_ACCOUNT_EMAIL_FROM'].some(k=>env[k]!==undefined))
   throw new Error('Account credentials belong to the identity service')
  for(const [key,value]of Object.entries(env))if((key.endsWith('_SERVICE_TOKEN')||key==='XIJIE_LOGIN_POLICY_TOKEN'||key==='XIJIE_ACCOUNT_SECRET')&&value){
   if(!/^[a-f0-9]{64}$/i.test(value))throw new Error('Invalid independent service credential')
   const normalized=value.toLowerCase()
   if(roleTokens.has(key)&&roleTokens.get(key)!==normalized||tokenRoles.has(normalized)&&tokenRoles.get(normalized)!==key)throw new Error('Service role credentials must be independent and consistent across processes')
   roleTokens.set(key,normalized);tokenRoles.set(normalized,key)
  }
  const cwd=resolve(repo,'backend/services',p.service),executable=resolve(cwd,'dist',p.entry+'.js')
  await stat(executable)
  // Keep the logical entry name available to all cross-process validators.
  result.push({...p,cwd,executable,env})
 }
 if(!result.length)throw new Error('No runtime process is enabled')
 validatePlayWorkers(result)
 return result
}
async function check(items){
 for(const item of items){
  const configUrl = pathToFileURL(resolve(item.cwd,'dist/config.js'))
  const rights = item.service === 'identity' && item.env.DATA_RIGHTS_ENABLED === 'true'
    ? `(await import(${JSON.stringify(new URL('rights-config.js',configUrl).href)})).readRightsConfig(config);` : ''
  const account = item.service === 'identity' && item.entry === 'main'
    ? `(await import(${JSON.stringify(new URL('account-credentials.js',configUrl).href)})).accountConfig();` : ''
  const code=`try{const m=await import(${JSON.stringify(configUrl.href)});const config=m.readConfig();${rights}${account}}catch{console.error('Configuration validation failed for ${item.id}. Check private environment fields.');process.exitCode=1}`
  await new Promise((ok,bad)=>{const child=spawn(process.execPath,['--input-type=module','-e',code],{cwd:item.cwd,env:item.env,windowsHide:true,stdio:['ignore','ignore','inherit']});child.on('error',bad);child.on('exit',n=>n===0?ok():bad(new Error('Service configuration rejected')))})
 }
}
// The full Play deployment serves the WebView and all API routes from one public
// origin. An individual service's readConfig() cannot detect a cross-service mismatch.
export function validatePlayWorkers(items) {
 const services=items.filter(p=>p.service==='gifts'&&['main','worker'].includes(p.entry))
 if (!services.some(p=>p.env.GIFTS_GOOGLE_PLAY_PAYMENTS_ENABLED==='true')) return
 const api=services.find(p=>p.entry==='main'), workers=services.filter(p=>p.entry==='worker')
 if(!api||!workers.length)throw Error('Play payments need the gifts API and settlement worker')
 for(const worker of workers){
  const keys=new Set([...Object.keys(api.env),...Object.keys(worker.env)])
  for(const key of keys)if(key.startsWith('GIFTS_GOOGLE_PLAY_') && api.env[key]!==worker.env[key])
    throw Error('Play API and worker configuration mismatch: '+key)
 }
 if(services.some(p=>p.env.GIFTS_COMMERCE_ENABLED==='true'))throw Error('Hosted checkout must be disabled for Play payments')
}
export function validatePlayDeployment(items, expectedOrigin) {
 validatePlayWorkers(items)
 const origin = publicAppOrigin(expectedOrigin)
 const services = ['identity','people','conversations','memories','social','media','gifts']
 for (const name of services) {
  const api = items.filter(p => p.entry === 'main' && p.service === name)
  if (api.length !== 1) throw Error('Expected one API for ' + name)
  const env = api[0].env
  if (name === 'identity') {
   if (env.OIDC_CALLBACK_URL !== origin + '/v1/auth/callback'
       || env.OIDC_GOOGLE_ENABLED !== 'true' || env.OIDC_NATIVE_HANDOFF_ENABLED !== 'true') {
    throw Error('Check Google login, callback and native handoff')
   }
   if (env.REFERRALS_PUBLIC_ORIGIN && new URL(env.REFERRALS_PUBLIC_ORIGIN).origin !== origin) throw Error('Unexpected invitation origin')
  } else if (publicAppOrigin(env[name.toUpperCase() + '_WEB_ORIGIN']) !== origin) {
   throw Error('Web origin mismatch for ' + name)
  }
 }
 if (items.some(p => p.service === 'gifts' && p.env.GIFTS_COMMERCE_ENABLED === 'true')) {
  throw Error('Hosted checkout must be disabled for the Play deployment')
 }
 validatePlayAccountServices(items)
}

// A working login alone does not mean users can retrieve or erase their data.
// Compare the API and workers before a request can be accepted into a dead queue.
function validatePlayAccountServices(items) {
 const api = name => items.find(p => p.service === name && p.entry === 'main').env
 const identity = api('identity')
 const workers = entry => items.filter(p => p.service === 'identity' && p.entry === entry)
 const rights = workers('rights-worker'), reports = workers('reports-worker')
 if (!rights.length || !reports.length) throw Error('Play requires data rights and content report workers')
 const domains = ['people','conversations','memories','social','media','gifts']
 const urls = domains.map(name => 'XIJIE_' + name.toUpperCase() + '_URL')
 const same = (env, keys) => keys.every(key => identity[key]?.trim() && identity[key] === env[key])
 const rightsToken = 'XIJIE_DATA_RIGHTS_SERVICE_TOKEN', reviewToken = 'XIJIE_CONTENT_REVIEW_SERVICE_TOKEN'
 if (identity.DATA_RIGHTS_ENABLED !== 'true' || rights.some(({env}) =>
   !same(env, ['DATA_RIGHTS_ENABLED',rightsToken,'DATA_EXPORT_ENCRYPTION_KEY',...urls,'OIDC_ISSUER']) ||
   (env.DATA_RIGHTS_QUEUE_SCHEMA ?? 'identity_rights_queue') !== (identity.DATA_RIGHTS_QUEUE_SCHEMA ?? 'identity_rights_queue') ||
   env.LOGTO_MANAGEMENT_DELETE_USERS !== 'true' || !env.LOGTO_MANAGEMENT_CLIENT_ID?.trim() ||
   !env.LOGTO_MANAGEMENT_CLIENT_SECRET?.trim())) throw Error('Check Play export, deletion and provider removal settings')
 if (identity.CONTENT_REPORTS_ENABLED !== 'true' || reports.some(({env}) =>
   !same(env, ['CONTENT_REPORTS_ENABLED',reviewToken,'XIJIE_CONVERSATIONS_URL','XIJIE_SOCIAL_URL']))) {
   throw Error('Check Play content report processing')
 }
 for (const name of domains) {
   const token = 'XIJIE_' + name.toUpperCase() + '_SERVICE_TOKEN'
   if (!same(api(name), [token, rightsToken]) ||
       (['conversations','social'].includes(name) && !same(api(name), [reviewToken]))) {
     throw Error('Incomplete Play account service connection for ' + name)
   }
 }
}

async function main(){
 const [command,...args]=process.argv.slice(2),index=args.indexOf('--config')
 const play = command === 'check-play'
 if (!['check','check-play','check-rights','start','migrate'].includes(command) || index !== 0 || !args[1]
     || (play ? args.length !== 4 || args[2] !== '--origin' || !args[3] : args.length !== 2)) {
  throw new Error('Usage: node deploy/production/launch.mjs check|check-rights|start|migrate --config FILE or check-play --config FILE --origin ORIGIN')
 }
 const items=await plan(args[index+1]);await check(items)
 if (command === 'check-rights') {
  validateRightsDeployment(items)
  console.log('Static data rights configuration passed. Run check-db with the worker environment and check-routes with the API environment before acceptance.')
  return
 }
 if (play) {
  validatePlayDeployment(items, args[3])
  console.log('Static Play deployment configuration passed. Domain ownership, app signing and live login are not verified.')
  return
 }
 if(command==='check'){console.log('Production static configuration passed for '+items.length+' processes. No network, database migration or process was started.');return}
 if(command==='migrate'){
  const done=new Set();for(const item of items){if(done.has(item.service))continue;done.add(item.service)
   await new Promise((ok,bad)=>{const child=spawn(process.execPath,['dist/migrate.js'],{cwd:item.cwd,env:item.env,windowsHide:true,stdio:'inherit'});child.on('error',bad);child.on('exit',n=>n===0?ok():bad(new Error('Migration failed for '+item.service)))})
  }return
 }
 const children=[],completed=[];let stopping=false
 const stop=()=>{if(stopping)return;stopping=true;for(const child of children)if(child.exitCode===null)child.kill('SIGTERM')}
 process.once('SIGINT',stop);process.once('SIGTERM',stop)
 for(const item of items){const child=spawn(process.execPath,[item.executable],{cwd:item.cwd,env:item.env,windowsHide:true,stdio:'inherit'});children.push(child);completed.push(new Promise(resolve=>{child.once('error',()=>{process.exitCode=1;stop();resolve()});child.once('exit',code=>{if(!stopping){process.exitCode=code||1;console.error('Runtime process exited: '+item.id);stop()}resolve()})}))}
 console.log('Private production processes launched; loopback listeners only. TLS ingress is managed separately.')
 await Promise.all(completed)
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(()=>{console.error('Production launcher rejected configuration or execution. Inspect the named configuration fields locally; secrets are never printed.');process.exitCode=1})
