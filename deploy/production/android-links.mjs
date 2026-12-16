import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isIP } from 'node:net'

const relation = 'delegate_permission/common.handle_all_urls'
const packageName = 'app.elysium.xijie'
const path = '/.well-known/assetlinks.json'

function fingerprint(value) {
  if (typeof value !== 'string' || !/^(?:[a-f0-9]{64}|(?:[a-f0-9]{2}:){31}[a-f0-9]{2})$/i.test(value)) {
    throw Error('Expected a SHA-256 app signing certificate fingerprint')
  }
  const raw = value.replaceAll(':', '').toUpperCase()
  if (/^(..)(?:\1){31}$/.test(raw)) throw Error('Placeholder signing fingerprint')
  return raw.match(/../g).join(':')
}

export function androidLinks(values) {
  const fingerprints = [...new Set(values.map(fingerprint))].sort()
  if (!fingerprints.length) throw Error('An app signing certificate fingerprint is required')
  return [{ relation: [relation], target: { namespace: 'android_app', package_name: packageName,
    sha256_cert_fingerprints: fingerprints } }]
}

export function validateLinks(data, values) {
  const expected = androidLinks(values)[0].target.sha256_cert_fingerprints
  if (!Array.isArray(data)) throw Error('Expected a Digital Asset Links array')
  const actual = new Set()
  for (const statement of data) {
    if (statement?.target?.namespace !== 'android_app' || statement.target.package_name !== packageName) continue
    if (!Array.isArray(statement.relation) || !statement.relation.includes(relation)) continue
    if (!Array.isArray(statement.target.sha256_cert_fingerprints)) throw Error('Missing signing fingerprints')
    for (const cert of statement.target.sha256_cert_fingerprints) actual.add(fingerprint(cert))
  }
  if (actual.size !== expected.length || expected.some(cert => !actual.has(cert))) {
    throw Error('App Links package, relation or trusted certificate set does not match')
  }
}

export async function playSigningFingerprints() {
  const data = JSON.parse(await readFile(new URL('./play-v1/assetlinks.json', import.meta.url), 'utf8'))
  const values = data[0]?.target?.sha256_cert_fingerprints
  if (data.length !== 1 || !Array.isArray(values) || new Set(values.map(fingerprint)).size !== 3) {
    throw Error('Expected all three Elynear Play hybrid signing certificates')
  }
  validateLinks(data, values)
  return values
}

export async function prepare(directory, values) {
  const data = androidLinks(values)
  const root = resolve(directory)
  const html = await readFile(resolve(root, 'index.html'), 'utf8')
  if (!html.includes('id="root"') || !html.includes('/assets/')) throw Error('Expected a built Vite web root')
  const dest = resolve(root, '.well-known')
  await mkdir(dest, { recursive: true })
  const file = resolve(dest, 'assetlinks.json')
  // Do not replace an existing site's other apps, relations or key rotation history.
  try { await writeFile(file, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' }) }
  catch (error) { if (error.code !== 'EEXIST') throw error }
  validateLinks(JSON.parse(await readFile(file, 'utf8')), values)
}

export function publicAppOrigin(origin) {
  const url = new URL(origin)
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.href !== url.origin + '/'
      || !url.hostname.includes('.') || isIP(url.hostname) || /\.(?:test|invalid|localhost|local|example)\.?$/i.test(url.hostname)
      || /(?:^|\.)example\.(?:com|org|net)\.?$/i.test(url.hostname)) {
    throw Error('A public first-party HTTPS origin without a path is required')
  }
  return url.origin
}

export async function verify(origin, values, request = fetch) {
  androidLinks(values)
  const url = publicAppOrigin(origin)
  const response = await request(new URL(path, url), { redirect: 'error', credentials: 'omit',
    cache: 'no-store', signal: AbortSignal.timeout(10000) })
  if (response.status !== 200 || response.redirected ||
      response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw Error('App Links must be served as JSON without redirection')
  }
  validateLinks(await response.json(), values)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, target, ...args] = process.argv.slice(2)
  try {
    const values = args.length === 1 && args[0] === '--play-v1' ? await playSigningFingerprints() : args
    if (command === 'origin' && !values.length) console.log(publicAppOrigin(target))
    else if (command === 'prepare') await prepare(target, values)
    else if (command === 'verify') await verify(target, values)
    else throw Error('Use origin HTTPS_ORIGIN, or prepare WEB_ROOT / verify HTTPS_ORIGIN followed by the Play signing SHA-256 fingerprint(s)')
    if (command !== 'origin') console.log(command === 'prepare' ? 'Android association file checked locally.' : 'Published Android association matches the supplied certificates.')
  } catch (error) {
    console.error('Android association check failed.', error instanceof SyntaxError ? 'Invalid JSON' : error.message)
    process.exitCode = 1
  }
}
