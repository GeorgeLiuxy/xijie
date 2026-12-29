import type {ReferralContext} from './serviceReferrals'
import type {WorldId} from './i18n'
export type StoryContext=ReferralContext&{personId:string}
export type StoryBranch={id:string;personId:string;conversationId:string;name:string;version:number;createdAt:string;scene:{world:{id:string;code:WorldId;displayName:string};worldVersion:number};fork:{conversationId:string;messageSequence:string;eventRevision:string};canSend:boolean}
export type OfflineLife={personId:string;enabled:boolean;timeZone:string|null;version:number;nextRunAt:string|null;lastRunAt:string|null}
export type StoryEvent={id:string;version:number;summary:string;memory:string;occurredAt:string;origin?:'inherited_main'|'branch';worldVersion:number;source?:{kind:'offline_life';runId:string}}
export type EncounterPursuit='market'|'music'|'garden'
export type EncounterSettings={personId:string;enabled:boolean;schedulingAvailable?:boolean;version:number;worldVersion:number;interest?:EncounterPursuit}
export type EncounterActivity='postcards'|'lantern'|'leaves'
const openings={
 postcards:['gust','wet_ink','sorting_table'],
 lantern:['tilted_frame','torn_shade','workbench'],
 leaves:['scattered_pattern','brittle_leaves','sheltered_step'],
} as const
export type EncounterOpening=typeof openings[EncounterActivity][number]
export type EncounterOutcome='completed'|'adapted'|'deferred'|'abandoned'
export type EncounterScene={version:1;opening:EncounterOpening;outcome:EncounterOutcome}
export type EncounterSocial={pursuit:EncounterPursuit;initiative:'first'|'second';exchange:'joined'|'declined'|'traded'|'collaborated';step?:'variation'|'sharing';influence?:'changed_turn'|'kept_practice'}
export type EncounterEvent={id:string;activity:EncounterActivity;world:WorldId;role:'first'|'second';occurredAt:string;repeat:boolean;previousActivity?:EncounterActivity;previousEncounterId?:string;scene?:EncounterScene;social?:EncounterSocial;resumed?:true}
export class StoryError extends Error{constructor(readonly status:number,readonly code:string,readonly response?:Response){super(code)}}
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const natural=(v:unknown):v is number=>Number.isSafeInteger(v)&&Number(v)>0
const date=(v:unknown)=>typeof v==='string'&&Number.isFinite(Date.parse(v))
const encounterActivity=(value:unknown):value is EncounterActivity=>value==='postcards'||value==='lantern'||value==='leaves'
const pursuit=(value:unknown):value is EncounterPursuit=>value==='market'||value==='music'||value==='garden'
function validSocial(e:EncounterEvent){
 const social=e.social
 if(social===undefined)return true
 if(!social||!e.scene||!pursuit(social.pursuit)||!['first','second'].includes(social.initiative)||!['joined','declined','traded','collaborated'].includes(social.exchange))return false
 if(social.step!==undefined&&(social.exchange!=='collaborated'||!['variation','sharing'].includes(social.step)))return false
 return social.influence===undefined||e.repeat===true&&(social.influence==='kept_practice'&&social.exchange==='collaborated'||
   social.influence==='changed_turn'&&(social.exchange==='traded'||social.exchange==='declined'))
}
function validateEncounterSettings(v:EncounterSettings,personId:string){
 if(!v||v.personId!==personId||typeof v.enabled!=='boolean'||!natural(v.version)||!natural(v.worldVersion)||v.schedulingAvailable!==undefined&&typeof v.schedulingAvailable!=='boolean'||v.interest!==undefined&&!pursuit(v.interest))throw new StoryError(502,'INVALID_RESPONSE')
 return {personId,enabled:v.enabled,version:v.version,worldVersion:v.worldVersion,...(v.schedulingAvailable!==undefined?{schedulingAvailable:v.schedulingAvailable}:{}),...(v.interest?{interest:v.interest}:{})}
}
function validEncounterScene(e:EncounterEvent){
 if(e.scene===undefined)return e.resumed===undefined
 if(!e.scene||e.scene.version!==1||!(openings[e.activity] as readonly string[]).includes(e.scene.opening))return false
 const {opening,outcome}=e.scene
 if(!['completed','adapted','deferred','abandoned'].includes(outcome))return false
 if(outcome==='abandoned'&&!['gust','torn_shade','brittle_leaves'].includes(opening))return false
 return e.resumed===undefined||(e.resumed===true&&e.repeat===true&&e.previousActivity===e.activity&&opening===openings[e.activity][2])
}
export function validateBranch(v:StoryBranch,personId:string){if(!v||!uuid.test(v.id)||v.personId!==personId||!uuid.test(v.conversationId)||typeof v.name!=='string'||!v.name.trim()||!natural(v.version)||!date(v.createdAt)||!uuid.test(v.scene?.world?.id)||!['courtyard','tide','isles'].includes(v.scene.world.code)||!natural(v.scene.worldVersion)||!uuid.test(v.fork?.conversationId)||!/^\d+$/.test(v.fork.messageSequence)||!/^\d+$/.test(v.fork.eventRevision)||typeof v.canSend!=='boolean')throw new StoryError(502,'INVALID_RESPONSE');return v}
export function validateOffline(v:OfflineLife,personId:string){if(!v||v.personId!==personId||typeof v.enabled!=='boolean'||!natural(v.version)||v.timeZone!==null&&typeof v.timeZone!=='string'||v.nextRunAt!==null&&!date(v.nextRunAt)||v.lastRunAt!==null&&!date(v.lastRunAt)||v.enabled&&(!v.timeZone||!v.nextRunAt))throw new StoryError(502,'INVALID_RESPONSE');return v}
type Intent={key:string;path:string;body:Record<string,unknown>;version?:number;method:'POST'|'PUT'}
export function storyClient(context:StoryContext,signal:AbortSignal){
 const storageKey='xijie.story.controls.'+context.accountId+'.'+context.personId
 let pending:Intent|undefined
 try{const v=JSON.parse(sessionStorage.getItem(storageKey)??'null');if(v&&uuid.test(v.key)&&['POST','PUT'].includes(v.method)&&v.body&&typeof v.body==='object'&&['/v1/persons/'+context.personId+'/story-branches','/v1/persons/'+context.personId+'/offline-life'].includes(v.path))pending=v}catch{/* No persisted authority. */}
 const remember=()=>{try{if(pending)sessionStorage.setItem(storageKey,JSON.stringify(pending));else sessionStorage.removeItem(storageKey)}catch{if(pending)throw new StoryError(503,'RECOVERY_STORAGE_UNAVAILABLE')}}
 async function request<T>(path:string,init:RequestInit={}){
  if(signal.aborted)throw new DOMException('Canceled','AbortError')
  const headers=new Headers(init.headers);headers.set('X-Xijie-Expected-Session',context.sessionId)
  const response=await fetch(path,{...init,headers,signal:AbortSignal.any([signal,AbortSignal.timeout(15000)]),credentials:'same-origin',cache:'no-store',redirect:'error'})
  const value=await response.json().catch(()=>null);if(signal.aborted)throw new DOMException('Canceled','AbortError')
  if(!response.ok){if(response.status===401)context.onUnauthorized();throw new StoryError(response.status,value?.error?.code??'UNAVAILABLE',response)}
  if(value?.data===undefined)throw new StoryError(502,'INVALID_RESPONSE')
  return value as {data:T;meta?:{nextCursor?:string|null}}
 }
 async function mutate<T>(path:string,method:'POST'|'PUT',body:Record<string,unknown>,version:number|undefined,validate:(value:T)=>T){
  pending??={path,method,body,version,key:crypto.randomUUID()};remember()
  try{const result=await request<T>(pending.path,{method:pending.method,headers:{'Content-Type':'application/json','Idempotency-Key':pending.key,...(pending.version?{'If-Match':'"v'+pending.version+'"'}:{})},body:JSON.stringify(pending.body)});const accepted=validate(result.data);pending=undefined;remember();return accepted}
  catch(error){if(error instanceof StoryError&&(error.status===400&&['INVALID_ARGUMENT','VALIDATION_FAILED'].includes(error.code)||pending?.method==='PUT'&&error.status===412&&error.code==='VERSION_CONFLICT'||error.status===409&&error.code==='MODEL_EXECUTION_UNAVAILABLE')){pending=undefined;remember()}throw error}
 }
 return {get pending(){return pending},
  async encounterSettings(){
   const v=(await request<EncounterSettings>('/v1/persons/'+context.personId+'/encounters')).data
   return validateEncounterSettings(v,context.personId)
  },
  async setEncounters(enabled:boolean,version:number,key:string,worldVersion:number,interest?:EncounterPursuit|'auto'){
   const v=(await request<EncounterSettings>('/v1/persons/'+context.personId+'/encounters',{method:'PUT',headers:{'Idempotency-Key':key,'If-Match':'"v'+version+'"','Content-Type':'application/json'},body:JSON.stringify({enabled,...(enabled?{worldVersion,interest}:{})})})).data
   return validateEncounterSettings(v,context.personId)
  },
  async encounters(){
   const rows=(await request<EncounterEvent[]>('/v1/persons/'+context.personId+'/encounters/events')).data
   if(!Array.isArray(rows)||rows.length>30||rows.some(e=>!e||!uuid.test(e.id)||!['courtyard','tide','isles'].includes(e.world)||!['first','second'].includes(e.role)||!encounterActivity(e.activity)||!date(e.occurredAt)||
     (e.repeat!==undefined&&typeof e.repeat!=='boolean')||
     (e.repeat===true?!encounterActivity(e.previousActivity):e.previousActivity!==undefined)||!validEncounterScene(e)||!validSocial(e)||
     (e.previousEncounterId!==undefined&&(!e.repeat||!uuid.test(e.previousEncounterId)||!rows.some(p=>p&&p.id===e.previousEncounterId&&p.id!==e.id&&p.world===e.world&&p.activity===e.previousActivity)))))throw new StoryError(502,'INVALID_RESPONSE')
   return rows.map(e=>({id:e.id,world:e.world,role:e.role,activity:e.activity,occurredAt:e.occurredAt,
     repeat:e.repeat===true,...(e.repeat?{previousActivity:e.previousActivity}:{}),
     ...(e.previousEncounterId?{previousEncounterId:e.previousEncounterId}:{}),
     ...(e.social?{social:{pursuit:e.social.pursuit,initiative:e.social.initiative,exchange:e.social.exchange,...(e.social.influence?{influence:e.social.influence}:{}),...(e.social.step?{step:e.social.step}:{})}}:{}),
     ...(e.scene?{scene:{version:e.scene.version,opening:e.scene.opening,outcome:e.scene.outcome}}:{}),...(e.resumed?{resumed:true as const}:{})}))
  },
  async withdrawEncounter(id:string){
   if(!uuid.test(id))throw new StoryError(400,'INVALID_ARGUMENT')
   const v=(await request<{withdrawn:boolean}>('/v1/persons/'+context.personId+'/encounters/events/'+id,{method:'DELETE',headers:{'Idempotency-Key':crypto.randomUUID()}})).data
   if(v?.withdrawn!==true)throw new StoryError(502,'INVALID_RESPONSE')
   if(typeof window!=='undefined')window.dispatchEvent(new Event('xijie:encounter-withdrawn'))
  },
  async branches(){const result=await request<StoryBranch[]>('/v1/persons/'+context.personId+'/story-branches');if(!Array.isArray(result.data))throw new StoryError(502,'INVALID_RESPONSE');return result.data.map(v=>validateBranch(v,context.personId))},
  async create(name:string){const v=await mutate<StoryBranch>('/v1/persons/'+context.personId+'/story-branches','POST',{name},undefined,v=>validateBranch(v,context.personId));return validateBranch(v,context.personId)},
  async offline(){return validateOffline((await request<OfflineLife>('/v1/persons/'+context.personId+'/offline-life')).data,context.personId)},
  async setOffline(enabled:boolean,version:number,timeZone?:string){return validateOffline(await mutate<OfflineLife>('/v1/persons/'+context.personId+'/offline-life','PUT',{enabled,...(enabled&&timeZone?{timeZone}:{})},version,v=>validateOffline(v,context.personId)),context.personId)},
  async events(branchId?:string,cursor?:string){if(branchId&&!uuid.test(branchId))throw new StoryError(400,'INVALID_ARGUMENT');const path=branchId?'/v1/story-branches/'+branchId+'/events':'/v1/persons/'+context.personId+'/offline-life/events';const page=await request<StoryEvent[]>(path+'?'+new URLSearchParams({limit:'30',...(cursor?{cursor}:{})}));if(!Array.isArray(page.data)||page.data.some(v=>!v||!uuid.test(v.id)||!natural(v.version)||typeof v.summary!=='string'||typeof v.memory!=='string'||!date(v.occurredAt)||!natural(v.worldVersion)))throw new StoryError(502,'INVALID_RESPONSE');return {items:page.data,next:page.meta?.nextCursor??null}},
 }
}
