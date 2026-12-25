import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFile,readdir} from 'node:fs/promises'
import pg from 'pg'
import sharp from 'sharp'
import {MediaStore} from '../dist/store.js'
import {MediaEngine} from '../dist/engine.js'
import {createMediaApp} from '../dist/http.js'
import {MediaDataRights} from '../dist/data-rights.js'
import {hash,missing,createInput} from '../dist/contracts.js'
import {readMediaModerationConfig} from '../dist/moderation.js'

const operator='flow-reviewer',reviewToken='a'.repeat(64),code=value=>error=>error.code===value
async function fixture(t){
 const connectionString=process.env.XIJIE_TEST_DATABASE_URL;assert.ok(connectionString)
 const schema='moderation_flow_'+randomUUID().replaceAll('-',''),admin=new pg.Pool({connectionString}),pool=new pg.Pool({connectionString,options:'-c search_path='+schema,max:8})
 await admin.query('CREATE SCHEMA '+schema)
 t.after(async()=>{await pool.end();await admin.query('DROP SCHEMA '+schema+' CASCADE');await admin.end()})
 for(const name of(await readdir(new URL('../db/',import.meta.url))).filter(n=>n.endsWith('.sql')).sort())await pool.query(await readFile(new URL('../db/'+name,import.meta.url),'utf8'))
 const accountId=randomUUID(),accounts=new Map([[accountId,{accountId,status:'active',accessVersion:1,storyStorage:{allowed:true,authorizationVersion:1,privateFeedAllowed:true},photoStorage:{allowed:true,authorizationVersion:1},personPhotoStorage:{allowed:true,authorizationVersion:1},giftStorage:{allowed:true,authorizationVersion:1},giftPhotoStorage:{allowed:true,authorizationVersion:1},chatPhotoStorage:{allowed:true,authorizationVersion:1},chatImageReplies:{allowed:true,authorizationVersion:1}}]])
 const objects=new Map(),sources=new Set(),personSources=new Set(),giftSources=new Set(),conversationSources=new Set(),personTargets=new Set(),giftTargets=new Map(),conversationTargets=new Map(),calls={model:0}
 const storage={async put(key,bytes){assert(!objects.has(key));objects.set(key,Buffer.from(bytes))},async get(key,max){if(!objects.has(key))throw missing();const bytes=objects.get(key);if(max&&bytes.length>max)throw Error('too large');return Buffer.from(bytes)},async delete(key){objects.delete(key)},async list(prefix){return [...objects.keys()].filter(k=>k.startsWith(prefix))},async head(key){return objects.has(key)}}
 const dependencies={
  async account(id){if(!accounts.has(id))throw missing();return structuredClone(accounts.get(id))},
  async session(cookie,expected){const id=cookie.replace('test=','');if(id!==accountId||expected&&expected!==id)throw missing();return session()},
  async personTarget(a,id){if(a!==accountId||!personTargets.has(id))throw missing()},
  async giftTarget(a,id){if(a!==accountId||!giftTargets.has(id))throw missing();return structuredClone(giftTargets.get(id))},
  async conversationTarget(a,id){if(a!==accountId||!conversationTargets.has(id))throw missing();return structuredClone(conversationTargets.get(id))},
  async validPosts(a,refs){return a===accountId?refs.filter(r=>sources.has(r.postId+':'+r.mediaId+':'+r.version)):[]},
  async validPersonPhotos(a,refs){return a===accountId?refs.filter(r=>personSources.has(r.draftId+':'+r.mediaId+':'+r.version)):[]},
  async validGiftPhotos(a,refs){return a===accountId?refs.filter(r=>giftSources.has(r.deliveryId+':'+r.photoVersion+':'+r.mediaId+':'+r.version)):[]},
  async validConversationPhotos(a,refs){return a===accountId?refs.filter(r=>conversationSources.has(r.conversationId+':'+r.clientMessageId+':'+r.messageVersion+':'+r.mediaId+':'+r.version)):[]},
  async photoReplySource(){calls.model++;throw Error('Manual review must never request AI image input')},
 }
 function session(){return{...structuredClone(accounts.get(accountId)),sessionId:accountId,expiresAt:new Date(Date.now()+60000).toISOString()}}
 const config={contentReviewToken:'3'.repeat(64),webOrigin:'http://127.0.0.1:5184',proofKey:'b'.repeat(64),serviceToken:'c'.repeat(64),socialToken:'d'.repeat(64),peopleToken:'e'.repeat(64),giftsToken:'f'.repeat(64),conversationsToken:'1'.repeat(64),rightsToken:'2'.repeat(64),moderation:readMediaModerationConfig({MEDIA_REVIEW_MODE:'manual',MEDIA_REVIEW_OPERATOR_ID:operator,MEDIA_REVIEW_OPERATOR_TOKEN:reviewToken})}
 const store=new MediaStore(pool,dependencies,storage,config),engine=new MediaEngine(store)
 const bytes=await sharp({create:{width:8,height:5,channels:3,background:'#416b73'}}).withMetadata({orientation:6}).png().toBuffer()
 async function allocate(purpose='post_attachment',activeStore=store,target=randomUUID()){
  const clientMessageId=randomUUID(),base={mimeType:'image/png',byteSize:bytes.length,sha256:hash(bytes)}
  let input
  if(purpose==='person_photo'){personTargets.add(target);input={...base,purpose,draftId:target}}
  else if(purpose==='gift_delivery_photo'){giftTargets.set(target,{accountId,deliveryId:target,status:'arrived',photoVersion:1});input={...base,purpose,deliveryId:target}}
  else if(purpose==='conversation_attachment'){conversationTargets.set(target,{accountId,conversationId:target,personId:randomUUID()});input={...base,purpose,conversationId:target,clientMessageId}}
  else input={...base,clientPostId:target}
  const x=await activeStore.create(accountId,randomUUID(),input)
  await activeStore.upload(accountId,x.media.id,x.upload.id,randomUUID(),'image/png',bytes)
  await activeStore.complete(accountId,x.media.id,x.upload.id,randomUUID())
  return{...x,purpose,target,clientMessageId}
 }
 async function run(activeEngine=engine){const job=await activeEngine.claim();assert(job,'Expected actual media job');await activeEngine.run(job);return job}
 async function bind(x){
  const media=await store.row(accountId,x.media.id)
  if(x.purpose==='post_attachment'){const postId=randomUUID();await store.bind(accountId,postId,x.target,[media.id]);sources.add(postId+':'+media.id+':'+media.version);return()=>store.readUrl(session(),media.id,postId)}
  if(x.purpose==='person_photo'){await store.bindPerson(accountId,x.target,[media.id]);personSources.add(x.target+':'+media.id+':'+media.version);return()=>store.readUrl(session(),media.id,x.target,x.purpose)}
  if(x.purpose==='gift_delivery_photo'){await store.bindGift(accountId,x.target,media.id,2);giftSources.add(x.target+':2:'+media.id+':'+media.version);giftTargets.get(x.target).photoVersion=2;return()=>store.readUrl(session(),media.id,x.target,x.purpose)}
  await store.bindConversation(accountId,x.target,x.clientMessageId,media.id,media.version);conversationSources.add(x.target+':'+x.clientMessageId+':1:'+media.id+':'+media.version);return()=>store.readUrl(session(),media.id,x.clientMessageId,x.purpose,x.target)
 }
 return{pool,store,engine,config,dependencies,storage,objects,accountId,accounts,session,bytes,allocate,run,bind,calls,sources,personSources,giftSources,conversationSources,personTargets,giftTargets,conversationTargets}
}

for(const purpose of ['post_attachment','person_photo','gift_delivery_photo','conversation_attachment'])test(purpose+': actual upload normalization parks privately, approval resumes original bytes, binding/read require review',async t=>{
 const f=await fixture(t),x=await f.allocate(purpose)
 await f.run()
 const waiting=await f.store.get(f.accountId,x.media.id);assert.equal(waiting.status,'verifying');assert.equal(waiting.failureCode,'MEDIA_REVIEW_PENDING')
 const media=await f.store.row(f.accountId,x.media.id),review=await f.store.moderation.current(f.accountId,media.id,media.version)
 assert.equal(review.state,'pending');const canonical=await f.storage.get(review.image.objectKey),metadata=await sharp(canonical).metadata()
 assert.equal(metadata.format,'webp');assert.equal(metadata.exif,undefined);assert.equal(metadata.orientation,undefined);assert.equal(metadata.width,5);assert.equal(metadata.height,8)
 assert.equal(await f.engine.claim(),undefined)
 await assert.rejects(f.bind(x),e=>['MEDIA_NOT_READY','PHOTO_SELECTION_INVALID','MEDIA_REVIEW_PENDING'].includes(e.code))
 await f.store.moderation.decide(review.id,randomUUID(),review.version,{decision:'approve',reasonCode:'reviewed_safe'},operator)
 assert.equal((await f.store.row(f.accountId,media.id)).status,'verifying')
 await f.run()
 const ready=await f.store.get(f.accountId,media.id);assert.equal(ready.status,'ready');assert.equal(ready.failureCode,undefined)
 assert.equal((await f.store.row(f.accountId,media.id)).object_key,review.image.objectKey)
 const read=await f.bind(x),proof=await read(),bytes=await f.store.content(f.session(),media.id,proof.readProof);assert.equal(hash(bytes),review.image.sha256)
 assert.equal(f.calls.model,0)
 const approved=await f.store.moderation.current(f.accountId,media.id,media.version)
 await f.store.moderation.restrict(approved.id,randomUUID(),approved.version,{reasonCode:'privacy_violation'},operator)
 const violation=await f.store.moderation.violation(approved.id)
 assert.equal(violation.reasonCode,'privacy_violation')
 assert.equal(violation.state,'invalidated')
 assert.equal((await f.store.moderation.list('invalidated')).data[0].governanceEligible,true)
 await assert.rejects(f.store.content(f.session(),media.id,proof.readProof))
 await f.run();assert.equal((await f.storage.list('ready/'+f.accountId+'/'+media.id+'/')).length,0)
})

function privateStore(f) {
 const moderation=readMediaModerationConfig({NODE_ENV:'production',MEDIA_REVIEW_MODE:'private',MEDIA_REVIEW_OPERATOR_ID:operator,MEDIA_REVIEW_OPERATOR_TOKEN:reviewToken})
 return new MediaStore(f.pool,f.dependencies,f.storage,{...f.config,moderation})
}

for(const purpose of ['post_attachment','person_photo','gift_delivery_photo','conversation_attachment'])test(purpose+': private upload is normalized once, requires a real source, and survives switching back to manual',async t=>{
 const f=await fixture(t),direct=privateStore(f),x=await f.allocate(purpose,direct)
 // A restart between allocation and verification must not change this choice.
 await f.run()
 const row=await direct.row(f.accountId,x.media.id)
 assert.equal(row.private_direct,true)
 assert.equal(row.status,'ready')
 assert.equal((await f.pool.query('SELECT 1 FROM media_moderation_cases')).rowCount,0)
 const image={objectKey:row.object_key,sha256:row.sha256,byteSize:row.byte_size,width:row.width,height:row.height}
 await assert.rejects(f.store.moderation.ensure(row,image),code('MEDIA_REVIEW_SOURCE_CHANGED'))
 const metadata=await sharp(await f.storage.get(row.object_key)).metadata()
 assert.equal(metadata.format,'webp');assert.equal(metadata.exif,undefined);assert.equal(metadata.width,5);assert.equal(metadata.height,8)
 await assert.rejects(direct.readUrl(f.session(),row.id,purpose==='conversation_attachment'?x.clientMessageId:x.target,purpose,x.target))
 const read=await f.bind(x),proof=await read()
 assert.equal(hash(await direct.content(f.session(),row.id,proof.readProof)),row.sha256)
 await assert.rejects(direct.content({...f.session(),accountId:randomUUID()},row.id,proof.readProof))
 assert.equal(f.calls.model,0)
 const account=f.accounts.get(f.accountId)
 account[{post_attachment:'photoStorage',person_photo:'personPhotoStorage',gift_delivery_photo:'giftPhotoStorage',conversation_attachment:'chatPhotoStorage'}[purpose]].allowed=false
 await assert.rejects(read())
 await assert.rejects(direct.content(f.session(),row.id,proof.readProof))
})

test('a quarantined restored private object cannot mint or redeem a read proof, even in development mode',async t=>{
 const f=await fixture(t),direct=privateStore(f),x=await f.allocate('post_attachment',direct)
 await f.run(new MediaEngine(direct))
 const read=await f.bind(x),proof=await read()
 await f.pool.query('UPDATE media_objects SET private_recovery_blocked=true WHERE id=$1',[x.media.id])
 await assert.rejects(read())
 await assert.rejects(direct.content(f.session(),x.media.id,proof.readProof))
 const local=new MediaStore(f.pool,f.dependencies,f.storage,{...f.config,moderation:readMediaModerationConfig({})})
 await assert.rejects(local.content(f.session(),x.media.id,proof.readProof))
 const result=await new MediaDataRights(direct).export(f.accountId,dataRequest(f),'account_data')
 assert.equal(result.data.media.length,0)
 assert.equal(result.data.mediaStates[0].status,'ready')
 await new MediaEngine(direct).reconcile()
 assert.equal((await f.pool.query('SELECT last_source_checked_at FROM media_objects WHERE id=$1',[x.media.id])).rows[0].last_source_checked_at,null)
 assert.equal((await f.pool.query('SELECT 1 FROM media_moderation_cases')).rowCount,0)
})

test('switching to private cannot free a pending or rejected manual upload, or strand an approval',async t=>{
 const f=await fixture(t),direct=privateStore(f),engine=new MediaEngine(direct)
 const x=await f.allocate(),y=await f.allocate()
 await f.run(engine);await f.run(engine)
 for(const item of [x,y]){
  assert.equal((await direct.get(f.accountId,item.media.id)).failureCode,'MEDIA_REVIEW_PENDING')
  await assert.rejects(f.bind(item))
 }
 await reviewPersonPhoto({...f,store:direct},x)
 await f.run(engine)
 assert.equal((await direct.get(f.accountId,x.media.id)).status,'ready')
 await reviewPersonPhoto({...f,store:direct},y,'reject')
 assert.equal((await direct.get(f.accountId,y.media.id)).status,'rejected')
 await assert.rejects(f.bind(y))
})

async function reviewPersonPhoto(f, photo, decision='approve'){
 const media=await f.store.row(f.accountId,photo.media.id)
 const review=await f.store.moderation.current(f.accountId,media.id,media.version)
 return f.store.moderation.decide(review.id,randomUUID(),review.version,
  {decision,reasonCode:decision==='approve'?'reviewed_safe':'uncertain_content'},operator)
}

test('People HTTP prebind holds a mixed selection privately and grants the exact ordered list only after verification',async t=>{
 const f=await fixture(t),app=await createMediaApp(f.config,f.store)
 await app.listen(0,'127.0.0.1');t.after(()=>app.close())
 const x=await f.allocate('person_photo'),draftId=x.target
 await f.run();await reviewPersonPhoto(f,x);await f.run()
 const y=await f.allocate('person_photo',f.store,draftId),mediaIds=[x.media.id,y.media.id].sort().reverse()
 const url=await app.getUrl()+'/internal/v1/people/drafts/'+draftId+'/media-bindings'
 const call=async(body,token=f.config.peopleToken)=>{
  const response=await fetch(url,{method:'POST',headers:{'X-Xijie-Account-Id':f.accountId,
   Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body)})
  return {status:response.status,...await response.json()}
 }
 const body={mediaIds,allowPending:true}
 assert.equal((await call(body,reviewToken)).status,403)
 assert.equal((await call({...body,allowPending:'true'})).status,422)
 assert.equal((await call({...body,mediaIds:[x.media.id,x.media.id.toUpperCase()]})).status,422)
 assert.equal((await call(body)).error.code,'MEDIA_NOT_READY')
 await f.run()
 assert.equal((await call({mediaIds})).error.code,'MEDIA_NOT_READY')
 // Simulate a sweep that inspected an unbound sibling before the next People check.
 const stale=(await f.pool.query(`UPDATE media_objects SET created_at=clock_timestamp()-interval '20 minutes',
  verified_at=clock_timestamp()-interval '17 minutes',updated_at=clock_timestamp()-interval '16 minutes'
  WHERE id=$1 RETURNING *`,[x.media.id])).rows[0]
 assert.deepEqual(await call(body),{status:200,data:{draftId,pending:true,mediaIds}})
 await f.store.reconcilePerson(stale)
 await f.engine.reconcile()
 assert.equal((await f.store.get(f.accountId,x.media.id)).status,'ready')
 assert.equal((await f.pool.query('SELECT * FROM media_person_grants')).rowCount,0)
 await assert.rejects(f.store.readUrl(f.session(),x.media.id,draftId,'person_photo'),code('NOT_FOUND'))
 await reviewPersonPhoto(f,y)
 assert.equal((await call(body)).error.code,'MEDIA_NOT_READY')
 assert.equal((await f.pool.query('SELECT * FROM media_person_grants')).rowCount,0)
 await f.run()
 const result=await call(body)
 assert.equal(result.status,200);assert.equal(result.data.pending,undefined)
 assert.deepEqual(result.data.media.map(item=>item.id),mediaIds)
 assert.ok(Date.parse(result.data.expiresAt)>Date.now())
 assert.equal((await f.pool.query('SELECT * FROM media_person_grants')).rowCount,2)
 assert.deepEqual((await call({mediaIds})).data.media,result.data.media)
})

test('People prebind rejects wrong targets, stale grants, withdrawn consent and stale review markers without partial grants',async t=>{
 const f=await fixture(t),x=await f.allocate('person_photo')
 await f.run()
 const y=await f.allocate('person_photo',f.store,x.target)
 await f.run()
 const ids=[x.media.id,y.media.id],bind=()=>f.store.bindPerson(f.accountId,x.target,ids,true)
 const other=await f.allocate('person_photo')
 await assert.rejects(f.store.bindPerson(f.accountId,x.target,[x.media.id,other.media.id],true),code('MEDIA_NOT_READY'))
 await assert.rejects(f.store.bindPerson(f.accountId,x.target,[x.media.id,randomUUID()],true),code('NOT_FOUND'))
 const account=f.accounts.get(f.accountId)
 account.personPhotoStorage.authorizationVersion++
 await assert.rejects(bind(),code('AUTHORIZATION_CHANGED'))
 account.personPhotoStorage.authorizationVersion--
 account.personPhotoStorage.allowed=false
 await assert.rejects(bind(),code('PERSON_PHOTO_STORAGE_PERMISSION_REQUIRED'))
 account.personPhotoStorage.allowed=true
 await f.pool.query("UPDATE media_jobs SET failure_code='AUTHORIZATION_CHANGED' WHERE media_id=$1",[y.media.id])
 await assert.rejects(bind(),code('MEDIA_NOT_READY'))
 await f.pool.query("UPDATE media_jobs SET failure_code='MEDIA_REVIEW_PENDING' WHERE media_id=$1",[y.media.id])
 await f.pool.query('UPDATE media_moderation_cases SET recovery_blocked=true WHERE media_id=$1',[y.media.id])
 await assert.rejects(bind(),code('MEDIA_NOT_READY'))
 await reviewPersonPhoto(f,x,'reject')
 await assert.rejects(bind(),{status:409,code:'CONTENT_REJECTED'})
 await assert.rejects(f.store.bindPerson(f.accountId,other.target,[x.media.id],true),code('MEDIA_NOT_READY'))
 await assert.rejects(f.store.bindPerson(f.accountId,x.target,[x.media.id]),code('MEDIA_NOT_READY'))
 assert.equal((await f.pool.query('SELECT * FROM media_person_grants')).rowCount,0)
})

test('People regrant accepts a saved ready source but cannot revive an uncommitted selection',async t=>{
 const f=await fixture(t),x=await f.allocate('person_photo')
 await f.run();await reviewPersonPhoto(f,x);await f.run()
 const saved=await f.store.bindPerson(f.accountId,x.target,[x.media.id])
 const y=await f.allocate('person_photo',f.store,x.target)
 await f.run();await reviewPersonPhoto(f,y);await f.run()
 f.accounts.get(f.accountId).personPhotoStorage.authorizationVersion++
 const bind=ids=>f.store.bindPerson(f.accountId,x.target,ids,true)
 await assert.rejects(bind([x.media.id]),code('AUTHORIZATION_CHANGED'))
 f.personSources.add(x.target+':'+x.media.id+':'+saved.media[0].version)
 assert.deepEqual((await bind([x.media.id])).media,saved.media)
 const z=await f.allocate('person_photo',f.store,x.target)
 await f.run()
 assert.equal((await bind([x.media.id,z.media.id])).pending,true)
 await assert.rejects(bind([x.media.id,z.media.id,y.media.id]),code('AUTHORIZATION_CHANGED'))
 assert.equal((await f.pool.query('SELECT * FROM media_person_grants')).rowCount,1)
})

test('People prebind checks removed grants, ownership and target changes before responding',async t=>{
 const f=await fixture(t),x=await f.allocate('person_photo')
 await f.run();await reviewPersonPhoto(f,x);await f.run()
 const y=await f.allocate('person_photo',f.store,x.target)
 await f.run()
 const ids=[y.media.id,x.media.id],bind=()=>f.store.bindPerson(f.accountId,x.target,ids,true)
 await f.store.bindPerson(f.accountId,x.target,[x.media.id])
 const grant=async()=> (await f.pool.query('SELECT * FROM media_person_grants')).rows
 const previous=await grant()
 assert.deepEqual(await bind(),{draftId:x.target,pending:true,mediaIds:ids})
 assert.deepEqual(await grant(),previous)
 await f.pool.query("UPDATE media_person_grants SET state='revoked',revoked_at=clock_timestamp() WHERE media_id=$1",[x.media.id])
 await assert.rejects(bind(),code('MEDIA_BINDING_CONFLICT'))
 const target=f.dependencies.personTarget
 let calls=0
 f.dependencies.personTarget=async(...args)=>{if(++calls===2)f.personTargets.delete(x.target);return target(...args)}
 await assert.rejects(f.store.bindPerson(f.accountId,x.target,[y.media.id],true),code('NOT_FOUND'))
 assert.equal((await grant()).length,1)
})

test('HTTP reviewer routes separate credentials, hide object keys, bind CAS/idempotency and serve only exact private WebP evidence',async t=>{
 const f=await fixture(t),app=await createMediaApp(f.config,f.store);await app.listen(0,'127.0.0.1');t.after(()=>app.close());const base=await app.getUrl()
 const userHeaders={Cookie:'test='+f.accountId,Origin:f.config.webOrigin,'X-Xijie-Expected-Session':f.accountId,'Idempotency-Key':randomUUID(),'Content-Type':'application/json'}
 let response=await fetch(base+'/v1/media',{method:'POST',headers:userHeaders,body:JSON.stringify({mimeType:'image/png',byteSize:f.bytes.length,sha256:hash(f.bytes),purpose:'post_attachment',target:{kind:'post_intent',id:randomUUID()}})})
 assert.equal(response.status,201);const uploaded=(await response.json()).data
 response=await fetch(base+'/v1/media/'+uploaded.media.id+'/uploads/'+uploaded.upload.id,{method:'PUT',headers:{...userHeaders,'Idempotency-Key':randomUUID(),'Content-Type':'image/png'},body:f.bytes});assert.equal(response.status,200)
 response=await fetch(base+'/v1/media/'+uploaded.media.id+'/complete',{method:'POST',headers:{...userHeaders,'Idempotency-Key':randomUUID()},body:JSON.stringify({uploadSlotId:uploaded.upload.id})});assert.equal(response.status,202)
 await f.run()
 const route=base+'/internal/v1/media-reviews'
 for(const headers of [{},{Authorization:'Bearer '+f.config.socialToken},userHeaders]){response=await fetch(route,{headers});assert.equal(response.status,403)}
 const headers={Authorization:'Bearer '+reviewToken,'Content-Type':'application/json'}
 response=await fetch(route,{headers});assert.equal(response.status,200);let listing=await response.json();assert.equal(listing.data.length,1)
 assert.equal(JSON.stringify(listing).includes('objectKey'),false);assert.equal(JSON.stringify(listing).includes('ready/'),false)
 const review=listing.data[0]
 const provenance=route+'/'+review.id+'/violation', auth={headers:{Authorization:'Bearer '+f.config.contentReviewToken}}
 assert.equal((await fetch(provenance,{headers})).status,403)
 assert.equal((await fetch(provenance,auth)).status,404)
 assert.equal(review.governanceEligible,false)
 response=await fetch(route+'/'+review.id+'/content',{headers});assert.equal(response.status,200);assert.equal(response.headers.get('Content-Type'),'image/webp');assert.equal(response.headers.get('X-Content-SHA256'),hash(Buffer.from(await response.arrayBuffer())))
 response=await fetch(route+'/'+review.id+'/decisions',{method:'POST',headers:{...headers,'Idempotency-Key':randomUUID()},body:JSON.stringify({decision:'reject',reasonCode:'confirmed_violation'})});assert.equal(response.status,428)
 const command=randomUUID(),decision={method:'POST',headers:{...headers,'Idempotency-Key':command,'If-Match':'"v'+review.version+'"'},body:JSON.stringify({decision:'reject',reasonCode:'confirmed_violation'})}
 response=await fetch(route+'/'+review.id+'/decisions',decision);assert.equal(response.status,200);assert.equal((await response.json()).data.state,'rejected')
 response=await fetch(route+'/'+review.id+'/decisions',decision);assert.equal(response.status,200)
 response=await fetch(provenance,auth)
 assert.equal(response.status,200)
 assert.deepEqual((await response.json()).data,{id:review.id,version:2,mediaId:uploaded.media.id,accountId:f.accountId,state:'rejected',reasonCode:'confirmed_violation'})
 response=await fetch(base+'/v1/media/'+uploaded.media.id,{headers:userHeaders});assert.equal(response.status,200);assert.equal((await response.json()).data.failureCode,'CONTENT_REJECTED')
 await f.run();assert.equal((await f.storage.list('ready/'+f.accountId+'/')).length,0);assert.equal((await f.storage.list('staging/'+f.accountId+'/')).length,0)
 assert.equal(f.calls.model,0)
 assert.throws(()=>createInput({mimeType:'video/mp4',byteSize:1,sha256:hash('video'),purpose:'post_attachment',target:{kind:'post_intent',id:randomUUID()}}))
})

test('private mode reconciles orphaned legacy photos only when the source confirms removal',async t=>{
 const f=await fixture(t),direct=privateStore(f),engine=new MediaEngine(direct)
 const legacy=new MediaStore(f.pool,f.dependencies,f.storage,{...f.config,moderation:readMediaModerationConfig({})})
 const x=await f.allocate('post_attachment',legacy),post=randomUUID(),id=x.media.id
 await f.run(new MediaEngine(legacy))
 await legacy.bind(f.accountId,post,x.target,[id])
 await f.pool.query('UPDATE media_use_grants SET confirmed_at=clock_timestamp() WHERE media_id=$1',[id])
 f.dependencies.validPosts=async()=>{throw Error('Temporary outage')}
 await engine.reconcile()
 assert.equal((await direct.row(f.accountId,id)).status,'ready')
 f.dependencies.validPosts=async()=>[]
 await assert.rejects(direct.get(f.accountId,id),code('MEDIA_REVIEW_SOURCE_CHANGED'))
 await engine.reconcile()
 assert.equal((await direct.row(f.accountId,id)).status,'revoked')
 assert.equal((await f.pool.query('SELECT 1 FROM media_moderation_cases')).rowCount,0)
})

test('legacy ready regrant can be manually reviewed without reviving unfinished uploads; source removal blocks reviewer IO',async t=>{
 const f=await fixture(t),legacyStore=new MediaStore(f.pool,f.dependencies,f.storage,{...f.config,moderation:{...f.config.moderation,mode:'disabled'}}),legacyEngine=new MediaEngine(legacyStore)
 const x=await f.allocate('post_attachment',legacyStore);await f.run(legacyEngine)
 assert.equal((await legacyStore.get(f.accountId,x.media.id)).status,'ready')
 const account=f.accounts.get(f.accountId);account.photoStorage={allowed:false,authorizationVersion:2}
 await assert.rejects(f.store.get(f.accountId,x.media.id),code('PHOTO_STORAGE_PERMISSION_REQUIRED'))
 account.photoStorage={allowed:true,authorizationVersion:3}
 const pending=await f.store.get(f.accountId,x.media.id);assert.equal(pending.status,'verifying');assert.equal(pending.failureCode,'MEDIA_REVIEW_PENDING')
 const media=await f.store.row(f.accountId,x.media.id),review=await f.store.moderation.current(f.accountId,media.id,media.version)
 assert.equal(review.sourceStatus,'ready')
 await f.store.moderation.evidence(review.id,operator)
 await f.store.moderation.decide(review.id,randomUUID(),review.version,{decision:'approve',reasonCode:'reviewed_saved_image'},operator)
 const proof=await(await f.bind(x))();assert((await f.store.content(f.session(),media.id,proof.readProof)).length>0)
 f.sources.clear()
 await assert.rejects(f.store.moderation.evidence(review.id,operator),code('MEDIA_REVIEW_SOURCE_CHANGED'))
 const y=await f.allocate();await f.run();const original=await f.store.row(f.accountId,y.media.id),yc=await f.store.moderation.current(f.accountId,original.id,original.version)
 account.photoStorage={allowed:true,authorizationVersion:4}
 await assert.rejects(f.store.moderation.decide(yc.id,randomUUID(),yc.version,{decision:'approve',reasonCode:'safe'},operator),code('AUTHORIZATION_CHANGED'))
})

test('automatic invalidation and inconclusive decisions cannot justify account sanctions',async t=>{
 for(const reason of [null,'uncertain_content']){
  const f=await fixture(t)
  const x=await f.allocate('post_attachment');await f.run()
  const r=await f.store.row(f.accountId,x.media.id)
  const review=await f.store.moderation.current(f.accountId,r.id,r.version)
  if(reason)await f.store.moderation.decide(review.id,randomUUID(),review.version,{decision:'reject',reasonCode:reason},operator)
  else await f.store.remove(f.accountId,r.id,randomUUID(),r.version)
  const list=await f.store.moderation.list(reason?'rejected':'invalidated')
  assert.equal(list.data.find(item=>item.id===review.id)?.governanceEligible,false)
  await assert.rejects(f.store.moderation.violation(review.id),code('NOT_FOUND'))
 }
})

test('target withdrawal during reviewer evidence IO prevents returning private bytes',async t=>{
 const f=await fixture(t),x=await f.allocate('person_photo');await f.run();const media=await f.store.row(f.accountId,x.media.id),review=await f.store.moderation.current(f.accountId,media.id,media.version)
 const get=f.storage.get.bind(f.storage)
 f.storage.get=async(...args)=>{const bytes=await get(...args);f.personTargets.delete(x.target);return bytes}
 await assert.rejects(f.store.moderation.evidence(review.id,operator),code('NOT_FOUND'))
})

function dataRequest(f,kind='export'){
 const id=randomUUID()
 f.dependencies.dataRequest=async requested=>{
  if(requested!==id)throw missing()
  return{accountId:f.accountId,requestId:id,kind,scope:'account_data',accountStatus:kind==='export'?'active':'deletion_pending',accountAccessVersion:1}
 }
 return id
}

test('data export includes pending media state and review facts without inventing a ready image or leaking storage keys',async t=>{
 const f=await fixture(t),x=await f.allocate();await f.run()
 const row=await f.store.row(f.accountId,x.media.id),review=await f.store.moderation.current(f.accountId,row.id,row.version)
 // Data rights remain available after normal photo storage permission withdrawal.
 f.accounts.get(f.accountId).photoStorage={allowed:false,authorizationVersion:2}
 const result=await new MediaDataRights(f.store).export(f.accountId,dataRequest(f),'account_data')
 assert.equal(result.data.media.length,0);assert.equal(result.data.bindings.length,0)
 assert.equal(result.data.mediaStates.length,1);assert.equal(result.data.mediaStates[0].id,row.id)
 assert.equal(result.data.mediaStates[0].status,'verifying');assert.equal(result.data.mediaStates[0].failureCode,'MEDIA_REVIEW_PENDING')
 assert.equal(result.data.mediaReviews.length,1);assert.equal(result.data.mediaReviews[0].id,review.id)
 assert.equal(result.data.mediaReviews[0].state,'pending');assert.equal(result.data.mediaReviews[0].sha256,review.image.sha256)
 const serialized=JSON.stringify(result)
 assert.equal(serialized.includes('objectKey'),false);assert.equal(serialized.includes('ready/'),false);assert.equal(serialized.includes('staging/'),false)
 assert.equal(serialized.includes('bytesBase64'),false)
})

test('a worker can claim an approved photo immediately and a repeated decision cannot restart it',async t=>{
 const f=await fixture(t),upload=await f.allocate('conversation_attachment')
 const parked=await f.run()
 const media=await f.store.row(f.accountId,upload.media.id)
 const review=await f.store.moderation.current(f.accountId,media.id,media.version)
 const command=randomUUID()
 const approve=()=>f.store.moderation.decide(review.id,command,review.version,{decision:'approve',reasonCode:'safe'},operator)
 await approve()
 // The first poll after commit must work without a timer or a polling loop.
 const resumed=await f.engine.claim()
 assert.equal(resumed?.id,parked.id)
 assert.notEqual(resumed.attempt_id,parked.attempt_id)
 await approve()
 assert.equal(await f.engine.claim(),undefined)
 await f.engine.run(resumed)
 assert.equal((await f.store.get(f.accountId,media.id)).status,'ready')
})

test('account erasure removes pending and approved reviews, commands, evidence audits and all bytes; late approval stays denied',async t=>{
 const f=await fixture(t),pending=await f.allocate();await f.run()
 const pendingRow=await f.store.row(f.accountId,pending.media.id),pendingReview=await f.store.moderation.current(f.accountId,pendingRow.id,pendingRow.version)
 await f.store.moderation.evidence(pendingReview.id,operator)
 const approved=await f.allocate();await f.run()
 const approvedRow=await f.store.row(f.accountId,approved.media.id),approvedReview=await f.store.moderation.current(f.accountId,approvedRow.id,approvedRow.version)
 await f.store.moderation.evidence(approvedReview.id,operator)
 await f.store.moderation.decide(approvedReview.id,randomUUID(),approvedReview.version,{decision:'approve',reasonCode:'safe'},operator);await f.run()
 assert.equal((await f.store.row(f.accountId,approvedRow.id)).status,'ready')
 for(const table of ['media_moderation_cases','media_moderation_commands','media_moderation_audit'])assert((await f.pool.query('SELECT count(*)::int AS n FROM '+table+' WHERE account_id=$1',[f.accountId])).rows[0].n>0)
 assert((await f.storage.list('ready/'+f.accountId+'/')).length>0);assert((await f.storage.list('staging/'+f.accountId+'/')).length>0)
 const rights=new MediaDataRights(f.store),request=dataRequest(f,'delete_account'),receipt=await rights.erase(f.accountId,request)
 assert.equal(receipt.alreadyErased,false)
 for(const table of ['media_moderation_cases','media_moderation_commands','media_moderation_audit','media_objects','media_jobs','media_upload_slots','media_commands'])assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM '+table+' WHERE account_id=$1',[f.accountId])).rows[0].n,0)
 assert.equal((await f.storage.list('ready/'+f.accountId+'/')).length,0);assert.equal((await f.storage.list('staging/'+f.accountId+'/')).length,0)
 await assert.rejects(f.store.moderation.decide(pendingReview.id,randomUUID(),pendingReview.version,{decision:'approve',reasonCode:'safe'},operator),code('NOT_FOUND'))
 await assert.rejects(f.store.moderation.ensure(pendingRow,pendingReview.image),code('NOT_FOUND'))
 assert.equal((await rights.erase(f.accountId,request)).alreadyErased,true)
})

test('reconciliation rejects a parked review after permission withdrawal and actually purges its original and normalized bytes',async t=>{
 const f=await fixture(t),x=await f.allocate();await f.run()
 const row=await f.store.row(f.accountId,x.media.id),review=await f.store.moderation.current(f.accountId,row.id,row.version)
 f.accounts.get(f.accountId).photoStorage={allowed:false,authorizationVersion:2}
 await f.engine.reconcile()
 const rejected=await f.store.row(f.accountId,row.id);assert.equal(rejected.status,'rejected');assert.equal(rejected.failure_code,'PHOTO_STORAGE_PERMISSION_REQUIRED')
 assert.equal((await f.pool.query('SELECT state FROM media_moderation_cases WHERE id=$1',[review.id])).rows[0].state,'invalidated')
 await f.run();assert.equal((await f.storage.list('ready/'+f.accountId+'/')).length,0);assert.equal((await f.storage.list('staging/'+f.accountId+'/')).length,0)
 assert.equal(await f.engine.claim(),undefined)
})

test('approval racing before the worker parks cannot strand the original image or create another normalization attempt',async t=>{
 const f=await fixture(t),x=await f.allocate(),ensure=f.store.moderation.ensure.bind(f.store.moderation)
 let reviewed
 f.store.moderation.ensure=async(...args)=>{
  const pending=await ensure(...args)
  reviewed=await f.store.moderation.decide(pending.id,randomUUID(),pending.version,{decision:'approve',reasonCode:'safe'},operator)
  return pending // Deliberately return the worker's stale pending snapshot.
 }
 await f.run()
 const ready=await f.store.get(f.accountId,x.media.id);assert.equal(ready.status,'ready');assert.equal(ready.failureCode,undefined)
 assert.equal((await f.store.row(f.accountId,x.media.id)).object_key,reviewed.image.objectKey)
 const job=(await f.pool.query("SELECT state,attempt_count FROM media_jobs WHERE account_id=$1 AND media_id=$2 AND kind='verify'",[f.accountId,x.media.id])).rows[0]
 assert.equal(job.state,'succeeded');assert.equal(job.attempt_count,1)
 assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM media_moderation_cases WHERE account_id=$1',[f.accountId])).rows[0].n,1)
 assert.equal(await f.engine.claim(),undefined)
})
