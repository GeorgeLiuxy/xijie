import { useCallback, useEffect, useRef, useState } from 'react'
import { OrderServiceError, type OrderServiceContext } from './serviceOrders'
import { supportCase, supportHistory, type HistoryItem, type SupportCommand, type SupportIssue, type SupportItem, type SupportTarget } from './serviceSupport'

type Props={context:OrderServiceContext;zh:boolean}
const issues={
  missing:['付款后还没收到邮资','Postage hasn’t arrived'],
  balance:['邮资余额不对','My postage balance looks wrong'],
  refund:['想核对退款进度','Check refund progress'],
  delivery:['核对这笔邮资寄出的礼物','Check a gift sent with this postage'],
} as const
const messages={
  received:['已收到，等待客服接手。','Received. Waiting for support.'],
  checking:['客服正在核对。','Support is checking your request.'],
  waiting:['仍在核对，稍后会继续跟进。请勿重复付款。','We’ll check again. Please don’t pay again.'],
  no_refund:['核对时未查到退款申请。如需退款，请查看原订单的退款选项。','No refund request was found at the time of review. See the original order for refund options.'],
  released:['退款未完成，已解除邮资预留。请查看原订单及资产明细。','The refund did not go through. Reserved postage was released. Check your order and wallet.'],
  finance:['已交财务核对。','Sent to the payments team for review.'],
  credited:['原订单有邮资入账记录。请在资产里核对后续使用情况。','The original order was credited. Check your wallet for later activity.'],
  cancelled:['商店已取消这笔购买。','The store cancelled this purchase.'],
  refunded:['已核实商店退款记录，具体到账时间请查看原付款方式。','The store refund was verified. Check your payment method for the transfer.'],
  reviewed:['财务已完成核对，详情请查看原订单或凭编号联系支持。','The payments team completed the review. Check your order or contact support with this number.'],
  delivered:['寄件已抵达。请在礼物记录中打开原回执查看。','The gift arrived. Open the original receipt in your gift records.'],
  returned:['寄件未送达，已记录撤销。实际余额请查看资产明细。','Delivery failed and the debit was reversed. Check your wallet for the current balance.'],
} as const
const textButton='min-h-11 py-2 underline underline-offset-4 text-ink'
function progress(item:SupportItem,zh:boolean) {
  const key=item.outcome??(item.status==='resolved'?'checking':item.status)
  return messages[key][zh?0:1]
}
function validReceipt(value:string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.trim())
}

// Manual checks only. Closing the sheet aborts transport, never a case already
// accepted by the service. A new view reads the latest version before writing.
export function PaymentSupport({context,zh,kind,id,inHistory}:{kind:SupportTarget;id:string;inHistory?:boolean}&Props) {
  const copy=(a:string,b:string)=>zh?a:b
  const [caseData,setCaseData]=useState<Awaited<ReturnType<typeof supportCase>>>()
  const [busy,setBusy]=useState(true),[error,setError]=useState<'lookup'|'unconfirmed'|'changed'|'mismatch'|'unavailable'>()
  const [editing,setEditing]=useState(false),[issue,setIssue]=useState<SupportIssue|''>(''),[delivery,setDelivery]=useState('')
  const latest=useRef(context)
  latest.current=context
  const form=useRef<HTMLFieldSetElement>(null)
  const alerts=useRef<HTMLDivElement>(null)
  useEffect(()=>{
    if (error) alerts.current?.scrollIntoView({ block:'nearest' })
    else if (editing && !issue) form.current?.scrollIntoView({ block:'start' })
  },[editing, issue, error])
  const command=useRef<SupportCommand|undefined>(undefined),active=useRef<AbortController|null>(null)
  const current=caseData?.item
  const check=useCallback(async(write?:SupportCommand)=>{
    if (active.current) return
    const controller=active.current=new AbortController()
    setBusy(true);setError(undefined)
    try {
      const next=await supportCase(latest.current,kind,id,controller.signal,write)
      if (controller.signal.aborted) return
      command.current=undefined
      setCaseData(next)
      if (write || next.item && !next.item.outcome) {
        setEditing(false);setIssue('');setDelivery('')
      }
    } catch (cause) {
      if (controller.signal.aborted) return
      if (cause instanceof OrderServiceError && [401,403,404].includes(cause.status)) {
        setCaseData(undefined)
        setEditing(false)
        setIssue('');setDelivery('');command.current=undefined
        setError(write?'unavailable':undefined)
      } else if (write && cause instanceof OrderServiceError && ['SUPPORT_CHANGED','SUPPORT_UNAVAILABLE','DELIVERY_NOT_LINKED'].includes(cause.code)) {
        command.current=undefined
        setError(cause.code==='DELIVERY_NOT_LINKED'?'mismatch':'changed')
      } else setError(write?'unconfirmed':'lookup')
    } finally {
      if (!controller.signal.aborted) {active.current=null;setBusy(false)}
    }
  },[kind,id])
  useEffect(()=>{
    void check()
    return ()=>{active.current?.abort();active.current=null}
  },[check])
  const canSubmit=!!issue && (issue!=='delivery'||validReceipt(delivery))
  function submit() {
    if (!issue || !canSubmit || busy || command.current || !caseData?.enabled || current && !current.outcome) return
    const key=crypto.randomUUID()
    command.current={key,body:{version:current?.version??0,issue,...(issue==='delivery'?{deliveryId:delivery.trim().toLowerCase()}:{})}}
    void check(command.current)
  }
  if (!caseData?.enabled && !current && !busy && !error) return null
  const locked=busy||!!command.current||error==='changed'||error==='lookup'
  return <div className="payment-support border-line mt-3 border-t pt-3">
    {current && <div role="status" className="space-y-1">
      {!inHistory && <p className="text-ink">{copy('售后编号','Support reference')} <bdi className="select-all font-mono">{current.ticket}</bdi></p>}
      <p>{issues[current.issue][zh?0:1]} · {new Date(current.updatedAt).toLocaleString(zh?'zh-CN':'en')}</p>
      {current.deliveryId && <details>
        <summary className="min-h-11 cursor-pointer py-2">{copy('寄件编号','Delivery number')} <bdi>…{current.deliveryId.slice(-8)}</bdi></summary>
        <bdi className="select-all font-mono [user-select:all]">{current.deliveryId}</bdi>
      </details>}
      <p>{current.outcome && copy('已结案。','Closed. ')}{progress(current,zh)}</p>
    </div>}
    {busy && <p role="status">{command.current?copy('正在提交…','Submitting…'):copy('正在核对售后记录…','Checking support history…')}</p>}
    {error && <div ref={alerts} role="alert" className="scroll-mb-20">
      <p>{error==='mismatch'?copy('这份寄件未能与这笔购买对应，请核对编号或选择其他问题。','We couldn’t link that gift to this purchase. Check the number or choose another issue.')
        :error==='unconfirmed'?copy('尚未确认是否收到。重试会沿用这次申请。','We couldn’t confirm receipt. Retry the same request.')
        :error==='changed'?copy('记录或受理状态已变化，请先查询进度。','The record or availability changed. Check progress first.')
        :copy('暂时无法读取售后记录。可保留编号联系支持。','Support history is unavailable. Keep your number to contact support.')}</p>
      {error!=='mismatch' && <button type="button" className={textButton} disabled={busy} onClick={()=>void check(command.current)}>
        {error==='unconfirmed'?copy('重试这次申请','Retry this request'):copy('重新查询','Check again')}
      </button>}
    </div>}
    {!error && current && !editing && <button type="button" className={textButton} disabled={busy} onClick={()=>void check()}>{copy('查询售后进度','Check support progress')}</button>}
    {caseData?.enabled && (!current || current.outcome) && (!editing
      ? <button type="button" className={textButton+' ml-2'} disabled={locked} onClick={()=>setEditing(true)}>{current?copy('仍有疑问，重新核对','Reopen this request'):copy('请客服核对','Ask support to check')}</button>
      : <div className="grid min-w-0 gap-2 pt-2">
        <fieldset ref={form} disabled={locked} className="min-w-0 scroll-mt-2">
          <legend className="font-semibold text-ink">{copy('想核对什么？','What should we check?')}</legend>
          {(Object.keys(issues) as SupportIssue[]).filter(k=>k!=='delivery'||kind==='order').map(key=>
            <label key={key} className="flex min-h-12 cursor-pointer items-center gap-3 border-b border-line py-2 text-ink">
              <input type="radio" value={key} name={'issue-'+kind+'-'+id} checked={issue===key}
                className="size-5 shrink-0 scroll-mb-20 accent-sky-deep"
                onChange={()=>{setIssue(key);setError(undefined)}} />
              {issues[key][zh?0:1]}
            </label>)}
        </fieldset>
        {issue==='delivery' && <label className="grid min-w-0 gap-1">{copy('寄件编号（从原回执复制）','Delivery number from the original receipt')}
          <textarea rows={2} spellCheck={false} autoComplete="off" maxLength={100} value={delivery} disabled={locked}
            className="border-line w-full min-w-0 scroll-mb-24 rounded-xl border bg-canvas p-2 font-mono text-base text-ink"
            onChange={e=>{setDelivery(e.target.value);setError(undefined)}}/>
        </label>}
        {issue && <p>{copy('仅核对记录，不扣款、不发起退款。进度可在订单记录查看。','This checks your records without charging you or starting a refund. Track it in Order history.')}</p>}
        <div className="sticky bottom-0 flex items-center gap-3 bg-canvas py-2 pb-[max(8px,var(--app-safe-bottom))]">
          <button type="button" className="btn-dark min-h-12 flex-1 rounded-full px-3 py-2 font-medium disabled:opacity-50"  disabled={locked||!canSubmit} onClick={submit}>{copy('提交核对申请','Submit request')}</button>
          <button type="button" className={textButton} disabled={locked} onClick={()=>{setEditing(false);setError(undefined);setIssue('');setDelivery('')}}>{copy('取消','Cancel')}</button>
        </div>
      </div>)}
  </div>
}

function HistoryRow({item,context,zh}:Props & {item:HistoryItem}) {
  const [expanded,setExpanded]=useState(false)
  return <li className="border-line border-t py-1">
    <details onToggle={e=>setExpanded(e.currentTarget.open)}>
      <summary className="min-h-11 cursor-pointer py-2.5 text-ink">
        {issues[item.issue][zh?0:1]} · {new Date(item.openedAt).toLocaleDateString(zh?'zh-CN':'en')}
        <span className="block text-xs text-ink-soft"><bdi className="font-mono">{item.ticket}</bdi></span>
      </summary>
      {expanded && <PaymentSupport inHistory context={context} zh={zh}
        kind={item.orderId?'order':'purchase'} id={item.orderId??item.purchaseId}/>}
    </details>
  </li>
}

// An unfulfilled purchase may not yet have an order. Always look up prior
// requests for this session, including when the Play client is unavailable.
export function SupportHistory({context,zh}:Props) {
  const [items,setItems]=useState<HistoryItem[]>([])
  const [next,setNext]=useState<string|null>(null)
  const [busy,setBusy]=useState(false),[failed,setFailed]=useState(false)
  const latest=useRef(context)
  latest.current=context
  const active=useRef<AbortController|null>(null)
  const fetchPage=useCallback(async(before?:string)=>{
    if (active.current) return
    const controller=active.current=new AbortController()
    setBusy(true);setFailed(false)
    try {
      const page=await supportHistory(latest.current,controller.signal,before)
      if (controller.signal.aborted) return
      setItems(rows=>before?[...rows,...page.items.filter(item=>!rows.some(row=>row.ticket===item.ticket))]:page.items)
      setNext(page.next)
    } catch (error) {
      if (controller.signal.aborted) return
      if (error instanceof OrderServiceError && [401,403,404].includes(error.status)) {
        setItems([]);setNext(null)
      } else setFailed(true)
    } finally {
      if (!controller.signal.aborted) {active.current=null;setBusy(false)}
    }
  },[])
  useEffect(()=>{
    void fetchPage()
    return ()=>{active.current?.abort();active.current=null}
  },[fetchPage])
  if (!items.length && !failed && !next) return null
  return <div className="support-history my-2 text-sm leading-relaxed text-ink-soft [overflow-wrap:anywhere]">
    {!!items.length && <details>
      <summary className="min-h-11 cursor-pointer py-2.5 text-ink">{zh?'售后记录':'Support history'}</summary>
      <ul>{items.map(item=><HistoryRow key={item.ticket} item={item} context={context} zh={zh}/>)}</ul>
      {next && !failed && <button type="button" className={textButton} disabled={busy}
        onClick={()=>void fetchPage(next)}>{zh?'更早的记录':'Earlier requests'}</button>}
    </details>}
    {failed && <div role="alert">
      <p>{zh?'暂时无法读取售后记录。':'Couldn’t load support history.'}</p>
      <button type="button" className={textButton} disabled={busy} onClick={()=>void fetchPage(next??undefined)}>
        {zh?'重新读取售后记录':'Retry support history'}
      </button>
    </div>}
  </div>
}
