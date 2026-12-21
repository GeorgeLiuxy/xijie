import { checkoutDeadline, OrderServiceError, type OrderServiceContext } from './serviceOrders'

const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i
const validId=(v:unknown):v is string=>typeof v==='string' && uuid.test(v)
const when=(v:unknown)=>typeof v==='string' && Number.isFinite(Date.parse(v))
const malformed=()=>new OrderServiceError(502,'INVALID_RESPONSE')
export type SupportTarget='purchase'|'order'
export type SupportIssue='missing'|'balance'|'refund'|'delivery'
export type SupportItem={
  ticket:string; version:number; issue:SupportIssue; openedAt:string; updatedAt:string; deliveryId:string|null
  status:'received'|'checking'|'waiting'|'finance'|'resolved'
  outcome:'credited'|'no_refund'|'released'|'cancelled'|'refunded'|'reviewed'|'delivered'|'returned'|null
}
export type HistoryItem=SupportItem & {purchaseId:string;orderId:string|null}
export type SupportCommand={key:string;body:{version:number;issue:SupportIssue;deliveryId?:string}}
type ResponseItem={enabled:boolean;reference:string;item:SupportItem|null}

function item(value:SupportItem):SupportItem {
  if (!value || typeof value.ticket!=='string' || !/^ELY-[1-9][0-9]{11}$/.test(value.ticket) ||
      !Number.isSafeInteger(value.version) || value.version<1 || !when(value.openedAt) || !when(value.updatedAt) ||
      Date.parse(value.updatedAt)<Date.parse(value.openedAt) ||
      !['missing','balance','refund','delivery'].includes(value.issue) ||
      (value.issue==='delivery'?!validId(value.deliveryId):value.deliveryId!==null) ||
      !['received','checking','waiting','finance','resolved'].includes(value.status) ||
      (value.status==='resolved'?!value.outcome||!['credited','no_refund','released','cancelled','refunded','reviewed','delivered','returned'].includes(value.outcome)
        :value.outcome!==null) || (['delivered','returned'].includes(value.outcome??'') && value.issue!=='delivery')
      || (['no_refund','released'].includes(value.outcome??'') && value.issue!=='refund')) throw malformed()
  const {ticket,version,issue,openedAt,updatedAt,deliveryId,status,outcome}=value
  return {ticket,version,issue,openedAt,updatedAt,deliveryId,status,outcome}
}

async function request(context:OrderServiceContext,path:string,signal:AbortSignal,command?:SupportCommand) {
  if (!validId(context.accountId)||!validId(context.sessionId)) throw malformed()
  const controller=new AbortController()
  const cancel=()=>controller.abort()
  signal.addEventListener('abort',cancel,{once:true})
  const stop=checkoutDeadline(controller)
  function check() { if (signal.aborted||controller.signal.aborted) throw new DOMException('Canceled','AbortError') }
  try {
    check()
    const response=await fetch('/v1/'+path,{
      method:command?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',
      signal:controller.signal, headers:{'X-Xijie-Expected-Session':context.sessionId,
        ...(command?{'Content-Type':'application/json','Idempotency-Key':command.key}:{})},
      body:command?JSON.stringify(command.body):undefined,
    })
    check()
    if (response.status===401) context.onUnauthorized()
    const value=await response.json().catch(()=>null)
    check()
    if (!response.ok) throw new OrderServiceError(response.status,value?.error?.code??'UNAVAILABLE')
    if (typeof value?.data?.enabled!=='boolean') throw malformed()
    return value.data
  } finally { stop(); signal.removeEventListener('abort',cancel) }
}

export async function supportCase(context:OrderServiceContext,kind:SupportTarget,id:string,signal:AbortSignal,command?:SupportCommand):Promise<ResponseItem> {
  if (!validId(id)) throw malformed()
  let exact:SupportCommand|undefined
  if (command) {
    const {issue,version,deliveryId}=command.body
    if (!validId(command.key)||!Number.isSafeInteger(version)||version<0||
      !['missing','balance','refund','delivery'].includes(issue)||(issue==='delivery'?!validId(deliveryId):deliveryId!==undefined)) throw malformed()
    exact={key:command.key,body:{version,issue,...(deliveryId?{deliveryId}:{})}}
  }
  const result=await request(context,(kind==='order'?'orders/':'play/purchases/')+id+'/support',signal,exact)
  if (result.reference!==id) throw malformed()
  const record=result.item===null?null:item(result.item)
  if (exact && (!record || record.version<=exact.body.version)) throw malformed()
  return {enabled:result.enabled,reference:id,item:record}
}

export async function supportHistory(context:OrderServiceContext,signal:AbortSignal,before?:string) {
  if (before!==undefined && !validId(before)) throw malformed()
  const result=await request(context,'play/purchases/support/history'+(before?'?before='+before:''),signal)
  const rows:HistoryItem[]=result.items
  if (!Array.isArray(rows)||rows.length>20 || result.next!==null && (!validId(result.next) || result.next===before ||
      rows.length!==20 || rows[19]?.purchaseId!==result.next)) throw malformed()
  const items=rows.map(row=>{
    if (!validId(row?.purchaseId) || row.purchaseId===before || (row.orderId!==null&&!validId(row.orderId))) throw malformed()
    return {...item(row),purchaseId:row.purchaseId,orderId:row.orderId}
  })
  if (new Set(items.map(row=>row.purchaseId)).size!==items.length || new Set(items.map(row=>row.ticket)).size!==items.length) throw malformed()
  return {items,next:result.next as string|null}
}
