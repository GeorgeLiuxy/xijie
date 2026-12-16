import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { androidLinks, playSigningFingerprints, prepare, validateLinks, verify } from './android-links.mjs'

const key = () => randomBytes(32).toString('hex')
test('Play V1 publishes the three distinct distribution identities and rejects a single-key snippet', async () => {
  const fingerprints = await playSigningFingerprints()
  const shipped = JSON.parse(await readFile(new URL('./play-v1/assetlinks.json', import.meta.url), 'utf8'))
  assert.deepEqual(shipped, androidLinks(fingerprints))
  assert.equal(new Set(fingerprints).size, 3)
  for (const key of fingerprints) assert.throws(() => validateLinks(androidLinks([key]), fingerprints))
  assert.throws(() => validateLinks(androidLinks([...fingerprints, key()]), fingerprints))
})
test('release signing CLI accepts only a canonical public app origin', () => {
  const check = url => spawnSync(process.execPath, [fileURLToPath(new URL('./android-links.mjs', import.meta.url)), 'origin', url], {encoding:'utf8'})
  const valid = check('https://app.links-fixture.com/')
  assert.equal(valid.status, 0)
  assert.equal(valid.stdout.trim(), 'https://app.links-fixture.com')
  for (const value of ['https://app.example.org', 'https://127.0.0.1', 'https://app.local', 'https://app.invalid', 'https://app.links-fixture.com/wrong']) {
    assert.equal(check(value).status, 1)
  }
})
test('rotation requires every configured certificate and never adds a debug identity', () => {
  const keys = [key(), key()]
  const data = androidLinks([...keys, keys[0]])
  validateLinks(data, keys.toReversed())
  assert.throws(() => validateLinks(data, [keys[0]]))
  assert.throws(() => androidLinks([]))
  assert.throws(() => androidLinks(['00'.repeat(32)]))
  data[0].target.package_name = 'app.elysium.figma.dev'
  assert.throws(() => validateLinks(data, keys))
})

test('staging is repeatable and never overwrites an existing association', async t => {
  const root = await mkdtemp(join(tmpdir(), 'elynear-links-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'index.html'), '<div id="root"></div><script src="/assets/app.js"></script>')
  const cert = key()
  await prepare(root, [cert])
  await prepare(root, [cert])
  await assert.rejects(prepare(root, [key()]))
  validateLinks(JSON.parse(await readFile(join(root, '.well-known/assetlinks.json'), 'utf8')), [cert])
})

test('verification rejects SPA fallback, non-HTTPS, redirects and a wrong signing key', async () => {
  const cert = key()
  const get = async (url, options) => {
    assert.equal(url.pathname, '/.well-known/assetlinks.json')
    assert.equal(options.redirect, 'error')
    assert.equal(options.credentials, 'omit')
    return Response.json(androidLinks([cert]))
  }
  const origin = 'https://app.links-fixture.com'
  await verify(origin, [cert], get)
  await assert.rejects(verify(origin, [key()], get))
  await assert.rejects(verify('http://app.example.com', [cert], assert.fail))
  await assert.rejects(verify('https://release-validation.xijie.invalid', [cert], assert.fail))
  await assert.rejects(verify(origin, [cert], async () => new Response('<html/>')))
  await assert.rejects(verify(origin, [cert], async () => Response.redirect(origin)))
})
