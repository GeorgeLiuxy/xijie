import assert from 'node:assert/strict'
import {test} from 'node:test'
import {randomBytes,randomUUID} from 'node:crypto'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {memoryControl} from './memory-control.mjs'
import {readMemoryPolicy} from './memory-policy.mjs'
import {privateSettings} from './text-control.mjs'

function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),'memory-control-'))
  const vault=join(root,'settings.bin'),masterFile=join(root,'master'),policy=join(root,'live.json')
  const prior=process.env.ELYNEAR_MEMORY_POLICY_FILE
  process.env.ELYNEAR_MEMORY_POLICY_FILE=policy
  writeFileSync(masterFile,randomBytes(32),{mode:0o400})
  const opts={vault,masterFile}
  const opened=[]
  function open(){ const control=memoryControl(opts);opened.push(control);return control }
  t.after(()=>{
    for(const control of opened)control.close()
    if(prior===undefined)delete process.env.ELYNEAR_MEMORY_POLICY_FILE
    else process.env.ELYNEAR_MEMORY_POLICY_FILE=prior
    rmSync(root,{force:true,recursive:true})
  })
  return {open,policy,vault,masterFile}
}
test('independent control rejects stale or wildcard scope and persists the sealed config across restarts',async t=>{
  const f=fixture(t),ctl=f.open(),account=randomUUID(),other=randomUUID()
  const key='sk-'+randomBytes(28).toString('hex')
  const off=await ctl.command({action:'status'})
  assert.equal(off.enabled,false)
  assert.equal(off.scopeMode,'selected')
  assert.equal(readMemoryPolicy(),null)
  const settings={action:'configure',revision:off.revision,model:'gpt-4.1-mini',dailyLimit:3,dailyTotal:7,accounts:[account],key}
  for(const invalid of [{accounts:['*']},{accounts:[account,account]},{dailyLimit:8},{dailyTotal:1001},{model:'arbitrary'},{key:null}]){
    assert.ok((await ctl.command({...settings,...invalid})).error)
  }
  const drafted=await ctl.command(settings)
  assert.equal(drafted.enabled,false)
  assert.equal(drafted.configured,true)
  assert.ok(!JSON.stringify(drafted).includes(key))
  assert.ok(!readFileSync(f.vault).includes(key))
  const on=await ctl.command({action:'enable',revision:drafted.revision})
  assert.equal(on.enabled,true)
  const live=readMemoryPolicy()
  assert.deepEqual(live.accounts,[account])
  assert.ok(!readFileSync(f.policy).includes(key))
  assert.deepEqual(await ctl.command(settings),{error:'stale'})
  assert.equal(ctl.credentials(account,live.activatedAt-1),null)
  assert.equal(ctl.credentials(other,live.activatedAt),null)
  const cred=ctl.credentials(account,live.activatedAt)
  assert.ok(cred.valid())
  const paused=await ctl.command({action:'pause',revision:on.revision})
  assert.equal(paused.configured,true)
  assert.equal(cred.valid(),false)
  assert.equal(readMemoryPolicy(),null)
  ctl.close()
  const again=f.open()
  assert.deepEqual(await again.command({action:'status'}),paused)
  const republished=await again.command({action:'enable',revision:paused.revision})
  const replacement=await again.command({...settings,revision:republished.revision,model:'gpt-4.1-nano'})
  assert.equal(replacement.enabled,false)
  const removed=await again.command({action:'remove',revision:replacement.revision})
  assert.equal(removed.configured,false)
  assert.deepEqual(removed.accounts,[])
  assert.deepEqual(removed.trialAccounts,[])
  assert.equal((await again.command({action:'enable',revision:removed.revision})).error,'empty')
})
test('a configured worker fails closed on stale heartbeats, forged revision, wildcard or missing heartbeat',async t=>{
  const f=fixture(t),ctl=f.open(),account=randomUUID()
  const off=await ctl.command({action:'status'})
  const drafted=await ctl.command({action:'configure',revision:off.revision,model:'gpt-4.1',dailyLimit:2,dailyTotal:4,accounts:[account],key:'sk-'+randomBytes(22).toString('hex')})
  await ctl.command({action:'enable',revision:drafted.revision})
  const policy=JSON.parse(readFileSync(f.policy,'utf8'))
  const credential=ctl.credentials(account,Date.now())
  for(const invalid of [{revision:randomUUID()},{accounts:['*']},{scopeMode:'all_authorized'},{scopeMode:null},{timestamp:Date.now()-60000}]){
    writeFileSync(f.policy,JSON.stringify({...policy,...invalid}))
    assert.equal(credential.valid(),false)
  }
  rmSync(f.policy);assert.equal(credential.valid(),false)
  ctl.heartbeat();assert.equal(credential.valid(),true)
})

test('existing enabled vaults and heartbeats retain only their original selected accounts',async t=>{
  const f=fixture(t),account=randomUUID(),other=randomUUID(),key='sk-'+randomBytes(24).toString('hex')
  const legacy={revision:randomUUID(),enabled:true,activatedAt:Date.now()-1000,key,
    model:'gpt-4.1',accounts:[account],dailyLimit:3,dailyTotal:10}
  const vault=privateSettings(f.vault,f.masterFile,'elynear/automatic-memory/v1')
  vault.save(legacy);vault.close()
  const control=f.open(),status=await control.command({action:'status'})
  assert.equal(status.scopeMode,'selected');assert.equal(status.revision,legacy.revision)
  assert.deepEqual(status.trialAccounts,[account])
  assert.equal(control.credentials(account,legacy.activatedAt).apiKey,key)
  const {scopeMode,...heartbeat}=JSON.parse(readFileSync(f.policy,'utf8'))
  assert.equal(scopeMode,'selected')
  writeFileSync(f.policy,JSON.stringify(heartbeat))
  assert.equal(readMemoryPolicy().scopeMode,'selected')
  assert.equal(control.credentials(other,Date.now()),null)
  writeFileSync(f.policy,JSON.stringify({...heartbeat,accounts:[]}))
  assert.equal(readMemoryPolicy(),null)
})

test('both scope changes pause work, preserve the key and fence previously issued credentials',async t=>{
  const f=fixture(t),ctl=f.open(),selected=randomUUID(),other=randomUUID(),key='sk-'+randomBytes(24).toString('hex')
  const off=await ctl.command({action:'status'})
  const settings={action:'configure',revision:off.revision,model:'gpt-4.1-nano',dailyLimit:2,dailyTotal:9,scopeMode:'all_authorized',accounts:[]}
  for(const invalid of [{scopeMode:'selected'},{scopeMode:'all'},{scopeMode:null},{accounts:[selected]},{accounts:['*']}]){
    assert.deepEqual(await ctl.command({...settings,key,...invalid}),{error:'scope'})
  }
  const all=await ctl.command({...settings,key})
  assert.equal(all.enabled,false)
  for(const flags of [{},{confirmAll:false},{confirmAll:'true'}]){
    assert.deepEqual(await ctl.command({action:'enable',revision:all.revision,...flags}),{error:'scope'})
  }
  const enabled=await ctl.command({action:'enable',revision:all.revision,confirmAll:true})
  const policy=readMemoryPolicy()
  assert.deepEqual(policy.accounts,[]);assert.equal(policy.scopeMode,'all_authorized')
  assert.equal(ctl.credentials(other,policy.activatedAt-1),null)
  assert.equal(ctl.credentials('*',Date.now()),null)
  const previous=ctl.credentials(other,Date.now())
  assert.equal(previous.apiKey,key);assert.ok(previous.valid())
  const limited=await ctl.command({...settings,revision:enabled.revision,scopeMode:'selected',accounts:[selected]})
  assert.equal(limited.enabled,false);assert.equal(limited.configured,true)
  assert.equal(previous.valid(),false);assert.equal(readMemoryPolicy(),null)
  const selectedOn=await ctl.command({action:'enable',revision:limited.revision})
  const retained=ctl.credentials(selected,Date.now())
  assert.equal(retained.apiKey,key);assert.equal(ctl.credentials(other,Date.now()),null)
  const broadened=await ctl.command({...settings,revision:selectedOn.revision})
  assert.equal(broadened.enabled,false);assert.equal(retained.valid(),false)
  assert.deepEqual(broadened.accounts,[]);assert.deepEqual(broadened.trialAccounts,[selected])
  const resumed=await ctl.command({action:'enable',revision:broadened.revision,confirmAll:true})
  assert.equal(Object.hasOwn(ctl.active(),'trialAccounts'),false)
  assert.equal(Object.hasOwn(JSON.parse(readFileSync(f.policy,'utf8')),'trialAccounts'),false)
  ctl.close()
  const again=f.open(),restored=await again.command({action:'status'})
  assert.deepEqual(restored,resumed)
  const limitedAgain=await again.command({...settings,revision:restored.revision,scopeMode:'selected',accounts:restored.trialAccounts})
  assert.deepEqual(limitedAgain.accounts,[selected])
})
