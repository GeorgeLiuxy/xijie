export type Store = {
  isNativePlatform?(): boolean
  getPlatform?(): string
  isPluginAvailable?(name: string): boolean
  nativePromise?(plugin: string, method: string, data: { productId: string; obfuscatedAccountId?: string; priceMicros?: string; launchId?: string }): Promise<unknown>
}
export class PriceChanged extends Error {
  constructor() { super('Store price changed') }
}
export type StorePrice = { formattedPrice: string; currency: string; units: number; priceMicros?: string }

export function playStore(store: Store | undefined = (window as Window & { Capacitor?: Store }).Capacitor) {
  try {
    if (store?.isNativePlatform?.() && store.getPlatform?.() === 'android'
      && store.isPluginAvailable?.('PlayCatalog') && typeof store.nativePromise === 'function') return store
  } catch { /* A partial native bridge must not expose another payment channel. */ }
}

export async function lookupPlayPrice(catalog: (signal: AbortSignal) => Promise<unknown>, signal: AbortSignal,
                                      store: Store | undefined = (window as Window & { Capacitor?: Store }).Capacitor,
                                      purchasableOnly = false): Promise<StorePrice | null> {
  if (!store?.nativePromise || !playStore(store)) return null
  const products = await catalog(signal)
  if (signal.aborted) return null
  if (!Array.isArray(products)) throw Error('Invalid store catalog')
  if (!products.length) return null
  const item = products[0]
  if (products.length !== 1 || item?.productId !== 'postage_40' || item.id !== 'postage-40'
    || item.version !== 1 || item.units !== 40 || typeof item.purchasable !== 'boolean'
    || item.purchasable && (item.currency !== 'SGD' || !Number.isSafeInteger(item.amount) || item.amount <= 0
      || !Number.isSafeInteger(item.amount * 10_000))) throw Error('Unsupported store product')
  if (purchasableOnly && !item.purchasable) return null
  const reply = await store.nativePromise('PlayCatalog', 'lookup', { productId: item.productId })
  if (signal.aborted) return null
  const price = reply as Record<string, unknown> | null
  if (price?.productId !== item.productId || typeof price?.currency !== 'string' || !/^[A-Z]{3}$/.test(price.currency)
    || typeof price.formattedPrice !== 'string' || !price.formattedPrice.trim() || price.formattedPrice.length > 80
    || /[\u0000-\u001f\u007f]/.test(price.formattedPrice)) throw Error('Invalid store price')
  const result = { formattedPrice: price.formattedPrice, currency: price.currency, units: item.units }
  if (!item.purchasable) return result
  // Never parse a localized string or round a sub-cent store price.
  if (price.currency !== item.currency || price.priceMicros !== String(item.amount * 10_000)) throw new PriceChanged()
  return { ...result, priceMicros: price.priceMicros }
}
