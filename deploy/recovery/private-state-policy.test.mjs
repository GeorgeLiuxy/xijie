import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { capture, quarantine } from './policy.mjs'
import { captureSecurityReplay, replaySecurity, validateReplayDomain } from './security-replay.mjs'

const push = ['chat_push_deliveries', 'chat_push_commands', 'chat_push_bindings', 'chat_push_worker']
const target = { domain:'conversations', kind:'target', runId:randomUUID() }
const account = randomUUID()
const privateValue = 'PRIVATE_DEVICE_OR_KEEPSAKE'

function fixture(names, { survivor, migration } = {}) {
  const present = new Set(names)
  const runtime = {
    async assertIsolatedTarget(t) {
      assert.equal(t.kind, 'target')
      assert.ok(t.runId)
    },
    async query(t, sql) {
      if (sql.includes('FROM pg_class c JOIN pg_namespace') && sql.includes('c.relkind AS kind'))
        return names.map(name => ({
          schema:'public', name, kind:'r', pk:['account_id'],
          columns:[{ name:'account_id', generated:false }], foreignKeys:[],
        }))
      if (sql.includes('AS records')) {
        return names.map(name => {
          const row = name.endsWith('_schema_migrations') ? { name:migration } : { digest:'f'.repeat(64) }
          if (push.includes(name) || name === 'person_keepsakes') {
            const select = sql.split(' UNION ALL ').find(s => s.includes("'public." + name + "'"))
            assert.match(select, /jsonb_agg\(jsonb_build_object\('digest',encode\(sha256\(convert_to\(to_jsonb\(r\)::text/)
          }
          return { name:'public.' + name, records:present.has(name) ? [JSON.stringify(row)] : [] }
        })
      }
      if (sql.includes('AS executable_jobs')) return [{ executable_jobs:'0' }]
      if (sql.includes('AS restored_worker_presence')) return [{ restored_worker_presence:present.has('conversation_worker_presence')?'1':'0' }]
      if (sql.includes('AS restored_chat_push_rows')) {
        for (const name of push) assert.ok(sql.includes('FROM public.' + name + ')'))
        return [{ restored_chat_push_rows:String(push.filter(name => present.has(name)).length) }]
      }
      if (sql.includes('AS dangling_references')) return [{ dangling_references:'0' }]
      if (sql.includes('AS stale')) return [...push,'conversation_worker_presence'].some(name => present.has(name) && sql.includes('"' + name + '"')) ? [{ stale:1 }] : []
      if (sql.includes(' AS key,')) {
        assert.doesNotMatch(sql, /chat_push_/)
        if (sql.includes('"person_keepsakes"') && present.has('person_keepsakes'))
          return [{ key:[account], accountId:account, hash:'f'.repeat(64) }]
      }
      assert.doesNotMatch(sql, /SELECT to_jsonb\(r\) AS value/)
      return []
    },
    async sql(t, sql) {
      assert.equal(t.kind, 'target')
      for (const name of names) {
        if (name === survivor) continue
        if (sql.includes('DELETE FROM "public"."' + name + '"') || sql.includes('DELETE FROM public.' + name))
          present.delete(name)
      }
    },
    async json(t, sql) {
      assert.match(sql, /AS reductions FROM updated/)
      await this.sql(t, sql)
      return []
    },
  }
  return { runtime, present }
}

test('People 013 preserves current keepsakes, rejects injected content and prunes stale or erased snapshots', async () => {
  const people = { ...target, domain:'people' }
  for (const change of ['unchanged','updated','erased']) {
    const { runtime, present } = fixture(['persons','person_drafts','person_keepsakes'])
    const baseline = await captureSecurityReplay(runtime, people)
    const latest = structuredClone(baseline)
    const keepsakes = latest.tables.find(t => t.name === 'person_keepsakes')
    assert.deepEqual(keepsakes.safeRows, [])
    keepsakes.safeRows.push({ account_id:account, custom:[privateValue] })
    assert.throws(() => validateReplayDomain(latest), /private keepsakes/)
    keepsakes.safeRows = []
    if (change === 'updated') keepsakes.rows[0].hash = '0'.repeat(64)
    await replaySecurity(runtime, people, latest, { baseline, deletedAccounts:change === 'erased' ? [account] : [] })
    assert.equal(present.has('person_keepsakes'), change === 'unchanged')
    const snapshot = await capture(runtime, people)
    assert.ok(snapshot.core.some(row => row.name === 'public.person_keepsakes'))
  }
  const incomplete = fixture(['persons','person_drafts','people_schema_migrations'], { migration:'013_person_keepsakes.sql' })
  await assert.rejects(quarantine(incomplete.runtime, people), /missing: person_keepsakes/)
})

test('People rejects an incorrect owner, unverified source or changed reduction result', async () => {
  const people = { ...target, domain:'people' }
  const { runtime } = fixture(['persons','person_drafts','person_keepsakes'])
  const baseline = await captureSecurityReplay(runtime, people)
  const crossed = structuredClone(baseline)
  crossed.tables.find(t=>t.name==='person_keepsakes').rows[0].accountId=randomUUID()
  assert.throws(()=>validateReplayDomain(crossed), /keepsake owner metadata/)
  const reduction={ account, previous:'f'.repeat(64), expected:'d'.repeat(64) }
  for (const invalid of [{previous:'a'.repeat(64)}, {account:randomUUID()}, {expected:'bogus'}]) {
    runtime.json=async()=>[{...reduction,...invalid}]
    await assert.rejects(replaySecurity(runtime,people,baseline,{baseline}), /reduction lacks/)
  }
  runtime.json=async()=>[reduction]
  await assert.rejects(replaySecurity(runtime,people,baseline,{baseline}), /reduction differs/)
})

test('Conversations 028 never replays push keys, devices, worker readiness or outstanding notifications', async () => {
  for (const survivor of [undefined, ...push]) {
    const { runtime, present } = fixture(push, { survivor })
    const baseline = await captureSecurityReplay(runtime, target)
    for (const table of baseline.tables) {
      assert.deepEqual(table.rows, [])
      assert.deepEqual(table.safeRows, [])
      table.safeRows.push({ account_id:account })
      assert.throws(() => validateReplayDomain(baseline), /chat push checkpoint/)
      table.safeRows = []
      table.rows.push({ key:[privateValue], hash:'a'.repeat(64) })
      assert.throws(() => validateReplayDomain(baseline), /chat push checkpoint/)
      table.rows = []
    }
    const replay = replaySecurity(runtime, target, baseline, { baseline })
    if (survivor) await assert.rejects(replay, /chat push state survived/)
    else {
      await replay
      assert.equal(present.size, 0)
    }
  }
  await assert.rejects(captureSecurityReplay(fixture(push.slice(1)).runtime, target), /chat push schema is incomplete/)
})

test('Conversations quarantine clears all four push tables even on legacy checkpoints and refuses incomplete migrations', async () => {
  const core = ['generation_jobs','messages','conversations']
  const { runtime, present } = fixture([...core, ...push])
  for (let i=0; i<2; i++) {
    const proof = await quarantine(runtime, target)
    assert.equal(proof.assertions.chatPushCleared, true)
    assert.deepEqual([...present], core)
  }
  for (const survivor of push)
    await assert.rejects(quarantine(fixture([...core, ...push], { survivor }).runtime, target), /assertions failed/)
  await assert.rejects(quarantine(fixture([...core, ...push.slice(1)]).runtime, target), /missing: chat_push_deliveries/)
  const incomplete = fixture([...core,'conversations_schema_migrations'], { migration:'028_chat_push.sql' })
  await assert.rejects(quarantine(incomplete.runtime, target), /missing: chat_push_deliveries/)
  assert.equal((await quarantine(fixture(core).runtime, target)).assertions.chatPushCleared, undefined)
  await assert.rejects(quarantine(runtime, { ...target, kind:'source' }), /owned isolated/)
})

test('Conversations 029 does not restore service availability from another instance', async () => {
  const worker = 'conversation_worker_presence'
  const core = ['generation_jobs','messages','conversations']
  for (const survivor of [undefined,worker]) {
    const { runtime, present } = fixture([worker],{survivor})
    const baseline = await captureSecurityReplay(runtime,target)
    const table = baseline.tables[0]
    assert.deepEqual(table.rows,[])
    table.safeRows.push({purpose:'encounters'})
    assert.throws(()=>validateReplayDomain(baseline),/worker presence checkpoint/)
    table.safeRows=[]
    const replay = replaySecurity(runtime,target,baseline,{baseline})
    if (survivor) await assert.rejects(replay,/worker presence survived/)
    else { await replay; assert.equal(present.size,0) }
  }
  const normal = fixture([...core,worker])
  assert.equal((await quarantine(normal.runtime,target)).assertions.workerPresenceCleared,true)
  await assert.rejects(quarantine(fixture([...core,worker],{survivor:worker}).runtime,target),/assertions failed/)
  await assert.rejects(quarantine(fixture([...core,'conversations_schema_migrations'],{migration:'029_worker_presence.sql'}).runtime,target),/missing: conversation_worker_presence/)
})
