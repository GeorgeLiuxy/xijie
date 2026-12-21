import { body } from './client-api.mjs'
import { check, OperationError } from './errors.mjs'

const base = 'http://127.0.0.1:3101/v1/ops/governance'
const uuid = v => typeof v === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v)
const validText = (v,n=300) => typeof v === 'string' && !!v.trim() &&
  [...v].length <= n && !/\p{C}/u.test(v.replace(/[\r\n\t]/g,''))
const version = v => Number.isSafeInteger(v) && v>0
const source = v => ['image','report'].includes(v)
const penalty = v => ['warning','restrict','suspend'].includes(v)
const time = v => typeof v === 'string' && Number.isFinite(Date.parse(v))
const actions = new Map([['list','governance_list'],['issue','governance_issue'],['resolve','governance_resolve']])
const exact = (v,keys) => Object.keys(v).length===keys.length && keys.every(k=>Object.hasOwn(v,k))
const valid = ok => check(ok,'治理服务返回的结果无法核对，请刷新。',502)
function command(v) {
  if(v.action==='list'){
    check(exact(v,['action','status',...('cursor' in v?['cursor']:[])]) && ['active','appealed','closed'].includes(v.status)
      && (!('cursor' in v)||uuid(v.cursor)),'请选择状态并检查页码。')
    return {path:'?status='+v.status+'&limit=20'+(v.cursor?'&cursor='+v.cursor:'')}
  }
  check(uuid(v.key) && validText(v.reason),'请填写面向用户的说明，最多 300 字。')
  const headers={'Content-Type':'application/json','Idempotency-Key':v.key}
  if(v.action==='issue'){
    check(exact(v,['action','sourceType','sourceId','penalty','days','reason','key']) && source(v.sourceType) &&
      uuid(v.sourceId) && penalty(v.penalty) && (v.penalty==='warning'?v.days===0:[1,3,7,30].includes(v.days)),
      '请核对原审核记录、处置方式与期限。')
    return {path:'',headers,payload:{sourceType:v.sourceType,sourceId:v.sourceId,action:v.penalty,days:v.days,reason:v.reason.trim()}}
  }
  check(exact(v,['action','id','version','key','decision','reason']) && uuid(v.id) &&
    version(v.version) && ['release','accept','reject'].includes(v.decision),'请核对记录、版本与处理方式。')
  return {path:'/'+v.id+'/resolve',headers:{...headers,'If-Match':'"v'+v.version+'"'},
    payload:{decision:v.decision,reason:v.reason.trim()}}
}
function project(r) {
  valid(r && uuid(r.id) && uuid(r.sourceId) && source(r.sourceType) && penalty(r.action) &&
    version(r.version) && time(r.createdAt) && (r.expiresAt===null||time(r.expiresAt)) &&
    ['active','appealed','released','expired','overturned'].includes(r.status) && validText(r.reason) &&
    (r.appealNote===null||validText(r.appealNote,500)) && [null,'accept','reject'].includes(r.appealDecision) &&
    (r.resolutionReason===null||validText(r.resolutionReason)))
  const {id,sourceId,sourceType,action,version:rev,createdAt,expiresAt,status,reason,appealNote,appealDecision,resolutionReason}=r
  valid(r.expiredWhilePending===undefined || typeof r.expiredWhilePending==='boolean' &&
    (!r.expiredWhilePending || status==='appealed' && expiresAt!==null))
  valid(r.needsAnotherReviewer===undefined || typeof r.needsAnotherReviewer==='boolean' && (!r.needsAnotherReviewer || status==='appealed'))
  return {id,sourceId,sourceType,action,version:rev,createdAt,expiresAt,status,reason,appealDecision,resolutionReason,
    ...(r.expiredWhilePending?{expiredWhilePending:true}:{}),
    ...(r.needsAnotherReviewer?{needsAnotherReviewer:true,appealNote:null}:{appealNote})}
}
export function governanceApi(staff,credential,send=fetch) {
  return async (req,session)=>{
    const v=await body(req)
    check(actions.has(v?.action),'请选择治理操作。')
    const ref=v.action==='issue'?v.sourceId:v.id
    const finish=staff.contentAccess(session,actions.get(v.action),uuid(ref)?ref:undefined)
    let dispatched=false,result
    try{
      const secret=typeof credential==='function'?credential(staff.session(session).username):credential
      check(typeof secret==='string' && /^[a-f0-9]{64}$/.test(secret),'账号治理暂未启用。',503)
      const {path,headers,payload}=command(v)
      dispatched=true
      const response=await send(base+path,{method:payload?'POST':'GET',redirect:'error',
        headers:{Authorization:'Bearer '+secret,...headers},body:payload?JSON.stringify(payload):undefined,
        signal:AbortSignal.timeout(16000)})
      if(!response.ok){
        if(response.status===409 && (await response.json().catch(()=>null))?.error?.code==='INDEPENDENT_REVIEW_REQUIRED')
          throw new OperationError('这次申诉需要另一位审核员复核，请转交。',409)
        if([400,422,428].includes(response.status))throw new OperationError('请检查处置依据、期限和说明。',400)
        if(response.status===404)throw new OperationError('未能核实记录或责任归属，请返回原审核记录核对。',404)
        if([409,412].includes(response.status))throw new OperationError('当前记录已处理、已变化或不符合处置条件，请刷新核对。',response.status)
        throw Error('Unavailable')
      }
      const text=await response.text()
      valid(text.length<=150000 && !text.includes(secret))
      const {data,page}=JSON.parse(text)
      if(v.action==='list'){
        valid(Array.isArray(data) && data.length<=20 && (page?.nextCursor===null||uuid(page?.nextCursor)))
        result={data:data.map(project),page:{nextCursor:page.nextCursor}}
      } else {
        const row=project(data)
        valid(v.action==='issue'?row.sourceType===v.sourceType && row.sourceId===v.sourceId && row.action===v.penalty:
          row.id===v.id && row.version>v.version)
        result={data:row}
      }
    }catch(error){
      const uncertain=dispatched && v.action!=='list' && (!(error instanceof OperationError)||error.status>=500)
      finish(uncertain?'unknown':'failed')
      if(uncertain)throw new OperationError('结果尚未确认，请先刷新核对。重试时请保持原决定和说明不变。',503)
      if(error instanceof OperationError)throw error
      throw new OperationError('暂时无法读取治理记录，请稍后再试。',503)
    }
    finish('success')
    check(staff.session(session).role==='owner','治理权限已失效。',403)
    return result
  }
}
