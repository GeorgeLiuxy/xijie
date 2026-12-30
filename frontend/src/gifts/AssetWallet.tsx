import { GiftRecordAction } from './GiftRecordAction'
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { isZh, useI18n } from '../i18n'
import { I, NightCtx, useStatusTone } from '../ui'
import { giftLedgerUsage } from '../serviceGifts'
import { PurchaseEntry } from '../commerce/PurchaseEntry'
import { giftServiceMessage, useGiftService } from './giftServiceContext'
import { getGift } from './catalog'
import { GiftIcon } from './GiftIcon'
import { useGiftState } from './GiftLedger'
import './assets.css'

export function AccountPage({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const { t } = useI18n()
  const night = useContext(NightCtx)
  useStatusTone(night ? 'light' : 'dark')
  const back = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const before = document.activeElement
    back.current?.focus({ preventScroll: true })
    return () => { if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true }) }
  }, [])
  return <section className="asset-page" role="dialog" aria-modal="true" aria-label={title} onKeyDown={event => {
    if (event.key === 'Escape') { event.stopPropagation(); onClose() }
    if (event.key !== 'Tab') return
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
    const first = buttons[0], last = buttons[buttons.length - 1]
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
    if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
  }}>
    <header className="asset-header"><button ref={back} onClick={onClose} aria-label={t('common.back')}><I.Back /></button><h1>{title}</h1></header>
    <div className="asset-scroll scroll-quiet">{children}</div>
  </section>
}

export function AssetWallet({ owner, onClose, onPurchase, onOrders }: {
  owner: string
  onClose: () => void
  onPurchase?: () => void
  onOrders?: () => void
}) {
  const { lang } = useI18n()
  const zh = isZh(lang)
  const state = useGiftState(owner)
  const service = useGiftService()
  const ready = !service || service.status === 'ready'
  const [tab, setTab] = useState<'items' | 'usage'>('items')
  const inventory = Object.entries(state.inventory).filter(([, count]) => count > 0)
  const usage = state.receipts.filter(receipt => receipt.source !== 'trial' || receipt.cost > 0).slice().reverse()
  const serviceUsage = service ? giftLedgerUsage(service.ledger, state.receipts) : []
  const inventoryTitle = zh ? '背包礼物' : 'Gifts in your bag'
  const balanceReady = !service || service.status === 'ready'
  const needsRecords = service?.status === 'error' && (service.error === 'GIFT_STORAGE_PERMISSION_REQUIRED' || service.error === 'GIFT_PERMISSION_REQUIRED')
  const usageTitle = zh ? '使用记录' : 'Usage history'

  return <AccountPage title={zh ? '资产与记录' : 'Assets and records'} onClose={onClose}>
    <dl className="asset-balances">
      <div><dt>{zh ? service ? '邮资' : '试用邮资' : service ? 'Postage' : 'Trial postage'}</dt><dd>{service && service.status !== 'ready' ? '—' : state.credits}</dd></div>
      <div><dt>{zh ? '基础赠礼券' : 'Gift vouchers'}</dt><dd>{service && service.status !== 'ready' ? '—' : state.entitlements['return-stamp'] ?? 0}<small>{zh ? '张' : ''}</small></dd></div>
    </dl>
    {service && !ready && !needsRecords && <p className="asset-help" role="status">{service.status === 'loading' ? zh ? '正在读取资产…' : 'Loading assets…' : giftServiceMessage(service.error, zh)}{service.status === 'error' && <GiftRecordAction code={service.error} zh={zh} retry={() => void service.refresh()} />}</p>}
    {(onPurchase || onOrders) && <div className="asset-order-actions">
      {onPurchase && (import.meta.env?.VITE_XIJIE_AUTH_MODE === 'service' || service
        ? <PurchaseEntry onOpen={onPurchase}>{zh ? '购买邮资' : 'Buy postage'}</PurchaseEntry>
        : <button type="button" onClick={onPurchase}>{zh ? '购买演示邮资' : 'Buy demo postage'}</button>)}
      {onOrders && <button type="button" onClick={onOrders}>{zh ? '订单记录' : 'Order history'}</button>}
    </div>}
    {service ? <details className="asset-help">
      <summary className="cursor-pointer py-3">{zh ? '邮资和赠礼券怎么用？' : 'How do postage and vouchers work?'}</summary>
      <p>{zh ? '邮资可寄送虚拟礼物。每张券可寄一件不超过 8 邮资的适用礼物。订单记录可单独查看。'
        : 'Use postage to send virtual gifts. A voucher covers one eligible gift worth up to 8 postage. You can check orders separately.'}</p>
    </details> : <p className="asset-help">{zh ? '本机虚拟试用。邮资和赠礼券用于寄送虚拟礼物，无需真实付款。' : 'Postage and vouchers are saved on this device for virtual gifts. No real payment is involved.'}</p>}
    <div className="asset-tabs" role="group" aria-label={zh ? '查看资产' : 'Account views'}>
      <button aria-pressed={tab === 'items'} onClick={() => setTab('items')}>{inventoryTitle}</button>
      <button aria-pressed={tab === 'usage'} onClick={() => setTab('usage')}>{usageTitle}</button>
    </div>
    {needsRecords && service && <section className="asset-help mt-3 rounded-2xl bg-cloud p-4">
      <p role="status">{tab === 'items' ? zh ? '开启赠礼记录后可查看余额、赠礼券和背包里的礼物。订单可以单独查看。' : 'Enable gift records to see your balance, vouchers and bag. You can check orders separately.'
        : zh ? '使用记录包括寄送用掉的邮资、赠礼券和退回明细。允许保存后可查看。' : 'Usage shows postage, vouchers used for gifts and any returns. Allow gift records to see these details.'}</p>
      <GiftRecordAction code={service.error} zh={zh} retry={() => void service.refresh()} />
    </section>}
    {ready && (tab === 'items' ? <section aria-label={inventoryTitle}>
      {inventory.map(([id, count]) => {
        const gift = service ? service.catalog.find(item => item.id === id) : getGift(id)
        const name = gift ? (zh ? gift.name : gift.en) : (zh ? '历史物品' : 'Archived item')
        return <div key={id} className="asset-row">
          <span className="asset-glyph"><GiftIcon id={id} /></span>
          <span className="asset-row-copy"><b>{name}</b>{gift?.effect === 'fuel' && <small>{zh ? '航行库存' : 'Voyage supplies'}</small>}</span>
          <span className="asset-quantity">×{count}</span>
        </div>
      })}
      {ready && !inventory.length && <p className="asset-empty">{zh ? '背包里还没有礼物。' : 'No gifts in your bag yet.'}</p>}
    </section> : <section aria-label={usageTitle}>
      {service ? serviceUsage.map(item => {
        const names = item.receipt?.lines.map(line => zh ? line.snapshot.name : line.snapshot.en).join(zh ? '、' : ', ') ?? (zh ? '历史赠礼' : 'Past gift')
        const asset = item.assetType === 'voucher' ? (zh ? '赠礼券' : 'Voucher') : item.assetType === 'inventory' ? (zh ? '库存' : 'Items') : (zh ? '邮资' : 'Postage')
        const change = item.units === null ? '—' : item.units === 0 ? '0' : `${item.units < 0 ? '−' : '+'}${Math.abs(item.units)}`
        const note = item.units === null ? zh ? '未送达' : 'Not delivered'
          : item.recapturedUnits > 0 ? item.returned ? zh ? '部分退回' : 'Partially returned' : zh ? '已随退款收回' : 'Removed after refund'
          : item.returned ? zh ? '退回' : 'Returned' : ''
        return <div key={item.id} className="asset-row">
          <span className="asset-row-copy"><b>{names}{note && ' · ' + note}</b><small>{item.receipt ? item.receipt.target.name + ' · ' : ''}{new Date(item.createdAt).toLocaleDateString(lang)}</small></span>
          <span className="asset-quantity">{asset} {change}</span>
        </div>
      }) : usage.map(receipt => {
        const names = receipt.lines.map(line => zh ? line.snapshot.name : line.snapshot.en).join(zh ? '、' : ', ')
        const quantity = receipt.lines.reduce((sum, line) => sum + line.quantity, 0)
        const amount = receipt.source === 'reward' ? (zh ? '赠礼券 −1' : 'Voucher −1')
          : receipt.source === 'inventory' ? (zh ? `库存 −${quantity}` : `Items −${quantity}`) : (zh ? `邮资 −${receipt.cost}` : `Postage −${receipt.cost}`)
        return <div key={receipt.id} className="asset-row">
          <span className="asset-row-copy"><b>{names}</b><small>{receipt.target.name} · {new Date(receipt.createdAt).toLocaleDateString(lang)}</small></span>
          <span className="asset-quantity">{amount}</span>
        </div>
      })}
      {ready && !(service ? serviceUsage.length : usage.length) && <p className="asset-empty">{zh ? '还没有使用邮资、赠礼券或背包礼物的记录。' : 'No postage, vouchers or gifts from your bag have been used yet.'}</p>}
    </section>)}
  </AccountPage>
}
