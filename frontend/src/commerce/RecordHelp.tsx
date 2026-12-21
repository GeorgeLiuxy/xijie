import { useEffect, useRef, useState } from 'react'
import { PaymentSupport } from './PaymentSupport'
import type { OrderServiceContext } from './serviceOrders'
import { OperatorContact } from '../auth/VerificationHelp'

type Reference = { kind:'purchase'|'order'|'delivery'; id:string; zh:boolean; context?:OrderServiceContext }
const identifier = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i

export function RecordHelp(props:Reference) {
  if (!identifier.test(props.id)) return null
  return <HelpDetails key={[props.kind,props.id,props.context?.accountId,props.context?.sessionId].join('.')} {...props} />
}

function HelpDetails({kind,id,zh,context}:Reference) {
  const [open,setOpen] = useState(false)
  const [result,setResult] = useState<'copied'|'manual'>()
  const reference = useRef<HTMLDetailsElement>(null)
  const label = kind==='delivery' ? zh?'寄件编号':'Delivery number'
    : kind==='purchase' ? zh?'交易编号':'Purchase number' : zh?'订单编号':'Order number'
  useEffect(() => {
    if (open) reference.current?.scrollIntoView({block:'start'})
    else setResult(undefined)
  },[open])
  async function copyNumber() {
    try {
      await navigator.clipboard.writeText(id)
      setResult('copied')
    } catch { setResult('manual') }
  }
  return <details ref={reference} className="record-help my-2 w-full min-w-0 text-left text-sm leading-relaxed text-ink-soft"
    data-kind={kind} onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary className="min-h-11 cursor-pointer py-2.5 text-center underline underline-offset-4">
      {kind==='order' ? zh?'这笔订单需要帮助？':'Need help with this order?'
        : zh?label+'与帮助':label+' and help'}
    </summary>
    {open && <div className="border-line border-y py-3 [overflow-wrap:anywhere]">
      <div>
        <div className="flex flex-wrap items-center justify-between gap-x-3">
          <span>{label}</span>
          <button type="button" className="min-h-11 underline underline-offset-4" onClick={copyNumber}>
            {zh?'复制编号':'Copy number'}
          </button>
        </div>
        <bdi dir="ltr" className="block select-all font-mono text-[13px] text-ink [overflow-wrap:anywhere] [user-select:all]">{id}</bdi>
        <p role="status" className="mt-1 min-h-6">{result==='copied' ? zh?'已复制编号。':'Number copied.'
          : result==='manual' ? zh?'请长按或选中上方编号，手动复制。':'Select or press and hold the number above to copy it.' : null}</p>
      </div>
      <p className="mt-2">{zh?'求助时请先提供这个编号。请勿发送聊天截图、购买凭证、验证码或银行资料。'
        :'Start with this number. Keep chats, purchase receipts, verification codes and bank details private.'}</p>
      {context && kind!=='delivery' && <PaymentSupport kind={kind} id={id} context={context} zh={zh}/>}
      <OperatorContact mode="record" zh={zh}/>
    </div>}
  </details>
}
