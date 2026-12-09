// The base catalog cannot authorize checkout. HTTP adds the account-specific
// purchase switch and expected cents. Play supplies the localized display price.
export function readPlayCatalog(env: NodeJS.ProcessEnv = process.env) {
  const flag = env.GIFTS_GOOGLE_PLAY_CATALOG_ENABLED
  if (flag === undefined || flag === 'false') return []
  if (flag !== 'true' || env.GIFTS_GOOGLE_PLAY_PACKAGE !== 'app.elysium.xijie'
    || env.GIFTS_GOOGLE_PLAY_PRODUCT_ID !== 'postage_40') {
    throw new Error('Invalid Google Play catalog configuration')
  }
  if (env.GIFTS_COMMERCE_ENABLED === 'true') {
    throw new Error('Play catalog and hosted checkout must use separate deployments')
  }
  return [{ id: 'postage-40', productId: 'postage_40', version: 1, units: 40, purchasable: false }]
}
