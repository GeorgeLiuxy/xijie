import type {ReferralContext} from './serviceReferrals'
import { isPlayRelease } from './commerce/freePlay'
import type {GiftGoal,GiftTarget,GoalKind} from './gifts/types'
export type AlbumReward={status:'pending'}|{status:'fulfilled';receiptId:string;grantedAt:string}
export type AlbumContribution={id:string;text:string;status:'pending'|'approved'|'rejected'|'withdrawn';version:number;seat:number|null;rejectionReason?:string;adoption?:{status:'pending'|'fulfilled'|'revoked';memoryId?:string}|null;reward?:AlbumReward|null}
export type AlbumViewerScope={kind:'anonymous'|'account';id:string;accountId?:string;sessionId?:string}
export type Album={kind?:GoalKind;rulesVersion?:1|2;capacity?:5|8;id:string;personId:string;title:string;message:string;url:string|null;status:'active'|'complete'|'closed';version:number;createdAt:string;current:number;target:6|20;contributions:AlbumContribution[]}
export type PublicAlbum={kind?:GoalKind;rulesVersion?:1|2;capacity?:5|8;title:string;message:string;current:number;target:6|20;status:'active'|'complete'|'closed';contribution:AlbumContribution|null;viewerScope?:AlbumViewerScope}
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const token=/^[A-Za-z0-9_-]{43}$/
export class AlbumError extends Error{constructor(readonly status:number,readonly code:string,readonly retryAfter=0){super(code)}}
async function request<T>(path:string,context?:ReferralContext,init:RequestInit={}){
 const headers=new Headers(init.headers);if(context)headers.set('X-Xijie-Expected-Session',context.sessionId)
 const response=await fetch(path,{...init,headers,signal:init.signal?AbortSignal.any([init.signal,AbortSignal.timeout(15000)]):AbortSignal.timeout(15000),credentials:'same-origin',cache:'no-store',redirect:'error'})
 if(response.status===429){
  const seconds=Number(response.headers.get('Retry-After'))
  throw new AlbumError(429,'RATE_LIMITED',Number.isSafeInteger(seconds)&&seconds>0?Math.min(seconds,86400):30)
 }
 const value=await response.json().catch(()=>null);if(init.signal?.aborted)throw new DOMException('Canceled','AbortError')
 if(!response.ok){if(response.status===401)context?.onUnauthorized();throw new AlbumError(response.status,value?.error?.code??'UNAVAILABLE')}
 if(value?.data===undefined)throw new AlbumError(502,'INVALID_RESPONSE');return value as {data:T;meta?:{nextCursor?:string|null}}
}
function validateReward(reward:AlbumReward){
 if(reward?.status==='pending')return
 if(reward?.status!=='fulfilled'||!uuid.test(reward.receiptId)||typeof reward.grantedAt!=='string'||!Number.isFinite(Date.parse(reward.grantedAt)))throw new AlbumError(502,'INVALID_RESPONSE')
}
function validateContribution(v:AlbumContribution){
 if(!v||!uuid.test(v.id)||typeof v.text!=='string'||!['pending','approved','rejected','withdrawn'].includes(v.status)||!Number.isSafeInteger(v.version)||v.version<1||v.seat!==null&&(!Number.isSafeInteger(v.seat)||v.seat<1||v.seat>8))throw new AlbumError(502,'INVALID_RESPONSE')
 if(v.reward!=null)validateReward(v.reward)
 return v
}
const parts=['门牌','窗','灯','长椅','花箱','屋顶']
const accepted=(_kind:GoalKind,c:AlbumContribution)=>c.status==='approved'
function validateCommon(v:PublicAlbum|Album){const kind=v?.kind??'album',target=kind==='flight'?20:6,initial=kind==='flight'?4:1;if(!v||!['album','home','flight'].includes(kind)||typeof v.title!=='string'||typeof v.message!=='string'||v.status!=='closed'&&(!v.title.trim()||!v.message.trim())||v.target!==target||!Number.isSafeInteger(v.current)||v.current<initial||v.current>target||kind==='flight'&&(v.current-initial)%2!==0||v.capacity!==undefined&&v.capacity!==(kind==='flight'?8:5)||v.rulesVersion!==undefined&&![1,2].includes(v.rulesVersion)||!['active','complete','closed'].includes(v.status))throw new AlbumError(502,'INVALID_RESPONSE')}
export function albumUrl(url:string|null){if(url===null)return null;let parsed:URL;try{parsed=new URL(url)}catch{throw new AlbumError(502,'INVALID_RESPONSE')};if(parsed.origin!==location.origin||parsed.username||parsed.password||parsed.search||parsed.hash||!/^\/gifts\/[A-Za-z0-9_-]{43}$/.test(parsed.pathname))throw new AlbumError(502,'INVALID_RESPONSE');return parsed.href}
export function ownerAlbum(v:Album,target?:GiftTarget):GiftGoal{
 validateCommon(v);if(!uuid.test(v.id)||!uuid.test(v.personId)||target?.identity&&v.personId!==target.identity||!Number.isSafeInteger(v.version)||v.version<1||!Number.isFinite(Date.parse(v.createdAt))||!Array.isArray(v.contributions))throw new AlbumError(502,'INVALID_RESPONSE')
 const kind=v.kind??'album',contributions=v.contributions.map(validateContribution),url=v.status==='closed'?null:albumUrl(v.url)
 if(contributions.some(c=>c.seat!==null&&c.seat>(kind==='flight'?8:5)))throw new AlbumError(502,'INVALID_RESPONSE')
 return {id:v.id,kind,name:v.title,message:v.message,world:target?.world??'courtyard',current:v.current,target:v.target,parts:kind==='home'?parts.slice(0,v.current):[],isOwner:true,canHelp:false,helped:false,rewardToken:null,completed:v.current===v.target,
  contributions:contributions.filter(c=>c.status!=='withdrawn').map((c,index)=>({seat:c.seat??-index-1,text:c.text,value:accepted(kind,c)?kind==='flight'?2:1:0,...(kind==='home'&&c.seat?{part:parts[c.seat]}:{}),contributionId:c.id,status:c.status,version:c.version,adoption:c.adoption??null})),
  album:{url,personId:v.personId,createdAt:v.createdAt,status:v.status,version:v.version}}
}
export function publicAlbum(v:PublicAlbum,id:string,viewer?:AlbumViewerScope):GiftGoal{
 validateCommon(v);if(v.status==='closed'&&(v.title!==''||v.message!==''||!v.contribution))throw new AlbumError(502,'INVALID_RESPONSE');if(!token.test(id))throw new AlbumError(502,'INVALID_RESPONSE');const kind=v.kind??'album',c=v.contribution===null?null:validateContribution(v.contribution)
 if(c?.seat&&c.seat>(kind==='flight'?8:5))throw new AlbumError(502,'INVALID_RESPONSE')
 return {id,kind,name:v.title,message:v.message,world:'courtyard',current:v.current,target:v.target,parts:kind==='home'?parts.slice(0,v.current):[],isOwner:false,canHelp:v.status==='active'&&!c,helped:!!c&&accepted(kind,c)&&(v.status!=='closed'||!!c.reward),rewardToken:null,completed:v.current===v.target,
  contributions:c&&c.status!=='withdrawn'?[{seat:c.seat??-1,text:c.text,value:accepted(kind,c)?kind==='flight'?2:1:0,contributionId:c.id,status:c.status,version:c.version}]:[],album:{url:v.status==='closed'?null:new URL('/gifts/'+id,location.origin).href,status:v.status,ownContribution:c,...(viewer?{viewerScope:viewer}:{})}}
}
type Stored={key:string;body:object;viewer?:AlbumViewerScope}
export function albumPending(key:string,viewer?:AlbumViewerScope):Stored|undefined{try{const v=JSON.parse(sessionStorage.getItem(key)??'null');if(v&&uuid.test(v.key)&&v.body&&typeof v.body==='object'&&(!viewer||v.viewer?.kind===viewer.kind&&v.viewer?.id===viewer.id&&v.viewer?.accountId===viewer.accountId))return v}catch{/* No authority in browser data. */}}
async function command<T>(path:string,body:object,storageKey:string,context?:ReferralContext,signal?:AbortSignal,validate?:(value:T)=>void,viewer?:AlbumViewerScope,verify?:(value:T,key:string)=>Promise<void>){
 let previous:Stored|undefined;try{previous=albumPending(storageKey,viewer);if(sessionStorage.getItem(storageKey)!==null&&!previous)throw Error()}catch{throw new AlbumError(503,'RECOVERY_STORAGE_UNAVAILABLE')}
 const intent=previous??{key:crypto.randomUUID(),body,...(viewer?{viewer}:{})};try{sessionStorage.setItem(storageKey,JSON.stringify(intent))}catch{throw new AlbumError(503,'RECOVERY_STORAGE_UNAVAILABLE')}
 try{const result=await request<T>(path,context,{method:'POST',signal,headers:{'Content-Type':'application/json','Idempotency-Key':intent.key,...(viewer?{'X-Xijie-Album-Viewer':viewer.id}:{})},body:JSON.stringify(intent.body)});validate?.(result.data);await verify?.(result.data,intent.key);try{sessionStorage.removeItem(storageKey)}catch{/* A replay still uses the original key. */}return result.data}
 catch(e){if(e instanceof AlbumError&&e.status===400&&['INVALID_ARGUMENT','VALIDATION_FAILED'].includes(e.code))try{sessionStorage.removeItem(storageKey)}catch{/* Preserve the rejected key until storage is available. */}throw e}
}
export const albumCreateKey=(accountId:string,personId:string)=>'xijie.album.create.'+accountId+'.'+personId
const viewerKey=(viewer:AlbumViewerScope)=>viewer.kind==='account'&&viewer.accountId?'account.'+viewer.accountId+'.'+viewer.id:'visitor.'+viewer.id
export const albumContributionKey=(id:string,viewer:AlbumViewerScope)=>'xijie.album.submit.'+viewerKey(viewer)+'.'+id
async function publicSession(signal?:AbortSignal):Promise<ReferralContext|undefined>{try{const v=(await request<{id:string;accountId:string}>('/v1/sessions/current',undefined,{signal})).data;if(!v||!uuid.test(v.id)||!uuid.test(v.accountId))throw new AlbumError(502,'INVALID_RESPONSE');return {accountId:v.accountId,sessionId:v.id,onUnauthorized(){}}}catch(error){if(error instanceof AlbumError&&error.status===401)return;throw error}}
async function publicRead(id:string,signal?:AbortSignal){const context=await publicSession(signal),v=(await request<PublicAlbum>('/v1/public/shared-albums/'+id,context,{signal})).data,scope=v?.viewerScope;if(!scope||!['anonymous','account'].includes(scope.kind)||!/^[a-f0-9]{64}$/.test(scope.id)||scope.kind==='account'&&!context)throw new AlbumError(502,'INVALID_RESPONSE');publicAlbum(v,id);const viewer:AlbumViewerScope={kind:scope.kind,id:scope.id,...(scope.kind==='account'?{accountId:context!.accountId,sessionId:context!.sessionId}:{})};return {value:v,viewer,context:scope.kind==='account'?context:undefined}}
async function recoverSubmitted(id:string,captured:Awaited<ReturnType<typeof publicRead>>,signal?:AbortSignal){
 if(!captured.value.contribution)return
 if(captured.context&&captured.value.contribution.reward){
  try{sessionStorage.removeItem('xijie.album.reward.account.'+captured.context.accountId+'.'+captured.value.contribution.id)}catch{}
 }
 const candidates:string[]=[];try{for(let i=0;i<sessionStorage.length;i++){const key=sessionStorage.key(i);if(key&&(key==='xijie.album.submit.'+id||key.startsWith('xijie.album.submit.')&&key.endsWith('.'+id)))candidates.push(key)}}catch{return}
 for(const key of candidates){const saved=albumPending(key);if(!saved||saved.viewer?.kind==='account'&&saved.viewer.accountId!==captured.viewer.accountId||saved.viewer?.kind==='anonymous'&&captured.viewer.kind==='anonymous'&&saved.viewer.id!==captured.viewer.id)continue;try{const result=(await request<{state:string;contribution:AlbumContribution}>('/v1/public/shared-albums/'+id+'/submission-commands/'+saved.key,captured.context,{signal,headers:{'X-Xijie-Album-Viewer':captured.viewer.id}})).data;if(result?.state!=='accepted'||validateContribution(result.contribution).id!==captured.value.contribution.id)throw new AlbumError(502,'INVALID_RESPONSE');sessionStorage.removeItem(key)}catch(error){if(signal?.aborted)throw error;/* A 404 never establishes ownership of an old unscoped draft. */}}
}
export async function createAlbum(context:ReferralContext,target:GiftTarget,title:string,message:string,signal?:AbortSignal,kind:GoalKind='album'){
 if (isPlayRelease()) throw new AlbumError(403,'FEATURE_DISABLED')
 if(!['album','home','flight'].includes(kind))throw new AlbumError(400,'INVALID_ARGUMENT');if(!target.identity||!uuid.test(target.identity))throw new AlbumError(400,'INVALID_ARGUMENT');return ownerAlbum(await command<Album>('/v1/shared-albums',{personId:target.identity,kind,title,message},albumCreateKey(context.accountId,target.identity),context,signal,v=>{ownerAlbum(v,target);const expected=albumPending(albumCreateKey(context.accountId,target.identity!))?.body as {kind?:GoalKind}|undefined;if((v.kind??'album')!==(expected?.kind??'album'))throw new AlbumError(502,'INVALID_RESPONSE')}),target)}
export async function readAlbum(id:string,context?:ReferralContext,signal?:AbortSignal){if(context){if(!uuid.test(id))throw new AlbumError(400,'INVALID_ARGUMENT');const v=(await request<Album>('/v1/shared-albums/'+id,context,{signal})).data;if(v.id!==id)throw new AlbumError(502,'INVALID_RESPONSE');return ownerAlbum(v)}if(!token.test(id))throw new AlbumError(404,'NOT_FOUND');const captured=await publicRead(id,signal);await recoverSubmitted(id,captured,signal);return publicAlbum(captured.value,id,captured.viewer)}
export async function listAlbums(context:ReferralContext,signal?:AbortSignal){const result:Album[]=[];let cursor:string|undefined;const seen=new Set<string>();do{const page=await request<Album[]>('/v1/shared-albums?'+new URLSearchParams({limit:'100',...(cursor?{cursor}:{})}),context,{signal});if(!Array.isArray(page.data))throw new AlbumError(502,'INVALID_RESPONSE');page.data.forEach(v=>ownerAlbum(v));result.push(...page.data);cursor=page.meta?.nextCursor??undefined;if(cursor){if(seen.has(cursor))throw new AlbumError(502,'INVALID_RESPONSE');seen.add(cursor)}}while(cursor&&result.length<=1000);if(cursor)throw new AlbumError(413,'HISTORY_TOO_LARGE');return result}
export async function contributeAlbum(id:string,text:string,signal?:AbortSignal,expected?:AlbumViewerScope){
 if (isPlayRelease()) throw new AlbumError(403,'FEATURE_DISABLED')
 if(!token.test(id))throw new AlbumError(404,'NOT_FOUND');const captured=await publicRead(id,signal);if(expected&&(captured.viewer.id!==expected.id||captured.viewer.kind!==expected.kind))throw new AlbumError(409,'ALBUM_VIEWER_CHANGED');await command<AlbumContribution>('/v1/public/shared-albums/'+id+'/contributions',{text,allowAdoption:true},albumContributionKey(id,captured.viewer),captured.context,signal,validateContribution,captured.viewer,async(value,key)=>{const receipt=(await request<{state:string;contribution:AlbumContribution}>('/v1/public/shared-albums/'+id+'/submission-commands/'+key,captured.context,{signal,headers:{'X-Xijie-Album-Viewer':captured.viewer.id}})).data;if(receipt?.state!=='accepted'||validateContribution(receipt.contribution).id!==value.id)throw new AlbumError(502,'INVALID_RESPONSE')});return readAlbum(id,undefined,signal)}
export async function withdrawAlbum(id:string,contributionId:string,signal?:AbortSignal,expected?:AlbumViewerScope){if(!token.test(id)||!uuid.test(contributionId))throw new AlbumError(400,'INVALID_ARGUMENT');const captured=await publicRead(id,signal);if(expected&&(captured.viewer.id!==expected.id||captured.viewer.kind!==expected.kind))throw new AlbumError(409,'ALBUM_VIEWER_CHANGED');await command('/v1/public/shared-albums/'+id+'/contributions/'+contributionId+'/withdraw',{},'xijie.album.withdraw.'+viewerKey(captured.viewer)+'.'+contributionId,captured.context,signal,v=>{const c=validateContribution(v as AlbumContribution);if(c.id!==contributionId||c.status!=='withdrawn'||c.text!=='')throw new AlbumError(502,'INVALID_RESPONSE')},captured.viewer);return readAlbum(id,undefined,signal)}
export async function adoptAlbum(context:ReferralContext,id:string,contributionId:string,signal?:AbortSignal){if(!uuid.test(id)||!uuid.test(contributionId))throw new AlbumError(400,'INVALID_ARGUMENT');return command<{status:'pending'|'fulfilled'|'revoked';memoryId?:string}>('/v1/shared-albums/'+id+'/contributions/'+contributionId+'/adopt',{},'xijie.album.adopt.'+context.accountId+'.'+contributionId,context,signal,v=>{const a=v as typeof v&{albumId:string;contributionId:string};if(a.albumId!==id||a.contributionId!==contributionId||!['pending','fulfilled','revoked'].includes(a.status)||a.status==='fulfilled'&&!uuid.test(a.memoryId??''))throw new AlbumError(502,'INVALID_RESPONSE')})}
export async function closeAlbum(context:ReferralContext,id:string,signal?:AbortSignal){if(!uuid.test(id))throw new AlbumError(400,'INVALID_ARGUMENT');await command('/v1/shared-albums/'+id+'/close',{},'xijie.album.close.'+context.accountId+'.'+id,context,signal,v=>{const a=v as Album;ownerAlbum(a);if(a.id!==id||a.status!=='closed')throw new AlbumError(502,'INVALID_RESPONSE')});return readAlbum(id,context,signal)}
export async function claimAlbum(id:string,signal?:AbortSignal,expected?:AlbumViewerScope,contributionId?:string){
 if(!token.test(id))throw new AlbumError(400,'INVALID_ARGUMENT')
 const captured=await publicRead(id,signal),contribution=captured.value.contribution
 if(expected&&(captured.viewer.id!==expected.id||captured.viewer.kind!==expected.kind||captured.viewer.accountId!==expected.accountId)
   ||contributionId&&contribution?.id!==contributionId)throw new AlbumError(409,'ALBUM_VIEWER_CHANGED')
 if(!captured.context){location.assign('/?sharedAlbum='+encodeURIComponent(id));return null}
 if(contribution?.status!=='approved')throw new AlbumError(409,'CONTRIBUTION_NOT_APPROVED')
 await recoverSubmitted(id,captured,signal)
 const storageKey='xijie.album.reward.account.'+captured.context.accountId+'.'+contribution.id
 // A confirmed receipt or a pending claim already exists. Never send another claim to check it.
 if(contribution.reward)return contribution.reward
 return command<AlbumReward>('/v1/public/shared-albums/'+id+'/reward',{},storageKey,captured.context,signal,validateReward,{...captured.viewer,sessionId:undefined})
}


export type AlbumReviewSnapshot={id:string;text:string;status:AlbumContribution['status'];version:number}
export type AlbumReviewIntent={rejectedCode?:'VERSION_CONFLICT'|'REVIEW_ALREADY_DECIDED'|'ALBUM_COMPLETE'|'ALBUM_CLOSED';key:string;accountId:string;albumId:string;contributionId:string;version:number;body:{decision:'approve'|'reject'};snapshot:AlbumReviewSnapshot}
export const albumReviewKey=(accountId:string,id:string,cid:string)=>'xijie.album.review.'+accountId+'.'+id+'.'+cid
export function pendingAlbumReview(context:ReferralContext,id:string,cid:string):AlbumReviewIntent|undefined{try{const value=JSON.parse(sessionStorage.getItem(albumReviewKey(context.accountId,id,cid))??'null');if(value&&uuid.test(value.key)&&value.accountId===context.accountId&&value.albumId===id&&value.contributionId===cid&&uuid.test(id)&&uuid.test(cid)&&Number.isSafeInteger(value.version)&&value.version>0&&['approve','reject'].includes(value.body?.decision)&&value.snapshot?.id===cid&&value.snapshot.version===value.version&&typeof value.snapshot.text==='string'&&value.snapshot.text.length<=1000&&['pending','approved','rejected','withdrawn'].includes(value.snapshot.status))return value}catch{}}
export function pendingAlbumReviews(context:ReferralContext,id:string){const values:AlbumReviewIntent[]=[],prefix='xijie.album.review.'+context.accountId+'.'+id+'.';try{for(let i=0;i<sessionStorage.length;i++){const key=sessionStorage.key(i);if(!key?.startsWith(prefix))continue;const intent=pendingAlbumReview(context,id,key.slice(prefix.length));if(intent)values.push(intent)}}catch{}return values}
export async function reviewAlbum(context:ReferralContext,id:string,snapshot:AlbumReviewSnapshot,decision:'approve'|'reject',signal?:AbortSignal){
 if(!uuid.test(id)||!uuid.test(snapshot.id)||!Number.isSafeInteger(snapshot.version)||snapshot.version<1||typeof snapshot.text!=='string'||!['approve','reject'].includes(decision))throw new AlbumError(400,'INVALID_ARGUMENT')
 const storageKey=albumReviewKey(context.accountId,id,snapshot.id);let prior:AlbumReviewIntent|undefined;try{prior=pendingAlbumReview(context,id,snapshot.id);if(sessionStorage.getItem(storageKey)!==null&&!prior)throw Error()}catch{throw new AlbumError(503,'RECOVERY_STORAGE_UNAVAILABLE')}
 const intent:AlbumReviewIntent=prior??{key:crypto.randomUUID(),accountId:context.accountId,albumId:id,contributionId:snapshot.id,version:snapshot.version,body:{decision},snapshot};try{sessionStorage.setItem(storageKey,JSON.stringify(intent))}catch{throw new AlbumError(503,'RECOVERY_STORAGE_UNAVAILABLE')}
 let value:Album
 try{value=(await request<Album>('/v1/shared-albums/'+id+'/contributions/'+intent.contributionId+'/review',context,{method:'POST',signal,headers:{'Content-Type':'application/json','Idempotency-Key':intent.key,'If-Match':'"v'+intent.version+'"'},body:JSON.stringify(intent.body)})).data}catch(error){if(error instanceof AlbumError&&(error.status===412&&error.code==='VERSION_CONFLICT'||error.status===409&&['REVIEW_ALREADY_DECIDED','ALBUM_COMPLETE','ALBUM_CLOSED'].includes(error.code))){intent.rejectedCode=error.code as AlbumReviewIntent['rejectedCode'];try{sessionStorage.setItem(storageKey,JSON.stringify(intent))}catch{}}throw error}
 const result=ownerAlbum(value),contribution=value.contributions.find(c=>c.id===intent.contributionId)
 if(value.id!==id||!contribution||contribution.version<=intent.version||contribution.status==='pending')throw new AlbumError(502,'INVALID_RESPONSE')
 try{sessionStorage.removeItem(storageKey)}catch{}return result
}

export function retireRejectedAlbumReview(context:ReferralContext,id:string,cid:string){const pending=pendingAlbumReview(context,id,cid);if(!pending||!pending.rejectedCode||!['VERSION_CONFLICT','REVIEW_ALREADY_DECIDED','ALBUM_COMPLETE','ALBUM_CLOSED'].includes(pending.rejectedCode))throw new AlbumError(409,'REVIEW_RESULT_UNKNOWN');try{sessionStorage.removeItem(albumReviewKey(context.accountId,id,cid))}catch{throw new AlbumError(503,'RECOVERY_STORAGE_UNAVAILABLE')}}
