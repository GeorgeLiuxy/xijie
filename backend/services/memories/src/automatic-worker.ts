import {eligibleModelAccounts} from '../../../runtime/model-execution.mjs'
import {memoryControl,serveMemoryControl} from '../../../runtime/memory-control.mjs'
import {Pool,type PoolClient} from 'pg'
import {join} from 'node:path'
import {readConfig,requiredEnv} from './config.js'
import {Dependencies} from './dependencies.js'
import type {AutoDependencies,AutomaticOrigin,AutomaticJob} from './automatic-contracts.js'
import {AutomaticMemoryStore} from './automatic-store.js'
import {AutomaticMemoryQueue} from './automatic-queue.js'
import {AutomaticMemoryEngine} from './automatic-engine.js'
import {automaticAllowedAccountIds,createAutomaticMemoryProvider} from './automatic-provider.js'
const config=readConfig()
const managedSocket = process.env.ELYNEAR_MEMORY_SOCKET
let control:ReturnType<typeof memoryControl>|undefined
let socket:Awaited<ReturnType<typeof serveMemoryControl>>|undefined
let owner:PoolClient|undefined,heartbeat:NodeJS.Timeout|undefined
let pool:Pool|undefined,queue:AutomaticMemoryQueue|undefined,engine:AutomaticMemoryEngine|undefined,timer:NodeJS.Timeout|undefined,stopping=false
async function stop(){
 if(stopping)return
 stopping=true
 clearInterval(timer)
 clearInterval(heartbeat)
 socket?.close()
 control?.close()
 engine?.stop()
 await queue?.stop()
 owner?.release(true)
 await pool?.end()
}
try{
 if(!managedSocket&&!config.automaticMemoryEnabled){console.log('Automatic memory worker is disabled.')}else{
  const accountIds=managedSocket?[]:automaticAllowedAccountIds()
  if(!managedSocket&&(!accountIds.length||accountIds.length>100))throw new Error('Automatic memory requires an explicit allowlist of 1 to 100 accounts')
  pool=new Pool({connectionString:config.databaseUrl,connectionTimeoutMillis:5000,statement_timeout:5000});pool.on('error',()=>console.error('Automatic memory database connection was interrupted.'))
  await pool.query('SELECT 1 FROM automatic_memory_jobs LIMIT 1')
  await pool.query('SELECT corrected_body,erased_at,fact_key,suppressed_keys FROM automatic_memory_entries LIMIT 0')
  if(managedSocket){
   // One managed writer may own the vault, heartbeat and local socket at once.
   owner=await pool.connect()
   if(!(await owner.query('SELECT pg_try_advisory_lock(6427352) AS owned')).rows[0].owned)throw new Error('Memory control is already running')
   owner.on('error',()=>{process.exitCode=1;void stop()})
   control=memoryControl({vault:join(requiredEnv('STATE_DIRECTORY'),'settings.bin'),
     masterFile:join(requiredEnv('CREDENTIALS_DIRECTORY'),'memory-master'),policyFile:requiredEnv('ELYNEAR_MEMORY_POLICY_FILE')})
  }
  queue=await new AutomaticMemoryQueue(config.databaseUrl,config.queueSchema).start()
  const dependencies=new Dependencies(config) as AutoDependencies,store=new AutomaticMemoryStore(pool,dependencies,queue)
  const managedProvider=(job:AutomaticJob)=>{
   const credential=control?.credentials(job.account_id,job.source_created_at.valueOf())
   return credential?{provider:createAutomaticMemoryProvider({managed:credential}),valid:credential.valid}:null
  }
  engine=new AutomaticMemoryEngine(store,control?managedProvider:createAutomaticMemoryProvider())
  let polling=false,cursor:string|undefined,cursorRevision:string|undefined
  const poll=async()=>{
   if(polling||stopping)return;polling=true
   try{
    const live=control?.active()
    if(cursorRevision!==live?.revision){
     cursor=undefined
     cursorRevision=live?.revision
    }
    if(control&&!live)return
    const current=()=>!stopping&&(!control||control.active()?.revision===live?.revision)
    await store.reconcileDeliveries()
    // Keep ungranted accounts out of the event page, without acknowledging their sources.
    // A later explicit grant makes them eligible on the next poll; old message grants are
    // still fenced separately when their authoritative source is loaded.
    const discover=!!live||accountIds.includes('*')
    if(!current())return
    const page=discover?await eligibleModelAccounts('memories','automatic_memory',cursor):undefined
    // Every page is revisited. An unavailable source on one page must not starve the others.
    cursor=page?.nextCursor??undefined
    const discovered=page?.items??accountIds
    const scoped=live?.scopeMode==='selected'?discovered.filter(id=>live.accounts.includes(id)):discovered
    const eligibleAccounts:string[]=[]
    for(const accountId of scoped){
     if(!current())return
     try{
      const account=await dependencies.account(accountId)
      if(account.storyStorage.allowed&&account.aiTextProcessing.allowed&&account.aiTextProcessing.automaticMemoryAllowed===true)eligibleAccounts.push(accountId)
     }catch{/* Restricted/deleted or temporarily unavailable accounts remain unacknowledged. */}
    }
    if(!eligibleAccounts.length)return
    for(const origin of ['people','conversations']as AutomaticOrigin[]){
     if(!current())return
     const events=await dependencies.sourceEvents(origin,eligibleAccounts)
     for(const event of events){
      if(!current())return
      if(!eligibleAccounts.includes(event.accountId))throw new Error('Unexpected automatic memory source account')
      try{
       // Always process invalidations. Only new upserts may schedule extraction.
       if(!live||event.change==='remove'||Date.parse(event.occurredAt)>=live.activatedAt)await store.ingest(origin,event)
       if(!current())return
       await dependencies.ackSourceEvent(origin,event.eventId)
      }catch{console.error('Automatic memory source will be retried.')}
     }
    }
   }catch{console.error('Automatic memory source polling was interrupted.')}finally{polling=false}
  }
  if(control && managedSocket){
   socket=await serveMemoryControl(control,managedSocket)
   heartbeat=setInterval(()=>{
    try{control?.heartbeat()}catch{process.exitCode=1;void stop()}
   },5000).unref()
  }
  await queue.work(dispatch=>engine!.run(dispatch));await poll()
  timer=setInterval(()=>{void poll()},5000).unref()
  process.once('SIGINT',()=>{void stop()});process.once('SIGTERM',()=>{void stop()});console.log('Automatic memory worker listening.')
 }
}catch(error){await stop().catch(()=>{});console.error('Automatic memory worker startup failed.',error instanceof Error?error.name:typeof error);process.exitCode=1}
