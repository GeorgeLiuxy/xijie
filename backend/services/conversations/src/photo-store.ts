import {createHash,randomUUID} from 'node:crypto'
import type {Pool,PoolClient} from 'pg'
import {ConversationError,notFound,dependencyUnavailable,invalid,uuid,type PhotoInput,type Message,type GenerationJob,type JobState} from './contracts.js'
import type {AccountContext,ContextProvider,PersonContext,PhotoBinding} from './dependencies.js'
import type {PhotoQueueSender} from './photo-queue.js'
import {replyAdmission} from './reply-admission.js'
import {photoOutput,type PhotoProvenance} from './photo-provider.js'
import {decodeVirtualWorldContext,sameVirtualWorldUse,virtualWorldUse,type VirtualWorldContext} from './virtual-world.js'

export type PhotoJob={id:string;account_id:string;conversation_id:string;person_id:string;source_message_id:string;source_version:number;media_id:string;media_version:number;account_access_version:number;person_version:number;person_access_version:number;world_version:number;story_authorization_version:number;photo_authorization_version:number;image_authorization_version:number;state:JobState;version:number;attempt_id:string|null;attempt_count:number;lease_until:Date|null;next_attempt_at:Date;failure_code:string|null;retryable:boolean;reply_id:string|null;person_context_ref:unknown;world_context_ref:unknown;provider_provenance:PhotoProvenance|null;created_at:Date;updated_at:Date}
export type PhotoReference={conversationId:string;clientMessageId:string;messageVersion:number;mediaId:string;version:number}
type Row={id:string;account_id:string;conversation_id:string;client_message_id:string|null;sequence:string;kind:'photo'|'text';author_kind:'self'|'persona';text:string;photo_reply_job_id:string;reply_to_message_id:string|null;speaker_person_id:string|null;display_name:string|null;request_hash:string;version:number;created_at:Date;removed_at:Date|null;media_id:string;media_version:number;mime_type:'image/webp';width:number;height:number;byte_size:number}
type Access={account:AccountContext;person:PersonContext;conversationId:string}
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const changed=()=>new ConversationError(409,'SOURCE_CHANGED','The photo source changed.')
const permission=(code:string)=>new ConversationError(403,code,'Permission for this photo operation is required.')
const personRef=(p:PersonContext)=>({id:p.id,version:p.version,accessVersion:p.accessVersion,worldId:p.worldId,worldVersion:p.worldVersion})
const sourceSql='SELECT m.*,r.media_id,r.media_version,r.mime_type,r.width,r.height,r.byte_size FROM messages m JOIN message_media r ON r.account_id=m.account_id AND r.conversation_id=m.conversation_id AND r.message_id=m.id'
function message(r:Row):Message{return{id:r.id,conversationId:r.conversation_id,sequence:r.sequence,kind:'photo',text:'',author:{kind:'self'},createdAt:r.created_at.toISOString(),version:r.version,clientMessageId:r.client_message_id!,generationJobId:r.photo_reply_job_id,generationKind:'photo_reply',canSuggestMemory:false,photo:{mediaId:r.media_id,version:r.media_version,mimeType:r.mime_type,width:r.width,height:r.height,byteSize:r.byte_size}}}
function job(r:PhotoJob):GenerationJob{return{id:r.id,kind:'photo_reply',targetId:r.conversation_id,state:r.state,version:r.version,...(r.attempt_id?{attemptId:r.attempt_id}:{}),replyIds:r.reply_id?[r.reply_id]:[],...(r.failure_code?{failure:{code:r.failure_code,retryable:r.retryable}}:{}),updatedAt:r.updated_at.toISOString()}}
export class PhotoStore{
 private auditCursor='00000000-0000-0000-0000-000000000000'
 constructor(readonly pool:Pool,readonly dependencies:ContextProvider,readonly queue:PhotoQueueSender){}
 private async tx<T>(a:string,work:(db:PoolClient)=>Promise<T>):Promise<T>{const db=await this.pool.connect();try{await db.query('BEGIN');await db.query("SELECT pg_advisory_xact_lock(hashtextextended('xijie:conversations:erasure:' || $1,0))",[a]);if((await db.query('SELECT 1 FROM account_erasure_fences WHERE account_id=$1 AND erased_at IS NOT NULL',[a])).rowCount)throw notFound();const value=await work(db);await db.query('COMMIT');return value}catch(e){await db.query('ROLLBACK');throw e}finally{db.release()}}
 private async event(db:PoolClient,type:string,a:string,id:string,version:number,payload:object,requestId:string){await db.query('INSERT INTO outbox_events(type,account_id,aggregate_type,aggregate_id,aggregate_version,payload,request_id) VALUES($1,$2,$3,$4,$5,$6,$7)',[type,a,type==='GenerationChanged.v1'?'photo_reply_job':'message',id,version,payload,requestId])}
 private async command<T>(db:PoolClient,a:string,operation:string,target:string,key:string,input:unknown,run:()=>Promise<T>):Promise<T>{const args=[a,operation,target,key],fingerprint=hash(input),prior=(await db.query('SELECT request_hash,response FROM conversation_commands WHERE account_id=$1 AND operation=$2 AND target=$3 AND idempotency_key=$4',args)).rows[0];if(prior){if(prior.request_hash!==fingerprint)throw new ConversationError(409,'IDEMPOTENCY_CONFLICT','The operation key has different input.');return prior.response}const value=await run();await db.query('INSERT INTO conversation_commands(account_id,operation,target,idempotency_key,request_hash,response) VALUES($1,$2,$3,$4,$5,$6)',[...args,fingerprint,JSON.stringify(value)]);return value}
 private async access(a:string,c:string,read=false,write=false):Promise<Access>{
  const row=(await this.pool.query("SELECT person_id FROM conversations WHERE account_id=$1 AND id=$2 AND kind='direct'",[a,c])).rows[0];if(!row)throw notFound()
  const [account,person]=await Promise.all([this.dependencies.account(a),this.dependencies.person(a,row.person_id)])
  if(account.accountId!==a||account.status!=='active'||person.accountId!==a||person.id!==row.person_id||person.status!=='active'||(await this.pool.query('SELECT 1 FROM account_erasure_fences WHERE account_id=$1 AND erased_at IS NOT NULL',[a])).rowCount)throw notFound()
  if(read||write){if(!account.storyStorage.allowed)throw permission('STORAGE_PERMISSION_REQUIRED');if(!account.chatPhotoStorage?.allowed)throw permission('CHAT_PHOTO_STORAGE_PERMISSION_REQUIRED')}
  if(write){
   const denied=replyAdmission(account,'photoReplyModelAvailable')
   if(denied)throw denied
   if(!account.chatImageReplies?.allowed)throw permission('CHAT_IMAGE_REPLY_PERMISSION_REQUIRED')
  }
  return{account,person,conversationId:c}
 }
 private fingerprint(v:Access,mode:'source'|'read'|'write'){return hash([v.account.accessVersion,personRef(v.person),...(mode==='source'?[]:[v.account.storyStorage,v.account.chatPhotoStorage]),...(mode==='write'?[v.account.chatImageReplies]:[])])}
 private async same(v:Access,mode:'source'|'read'|'write'){const next=await this.access(v.account.accountId,v.conversationId,mode==='read',mode==='write');if(this.fingerprint(v,mode)!==this.fingerprint(next,mode))throw new ConversationError(409,'AUTHORIZATION_CHANGED','The accepted access changed.');return next}
 async target(a:string,c:string){const before=await this.access(a,c);await this.same(before,'source');return{conversationId:c,accountId:a,personId:before.person.id}}
 async readMessage(a:string,id:string):Promise<Message>{
  const r=(await this.pool.query<Row>(sourceSql+" WHERE m.account_id=$1 AND m.id=$2 AND m.kind='photo' AND m.removed_at IS NULL",[a,id])).rows[0];if(!r)throw notFound()
  const before=await this.access(a,r.conversation_id,true);await this.same(before,'read')
  if(!(await this.pool.query('SELECT 1 FROM messages WHERE account_id=$1 AND id=$2 AND version=$3 AND removed_at IS NULL',[a,id,r.version])).rowCount)throw notFound()
  return message(r)
 }
 async validate(a:string,refs:PhotoReference[]){
  if(!Array.isArray(refs)||refs.length>100||refs.some(r=>!r||!uuid.test(r.conversationId)||!uuid.test(r.clientMessageId)||!uuid.test(r.mediaId)||!Number.isSafeInteger(r.messageVersion)||r.messageVersion<1||!Number.isSafeInteger(r.version)||r.version<1))throw invalid()
  const targets=new Map<string,Access|null>();for(const r of refs)if(!targets.has(r.conversationId)){try{targets.set(r.conversationId,await this.access(a,r.conversationId))}catch(e){if(e instanceof ConversationError&&e.status===404)targets.set(r.conversationId,null);else throw e}}
  const read=async()=>{const valid:boolean[]=[];for(const r of refs){if(!targets.get(r.conversationId)){valid.push(false);continue}valid.push(!!(await this.pool.query(sourceSql+" WHERE m.account_id=$1 AND m.conversation_id=$2 AND m.client_message_id=$3 AND m.version=$4 AND m.kind='photo' AND m.removed_at IS NULL AND r.media_id=$5 AND r.media_version=$6",[a,r.conversationId,r.clientMessageId,r.messageVersion,r.mediaId,r.version])).rowCount)}return valid}
  const valid=await read();for(const [c,v]of targets)if(v){try{await this.same(v,'source')}catch(e){if(e instanceof ConversationError&&e.status===404){targets.set(c,null);continue}throw e}}
  const final=await read();return{valid:valid.map((v,i)=>v&&final[i])}
 }
 private async previous(a:string,c:string,key:string,input:PhotoInput){
  const prior=(await this.pool.query('SELECT request_hash,response FROM conversation_commands WHERE account_id=$1 AND operation=$2 AND target=$3 AND idempotency_key=$4',[a,'send',c,key])).rows[0]
  if(prior&&prior.request_hash!==hash(input))throw new ConversationError(409,'IDEMPOTENCY_CONFLICT','The operation key has different input.')
  const row=(await this.pool.query<Row>('SELECT * FROM messages WHERE account_id=$1 AND conversation_id=$2 AND client_message_id=$3',[a,c,input.clientMessageId])).rows[0]
  if(row&&row.request_hash!==hash(input))throw new ConversationError(409,'IDEMPOTENCY_CONFLICT','The message ID has different input.')
  if(prior||row){if(!row||row.removed_at||row.kind!=='photo')throw notFound();return{message:await this.readMessage(a,row.id),generationJobId:row.photo_reply_job_id}}
  return null
 }
 private binding(v:PhotoBinding,c:string,input:PhotoInput){const m=v?.media;if(v?.conversationId!==c||v.clientMessageId!==input.clientMessageId||m?.id!==input.media.id||m.version!==input.media.version||m.mimeType!=='image/webp'||!Number.isSafeInteger(m.width)||m.width<1||m.width>8000||!Number.isSafeInteger(m.height)||m.height<1||m.height>8000||!Number.isSafeInteger(m.byteSize)||m.byteSize<1||m.byteSize>1048576||!Number.isFinite(Date.parse(v.expiresAt)))throw dependencyUnavailable();return v}
 async send(a:string,c:string,key:string,input:PhotoInput,requestId:string){
  await this.access(a,c);const prior=await this.previous(a,c,key,input);if(prior)return prior
  const before=await this.access(a,c,false,true)
  if(!this.dependencies.photoBind||!this.queue.sendPhoto)throw dependencyUnavailable()
  const bound=this.binding(await this.dependencies.photoBind(a,c,input.clientMessageId,input.media.id,input.media.version),c,input)
  await this.same(before,'write')
  const accepted=await this.tx(a,async db=>{await db.query('SELECT id FROM conversations WHERE account_id=$1 AND id=$2 FOR UPDATE',[a,c]);return this.command(db,a,'send',c,key,input,async()=>{
   const old=(await db.query<Row>('SELECT * FROM messages WHERE account_id=$1 AND conversation_id=$2 AND client_message_id=$3',[a,c,input.clientMessageId])).rows[0]
   if(old){if(old.request_hash!==hash(input))throw new ConversationError(409,'IDEMPOTENCY_CONFLICT','The message ID has different input.');if(old.removed_at)throw notFound();return{message:{id:old.id},generationJobId:old.photo_reply_job_id}}
   if(!(await db.query('SELECT 1 WHERE $1::timestamptz>clock_timestamp()',[bound.expiresAt])).rowCount)throw new ConversationError(409,'MEDIA_BINDING_EXPIRED','The media binding expired. Retry the same intent.')
   const seq=(await db.query('UPDATE conversations SET last_sequence=last_sequence+1,version=version+1,updated_at=GREATEST(updated_at,clock_timestamp()::timestamptz(3)) WHERE account_id=$1 AND id=$2 RETURNING last_sequence',[a,c])).rows[0].last_sequence,id=randomUUID(),jobId=randomUUID(),p=before.person,ac=before.account,m=bound.media
   const r=(await db.query<Row>("INSERT INTO messages(id,account_id,conversation_id,sequence,kind,author_kind,text,client_message_id,photo_reply_job_id,request_hash) VALUES($1,$2,$3,$4,'photo','self','',$5,$6,$7) RETURNING *",[id,a,c,seq,input.clientMessageId,jobId,hash(input)])).rows[0]
   await db.query('INSERT INTO message_media(account_id,conversation_id,message_id,client_message_id,media_id,media_version,mime_type,width,height,byte_size) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',[a,c,id,input.clientMessageId,m.id,m.version,m.mimeType,m.width,m.height,m.byteSize])
   await db.query('INSERT INTO photo_reply_jobs(id,account_id,conversation_id,person_id,source_message_id,source_version,media_id,media_version,account_access_version,person_version,person_access_version,world_version,story_authorization_version,photo_authorization_version,image_authorization_version) VALUES($1,$2,$3,$4,$5,1,$6,$7,$8,$9,$10,$11,$12,$13,$14)',[jobId,a,c,p.id,id,m.id,m.version,ac.accessVersion,p.version,p.accessVersion,p.worldVersion,ac.storyStorage.authorizationVersion,ac.chatPhotoStorage!.authorizationVersion,ac.chatImageReplies!.authorizationVersion])
   await this.enqueue(db,jobId,new Date());await this.event(db,'MessageAccepted.v1',a,id,1,{conversationId:c,messageId:id,kind:'photo',acceptedAt:r.created_at.toISOString()},requestId)
   return{message:message({...r,media_id:m.id,media_version:m.version,mime_type:m.mimeType,width:m.width,height:m.height,byte_size:m.byteSize}),generationJobId:jobId}
  })})
  // The transaction is committed. Keep checking ownership and all grants,
  // but losing the worker now cannot turn the receipt into a rejected send.
  const after=await this.access(a,c,true)
  if(!after.account.chatImageReplies?.allowed)throw permission('CHAT_IMAGE_REPLY_PERMISSION_REQUIRED')
  if(process.env.NODE_ENV==='production'&&!after.account.productionModelExecution?.allowed)throw permission('AI_PERMISSION_REQUIRED')
  if(this.fingerprint(before,'write')!==this.fingerprint(after,'write'))throw new ConversationError(409,'AUTHORIZATION_CHANGED','The accepted access changed.')
  return{message:await this.readMessage(a,accepted.message.id),generationJobId:accepted.generationJobId}
 }
 private async enqueue(db:PoolClient,id:string,at:Date){if(!this.queue.sendPhoto)throw dependencyUnavailable();await this.queue.sendPhoto(db,id,randomUUID(),at)}
 async find(id:string){return(await this.pool.query<PhotoJob>('SELECT * FROM photo_reply_jobs WHERE id=$1',[id])).rows[0]??null}
 private async readableJob(a:string,id:string){const r=await this.find(id);if(!r||r.account_id!==a)throw notFound();const access=await this.access(a,r.conversation_id);if(!access.account.storyStorage.allowed)throw permission('STORAGE_PERMISSION_REQUIRED');return r}
 async getJob(a:string,id:string){return job(await this.readableJob(a,id))}
 async cancel(a:string,id:string,key:string,requestId:string){const found=await this.readableJob(a,id);await this.tx(a,async db=>{await db.query('SELECT id FROM photo_reply_jobs WHERE id=$1 FOR UPDATE',[id]);return this.command(db,a,'photo.cancel',id,key,{},async()=>{const r=(await db.query<PhotoJob>("UPDATE photo_reply_jobs SET state='canceled',attempt_id=NULL,lease_until=NULL,version=version+1,failure_code=NULL,retryable=false,updated_at=clock_timestamp() WHERE id=$1 AND state IN('queued','running','failed','blocked') RETURNING *",[id])).rows[0];if(r)await this.event(db,'GenerationChanged.v1',a,id,r.version,{jobId:id,kind:'photo_reply',targetId:found.conversation_id,state:r.state},requestId);return{id}})});return this.getJob(a,id)}
 async retry(a:string,id:string,key:string,requestId:string){const found=await this.readableJob(a,id)
  const receipt=(await this.pool.query('SELECT 1 FROM conversation_commands WHERE account_id=$1 AND operation=$2 AND target=$3 AND idempotency_key=$4',[a,'photo.retry',id,key])).rowCount;if(receipt)return this.getJob(a,id)
  await this.authority(found)
  await this.tx(a,async db=>{await db.query('SELECT id FROM photo_reply_jobs WHERE id=$1 FOR UPDATE',[id]);return this.command(db,a,'photo.retry',id,key,{},async()=>{const r=(await db.query<PhotoJob>("UPDATE photo_reply_jobs SET state='queued',attempt_id=NULL,lease_until=NULL,failure_code=NULL,retryable=false,version=version+1,next_attempt_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id=$1 AND state='failed' AND retryable AND attempt_count<3 AND version=$2 RETURNING *",[id,found.version])).rows[0];if(!r)throw new ConversationError(409,'RETRY_NOT_ALLOWED','This photo task cannot be retried.');await this.enqueue(db,id,r.next_attempt_at);await this.event(db,'GenerationChanged.v1',a,id,r.version,{jobId:id,kind:'photo_reply',targetId:found.conversation_id,state:r.state},requestId);return{id}})});return this.getJob(a,id)
 }
 async remove(a:string,c:string,id:string,key:string,version:number,requestId:string){const before=await this.access(a,c);const result=await this.tx(a,async db=>{await db.query('SELECT id FROM conversations WHERE account_id=$1 AND id=$2 FOR UPDATE',[a,c]);return this.command(db,a,'remove',id,key,{conversationId:c,version},async()=>{
   const r=(await db.query<Row>('SELECT * FROM messages WHERE account_id=$1 AND conversation_id=$2 AND id=$3 AND photo_reply_job_id IS NOT NULL FOR UPDATE',[a,c,id])).rows[0];if(!r)throw notFound();if(r.version!==version)throw new ConversationError(412,'VERSION_CONFLICT','The message changed.',{currentVersion:r.version});if(r.removed_at)throw notFound()
   const removed=(await db.query<Row>('UPDATE messages SET removed_at=GREATEST(created_at,clock_timestamp()::timestamptz(3)),version=version+1 WHERE id=$1 RETURNING *',[id])).rows[0]
   if(r.kind==='photo'){const j=(await db.query<PhotoJob>("UPDATE photo_reply_jobs SET state='canceled',attempt_id=NULL,lease_until=NULL,failure_code=NULL,retryable=false,version=version+1,updated_at=clock_timestamp() WHERE source_message_id=$1 AND state IN('queued','running','failed','blocked') RETURNING *",[id])).rows[0];if(j)await this.event(db,'GenerationChanged.v1',a,j.id,j.version,{jobId:j.id,kind:'photo_reply',targetId:c,state:j.state},requestId)}
   await db.query('UPDATE conversations SET version=version+1,updated_at=GREATEST(updated_at,clock_timestamp()::timestamptz(3)) WHERE account_id=$1 AND id=$2',[a,c]);await this.event(db,'MessageRemoved.v1',a,id,removed.version,{conversationId:c,messageId:id,kind:r.kind},requestId);return{id,removedAt:removed.removed_at!.toISOString(),version:removed.version}
  })});await this.same(before,'source');return result}
 async claim(id:string){const found=await this.find(id);if(!found)return null;return this.tx(found.account_id,async db=>{
  const r=(await db.query<PhotoJob&{due:boolean;live:boolean}>('SELECT *,next_attempt_at<=clock_timestamp() AS due,lease_until>clock_timestamp() AS live FROM photo_reply_jobs WHERE id=$1 FOR UPDATE',[id])).rows[0];if(!r||!['queued','running'].includes(r.state)||!r.due)return null;if(r.state==='running'&&r.live)throw new Error('Photo lease is active')
  if(r.attempt_count>=3){await db.query("UPDATE photo_reply_jobs SET state='failed',attempt_id=NULL,lease_until=NULL,failure_code='ATTEMPTS_EXHAUSTED',retryable=false,version=version+1,updated_at=clock_timestamp() WHERE id=$1",[id]);return null}
  return(await db.query<PhotoJob>("UPDATE photo_reply_jobs SET state='running',attempt_id=$2,attempt_count=attempt_count+1,lease_until=clock_timestamp()+interval '45 seconds',version=version+1,failure_code=NULL,retryable=false,updated_at=clock_timestamp() WHERE id=$1 RETURNING *",[id,randomUUID()])).rows[0]
 })}
 async authority(j:PhotoJob,live=false){
  const source=(await this.pool.query<Row>(sourceSql+" WHERE m.account_id=$1 AND m.conversation_id=$2 AND m.id=$3 AND m.kind='photo' AND m.removed_at IS NULL",[j.account_id,j.conversation_id,j.source_message_id])).rows[0]
  if(!source||source.version!==j.source_version||source.media_id!==j.media_id||source.media_version!==j.media_version||source.photo_reply_job_id!==j.id)throw notFound()
  const access=await this.access(j.account_id,j.conversation_id,false,true),a=access.account,p=access.person
  if(p.id!==j.person_id||p.version!==j.person_version||p.accessVersion!==j.person_access_version||p.worldVersion!==j.world_version)throw changed()
  if(a.accessVersion!==j.account_access_version||a.storyStorage.authorizationVersion!==j.story_authorization_version||a.chatPhotoStorage!.authorizationVersion!==j.photo_authorization_version||a.chatImageReplies!.authorizationVersion!==j.image_authorization_version)throw permission('AUTHORIZATION_CHANGED')
  if(live){const claim=(await this.pool.query<{live:boolean}>("SELECT j.lease_until>clock_timestamp() AS live FROM photo_reply_jobs j JOIN messages m ON m.account_id=j.account_id AND m.id=j.source_message_id WHERE j.id=$1 AND j.account_id=$2 AND j.state='running' AND j.attempt_id=$3 AND m.version=j.source_version AND m.removed_at IS NULL",[j.id,j.account_id,j.attempt_id])).rows[0];if(!claim)throw notFound();if(!claim.live)throw new ConversationError(409,'PHOTO_LEASE_EXPIRED','The photo processing lease expired.')}
  return{...access,source}
 }
 async mediaSource(a:string,id:string,attempt:string){const j=await this.find(id);if(!j||j.account_id!==a||j.attempt_id!==attempt)throw notFound();try{const before=await this.authority(j,true);await this.authority(j,true);return{conversationId:j.conversation_id,clientMessageId:before.source.client_message_id!,messageId:j.source_message_id,messageVersion:j.source_version,mediaId:j.media_id,version:j.media_version,accountAccessVersion:j.account_access_version,storyAuthorizationVersion:j.story_authorization_version,photoAuthorizationVersion:j.photo_authorization_version,imageAuthorizationVersion:j.image_authorization_version}}catch(e){if(e instanceof ConversationError&&e.code==='PHOTO_LEASE_EXPIRED')throw notFound();throw e}}
 async world(j:PhotoJob,p:PersonContext){if(!this.dependencies.virtualWorld)throw dependencyUnavailable();const w=decodeVirtualWorldContext(await this.dependencies.virtualWorld(j.account_id,j.person_id),j.account_id,j.person_id);if(w.personVersion!==p.version||w.worldVersion!==p.worldVersion||w.currentWorld.id!==p.worldId)throw changed();return w}
 async capture(j:PhotoJob,p:PersonContext,w:VirtualWorldContext){return this.tx(j.account_id,async db=>(await db.query("UPDATE photo_reply_jobs SET person_context_ref=$3,world_context_ref=$4 WHERE id=$1 AND state='running' AND attempt_id=$2 AND lease_until>clock_timestamp()",[j.id,j.attempt_id,personRef(p),virtualWorldUse(w)])).rowCount===1)}
 async complete(j:PhotoJob,body:string,provenance:PhotoProvenance,p:PersonContext,w:VirtualWorldContext){
  const text=photoOutput(body),access=await this.authority(j,true),world=await this.world(j,access.person);if(hash(personRef(access.person))!==hash(personRef(p))||!sameVirtualWorldUse(virtualWorldUse(w),world))throw changed();await this.authority(j,true)
  if(provenance.provider!=='openai'||provenance.promptVersion!=='person-chat-image-replies-v1'||!provenance.model||provenance.model.length>200||provenance.responseId!==null&&(typeof provenance.responseId!=='string'||provenance.responseId.length>300))throw new Error('Invalid photo provenance')
  return this.tx(j.account_id,async db=>{
   await db.query('SELECT id FROM conversations WHERE account_id=$1 AND id=$2 FOR UPDATE',[j.account_id,j.conversation_id])
   const active=(await db.query<PhotoJob>("SELECT * FROM photo_reply_jobs WHERE id=$1 AND state='running' AND attempt_id=$2 AND lease_until>clock_timestamp() FOR UPDATE",[j.id,j.attempt_id])).rows[0];if(!active)return false
   if(!(await db.query('SELECT 1 FROM messages WHERE account_id=$1 AND id=$2 AND version=$3 AND removed_at IS NULL FOR SHARE',[j.account_id,j.source_message_id,j.source_version])).rowCount)return false
   if(!(await db.query('SELECT 1 WHERE $1::timestamptz>clock_timestamp()',[active.lease_until])).rowCount)return false
   const seq=(await db.query('UPDATE conversations SET last_sequence=last_sequence+1,version=version+1,updated_at=GREATEST(updated_at,clock_timestamp()::timestamptz(3)) WHERE account_id=$1 AND id=$2 RETURNING last_sequence',[j.account_id,j.conversation_id])).rows[0].last_sequence,id=randomUUID()
   await db.query("INSERT INTO messages(id,account_id,conversation_id,sequence,kind,author_kind,text,reply_to_message_id,photo_reply_job_id,speaker_person_id,display_name) VALUES($1,$2,$3,$4,'text','persona',$5,$6,$7,$8,$9)",[id,j.account_id,j.conversation_id,seq,text,j.source_message_id,j.id,j.person_id,p.displayName])
   const done=(await db.query<PhotoJob>("UPDATE photo_reply_jobs SET state='succeeded',attempt_id=NULL,lease_until=NULL,reply_id=$3,version=version+1,failure_code=NULL,retryable=false,provider_provenance=$4,person_context_ref=$5,world_context_ref=$6,updated_at=clock_timestamp() WHERE id=$1 AND attempt_id=$2 RETURNING *",[j.id,j.attempt_id,id,provenance,personRef(p),virtualWorldUse(w)])).rows[0]
   await this.event(db,'MessageAccepted.v1',j.account_id,id,1,{conversationId:j.conversation_id,messageId:id,kind:'text',generationKind:'photo_reply'},j.id);await this.event(db,'GenerationChanged.v1',j.account_id,j.id,done.version,{jobId:j.id,kind:'photo_reply',targetId:j.conversation_id,state:'succeeded',replyId:id},j.id);return true
  })
 }
 async fail(j:PhotoJob,code:string,retryable:boolean,blocked=false){return this.tx(j.account_id,async db=>{const retry=retryable&&j.attempt_count<3&&!blocked,r=(await db.query<PhotoJob>("UPDATE photo_reply_jobs SET state=$3,attempt_id=NULL,lease_until=NULL,failure_code=$4,retryable=false,next_attempt_at=clock_timestamp()+interval '5 seconds'*attempt_count,version=version+1,updated_at=clock_timestamp() WHERE id=$1 AND state='running' AND attempt_id=$2 RETURNING *",[j.id,j.attempt_id,retry?'queued':blocked?'blocked':'failed',!retry&&retryable&&!blocked?'ATTEMPTS_EXHAUSTED':code])).rows[0];if(r){if(retry)await this.enqueue(db,r.id,r.next_attempt_at);await this.event(db,'GenerationChanged.v1',j.account_id,j.id,r.version,{jobId:j.id,kind:'photo_reply',targetId:j.conversation_id,state:r.state},j.id)}})}
 async reconcile(){
  let rows=(await this.pool.query<PhotoJob>("SELECT * FROM photo_reply_jobs WHERE state IN('queued','running') AND id>$1 ORDER BY id LIMIT 50",[this.auditCursor])).rows;if(!rows.length){this.auditCursor='00000000-0000-0000-0000-000000000000';rows=(await this.pool.query<PhotoJob>("SELECT * FROM photo_reply_jobs WHERE state IN('queued','running') ORDER BY id LIMIT 50")).rows}
  for(const j of rows){this.auditCursor=j.id;try{await this.authority(j)}catch(e){if(!(e instanceof ConversationError)||![401,403,404,409].includes(e.status))continue;try{await this.tx(j.account_id,async db=>{const r=(await db.query<PhotoJob>("UPDATE photo_reply_jobs SET state='blocked',attempt_id=NULL,lease_until=NULL,failure_code=$4,retryable=false,version=version+1,updated_at=clock_timestamp() WHERE id=$1 AND version=$2 AND attempt_id IS NOT DISTINCT FROM $3::uuid AND state IN('queued','running') RETURNING *",[j.id,j.version,j.attempt_id,e.code])).rows[0];if(r)await this.event(db,'GenerationChanged.v1',j.account_id,j.id,r.version,{jobId:j.id,kind:'photo_reply',targetId:j.conversation_id,state:r.state},j.id)})}catch(error){if(!(error instanceof ConversationError&&error.status===404))throw error}}}
  const pending=(await this.pool.query<PhotoJob>("SELECT * FROM photo_reply_jobs WHERE (state='running' AND lease_until<=clock_timestamp()) OR(state='queued' AND next_attempt_at<=clock_timestamp() AND updated_at<clock_timestamp()-interval '2 minutes') ORDER BY updated_at LIMIT 50")).rows
  for(const j of pending){if(j.state==='running'){await this.fail(j,'WORKER_INTERRUPTED',true);continue}await this.tx(j.account_id,async db=>{const r=(await db.query<PhotoJob>("SELECT * FROM photo_reply_jobs WHERE id=$1 AND state='queued' FOR UPDATE",[j.id])).rows[0];if(!r)return;if(!this.queue.isPhotoPending)throw dependencyUnavailable();if(!await this.queue.isPhotoPending(db,j.id)){await this.enqueue(db,j.id,r.next_attempt_at);await db.query('UPDATE photo_reply_jobs SET updated_at=clock_timestamp() WHERE id=$1',[j.id])}})}
 }
}
