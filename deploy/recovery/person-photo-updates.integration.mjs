import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { capture, quarantine } from './policy.mjs'
import { DockerRuntime, SOURCE_SPECS } from './runtime.mjs'
import { captureSecurityReplay, replaySecurity, validateReplayDomain } from './security-replay.mjs'

test('People 012 isolates unpublished photo changes and replays no private selection', { timeout: 180000 }, async () => {
  // Use a local image and synthetic archive identity. No live source or mapped ports.
  const runtime = new DockerRuntime(fileURLToPath(new URL('../../', import.meta.url)))
  const spec = SOURCE_SPECS.find(s => s.domain === 'people')
  const image = 'postgres:' + spec.major + '-alpine'
  const imageId = execFileSync('docker', ['image','inspect','--format','{{.Id}}',image], { encoding:'utf8' }).trim()
  const runId = 'photos-' + randomUUID()
  const target = await runtime.createTarget({ ...spec, image, imageId, id:randomBytes(32).toString('hex') }, runId)
  const query = sql => runtime.query(target, sql)
  const sql = statement => runtime.sql(target, statement)
  try {
    const db = new URL('../../backend/services/people/db/', import.meta.url)
    for (const file of (await readdir(db)).filter(name => /^\d+_.*\.sql$/.test(name)).sort()) {
      await sql(await readFile(new URL(file, db), 'utf8'))
    }
    const owner = randomUUID(), media = randomUUID(), erased = randomUUID()
    const drafts = Array.from({length:6}, () => randomUUID())
    const states = ['pending', 'pending', 'rejected', 'unavailable', 'pending', 'pending']
    await sql(states.map((state, i) => {
      const account = i===5 ? erased : owner
      return `INSERT INTO person_drafts(id,account_id,authorization_version,created_at,updated_at,expires_at)
        VALUES('${drafts[i]}','${account}',1,now(),now(),now()+interval '1 day');
        INSERT INTO person_photo_updates(account_id,draft_id,state,media_ids,story_version,photo_version,next_check)
        VALUES('${account}','${drafts[i]}','${state}','${state==='pending'?'{'+media+'}':'{}'}',1,2,now()+interval '${i===1?1:-1} day');`
    }).join('\n'))
    const baseline = await captureSecurityReplay(runtime, target)
    const changes = point => point.tables.find(t => t.name==='person_photo_updates')
    assert.deepEqual(changes(baseline).safeRows, [])
    assert.equal(changes(baseline).rows.length, states.length)
    const hostile = structuredClone(baseline)
    changes(hostile).safeRows.push({account_id:owner,state:'pending'})
    assert.throws(() => validateReplayDomain(hostile), /private photo selection/)
    const latest = structuredClone(baseline)
    changes(latest).rows = changes(latest).rows.filter(r => r.key[1]!==drafts[4])
    const replay = await replaySecurity(runtime, target, latest, { baseline, deletedAccounts:[erased] })
    assert.equal(replay.foreignReferencesClosed, true)
    const read = () => query('SELECT * FROM person_photo_updates ORDER BY draft_id')
    const retained = await read()
    assert.deepEqual(retained.map(r => r.draft_id), drafts.slice(0,4).sort())
    const before = await capture(runtime, target)
    assert.equal(before.security.resources.filter(r => r.kind==='person_photo_update').length, 4)
    assert(!JSON.stringify({baseline,before,replay}).includes(media))
    const proof = await quarantine(runtime, target)
    assert.equal(proof.assertions.photoUpdatesStopped, true)
    assert.deepEqual(await read(), retained.map(row => row.state==='pending'?{...row,next_check:'infinity'}:row))
    assert.deepEqual(await query("SELECT draft_id FROM person_photo_updates WHERE state='pending' AND next_check<=clock_timestamp()"), [])
    assert.deepEqual(await query('SELECT draft_id FROM person_draft_media'), [])
    assert.equal((await quarantine(runtime, target)).assertions.photoUpdatesStopped, true)
    // Rehearse a reviewed single-change release, without starting the worker.
    const current = retained.find(row => row.draft_id===drafts[0])
    const recheck = change => sql(`UPDATE person_photo_updates SET next_check=clock_timestamp()
      WHERE account_id='${owner}' AND draft_id='${current.draft_id}' AND change_id='${change}'
      AND state='pending' AND next_check='infinity' RETURNING draft_id`)
    assert.equal(await recheck(randomUUID()), '')
    assert.equal(await recheck(current.change_id), current.draft_id)
    assert.equal(await recheck(current.change_id), '')
    assert.deepEqual(await query("SELECT draft_id FROM person_photo_updates WHERE state='pending' AND next_check<=clock_timestamp()"), [{draft_id:current.draft_id}])
    assert.deepEqual(await query('SELECT draft_id FROM person_draft_media'), [])
    await sql('CREATE TABLE unreviewed_photo_changes(id uuid PRIMARY KEY)')
    await assert.rejects(captureSecurityReplay(runtime, target), /unsupported table/)
  } finally {
    await runtime.remove(target, runId)
  }
})
