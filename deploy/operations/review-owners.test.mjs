import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, linkSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID, randomBytes } from 'node:crypto'
import { openAdminStore } from './admin-store.mjs'
import { startAdmin } from './admin-server.mjs'
import { reviewOwners } from './review-owners.mjs'

const token = () => randomBytes(32).toString('hex')
function sandbox(t) {
  const dir = mkdtempSync(join(tmpdir(), 'staff-review-'))
  t.after(() => rmSync(dir, {recursive:true, force:true}))
  const file = join(dir,'mapping')
  const write = value => writeFileSync(file, JSON.stringify(value), {mode:0o600})
  return {dir, file, write}
}

test('reviewer configuration requires a private regular file and unique scoped credentials', t => {
  const {file, write} = sandbox(t)
  const row = {username:'manager', reportsToken:token()}
  const invalid = /Invalid private review owner configuration/
  assert.equal(reviewOwners(undefined), undefined)
  for (const name of ['', 'mapping', file]) assert.throws(() => reviewOwners(name), invalid)
  for (const value of [null, {}, [], [null], [{username:'manager'}], [{...row, username:'Manager'}],
    [{...row, reportsToken:'x'}], [{...row, extra:'test'}], [row, {...row, reportsToken:token()}],
    [{...row, governanceToken:row.reportsToken}], [row,{username:'helper',governanceToken:row.reportsToken}]]) {
    write(value)
    assert.throws(() => reviewOwners(file), invalid)
  }
  write([row])
  assert.throws(() => reviewOwners(file, [row.reportsToken]), invalid)
  assert.equal(reviewOwners(file)('reportsToken')('manager'), row.reportsToken)
  if (process.platform !== 'win32') {
    chmodSync(file, 0o644)
    assert.throws(() => reviewOwners(file), invalid)
    chmodSync(file, 0o600)
    symlinkSync(file, file+'.link')
    assert.throws(() => reviewOwners(file+'.link'), invalid)
    linkSync(file, file+'.second')
    assert.throws(() => reviewOwners(file), invalid)
  }
})

test('staff sessions select two independent reviewers and never fall back to shared credentials', async t => {
  const {dir, file:reviewOwnersFile, write} = sandbox(t)
  const file = join(dir,'staff.sqlite'), password = randomUUID()
  const first = {username:'manager',reportsToken:token(),governanceToken:token()}
  const second = {username:'other',reportsToken:token(),governanceToken:token()}
  const partial = {username:'partial',reportsToken:token()}
  write([first, second, partial, {username:'reader', reportsToken:token()}])
  const store = openAdminStore(file)
  try {
    await store.bootstrap('manager', password)
    for (const name of ['other','partial','unmapped','reader'])
      await store.provision(name, name==='reader'?'viewer':'owner', password)
  } finally { store.close() }
  const createdAt = new Date().toISOString(), id = randomUUID()
  const report = {id, subjectType:'post', reason:'privacy', status:'open', version:1, sourceVersion:2,
    createdAt, appealOf:randomUUID(), recoveryBlocked:false}
  const sanction = {id, sourceType:'image', sourceId:randomUUID(), action:'warning', reason:'合成测试',
    status:'appealed', version:2, createdAt, expiresAt:null, appealNote:'仅授权复核员可见',
    appealDecision:null, resolutionReason:null}
  const calls = []
  const upstream = scope => async (url, opts) => {
    const actor = [first, second, partial].find(row => opts.headers.Authorization === 'Bearer '+row[scope])
    assert.ok(actor)
    calls.push([actor.username,scope])
    const flag = actor === first ? {needsAnotherReviewer:true} : {}
    if (url.endsWith('/evidence') || url.endsWith('/resolve'))
      return Response.json({error:{code:'INDEPENDENT_REVIEW_REQUIRED'}},{status:409})
    return Response.json(scope==='reportsToken' ? {data:[{...report,...flag}],meta:{nextCursor:null}} :
      {data:[{...sanction,...flag}],page:{nextCursor:null}})
  }
  const app = await startAdmin({file,reviewOwnersFile,reportsToken:token(),governanceToken:token(),
    reportsFetch:upstream('reportsToken'),governanceFetch:upstream('governanceToken')})
  const send = (path, data, headers={}) => fetch(app.url+'/admin/'+path, {method:'POST',
    headers:{origin:app.url,'content-type':'application/json',...headers},body:JSON.stringify(data)})
  const login = async username => {
    const res = await send('login', {username,password})
    assert.equal(res.status,200)
    return {cookie:res.headers.get('set-cookie').split(';')[0],'x-csrf-token':(await res.json()).csrf}
  }
  try {
    const a = await login('Manager'), b = await login('other'), c = await login('partial')
    const none = await login('unmapped'), reader = await login('reader')
    const reports = 'content-reports', gov = 'governance'
    const open = {action:'list',status:'open'}, pending = {action:'list',status:'appealed'}
    for (const [path, filter] of [[reports,open],[gov,pending]]) {
      for (const who of [none,reader]) assert.equal((await send(path,filter,who)).status,403)
      assert.equal((await send(path,{...filter,username:'other'},a)).status,400)
    }
    assert.equal((await send(gov,pending,c)).status,403)
    assert.equal(calls.length,0)
    for (const [who, name] of [[a,'manager'],[b,'other']]) {
      const list = await send(reports,open,who)
      assert.equal(list.status,200)
      assert.equal((await list.json()).data[0].needsAnotherReviewer, who===a?true:undefined)
      const queue = await send(gov,pending,who)
      assert.equal(queue.status,200)
      const row = (await queue.json()).data[0]
      assert.equal(row.appealNote,who===a?null:sanction.appealNote)
      assert.equal(row.needsAnotherReviewer,who===a?true:undefined)
      assert.deepEqual(calls.splice(0),[[name,'reportsToken'],[name,'governanceToken']])
    }
    for (const [path, data] of [[reports,{action:'evidence',id}],
      [gov,{action:'resolve',id,version:2,key:randomUUID(),decision:'accept',reason:'复核'}]]) {
      const denied = await send(path,data,a)
      assert.equal(denied.status,409)
      assert.match(await denied.text(),/另一位审核员/)
    }
    assert.equal((await send(reports,open,c)).status,200)
    const events = await (await fetch(app.url+'/admin/audit',{headers:a})).text()
    for (const privateValue of [sanction.appealNote,...[first,second].flatMap(r=>[r.reportsToken,r.governanceToken])])
      assert.equal(events.includes(privateValue),false)
  } finally { await app.close() }
})
