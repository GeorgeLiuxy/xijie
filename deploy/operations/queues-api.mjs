import { controlRequest } from './control-socket.mjs'
import { OperationError } from './errors.mjs'

const purposes=['text_reply','letter_reply','offline_life','gather_reply','photo_reply','story_branch','encounters','chat_push']
const signals=['recent','unseen','stale','changing','inactive','interrupted']
const date=value=>typeof value==='string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString()===value
const count=value=>Number.isSafeInteger(value) && value>=0
const unavailable=()=>new OperationError('暂时无法核对处理进度。请查看对话服务和内部连接后重试。',503)

// Only these aggregates can cross the staff HTTP boundary. Refuse a partial,
// stale or contradictory snapshot rather than guessing that missing rows are idle.
export function projectQueues(value) {
  if (!date(value?.at) || Date.now()-Date.parse(value.at)>30000 || Date.parse(value.at)-Date.now()>5000 ||
      !Array.isArray(value.rows) || value.rows.length!==purposes.length) throw unavailable()
  const rows=purposes.map(purpose=>{
    const source=value.rows.find(r=>r?.purpose===purpose)
    if (!source || !signals.includes(source.signal)) throw unavailable()
    const {signal,seen,waiting,scheduled,oldest,next,running,expired,retried,plansDue,failed,blocked,lastSuccess}=source
    const plans=purpose==='encounters'
    const jobs=!plans && purpose!=='chat_push'
    if (![waiting,scheduled].every(count) || (seen!==null && !date(seen)) ||
        (['recent','stale','interrupted'].includes(signal) && seen===null) ||
        (waiting ? !date(oldest) || oldest>value.at : oldest!==null) ||
        (scheduled ? !date(next) || next<value.at : next!==null) ||
        (plans ? ![running,expired,retried].every(v=>v===null)
          : ![running,expired,retried].every(count) || expired>running || retried>waiting+scheduled) ||
        (purpose==='offline_life' ? !count(plansDue) : plansDue!==null) ||
        (jobs ? ![failed,blocked].every(count) || (lastSuccess!==null && (!date(lastSuccess) || lastSuccess>value.at))
          : ![failed,blocked,lastSuccess].every(v=>v===null))) throw unavailable()
    return {purpose,signal,seen,waiting,scheduled,oldest,next,running,expired,retried,plansDue,failed,blocked,lastSuccess}
  })
  return {at:value.at,rows}
}

export function queuesApi(staff,socketPath) {
  return async token=>{
    const finish=staff.contentAccess(token,'queues_view')
    let result
    try {
      if (!socketPath) throw unavailable()
      result=projectQueues(await controlRequest(socketPath,{action:'queues'}))
    } catch {
      finish('unknown')
      throw unavailable()
    }
    try { staff.session(token) }
    catch (error) { finish('failed'); throw error }
    finish('success')
    return result
  }
}
