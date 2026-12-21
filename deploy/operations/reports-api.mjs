import { createHmac, timingSafeEqual } from 'node:crypto'
import { body } from './client-api.mjs'
import { check, OperationError } from './errors.mjs'

// The public edge denies /v1/ops. Never accept a destination, operator or token from the browser.
const endpoint = 'http://127.0.0.1:3101/v1/ops/content-reports'
const uuid = x => typeof x === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(x)
const hash = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x)
const version = x => Number.isSafeInteger(x) && x > 0
const status = x => ['open','reviewing','resolved'].includes(x)
const reasons = ['harmful','privacy','impersonation','spam','other']
const exact = (v, fields) => v && typeof v === 'object' && !Array.isArray(v) &&
  Object.keys(v).length === fields.length && fields.every(k => Object.hasOwn(v,k))
const plain = x => typeof x === 'string' && [...x].length <= 500 && !/\p{C}/u.test(x.replace(/[\n\r\t]/g,''))
const valid = ok => check(ok,'审核服务返回了无法核对的结果，请刷新。',502)
const access = new Map([['list','report_list'],['evidence','report_evidence'],['resolve','report_resolve']])

// Bind the exact source and report version to this staff session. No evidence in the proof.
function proof(secret, session, id, rev, source, digest, until) {
  return createHmac('sha256',secret).update(JSON.stringify([
    'review-v1',session,id,rev,source,digest,until
  ])).digest('hex')
}

function command(input,session,secret,now) {
  const {action,id} = input
  if (action === 'list') {
    check(status(input.status) && exact(input,['action','status',...('cursor' in input ? ['cursor']:[])]) &&
      (!('cursor' in input) || uuid(input.cursor)),'请选择审核状态并检查页码。')
    return {suffix:'?status='+input.status+'&limit=20'+(input.cursor?'&cursor='+input.cursor:'')}
  }
  check(uuid(id),'举报记录编号无效。')
  if (action === 'evidence') {
    check(exact(input,['action','id']),'请检查要查看的举报记录。')
    return {suffix:'/'+id+'/evidence'}
  }
  const {key,decision,reasonCode,publicResolution,reviewedSourceVersion,reviewedSourceHash,reviewProof} = input
  const restrict = decision === 'restrict_visibility'
  check(exact(input,['action','id','key','version','decision','reasonCode','publicResolution',
    ...(restrict?['reviewedSourceVersion','reviewedSourceHash','reviewProof']:[])]) &&
    uuid(key) && version(input.version) && (restrict || decision === 'dismiss') &&
    (restrict ? reasons : ['no_violation','insufficient_evidence']).includes(reasonCode) &&
    plain(publicResolution) && publicResolution.trim(),'请检查审核决定、原因和给用户的回复。')
  if (restrict) {
    const parts = typeof reviewProof === 'string' && /^(\d{13})\.([a-f0-9]{64})$/.exec(reviewProof)
    check(parts && version(reviewedSourceVersion) && hash(reviewedSourceHash) &&
      Number(parts[1]) > now && timingSafeEqual(Buffer.from(parts[2]),
        Buffer.from(proof(secret,session,id,input.version,reviewedSourceVersion,reviewedSourceHash,Number(parts[1])))),
      '核对信息已失效或内容已更新，请重新查看证据。',412)
  }
  return {suffix:'/'+id+'/resolve',headers:{'If-Match':'"v'+input.version+'"','Idempotency-Key':key,
    'Content-Type':'application/json'},payload:JSON.stringify({decision,reasonCode,
    publicResolution:publicResolution.trim(),...(restrict?{reviewedSourceVersion,reviewedSourceHash}:{})})}
}

function project(input, value, session, secret, now) {
  const row = value?.data
  if (input.action === 'list') {
    valid(Array.isArray(row) && row.length<=20 && (value.meta?.nextCursor===null || uuid(value.meta?.nextCursor)))
    const data = row.map(r => {
      valid(r && uuid(r.id) && r.status===input.status && version(r.version) && version(r.sourceVersion) &&
        typeof r.recoveryBlocked==='boolean' && (r.appealOf===null || uuid(r.appealOf)) &&
        ['post','message','comment','contribution'].includes(r.subjectType) && reasons.includes(r.reason) &&
        typeof r.createdAt==='string' && Number.isFinite(Date.parse(r.createdAt)))
      const {id,subjectType,reason,status,version:rev,createdAt,appealOf,sourceVersion,recoveryBlocked} = r
      valid(r.needsAnotherReviewer===undefined || typeof r.needsAnotherReviewer==='boolean' &&
        (!r.needsAnotherReviewer || appealOf!==null && status!=='resolved'))
      if (status==='resolved') valid(['dismiss','restrict_visibility'].includes(r.decision) && plain(r.resolution??''))
      return {id,subjectType,reason,status,version:rev,createdAt,appealOf,sourceVersion,recoveryBlocked,
        ...(r.needsAnotherReviewer?{needsAnotherReviewer:true}:{}),
        ...(status==='resolved'?{decision:r.decision,resolution:r.resolution??'',governanceEligible:r.governanceEligible===true && r.decision==='restrict_visibility' && !recoveryBlocked}:{})}
    })
    return {data,meta:{nextCursor:value.meta.nextCursor}}
  }
  if (input.action === 'evidence') {
    valid(row && row.reportId===input.id && version(row.version) && version(row.sourceVersion) && hash(row.sourceHash)
      && reasons.includes(row.reason) && plain(row.note) && typeof row.text==='string' && row.text.length<=12000)
    const {reportId,version:rev,reason,note,sourceVersion,sourceHash,text} = row
    const ends = now + 15*60*1000
    return {data:{reportId,version:rev,reason,note,sourceVersion,sourceHash,text,
      reviewProof:ends+'.'+proof(secret,session,reportId,rev,sourceVersion,sourceHash,ends)}}
  }
  valid(row && row.id===input.id && version(row.version) && row.version>input.version &&
    ['reviewing','resolved'].includes(row.status) && plain(row.resolution??''))
  return {data:{id:row.id,version:row.version,status:row.status,
    ...(row.status==='resolved'?{resolution:row.resolution??''}:{})}}
}

export function reportsApi(staff,credential,send=fetch,clock=Date.now) {
  return async (req,session) => {
    const input = await body(req)
    check(access.has(input?.action),'请选择审核操作。')
    const finish = staff.contentAccess(session,access.get(input.action),uuid(input.id)?input.id:undefined)
    let result, dispatched = false
    try {
      const secret=typeof credential==='function'?credential(staff.session(session).username):credential
      check(hash(secret),'内容审核服务尚未启用。',503)
      const {suffix,headers,payload} = command(input,session,secret,clock())
      dispatched = true
      const res = await send(endpoint+suffix,{method:payload?'POST':'GET',redirect:'error',
        headers:{Authorization:'Bearer '+secret,...headers},body:payload,signal:AbortSignal.timeout(25000)})
      if (!res.ok) {
        const code=(await res.json().catch(()=>null))?.error?.code
        if (res.status===404 && ['NOT_FOUND','SOURCE_UNAVAILABLE'].includes(code))
          throw new OperationError('原内容或举报记录已不可用，请核对当前进度。',404)
        if (res.status===412) throw new OperationError('内容或审核进度有变化，请刷新后再次核对。',412)
        if (res.status===409 && code==='INDEPENDENT_REVIEW_REQUIRED')
          throw new OperationError('这次复核需要另一位审核员处理，请转交。',409)
        if (res.status===409) throw new OperationError(code==='RESTORE_REVIEW_REQUIRED'?
          '记录需要恢复核验，暂不能处置。':'已有审核决定或处理正在进行，请刷新核对。',409)
        if ([400,422,428].includes(res.status)) throw new OperationError('请检查审核内容及版本。',400)
        throw Error('upstream rejected')
      }
      const text = await res.text()
      valid(text.length<=150000 && !text.includes(secret))
      result=project(input,JSON.parse(text),session,secret,clock())
    } catch (error) {
      const uncertain=dispatched && input.action==='resolve' &&
        (!(error instanceof OperationError) || error.status>=500)
      finish(uncertain?'unknown':'failed')
      if (uncertain) throw new OperationError('尚未确认处理结果，请刷新核对。再次提交同一决定时请保留原内容。',503)
      if (error instanceof OperationError) throw error
      throw new OperationError('暂时无法联系审核服务，请稍后重试。',503)
    }
    finish('success')
    // A logout or role change during an evidence read must suppress the response.
    check(staff.session(session).role==='owner','审核权限已失效。',403)
    return result
  }
}
