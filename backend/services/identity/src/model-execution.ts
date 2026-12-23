import {type Pool} from 'pg'
import {ConsentStore} from './consent-store.js'
import {modelAccountAllowed,type ModelAttemptUsage} from '../../../runtime/model-execution.mjs'
import {readTextPolicy,textAllowed,type TextPolicy} from '../../../runtime/managed-text.mjs'
import {readMemoryPolicy,memoryAllowed} from '../../../runtime/memory-policy.mjs'

export const modelPurposes={conversations:['text_reply','world_action','letter_reply','gather_reply','photo_reply','story_branch','offline_life','voice_call','speech_reply'],memories:['memory_suggest','automatic_memory'],social:['memory_echo'],gifts:['gift_return']} as const
export type ModelService=keyof typeof modelPurposes
export class ModelExecutionError extends Error{constructor(readonly status:number,readonly code:string){super(code)}}
const knownPurposes = new Set<string>(Object.values(modelPurposes).flat())
const managed = () => process.env.ELYNEAR_TEXT_POLICY_FILE !== undefined
// Undefined selects the existing deployment policy. A configured but missing,
// unreadable or stale heartbeat is a hard stop, even with legacy flags enabled.
type BudgetPolicy = Pick<TextPolicy,'revision'|'dailyLimit'|'dailyTotal'|'activatedAt'>
// The text worker supplies scope, revision and spending bounds only. Realtime
// must also be explicitly enabled for this publication by Identity operators.
function managedPurposeAllowed(policy:TextPolicy|null,accountId:string,purpose:string){
 if(purpose!=='voice_call')return textAllowed(policy,accountId,purpose)
 if(!policy||process.env.ELYNEAR_VOICE_CALL_REVISION!==policy.revision||
    process.env.VOICE_CALLS_ENABLED!=='true'||process.env.MODEL_PRODUCTION_APPROVED!=='true'||
    !configuredPurposeAllowed(purpose,false)||!textAllowed(policy,accountId,'text_reply'))return false
 try{return modelAccountAllowed(accountId)}catch{return false}
}
function executionPolicy(accountId:string,purpose:string): BudgetPolicy | null | undefined {
 if (purpose === 'automatic_memory' && process.env.ELYNEAR_MEMORY_POLICY_FILE !== undefined) {
  const policy = readMemoryPolicy()
  return memoryAllowed(policy,accountId) ? policy : null
 }
 if (managed()) {
  const policy = readTextPolicy()
  return managedPurposeAllowed(policy,accountId,purpose) ? policy : null
 }
 // Losing the heartbeat setting must never turn an approved revision into
 // unconditional, unmanaged permission.
 if(purpose==='voice_call'&&(process.env.ELYNEAR_VOICE_CALL_REVISION!==undefined||
    process.env.VOICE_CALLS_ENABLED!==undefined&&process.env.VOICE_CALLS_ENABLED!=='true'))return null
 return modelPurposeAllowed(purpose) && modelAccountAllowed(accountId) ? undefined : null
}
export function directChatModelAvailable(accountId: string) {
 try { return executionPolicy(accountId,'text_reply') !== null }
 catch { return false }
}
export function conversationModelAvailability(accountId:string,chatOnly:boolean,includeFeatureChoices=false) {
 if (!managed() && process.env.MODEL_ALLOWED_PURPOSES === undefined && process.env.NODE_ENV !== 'production') {
  return chatOnly ? {directChatModelAvailable:directChatModelAvailable(accountId)} : {}
 }
 try {
  const policy = managed() ? readTextPolicy() : undefined
  const available = (purpose:string) => policy === undefined
   ? executionPolicy(accountId,purpose) !== null
   : managedPurposeAllowed(policy,accountId,purpose)
  const directChatModelAvailable = available('text_reply')
  return {
   directChatModelAvailable,
   worldActionModelAvailable:available('world_action'),
   voiceCallModelAvailable:available('voice_call'),
   letterReplyModelAvailable:available('letter_reply'),
   offlineLifeModelAvailable:available('offline_life'),
   gatherReplyModelAvailable:available('gather_reply'),
   storyBranchModelAvailable:available('story_branch'),
   photoReplyModelAvailable:available('photo_reply'),
   ...(includeFeatureChoices ? {
    speechModelAvailable:available('speech_reply'),
    memorySuggestionModelAvailable:available('memory_suggest'),
    giftReturnModelAvailable:available('gift_return'),
   } : {}),
   ...(policy && directChatModelAvailable ? {directChatModelActivatedAt:policy.activatedAt} : {}),
  }
 } catch { return {
  directChatModelAvailable:false,worldActionModelAvailable:false,voiceCallModelAvailable:false,
  letterReplyModelAvailable:false,offlineLifeModelAvailable:false,gatherReplyModelAvailable:false,
  storyBranchModelAvailable:false,photoReplyModelAvailable:false,
  ...(includeFeatureChoices ? {speechModelAvailable:false,memorySuggestionModelAvailable:false,giftReturnModelAvailable:false} : {}),
 } }
}
function modelPurposeAllowed(purpose: string) {
 if (managed()) return purpose === 'text_reply'
 return configuredPurposeAllowed(purpose,true)
}
function configuredPurposeAllowed(purpose:string,defaultAllowed:boolean) {
 const configured = process.env.MODEL_ALLOWED_PURPOSES
 if (configured === undefined) return defaultAllowed
 const purposes = configured.split(',').map(value => value.trim()).filter(Boolean)
 return purposes.every(value => knownPurposes.has(value)) && purposes.includes(purpose)
}
const required:Record<string,string[]>={speech_reply:['storyStorage','chatReplySpeech'],voice_call:['storyStorage','voiceCalls'],text_reply:['storyStorage','aiTextProcessing'],world_action:['storyStorage','aiTextProcessing','worldActionProcessing'],letter_reply:['storyStorage','letterStorage','letterReplies'],gather_reply:['storyStorage','gatherReplies'],photo_reply:['storyStorage','chatPhotoStorage','chatImageReplies'],story_branch:['storyStorage','aiTextProcessing','storyBranches'],offline_life:['storyStorage','aiTextProcessing','worldActionProcessing','offlineLife'],memory_suggest:['storyStorage','aiTextProcessing'],automatic_memory:['storyStorage','aiTextProcessing'],memory_echo:['storyStorage','aiTextProcessing'],gift_return:['giftStorage','giftReturns']}
const positive=(name:string,fallback:number,max:number)=>{const v=process.env[name]??String(fallback);if(!/^[1-9][0-9]*$/.test(v)||Number(v)>max)throw new Error('Invalid '+name);return Number(v)}
const modelGrants=(grants:Record<string,any>,purpose:string)=>{
 const {personVoiceStorage,chatReplySpeech,directTextProcessing,...model}=grants
 if (purpose === 'text_reply' && directTextProcessing) return {...model, directTextProcessing}
 return purpose==='speech_reply'?{storyStorage:model.storyStorage,chatReplySpeech,productionModelExecution:model.productionModelExecution}:model
}
export class ModelExecutionStore{
 constructor(private readonly pool:Pool,private readonly consents:ConsentStore){}
 private valid(purpose:string,grants:Record<string,any>){
  const permissions = required[purpose]
  const needsProductionGrant = process.env.NODE_ENV === 'production' || (purpose==='voice_call'&&managed()) ||
   (purpose === 'automatic_memory' && process.env.ELYNEAR_MEMORY_POLICY_FILE !== undefined)
  if (!permissions || (needsProductionGrant && grants.productionModelExecution?.allowed !== true)) return false
  if (purpose === 'automatic_memory' && grants.aiTextProcessing?.automaticMemoryAllowed !== true) return false
  if (purpose === 'memory_echo' && grants.aiTextProcessing?.privateFeedProcessingAllowed !== true) return false
  return permissions.every(key => {
   if (purpose === 'text_reply' && key === 'aiTextProcessing') return (grants.directTextProcessing ?? grants.aiTextProcessing)?.allowed === true
   return grants[key]?.allowed === true
  })
 }
 async eligible(service:ModelService,purpose:string,after?:string){
  if(!['automatic_memory','memory_echo'].includes(purpose)||!(modelPurposes[service] as readonly string[]).includes(purpose))throw new ModelExecutionError(403,'FORBIDDEN')
  if (purpose === 'automatic_memory' && process.env.ELYNEAR_MEMORY_POLICY_FILE !== undefined) {
   const policy = readMemoryPolicy()
   if (!policy) return {items:[],nextCursor:null}
   const selected = policy.scopeMode === 'all_authorized' ? null : policy.accounts
   const page = await this.pool.query<{id:string}>(
    `SELECT id FROM accounts WHERE status='active' AND ($1::uuid IS NULL OR id > $1)
      AND ($2::uuid[] IS NULL OR id = ANY($2)) ORDER BY id LIMIT 100`, [after ?? null, selected])
   const ids = page.rows.map(row => row.id)
   const grants = await this.consents.authorizationsForAccounts(ids)
   const current = readMemoryPolicy()
   if (!current || current.revision !== policy.revision) return {items:[],nextCursor:null}
   const items = ids.filter(id => memoryAllowed(current,id) && this.valid(purpose,grants.get(id) ?? {}))
   // An entire page can lack consent. Advance past the last scanned account even then.
   return {items,nextCursor:ids.length === 100 ? ids[ids.length - 1] : null}
  }
  if (!modelPurposeAllowed(purpose)) return {items: [], nextCursor: null}
  const rows=await this.pool.query("SELECT id FROM accounts WHERE status='active' AND ($1::uuid IS NULL OR id>$1) ORDER BY id LIMIT 100",[after??null])
  const items:string[]=[]
  for(const row of rows.rows)if(modelAccountAllowed(row.id)&&this.valid(purpose,await this.consents.authorizations(row.id)))items.push(row.id)
  return{items,nextCursor:rows.rowCount===100?rows.rows.at(-1)!.id as string:null}
 }
 async claim(service:ModelService,input:{accountId:string;jobId:string;attemptId:string;purpose:string}){
  if(!(modelPurposes[service] as readonly string[]).includes(input.purpose))throw new ModelExecutionError(403,'AI_PERMISSION_REQUIRED')
  const initial=executionPolicy(input.accountId,input.purpose)
  if(initial===null)throw new ModelExecutionError(503,'MODEL_EXECUTION_UNAVAILABLE')
  const max=positive('MODEL_MAX_CONCURRENT',4,100),db=await this.pool.connect()
  try{
   await db.query('BEGIN');await db.query('SELECT pg_advisory_xact_lock(921737341)')
   const active=await db.query("SELECT id FROM accounts WHERE id=$1 AND status='active' FOR UPDATE",[input.accountId]);if(!active.rowCount)throw new ModelExecutionError(403,'AI_PERMISSION_REQUIRED')
   const grants:Record<string,unknown>=modelGrants(await this.consents.authorizations(input.accountId,db),input.purpose);if(!this.valid(input.purpose,grants))throw new ModelExecutionError(403,'AI_PERMISSION_REQUIRED')
   const prior=await db.query('SELECT 1 FROM model_executions WHERE id=$1',[input.attemptId]);if(prior.rowCount)throw new ModelExecutionError(409,'MODEL_ATTEMPT_ALREADY_CLAIMED')
   const count=await db.query("SELECT count(*)::integer AS n FROM model_executions WHERE finished_at IS NULL AND lease_until>clock_timestamp()");if(count.rows[0].n>=max)throw new ModelExecutionError(429,'MODEL_BUDGET_EXCEEDED')
   const policy=executionPolicy(input.accountId,input.purpose)
   if(policy===null || policy?.revision!==initial?.revision)throw new ModelExecutionError(503,'MODEL_EXECUTION_UNAVAILABLE')
   const daily=policy?.dailyLimit ?? positive('MODEL_DAILY_ACCOUNT_LIMIT',100,10000)
   // Both counters use exactly the same UTC day even if midnight falls between
   // statements. A rejected claim rolls back both counters and creates no lease.
   const memoryBudget = input.purpose === 'automatic_memory' && policy
   const accountTable = memoryBudget ? 'model_memory_account_days' : 'model_execution_days'
   const budget=await db.query(`INSERT INTO ${accountTable}(account_id,utc_day,attempts) VALUES($1,(clock_timestamp() AT TIME ZONE 'UTC')::date,1) ON CONFLICT(account_id,utc_day) DO UPDATE SET attempts=${accountTable}.attempts+1 WHERE ${accountTable}.attempts<$2 RETURNING utc_day::text AS day`,[input.accountId,daily]);if(!budget.rowCount)throw new ModelExecutionError(429,'MODEL_BUDGET_EXCEEDED')
   if(policy){
    const totalTable = memoryBudget ? 'model_memory_execution_days' : 'model_text_execution_days'
    const total=await db.query(`INSERT INTO ${totalTable}(utc_day,attempts) VALUES($1::date,1)
     ON CONFLICT(utc_day) DO UPDATE SET attempts=${totalTable}.attempts+1
     WHERE ${totalTable}.attempts<$2 RETURNING attempts`,[budget.rows[0].day,policy.dailyTotal])
    if(!total.rowCount)throw new ModelExecutionError(429,'MODEL_BUDGET_EXCEEDED')
    grants[memoryBudget ? 'managedMemoryRevision' : 'managedTextRevision']=policy.revision
   }
   await db.query(`INSERT INTO model_executions(id,account_id,job_id,service,purpose,authorizations,lease_until) VALUES($1,$2,$3,$4,$5,$6::jsonb,clock_timestamp()+$7::int*interval '1 second')`,[input.attemptId,input.accountId,input.jobId,service,input.purpose,JSON.stringify(grants),input.purpose==='voice_call'?150:45])
   await db.query('COMMIT');return{id:input.attemptId}
  }catch(error){await db.query('ROLLBACK');throw error}finally{db.release()}
 }
 async finish(service:ModelService,id:string,succeeded:boolean,usage?:ModelAttemptUsage){
  const db=await this.pool.connect();try{
   await db.query('BEGIN')
   // Lock account first, matching consent/session mutation lock ordering.
   const owner=await db.query('SELECT account_id FROM model_executions WHERE id=$1 AND service=$2',[id,service]);if(!owner.rowCount)throw new ModelExecutionError(404,'NOT_FOUND')
   const account=await db.query("SELECT id FROM accounts WHERE id=$1 AND status='active' FOR UPDATE",[owner.rows[0].account_id])
   const row=(await db.query('SELECT *,lease_until>clock_timestamp() AS live FROM model_executions WHERE id=$1 AND service=$2 FOR UPDATE',[id,service])).rows[0]
   if(!row)throw new ModelExecutionError(404,'NOT_FOUND')
   if(row.finished_at){await db.query('COMMIT');return{allowed:false}}
   const grants:Record<string,unknown>=modelGrants(await this.consents.authorizations(row.account_id,db),row.purpose)
   const policy=executionPolicy(row.account_id,row.purpose)
   if(policy)grants[row.purpose==='automatic_memory' ? 'managedMemoryRevision' : 'managedTextRevision']=policy.revision
   // JSONB key order differs from JavaScript insertion order; compare in SQL.
   const same=(await db.query('SELECT $1::jsonb=$2::jsonb AS same',[JSON.stringify(row.authorizations),JSON.stringify(grants)])).rows[0].same
   const result=succeeded&&row.live&&Boolean(account.rowCount)&&policy!==null&&this.valid(row.purpose,grants)&&same
   if(usage)await db.query('UPDATE model_executions SET finished_at=clock_timestamp(),result_allowed=$2,usage=$3::jsonb WHERE id=$1',[id,result,JSON.stringify(usage)])
   else await db.query('UPDATE model_executions SET finished_at=clock_timestamp(),result_allowed=$2 WHERE id=$1',[id,result])
   await db.query('COMMIT');return{allowed:result}
  }catch(error){await db.query('ROLLBACK');throw error}finally{db.release()}
 }
}
