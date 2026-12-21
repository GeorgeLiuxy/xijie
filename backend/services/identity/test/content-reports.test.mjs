import 'reflect-metadata'
import assert from 'node:assert/strict'
import {randomUUID,randomBytes,createHash} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {test} from 'node:test'
import {fixture} from './report-fixture.mjs'
import {ReportStore,reportInput,appealInput,resolutionInput,eraseReports,exportReports,ReportError} from '../dist/content-reports.js'
import {reportOperator} from '../dist/report-dependencies.js'
import {ReportGateway} from '../dist/report-dependencies.js'
import {IdentityStore} from '../dist/store.js'
import {GovernanceStore,issueInput,reviewInput,governancePage} from '../dist/governance.js'
import {ContentReportsController,REPORT_CONFIG} from '../dist/content-reports-http.js'
import {IdentityErrors,identityHeaders} from '../dist/http.js'
import {Module} from '@nestjs/common'
import {NestFactory} from '@nestjs/core'
import {fixture as socialFixture,post} from '../../social/test/fixture.mjs'
import {SocialModule,SocialErrors,socialHeaders} from '../../social/dist/http.js'

test('reports keep one durable intent, authorize owner reads, hide raw notes and erase both reporter/subject footprints',async t=>{const f=await fixture(t),key=randomUUID(),[a,b]=await Promise.all([f.store.create(f.a,key,f.input),f.store.create(f.a,key,f.input)]);assert.equal(a.id,b.id);assert.equal(a.status,'open');assert(!JSON.stringify(a).includes(f.input.note));await assert.rejects(f.store.read(f.b,a.id),{code:'NOT_FOUND'});await assert.rejects(f.store.create(f.a,key,{...f.input,note:'changed'}),{code:'IDEMPOTENCY_CONFLICT'});assert.equal((await f.store.list(f.a,1)).data.length,1);const db=await f.pool.connect();try{assert.equal((await exportReports(db,f.a)).contentReports[0].note,f.input.note);await eraseReports(db,f.b)}finally{db.release()}for(const table of['content_reports','content_report_commands','content_report_audit'])assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM '+table)).rows[0].n,0)})
test('unknown restriction stays reviewing; same decision reconciles the original action before public resolution',async t=>{const f=await fixture(t),report=await f.store.create(f.a,randomUUID(),f.input),key=randomUUID();f.faults.unknown=true;await assert.rejects(f.store.resolve(report.id,key,1,f.decision,'operator-a'),{code:'SOURCE_UNAVAILABLE'});assert.equal((await f.store.read(f.a,report.id)).status,'reviewing');assert.equal(f.receipts.size,1);f.faults.unknown=false;const resolved=await f.store.resolve(report.id,key,1,f.decision,'operator-a');assert.equal(resolved.status,'resolved');assert.equal(resolved.resolution,'已处理');assert.deepEqual(f.calls,[key,key]);assert.equal((await f.pool.query("SELECT count(*)::int n FROM content_report_audit WHERE action='resolved'")).rows[0].n,1);assert.equal((await f.store.resolve(report.id,key,1,f.decision,'operator-a')).status,'resolved')})
test('stale source requires explicit re-review, concurrent decisions cannot overwrite and restored jobs never execute',async t=>{const f=await fixture(t),r=await f.store.create(f.a,randomUUID(),f.input);f.source.version=2;f.source.hash='b'.repeat(64);await assert.rejects(f.store.resolve(r.id,randomUUID(),1,f.decision,'operator-a'),{code:'SOURCE_CHANGED'});assert.equal((await f.store.read(f.a,r.id)).status,'open');const e=await f.store.evidence(r.id,'reviewer');assert.equal(e.sourceVersion,2);assert.equal(e.text,'private content');f.faults.changed=true;const key=randomUUID(),review={...f.decision,reviewedSourceVersion:2,reviewedSourceHash:f.source.hash};await assert.rejects(f.store.resolve(r.id,key,1,review,'operator-a'),{code:'SOURCE_CHANGED'});f.source.version=3;f.source.hash='c'.repeat(64);await assert.rejects(f.store.resolve(r.id,randomUUID(),2,{...f.decision,decision:'dismiss'},'operator-b'),{code:'REPORT_ALREADY_REVIEWING'});f.faults.changed=false;const result=await f.store.resolve(r.id,randomUUID(),2,{...review,reviewedSourceVersion:3,reviewedSourceHash:f.source.hash},'operator-a');assert.equal(result.status,'resolved');const r2=await f.store.create(f.a,randomUUID(),{...f.input,reason:'spam'}).catch(()=>null);assert.equal(r2,null);f.setReadable(true);const r3=await f.store.create(f.a,randomUUID(),f.input);await f.pool.query('UPDATE content_reports SET recovery_blocked=true WHERE id=$1',[r3.id]);await assert.rejects(f.store.resolve(r3.id,randomUUID(),1,f.decision,'operator-a'),{code:'RESTORE_REVIEW_REQUIRED'});assert.equal(f.calls.length,2)})
test('operator identity and evidence scope come from hashed private credentials, and deleted accounts cannot create',async t=>{const token=randomBytes(32).toString('hex'),config={operators:[{id:'reviewer',tokenHash:createHash('sha256').update(token).digest('hex'),scopes:['reports:read']}]};assert.equal(reportOperator(config,'Bearer '+token,'reports:read'),'reviewer');assert.throws(()=>reportOperator(config,'Bearer '+token,'reports:evidence'),{code:'FORBIDDEN'});assert.throws(()=>reportOperator(config,'Bearer '+'f'.repeat(64),'reports:read'),{code:'FORBIDDEN'});assert.throws(()=>reportInput({subjectType:'post',subjectId:randomUUID(),reason:'other',note:'\u0000'}),{code:'INVALID_ARGUMENT'});const f=await fixture(t);await f.pool.query("UPDATE accounts SET status='deletion_pending',deletion_requested_at=clock_timestamp() WHERE id=$1",[f.a]);await assert.rejects(f.store.create(f.a,randomUUID(),f.input),{code:'NOT_FOUND'})})
const dismiss=resolutionInput({decision:'dismiss',reasonCode:'no_violation',publicResolution:'暂未发现违规'})
test('operator queues paginate deterministically across tied timestamps, state changes and deleted anchors',async t=>{
 const f=await fixture(t), ids=[]
 for(let i=0;i<5;i++)ids.push((await f.store.create(f.a,randomUUID(),f.input)).id)
 ids.sort()
 const [a,b,c,d,e]=ids
 // Primary ordering deliberately disagrees with the UUID order.
 for(const [id,n] of [[e,1],[b,2],[d,2],[c,3],[a,4]])
  await f.pool.query("UPDATE content_reports SET created_at=timestamp '2026-01-01'+$2*interval '1 second' WHERE id=$1",[id,n])
 const first=await f.store.operations('open',2)
 assert.deepEqual(first.data.map(r=>r.id),[e,b])
 assert.equal(first.meta.nextCursor,b)
 await f.store.resolve(b,randomUUID(),1,dismiss,'mod')
 const second=await f.store.operations('open',2,first.meta.nextCursor)
 assert.deepEqual(second.data.map(r=>r.id),[d,c])
 assert.deepEqual((await f.store.operations('open',2,second.meta.nextCursor)).data.map(r=>r.id),[a])
 f.faults.changed=true
 for(const id of [a,c,d,e])
  await assert.rejects(f.store.resolve(id,randomUUID(),1,f.decision,'mod'),{code:'SOURCE_CHANGED'})
 const held=await f.store.operations('reviewing',2)
 assert.deepEqual(held.data.map(r=>r.id),[e,d])
 assert.deepEqual((await f.store.operations('reviewing',2,held.meta.nextCursor)).data.map(r=>r.id),[c,a])
 f.faults.changed=false
 await f.store.reconcile()
 for(const [id,n] of [[e,1],[b,2],[d,2],[c,3],[a,4]])
  await f.pool.query("UPDATE content_reports SET resolved_at=timestamp '2026-01-01'+$2*interval '1 second' WHERE id=$1",[id,n])
 const done=await f.store.operations('resolved',3)
 assert.deepEqual(done.data.map(r=>r.id),[a,c,d])
 const last=await f.store.operations('resolved',3,done.meta.nextCursor)
 assert.deepEqual(last.data.map(r=>r.id),[b,e])
 assert.equal(last.meta.nextCursor,null)
 assert.deepEqual((await f.store.operations('resolved',1,e)).data,[])
 await eraseReports(f.pool,f.a)
 await assert.rejects(f.store.operations('resolved',2,d),{code:'CURSOR_EXPIRED'})
})
test('appeals are owner-only, limited to one dismissed root and preserve the original result across retries',async t=>{
 const f=await fixture(t), key=randomUUID()
 for(const invalid of [undefined,null,'why',[],{}, {note:'  '},{note:'\0'},{note:7},{note:'x',accountId:f.b},{note:'x'.repeat(501)}])
  assert.throws(()=>appealInput(invalid),{code:'INVALID_ARGUMENT'})
 assert.equal(appealInput({note:' 🌟 '}).note,'🌟')
 const note=appealInput({note:'please look again'}),r=await f.store.create(f.a,randomUUID(),f.input)
 assert.equal(r.canAppeal,false)
 assert.equal(r.appealOf,null)
 assert.equal(r.subjectType,'post')
 assert.equal(r.reason,'privacy')
 assert(!('decision' in r))
 await assert.rejects(f.store.appeal(f.a,r.id,key,note),{code:'APPEAL_NOT_ALLOWED'})
 const resolved=await f.store.resolve(r.id,randomUUID(),1,dismiss,'moderator')
 assert.equal(resolved.decision,'dismiss')
 assert.equal(resolved.canAppeal,true)
 await assert.rejects(f.store.evidence(r.id,'moderator'),{code:'NOT_FOUND'})
 await assert.rejects(f.store.appeal(f.b,r.id,key,note),{code:'NOT_FOUND'})
 const container=f.source.containerId
 f.source.containerId=randomUUID()
 await assert.rejects(f.store.appeal(f.a,r.id,key,note),{code:'SOURCE_CHANGED'})
 f.source.containerId=container
 f.setReadable(false)
 await assert.rejects(f.store.appeal(f.a,r.id,key,note),{code:'SOURCE_UNAVAILABLE'})
 f.setReadable(true)
 const [first,replay]=await Promise.all([1,2].map(()=>f.store.appeal(f.a,r.id,key,note)))
 assert.deepEqual(first,replay)
 assert.notEqual(first.id,r.id)
 assert.equal(first.appealOf,r.id)
 assert(!JSON.stringify(first).includes(note.note))
 await assert.rejects(f.store.appeal(f.a,r.id,key,{note:'changed'}),{code:'IDEMPOTENCY_CONFLICT'})
 await assert.rejects(f.store.appeal(f.a,r.id,randomUUID(),note),{code:'APPEAL_ALREADY_EXISTS'})
 assert.equal((await f.store.read(f.a,r.id)).canAppeal,false)
 const independent={code:'INDEPENDENT_REVIEW_REQUIRED'}
 await assert.rejects(f.store.evidence(first.id,'moderator'),independent)
 await assert.rejects(f.store.resolve(first.id,randomUUID(),1,dismiss,'MODERATOR'),independent)
 const originalQueue=await f.store.operations('open',20,undefined,'moderator')
 assert.equal(originalQueue.data.find(c=>c.id===first.id).needsAnotherReviewer,true)
 assert.ok(!JSON.stringify(originalQueue).includes('moderator'))
 const otherQueue=await f.store.operations('open',20,undefined,'other-reviewer')
 assert.equal(otherQueue.data.find(c=>c.id===first.id).needsAnotherReviewer,undefined)
 assert.equal((await f.store.evidence(first.id,'other-reviewer')).note,note.note)
 const child=await f.store.resolve(first.id,randomUUID(),1,dismiss,'other-reviewer')
 assert.equal(child.canAppeal,false)
 await assert.rejects(f.store.appeal(f.a,child.id,randomUUID(),note),{code:'APPEAL_NOT_ALLOWED'})
 assert.deepEqual((await f.store.list(f.a,10)).data.map(x=>x.canAppeal),[false,false])
 const ops=(await f.store.operations('resolved',10)).data
 assert.equal(ops.length,2)
 assert.ok(ops.every(x=>x.decision==='dismiss'&&x.resolution===dismiss.publicResolution&&x.sourceVersion===1&&!x.recoveryBlocked&&!('note' in x)))
 assert.equal(ops.find(x=>x.id===child.id).appealOf,r.id)
 const data=(await exportReports(f.pool,f.a)).contentReports
 assert.equal(data.find(x=>x.appealOf===r.id).note,note.note)
 await eraseReports(f.pool,f.a)
 for(const table of ['content_reports','content_report_commands','content_report_audit'])
  assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM '+table)).rows[0].n,0)
})

test('concurrent different appeal commands cannot take the same slot and share the report rate limit',async t=>{
 const f=await fixture(t),note=appealInput({note:'again'})
 const r=await f.store.create(f.a,randomUUID(),f.input)
 await f.store.resolve(r.id,randomUUID(),1,dismiss,'staff')
 const results=await Promise.allSettled([1,2].map(()=>f.store.appeal(f.a,r.id,randomUUID(),note)))
 assert.equal(results.filter(v=>v.status==='fulfilled').length,1)
 assert.equal(results.find(v=>v.status==='rejected').reason.code,'APPEAL_ALREADY_EXISTS')
 const other=await f.store.create(f.a,randomUUID(),f.input)
 await f.store.resolve(other.id,randomUUID(),1,dismiss,'staff')
 for(let n=3;n<20;n++)await f.store.create(f.a,randomUUID(),f.input)
 await assert.rejects(f.store.appeal(f.a,other.id,randomUUID(),note),{code:'RATE_LIMITED'})
})

test('evidence fails closed after source substitution, freeze or concurrent account erasure',async t=>{
 const f=await fixture(t),r=await f.store.create(f.a,randomUUID(),f.input)
 const inspect=()=>f.store.evidence(r.id,'staff')
 for(const replacement of [{subjectType:'comment'},{hash:'b'.repeat(64)},{ownerAccountId:f.a},{containerId:randomUUID()},{version:0},{sourceDomain:'conversations'}]){
  f.store.dependencies.evidence=async()=>({source:{...f.source,...replacement},text:'do not disclose'})
  await assert.rejects(inspect(),error=>[412,503].includes(error.status))
 }
 let called=false
 f.store.dependencies.evidence=async()=>{
  called=true
  await f.pool.query("UPDATE accounts SET status='deletion_pending',deletion_requested_at=clock_timestamp() WHERE id=$1",[f.b])
  return {source:f.source,text:'do not disclose'}
 }
 await f.pool.query('UPDATE content_reports SET recovery_blocked=true WHERE id=$1',[r.id])
 await assert.rejects(inspect(),{code:'NOT_FOUND'})
 assert.equal(called,false)
 await f.pool.query('UPDATE content_reports SET recovery_blocked=false WHERE id=$1',[r.id])
 await assert.rejects(inspect(),{code:'NOT_FOUND'})
 assert.equal(called,true)
 await assert.rejects(f.store.create(f.a,randomUUID(),f.input),{code:'NOT_FOUND'})
 assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM content_report_audit WHERE action='evidence_read'")).rows[0].n,0)
})

test('an earlier decision key can never execute a newer action after re-review',async t=>{
 const f=await fixture(t),r=await f.store.create(f.a,randomUUID(),f.input),key=randomUUID()
 f.faults.changed=true
 await assert.rejects(f.store.resolve(r.id,key,1,f.decision,'operator'),{code:'SOURCE_CHANGED'})
 f.source.version=2
 f.source.hash='b'.repeat(64)
 await assert.rejects(f.store.resolve(r.id,randomUUID(),2,{...f.decision,reviewedSourceVersion:2,reviewedSourceHash:f.source.hash},'operator'),{code:'SOURCE_CHANGED'})
 f.faults.changed=false
 await assert.rejects(f.store.resolve(r.id,key,1,f.decision,'operator'),{code:'IDEMPOTENCY_CONFLICT'})
 assert.equal(f.receipts.size,0)
 const snapshot=(await exportReports(f.pool,f.a)).contentReports[0]
 assert.equal(snapshot.decision,null)
 assert.equal(snapshot.resolution,null)
 await f.store.reconcile()
 assert.equal((await f.store.read(f.a,r.id)).decision,'restrict_visibility')
 assert.equal(f.receipts.size,1)
 await assert.rejects(f.store.appeal(f.a,r.id,randomUUID(),{note:'try again'}),{code:'APPEAL_NOT_ALLOWED'})
})

test('only confirmed author-owned violations qualify, with one command per subject and no account targeting',async t=>{
 const f=await fixture(t),store=new GovernanceStore(f.pool,{}),r=await f.store.create(f.a,randomUUID(),f.input)
 const input=issueInput({sourceType:'report',sourceId:r.id,action:'restrict',days:3,reason:'合成测试'})
 const key=randomUUID(),issue=(payload=input,command=key)=>store.issue('staff',command,payload)
 for(const change of [{accountId:f.a},{days:0},{days:'3'},{action:'warning'},{reason:' '},{reason:'x'.repeat(301)}])
  assert.throws(()=>issueInput({...input,...change}),{code:'INVALID_ARGUMENT'})
 await assert.rejects(issue(),{code:'SOURCE_NOT_ELIGIBLE'})
 await f.store.resolve(r.id,randomUUID(),1,f.decision,'reviewer')
 for(const [type,kind] of [['post','world_notice'],['post','memory_echo'],['comment','persona'],['contribution','contribution'],['message','user']]){
  await f.pool.query('UPDATE content_reports SET subject_type=$1,source_kind=$2 WHERE id=$3',[type,kind,r.id])
  assert.equal((await f.store.operations('resolved',1)).data[0].governanceEligible,false)
  await assert.rejects(issue(),{code:'SOURCE_NOT_ELIGIBLE'})
 }
 await f.pool.query("UPDATE content_reports SET subject_type='comment',source_kind='self',recovery_blocked=true WHERE id=$1",[r.id])
 await assert.rejects(issue(),{code:'SOURCE_NOT_ELIGIBLE'})
 await f.pool.query('UPDATE content_reports SET recovery_blocked=false WHERE id=$1',[r.id])
 assert.equal((await f.store.operations('resolved',1)).data[0].governanceEligible,true)
 const [one,replayed]=await Promise.all([issue(),issue()])
 assert.deepEqual(one,replayed)
 assert.equal(one.sourceId,r.id)
 await assert.rejects(issue({...input,days:7}),{code:'IDEMPOTENCY_CONFLICT'})
 await assert.rejects(issue(input,randomUUID()),{code:'SOURCE_ALREADY_SANCTIONED'})
 assert.equal((await store.list(governancePage({}),f.a)).data.length,0)
 const mine=await store.list(governancePage({}),f.b)
 assert.equal(mine.enforcement.publishingRestricted,true)
 assert.equal(mine.data[0].canAppeal,true)
 assert.ok(!JSON.stringify(mine).includes(r.id))
 await assert.rejects(store.appeal(f.a,one.id,randomUUID(),'not mine'),{code:'NOT_FOUND'})
 const appeals=await Promise.allSettled([1,2].map(i=>store.appeal(f.b,one.id,randomUUID(),'appeal '+i)))
 assert.equal(appeals.filter(a=>a.status==='fulfilled').length,1)
 assert.equal(appeals.find(a=>a.status==='rejected').reason.code,'APPEAL_NOT_ALLOWED')
 assert.equal((await store.list(governancePage({status:'appealed'},true))).data[0].version,2)
 const accept=reviewInput({decision:'accept',reason:'checked'})
 await assert.rejects(store.resolve('mod',one.id,randomUUID(),1,accept),{code:'VERSION_CONFLICT'})
 const firstView=(await store.list(governancePage({status:'appealed'},true),undefined,'staff')).data[0]
 assert.equal(firstView.needsAnotherReviewer,true)
 assert.equal(firstView.appealNote,null)
 for(const decision of ['accept','reject'])await assert.rejects(store.resolve('STAFF',one.id,randomUUID(),2,{...accept,decision}),{code:'INDEPENDENT_REVIEW_REQUIRED'})
 assert.equal((await store.enforcement(f.b)).publishingRestricted,true)
 const reviewKey=randomUUID()
 const final=await store.resolve('mod',one.id,reviewKey,2,accept)
 assert.deepEqual(await store.resolve('mod',one.id,reviewKey,2,accept),final)
 assert.equal((await store.list(governancePage({status:'closed'},true),undefined,'staff')).data[0].appealNote,null)
 assert.equal(final.status,'overturned')
 assert.equal((await store.enforcement(f.b)).publishingRestricted,false)
 assert.equal((await f.pool.query('SELECT * FROM governance_events')).rowCount,3)
})

test('image attribution is verified, overlapping actions expire independently and outstanding appeals remain reviewable',async t=>{
 const f=await fixture(t)
 const evidence={id:randomUUID(),accountId:f.b,mediaId:randomUUID(),version:2,state:'rejected',reasonCode:'privacy'}
 const store=new GovernanceStore(f.pool,{async imageViolation(){return {...evidence}}})
 const issue=(action,days=1)=>store.issue('staff',randomUUID(),issueInput({sourceType:'image',sourceId:evidence.id,action,days,reason:'synthetic'}))
 for(const change of [{state:'pending'},{state:'approved'},{mediaId:'invalid'},{recoveryBlocked:true},{version:0},{accountId:null}]){
  const old={...evidence}
  Object.assign(evidence,change)
  await assert.rejects(issue('suspend'),{code:'SOURCE_NOT_ELIGIBLE'})
  Object.assign(evidence,old)
  delete evidence.recoveryBlocked
 }
 const first=await issue('suspend')
 evidence.id=randomUUID()
 await assert.rejects(issue('restrict'),{code:'SOURCE_ALREADY_SANCTIONED'})
 evidence.mediaId=randomUUID()
 evidence.state='invalidated'
 const second=await issue('restrict')
 const page=await store.list(governancePage({limit:'1'}),f.b)
 assert.deepEqual(page.enforcement,{suspended:true,publishingRestricted:true})
 assert.ok(page.page.nextCursor)
 const after=await store.list(governancePage({limit:'1',cursor:page.page.nextCursor}),f.b)
 assert.notEqual(page.data[0].id,after.data[0].id)
 assert.equal(after.page.nextCursor,null)
 await assert.rejects(store.list(governancePage({cursor:first.id}),f.a),{code:'CURSOR_EXPIRED'})
 const key=randomUUID(),appeal=()=>store.appeal(f.b,first.id,key,'reason')
 assert.deepEqual(await appeal(),await appeal())
 await f.pool.query("UPDATE governance_actions SET expires_at=now()-interval '1 second' WHERE id=$1",[first.id])
 assert.deepEqual(await store.enforcement(f.b),{suspended:false,publishingRestricted:true})
 const pendingExpiry=await store.list(governancePage({status:'appealed'},true),undefined,'mod')
 assert.equal(pendingExpiry.data[0].id,first.id)
 assert.equal(pendingExpiry.data[0].expiredWhilePending,true)
 const personal=(await store.list(governancePage({}),f.b)).data
 assert.equal(personal.find(r=>r.id===first.id).expiredWhilePending,true)
 assert.equal(personal.find(r=>r.id===second.id).expiredWhilePending,undefined)
 assert.equal((await appeal()).expiredWhilePending,true)
 await assert.rejects(store.resolve('STAFF',first.id,randomUUID(),2,{decision:'reject',reason:'self'}),{code:'INDEPENDENT_REVIEW_REQUIRED'})
 const reject={decision:'reject',reason:'verified'}
 const expired=await store.resolve('mod',first.id,randomUUID(),2,reject)
 assert.equal(expired.status,'expired')
 assert.equal(expired.appealDecision,'reject')
 assert.equal((await store.list(governancePage({status:'closed'},true))).data[0].id,first.id)
 await store.appeal(f.b,second.id,randomUUID(),'appeal')
 const held=await store.resolve('mod',second.id,randomUUID(),2,reject)
 assert.equal(held.status,'active')
 assert.equal(held.canAppeal,false)
 await assert.rejects(store.appeal(f.b,second.id,randomUUID(),'again'),{code:'APPEAL_NOT_ALLOWED'})
 assert.equal((await store.resolve('mod',second.id,randomUUID(),3,{decision:'release',reason:'updated'})).status,'released')
 assert.deepEqual(await store.enforcement(f.b),{suspended:false,publishingRestricted:false})
 evidence.id=randomUUID()
 evidence.mediaId=randomUUID()
 const warning=await issue('warning',0)
 assert.equal(warning.expiresAt,null)
 assert.deepEqual(await store.enforcement(f.b),{suspended:false,publishingRestricted:false})
})

test('a private AI letter reply reaches review by HTTP and can be hidden without exposing or removing the original',async t=>{
 const {fixture:conversationFixture}=await import('../../conversations/test/fixture.mjs')
 const {ConversationsModule,ConversationErrors,conversationHeaders}=await import('../../conversations/dist/http.js')
 const {LetterEngine}=await import('../../conversations/dist/letter-engine.js')
 const {worldContextRevision}=await import('../../conversations/dist/virtual-world.js')
 const f=await fixture(t),chat=await conversationFixture(t),a=chat.account(),p=a.person
 await f.pool.query('INSERT INTO accounts(id,registered_at,updated_at) VALUES($1,clock_timestamp(),clock_timestamp())',[a.id])
 const permission={allowed:true,authorizationVersion:1}
 Object.assign(chat.accounts.get(a.id),{letterStorage:permission,letterReplies:permission})
 p.worldVersion=1
 chat.dependencies.virtualWorld=async()=>{
  const w={accountId:a.id,personId:p.id,personVersion:p.version,worldVersion:1,reality:'virtual',branch:'main',
   currentWorld:{id:p.worldId,code:'courtyard',displayName:'Synthetic courtyard',catalogVersion:1,enabled:true},recentMovements:[]}
  return {...w,revision:worldContextRevision(w)}
 }
 const letter=await chat.store.letters.create(a.id,p.id,randomUUID(),{clientLetterId:randomUUID(),body:'Private source is not evidence',replyMode:'now'},randomUUID())
 await new LetterEngine(chat.store.letters,{async generate(){return {text:'Reply for a synthetic review',provenance:{
  provider:'openai',model:'synthetic',responseId:'synthetic',promptVersion:'person-letter-replies-v1',
 }}}}).run(letter.replyJobId)
 const original=await chat.store.letters.get(a.id,p.id,letter.id)
 const serviceToken=randomBytes(32).toString('hex'),old=process.env.XIJIE_CONTENT_REVIEW_SERVICE_TOKEN
 process.env.XIJIE_CONTENT_REVIEW_SERVICE_TOKEN=serviceToken
 t.after(()=>{if(old===undefined)delete process.env.XIJIE_CONTENT_REVIEW_SERVICE_TOKEN;else process.env.XIJIE_CONTENT_REVIEW_SERVICE_TOKEN=old})
 const app=await NestFactory.create(ConversationsModule.register({webOrigin:'http://localhost',serviceToken,queueSchema:chat.queueSchema},chat.store),{logger:false})
 app.use(conversationHeaders);app.useGlobalFilters(new ConversationErrors());await app.listen(0,'127.0.0.1');t.after(()=>app.close())
 const store=new ReportStore(f.pool,new ReportGateway({serviceToken,conversationsOrigin:await app.getUrl()}))
 const payload=reportInput({subjectType:'message',subjectId:original.reply.id,reason:'privacy'})
 await assert.rejects(store.create(f.a,randomUUID(),payload),{code:'SOURCE_UNAVAILABLE'})
 const receipt=await store.create(a.id,randomUUID(),payload)
 const row=(await f.pool.query('SELECT source_kind,container_id FROM content_reports WHERE id=$1',[receipt.id])).rows[0]
 assert.deepEqual(row,{source_kind:'letter_reply',container_id:letter.id})
 const evidence=await store.evidence(receipt.id,'reviewer')
 assert.equal(evidence.text,original.reply.body)
 assert.ok(!JSON.stringify(evidence).includes(original.body))
 const operation=randomUUID()
 for(let i=0;i<2;i++)assert.equal((await store.resolve(receipt.id,operation,1,f.decision,'reviewer')).status,'resolved')
 const after=await chat.store.letters.get(a.id,p.id,letter.id)
 assert.equal(after.body,original.body)
 assert.equal(after.reply,undefined)
 assert.equal(after.failure.code,'CONTENT_RESTRICTED')
 await assert.rejects(store.evidence(receipt.id,'reviewer'),{code:'NOT_FOUND'})
})

test('real Nest/session/source HTTP path enforces Origin, expected session and independent operator scopes before actual restriction',async t=>{
 const f=await fixture(t),social=await socialFixture(t);for(const file of ['004_shared_albums.sql','005_content_moderation.sql'])await social.pool.query(await readFile(new URL('../../social/db/'+file,import.meta.url),'utf8'));const template=social.account(),account=structuredClone(social.accounts.get(template));account.accountId=f.a;social.accounts.set(f.a,account);social.people.set(f.a,[]);const source=await social.store.create(f.a,randomUUID(),post('合成 HTTP 举报正文'))
 const serviceToken=randomBytes(32).toString('hex'),old=process.env.XIJIE_CONTENT_REVIEW_SERVICE_TOKEN;process.env.XIJIE_CONTENT_REVIEW_SERVICE_TOKEN=serviceToken;t.after(()=>{if(old===undefined)delete process.env.XIJIE_CONTENT_REVIEW_SERVICE_TOKEN;else process.env.XIJIE_CONTENT_REVIEW_SERVICE_TOKEN=old})
 const sourceApp=await NestFactory.create(SocialModule.register({origin:'http://localhost',secure:false},social.store),{logger:false});sourceApp.use(socialHeaders);sourceApp.useGlobalFilters(new SocialErrors());await sourceApp.listen(0,'127.0.0.1');t.after(()=>sourceApp.close());const sourceOrigin=await sourceApp.getUrl(),secondToken=randomBytes(32).toString('hex'),operatorToken=randomBytes(32).toString('hex'),readToken=randomBytes(32).toString('hex'),hash=v=>createHash('sha256').update(v).digest('hex'),config={enabled:true,origin:'http://localhost',serviceToken,socialOrigin:sourceOrigin,conversationsOrigin:sourceOrigin,operators:[{id:'independent',tokenHash:hash(secondToken),scopes:['reports:read','reports:evidence','reports:resolve']},{id:'reviewer',tokenHash:hash(operatorToken),scopes:['reports:read','reports:evidence','reports:resolve']},{id:'reader',tokenHash:hash(readToken),scopes:['reports:read']}]},identity=new IdentityStore(f.pool),store=new ReportStore(f.pool,new ReportGateway(config))
 const principal={issuer:'https://synthetic.example.test/oidc',subject:randomUUID(),authenticatedAt:new Date()};await f.pool.query('INSERT INTO auth_identities(account_id,issuer,subject,created_at,verified_at) VALUES($1,$2,$3,clock_timestamp(),clock_timestamp())',[f.a,principal.issuer,principal.subject]);const browserHash=hash(randomUUID()),stateHash=hash(randomUUID()),claimId=randomUUID(),proof=randomBytes(32).toString('base64url'),attempt={id:randomUUID(),browserHash,sessionHash:null,key:randomUUID(),purpose:'sign_in',stateHash,nonce:randomUUID(),verifier:randomUUID(),authorizationUrl:'https://synthetic.example.test/oidc/auth',expiresAt:new Date(Date.now()+60000)};await identity.begin(attempt);assert(await identity.claim({browserHash,stateHash,claimId}));assert(await identity.finish({browserHash,attemptId:attempt.id,claimId,sessionHash:hash(proof),principal}));const session=await identity.current(hash(proof));assert.equal(session.accountId,f.a)
 class TestReports{};Module({controllers:[ContentReportsController],providers:[{provide:IdentityStore,useValue:identity},{provide:ReportStore,useValue:store},{provide:REPORT_CONFIG,useValue:config}]})(TestReports)
 const app=await NestFactory.create(TestReports,{logger:false});app.use(identityHeaders);app.useGlobalFilters(new IdentityErrors());await app.listen(0,'127.0.0.1');t.after(()=>app.close());const base=await app.getUrl(),headers={Cookie:'xijie_dev_session='+proof,Origin:config.origin,'Content-Type':'application/json','X-Xijie-Expected-Session':session.id,'Idempotency-Key':randomUUID()},input={subjectType:'post',subjectId:source.id,reason:'harmful',note:'operator-only note'},request=(path,init={})=>fetch(base+path,init)
 assert.equal((await request('/v1/content-reports',{method:'POST',headers:{...headers,Origin:'http://wrong.test'},body:JSON.stringify(input)})).status,403);assert.equal((await request('/v1/content-reports',{method:'POST',headers:{...headers,'X-Xijie-Expected-Session':randomUUID()},body:JSON.stringify(input)})).status,401)
 const accepted=await request('/v1/content-reports',{method:'POST',headers,body:JSON.stringify(input)});assert.equal(accepted.status,201);const report=(await accepted.json()).data;assert(!JSON.stringify(report).includes(input.note));assert.equal((await request('/v1/content-reports',{headers:{Cookie:headers.Cookie,'X-Xijie-Expected-Session':session.id}})).status,200);assert.equal((await request('/v1/ops/content-reports',{headers:{Cookie:headers.Cookie}})).status,403)
 const operatorHeaders={Authorization:'Bearer '+operatorToken,'Content-Type':'application/json','Idempotency-Key':randomUUID(),'If-Match':'"v1"'}
 const dismissal=await request('/v1/ops/content-reports/'+report.id+'/resolve',{method:'POST',headers:operatorHeaders,body:JSON.stringify(dismiss)})
 assert.equal(dismissal.status,200)
 assert.equal((await dismissal.json()).data.canAppeal,true)
 const appealPath='/v1/content-reports/'+report.id+'/appeal'
 const appeal=(extra={},input={note:'补充说明'})=>request(appealPath,{method:'POST',headers:{...headers,...extra},body:JSON.stringify(input)})
 assert.equal((await appeal({Origin:'http://wrong.test'})).status,403)
 assert.equal((await appeal({'X-Xijie-Expected-Session':randomUUID()})).status,401)
 assert.equal((await appeal({'Idempotency-Key':'not-a-key'})).status,400)
 assert.equal((await appeal({}, {note:'invalid',subjectId:randomUUID()})).status,400)
 const review=await appeal()
 assert.equal(review.status,201)
 const child=(await review.json()).data
 assert.equal(child.appealOf,report.id)
 assert.equal((await (await appeal()).json()).data.id,child.id)
 assert.equal((await appeal({'Idempotency-Key':randomUUID()})).status,409)
 assert.equal((await request('/v1/ops/content-reports/'+report.id+'/evidence',{headers:operatorHeaders})).status,404)
 const evidencePath='/v1/ops/content-reports/'+child.id+'/evidence';assert.equal((await request(evidencePath,{headers:{Authorization:'Bearer '+readToken}})).status,403);assert.equal((await request(evidencePath,{headers:operatorHeaders})).status,409)
 const evidence=await request(evidencePath,{headers:{Authorization:'Bearer '+secondToken}});assert.equal((await evidence.json()).data.text,'合成 HTTP 举报正文')
 const opHeaders={Authorization:'Bearer '+secondToken,'Content-Type':'application/json','Idempotency-Key':randomUUID(),'If-Match':'"v1"'},path='/v1/ops/content-reports/'+child.id+'/resolve',decision={decision:'restrict_visibility',reasonCode:'harmful',publicResolution:'已处理'}
 const denied=await request(path,{method:'POST',headers:{...operatorHeaders,'Idempotency-Key':randomUUID()},body:JSON.stringify(decision)})
 assert.equal(denied.status,409)
 assert.equal((await denied.json()).error.code,'INDEPENDENT_REVIEW_REQUIRED')
 const resolved=await request(path,{method:'POST',headers:opHeaders,body:JSON.stringify(decision)});assert.equal(resolved.status,200);assert.equal((await resolved.json()).data.status,'resolved');assert.equal((await request(path,{method:'POST',headers:opHeaders,body:JSON.stringify(decision)})).status,200);await assert.rejects(social.store.detail(f.a,source.id),{code:'NOT_FOUND'});assert.equal((await f.pool.query("SELECT count(*)::int n FROM content_report_audit WHERE action='evidence_read'")).rows[0].n,1)
})
