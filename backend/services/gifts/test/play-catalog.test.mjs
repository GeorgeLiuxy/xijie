import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readPlayCatalog } from '../dist/play-catalog.js'
import { createGiftsApp } from '../dist/http.js'
import { GiftsError } from '../dist/contracts.js'

const enabled = {
  GIFTS_GOOGLE_PLAY_CATALOG_ENABLED: 'true',
  GIFTS_GOOGLE_PLAY_PACKAGE: 'app.elysium.xijie',
  GIFTS_GOOGLE_PLAY_PRODUCT_ID: 'postage_40',
}
test('Play is opt-in and cannot share an enabled web cashier', () => {
  assert.deepEqual(readPlayCatalog({}), [])
  for (const change of [{GIFTS_COMMERCE_ENABLED: 'true'}, {GIFTS_GOOGLE_PLAY_PACKAGE: 'app.elysium.figma.dev'},
    {GIFTS_GOOGLE_PLAY_PRODUCT_ID: 'postage_400'}, {GIFTS_GOOGLE_PLAY_CATALOG_ENABLED: 'yes'}]) {
    assert.throws(() => readPlayCatalog({ ...enabled, ...change }))
  }
})
test('Play catalog requires the active account and publishes no quote or purchase action', async t => {
  const sid = randomUUID()
  const store = { dependencies: { async session(cookie, expected) {
    if (expected !== sid || cookie !== 'fixture=active') throw new GiftsError(401, 'UNAUTHENTICATED')
    return { accountId: randomUUID() }
  } } }
  const config = { playCatalog: readPlayCatalog(enabled) }
  const app = await createGiftsApp(config, store, {})
  t.after(() => app.close())
  await app.listen(0, '127.0.0.1')
  const url = (await app.getUrl()) + '/v1/play/products'
  const headers = { Cookie: 'fixture=active', 'X-Xijie-Expected-Session': sid }
  assert.equal((await fetch(url)).status, 401)
  assert.equal((await fetch(url, { headers: { ...headers, 'X-Xijie-Expected-Session': randomUUID() } })).status, 401)
  assert.equal((await fetch(url + '?units=900', { headers })).status, 422)
  const response = await fetch(url, { headers })
  assert.equal(response.status, 200)
  assert.match(response.headers.get('cache-control'), /no-store/)
  assert.deepEqual(await response.json(), { data: [{ id: 'postage-40', productId: 'postage_40',
    version: 1, units: 40, purchasable: false }] })
  config.playCatalog = []
  assert.deepEqual(await (await fetch(url, { headers })).json(), { data: [] })
})
