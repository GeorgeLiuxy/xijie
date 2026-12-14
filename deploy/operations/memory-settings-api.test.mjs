import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startAdmin } from './admin-server.mjs'
import { openAdminStore } from './admin-store.mjs'

test('only an owner with same-origin session and CSRF can dispatch scoped configuration, with redacted output and audit', async t => {
  const dir = mkdtempSync(join(tmpdir(),'ely-memory-settings-'))
  t.after(() => rmSync(dir,{recursive:true,force:true}))
  const socket = process.platform === 'win32' ? String.raw`\\.\pipe\ely-memory-`+randomUUID() : join(dir,'control.sock')
  const key = 'sk-'+randomBytes(25).toString('hex')
  const observationFile = join(dir,'observation.json')
  const previous = process.env.ELYNEAR_MEMORY_OBSERVATION_FILE
  process.env.ELYNEAR_MEMORY_OBSERVATION_FILE = observationFile
  t.after(() => {
    if (previous === undefined) delete process.env.ELYNEAR_MEMORY_OBSERVATION_FILE
    else process.env.ELYNEAR_MEMORY_OBSERVATION_FILE = previous
  })
  const account = randomUUID()
  let state = {revision:randomUUID(),enabled:false,configured:false,model:'gpt-4.1-mini',
    models:['gpt-4.1-mini','gpt-4.1-nano','gpt-4.1'],accounts:[],dailyLimit:5,dailyTotal:20}
  const calls = []
  const server = createServer(async (req,res) => {
    assert.equal(req.url,'/control')
    const parts = []
    for await (const part of req) parts.push(part)
    const input = JSON.parse(Buffer.concat(parts))
    calls.push(input.action)
    let error
    if (input.action !== 'status') {
      if (input.revision !== state.revision) error = 'stale'
      else if (input.action === 'configure') {
        if ('key' in input) assert.equal(input.key,key)
        const savedTrial = state.trialAccounts ?? state.accounts
        delete state.trialAccounts
        if (input.scopeMode === 'all_authorized') state.trialAccounts = savedTrial
        state = {...state,revision:randomUUID(),enabled:false,configured:true,
          scopeMode:input.scopeMode ?? 'selected',accounts:input.accounts}
      } else if (input.action === 'enable') {
        if ((state.scopeMode === 'all_authorized') !== (input.confirmAll === true)) error = 'scope'
        else state = {...state,revision:randomUUID(),enabled:true}
      }
    }
    res.end(JSON.stringify(error ? {error} : {...state,key,sourceText:'PRIVATE_SOURCE_TEXT'}))
  })
  await new Promise((resolve,reject) => server.listen(socket,resolve).once('error',reject))
  const file = join(dir,'staff.sqlite'), staff = openAdminStore(file), password = randomUUID()
  try {
    await staff.provision('tester','owner',password)
    await staff.provision('reader','viewer',password)
    const admin = await startAdmin({file,memorySocket:socket})
    try {
      const post = (name,data,headers={}) => fetch(admin.url+'/admin/'+name,{method:'POST',
        headers:{'content-type':'application/json',origin:admin.url,...headers},body:JSON.stringify(data)})
      async function login(username) {
        const r = await post('login',{username,password})
        return {cookie:r.headers.get('set-cookie').split(';')[0],'x-csrf-token':(await r.json()).csrf}
      }
      const owner = await login('tester'), viewer = await login('reader')
      async function submit(data,expected,headers=owner) {
        const r = await post('memory-settings',data,headers)
        const result = await r.text()
        assert.equal(r.status,expected,result)
        assert.equal(r.headers.get('cache-control'),'no-store')
        assert.ok(!result.includes(key) && !result.includes('PRIVATE_SOURCE_TEXT'))
        return JSON.parse(result)
      }
      const read = {action:'status'}
      await submit(read,401,{})
      await submit(read,403,viewer)
      await submit(read,403,{cookie:owner.cookie})
      await submit(read,403,{...owner,origin:'https://different.invalid'})
      assert.deepEqual(calls,[])
      const initial = await submit(read,200)
      assert.equal(initial.observation,null)
      assert.equal(initial.scopeMode,'selected')
      const config = {action:'configure',revision:initial.revision,key,model:initial.model,accounts:[account],dailyLimit:5,dailyTotal:20}
      for (const invalid of [{accounts:['*']},{accounts:[]},{accounts:[account,account]},{accounts:Array.from({length:51},()=>randomUUID())},
        {scopeMode:'all_authorized'},{scopeMode:'any',accounts:[]},{scopeMode:null},{confirmAll:true},
        {model:'https://elsewhere.invalid'},{dailyLimit:50},{key:'bad'},{url:'https://elsewhere.invalid'}]) {
        await submit({...config,...invalid},400)
      }
      const saved = await submit(config,200)
      assert.equal(saved.configured,true)
      assert.deepEqual(saved.trialAccounts,[account])
      await submit({action:'enable',revision:initial.revision},409)
      assert.equal((await submit({action:'enable',revision:saved.revision},200)).enabled,true)
      assert.deepEqual(calls,['status','configure','enable','enable'])
      const metrics = {generatedAt:Date.now(),participants:1,returnedDay:1,returnedWeek:0,recalledDay:1,recalledWeek:0}
      const report = {...metrics,revision:state.revision,account,raw:'PRIVATE_SOURCE_TEXT'}
      writeFileSync(observationFile,JSON.stringify(report))
      assert.deepEqual((await submit(read,200)).observation,metrics)
      for (const invalid of [{revision:initial.revision},{generatedAt:Date.now()-49*3600000},{recalledWeek:1},{participants:2}]) {
        writeFileSync(observationFile,JSON.stringify({...report,...invalid}))
        assert.equal((await submit(read,200)).observation,null)
      }
      const all = await submit({...config,revision:state.revision,scopeMode:'all_authorized',accounts:[]},200)
      assert.deepEqual([all.scopeMode,all.enabled,all.accounts],['all_authorized',false,[]])
      assert.deepEqual(all.trialAccounts,[account])
      assert.ok(!JSON.stringify(await submit(read,403,viewer)).includes(account))
      delete state.trialAccounts
      assert.deepEqual((await submit(read,200)).trialAccounts,[])
      for (const invalid of [null,['*'],[account,account],Array.from({length:51},()=>randomUUID())]) {
        state.trialAccounts = invalid
        await submit(read,503)
      }
      state.trialAccounts = [account]
      await submit({action:'enable',revision:all.revision,confirmAll:'true'},400)
      await submit({action:'enable',revision:all.revision},400)
      const active = await submit({action:'enable',revision:all.revision,confirmAll:true},200)
      const allMetrics = {...metrics,participants:72,returnedDay:14,returnedWeek:8,recalledDay:5,recalledWeek:3}
      writeFileSync(observationFile,JSON.stringify({...allMetrics,revision:active.revision}))
      assert.deepEqual((await submit(read,200)).observation,allMetrics)
      const back = await submit({...config,revision:active.revision,scopeMode:'selected'},200)
      assert.deepEqual([back.scopeMode,back.enabled,back.accounts,back.observation],['selected',false,[account],null])
      await submit({action:'enable',revision:back.revision,confirmAll:true},400)
      const {rows} = await (await fetch(admin.url+'/admin/audit',{headers:owner})).json()
      assert.ok(rows.some(v=>v.action==='memory_status' && v.result==='denied'))
      assert.ok(rows.some(v=>v.action==='memory_enable' && v.result==='success'))
      assert.ok(!JSON.stringify(rows).includes(key) && !JSON.stringify(rows).includes(account))
      state.models = [key]
      await submit(read,503)
    } finally { await admin.close() }
  } finally { staff.close(); await new Promise(resolve=>server.close(resolve)) }
})
