import { createPrivateKey, X509Certificate } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import type { Pool, PoolClient } from 'pg'
import {
  AppStoreServerAPIClient, Environment, SignedDataVerifier, VerificationException, VerificationStatus,
  type JWSTransactionDecodedPayload, type ResponseBodyV2DecodedPayload,
} from '@apple/app-store-server-library'
import { GiftsError, uuid } from './contracts.js'
import { readFinancialRetention } from './financial-rights.js'

export const appStoreBundle = 'app.elysium.xijie'
export const appStoreProduct = 'postage_40'
export type StoreMode = Environment.SANDBOX | Environment.PRODUCTION
export type AppStoreProvider = {
  transaction(source: string): Promise<JWSTransactionDecodedPayload>
  notification(source: string): Promise<ResponseBodyV2DecodedPayload>
  current(transactionId: string): Promise<JWSTransactionDecodedPayload>
}
// Install a shared checkout policy at service startup. It can restrict new
// purchases, never the recovery or refund of transactions already charged.
export type AppStoreCheckout = {
  available(pool: Pool, account: string, cents: number): Promise<boolean>
  admit(db: PoolClient, account: string, cents: number, replay: boolean): Promise<void>
}
export type AppStoreConfig = {
  checkout?: AppStoreCheckout
  mode: StoreMode
  appId: number
  amount: number
  purchasesEnabled: boolean
  testAccounts?: Set<string>
  provider: AppStoreProvider
}

export const unavailableStore = () => new GiftsError(503, 'APP_STORE_UNAVAILABLE')
export const invalidStore = () => new GiftsError(422, 'APP_STORE_EVIDENCE_INVALID')

function bytes(name: string) {
  if (!name || !isAbsolute(name)) throw Error('Expected an absolute App Store credential path')
  const b = readFileSync(name)
  if (!b.length || b.length > 16384) throw Error('Invalid App Store credential')
  return b
}

export function readAppStoreConfig(env: NodeJS.ProcessEnv = process.env, checkout?: AppStoreCheckout): AppStoreConfig | undefined {
  const get = (k: string) => env['GIFTS_APP_STORE_' + k]?.trim() ?? ''
  function flag(k: string) {
    const value = get(k)
    if (value && value !== 'true' && value !== 'false') throw Error('Invalid App Store flag '+k)
    return value === 'true'
  }
  const purchasesEnabled = flag('PURCHASES_ENABLED')
  if (!flag('ENABLED')) {
    if (purchasesEnabled) throw Error('App Store verification must be enabled before checkout')
    return
  }
  const mode = get('ENVIRONMENT')
  // Both stores credit one wallet. Refuse incompatible setup before either
  // provider pins its identity to an otherwise empty database.
  if (env.GIFTS_GOOGLE_PLAY_PAYMENTS_ENABLED === 'true'
      && env.GIFTS_GOOGLE_PLAY_VERIFICATION_MODE !== (mode === Environment.PRODUCTION ? 'live' : 'test'))
    throw Error('App Store and Google Play require matching wallet environments')
  const appId = Number(get('APP_ID'))
  const issuer = get('ISSUER_ID'), keyId = get('KEY_ID')
  if ((mode !== Environment.SANDBOX && mode !== Environment.PRODUCTION)
      || get('BUNDLE_ID') !== appStoreBundle || get('PRODUCT_ID') !== appStoreProduct
      || !/^[1-9]\d{0,14}$/.test(get('APP_ID')) || !uuid.test(issuer) || !/^[A-Z0-9]{10}$/.test(keyId)
      || !/^[1-9]\d{0,7}$/.test(get('PRICE_SGD_CENTS')) || !readFinancialRetention(env)
      || env.GIFTS_COMMERCE_ENABLED === 'true') throw Error('Incomplete or incompatible App Store configuration')
  if (mode === Environment.PRODUCTION && purchasesEnabled && !flag('LIVE_APPROVED'))
    throw Error('Live App Store purchases require explicit approval')
  const testAccounts = mode === Environment.SANDBOX
    ? new Set(get('TEST_ACCOUNTS').split(',').map(v => v.trim().toLowerCase()).filter(Boolean))
    : undefined
  if (testAccounts && (!testAccounts.size || [...testAccounts].some(v => !uuid.test(v))))
    throw Error('Configure isolated App Store test accounts')
  const roots = get('ROOT_CERT_FILES').split(',').map(path => {
    const c = new X509Certificate(bytes(path.trim()))
    if (!c.ca || c.issuer !== c.subject || !c.verify(c.publicKey)) throw Error('Invalid Apple root certificate')
    return c.raw
  })
  const key = bytes(get('KEY_FILE')).toString('utf8')
  const signer = createPrivateKey(key)
  if (signer.asymmetricKeyType !== 'ec' || signer.asymmetricKeyDetails?.namedCurve !== 'prime256v1')
    throw Error('Invalid App Store signing key')
  const api = new AppStoreServerAPIClient(key, keyId, issuer, appStoreBundle, mode)
  // A delayed device receipt can outlive its leaf certificate. Use its signing
  // date for the first check. Only fresh, online-verified Apple data can settle.
  const original = new SignedDataVerifier(roots, false, mode, appStoreBundle, appId)
  const live = new SignedDataVerifier(roots, true, mode, appStoreBundle, appId)
  async function authenticated<T>(lookup: () => Promise<T>): Promise<T> {
    try { return await lookup() }
    catch (error) {
      if (error instanceof VerificationException && error.status !== VerificationStatus.RETRYABLE_VERIFICATION_FAILURE)
        throw invalidStore()
      throw unavailableStore()
    }
  }
  return {
    appId, mode, amount: Number(get('PRICE_SGD_CENTS')), testAccounts, purchasesEnabled, checkout,
    provider: {
      transaction: s => authenticated(() => original.verifyAndDecodeTransaction(s)),
      notification: s => authenticated(() => live.verifyAndDecodeNotification(s)),
      current: async id => {
        // Credential, payload, receipt and account token never enter logs.
        const signed = await authenticated(async () => (await api.getTransactionInfo(id)).signedTransactionInfo)
        if (!signed) throw unavailableStore()
        return authenticated(() => live.verifyAndDecodeTransaction(signed))
      },
    },
  }
}
