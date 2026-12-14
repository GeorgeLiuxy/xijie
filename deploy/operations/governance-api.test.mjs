import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID,randomBytes } from 'node:crypto'
import { openAdminStore } from './admin-store.mjs'
import { startAdmin } from './admin-server.mjs'

test('governance requires staff owner, CSRF, validated source, scoped upstream token and exact version',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'elynear-gov-')),file=join(dir,'staff.sqlite')
  const secret=randomBytes(32).toString('hex'),password=randomUUID()
  const store=openAdminStore(file)
  try{await store.bootstrap('owner',password);await store.provision('reader','viewer',password)}finally{store.close()}
  const row={id:randomUUID(),sourceType:'image',sourceId:randomUUID(),action:'warning',reason:'虚构测试',
    status:'active',version:1,createdAt:new Date().toISOString(),expiresAt:null,appealNote:null,
    appealDecision:null,resolutionReason:null,accountId:randomUUID(),privateBody:'private-evidence'}
  const calls=[]
  let fail=false
  const app=await startAdmin({file,governanceToken:secret,governanceFetch:async(url,opts)=>{
    assert.equal(opts.headers.Authorization,'Bearer '+secret)
    assert.equal(opts.redirect,'error')
    calls.push({url,opts})
    if(fail)throw Error('timeout')
    if(opts.method==='GET')return Response.json({data:[row],page:{nextCursor:null}})
    return Response.json({data:url.endsWith('/resolve')?{...row,version:2,status:'released',resolutionReason:'解除'}:row})
  }})
  t.after(async()=>{await app.close();await rm(dir,{recursive:true,force:true})})
  const send=(obj,h={},path='governance')=>fetch(app.url+'/admin/'+path,{method:'POST',
    headers:{origin:app.url,'content-type':'application/json',...h},body:JSON.stringify(obj)})
  async function login(username){
    const res=await send({username,password},{},'login')
    assert.equal(res.status,200)
    return {cookie:res.headers.get('set-cookie').split(';')[0],'x-csrf-token':(await res.json()).csrf}
  }
  const owner=await login('owner'),viewer=await login('reader')
  const list={action:'list',status:'active'}
  const issue={action:'issue',sourceType:row.sourceType,sourceId:row.sourceId,key:randomUUID(),penalty:row.action,days:0,reason:row.reason}
  const resolve={action:'resolve',id:row.id,version:1,key:randomUUID(),decision:'release',reason:'解除'}
  for(const v of [list,issue,resolve]){
    assert.equal((await send(v)).status,401)
    assert.equal((await send(v,viewer)).status,403)
    assert.equal((await send(v,{cookie:owner.cookie})).status,403)
    assert.equal((await send({...v,accountId:row.accountId},owner)).status,400)
  }
  for(const v of [{...issue,days:30},{...issue,sourceId:'../other'},{...issue,penalty:'suspend',days:0},
    {...resolve,version:0},{...resolve,reason:' '},{...list,cursor:'../accounts'}])assert.equal((await send(v,owner)).status,400)
  assert.equal(calls.length,0)
  for(const v of [list,issue,resolve]){
    const res=await send(v,owner)
    assert.equal(res.status,200)
    assert.equal(res.headers.get('cache-control'),'no-store')
    const str=await res.text()
    for(const sensitive of [row.accountId,secret,row.privateBody])assert(!str.includes(sensitive))
  }
  assert.equal(calls[0].url,'http://127.0.0.1:3101/v1/ops/governance?status=active&limit=20')
  assert.equal(JSON.parse(calls[1].opts.body).action,'warning')
  assert.equal(calls[1].opts.headers['Idempotency-Key'],issue.key)
  assert.equal(calls[2].opts.headers['If-Match'],'"v1"')
  fail=true
  assert.equal((await send(resolve,owner)).status,503)
  const audit=await (await fetch(app.url+'/admin/audit',{headers:owner})).text()
  assert(audit.includes('governance_resolve')&&audit.includes('unknown')&&audit.includes('denied'))
  for(const sensitive of [row.reason,row.id,row.sourceId,secret])assert(!audit.includes(sensitive))
})
