import assert from 'node:assert/strict'
import {test} from 'node:test'
import {mkdtemp,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'
import {request} from 'node:http'
import {openAdminStore} from './admin-store.mjs'
import {startAdmin} from './admin-server.mjs'
import {deliveryServer} from './delivery.mjs'

const json={'content-type':'application/json'}
async function setup(t) {
  const dir=await mkdtemp(join(tmpdir(),'elynear-phase3-'))
  const file=join(dir,'staff.sqlite'), operationsFile=join(dir,'content.sqlite')
  const pass=randomUUID(), staff=openAdminStore(file)
  await staff.bootstrap('editor',pass)
  await staff.provision('reader','viewer',pass)
  const delivery=deliveryServer({file:operationsFile})
  await new Promise(resolve=>delivery.listen(0,'127.0.0.1',resolve))
  const app=await startAdmin({file,operationsFile})
  t.after(async()=>{
    await app.close()
    await new Promise(resolve=>delivery.close(resolve))
    staff.close()
    await rm(dir,{recursive:true,force:true})
  })
  const client=(path,data,headers={})=>new Promise((resolve,reject)=>{
    const payload=JSON.stringify(data)
    request({hostname:'127.0.0.1',port:delivery.address().port,path:'/v1/operations/'+path,
      method:'POST',headers:{...json,host:'app.reunion.chat',origin:'https://app.reunion.chat','x-ops-client':'192.0.2.5',
        'x-forwarded-proto':'https','content-length':Buffer.byteLength(payload),...headers}},res=>{
      let raw=''
      res.setEncoding('utf8').on('data',s=>raw+=s).on('end',()=>resolve(new Response(raw,{status:res.statusCode})))
    }).on('error',reject).end(payload)
  })
  const post=(path,headers,data)=>fetch(app.url+'/admin/'+path,{method:'POST',headers:{...json,origin:app.url,...headers},body:JSON.stringify(data)})
  const login=async username=>{
    const r=await post('login',{},{username,password:pass})
    const headers={cookie:r.headers.get('set-cookie').split(';')[0],'x-csrf-token':(await r.json()).csrf}
    return (path,data)=>data?post(path,headers,data):fetch(app.url+'/admin/'+path,{headers})
  }
  return {app,client,login}
}
test('production roles, cross-process counts, distribution gates, replay, revoke and fault isolation',async t=>{
  const {app,login,client}=await setup(t)
  const editor=await login('editor'), reader=await login('reader')
  const data={revision:0,title:'潮汐回廊',message:'听风',locale:'zh',image:'tide-sunset',
    targets:['ios'],minBuilds:{ios:22,android:null},endsAt:Date.now()+300000}
  const query={platform:'ios',locale:'zh',slot:'home.recommendation',webRevision:'home-1'}
  for(const action of ['save','publish','stop','rollback','themes/activate','themes/save']) {
    assert.equal((await reader(action,data)).status,403)
  }
  for(const route of ['state','themes/state','themes/version/builtin','themes/assets/builtin/tide-day.webp']) {
    assert.equal((await reader(route)).status,403)
    assert.equal((await fetch(app.url+'/admin/'+route)).status,401)
  }
  assert.equal((await editor('themes/state')).status,503)
  assert.equal((await editor('themes/../disable')).status,404)
  assert.equal((await editor('state')).status,200)
  assert.equal((await editor('save',data)).status,200)
  assert.equal((await editor('publish',{revision:1})).status,200)
  for(const patch of [{},{build:'21'},{platform:'web'},{locale:'en',build:'23'}]) {
    assert.equal((await (await client('resolve',{...query,...patch})).json()).campaign,null)
  }
  const {campaign}=await (await client('resolve',{...query,build:'22.2'})).json()
  assert.equal(campaign.title,data.title)
  for(let i=0;i<2;i++)assert.equal((await client('impression',{receipt:campaign.receipt})).status,200)
  const event={instance:randomUUID(),eventId:randomUUID(),platform:'ios',channel:'unknown',
    appVersion:'1.0',build:'22.2',webRevision:'ops-3',issue:null}
  for(let i=0;i<2;i++)assert.equal((await client('activity',event)).status,200)
  assert.equal((await client('activity',event,{origin:'https://admin.reunion.chat'})).status,403)
  assert.equal((await client('activity',event,{'sec-fetch-site':'cross-site'})).status,403)
  assert.equal((await client('activity',{...event,accountId:randomUUID()})).status,400)
  assert.equal((await client('publish',{})).status,404)
  const report=await (await reader('analytics?days=7')).json()
  assert.equal(report.today.instances,1)
  assert.equal(report.today.delivered,1)
  assert.equal(report.today.displayed,1)
  assert.equal((await editor('stop',{revision:2})).status,200)
  assert.equal((await client('impression',{receipt:campaign.receipt})).status,410)
  assert.equal((await editor('rollback',{revision:3})).status,200)
  const {rows}=await (await editor('audit')).json()
  for(const op of ['recommend_save','recommend_publish','recommend_stop','recommend_rollback']) {
    for(const result of ['started','success','denied']) assert.ok(rows.some(row=>row.action===op&&row.result===result))
  }
  assert.ok(rows.some(row=>row.action==='theme_view' && row.result==='failed'))
})
