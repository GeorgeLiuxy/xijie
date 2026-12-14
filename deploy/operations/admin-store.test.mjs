import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { openAdminStore } from './admin-store.mjs'

const source = '192.0.2.42'
const secret = () => randomBytes(24).toString('base64url')
const minute = 60000
const lost = {status:401}

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(),'elynear-staff-'))
  const file = join(dir,'admin.sqlite')
  let now = Date.parse('2026-12-09T05:00:00Z')
  const clock = () => now
  let store = openAdminStore(file, clock)
  t.after(async () => { store.close(); await rm(dir,{recursive:true,force:true}) })
  return {
    dir, file, get db(){ return store }, advance:ms=>{now+=ms},
    restart(){ store.close(); store = openAdminStore(file, clock) },
  }
}

test('concurrent bootstrap commands cannot overwrite the first owner', async t => {
  const {db,file} = await setup(t)
  const other = openAdminStore(file)
  try {
    const keys = [secret(), secret()]
    const results = await Promise.allSettled([db.bootstrap('alice',keys[0]),other.bootstrap('alice',keys[1])])
    const winner = results.findIndex(r=>r.status==='fulfilled')
    assert.notEqual(winner,-1)
    assert.equal(results[1-winner].reason.status,409)
    assert.equal((await db.login('alice',keys[winner],source)).role,'owner')
    await assert.rejects(db.login('alice',keys[1-winner],source),lost)
  } finally { other.close() }
})

test('CLI requires a valid initial owner, keeps one active owner and revokes a reset account', async t => {
  const {db} = await setup(t), pass = secret()
  await assert.rejects(db.provision('staff','viewer',pass), {status:409})
  for (const args of [['ab','owner',pass],['a b','owner',pass],['staff','admin',pass],
    ['staff','owner',' '.repeat(20)],['staff','owner','x'.repeat(13)],['staff','owner',pass+'\r'],
    ['staff','owner','a'.repeat(129)]]) {
    await assert.rejects(db.provision(...args), {status:400})
  }
  await db.provision('Team.Owner','owner',pass)
  const first = await db.login('TEAM.OWNER',pass,source)
  assert.equal(first.username,'team.owner')
  await assert.rejects(db.provision('team.owner','viewer',secret()), {status:409})
  assert.throws(()=>db.disable('TEAM.OWNER'), {status:409})
  assert.equal(db.session(first.token).role,'owner')
  await db.provision('another','owner',secret())
  const next = secret()
  await db.provision('team.owner','viewer',next)
  assert.throws(()=>db.session(first.token),lost)
  await assert.rejects(db.login('team.owner',pass,source),lost)
  const second = await db.login('team.owner',next,source)
  assert.equal(second.role,'viewer')
  db.disable('team.owner')
  assert.throws(()=>db.record(second.token,'orders','success'),lost)
  assert.throws(()=>db.disable('another'),{status:409})
  const generic = {status:401,message:'账号或密码不正确。'}
  await assert.rejects(db.login('team.owner',next,source),generic)
  await assert.rejects(db.login('missing',next,source),generic)
  await assert.rejects(db.login('another',next,source),generic)
})

test('staff credentials are salted, sessions and CSRF are bound, audit is restricted and redacted', async t => {
  const state = await setup(t), pass = secret()
  await state.db.provision('ops','owner',pass)
  await state.db.provision('reader','viewer',pass)
  const owner = await state.db.login('ops',pass,source)
  const reader = await state.db.login('reader',pass,source)
  state.restart()
  const {db} = state
  assert.deepEqual(db.requireCsrf(owner.token,owner.csrf),{username:'ops',role:'owner',csrf:owner.csrf})
  for (const token of ['', null, owner.csrf, 'a'.repeat(43)]) assert.throws(()=>db.session(token),lost)
  for (const value of [null,reader.csrf,owner.token,undefined,'']) {
    assert.throws(()=>db.requireCsrf(owner.token,value),{status:403})
  }
  db.record(reader.token,'users','success')
  db.record(reader.token,'orders','failed')
  assert.throws(()=>db.record(reader.token,pass,'failed'),{status:400})
  assert.throws(()=>db.record(reader.token,'users',reader.token),{status:400})
  assert.throws(()=>db.audit(reader.token),{status:403})
  db.logout(reader.token)
  assert.throws(()=>db.session(reader.token),lost)
  const {rows} = db.audit(owner.token)
  assert.deepEqual(rows.slice(0,5).map(r=>[r.username,r.action,r.result]),[
    ['ops','audit','success'], ['reader','logout','success'], ['reader','audit','denied'],
    ['reader','orders','failed'], ['reader','users','success'],
  ])
  const inspect = new DatabaseSync(state.file,{readOnly:true})
  try {
    const credentials = inspect.prepare('SELECT salt,verifier FROM staff').all()
    assert.notDeepEqual(credentials[0].salt, credentials[1].salt)
    assert.notDeepEqual(credentials[0].verifier, credentials[1].verifier)
  } finally { inspect.close() }
  for (const name of await readdir(state.dir)) {
    const data = await readFile(join(state.dir,name))
    for (const value of [pass,source,reader.token,owner.token,owner.csrf,reader.csrf]) {
      assert.equal(data.includes(value),false,'credential appeared on disk')
    }
  }
})

test('password change verifies the current secret and rotates every active session', async t => {
  const {db} = await setup(t), old = secret(), next = secret()
  await db.provision('alice','owner',old)
  const a = await db.login('alice',old,source), b = await db.login('alice',old,source)
  await assert.rejects(db.password(a.token,old,old),{status:400})
  await assert.rejects(db.password(a.token,'bad',next),{status:403})
  const rotated = await db.password(a.token,old,next)
  for (const oldSession of [a,b]) assert.throws(()=>db.session(oldSession.token),lost)
  assert.throws(()=>db.requireCsrf(rotated.token,a.csrf),{status:403})
  assert.equal(db.session(rotated.token).username,'alice')
  await assert.rejects(db.login('alice',old,source),lost)
  assert.equal((await db.login('alice',next,source)).role,'owner')
})

test('revocation during asynchronous verification blocks stale login and stale password writes', async t => {
  const {db} = await setup(t), pass = secret()
  await db.provision('owner','owner',secret())
  await db.provision('alice','viewer',pass)
  const a = await db.login('alice',pass,source)
  const pendingLogin = db.login('alice',pass,source)
  const pendingChange = db.password(a.token,pass,secret())
  db.disable('alice')
  await Promise.all([assert.rejects(pendingLogin,lost),assert.rejects(pendingChange,lost)])
  await assert.rejects(db.login('alice',pass,source),lost)
})

test('inactive and absolute expiry are enforced on recheck, including a query already in flight', async t => {
  const {db,advance} = await setup(t), pass = secret()
  await db.provision('alice','owner',pass)
  const a = await db.login('alice',pass,source)
  advance(30*minute)
  assert.throws(()=>db.record(a.token,'users','success'),lost)
  const b = await db.login('alice',pass,source)
  for (let i=0; i<23; i++) {
    advance(20*minute)
    assert.equal(db.session(b.token).username,'alice')
  }
  advance(20*minute)
  assert.throws(()=>db.audit(b.token),lost)
})

test('a rolling failure budget survives restart, covers unknown users, and releases after the window', async t => {
  const state = await setup(t), pass = secret()
  await state.db.provision('alice','owner',pass)
  for (let i=0; i<8; i++) await assert.rejects(state.db.login('alice',secret(),'192.0.2.'+i),lost)
  state.restart()
  for(let i=0; i<5; i++) await assert.rejects(state.db.login('Alice',pass,source),{status:429})
  state.advance(15*minute)
  const a = await state.db.login('alice',pass,source)
  assert.equal(state.db.audit(a.token).rows.filter(row=>row.result==='limited').length,1)
  // Model failures from 30 other names at the same source, then exercise
  // the public login API which must consult the source budget first.
  const fixture = new DatabaseSync(state.file)
  try {
    await assert.rejects(state.db.login('absent',pass,source),lost)
    fixture.exec('WITH RECURSIVE r(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM r WHERE n<29) '+
      'INSERT INTO staff_attempts SELECT n,n,source_hash,at FROM r CROSS JOIN staff_attempts')
  } finally { fixture.close() }
  await assert.rejects(state.db.login('unknown',pass,source),{status:429})
  await assert.rejects(state.db.login('alice',pass,source),{status:429})
  await assert.rejects(state.db.login('unknown',pass,'192.0.2.200'),lost)
})
