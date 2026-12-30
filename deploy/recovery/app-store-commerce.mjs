import { createHash } from 'node:crypto'

const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex')
const fail = () => { throw Error('App Store purchase and ledger differ') }
const channel = 'app-store'
const bundle = 'app.elysium.xijie'
const validID = id => typeof id === 'string' && /^[1-9][0-9]{0,19}$/.test(id)
const fingerprint = (mode, transactionId) => digest({mode,bundleId:bundle,transactionId})
const binding = mode => digest({packageName:bundle,mode})

// Account tokens and acceptance keys stay in the database.
export const appStoreColumns = {
  app_store_environment:'mode,bundle_id,app_id,recovery_blocked',
  app_store_bindings:'account_id,created_at',
  app_store_intents:'account_id,created_at,price_minor',
  app_store_purchases:'id,account_id,mode,package_name,store_order_id,fingerprint,price_minor,purchased_at,signed_at,order_id,revoked_at,review,shortfall_units',
}

export function verifyAppStoreCommerce(f,{orders,quotes,attempts,refunds,paidByOrder,refundEvidence}) {
  const byOrder = new Map(), byQuote = new Set(), seen = new Set()
  const env = f.app_store_environment?.[0]
  const play = f.play_environment?.[0]
  if (env && play && (env.mode === 'Production') !== (play.mode === 'live')) fail()
  const owners = new Set((f.app_store_bindings ?? []).map(r => r.account_id))
  if (f.app_store_environment?.length > 1 || (!env && owners.size)
    || env && (!['Sandbox','Production'].includes(env.mode) || env.bundle_id !== bundle
      || !Number.isSafeInteger(Number(env.app_id)) || Number(env.app_id) <= 0)) fail()
  const prices = new Set()
  for (const i of f.app_store_intents ?? []) {
    if (!owners.has(i.account_id) || !Number.isSafeInteger(i.price_minor) || i.price_minor <= 0) fail()
    prices.add(i.account_id+':'+i.price_minor)
  }
  for (const p of f.app_store_purchases ?? []) {
    if (!owners.has(p.account_id) || !env || env.mode !== p.mode || p.package_name !== bundle
      || !validID(p.store_order_id) || seen.has(p.store_order_id)
      || p.fingerprint !== fingerprint(p.mode,p.store_order_id)
      || !Number.isInteger(p.shortfall_units) || p.shortfall_units < 0 || p.shortfall_units > 40
      || p.review != null && !['price','refund_reversed','partial','revocation'].includes(p.review)) fail()
    seen.add(p.store_order_id)
    if (!p.order_id) {
      if (p.shortfall_units || (!p.revoked_at && !p.review)) fail()
      continue
    }
    const o = orders.get(p.order_id), q = quotes.get(o?.quote_id), e = paidByOrder.get(p.order_id)
    const a = attempts.get(e?.payment_attempt_id)
    if (!prices.has(p.account_id+':'+p.price_minor) || !o || !q || !e || !a || byOrder.has(o.id)
      || byQuote.has(q.id) || o.account_id !== p.account_id || q.product_snapshot.id !== 'postage-40'
      || q.product_snapshot.units !== 40 || q.channel !== channel || q.currency !== 'SGD'
      || q.price_amount !== p.price_minor || a.provider_binding !== binding(p.mode) || a.launch_url != null
      || e.provider !== channel || e.transaction_id !== p.store_order_id || e.event_id !== 'payment-'+p.fingerprint) fail()
    byOrder.set(o.id,p)
    byQuote.add(q.id)
    const rs = [...refunds.values()].filter(r => r.order_id === o.id)
    if (rs.length !== (p.revoked_at && p.shortfall_units < 40 ? 1 : 0)
      || p.shortfall_units && !p.revoked_at) fail()
    for (const r of rs) {
      const proof = refundEvidence.get(r.id)
      if (r.provider_binding !== a.provider_binding || r.state !== 'refunded' || proof?.provider !== channel
        || proof.transaction_id !== p.store_order_id || proof.event_id !== 'refund-'+p.fingerprint) fail()
    }
  }
  for (const q of quotes.values()) if ((q.channel === channel) !== byQuote.has(q.id)) fail()
  for (const a of attempts.values()) if ((a.provider === channel) !== byOrder.has(a.order_id)
    || a.provider === channel && paidByOrder.get(a.order_id)?.payment_attempt_id !== a.id) fail()
  for (const r of refunds.values()) if ((r.provider === channel) !== byOrder.has(r.order_id)) fail()
  for (const j of f.commerce_reconciliation_jobs ?? []) if (byOrder.has(j.order_id)) fail()
  return byOrder
}

export function verifyRetainedAppStore(archive,recaptured,units) {
  for (const o of archive.orders) {
    const e = archive.evidence.find(e => e.order_id === o.id && e.outcome === 'paid')
    if (o.channel !== channel) {
      if (e?.provider === channel) fail()
      continue
    }
    const a = archive.attempts.find(a => a.id === e?.payment_attempt_id)
    if (o.issued_units !== 40 || o.product_id !== 'postage-40' || o.currency !== 'SGD'
      || e?.provider !== channel || a?.provider !== channel || !validID(e.transaction_id)
      || !['Sandbox','Production'].some(m => a.provider_binding === binding(m)
        && e.event_id === 'payment-'+fingerprint(m,e.transaction_id))) fail()
    const rs = archive.refunds.filter(r => r.order_id === o.id)
    if (rs.length > 1) fail()
    for (const r of rs) {
      const refund = archive.evidence.find(v => v.refund_id === r.id)
      const paidBack = o.issued_units - (recaptured.get(r.id) ?? 0)
      if (r.state !== 'refunded' || r.provider !== channel || r.provider_binding !== a.provider_binding
        || refund?.provider !== channel || refund.event_id !== 'refund-'+e.event_id.slice(8)
        || refund.transaction_id !== e.transaction_id || paidBack < 1) fail()
      units.set(o.id,paidBack)
    }
  }
}
