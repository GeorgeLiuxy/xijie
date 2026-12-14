import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { body } from './client-api.mjs'
import { check, OperationError } from './errors.mjs'

// No remote origin, operator identity, account, object key or arbitrary URL is accepted.
const origin = 'http://127.0.0.1:3106/internal/v1/media-reviews'
const maxImage = 1024 * 1024
const actions = new Map([['list','image_list'],['evidence','image_evidence'],['decide','image_decide'],['restrict','image_restrict']])
const violations = ['sexual_content','violent_content','child_safety','privacy_violation','fraud_spam','confirmed_violation']
const purposes = ['post_attachment','person_photo','gift_delivery_photo','conversation_attachment']
const uuid = x => typeof x==='string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(x)
const positive = x => Number.isSafeInteger(x) && x>0
const exact = (x,keys) => Object.keys(x).length===keys.length && keys.every(k=>Object.hasOwn(x,k))
const valid = ok => check(ok,'无法核对图片审核结果，请刷新后重试。',502)

// A Media case version pins one exact normalized image. Sign a short-lived,
// session-specific receipt only after checking those bytes. No image hash goes to the client.
function receipt(secret,session,id,version,until) {
  return createHmac('sha256',secret).update(JSON.stringify(['image-v1',session,id,version,until])).digest('hex')
}

function command(x,session,secret,now) {
  const {action,id,state,version,key,decision,reasonCode,reviewProof}=x
  if(action==='list'){
    check(['pending','approved','rejected','invalidated'].includes(state) &&
      (exact(x,['action','state']) || exact(x,['action','state','cursor']) && uuid(x.cursor)),
      '请选择图片审核状态并检查页码。')
    return {suffix:'?state='+state+'&limit=20'+(x.cursor?'&cursor='+x.cursor:'')}
  }
  check(uuid(id) && positive(version),'请检查图片审核单和版本。')
  if(action==='evidence'){
    check(exact(x,['action','id','version']),'请检查要查看的图片审核单。')
    return {suffix:'/'+id+'/content'}
  }
  const restrict=action==='restrict'
  check(uuid(key) && exact(x,['action','id','version','key','reviewProof','reasonCode',...(restrict?[]:['decision'])]) &&
    (restrict ? violations.includes(reasonCode) : decision==='approve' ? reasonCode==='reviewed_safe'
      : decision==='reject' && (violations.includes(reasonCode) || reasonCode==='uncertain_content')),
    '请核对图片处理决定和原因。')
  const parts=typeof reviewProof==='string' && /^(\d{13})\.([a-f0-9]{64})$/.exec(reviewProof)
  check(parts && Number(parts[1])>now && timingSafeEqual(Buffer.from(parts[2]),
    Buffer.from(receipt(secret,session,id,version,Number(parts[1])))),
    '图片核对已过期或审核单有更新，请重新查看。',412)
  return {suffix:'/'+id+(restrict?'/restrictions':'/decisions'),
    headers:{'If-Match':'"v'+version+'"','Idempotency-Key':key,'Content-Type':'application/json'},
    payload:JSON.stringify(restrict?{reasonCode}:{decision,reasonCode})}
}

async function read(res,limit) {
  const chunks=[]
  let length=0
  for await (const chunk of res.body) {
    length+=chunk.byteLength
    valid(length<=limit)
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

async function image(res,input,session,secret,clock) {
  const get=name=>res.headers.get(name)
  const size=Number(get('content-length'))
  valid(res.status===200 && get('content-type')?.split(';')[0]==='image/webp' &&
    positive(size) && size>=20 && size<=maxImage)
  check(String(input.version)===get('x-review-version'),'审核单有更新，请刷新队列。',412)
  const bytes=await read(res,size)
  valid(bytes.length===size && bytes.toString('latin1',0,4)==='RIFF' &&
    bytes.readUInt32LE(4)===size-8 && bytes.toString('latin1',8,12)==='WEBP' &&
    ['VP8 ','VP8L','VP8X'].includes(bytes.toString('latin1',12,16)) &&
    createHash('sha256').update(bytes).digest('hex')===get('x-content-sha256'))
  const until=clock()+15*60_000
  return {bytes,version:input.version,proof:until+'.'+receipt(secret,session,input.id,input.version,until)}
}

function project(input,value) {
  const row=value?.data
  if(input.action!=='list') {
    const expected=input.action==='restrict'?'invalidated':input.decision==='approve'?'approved':'rejected'
    valid(row?.id===input.id && row.state===expected && row.version===input.version+1)
    return {data:{id:row.id,state:row.state,version:row.version}}
  }
  valid(Array.isArray(row) && row.length<=20 && (value.meta?.nextCursor===null || uuid(value.meta?.nextCursor)))
  const data=row.map(r=>{
    valid(uuid(r?.id) && r.state===input.state && positive(r.version) && r.recoveryBlocked===false &&
      purposes.includes(r.purpose) && typeof r.createdAt==='string' && Number.isFinite(Date.parse(r.createdAt)) &&
      r.image?.mimeType==='image/webp')
    const {width,height,byteSize}=r.image
    valid(positive(width) && width<=2048 && positive(height) && height<=2048 && positive(byteSize) && byteSize<=maxImage)
    const reason=r.state==='invalidated'?r.restrictionReasonCode:r.reasonCode
    // Keep old CLI decisions readable without projecting arbitrary private reason strings.
    const reasonCode=[...violations,'uncertain_content','reviewed_safe'].includes(reason)?reason:null
    const governanceEligible=r.governanceEligible===true && ['rejected','invalidated'].includes(r.state) &&
      violations.includes(reasonCode)
    return {id:r.id,state:r.state,version:r.version,purpose:r.purpose,createdAt:new Date(r.createdAt).toISOString(),
      width,height,byteSize,reasonCode,governanceEligible}
  })
  return {data,meta:{nextCursor:value.meta.nextCursor}}
}

export function imageReviewsApi(staff,secret,send=fetch,clock=Date.now) {
  return async (req,session)=>{
    const input=await body(req)
    check(actions.has(input?.action),'请选择图片审核操作。')
    const finish=staff.contentAccess(session,actions.get(input.action),uuid(input.id)?input.id:undefined)
    let result,writing=false
    try {
      check(typeof secret==='string' && /^[a-f0-9]{64}$/i.test(secret),'图片审核服务尚未启用。',503)
      const {suffix,payload,headers}=command(input,session,secret,clock())
      writing=!!payload
      const res=await send(origin+suffix,{method:writing?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(25000),
        headers:{Authorization:'Bearer '+secret,...headers},body:payload})
      if(!res.ok) {
        const detail=await read(res,16384)
        let code
        try { code=JSON.parse(detail.toString('utf8'))?.error?.code } catch { /* Never forward upstream errors. */ }
        if(res.status===404)throw new OperationError('图片或审核单已不可用，请刷新队列。',404)
        if(res.status===412)throw new OperationError('审核单有更新，请刷新后重新查看图片。',412)
        if(res.status===409 && input.action==='list' && code==='CURSOR_EXPIRED')
          throw new OperationError('队列已更新，请刷新队列回到第一页。',409)
        if(res.status===409)throw new OperationError(code==='IDEMPOTENCY_CONFLICT'?
          '操作编号已用于其他决定，请刷新核对。':'图片状态或授权已变化，请刷新后核对。',409)
        if([400,422,428].includes(res.status))throw new OperationError('请检查图片处理决定、原因和版本。',400)
        if(code==='MEDIA_REVIEW_EVIDENCE_UNAVAILABLE')throw new OperationError('暂时无法核对图片文件，请稍后再查看。',503)
        throw Error('Media unavailable')
      }
      if(input.action==='evidence')result=await image(res,input,session,secret,clock)
      else result=project(input,JSON.parse((await read(res,131072)).toString('utf8')))
      // Suppress private bytes even if the session ended during transfer.
      check(staff.session(session).role==='owner','审核权限已失效。',403)
    } catch(error) {
      const uncertain=writing && (!(error instanceof OperationError) || error.status>=500)
      finish(uncertain?'unknown':'failed')
      if(uncertain)throw new OperationError('尚未确认处理结果，请使用原决定重试或刷新队列核对。',503)
      if(error instanceof OperationError)throw error
      throw new OperationError('暂时无法联系图片审核服务，请稍后重试。',503)
    }
    finish('success')
    return result
  }
}
