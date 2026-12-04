import {test} from 'node:test'
import assert from 'node:assert/strict'
import {capture,compareSnapshots,quarantine} from './policy.mjs'

const target={domain:'media',kind:'target',runId:'media-moderation-policy-unit'}
const privateValue='PRIVATE_REVIEW_EVIDENCE_OR_OPERATOR_NOT_FOR_REPORTS'
function fixture(){return{
  ...Object.fromEntries('media_objects media_upload_slots media_use_grants media_jobs media_account_write_gates media_commands media_erase_receipts'.split(' ').map(name=>[name,[]])),
  media_moderation_cases:['pending','approved','rejected','invalidated'].map((state,i)=>({id:'case-'+i,account_id:'owner',media_id:'media-'+i,media_version:2,source_status:'verifying',policy_version:'policy-1',purpose:'post_attachment',input_sha256:'input-hash',sha256:'canonical-hash',object_key:privateValue,mime_type:'image/webp',byte_size:32,width:8,height:4,account_access_version:1,authorization_version:1,storage_authorization_version:1,photo_authorization_version:1,state,version:i+1,reviewer_id:state==='pending'?null:privateValue,reason_code:state==='pending'?null:'reviewed',decided_at:state==='pending'?null:'trusted-decision-time',recovery_blocked:i===3,created_at:'original-time',updated_at:'original-time'})),
  media_moderation_commands:[{id:'command',account_id:'owner',case_id:'case-1',request_hash:'request-hash',created_at:'original-time'}],
  media_moderation_audit:[{id:'audit',account_id:'owner',case_id:'case-1',operator_id:privateValue,action:'approved',command_id:'command',created_at:'original-time'}],
}}
function runtime(rows,{skip=false,damage}={}){return{
  async query(_target,sql){
    if(sql.includes('SELECT n.nspname AS schema,c.relname AS name,c.relkind AS kind'))return Object.keys(rows).map(name=>({schema:'public',name,kind:'r'}))
    if(sql.includes('AS records'))return Object.entries(rows).map(([name,data])=>({name:'public.'+name,records:data.map(row=>JSON.stringify(row))}))
    if(sql.includes('AS usable_uploads'))return[{usable_uploads:'0',executable_media_jobs:'0'}]
    if(sql.includes('AS executable_media_moderation'))return[{executable_media_moderation:String(rows.media_moderation_cases.filter(row=>!row.recovery_blocked).length)}]
    return[]
  },
  async sql(_target,sql){
    if(rows.media_moderation_cases){
      assert.match(sql,/UPDATE public\.media_moderation_cases SET recovery_blocked=true WHERE NOT recovery_blocked/)
      assert.doesNotMatch(sql,/(?:UPDATE|DELETE FROM|INSERT INTO) public\.media_moderation_(?:commands|audit)\b/)
      if(!skip)for(const row of rows.media_moderation_cases)row.recovery_blocked=true
    }else assert.doesNotMatch(sql,/media_moderation_/)
    damage?.(rows)
  },
}}

test('Media recovery blocks every review without changing approvals, exact evidence or accepted operator history',async()=>{
  const rows=fixture(),original=structuredClone(rows),rt=runtime(rows),before=await capture(rt,target),proof=await quarantine(rt,target),after=await capture(rt,target)
  assert.equal(proof.assertions.mediaModerationBlocked,true)
  assert.equal(proof.releaseReady,false)
  assert.deepEqual(before.core,after.core)
  for(const row of rows.media_moderation_cases){assert.equal(row.recovery_blocked,true);row.recovery_blocked=original.media_moderation_cases.find(r=>r.id===row.id).recovery_blocked}
  assert.deepEqual(rows,original)
  const cases=before.security.resources.filter(row=>row.kind==='media_moderation_case')
  assert.deepEqual(cases.map(row=>row.state),['pending','approved','rejected','invalidated'])
  assert.deepEqual(before.security.resources.filter(row=>row.kind!=='media_moderation_case').map(row=>[row.kind,row.id]),[['media_moderation_audit','audit'],['media_moderation_command','command']])
  assert.equal(JSON.stringify({before,after,proof}).includes(privateValue),false)
  for(const row of rows.media_moderation_cases)row.recovery_blocked=true
  assert.equal((await quarantine(rt,target)).assertions.mediaModerationBlocked,true)
})

test('Media recovery rejects missing moderation tables, an unblocked case, changed decisions and changed operator records',async()=>{
  for(const table of ['media_moderation_cases','media_moderation_commands','media_moderation_audit']){
    const rows=fixture();delete rows[table]
    await assert.rejects(quarantine(runtime(rows),target),/Expected recovery table is missing/)
  }
  await assert.rejects(quarantine(runtime(fixture(),{skip:true}),target),/assertions failed/)
  for(const damage of [r=>r.media_moderation_cases[1].state='pending',r=>r.media_moderation_cases[1].reviewer_id='other',r=>r.media_moderation_cases[1].version++,r=>r.media_moderation_cases[1].sha256='different',r=>r.media_moderation_cases[1].source_status='ready',r=>r.media_moderation_commands[0].request_hash='different',r=>r.media_moderation_audit[0].action='rejected'])
    await assert.rejects(quarantine(runtime(fixture(),{damage}),target),/preserved business content/)
})

test('legacy Media schemas do not acquire fabricated review approvals and checkpoints detect removed review history',async()=>{
  const rows=fixture(),before=await capture(runtime(rows),target)
  rows.media_moderation_audit=[]
  assert(compareSnapshots(before,await capture(runtime(rows),target)).differences.some(row=>row.resourceKind==='media_moderation_audit'&&row.id==='audit'&&row.change==='removed'))
  for(const name of ['media_moderation_cases','media_moderation_commands','media_moderation_audit'])delete rows[name]
  const result=await quarantine(runtime(rows),target)
  assert.equal(Object.hasOwn(result.assertions,'mediaModerationBlocked'),false)
  assert.equal(result.releaseReady,false)
})
