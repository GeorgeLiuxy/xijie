import { GiftRecordAction } from './GiftRecordAction'
import { useEffect, useId, useRef, useState } from 'react'
import { Bell, CaretDown, Ticket } from '@phosphor-icons/react'
import { isZh, useI18n } from '../i18n'
import { AccountPage } from './AssetWallet'
import { useGiftState } from './GiftLedger'
import { giftNoticeText, giftServiceMessage, useGiftService } from './giftServiceContext'
import type { GiftNotification } from '../serviceGifts'
import {reminderText,type ReminderNotice,type useServiceReminders} from '../serviceReminders'
import './assets.css'

const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i

function rewardSource(token: string, zh: boolean) {
  const [kind, referral, role] = token.split(':')
  if (kind === 'invite' && referral) {
    if (role === 'host') return zh ? '邀请回礼 · 你邀请的朋友已保存第一段记忆。' : 'Invitation reward · Your invited friend saved their first memory.'
    if (role === 'guest') return zh ? '受邀回礼 · 你通过邀请加入并保存了第一段记忆。' : 'Welcome reward · You joined by invitation and saved your first memory.'
  }
  const parts = token.split('.')
  if (parts.length === 2 && parts.every(part => uuid.test(part))) return zh ? '共同心愿回礼 · 感谢你参与这份心愿。' : 'Shared wish reward · Thank you for contributing.'
  return zh ? '系统回礼 · 已记入你的资产。' : 'System reward · Credited to your account.'
}

export function SystemInbox({ owner, onClose, onAssets, onNavigate, reminders, onReminder, restore }: { owner: string; restore?: string; onClose: () => void; onAssets: () => void; onNavigate?: (notification: GiftNotification, current: () => boolean) => Promise<void>;reminders?:ReturnType<typeof useServiceReminders>;onReminder?:(notice:ReminderNotice)=>void }) {
  const { lang } = useI18n()
  const zh = isZh(lang)
  const state = useGiftState(owner)
  const service = useGiftService()
  const rewards = state.usedRewards.slice().reverse()
  const balance = state.entitlements['return-stamp'] ?? 0
  const [expanded, setExpanded] = useState<string | null>(restore ?? null)
  const restored = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!restore || !restored.current) return
    restored.current.focus({ preventScroll: true })
    restored.current.scrollIntoView({block: 'center'})
  }, [restore, service?.notificationsStatus])
  const detailId = useId()
  type Failure = { id: string; navigate: boolean; message: string; removed: boolean }
  const [failure, setFailure] = useState<Failure>()
  const [busy, setBusy] = useState<string | null>(null)
  const active = useRef(true), lock = useRef(false)
  useEffect(() => { active.current = true; return () => { active.current = false } }, [owner])
  async function attempt(id: string, navigate: boolean, read: () => Promise<void>, open: () => void | Promise<void>) {
    if (lock.current) return
    lock.current = true
    setBusy(id); setFailure(undefined)
    let opening = false
    try {
      await read()
      if (navigate && active.current) { opening = true; await open() }
    } catch (error) {
      if (!active.current || error instanceof DOMException && error.name === 'AbortError') return
      const status = (error as { status?: number })?.status
      const removed = status === 404 || status === 410 || status === 403
      const message = removed ? zh ? '这条通知对应的内容已无法查看。' : 'This item is no longer available.'
        : opening ? zh ? '暂时无法打开，请重试。' : 'Couldn’t open this item. Try again.'
        : zh ? '暂时无法标为已读。' : 'Couldn’t mark this as read.'
      setFailure({ id, message, navigate, removed })
    } finally { lock.current = false; if (active.current) setBusy(null) }
  }
  function act(item: GiftNotification, navigate = false) {
    if (!service) return
    return attempt(item.id, navigate, async () => { if (!item.readAt) await service.readNotification(item.id) },
      () => onNavigate?.(item, () => active.current))
  }
  function actReminder(item: ReminderNotice, navigate = false) {
    const client = reminders?.client
    if (client) return attempt(item.id, navigate, async () => { if (!item.readAt) await client.read(item) }, () => onReminder?.(item))
  }
  function problem(id: string, retry: (navigate: boolean) => void) {
    if (!failure || failure.id !== id) return null
    return <p role="alert">{failure.message}
      {!failure.removed && <button type="button" className="min-h-11 px-2 font-medium text-sky-deep" disabled={!!busy}
        onClick={() => retry(failure.navigate)}>{zh ? '重试' : 'Retry'}</button>}
    </p>
  }
  if (service) return <AccountPage title={zh ? '系统通知' : 'System notices'} onClose={onClose}>
    {reminders?.snapshot.status==='error'&&<p className="asset-help" role="status">{zh?'纪念日提醒暂时无法读取。':'Anniversary reminders could not be loaded.'}<button onClick={()=>void reminders.client?.refresh()}>{zh?'重试':'Retry'}</button></p>}
    {reminders?.snapshot.notices.map(item => {
      const open = expanded === item.id
      return <article key={item.id} className="asset-notice">
        <button disabled={!!busy} className="asset-notice-toggle" aria-expanded={open} aria-controls={open ? detailId : undefined}
          onClick={() => { setExpanded(open ? null : item.id); setFailure(undefined); if (!open && !item.readAt) void actReminder(item) }}>
          <span className="asset-glyph"><Bell weight="duotone" aria-hidden/></span>
          <span className="asset-row-copy"><small>{zh ? '西界系统' : 'Elynear system'}</small><b>{reminderText(item, zh)}</b></span>
          <CaretDown className="asset-disclose" aria-hidden/>
        </button>
        {open && <div id={detailId} className="asset-notice-detail">
          <p>{zh ? '留一点时间，和 TA 说说话吧。' : 'Take a moment to spend some time together.'}</p>
          <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString(lang)}</time>
          {problem(item.id, next => void actReminder(item, next))}
          <div className="asset-notice-balance"><span>{item.readAt ? zh ? '已读' : 'Read' : zh ? '未读' : 'Unread'}</span>
            {failure?.id !== item.id && <button disabled={!!busy || !onReminder} onClick={() => void actReminder(item, true)}>{zh ? '查看 TA' : 'View profile'} ›</button>}</div>
        </div>}
      </article>
    })}
    {service.notificationsStatus !== 'ready' && <p className="asset-help" role="status">{service.notificationsStatus === 'loading' ? zh ? '正在读取通知…' : 'Loading notices…' : giftServiceMessage(service.notificationsError, zh)}<GiftRecordAction code={service.notificationsError} zh={zh} retry={() => void service.refresh()} /></p>}
    {service.notifications.map(item => {
      const open = expanded === item.id
      return <article key={item.id} className="asset-notice">
        <button ref={item.id === restore ? restored : undefined} disabled={!!busy} className="asset-notice-toggle" aria-expanded={open} aria-controls={open ? detailId : undefined}
          onClick={() => { setExpanded(open ? null : item.id); setFailure(undefined); if (!open && !item.readAt) void act(item) }}>
          <span className="asset-glyph"><Bell weight="duotone" aria-hidden /></span><span className="asset-row-copy"><small>{zh ? '西界系统' : 'Elynear system'}</small><b>{giftNoticeText(item.type, zh)}</b></span><CaretDown className="asset-disclose" aria-hidden />
        </button>
        {open && <div id={detailId} className="asset-notice-detail">
          <p>{item.type === 'gift_received' ? zh ? 'TA 捎来了一份心意，可以打开看看。' : 'A gift from them is ready for you to open.' : item.type === 'gift_failed' ? zh ? '这次投递未完成，可以查看寄件记录。' : 'This delivery was not completed. You can review its record.' : zh ? '这份心意已经送达，可以查看回执。' : 'Your gift has arrived. You can view its receipt.'}</p>
          <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString(lang)}</time>
          {problem(item.id, next => void act(item, next))}
          <div className="asset-notice-balance"><span>{item.readAt ? zh ? '已读' : 'Read' : zh ? '未读' : 'Unread'}</span>{failure?.id !== item.id && <button disabled={!!busy || !onNavigate} onClick={() => void act(item, true)}>{item.target.kind === 'received_gift' ? zh ? '查看礼物' : 'View gift' : zh ? '查看回执' : 'View receipt'} ›</button>}</div>
        </div>}
      </article>
    })}
    {service.notificationsStatus === 'ready' && !service.notifications.length && (!reminders || reminders.snapshot.status === 'ready' && !reminders.snapshot.notices.length) && <div className="asset-empty asset-inbox-empty"><Bell size={31} weight="duotone" aria-hidden /><p>{zh ? '还没有系统通知。' : 'No system notices yet.'}</p></div>}
  </AccountPage>
  return <AccountPage title={zh ? '系统通知' : 'System notices'} onClose={onClose}>
    {rewards.map(token => {
      const open = expanded === token
      return <article key={token} className="asset-notice">
        <button className="asset-notice-toggle" aria-expanded={open} aria-controls={open ? detailId : undefined} onClick={() => setExpanded(open ? null : token)}>
          <span className="asset-glyph asset-ticket"><Ticket weight="duotone" aria-hidden /></span>
          <span className="asset-row-copy"><small>{zh ? '西界系统' : 'Elynear system'}</small><b>{zh ? '基础赠礼券到账' : 'Gift voucher added'}</b></span>
          <span className="asset-grant">{zh ? '+1 张' : '+1'}</span><CaretDown className="asset-disclose" aria-hidden />
        </button>
        {open && <div id={detailId} className="asset-notice-detail">
          <p>{rewardSource(token, zh)}</p>
          <p>{zh ? '每张券可寄一件 1 至 8 邮资的基础礼物。选好一件可用的礼物后，选择「基础赠礼券」寄出。' : 'Each voucher covers one eligible gift worth 1–8 postage. Choose the voucher when sending a single gift.'}</p>
          <div className="asset-notice-balance"><span>{zh ? `当前可用 ${balance} 张` : `Vouchers available: ${balance}`}</span>
            <button onClick={() => onAssets()}>{zh ? '查看资产' : 'View assets'} ›</button></div>
        </div>}
      </article>
    })}
    {!rewards.length && <div className="asset-empty asset-inbox-empty"><Bell size={31} weight="duotone" aria-hidden /><p>{zh ? '还没有系统通知。' : 'No system notices yet.'}</p></div>}
  </AccountPage>
}
