import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFile,readdir} from 'node:fs/promises'
import {createRequire} from 'node:module'
import {capture,quarantine} from './policy.mjs'
import {captureSecurityReplay,replaySecurity} from './security-replay.mjs'

// Reuse the Media test driver; no production connection or migration is used.
const database=process.env.XIJIE_TEST_DATABASE_URL
test('isolated PostgreSQL recovery fences approved and pending image reviews, including an account already erasing',{skip:!database,timeout:30000},async()=>{
  const url=new URL(database)
  assert(['127.0.0.1','localhost','[::1]'].includes(url.hostname),'Use a dedicated local test database')
  const {Pool}=createRequire(new URL('../../backend/services/media/package.json',import.meta.url))('pg')
  const schema='media_review_recovery_'+randomUUID().replaceAll('-',''),admin=new Pool({connectionString:database}),pool=new Pool({connectionString:database,options:'-c search_path='+schema,max:2})
  await admin.query('CREATE SCHEMA '+schema)
  try{
    for(const name of (await readdir(new URL('../../backend/services/media/db/',import.meta.url))).filter(name=>name.endsWith('.sql')).sort())
      await pool.query(await readFile(new URL('../../backend/services/media/db/'+name,import.meta.url),'utf8'))
    const accounts=[randomUUID(),randomUUID()],intent=randomUUID(),marker='PRIVATE_REVIEW_OBJECT_KEY_NOT_FOR_RECOVERY_REPORTS',ids=[]
    for(const account of accounts)await pool.query('INSERT INTO media_account_write_gates(account_id) VALUES($1)',[account])
    for(const [i,state] of ['pending','approved','rejected','invalidated','approved'].entries()){
      const account=accounts[i===4?1:0],media=randomUUID(),id=randomUUID(),status=state==='pending'?'verifying':'ready',version=state==='approved'?3:2,source=state==='approved'?'verifying':status
      ids.push({case:id,media,account})
      await pool.query("INSERT INTO media_objects(id,account_id,client_post_id,purpose,status,declared_mime,declared_bytes,input_sha256,mime_type,byte_size,sha256,width,height,object_key,version,account_access_version,storage_authorization_version,photo_authorization_version,verified_at) VALUES($1,$2,$3,'post_attachment',$4,'image/png',64,$5,'image/webp',32,$6,8,4,$7,$8,1,1,1,clock_timestamp())",[media,account,intent,status,'a'.repeat(64),'b'.repeat(64),marker+'/'+media,version])
      await pool.query("INSERT INTO media_moderation_cases(id,account_id,media_id,media_version,source_status,policy_version,purpose,input_sha256,sha256,object_key,mime_type,byte_size,width,height,account_access_version,authorization_version,storage_authorization_version,photo_authorization_version,state,reviewer_id,reason_code,decided_at) VALUES($1,$2,$3,2,$4,'manual-images-v1','post_attachment',$5,$6,$7,'image/webp',32,8,4,1,1,1,1,$8,$9,$10,$11)",[id,account,media,source,'a'.repeat(64),'b'.repeat(64),marker+'/'+media,state,state==='pending'?null:'reviewer',state==='pending'?null:'reviewed',state==='pending'?null:new Date()])
    }
    for(const approved of [ids[1],ids[4]]){
      const command=randomUUID()
      await pool.query('INSERT INTO media_moderation_commands(id,account_id,case_id,request_hash) VALUES($1,$2,$3,$4)',[command,approved.account,approved.case,'c'.repeat(64)])
      await pool.query("INSERT INTO media_moderation_audit(id,account_id,case_id,operator_id,action,command_id) VALUES($1,$2,$3,'reviewer','approved',$4)",[randomUUID(),approved.account,approved.case,command])
    }
    const direct=[randomUUID(),randomUUID()]
    for(const [index,id] of direct.entries()){
      await pool.query(`INSERT INTO media_objects(id,account_id,client_post_id,purpose,status,declared_mime,declared_bytes,input_sha256,mime_type,byte_size,sha256,width,height,object_key,version,account_access_version,storage_authorization_version,photo_authorization_version,verified_at,private_direct)
        VALUES($1,$2,$3,'post_attachment','ready','image/png',64,$4,'image/webp',32,$5,8,4,$6,2,1,1,1,clock_timestamp(),true)`,
        [id,accounts[index],intent,'a'.repeat(64),'b'.repeat(64),marker+'/'+id])
    }
    await pool.query('UPDATE media_account_write_gates SET erased_at=clock_timestamp(),request_id=$2 WHERE account_id=$1',[accounts[1],randomUUID()])
    await assert.rejects(pool.query('UPDATE media_objects SET private_recovery_blocked=true,width=9 WHERE id=$1',[direct[1]]),{code:'42501'})
    await assert.rejects(pool.query('UPDATE media_objects SET private_direct=true WHERE id=$1',[ids[0].media]),{code:'42501'})
    const beforeCases=(await pool.query('SELECT * FROM media_moderation_cases ORDER BY id')).rows,beforeMedia=(await pool.query('SELECT * FROM media_objects ORDER BY id')).rows
    // Exercise the policy's real SQL and row digests against this schema. Other
    // policy metadata has its own Docker/PostgreSQL 16 integration coverage.
    const runtime={
      async query(_target,sql){
        if(sql.includes('SELECT n.nspname AS schema,c.relname AS name,c.relkind AS kind'))return(await pool.query("SELECT tablename AS name FROM pg_tables WHERE schemaname=$1 ORDER BY tablename",[schema])).rows.map(row=>({schema:'public',name:row.name,kind:'r'}))
        if(sql.includes('AS records')){
          const tables=(await pool.query('SELECT tablename FROM pg_tables WHERE schemaname=$1 ORDER BY tablename',[schema])).rows
          return Promise.all(tables.map(async({tablename})=>({name:'public.'+tablename,records:(await pool.query('SELECT row_to_json(r)::text AS record FROM '+tablename+' r')).rows.map(row=>row.record)})))
        }
        if(sql.includes('AS usable_uploads')||sql.includes('AS executable_person_voices')||sql.includes('AS executable_media_moderation')||sql.includes('private_recovery_blocked'))return(await pool.query(sql.replaceAll('public.',schema+'.'))).rows
        return[]
      },
      async sql(_target,sql){await pool.query(sql.replaceAll('public.',schema+'.'))},
    },target={domain:'media',kind:'target',runId:'isolated-review-recovery'},before=await capture(runtime,target),proof=await quarantine(runtime,target),after=await capture(runtime,target)
    assert.equal(proof.assertions.mediaModerationBlocked,true)
    assert.equal(proof.assertions.privateMediaBlocked,true)
    assert.deepEqual(before.core,after.core)
    assert.deepEqual((await pool.query('SELECT * FROM media_moderation_cases ORDER BY id')).rows,beforeCases.map(row=>({...row,recovery_blocked:true})))
    assert.deepEqual((await pool.query('SELECT * FROM media_objects ORDER BY id')).rows,beforeMedia.map(row=>({...row,private_recovery_blocked:direct.includes(row.id)})))
    await assert.rejects(pool.query('UPDATE media_objects SET private_recovery_blocked=false WHERE id=$1',[direct[0]]),{code:'42501'})
    await assert.rejects(pool.query('UPDATE media_moderation_cases SET recovery_blocked=false WHERE id=$1',[ids[1].case]),{code:'42501'})
    assert.equal((await quarantine(runtime,target)).assertions.mediaModerationBlocked,true)
    assert.equal(JSON.stringify({before,after,proof}).includes(marker),false)

    const inSchema=sql=>sql.replaceAll("n.nspname='public'","n.nspname='"+schema+"'").replaceAll('"public".','"'+schema+'".')
    const replayRuntime={
      async query(_target,sql){
        const {rows}=await pool.query(inSchema(sql))
        return sql.includes('AS "foreignKeys"')?rows.map(row=>({...row,schema:'public',foreignKeys:row.foreignKeys.map(fk=>({...fk,parentSchema:'public'}))})):rows
      },
      async sql(_target,sql){await pool.query(inSchema(sql))},
      async assertIsolatedTarget(candidate){
        assert.equal(candidate,target)
        assert.equal((await pool.query('SELECT current_schema() AS name')).rows[0].name,schema)
      },
    }
    const checkpoint=await captureSecurityReplay(replayRuntime,target)
    assert.equal(JSON.stringify(checkpoint).includes(marker),false)
    const replay=await replaySecurity(replayRuntime,target,checkpoint,{deletedAccounts:[accounts[1]]})
    assert.equal(replay.foreignReferencesClosed,true)
    const replayed=await captureSecurityReplay(replayRuntime,target)
    for(const name of ['media_moderation_cases','media_moderation_commands','media_moderation_audit']){
      const previous=checkpoint.tables.find(table=>table.name===name),current=replayed.tables.find(table=>table.name===name)
      assert(previous.rows.some(row=>row.accountId===accounts[1]))
      assert.deepEqual(previous.safeRows,[])
      assert.deepEqual(current.rows,previous.rows.filter(row=>row.accountId===accounts[0]))
    }
  }finally{
    await pool.end()
    await admin.query('DROP SCHEMA '+schema+' CASCADE')
    await admin.end()
  }
})
