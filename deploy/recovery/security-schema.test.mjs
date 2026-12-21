import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { captureSecurityReplay, replaySecurity, validateReplayDomain } from './security-replay.mjs'
import { SOURCE_SPECS } from './runtime.mjs'

// Check reviewed names against the application's plain CREATE / DROP TABLE
// migrations. Never use migration discovery to authorize a live schema.
for (const { domain } of SOURCE_SPECS.filter(s => s.domain !== 'logto')) {
  test(domain + ' replay recognizes migrated tables and rejects unreviewed additions', async () => {
    const db = new URL('../../backend/services/' + domain + '/db/', import.meta.url)
    const names = new Set([domain + '_schema_migrations'])
    for (const file of (await readdir(db)).filter(n => /^\d+_.*\.sql$/.test(n)).sort()) {
      const sql = (await readFile(new URL(file, db), 'utf8')).replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, '')
      for (const [, action, name] of sql.matchAll(/\b(CREATE|DROP)\s+TABLE\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?(?:public\.)?([a-z_][a-z0-9_]*)/gi)) {
        if (action.toUpperCase() === 'CREATE') names.add(name)
        else names.delete(name)
      }
    }
    assert(names.size > 1)
    const runtime = {
      async query(_, sql) {
        if (!sql.includes('FROM pg_class c JOIN pg_namespace')) return []
        return [...names].map(name => ({
          schema:'public', name, kind:'r',
          pk:name==='person_keepsakes'?['account_id']:[], columns:[], foreignKeys:[],
        }))
      },
    }
    const snapshot = await captureSecurityReplay(runtime, { domain })
    assert.equal(snapshot.tables.length, names.size)
    names.add('unreviewed_table')
    await assert.rejects(captureSecurityReplay(runtime, { domain }), /unsupported table/)
  })
}

for (const [service,purpose,revision,total] of [
  ['conversations','text_reply','managedTextRevision','model_text_execution_days'],
  ['memories','automatic_memory','managedMemoryRevision','model_memory_execution_days'],
]) test(purpose+' recovery keeps spend monotonic and validates scoped policy metadata',async()=>{
  const spent={utc_day:'2026-12-10',attempts:4}
  const execution={id:randomUUID(),account_id:randomUUID(),job_id:randomUUID(),service,purpose,authorizations:{[revision]:randomUUID()}}
  const tables={[total]:spent,model_executions:execution}
  if(service==='memories')tables.model_memory_account_days={...spent,account_id:execution.account_id}
  const runtime={
    async assertIsolatedTarget(){},
    async query(_,sql){
      if(sql.includes('FROM pg_class c JOIN pg_namespace'))return Object.entries(tables).map(([name,row])=>({
        schema:'public',name,kind:'r',pk:name==='model_executions'?['id']:name==='model_memory_account_days'?['account_id','utc_day']:['utc_day'],
        columns:Object.keys(row).map(name=>({name,generated:false})),foreignKeys:[],
      }))
      const name=Object.keys(tables).find(key=>sql.includes('"'+key+'"'))
      return name && sql.startsWith('SELECT to_jsonb(r) AS value') ? [{value:structuredClone(tables[name])}] : []
    },
  }
  const target={domain:'identity',kind:'target',runId:randomUUID()}
  const baseline=await captureSecurityReplay(runtime,target)
  const changed=structuredClone(baseline)
  const aggregate=changed.tables.find(table=>table.name===total).safeRows[0]
  assert.deepEqual(aggregate,spent)
  aggregate.attempts--
  await assert.rejects(replaySecurity(runtime,target,changed,{baseline}),/model budget moved backwards/)
  aggregate.account_id=execution.account_id
  assert.throws(()=>validateReplayDomain(changed),/safe metadata shape/)
  delete aggregate.account_id
  aggregate.attempts++
  if(service==='memories'){
    const scoped=changed.tables.find(table=>table.name==='model_memory_account_days').safeRows[0]
    scoped.attempts--
    await assert.rejects(replaySecurity(runtime,target,changed,{baseline}),/model budget moved backwards/)
    scoped.attempts++
    scoped.account_id='not-a-uuid'
    assert.throws(()=>validateReplayDomain(changed),/model budget metadata/)
    scoped.account_id=execution.account_id
  }
  const attempt=changed.tables.find(table=>table.name==='model_executions').safeRows[0]
  attempt.authorizations[revision]='unexpected'
  assert.throws(()=>validateReplayDomain(changed),/model attempt metadata/)
  attempt.authorizations[revision]=randomUUID()
  attempt.purpose=service==='memories'?'memory_suggest':'letter_reply'
  assert.throws(()=>validateReplayDomain(changed),/model attempt metadata/)
})
