import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import pg from 'pg'
import { textModel } from '../../../runtime/managed-text.mjs'
import { ConsentStore } from '../dist/consent-store.js'
import { IdentityStore } from '../dist/store.js'
import { ModelExecutionStore, conversationModelAvailability, directChatModelAvailable } from '../dist/model-execution.js'

test('managed text is fail-closed, text-only, consent-checked and atomically limited across accounts', async t => {
  const connectionString = process.env.XIJIE_TEST_DATABASE_URL
  assert.ok(connectionString, 'Isolated database required')
  const schema = 'managed_text_'+randomUUID().replaceAll('-','')
  const admin = new pg.Pool({connectionString})
  const pool = new pg.Pool({connectionString,options:'-c search_path='+schema})
  const dir = await mkdtemp(join(tmpdir(),'managed-text-test-')), file = join(dir,'ready.json')
  const settings = { NODE_ENV:'production', ELYNEAR_TEXT_POLICY_FILE:file, MODEL_EXECUTION_ENABLED:'true',
    MODEL_PRODUCTION_APPROVED:'true', MODEL_ALLOWED_ACCOUNT_IDS:'*', MODEL_MAX_CONCURRENT:'4' }
  const old = Object.fromEntries(Object.keys(settings).map(k=>[k,process.env[k]]))
  t.after(async () => {
    for (const [k,v] of Object.entries(old)) v===undefined ? delete process.env[k] : process.env[k]=v
    await rm(dir,{recursive:true,force:true})
    await pool.end()
    try {await admin.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE')} finally {await admin.end()}
  })
  await admin.query('CREATE SCHEMA '+schema)
  const db = new URL('../db/',import.meta.url)
  for (const name of (await readdir(db)).filter(n=>/^\d+_.*\.sql$/.test(n)).sort())
    await pool.query(await readFile(new URL(name,db),'utf8'))
  const consents = new ConsentStore(pool,new IdentityStore(pool))
  const store = new ModelExecutionStore(pool,consents)
  const [a,b,c] = Array.from({length:3}, () => 'f' + randomUUID().slice(1))
  const grant = async (id,purpose,decision='grant') => {
    await pool.query(`INSERT INTO consent_events(account_id,purpose,policy_id,policy_version,decision,authorization_version,idempotency_key,request_fingerprint,notice_authorization_version)
      SELECT $1,kind,id,version,$3,1+COALESCE((SELECT authorization_version FROM current_consents WHERE account_id=$1 AND purpose=$2),0),
        $4,'synthetic',CASE WHEN kind='privacy_notice' OR $3='revoke' THEN NULL ELSE 1 END
      FROM policy_versions WHERE kind=$2 ORDER BY version DESC LIMIT 1`,[id,purpose,decision,randomUUID()])
    await pool.query(`INSERT INTO current_consents(account_id,purpose,authorization_version,updated_at) VALUES($1,$2,1,clock_timestamp())
      ON CONFLICT(account_id,purpose) DO UPDATE SET authorization_version=current_consents.authorization_version+1,updated_at=clock_timestamp()`,[id,purpose])
  }
  for (const id of [a,b,c]) {
    await pool.query('INSERT INTO accounts(id,registered_at,updated_at) VALUES($1,clock_timestamp(),clock_timestamp())',[id])
    await grant(id,'privacy_notice','acknowledge')
    await grant(id,'private_story_storage')
    await grant(id,'ai_text_processing',id===a?'grant_direct_chat':'grant')
  }
  Object.assign(process.env,settings)
  const active = {revision:randomUUID(),model:textModel,activatedAt:Date.now()-1000,accounts:[a],dailyLimit:2,dailyTotal:3}
  const publish = overrides=>writeFile(file,JSON.stringify({...active,timestamp:Date.now(),...overrides}),{mode:0o600})
  const input = (accountId,purpose='text_reply')=>({accountId,purpose,attemptId:randomUUID(),jobId:randomUUID()})
  const claim = request=>store.claim('conversations',request)
  const unavailable = {code:'MODEL_EXECUTION_UNAVAILABLE'}, exceeded = {code:'MODEL_BUDGET_EXCEEDED'}
  assert.equal(directChatModelAvailable(a),false)
  await assert.rejects(claim(input(a)),unavailable)
  await publish({timestamp:Date.now()-30000,activatedAt:Date.now()-60000})
  assert.equal(directChatModelAvailable(a),false)
  await publish({})
  assert.deepEqual(conversationModelAvailability(a,true),{directChatModelAvailable:true,
    worldActionModelAvailable:false,voiceCallModelAvailable:false,letterReplyModelAvailable:false,
    gatherReplyModelAvailable:false,storyBranchModelAvailable:false,photoReplyModelAvailable:false,
    offlineLifeModelAvailable:false,directChatModelActivatedAt:active.activatedAt})
  assert.equal(directChatModelAvailable(b),false)
  await assert.rejects(claim(input(b)),unavailable)
  await assert.rejects(claim(input(a)),{code:'AI_PERMISSION_REQUIRED'})
  for (const id of [a,b,c]) await grant(id,'production_model_execution')
  await publish({accounts:['*']})
  await assert.rejects(claim(input(b,'world_action')),unavailable)
  await assert.rejects(claim(input(b,'voice_call')),unavailable)
  assert.deepEqual(await store.eligible('memories','automatic_memory'),{items:[],nextCursor:null})
  const first=input(a)
  await claim(first)
  await assert.rejects(claim(first),{code:'MODEL_ATTEMPT_ALREADY_CLAIMED'})
  await publish({accounts:['*'],revision:randomUUID()})
  assert.deepEqual(await store.finish('conversations',first.attemptId,true),{allowed:false})
  const next=input(a)
  await claim(next)
  assert.deepEqual(await store.finish('conversations',next.attemptId,true),{allowed:true})
  await assert.rejects(claim(input(a)),exceeded)
  const results=await Promise.allSettled([claim(input(b)),claim(input(c))])
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1)
  assert.equal(results.find(r=>r.status==='rejected').reason.code,exceeded.code)
  const winner=results.find(r=>r.status==='fulfilled').value
  await rm(file)
  assert.deepEqual(await store.finish('conversations',winner.id,true),{allowed:false})
  assert.equal((await pool.query('SELECT sum(attempts)::int AS n FROM model_execution_days')).rows[0].n,3)
  assert.equal((await pool.query('SELECT attempts FROM model_text_execution_days')).rows[0].attempts,3)
  // Account erasure intentionally removes all per-user model records.
  await pool.query('DELETE FROM model_executions WHERE account_id=$1',[a])
  await pool.query('DELETE FROM model_execution_days WHERE account_id=$1',[a])
  await publish({accounts:['*'],revision:randomUUID()})
  await assert.rejects(claim(input(c)),exceeded)
  await pool.query('UPDATE model_text_execution_days SET utc_day=utc_day-1')
  await pool.query('UPDATE model_execution_days SET utc_day=utc_day-1')
  await claim(input(c))
  assert.deepEqual((await pool.query('SELECT attempts FROM model_text_execution_days ORDER BY utc_day')).rows,[{attempts:3},{attempts:1}])

  const memoryFile=join(dir,'memory.json')
  const oldMemory=process.env.ELYNEAR_MEMORY_POLICY_FILE
  process.env.ELYNEAR_MEMORY_POLICY_FILE=memoryFile
  t.after(()=>{if(oldMemory===undefined)delete process.env.ELYNEAR_MEMORY_POLICY_FILE;else process.env.ELYNEAR_MEMORY_POLICY_FILE=oldMemory})
  const memory={model:'gpt-4.1-mini',accounts:[a,b,c],dailyLimit:1,dailyTotal:1,revision:randomUUID(),activatedAt:Date.now()-100}
  const saveMemory=()=>writeFile(memoryFile,JSON.stringify({...memory,timestamp:Date.now()}),{mode:0o600})
  const extract=id=>store.claim('memories',input(id,'automatic_memory'))
  await assert.rejects(extract(b),unavailable)
  await saveMemory()
  await assert.rejects(extract(a),{code:'AI_PERMISSION_REQUIRED'})
  const attempts=await Promise.allSettled([extract(b),extract(c)])
  assert.equal(attempts.filter(r=>r.status==='fulfilled').length,1)
  assert.equal(attempts.find(r=>r.status==='rejected').reason.code,exceeded.code)
  const held=attempts.find(r=>r.status==='fulfilled').value.id
  memory.revision=randomUUID()
  await saveMemory()
  assert.deepEqual(await store.finish('memories',held,true),{allowed:false})
  assert.deepEqual((await pool.query('SELECT attempts FROM model_memory_account_days')).rows,[{attempts:1}])
  assert.deepEqual((await pool.query('SELECT attempts FROM model_memory_execution_days')).rows,[{attempts:1}])
  assert.deepEqual((await pool.query('SELECT attempts FROM model_text_execution_days ORDER BY utc_day')).rows,[{attempts:3},{attempts:1}])

  await t.test('memory audience switches are independent of consent and daily budgets', async () => {
    const eligible = after => store.eligible('memories','automatic_memory',after)
    const switchAudience = async (scopeMode,accounts) => {
      Object.assign(memory,{scopeMode,accounts,revision:randomUUID(),dailyLimit:3,dailyTotal:3})
      await saveMemory()
    }
    // A heartbeat written before scopeMode existed still selects only its listed accounts.
    assert.deepEqual(await eligible(),{items:[b,c].sort(),nextCursor:null})
    await switchAudience('selected',[b])
    assert.deepEqual(await eligible(),{items:[b],nextCursor:null})
    await assert.rejects(extract(c),unavailable)

    const sampleId = n => '00000000-0000-4000-8000-'+String(n).padStart(12,'0')
    const sample = Array.from({length:103},(_,i)=>sampleId(i+1))
    await pool.query(`INSERT INTO accounts(id,registered_at,updated_at)
      SELECT id,clock_timestamp(),clock_timestamp() FROM unnest($1::uuid[]) AS id`,[sample])
    const noModelGrant=sample[100],noStorage=sample[101],restricted=sample[102]
    for (const id of [noModelGrant,noStorage,restricted]) {
      await grant(id,'privacy_notice','acknowledge')
      await grant(id,'ai_text_processing')
      if (id!==noStorage) await grant(id,'private_story_storage')
      if (id!==noModelGrant) await grant(id,'production_model_execution')
    }
    await pool.query("UPDATE accounts SET status='restricted' WHERE id=$1",[restricted])
    await switchAudience('all_authorized',[])
    const firstPage = await eligible()
    assert.deepEqual(firstPage,{items:[],nextCursor:sample[99]})
    assert.deepEqual(await eligible(firstPage.nextCursor),{items:[b,c].sort(),nextCursor:null})
    for (const id of [a,noModelGrant,noStorage,restricted])
      await assert.rejects(extract(id),{code:'AI_PERMISSION_REQUIRED'})
    const inFlight = await extract(c)
    await grant(c,'ai_text_processing','grant_direct_chat')
    assert.deepEqual(await eligible(firstPage.nextCursor),{items:[b],nextCursor:null})
    await assert.rejects(extract(c),{code:'AI_PERMISSION_REQUIRED'})
    assert.deepEqual(await store.finish('memories',inFlight.id,true),{allowed:false})

    await grant(c,'ai_text_processing')
    const beforeNarrowing = await extract(c)
    await switchAudience('selected',[b])
    assert.deepEqual(await store.finish('memories',beforeNarrowing.id,true),{allowed:false})
    assert.deepEqual(await eligible(),{items:[b],nextCursor:null})
    await assert.rejects(extract(c),unavailable)
    await assert.rejects(extract(b),exceeded)
    assert.deepEqual((await pool.query('SELECT attempts FROM model_memory_execution_days')).rows,[{attempts:3}])
  })

  await t.test('optional companion work shares the current direct chat budget and needs independent grants',async()=>{
    const scope={accounts:[b],letterReplyRevision:active.revision,offlineLifeRevision:active.revision}
    await publish({...scope,revision:randomUUID()})
    await assert.rejects(claim(input(b,'letter_reply')),unavailable)
    await assert.rejects(claim(input(b,'offline_life')),unavailable)
    await publish(scope)
    await assert.rejects(claim(input(a,'letter_reply')),unavailable)
    await assert.rejects(claim(input(b,'world_action')),unavailable)
    await assert.rejects(claim(input(b,'story_branch')),unavailable)
    await assert.rejects(claim(input(b,'voice_call')),unavailable)
    await assert.rejects(claim(input(b,'letter_reply')),{code:'AI_PERMISSION_REQUIRED'})
    await assert.rejects(claim(input(b,'offline_life')),{code:'AI_PERMISSION_REQUIRED'})
    for(const purpose of ['private_letter_storage','person_letter_replies','person_world_actions','person_offline_life'])
      await grant(b,purpose)
    const letter=await claim(input(b,'letter_reply'))
    await publish({...scope,letterReplyRevision:null})
    assert.deepEqual(await store.finish('conversations',letter.id,true),{allowed:false})
    const life=await claim(input(b,'offline_life'))
    assert.deepEqual(await store.finish('conversations',life.id,true),{allowed:true})
    await assert.rejects(claim(input(b)),exceeded)
    await publish({accounts:['*']})
    await assert.rejects(claim(input(c)),exceeded)
    assert.deepEqual((await pool.query('SELECT attempts FROM model_text_execution_days ORDER BY utc_day')).rows,[{attempts:3},{attempts:3}])
  })
  await t.test('managed voice needs explicit approval for this revision, current consent, dual scope and remaining shared limits',async t=>{
    const approved={VOICE_CALLS_ENABLED:'true',ELYNEAR_VOICE_CALL_REVISION:active.revision,
      MODEL_ALLOWED_ACCOUNT_IDS:[a,b].join(','),MODEL_ALLOWED_PURPOSES:'voice_call'}
    const prior=Object.fromEntries(Object.keys(approved).map(k=>[k,process.env[k]]))
    t.after(()=>{for(const [k,v] of Object.entries(prior))v===undefined?delete process.env[k]:process.env[k]=v})
    const voice=id=>claim(input(id,'voice_call'))
    const available=id=>conversationModelAvailability(id,true).voiceCallModelAvailable
    const scope={accounts:[a,c]}
    await publish(scope)
    Object.assign(process.env,approved)
    assert.equal(available(a),true)
    for(const id of [b,c]){
      assert.equal(available(id),false)
      await assert.rejects(voice(id),unavailable)
    }
    for(const [key,value] of [
      ['VOICE_CALLS_ENABLED','false'],['ELYNEAR_VOICE_CALL_REVISION',undefined],
      ['ELYNEAR_VOICE_CALL_REVISION',randomUUID()],['MODEL_ALLOWED_PURPOSES',undefined],
      ['MODEL_ALLOWED_PURPOSES','text_reply'],['MODEL_ALLOWED_PURPOSES','voice_call,invalid'],
      ['MODEL_EXECUTION_ENABLED','false'],['MODEL_PRODUCTION_APPROVED','false'],
      ['MODEL_ALLOWED_ACCOUNT_IDS',''],['MODEL_ALLOWED_ACCOUNT_IDS','invalid'],['ELYNEAR_TEXT_POLICY_FILE',undefined],
    ]){
      const original=process.env[key]
      try{
        if(value===undefined)delete process.env[key];else process.env[key]=value
        assert.equal(available(a),false,key)
        await assert.rejects(voice(a),unavailable)
        if(key!=='ELYNEAR_TEXT_POLICY_FILE')assert.equal(directChatModelAvailable(a),true)
      }finally{process.env[key]=original}
    }
    for(const overrides of [{revision:randomUUID()},{activatedAt:Date.now()-30000,timestamp:Date.now()-25000}]){
      await publish({...scope,...overrides})
      assert.equal(available(a),false)
      await assert.rejects(voice(a),unavailable)
    }
    await publish(scope)
    await assert.rejects(voice(a),{code:'AI_PERMISSION_REQUIRED'})
    await grant(a,'person_voice_calls')
    await grant(a,'production_model_execution','revoke')
    await assert.rejects(voice(a),{code:'AI_PERMISSION_REQUIRED'})
    await grant(a,'production_model_execution')
    await grant(a,'private_story_storage','revoke')
    await assert.rejects(voice(a),{code:'AI_PERMISSION_REQUIRED'})
    await grant(a,'private_story_storage')
    await assert.rejects(voice(a),exceeded)
    // Move only the isolated fixture counters to earlier dates.
    await pool.query('UPDATE model_text_execution_days SET utc_day=utc_day-10')
    await pool.query('UPDATE model_execution_days SET utc_day=utc_day-10')
    const first=await voice(a)
    process.env.MODEL_MAX_CONCURRENT='1'
    try{await assert.rejects(voice(a),exceeded)}finally{process.env.MODEL_MAX_CONCURRENT=settings.MODEL_MAX_CONCURRENT}
    await publish({...scope,revision:randomUUID()})
    assert.deepEqual(await store.finish('conversations',first.id,true),{allowed:false})
    await publish(scope)
    const second=await voice(a)
    await grant(a,'person_voice_calls','revoke')
    assert.deepEqual(await store.finish('conversations',second.id,true),{allowed:false})
    await assert.rejects(voice(a),{code:'AI_PERMISSION_REQUIRED'})
    await assert.rejects(claim(input(a)),exceeded)
    assert.deepEqual((await pool.query('SELECT attempts FROM model_text_execution_days ORDER BY utc_day DESC LIMIT 1')).rows,[{attempts:2}])
    await publish({accounts:['*']})
    await grant(b,'person_voice_calls')
    const text=await claim(input(c))
    assert.deepEqual(await store.finish('conversations',text.id,true),{allowed:true})
    await assert.rejects(voice(b),exceeded)
    assert.deepEqual((await pool.query('SELECT attempts FROM model_text_execution_days ORDER BY utc_day DESC LIMIT 1')).rows,[{attempts:3}])
  })
})
