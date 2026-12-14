import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {test} from 'node:test'
import {Pool} from 'pg'
import {observe} from '../dist/memory-pilot-observation.js'

test('pilot counts actual eligible returns and versioned recall on the same return',async t=>{
  const url=process.env.XIJIE_TEST_DATABASE_URL
  assert.ok(url,'Set XIJIE_TEST_DATABASE_URL to an integration database')
  const pool=new Pool({connectionString:url}),db=await pool.connect()
  t.after(async()=>{db.release(true);await pool.end()})
  await db.query(`CREATE TEMP TABLE generation_jobs(account_id uuid,conversation_id uuid,created_at timestamptz,
    memory_context_refs jsonb,state text,direct_chat_only boolean,conversation_kind text);
    CREATE TEMP TABLE messages(account_id uuid,conversation_id uuid,id uuid,version integer,
    created_at timestamptz,removed_at timestamptz,author_kind text)`)
  const accounts=Array.from({length:7},()=>randomUUID())
  const [week,day,early,mismatched,one,excluded,disabled]=accounts
  const activatedAt=Date.now()-30*86400000
  const at=hours=>new Date(activatedAt+hours*3600000)
  const conversations=new Map(accounts.map(id=>[id,randomUUID()]))
  async function source(account,hours=0,extra={}){
    const id=randomUUID()
    await db.query('INSERT INTO messages VALUES($1,$2,$3,1,$4,$5,$6)',
      [account,extra.room??conversations.get(account),id,at(hours),extra.removed?at(22):null,extra.author??'self'])
    return {kind:'automatic',sourceKind:'message',sourceId:id,sourceVersion:1}
  }
  async function reply(account,hours,refs=[],options={}){
    await db.query('INSERT INTO generation_jobs VALUES($1,$2,$3,$4::jsonb,$5,$6,$7)',
      [account,conversations.get(account),at(hours),JSON.stringify(refs),options.state??'succeeded',options.chatOnly??false,options.kind??'direct'])
  }
  for(const [account,hours] of [[week,168],[day,24],[excluded,190],[disabled,201]]){
    const ref=await source(account)
    await reply(account,0);await reply(account,hours,[ref,ref]);await reply(account,hours,[ref])
  }
  // Memory was already a week old on the first eligible chat. The later
  // weekly return had no references, so only the return can be counted.
  await reply(early,168,[await source(early)]);await reply(early,336)
  await reply(mismatched,0)
  const m=await source(mismatched)
  await reply(mismatched,168,[{...m,sourceVersion:2},{...m,sourceVersion:'oops'},
    {...m,sourceId:'malformed'},{...m,sourceKind:'profile'},{...m,kind:'cherished'},
    await source(excluded,0,{room:conversations.get(mismatched)}),await source(mismatched,0,{room:randomUUID()}),
    await source(mismatched,0,{removed:true}),await source(mismatched,0,{author:'persona'}),await source(mismatched,-1)])
  await reply(one,-24);await reply(one,0);await reply(one,23.999)
  await reply(one,24,[],{state:'failed'});await reply(one,25,[],{chatOnly:true});await reply(one,26,[],{kind:'gather'});await reply(one,900)
  const policy={accounts:[week,day,early,mismatched,one],revision:randomUUID(),activatedAt}
  const values=async scope=>{
    const {revision,generatedAt,...result}=await observe(db,{...policy,accounts:scope})
    assert.equal(revision,policy.revision);assert.ok(Number.isSafeInteger(generatedAt))
    return result
  }
  assert.deepEqual(await values(policy.accounts),{participants:5,returnedDay:4,returnedWeek:3,recalledDay:2,recalledWeek:1})
  assert.deepEqual(await values([one]),{participants:1,returnedDay:0,returnedWeek:0,recalledDay:0,recalledWeek:0})
  assert.deepEqual(await values([]),{participants:0,returnedDay:0,returnedWeek:0,recalledDay:0,recalledWeek:0})
  // Identity returns only current grants. An empty intermediate page may
  // still lead to eligible accounts, while excluded accounts have real jobs.
  const open={...policy,scopeMode:'all_authorized',accounts:[]}
  const allowed=[day,week].sort()
  const candidates=[randomUUID(),...allowed].sort()
  const seen=[]
  const pages=candidates.map((id,i)=>({items:allowed.includes(id)?[id]:[],nextCursor:i===2?null:id}))
  const loadPage=async after=>{
    assert.equal(after,seen.length?candidates[seen.length-1]:undefined)
    seen.push(after)
    return pages[seen.length-1]
  }
  const {revision,generatedAt,...totals}=await observe(db,open,loadPage,()=>true)
  assert.equal(revision,policy.revision);assert.ok(generatedAt>=activatedAt)
  assert.equal(seen.length,3)
  assert.deepEqual(totals,{participants:2,returnedDay:2,returnedWeek:1,recalledDay:2,recalledWeek:1})
  let current=true
  await assert.rejects(observe(db,open,async()=>{current=false;return {items:[week],nextCursor:null}},()=>current),/scope changed/)
  await assert.rejects(observe(db,open,async after=>{
    if (after) throw new Error('Identity unavailable')
    return {items:[day],nextCursor:day}
  },()=>true),/Identity unavailable/)
})
