import { createHash } from 'node:crypto'

// The recovery process never needs to export the encrypted receipts, identity
// bindings, OAuth keys or chargeback review credentials to validate a credit.
export const playColumns = {
  play_environment: 'mode,package_name',
  play_accounts: 'account_id',
  play_intents: 'id,account_id,product_id,sku_id,version,units,price_minor',
  play_purchases: 'id,fingerprint,mode,package_name,product_id,account_id,intent_id,store_order_id,order_id,price_minor,money,status,next_at,lease_id,lease_until,consumed_at,refund_approved_at,refund_sent_at,shortfall_units,review_resolution,review_action_id,erased_at',
  play_commands: 'account_id,acceptance_key,request_hash,intent_id,purchase_id',
  play_actions: 'id,purchase_id,action,reviewer,reason_code',
  play_messages: 'subscription,message_id,kind,purchase_id,order_digest',
  play_scan: 'singleton,next_at,lease_id,lease_until',
}
const channel = 'google-play'
const fail = () => { throw Error('Gift commerce Play purchase closure differs') }
const positive = n => Number.isSafeInteger(n) && n > 0
const hash = v => createHash('sha256').update(v).digest('hex')
const digest = v => hash(JSON.stringify(v))
const unique = (rows, field) => {
  const index = new Map()
  for (const row of rows) {
    if (!row[field] || index.has(row[field])) fail()
    index.set(row[field], row)
  }
  return index
}
const indexBy = (rows, field) => {
  const index = new Map()
  for (const row of rows) {
    if (!index.has(row[field])) index.set(row[field], [])
    index.get(row[field]).push(row)
  }
  return index
}
function checkReleases(history, rejected) {
  const denied = history.filter(a => a.action === 'reject').length
  const platform = history.filter(a => ['clear_review','resolve'].includes(a.action)).length
  if (denied > rejected.length || rejected.length > denied + platform || rejected.filter(r => r.started_at != null).length > rejected.length - denied) fail()
}

function exactPrice(money) {
  if (!money || money.currencyCode !== 'SGD' || typeof money.units !== 'string' || !/^\d{1,8}$/.test(money.units)
    || !Number.isInteger(money.nanos) || money.nanos < 0 || money.nanos >= 1e9 || money.nanos % 1e7 !== 0) fail()
  return Number(money.units) * 100 + money.nanos / 1e7
}

// Supplemental debits keep the platform refund and its captured reservation
// immutable. They must trace back to a single failed-gift credit in that lot.
// A minimized archive only retains the ledger reference, not the gift itself.
export function verifyPlayRecaptures(f, retained = false) {
  const totals = new Map(), sources = new Set(), ids = new Set()
  const txs = f.transactions.filter(t => ['play-refund-recapture-v1','app-store-refund-recapture-v1'].includes(t.policy_version))
  if (!txs.length) return {totals,ids}
  const entries = indexBy(f.entries, 'transaction_id')
  const transactions = unique(f.transactions,'id'), lots = unique(f.lots,'id')
  const refunds = unique(retained ? f.refunds : f.commerce_refunds,'id')
  const orders = unique(retained ? f.orders : f.commerce_orders,'id')
  const proofs = indexBy(retained ? f.evidence : f.commerce_verified_evidence,'refund_id')
  for (const tx of txs) {
    const channel = tx.policy_version === 'play-refund-recapture-v1' ? 'google-play' : 'app-store'
    const parts = tx.source_id?.split(':') ?? []
    const [refundId, reversalId] = parts
    if (tx.reason !== 'purchase_refund' || parts.length !== 2 || sources.has(tx.source_id)
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(reversalId)) fail()
    const refund = refunds.get(refundId), order = orders.get(refund?.order_id)
    const proof = proofs.get(refundId) ?? [], lines = entries.get(tx.id) ?? []
    const line = lines[0], lot = lots.get(line?.lot_id)
    if (!order || !refund || refund.provider !== channel || refund.state !== 'refunded'
      || refund.debit_transaction_id === tx.id || tx.original_transaction_id !== order.credit_transaction_id
      || proof.length !== 1 || proof[0].outcome !== 'refunded' || proof[0].provider !== channel
      || proof[0].evidence_hash !== (retained ? tx.evidence_hash : tx.request_hash)
      || lines.length !== 1 || line.line_no !== 1 || line.direction !== 'debit' || !positive(line.units)
      || !lot || lot.issuance_transaction_id !== order.credit_transaction_id || lot.balance_units !== 0) fail()
    if (!retained) {
      const reversal = transactions.get(reversalId)
      const credits = (entries.get(reversalId) ?? []).filter(e => e.lot_id === line.lot_id)
      if (reversal?.reason !== 'gift_reversal' || credits.length !== 1
        || credits[0].direction !== 'credit' || credits[0].units !== line.units || credits[0].recaptured_units !== line.units
        || [tx, line, lot, reversal, credits[0]].some(v => v.account_id !== order.account_id)) fail()
    }
    ids.add(tx.id)
    sources.add(tx.source_id)
    totals.set(refundId,(totals.get(refundId) ?? 0) + line.units)
  }
  return {totals,ids}
}

// Security checkpoints validate a minimized archive on its own. During the
// final database audit also require the original Play receipt or erasure fence.
export function verifyRetainedPlay(f, accountId, archive, recaptured) {
  const units = new Map()
  for (const order of archive.orders) {
    const paid = archive.evidence.find(e => e.order_id === order.id && e.outcome === 'paid')
    if (order.channel !== channel) {
      if (paid?.provider === channel) fail()
      continue
    }
    if (order.issued_units !== 40 || order.product_id !== 'postage-40' || order.currency !== 'SGD'
      || paid?.provider !== channel || !/^payment-[a-f0-9]{64}$/.test(paid.event_id)) fail()
    const fp = paid.event_id.slice(8), refunds = archive.refunds.filter(r => r.order_id === order.id)
    const rejection = refunds.filter(r => r.failure_code === 'PLAY_REQUEST_REJECTED')
    const reversed = refunds.filter(r => r.state === 'refunded')
    if (reversed.length > 1 || reversed.length + rejection.length !== refunds.length) fail()
    const attempt = archive.attempts.find(a => a.id === paid.payment_attempt_id)
    for (const r of refunds) {
      if (r.provider !== channel || r.provider_binding !== attempt?.provider_binding) fail()
      const evidence = archive.evidence.find(e => e.refund_id === r.id)
      if (r.state === 'refunded' && (evidence?.transaction_id !== paid.transaction_id || evidence.event_id !== 'refund-' + fp
        || evidence.amount !== order.price_amount || evidence.currency !== order.currency)) fail()
    }
    const debit = reversed[0]?.debit_transaction_id
    const captured = debit ? archive.entries.filter(e => e.transaction_id === debit).reduce((n,e) => n+e.units,0) : 0
    const total = captured + (recaptured.get(reversed[0]?.id) ?? 0)
    if (total > order.issued_units || reversed.length && (!positive(captured)
      || archive.lots.some(l => l.issuance_transaction_id === order.credit_transaction_id && l.balance_units !== 0))) fail()
    if (f.play_purchases) {
      const p = f.play_purchases.find(row => row.fingerprint === fp)
      if (!p || !p.erased_at && (p.order_id !== order.id || p.account_id !== accountId || p.store_order_id !== paid.transaction_id)
        || attempt?.provider_binding !== digest({ packageName:p.package_name,mode:p.mode })) fail()
      const history = f.play_actions.filter(a => a.purchase_id === p.id)
      if (p.status === 'refunded' && !reversed.length || reversed.length && !['review','refunded'].includes(p.status)) fail()
      checkReleases(history,rejection)
      if (p.shortfall_units && (!p.review_resolution || !history.some(a => a.action === 'resolve' && a.reason_code === p.review_resolution))) fail()
      if ((reversed.length || p.shortfall_units) && total + p.shortfall_units !== order.issued_units) fail()
    }
    if (reversed.length) units.set(order.id,captured)
  }
  return units
}

export function verifyPlayCommerce(f, { orders, quotes, attempts, refunds, paidByOrder, refundEvidence }) {
  const playByOrder = new Map(), playByQuote = new Set()
  const purchases = unique(f.play_purchases ?? [], 'id'), intents = unique(f.play_intents ?? [], 'id')
  const env = f.play_environment?.[0], accounts = unique(f.play_accounts ?? [], 'account_id')
  const actions = indexBy(f.play_actions ?? [], 'purchase_id')
  const orderRefunds = indexBy([...refunds.values()], 'order_id')
  const lotsByCredit = indexBy(f.lots, 'issuance_transaction_id')
  const entriesByLot = indexBy(f.entries, 'lot_id')
  const playRejects = new Set()
  let playShortfallUnits = 0
  if (Object.keys(playColumns).some(k => k in f)) {
    if (Object.keys(playColumns).some(k => !Array.isArray(f[k])) || f.play_environment.length > 1 || f.play_scan.length !== 1) fail()
    const scan = f.play_scan[0]
    if (scan.singleton !== true || !scan.next_at || (scan.lease_id == null) !== (scan.lease_until == null)) fail()
    if (env ? !['live','test'].includes(env.mode) || env.package_name !== 'app.elysium.xijie'
      : accounts.size || purchases.size || intents.size || f.play_messages.length || f.play_commands.length) fail()
  }
  unique(f.play_purchases ?? [], 'fingerprint')
  unique((f.play_purchases ?? []).filter(p => p.store_order_id != null), 'store_order_id')
  unique((f.play_purchases ?? []).filter(p => p.intent_id != null), 'intent_id')
  for (const i of intents.values()) {
    if (!accounts.has(i.account_id) || i.product_id !== 'postage_40' || i.sku_id !== 'postage-40'
      || i.version !== 1 || i.units !== 40 || !positive(i.price_minor)) fail()
  }
  const commandKeys = new Set()
  for (const c of f.play_commands ?? []) {
    const key = JSON.stringify([c.account_id,c.acceptance_key])
    const i = intents.get(c.intent_id), p = purchases.get(c.purchase_id)
    if (commandKeys.has(key) || !c.account_id || !c.acceptance_key || !p && !i || c.intent_id != null && i?.account_id !== c.account_id
      || c.purchase_id != null && !p) fail()
    commandKeys.add(key)
    // A submitted receipt is a claim, never proof that its submitter owns it.
    if (c.request_hash !== digest(p ? { token:p.fingerprint,intent:c.intent_id ?? null } : { skuId:i.sku_id,version:i.version })) fail()
  }
  const notifications = new Set()
  for (const m of f.play_messages ?? []) {
    const key = JSON.stringify([m.subscription,m.message_id]), p = purchases.get(m.purchase_id)
    if (!m.subscription || !m.message_id || notifications.has(key) || m.purchase_id != null && !p
      || !['purchased','canceled','voided','partial','ignored','test','refund_review'].includes(m.kind)
      || ['purchased','canceled','voided','partial'].includes(m.kind) && !p
      || m.order_digest != null && (!/^[0-9a-f]{64}$/.test(m.order_digest) || p?.store_order_id && hash(p.store_order_id) !== m.order_digest)) fail()
    notifications.add(key)
  }
  for (const a of unique(f.play_actions ?? [], 'id').values()) {
    if (!purchases.has(a.purchase_id) || !['retry','refund','reject','resolve','clear_review'].includes(a.action)
      || !/^[a-zA-Z0-9._-]{3,64}$/.test(a.reviewer ?? '') || !/^[a-zA-Z0-9._-]{3,80}$/.test(a.reason_code ?? '')) fail()
  }
  for (const p of purchases.values()) {
    if (!env || p.mode !== env.mode || p.package_name !== env.package_name || p.product_id !== 'postage_40'
      || !/^[0-9a-f]{64}$/.test(p.fingerprint) || (p.lease_id == null) !== (p.lease_until == null)
      || !['verifying','pending','credited','consumed','cancelled','refunded','review'].includes(p.status)
      || !Number.isSafeInteger(p.shortfall_units) || p.shortfall_units < 0 || p.shortfall_units > 40) fail()
    if (p.erased_at != null) {
      if ([p.account_id,p.intent_id,p.order_id,p.store_order_id,p.price_minor,p.money,p.next_at,p.lease_id,p.review_action_id].some(v => v != null)) fail()
      continue
    }
    const history = actions.get(p.id) ?? []
    if (p.review_action_id != null && !history.some(a => a.id === p.review_action_id && ['clear_review','resolve'].includes(a.action))) fail()
    if (p.refund_approved_at != null && !history.some(a => a.action === 'refund')
      || p.refund_approved_at == null && history.some(a => a.action === 'refund') && !history.some(a => ['clear_review','resolve'].includes(a.action))
      || p.refund_sent_at != null && p.refund_approved_at == null
      || p.review_resolution != null && !history.some(a => a.action === 'resolve' && a.reason_code === p.review_resolution)
      || p.account_id != null && !accounts.has(p.account_id)) fail()
    const i = intents.get(p.intent_id)
    if (p.intent_id != null && (!i || i.account_id !== p.account_id || i.product_id !== p.product_id)) fail()
    if (p.order_id == null) {
      if (['credited','consumed'].includes(p.status) || p.shortfall_units || p.consumed_at != null || history.some(a => a.action === 'reject')) fail()
      continue
    }
    const o = orders.get(p.order_id), q = quotes.get(o?.quote_id), e = paidByOrder.get(p.order_id), a = attempts.get(e?.payment_attempt_id)
    if (!o || !q || !e || !i || !a || playByOrder.has(o.id) || playByQuote.has(q.id) || !p.store_order_id
      || !['credited','consumed','refunded','review'].includes(p.status) || p.status === 'consumed' && !p.consumed_at
      || p.status === 'credited' && p.consumed_at != null || o.account_id !== p.account_id || q.channel !== channel
      || q.product_snapshot.id !== i.sku_id || q.product_snapshot.version !== i.version || q.product_snapshot.units !== i.units
      || q.currency !== 'SGD' || q.price_amount !== i.price_minor || p.price_minor !== i.price_minor || exactPrice(p.money) !== i.price_minor
      || e.provider !== channel || e.transaction_id !== p.store_order_id || e.event_id !== 'payment-' + p.fingerprint
      || a.provider_binding !== digest({ packageName:p.package_name,mode:p.mode }) || a.launch_url != null) fail()
    playByOrder.set(o.id,p)
    playByQuote.add(q.id)
    const rs = orderRefunds.get(o.id) ?? []
    const rejected = rs.filter(r => r.failure_code === 'PLAY_REQUEST_REJECTED')
    checkReleases(history,rejected)
    if (rs.length - rejected.length > 1) fail()
    for (const r of rs) {
      const proof = refundEvidence.get(r.id)
      if (r.provider !== channel || r.provider_binding !== a.provider_binding || !['reserved','pending','failed','refunded'].includes(r.state)) fail()
      if (r.failure_code === 'PLAY_REQUEST_REJECTED') {
        if (r.state !== 'failed' || proof || !r.finished_at || r.debit_transaction_id != null) fail()
        playRejects.add(r.id)
      } else if (r.state === 'failed' || r.state === 'refunded' && (!proof || proof.transaction_id !== p.store_order_id
        || proof.event_id !== 'refund-' + p.fingerprint || !['review','refunded'].includes(p.status))) fail()
    }
    const reversed = rs.some(r => r.state === 'refunded')
    if (p.status === 'refunded' && !reversed || p.shortfall_units && (p.status !== 'review' || reversed !== (p.shortfall_units < i.units))) fail()
    if (reversed || p.shortfall_units) {
      const lot = lotsByCredit.get(o.credit_transaction_id)?.[0]
      if (!lot || lot.balance_units !== 0 || lot.reserved_units !== 0) fail()
      const net = (entriesByLot.get(lot.id) ?? []).reduce((n,r) => n + (r.direction === 'credit' ? r.units : -r.units),0)
      if (net !== 0) fail()
      playShortfallUnits += p.shortfall_units
    }
  }
  for (const q of quotes.values()) if ((q.channel === channel) !== playByQuote.has(q.id)) fail()
  for (const a of attempts.values()) if ((a.provider === channel) !== playByOrder.has(a.order_id)
    || a.provider === channel && paidByOrder.get(a.order_id)?.payment_attempt_id !== a.id) fail()
  for (const r of refunds.values()) if ((r.provider === channel) !== playByOrder.has(r.order_id)
    || r.failure_code === 'PLAY_REQUEST_REJECTED' && !playRejects.has(r.id)) fail()
  for (const job of f.commerce_reconciliation_jobs ?? []) if (playByOrder.has(job.order_id)) fail()
  return { playByOrder, playRejects, report: {
    playPurchaseCount:purchases.size,playOrderCount:playByOrder.size,playShortfallUnits,
  } }
}
