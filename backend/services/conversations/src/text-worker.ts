import { Pool } from 'pg'
import { join } from 'node:path'
import { readConfig, requiredEnv } from './config.js'
import { Dependencies } from './dependencies.js'
import { ConversationQueue, REPLY_QUEUE } from './queue.js'
import { ConversationStore } from './store.js'
import { createGenerationProvider, GenerationError } from './provider.js'
import { GenerationEngine } from './engine.js'
import { startChatPush } from './push-worker.js'
import { serveTextControl, textControl } from '../../../runtime/text-control.mjs'
import { readTextPolicy } from '../../../runtime/managed-text.mjs'
import { queueSnapshot, withQueueRead } from './staff-queues.js'
import { managedCompanions } from './managed-companions.js'

// Private chat by default. Only revision-approved letters and daily life
// can add subscriptions. No voice, branches, images, encounters or memory jobs.
const config = readConfig()
const pool = new Pool({connectionString:config.databaseUrl,connectionTimeoutMillis:5000,statement_timeout:5000})
const queue = new ConversationQueue(config.databaseUrl,config.queueSchema)
const control = textControl({
  vault: join(requiredEnv('STATE_DIRECTORY'),'settings.bin'),
  masterFile: join(requiredEnv('CREDENTIALS_DIRECTORY'),'text-master'),
})
const store = new ConversationStore(pool,new Dependencies(config),queue)
const companions = managedCompanions(store,queue,control)
const engine = new GenerationEngine(store,{
  async generate(input) {
    const managed = control.credentials(input.accountId)
    if (!managed) throw new GenerationError('MODEL_EXECUTION_UNAVAILABLE',false,true)
    return createGenerationProvider({managed}).generate(input)
  },
})
let closing = false, checking = false, subscribed = false
let completed=0, revision:string|undefined
let timer:NodeJS.Timeout | undefined
let socket:Awaited<ReturnType<typeof serveTextControl>> | undefined
let stopPush:Awaited<ReturnType<typeof startChatPush>>
async function stop(failed = false) {
  if (closing) return
  closing = true
  if (failed) process.exitCode = 1
  clearInterval(timer)
  control.close()
  socket?.close()
  engine.stop()
  companions.stop()
  await stopPush?.()
  await queue.stop().catch(()=>{})
  await pool.end()
}
pool.on('error',()=>console.error('Text worker lost its database connection.'))
async function tick() {
  if (checking || closing) return
  checking = true
  try {
    await pool.query('SELECT 1 FROM generation_jobs LIMIT 1')
    if (closing) return
    control.heartbeat()
    // Starting the operator endpoint must not claim or expire pre-existing
    // replies. Admission and the per-turn checks still fence work in flight.
    const policy = readTextPolicy()
    await companions.sync(policy)
    if (!policy) {
      if (subscribed) await queue.boss.offWork(REPLY_QUEUE, {wait:false})
      subscribed = false
      revision=undefined
      completed=Date.now()
      return
    }
    if (!subscribed) {
      await queue.work(id=>engine.run(id))
      subscribed = true
    }
    await store.reconcileDeliveries()
    revision=policy.revision
    completed=Date.now()
  } catch {
    console.error('Text worker health check failed.')
    await stop(true)
  } finally { checking = false }
}
try {
  await queue.start()
  await tick()
  if (!closing) {
    // The managed-text deployment has no general-purpose conversation worker.
    // Device notifications have their own switch, independent of text policy.
    stopPush = await startChatPush(pool,store.dependencies)
    const command=withQueueRead(control.command,()=>queueSnapshot(pool,config.queueSchema,()=>{
      const status=companions.status()
      return {policy:readTextPolicy(),completed,revision,interrupted:status.interrupted,
        subscribed:{text_reply:subscribed,...status.subscribed}}
    }))
    socket = await serveTextControl({...control,command},requiredEnv('ELYNEAR_TEXT_SOCKET'))
    timer = setInterval(()=>void tick(),5000)
    process.once('SIGTERM',()=>void stop())
    process.once('SIGINT',()=>void stop())
    console.log('Text reply worker ready.')
  }
} catch {
  console.error('Text reply worker could not start.')
  await stop(true)
}
