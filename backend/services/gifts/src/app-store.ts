import { randomUUID } from 'node:crypto'
import type { JWSTransactionDecodedPayload } from '@apple/app-store-server-library'
import type { PoolClient } from 'pg'
import { GiftsError, hash, invalid, missing, object, uuid } from './contracts.js'
import type { GiftsStore } from './store.js'
import { fulfillStorePurchase, reverseStorePurchase } from './store-ledger.js'
import {
  appStoreBundle, appStoreProduct, invalidStore, unavailableStore, type AppStoreConfig,
} from './app-store-provider.js'

const sku = { productId: appStoreProduct, units: 40, currency: 'SGD' } as const
const channel = 'app-store'
const wrongAccount = () => new GiftsError(409, 'APP_STORE_ACCOUNT_CHANGED')
const receipt = (s: unknown) => {
  if (typeof s !== 'string' || s.length > 28000 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(s)) throw invalidStore()
  return s
}
const time = (n: unknown): n is number => typeof n === 'number' &&
  Number.isSafeInteger(n) && n > 0 && n <= Date.now()+60000

function inspect(t: JWSTransactionDecodedPayload, config: AppStoreConfig) {
  const { transactionId, appAccountToken, purchaseDate, price, signedDate, revocationDate } = t
  if (t.environment !== config.mode || t.bundleId !== appStoreBundle || t.productId !== appStoreProduct
    || !transactionId || !/^[1-9]\d{0,19}$/.test(transactionId) || t.originalTransactionId !== transactionId
    || t.quantity !== 1 || t.type !== 'Consumable' || t.inAppOwnershipType !== 'PURCHASED'
    || t.transactionReason !== 'PURCHASE' || !appAccountToken || !uuid.test(appAccountToken)
    || !time(purchaseDate) || !time(signedDate) || signedDate + 60000 < purchaseDate
    || t.currency !== 'SGD' || (t.storefront != null && t.storefront !== 'SGP')
    || price === undefined || !Number.isSafeInteger(price) || price <= 0 || price > 999999990 || price % 10
    || (revocationDate !== undefined && (!time(revocationDate) || revocationDate < purchaseDate
      || revocationDate > signedDate+60000))) throw invalidStore()
  const partial = t.revocationType === 'REFUND_PRORATED' ||
    (t.revocationPercentage !== undefined && t.revocationPercentage !== 100000)
  const unknown = (t.revocationType !== undefined && t.revocationType !== 'REFUND_FULL') ||
    (!revocationDate && (t.revocationType || t.revocationPercentage !== undefined || t.revocationReason !== undefined))
  const review = partial ? 'partial' : unknown ? 'revocation' : null
  return { transactionId, token: appAccountToken.toLowerCase(), purchaseDate, amount: price/10, signedDate,
    revoked: revocationDate && !review ? revocationDate : null, review }
}
type Purchase = ReturnType<typeof inspect>
type Stored = {
  id: string; order_id: string | null; account_id: string; price_minor: number
  purchased_at: Date; signed_at: Date; revoked_at: Date | null; review: string | null
}

export class AppStore {
  constructor(readonly gifts: GiftsStore, readonly config: AppStoreConfig) {}

  async initialize() {
    await this.gifts.pool.query(
      'INSERT INTO app_store_environment(mode,bundle_id,app_id) VALUES($1,$2,$3) ON CONFLICT(singleton) DO NOTHING',
      [this.config.mode, appStoreBundle, this.config.appId])
    await this.ready()
  }

  private async ready(db: PoolClient | typeof this.gifts.pool = this.gifts.pool) {
    const result = await db.query(
      'SELECT 1 FROM app_store_environment WHERE mode=$1 AND bundle_id=$2 AND app_id=$3 AND NOT recovery_blocked FOR SHARE',
      [this.config.mode, appStoreBundle, this.config.appId])
    if (!result.rowCount) throw unavailableStore()
  }

  private allowed(account: string) {
    return this.config.mode === 'Production' || this.config.testAccounts?.has(account) === true
  }

  private async active(account: string) {
    if (!this.allowed(account)) throw unavailableStore()
    const a = await this.gifts.dependencies.account(account)
    if (a.accountId !== account || a.status !== 'active') throw missing()
  }

  async catalog(account: string) {
    if (!this.config.purchasesEnabled || !this.allowed(account)) return []
    await this.active(account)
    await this.ready()
    const {checkout, amount} = this.config
    if (checkout && !await checkout.available(this.gifts.pool, account, amount)) return []
    return [{...sku, amount}]
  }

  async intent(account: string, key: string, body: unknown) {
    const input = object(body, ['productId','amount','currency'])
    if (input.productId !== sku.productId || input.currency !== sku.currency) throw invalid()
    if (!this.config.purchasesEnabled) throw unavailableStore()
    if (input.amount !== this.config.amount) throw new GiftsError(409,'APP_STORE_PRICE_CHANGED')
    await this.active(account)
    return this.gifts.tx(account, async db => {
      await this.ready(db)
      // The account gate serializes concurrent acceptances. Check the policy
      // under the same transaction as the intent, including on a key replay.
      const prior = (await db.query(
        'SELECT price_minor FROM app_store_intents WHERE account_id=$1 AND acceptance_key=$2', [account,key])).rows[0]
      if (prior && prior.price_minor !== this.config.amount) throw new GiftsError(409,'IDEMPOTENCY_CONFLICT')
      await this.config.checkout?.admit(db,account,this.config.amount,!!prior)
      await db.query('INSERT INTO app_store_bindings(account_id,token) VALUES($1,$2) ON CONFLICT DO NOTHING',
        [account, randomUUID()])
      const b = (await db.query('SELECT token FROM app_store_bindings WHERE account_id=$1',[account])).rows[0]
      if (!b) throw unavailableStore()
      if (!prior) await db.query(
        'INSERT INTO app_store_intents(account_id,acceptance_key,price_minor) VALUES($1,$2,$3)',
        [account,key,this.config.amount])
      return {...sku,amount:this.config.amount,appAccountToken:b.token}
    })
  }

  async purchase(account: string, body: unknown) {
    const input = object(body,['signedTransaction'])
    await this.active(account)
    return this.verify(receipt(input.signedTransaction),account)
  }

  async notification(body: unknown) {
    const input = object(body,['signedPayload'])
    const event = await this.config.provider.notification(receipt(input.signedPayload))
    const data = event.data, kind = event.notificationType
    if (!event.notificationUUID || !uuid.test(event.notificationUUID) || !time(event.signedDate) ||
      !data || data.bundleId !== appStoreBundle || data.environment !== this.config.mode ||
      (data.appAppleId !== this.config.appId && (this.config.mode === 'Production' || data.appAppleId != null)))
      throw invalidStore()
    // Never transmit consumption, identity or other user data on a notification.
    if (!kind || !['ONE_TIME_CHARGE','REFUND','REVOKE','REFUND_REVERSED','REFUND_DECLINED'].includes(kind)) return
    await this.verify(receipt(data.signedTransactionInfo),undefined,kind)
  }

  async refundTarget(account: string,order: string) {
    await this.active(account)
    await this.ready()
    const row = (await this.gifts.pool.query(
      `SELECT p.store_order_id FROM app_store_purchases p
       WHERE p.account_id=$1 AND p.order_id=$2 AND p.revoked_at IS NULL AND p.review IS NULL`,
      [account,order])).rows[0]
    if (!row) throw missing()
    return { transactionId: row.store_order_id, productId: appStoreProduct }
  }

  private async verify(source: string, expectedAccount?: string, kind?: string) {
    if (expectedAccount === undefined && kind === undefined) throw invalidStore()
    const provider = this.config.provider
    const signed = inspect(await provider.transaction(source),this.config)
    const account: string | undefined = (await this.gifts.pool.query(
      'SELECT account_id FROM app_store_bindings WHERE token=$1',[signed.token])).rows[0]?.account_id
    if (!account && !expectedAccount) return // No binding survives account erasure.
    if (!account || (expectedAccount && account !== expectedAccount)) throw wrongAccount()
    if (!this.allowed(account)) throw unavailableStore()
    await this.ready()
    // A phone can replay an authentic pre-refund receipt. Always get the latest
    // signed transaction before touching the wallet, outside the account lock.
    const current = inspect(await provider.current(signed.transactionId),this.config)
    if (current.transactionId !== signed.transactionId || current.token !== signed.token
      || current.amount !== signed.amount || current.purchaseDate !== signed.purchaseDate) throw invalidStore()
    if ((signed.revoked || signed.review || kind === 'REFUND' || kind === 'REVOKE') && !current.revoked && !current.review
      && current.signedDate <= signed.signedDate) throw unavailableStore()
    await this.active(account)
    return this.gifts.tx(account,async db => {
      await this.ready(db)
      const owner = await db.query('SELECT 1 FROM app_store_bindings WHERE account_id=$1 AND token=$2',[account,current.token])
      if (!owner.rowCount) throw wrongAccount()
      return this.settle(db,account,current)
    })
  }

  private async settle(db: PoolClient,account: string,p: Purchase) {
    const mode = this.config.mode, transactionId = p.transactionId
    const fingerprint = hash(JSON.stringify({mode,bundleId:appStoreBundle,transactionId}))
    const row: Stored | undefined = (await db.query(
      'SELECT * FROM app_store_purchases WHERE store_order_id=$1 FOR UPDATE',[transactionId])).rows[0]
    if (row && (row.account_id !== account || row.price_minor !== p.amount ||
      row.purchased_at.getTime() !== p.purchaseDate)) throw invalidStore()
    const result = (r: Stored) => ({ transactionId, status: r.review ? 'review' : r.revoked_at ? 'refunded' : 'credited',
      ...(r.order_id ? {orderId:r.order_id} : {}) })
    if (row && (row.signed_at.getTime() > p.signedDate || (row.revoked_at && row.signed_at.getTime() === p.signedDate)))
      return result(row)
    const proof = { account_id:account, price_minor:p.amount, package_name:appStoreBundle,
      mode, fingerprint, store_order_id:transactionId, order_id:row?.order_id }
    let order = row?.order_id ?? null
    const revoked = row?.revoked_at ?? (p.revoked ? new Date(p.revoked) : null)
    // A reversal or prorated refund requires financial review. Never issue
    // another lot or treat a partial refund as a full cash refund.
    let review = p.review ?? (row?.revoked_at && !p.revoked ? 'refund_reversed' : null)
    if (!revoked && !review && !order) {
      const accepted = await db.query(
        'SELECT 1 FROM app_store_intents WHERE account_id=$1 AND price_minor=$2 AND created_at <= $3 LIMIT 1',
        [account,p.amount,new Date(p.purchaseDate+60000)])
      if (!accepted.rowCount) review = 'price'
      else order = await fulfillStorePurchase(db,this.gifts,proof,
        {account_id:account,sku_id:'postage-40',version:1,units:sku.units,price_minor:p.amount},
        new Date(p.purchaseDate).toISOString(),channel)
    }
    const reverse = order && revoked && !row?.revoked_at
    const shortfall = reverse ? await reverseStorePurchase(db,this.gifts,proof,channel,revoked!.toISOString()) : null
    const saved: Stored = (await db.query(
      `INSERT INTO app_store_purchases(id,account_id,mode,package_name,store_order_id,fingerprint,price_minor,
         purchased_at,signed_at,order_id,revoked_at,review,shortfall_units)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,COALESCE($13,0))
       ON CONFLICT(id) DO UPDATE SET signed_at=EXCLUDED.signed_at,order_id=EXCLUDED.order_id,
         revoked_at=EXCLUDED.revoked_at,review=EXCLUDED.review,
         shortfall_units=COALESCE($13,app_store_purchases.shortfall_units),updated_at=clock_timestamp()
       RETURNING *`,
      [row?.id ?? randomUUID(),account,mode,appStoreBundle,transactionId,fingerprint,p.amount,
        new Date(p.purchaseDate),new Date(p.signedDate),order,revoked,review,shortfall])).rows[0]
    await this.gifts.audit(db,account)
    return result(saved)
  }
}
