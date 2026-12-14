import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFile,readdir} from 'node:fs/promises'
import pg from 'pg'
import {MediaStore} from '../dist/store.js'
import {hash} from '../dist/contracts.js'
import {MediaModerationStore,readMediaModerationConfig,authorizeMediaReview,mediaReviewDecision,mediaReviewRestriction} from '../dist/moderation.js'

const token='a'.repeat(64), operator='isolated-reviewer'
const config=readMediaModerationConfig({MEDIA_REVIEW_MODE:'manual',MEDIA_REVIEW_OPERATOR_TOKEN:token,MEDIA_REVIEW_OPERATOR_ID:operator})
const error=code=>e=>e.code===code

test('production defaults to private delivery but keeps the old queue and independent review credentials',()=>{
 assert.equal(readMediaModerationConfig({}).mode,'disabled')
 assert.throws(()=>readMediaModerationConfig({NODE_ENV:'production'}),/independent operator credential/)
 const production=readMediaModerationConfig({NODE_ENV:'production',MEDIA_REVIEW_OPERATOR_TOKEN:token})
 assert.equal(production.mode,'private')
 assert.equal(authorizeMediaReview(production,'Bearer '+token),production.operatorId)
 const review=new MediaModerationStore({},production)
 assert.equal(review.directAtCreation('public_post'),false)
 assert.equal(review.requiresReview({purpose:'public_post',private_direct:true}),true)
 assert.equal(review.requiresReview({purpose:'post_attachment'}),true)
 assert.equal(new MediaModerationStore({},config).directAtCreation('post_attachment'),false)
 for(const mode of ['disabled','allow','automatic','provider'])assert.throws(()=>readMediaModerationConfig({NODE_ENV:'production',MEDIA_REVIEW_MODE:mode,MEDIA_REVIEW_OPERATOR_TOKEN:token}))
 for(const role of ['XIJIE_MEDIA_SERVICE_TOKEN','XIJIE_DATA_RIGHTS_SERVICE_TOKEN','MEDIA_READ_PROOF_KEY'])assert.throws(()=>readMediaModerationConfig({MEDIA_REVIEW_MODE:'manual',MEDIA_REVIEW_OPERATOR_TOKEN:token,[role]:token.toUpperCase()}),/independent/)
 assert.equal(authorizeMediaReview(config,'Bearer '+token),operator)
 assert.throws(()=>authorizeMediaReview(config,'Bearer '+'b'.repeat(64)),error('FORBIDDEN'))
 assert.throws(()=>authorizeMediaReview(config,undefined),error('FORBIDDEN'))
 assert.throws(()=>mediaReviewDecision({decision:'approve',reasonCode:'safe',operator:'self'}))
 assert.throws(()=>mediaReviewRestriction({reasonCode:'free form private information'}))
})

async function fixture(t){
 const connectionString=process.env.XIJIE_TEST_DATABASE_URL
 assert.ok(connectionString,'Set XIJIE_TEST_DATABASE_URL to the dedicated disposable test database')
 const schema='moderation_test_'+randomUUID().replaceAll('-',''),admin=new pg.Pool({connectionString}),pool=new pg.Pool({connectionString,options:'-c search_path='+schema,max:6})
 await admin.query('CREATE SCHEMA '+schema)
 t.after(async()=>{await pool.end();await admin.query('DROP SCHEMA '+schema+' CASCADE');await admin.end()})
 for(const name of(await readdir(new URL('../db/',import.meta.url))).filter(n=>n.endsWith('.sql')).sort())await pool.query(await readFile(new URL('../db/'+name,import.meta.url),'utf8'))
 const accounts=new Map(),objects=new Map(),dependencies={async account(id){const account=accounts.get(id);if(!account)throw Error('missing test account');return structuredClone(account)}}
 const storage={async get(key){if(!objects.has(key))throw Error('missing test object');return Buffer.from(objects.get(key))},async put(key,bytes){objects.set(key,Buffer.from(bytes))},async delete(key){objects.delete(key)},async list(prefix){return [...objects.keys()].filter(key=>key.startsWith(prefix))},async head(key){return objects.has(key)}}
 const store=new MediaStore(pool,dependencies,storage,{proofKey:'c'.repeat(64),moderation:config}),review=new MediaModerationStore(store,config)
 async function create(status='verifying'){
  const accountId=randomUUID(),id=randomUUID(),key='ready/'+accountId+'/'+id+'/'+randomUUID(),bytes=Buffer.from('private normalized test image '+randomUUID()),sha=hash(bytes)
  accounts.set(accountId,{accountId,status:'active',accessVersion:1,storyStorage:{allowed:true,authorizationVersion:1,privateFeedAllowed:true},photoStorage:{allowed:true,authorizationVersion:1}})
  await pool.query('INSERT INTO media_account_write_gates(account_id) VALUES($1)',[accountId])
  const media=(await pool.query(`INSERT INTO media_objects(id,account_id,client_post_id,purpose,status,declared_mime,declared_bytes,input_sha256,version,account_access_version,storage_authorization_version,photo_authorization_version,mime_type,byte_size,sha256,width,height,object_key,verified_at)
   VALUES($1,$2,$3,'post_attachment',$4,'image/png',1,$5,3,1,1,1,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,[id,accountId,randomUUID(),status,hash('source'),status==='ready'?'image/webp':null,status==='ready'?bytes.length:null,status==='ready'?sha:null,status==='ready'?32:null,status==='ready'?24:null,status==='ready'?key:null,status==='ready'?new Date():null])).rows[0]
  objects.set(key,bytes)
  const image={objectKey:key,sha256:sha,byteSize:bytes.length,width:32,height:24}
  return {accountId,id,media,image,bytes,key}
 }
 const row=async m=>(await pool.query('SELECT * FROM media_objects WHERE id=$1',[m.id])).rows[0]
 const approved=async m=>store.tx(m.accountId,async db=>{await db.query('SELECT id FROM media_objects WHERE id=$1 FOR UPDATE',[m.id]);return review.approved(db,m.accountId,m.id,m.media.version,m.image.sha256,m.key)})
 const publish=async m=>store.tx(m.accountId,async db=>{
  await db.query('SELECT id FROM media_objects WHERE id=$1 FOR UPDATE',[m.id]);assert.equal(await review.approved(db,m.accountId,m.id,m.media.version,m.image.sha256,m.key),true)
  return(await db.query(`UPDATE media_objects SET status='ready',version=version+1,mime_type='image/webp',byte_size=$2,sha256=$3,width=32,height=24,object_key=$4,verified_at=clock_timestamp() WHERE id=$1 RETURNING *`,[m.id,m.image.byteSize,m.image.sha256,m.key])).rows[0]
 })
 return {pool,store,review,accounts,objects,create,row,approved,publish}
}

test('pending review pages use creation time, stable ties, and survive decisions on the cursor', async t => {
 const f = await fixture(t)
 const submit = async () => {
  const media = await f.create()
  return f.review.ensure(media.media, media.image)
 }
 // Keep the immutable timestamps for three existing cases identical.
 await f.pool.query("ALTER TABLE media_moderation_cases ALTER COLUMN created_at SET DEFAULT '2026-01-02T00:00:00.001Z'")
 const tied = [await submit(), await submit(), await submit()].sort((a,b) => a.id.localeCompare(b.id))
 await f.pool.query("ALTER TABLE media_moderation_cases ALTER COLUMN created_at SET DEFAULT '2026-01-01T00:00:00.001Z'")
 const oldest = await submit()
 const ids = page => page.data.map(row => row.id)
 const first = await f.review.list('pending', 2)
 assert.deepEqual(ids(first), [oldest.id, tied[0].id])
 assert.equal(first.meta.nextCursor, tied[0].id)
 const approve = row => f.review.decide(row.id, randomUUID(), 1, {decision:'approve',reasonCode:'reviewed_safe'}, operator)
 await approve(tied[0])
 await f.pool.query("ALTER TABLE media_moderation_cases ALTER COLUMN created_at SET DEFAULT '2026-01-02T00:00:00.002Z'")
 const latest = await submit()
 const second = await f.review.list('pending', 2, first.meta.nextCursor)
 assert.deepEqual(ids(second), [tied[1].id, tied[2].id])
 const last = await f.review.list('pending', 2, second.meta.nextCursor)
 assert.deepEqual(ids(last), [latest.id])
 assert.equal(last.meta.nextCursor, null)
 assert.deepEqual(ids(await f.review.list('pending', 2, latest.id)), [])
 // An erased anchor can no longer be positioned. The API must require refresh
 // rather than filtering by random UUID or silently claiming the queue is empty.
 await f.pool.query('DELETE FROM media_objects WHERE id=$1', [tied[2].mediaId])
 await assert.rejects(f.review.list('pending', 2, second.meta.nextCursor), {status:409,code:'CURSOR_EXPIRED'})
 assert.deepEqual(ids(await f.review.list()), [oldest.id, tied[1].id, latest.id])
 for(const row of [oldest, tied[1], latest]) await approve(row)
 const approved = [oldest.id, tied[0].id, tied[1].id, latest.id].sort()
 const history = await f.review.list('approved', 2)
 assert.deepEqual(ids(history), approved.slice(0,2))
 assert.equal(history.meta.nextCursor, approved[1])
 assert.deepEqual(ids(await f.review.list('approved', 2, history.meta.nextCursor)), approved.slice(2))
})

test('normalized source review is private, concurrent/idempotent, policy-bound and verifies actual evidence bytes',async t=>{
 const f=await fixture(t),m=await f.create()
 const alternateImage={...m.image,objectKey:'ready/'+m.accountId+'/'+m.id+'/'+randomUUID()}
 f.objects.set(alternateImage.objectKey,m.bytes)
 const [a,b]=await Promise.all([f.review.ensure(m.media,m.image),f.review.ensure(m.media,alternateImage)])
 assert.equal(a.id,b.id);assert.equal(a.image.objectKey,b.image.objectKey)
 assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM media_moderation_cases')).rows[0].n,1)
 assert.equal(await f.approved(m),false)
 await assert.rejects(f.review.assertReadable(m.media),error('MEDIA_REVIEW_PENDING'))
 await assert.rejects(f.review.ensure(m.media,{...m.image,sha256:hash('different bytes')}),error('MEDIA_REVIEW_SOURCE_CHANGED'))
 const ev=await f.review.evidence(a.id,operator);assert.deepEqual(ev.bytes,m.bytes)
 assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM media_moderation_audit WHERE action='evidence_read'")).rows[0].n,1)
 f.objects.set(a.image.objectKey,Buffer.from('tampered'))
 await assert.rejects(f.review.evidence(a.id,operator),error('MEDIA_REVIEW_EVIDENCE_UNAVAILABLE'))
 await assert.rejects(f.review.evidence(a.id,'untrusted'),error('FORBIDDEN'))
 const another=new MediaModerationStore(f.store,{...config,policyVersion:'manual-images-v2'})
 assert.equal(await another.current(m.accountId,m.id,m.media.version),undefined)
})

test('approval only resumes parked verification; same decision replays once and ready keeps exact version/hash approval',async t=>{
 const f=await fixture(t),m=await f.create(),c=await f.review.ensure(m.media,m.image),command=randomUUID()
 await f.pool.query(`INSERT INTO media_jobs(id,account_id,media_id,kind,media_version,state,attempt_count,failure_code,finished_at) VALUES($1,$2,$3,'verify',3,'blocked',1,'MEDIA_REVIEW_PENDING',clock_timestamp())`,[randomUUID(),m.accountId,m.id])
 await assert.rejects(f.review.decide(c.id,randomUUID(),c.version+1,{decision:'approve',reasonCode:'reviewed_safe'},operator),error('VERSION_CONFLICT'))
 const result=await f.review.decide(c.id,command,c.version,{decision:'approve',reasonCode:'reviewed_safe'},operator)
 assert.equal(result.state,'approved');assert.equal((await f.row(m)).status,'verifying')
 const job=(await f.pool.query('SELECT * FROM media_jobs WHERE media_id=$1',[m.id])).rows[0]
 assert.equal(job.state,'queued');assert.equal(job.attempt_count,1)
 const replay=await f.review.decide(c.id,command,c.version,{decision:'approve',reasonCode:'reviewed_safe'},operator)
 assert.equal(replay.version,result.version)
 await assert.rejects(f.review.decide(c.id,command,c.version,{decision:'reject',reasonCode:'harmful'},operator),error('IDEMPOTENCY_CONFLICT'))
 assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM media_moderation_audit WHERE action='approved'")).rows[0].n,1)
 assert.equal(await f.approved(m),true)
 const ready=await f.publish(m);await f.review.assertReadable(ready)
 assert.equal((await f.review.current(m.accountId,m.id,m.media.version)).state,'approved')
 const changedPolicy=new MediaModerationStore(f.store,{...config,policyVersion:'manual-images-v2'})
 await assert.rejects(changedPolicy.assertReadable(ready),error('MEDIA_REVIEW_PENDING'))
 await assert.rejects(f.review.assertReadable({...ready,width:999}),error('MEDIA_REVIEW_PENDING'))
})

test('concurrent decisions serialize; rejection blocks media and schedules purge without a ready transition',async t=>{
 const f=await fixture(t),m=await f.create(),c=await f.review.ensure(m.media,m.image)
 const outcomes=await Promise.allSettled(['approve','reject'].map(decision=>f.review.decide(c.id,randomUUID(),c.version,{decision,reasonCode:'reviewed'},operator)))
 assert.equal(outcomes.filter(o=>o.status==='fulfilled').length,1)
 assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM media_moderation_commands')).rows[0].n,1)
 const n=await f.create(),nc=await f.review.ensure(n.media,n.image),command=randomUUID()
 const rejected=await f.review.decide(nc.id,command,nc.version,{decision:'reject',reasonCode:'harmful'},operator)
 assert.equal(rejected.state,'rejected');assert.equal((await f.row(n)).failure_code,'CONTENT_REJECTED')
 assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM media_jobs WHERE media_id=$1 AND kind='purge'",[n.id])).rows[0].n,1)
 await assert.rejects(f.review.assertReadable(await f.row(n)),error('CONTENT_REJECTED'))
 assert.equal((await f.review.decide(nc.id,command,nc.version,{decision:'reject',reasonCode:'harmful'},operator)).state,'rejected')
})

test('legacy ready images are gated until exact review; restriction preserves approval facts and invalidates old reads',async t=>{
 const f=await fixture(t),m=await f.create('ready')
 await assert.rejects(f.review.assertReadable(m.media),error('MEDIA_REVIEW_PENDING'))
 const c=await f.review.ensure(m.media,m.image)
 assert.equal(c.sourceStatus,'ready')
 const approved=await f.review.decide(c.id,randomUUID(),c.version,{decision:'approve',reasonCode:'reviewed_safe'},operator)
 await f.review.assertReadable(m.media)
 const command=randomUUID(),restricted=await f.review.restrict(c.id,command,approved.version,{reasonCode:'later_abuse_report'},operator)
 assert.equal(restricted.state,'invalidated');assert.equal(restricted.reasonCode,'reviewed_safe');assert.equal(restricted.reviewerId,operator)
 const media=await f.row(m);assert.equal(media.status,'rejected');assert.equal(media.authorization_version,m.media.authorization_version+1)
 await assert.rejects(f.review.assertReadable(media),error('CONTENT_REJECTED'))
 await assert.rejects(f.review.assertReadable(m.media),error('MEDIA_REVIEW_PENDING'))
 assert.equal((await f.review.restrict(c.id,command,approved.version,{reasonCode:'later_abuse_report'},operator)).state,'invalidated')
 assert.equal((await f.pool.query("SELECT reason_code FROM media_moderation_audit WHERE action='restricted'")).rows[0].reason_code,'later_abuse_report')
 assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM media_jobs WHERE media_id=$1 AND kind='purge'",[m.id])).rows[0].n,1)
})

test('source revocation, permission withdrawal, deletion and restore isolation cannot publish or revive a review',async t=>{
 const f=await fixture(t),m=await f.create(),c=await f.review.ensure(m.media,m.image)
 f.accounts.get(m.accountId).photoStorage.allowed=false
 await assert.rejects(f.review.decide(c.id,randomUUID(),c.version,{decision:'approve',reasonCode:'reviewed_safe'},operator),error('PHOTO_STORAGE_PERMISSION_REQUIRED'))
 f.accounts.get(m.accountId).photoStorage.allowed=true
 await f.pool.query("UPDATE media_objects SET status='revoked',revoked_at=clock_timestamp(),version=version+1 WHERE id=$1",[m.id])
 assert.equal((await f.pool.query('SELECT state FROM media_moderation_cases WHERE id=$1',[c.id])).rows[0].state,'invalidated')
 await assert.rejects(f.review.decide(c.id,randomUUID(),c.version,{decision:'approve',reasonCode:'reviewed_safe'},operator),error('MEDIA_REVIEW_SOURCE_CHANGED'))
 const n=await f.create(),nc=await f.review.ensure(n.media,n.image)
 await f.pool.query('UPDATE media_moderation_cases SET recovery_blocked=true WHERE id=$1',[nc.id])
 await assert.rejects(f.review.decide(nc.id,randomUUID(),nc.version,{decision:'approve',reasonCode:'reviewed_safe'},operator),error('MEDIA_REVIEW_SOURCE_CHANGED'))
 await assert.rejects(f.pool.query('UPDATE media_moderation_cases SET recovery_blocked=false WHERE id=$1',[nc.id]),e=>e.code==='42501')
 await f.pool.query('UPDATE media_account_write_gates SET erased_at=clock_timestamp(),request_id=$2 WHERE account_id=$1',[n.accountId,randomUUID()])
 // Erasure and isolated restore may invalidate/fence a case, but never approve it.
 await f.pool.query("UPDATE media_objects SET status='revoked',revoked_at=clock_timestamp(),version=version+1 WHERE id=$1",[n.id])
 await f.pool.query('UPDATE media_moderation_cases SET recovery_blocked=true WHERE id=$1',[nc.id])
 await assert.rejects(f.review.decide(nc.id,randomUUID(),nc.version,{decision:'approve',reasonCode:'reviewed_safe'},operator),error('NOT_FOUND'))
 await f.pool.query('DELETE FROM media_objects WHERE id=$1',[n.id])
 assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM media_moderation_cases WHERE id=$1',[nc.id])).rows[0].n,0)
})
