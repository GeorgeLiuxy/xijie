import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const source = await readFile(new URL('../src/commerce/playCatalog.ts', import.meta.url), 'utf8')
const code = ts.transpileModule(source, { compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext} }).outputText
const { lookupPlayPrice } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
const product = { id: 'postage-40', productId: 'postage_40', version: 1, units: 40, purchasable: false }
const store = { isNativePlatform: () => true, getPlatform: () => 'android', isPluginAvailable: name => name === 'PlayCatalog',
  nativePromise: async (...args) => {
    assert.deepEqual(args, ['PlayCatalog', 'lookup', { productId: 'postage_40' }])
    return { productId: product.productId, currency: 'SGD', formattedPrice: 'S$1.23' }
  } }
test('only an Android Play build may look up the server-listed single product', async () => {
  const { signal } = new AbortController()
  for (const bridge of [{}, { ...store, getPlatform: () => 'ios' }, { ...store, isPluginAvailable: () => false }]) {
    assert.equal(await lookupPlayPrice(assert.fail, signal, bridge), null)
  }
  assert.equal(await lookupPlayPrice(async () => [], signal, { ...store, nativePromise: assert.fail }), null)
  assert.deepEqual(await lookupPlayPrice(async () => [product], signal, store),
    { units: 40, currency: 'SGD', formattedPrice: 'S$1.23' })
  for (const wrong of [{units: 400}, {version: 2}, {productId: 'other'}, {purchasable: true}]) {
    await assert.rejects(lookupPlayPrice(async () => [{...product, ...wrong}], signal, store), /Unsupported/)
  }
})
test('invalid, stale or cross-product prices never reach the user', async () => {
  const request = new AbortController()
  for (const result of [null, {productId: 'other', currency: 'SGD', formattedPrice: 'S$1.23'},
    {productId: product.productId, currency: 'SGD', formattedPrice: ''}]) {
    await assert.rejects(lookupPlayPrice(async () => [product], request.signal, { ...store, nativePromise: async () => result }))
  }
  assert.equal(await lookupPlayPrice(async () => [product], request.signal,
    { ...store, nativePromise: async (...args) => { request.abort(); return store.nativePromise(...args) } }), null)
})
test('purchasable catalog requires exact SGD minor units against the raw Play price', async () => {
  const sku = { ...product, purchasable: true, currency: 'SGD', amount: 390 }
  const reply = { productId: sku.productId, formattedPrice: 'S$3.90', currency: 'SGD', priceMicros: '3900000' }
  const lookup = change => lookupPlayPrice(async () => [sku], new AbortController().signal,
    { ...store, nativePromise: async () => ({ ...reply, ...change }) })
  assert.equal((await lookup({})).priceMicros, reply.priceMicros)
  for (const change of [{ currency: 'USD' }, { priceMicros: 3900000 }, { priceMicros: '3900001' }, { priceMicros: undefined }]) {
    await assert.rejects(lookup(change), /price changed/)
  }
})
