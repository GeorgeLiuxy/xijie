import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, randomBytes, createHash } from 'node:crypto'
import { Readable } from 'node:stream'
import { imageReviewsApi } from './image-reviews-api.mjs'
import { OperationError } from './errors.mjs'

// 100×64 solid violet WebP, no user media.
const image=Buffer.from('UklGRiQAAABXRUJQVlA4TBcAAAAvY8APAAfQqt71v/8BICH8v69E9D/1AQA=','base64')
const digest=bytes=>createHash('sha256').update(bytes).digest('hex')
const secret=randomBytes(32).toString('hex'), id=randomUUID(), key=randomUUID()
const endpoint='http://127.0.0.1:3106/internal/v1/media-reviews'
const evidence={action:'evidence',id,version:1}
const decide={action:'decide',id,key,version:1,decision:'approve',reasonCode:'reviewed_safe'}
const list={action:'list',state:'pending'}
function webp(headers={},bytes=image) {
  return new Response(bytes,{headers:{'content-type':'image/webp','content-length':String(bytes.length),
    'x-content-sha256':digest(bytes),'x-review-version':'1',...headers}})
}
function fixture(send,token=secret){
  const log=[],requests=[]
  let now=Date.now(),owner=true
  const api=imageReviewsApi({
    contentAccess(session,action,ref){
      if(!owner)throw new OperationError('denied',403)
      return result=>log.push([session,action,ref,result])
    },
    session:()=>({role:owner?'owner':'viewer'}),
  },token,async(path,init)=>{
    requests.push([path,init])
    return send(path,init)
  },()=>now)
  return {log,requests,revoke(){owner=false},expire(){now+=16*60000},
    async call(x,session='owner'){
      const bytes=Buffer.from(JSON.stringify(x))
      const req=Readable.from([bytes])
      req.headers={'content-type':'application/json','content-length':bytes.length}
      return api(req,session)
    }}
}
test('Only the fixed private service receives credentials, strip account, actor, digest and object path',async()=>{
  const cursor=randomUUID(),nextCursor=randomUUID()
  const row={id,state:'pending',version:1,purpose:'person_photo',accountId:randomUUID(),mediaId:randomUUID(),
    createdAt:new Date().toISOString(),recoveryBlocked:false,reviewerId:'admin',reasonCode:null,governanceEligible:true,
    image:{objectKey:'private/path',mimeType:'image/webp',sha256:digest(image),width:100,height:64,byteSize:image.length}}
  const f=fixture(()=>Response.json({data:[row],meta:{nextCursor,secret}}))
  const page=await f.call({...list,cursor})
  assert.deepEqual(page,{data:[{id,state:'pending',version:1,purpose:'person_photo',createdAt:row.createdAt,
    width:100,height:64,byteSize:image.length,reasonCode:null,governanceEligible:false}],meta:{nextCursor}})
  const [[path,init]]=f.requests
  assert.equal(path,endpoint+'?state=pending&limit=20&cursor='+cursor)
  assert.deepEqual(init.headers,{Authorization:'Bearer '+secret})
  assert.equal(init.redirect,'error')
  assert.equal(init.method,'GET')
  assert.deepEqual(f.log,[['owner','image_list',undefined,'success']])
  for(const bad of [{...list,accountId:id},{...list,cursor:'?url=x'},{...list,state:'approved&limit=100'},
    {...evidence,id:'../../ops'},{...evidence,version:0},{...evidence,url:'evil'}]){
    await assert.rejects(f.call(bad),{status:400})
  }
  f.revoke()
  await assert.rejects(f.call(evidence),{status:403})
  assert.equal(f.requests.length,1)
  const off=fixture(()=>webp(),'')
  await assert.rejects(off.call(evidence),{status:503})
  assert.equal(off.requests.length,0)
})
test('Reject oversized, truncated, substituted, malformed or stale evidence and lost permissions',async()=>{
  for(const response of [webp({'content-length':'1048577'}),webp({'content-length':'20'}),webp({'content-length':'55'}),
    webp({'x-content-sha256':'0'.repeat(64)}),webp({'content-type':'image/png'}),webp({},Buffer.alloc(36)),
    webp({},image.subarray(0,32))]){
    const f=fixture(()=>response)
    await assert.rejects(f.call(evidence),{status:502})
    assert.deepEqual(f.log,[['owner','image_evidence',id,'failed']])
  }
  await assert.rejects(fixture(()=>webp({'x-review-version':'2'})).call(evidence),{status:412})
  const f=fixture(()=>{f.revoke();return webp()})
  await assert.rejects(f.call(evidence),{status:403})
})
test('Session + exact version + case + expiry, no blind approval, no cross-session replay',async()=>{
  const f=fixture((path)=>path.endsWith('/content')?webp():Response.json({data:{id,state:'approved',version:2}}))
  const {bytes,proof}=await f.call(evidence)
  assert.deepEqual(bytes,image)
  assert.equal(f.requests[0][0],endpoint+'/'+id+'/content')
  const good={...decide,reviewProof:proof}
  for(const command of [{...good,reviewProof:''},{...good,id:randomUUID()},{...good,version:2}])
    await assert.rejects(f.call(command),{status:412})
  await assert.rejects(f.call(good,'other'),{status:412})
  for(const command of [{...good,reasonCode:'sexual_content'},{...good,decision:'reject'},
    {...good,accountId:id},{...good,note:'private'},{...good,key:'bad-key'}])
    await assert.rejects(f.call(command),{status:400})
  assert.equal(f.requests.length,1)
  assert.deepEqual(await f.call(good),{data:{id,state:'approved',version:2}})
  const [path,init]=f.requests[1]
  assert.equal(path,endpoint+'/'+id+'/decisions')
  assert.equal(init.method,'POST')
  assert.equal(init.headers['If-Match'],'"v1"')
  assert.equal(init.headers['Idempotency-Key'],key)
  assert.deepEqual(JSON.parse(init.body),{decision:'approve',reasonCode:'reviewed_safe'})
  f.expire()
  await assert.rejects(f.call(good),{status:412})
  assert.equal(f.requests.length,2)
})
test('Expired image queue cursor gives a safe refresh path to the first page',async()=>{
  const f=fixture(path=>path.includes('&cursor=')?
    Response.json({error:{code:'CURSOR_EXPIRED',private:secret}},{status:409}):
    Response.json({data:[],meta:{nextCursor:null}}))
  await assert.rejects(f.call({...list,cursor:randomUUID()}),{status:409,message:'队列已更新，请刷新队列回到第一页。'})
  assert.deepEqual(await f.call(list),{data:[],meta:{nextCursor:null}})
  assert.equal(f.requests.at(-1)[0],endpoint+'?state=pending&limit=20')
})
test('Distinguish stale, conflict and uncertain writes. Never echo private upstream details',async()=>{
  for(const status of [404,409,412,422,500]){
    const f=fixture(path=>path.endsWith('/content')?webp():Response.json({error:{code:'SOURCE_CHANGED',private:secret}},{status}))
    const {proof}=await f.call(evidence)
    await assert.rejects(f.call({...decide,reviewProof:proof}),e=>!e.message.includes(secret) &&
      e.status===(status===500?503:status===422?400:status))
    assert.equal(f.log.at(-1).at(-1),status===500?'unknown':'failed')
  }
  const f=fixture(path=>path.endsWith('/content')?webp({'x-review-version':'2'}):
    Response.json({data:{id,state:'invalidated',version:3}}))
  const {proof}=await f.call({...evidence,version:2})
  const restrict={action:'restrict',version:2,id,key,reviewProof:proof,reasonCode:'privacy_violation'}
  await assert.rejects(f.call({...restrict,reasonCode:'uncertain_content'}),{status:400})
  assert.deepEqual(await f.call(restrict),{data:{id,state:'invalidated',version:3}})
  assert.equal(f.requests.at(-1)[0],endpoint+'/'+id+'/restrictions')
  assert.deepEqual(JSON.parse(f.requests.at(-1)[1].body),{reasonCode:'privacy_violation'})
})
