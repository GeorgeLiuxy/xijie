import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {openStore} from './store.mjs'
import {start} from './server.mjs'

const content={revision:0,title:'等一场潮汐',message:'听一听风。',locale:'zh',image:'tide-sunset',targets:['ios'],endsAt:200000}
const query={slot:'home.recommendation',webRevision:'home-1',platform:'ios',locale:'zh'}
function setup(t){
  let now=1
  const s=openStore(':memory:',()=>now)
  t.after(()=>s.close())
  return {s,tick:n=>{now=n}}
}
function publish(s){
  s.change('save',content)
  return s.change('publish',{revision:1})
}
test('draft isolation, concurrent edits, replacement, rollback and stop invalidate old receipts',t=>{
  const {s}=setup(t)
  s.change('save',content)
  assert.equal(s.resolve(query).campaign,null)
  assert.throws(()=>s.change('save',content),{status:409})
  s.change('publish',{revision:1})
  const original=s.resolve(query).campaign
  const draft={...content,title:'另一封信',revision:2}
  s.change('save',draft)
  assert.equal(s.resolve(query).campaign.id,original.id)
  s.change('publish',{revision:3})
  assert.equal(s.resolve(query).campaign.title,draft.title)
  assert.throws(()=>s.impression({receipt:original.receipt}),{status:410})
  assert.equal(s.change('rollback',{revision:4}).live.revision,5)
  assert.equal(s.resolve(query).campaign.id,original.id)
  assert.equal(s.change('stop',{revision:5}).live,null)
  assert.equal(s.resolve(query).campaign,null)
  assert.equal(s.change('rollback',{revision:6}).live.title,content.title)
})
test('unknown client, locale, slot or capability fail closed, private fields are rejected',t=>{
  const {s}=setup(t)
  publish(s)
  for(const patch of [{platform:'android'},{locale:'en'},{slot:'world'},{webRevision:'home-0'},{platform:'mini'},{platform:'harmony'}]){
    assert.equal(s.resolve({...query,...patch}).campaign,null)
  }
  assert.throws(()=>s.resolve({...query,deviceId:'123'}),{status:400})
  assert.ok(s.state().metrics.every(m=>m.delivered===0))
})
test('bad content cannot enter a draft; an expired draft cannot replace live content',t=>{
  const {s,tick}=setup(t)
  for(const patch of [{targets:[]},{targets:['mini']},{targets:['ios','ios']},{title:'   '},{title:'x'.repeat(31)},{message:'<script>'},{image:'../../'},{endsAt:0},{locale:'fr'},{link:'https://example.org'}]){
    assert.throws(()=>s.change('save',{...content,...patch}),{status:400})
  }
  publish(s)
  s.change('save',{...content,revision:2,endsAt:200})
  tick(200)
  assert.throws(()=>s.change('publish',{revision:3}),{status:400})
  assert.equal(s.state().revision,3)
  assert.equal(s.resolve(query).campaign.title,content.title)
})
test('minimum build gates support mixed targets, previous clients and rollback',t=>{
  const {s}=setup(t)
  const gates={android:120,ios:5}
  const android={...query,platform:'android'}
  const web={...query,platform:'web'}
  s.change('save',{...content,targets:['android','ios','web'],minBuilds:gates})
  assert.deepEqual(s.change('publish',{revision:1}).live.minBuilds,gates)
  for(const q of [query,android,{...android,build:null},{...android,build:'119'},{...query,build:'4.999.999'}]) {
    assert.equal(s.resolve(q).campaign,null)
  }
  for(const q of [web,{...android,build:'120'},{...query,build:'5.0.0'},{...query,build:'10.1'}]) {
    assert.equal(s.resolve(q).campaign.title,content.title)
  }
  assert.equal(s.state().metrics.reduce((n,m)=>n+m.delivered,0),4)
  s.change('save',{...content,revision:2})
  s.change('publish',{revision:3})
  assert.ok(s.resolve(query).campaign)
  assert.deepEqual(s.change('rollback',{revision:4}).live.minBuilds,gates)
  assert.equal(s.resolve(query).campaign,null)
})
test('invalid gates and malformed version data fail closed, legacy saves preserve active draft thresholds',t=>{
  const {s}=setup(t)
  for (const minBuilds of [null,[],{}, {ios:12}, {android:12,ios:13}, {ios:1,android:null,web:2},
    ...[0,-1,1.5,'1',2147483648].map(ios=>({android:null,ios}))]) {
    assert.throws(()=>s.change('save',{...content,minBuilds}),{status:400})
  }
  s.change('save',{...content,minBuilds:{ios:25,android:null}})
  assert.equal(s.change('save',{...content,revision:1}).draft.minBuilds.ios,25)
  for (const build of ['','0','1x','1e5','-2','1.','3.4.5.6','3.4.B','1..3',202,[204]]) {
    assert.throws(()=>s.resolve({...query,build}),{status:400})
  }
  for (const platform of ['android','web']) assert.throws(()=>s.resolve({...query,platform,build:'1.2'}),{status:400})
})
test('receipt replay is idempotent and bound to the delivered revision and platform',t=>{
  const {s,tick}=setup(t)
  publish(s)
  const {receipt}=s.resolve(query).campaign
  assert.throws(()=>s.impression({receipt,platform:'android'}))
  assert.throws(()=>s.impression({receipt:'0'.repeat(64)}),{status:410})
  s.impression({receipt})
  s.impression({receipt})
  assert.deepEqual(s.state().metrics.find(m=>m.platform==='ios').displayed,1)
  const late=s.resolve(query).campaign.receipt
  tick(120001)
  assert.throws(()=>s.impression({receipt:late}),{status:410})
  tick(content.endsAt)
  assert.equal(s.resolve(query).campaign,null)
  assert.ok(s.state().metrics.every(m=>!m.delivered && !m.displayed))
})
test('public listener cannot access admin; host, credentials, origin and restart isolation',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'elynear-ops-'))
  const opts={dir,adminPort:0,publicPort:0,clock:()=>1}
  let service=await start(opts)
  t.after(async()=>{await service.close();await rm(dir,{recursive:true,force:true})})
  const {token,publicUrl,adminUrl}=service
  const headers={authorization:'Bearer '+token,'content-type':'application/json',origin:adminUrl}
  assert.equal((await fetch(publicUrl+'/admin/state',{headers})).status,404)
  assert.equal((await fetch(adminUrl+'/admin/state')).status,401)
  function save(overrides={}){return fetch(adminUrl+'/admin/save',{method:'POST',headers:{...headers,...overrides},body:JSON.stringify(content)})}
  assert.equal((await save({origin:'https://example.org'})).status,403)
  assert.equal((await save({'content-type':'text/plain'})).status,415)
  const results=await Promise.all([save(),save()])
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409])
  await service.close()
  service=await start(opts)
  assert.equal((await fetch(service.adminUrl+'/admin/state',{headers:{authorization:'Bearer '+token}})).status,401)
  const state=await fetch(service.adminUrl+'/admin/state',{headers:{authorization:'Bearer '+service.token}})
  assert.equal((await state.json()).draft.title,content.title)
})
