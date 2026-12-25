// Public GETs only. No login, uploads, consent, deletion or changes to the store.
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { playSigningFingerprints, validateLinks } from '../android-links.mjs'
import { verifySyntheticSnapshot } from './privacy-synthetic.mjs'
import { preparePrivacyNotice } from '../../../backend/services/identity/scripts/privacy-notice.mjs'
import { prepareMaterialPolicies } from '../../../backend/services/identity/scripts/material-policies.mjs'

const own = name => new URL(name, import.meta.url)
const origin = 'https://app.reunion.chat'
const sha = body => createHash('sha256').update(body).digest('hex')
const normalize = body => body.replace(/\r\n?/g, '\n').trim()

// An enabled provider can still be hidden in "More sign-in options".
// On the Play login screen the primary method is separate from the list
// of promoted alternatives. A guest action is never the primary method.
function playLoginChoices({channels, preferred, promotedChannels}) {
  if (!Array.isArray(channels) || new Set(channels).size !== channels.length ||
      !channels.includes('account')) return 'Missing or ambiguous Elynear account access on Play'
  const primary = preferred === 'auto' ? channels.find(id => id !== 'guest') : preferred
  if (!primary || primary === 'guest' || !channels.includes(primary)) return 'Invalid primary Play login method'
  if (promotedChannels === undefined) return true
  if (!Array.isArray(promotedChannels) || new Set(promotedChannels).size !== promotedChannels.length ||
      promotedChannels.some(id => id === 'guest' || !channels.includes(id))) return 'Invalid promoted Play login methods'
  if (primary !== 'google' && !promotedChannels.includes('google')) return 'Google login hidden on Play'
  if (primary !== 'account' && !promotedChannels.includes('account')) return 'Elynear account hidden on Play'
  return true
}

export async function candidate() {
  const read = async name => JSON.parse(await readFile(own(name + '.candidate.json'), 'utf8'))
  const privacy = await read('privacy'), purposes = await read('material')
  if (privacy.photoReviewMode !== 'manual' || purposes.photoReviewMode !== 'manual' ||
      privacy.previousVersion + 1 !== purposes.noticeVersion) throw Error('Inconsistent manual-review candidate')
  return {notice:preparePrivacyNotice(privacy), material:prepareMaterialPolicies(purposes)}
}

// The free closed test keeps the existing four synthetic-only purposes. A
// matching version number alone cannot distinguish the two v9 proposals.
async function checkClosedPolicy(get) {
  const index = {}, bodies = {}
  for (const locale of ['zh-CN','en']) {
    const {data} = await get('/v1/policies/current?locale=' + locale,'application/json')
    index[locale] = data
    const current = data.find(row => row.kind === 'privacy_notice')
    if (!current || ![8,9].includes(current.version) || !/^[a-f0-9-]{36}$/.test(current.id))
      return 'Unexpected privacy record for ' + locale
    const path = '/v1/policies/' + current.id + '/' + current.version + '?locale=' + locale
    bodies[locale] = await get(path,'text/plain')
    const page = await get('/v1/policies/privacy?locale=' + locale,'text/html')
    const escape = text => text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
      .replaceAll('"','&quot;').replaceAll("'",'&#39;')
    const [heading, ...paragraphs] = bodies[locale].split('\n\n')
    if (!page.includes('/v1/policies/delete-account?locale=' + locale) ||
        !page.includes('<h1>' + escape(heading) + '</h1>') ||
        !page.includes(paragraphs.map(p => '<p>' + escape(p) + '</p>').join('')))
      return 'Public privacy page differs from policy or lacks deletion link for ' + locale
  }
  const version = index.en.find(row => row.kind === 'privacy_notice').version
  verifySyntheticSnapshot(index, bodies, version)
  return version === 9 || 'Verified synthetic-only v8. Google sign-in and FCM disclosures are not published.'
}

// Check the hosted web client separately. Recent Android builds load their
// own packaged entry and static assets, while APIs still use this origin.
// Follow only the current Vite entry and its imports.
async function checkBillingWeb(get) {
  const headers = {'User-Agent':'Android ElynearMarket/global ElynearRelease/play-v1'}
  const page = (await get('/','text/html',headers)).replace(/<!--[\s\S]*?-->/g,'')
  const modules = (page.match(/<script\b[^>]*>/gi) ?? []).filter(tag => /\stype\s*=\s*(["'])module\1(?=[\s>])/i.test(tag))
  if (modules.length !== 1 || /<base\b/i.test(page)) return 'Unexpected web module entry'
  const load = (name, source, pattern) => {
    const matches = [...source.matchAll(pattern)]
    if (matches.length !== 1) throw Error('Missing or ambiguous web module: ' + name)
    // Only the eight-character hash comes from the response.
    return get('/assets/' + name + '-' + matches[0][2] + '.js','text/javascript',headers)
  }
  const index = await load('index', modules[0], /\ssrc\s*=\s*(["'])\/assets\/index-([A-Za-z0-9_-]{8})\.js\1(?=[\s>])/g)
  const app = await load('App', index, /\bimport\s*\(\s*(["'`])\.\/App-([A-Za-z0-9_-]{8})\.js\1\s*\)/g)
  const edition = await load('freePlay', app, /\bimport\s*\{[^{};]*\}\s*from\s*(["'])\.\/freePlay-([A-Za-z0-9_-]{8})\.js\1/g)
  for (const marker of ['ElynearRelease/play-v1','ElynearRelease/free-v1','ElynearMarket/global']) {
    if (!['"', "'", '`'].some(q => edition.includes(q + marker + q))) return 'Live web module lacks ' + marker
  }
  return true
}

export async function audit(request = fetch, certs = [], {includeBilling = false, closedTest = false} = {}) {
  const {notice, material} = closedTest ? {} : await candidate()
  const results = []
  // Keep the anonymous probe serial. Reuse the public index between checks.
  let last = Promise.resolve()
  const reads = new Map()
  const get = (path, type, headers = {}) => {
    // /auth/providers varies by Android build. Only reuse requests with the same headers.
    const key = JSON.stringify([path,type,headers])
    if (!reads.has(key)) {
      const pending = last.then(() => read(path, type, headers))
      reads.set(key,pending)
      last = pending.catch(() => {})
    }
    return reads.get(key)
  }
  const read = async (path, type, headers) => {
    const fetchOnce = () => request(origin + path, {redirect:'error', credentials:'omit', cache:'no-store',
      signal:AbortSignal.timeout(15000), headers})
    const response = await fetchOnce().catch(e => {
      if (e.cause?.code === 'UND_ERR_CONNECT_TIMEOUT') return fetchOnce()
      throw e
    })
    if (response.status !== 200 || response.redirected) throw Error('HTTP ' + response.status)
    const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
    if (mime !== type && !(type === 'text/javascript' && mime === 'application/javascript'))
      throw Error('Unexpected response type')
    return type === 'application/json' ? response.json() : normalize(await response.text())
  }
  const check = async (name, operation) => {
    try {
      const details = await operation()
      results.push({name,ok:details === true,...(details === true ? {} : {details})})
    } catch (e) {
      results.push({name,ok:false,details:e.message})
    }
  }
  const providers = release => get('/v1/auth/providers','application/json', {
      'X-Xijie-Platform':'android', 'X-Xijie-Market':'global','X-Xijie-Login-Version':'2',
      'User-Agent':'Android ElynearMarket/global' + (release ? ' ElynearRelease/' + release : '')})
  const androidGoogle = async release => {
    const {data,meta} = await providers(release)
    const google = data.filter(p => p.id === 'google')
    if (google.length !== 1 || google[0].enabled !== true || google[0].nativeHandoffEnabled !== true ||
        !meta?.loginPolicy?.channels?.includes('google') || meta.loginPolicy.maintenance !== false)
      return 'Google login or Android handoff unavailable'
    if (!release) return !google[0].nativeSdkEnabled || 'Internal Android build must use browser handoff'
    if (google[0].nativeSdkEnabled !== true) return 'Native Google login unavailable'
    return release === 'play-v1' ? playLoginChoices(meta.loginPolicy) : true
  }
  await Promise.all([
    check('google_android', () => androidGoogle('free-v1')),
    ...(closedTest ? [
      check('closed_test_registration',async () => {
        const {meta} = await providers('free-v1')
        const policy = meta?.loginPolicy
        return (policy?.registration === 'open' && policy.maintenance === false &&
          policy.channels?.includes('account')) || 'Elynear account registration unavailable'
      }),
      check('closed_test_policy', () => checkClosedPolicy(get)),
    ] : []),
    ...(includeBilling ? [
      check('google_android_play_v1', () => androidGoogle('play-v1')),
      check('google_android_internal', () => androidGoogle()),
      check('web_play_releases', () => checkBillingWeb(get)),
    ] : []),
    check('app_links',async () => {
      const links = await get('/.well-known/assetlinks.json','application/json')
      if (!certs.length) return 'Missing Play app signing fingerprint'
      validateLinks(links,certs)
      return true
    }),
    ...['zh-CN','en'].flatMap(locale => [
      check('terms_' + locale,async () => {
        const path = '/legal/terms.' + locale + '.txt'
        const local = normalize(await readFile(own('../../../frontend/public' + path),'utf8'))
        return sha(await get(path,'text/plain')) === sha(local) || 'Terms differ from this build'
      }),
      check('deletion_links_' + locale,async () => {
        const page = await get('/v1/policies/delete-account?locale=' + locale,'text/html')
        return page.includes('href="/?action=delete-account"') && page.includes('/privacy-help') &&
          page.includes(locale === 'en' ? 'Delete your Elynear account' : '申请注销西界账号') || 'Self-service or support missing'
      }),
      ...(closedTest ? [] : [check('notice_' + locale,async () => {
        const page = await get('/v1/policies/privacy?locale=' + locale,'text/html')
        if (!page.includes('/v1/policies/delete-account?locale=' + locale)) return 'No deletion link'
        const {data} = await get('/v1/policies/current?locale=' + locale,'application/json')
        const records = data.filter(p => p.kind === 'privacy_notice')
        const current = records[0]
        if (records.length !== 1 || current.version !== notice.version || current.publicContact !== notice.publicContact)
          return 'Review required. Live v' + current?.version + ', candidate v' + notice.version
        const body = await get('/v1/policies/' + current.id + '/' + current.version + '?locale=' + locale,'text/plain')
        return sha(body) === sha(normalize(notice.bodies[locale])) || 'Published text differs from candidate'
      }),
      check('permissions_' + locale,async () => {
        const {data} = await get('/v1/policies/current?locale=' + locale,'application/json')
        const issues = []
        for (const permission of material.policies) {
          const records = data.filter(p => p.kind === permission.kind)
          const p = records[0]
          if (records.length !== 1 || p.version !== permission.version || p.materialScope !== 'personal_material') {
            issues.push(permission.kind + '=' + (p?.materialScope ?? 'missing') + '@' + p?.version)
            continue
          }
          const body = await get('/v1/policies/' + p.id + '/' + p.version + '?locale=' + locale,'text/plain')
          if (sha(body) !== sha(normalize(locale === 'en' ? permission.en : permission.zh))) issues.push(permission.kind + ': text differs')
        }
        return !issues.length || issues
      })]),
    ]),
  ])
  return results.sort((a,b) => a.name.localeCompare(b.name))
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2)
  const supplied = args.filter(arg => !['--include-billing','--closed-test'].includes(arg))
  const checks = await audit(fetch, supplied.length ? supplied : await playSigningFingerprints(),
    {includeBilling:args.includes('--include-billing'),closedTest:args.includes('--closed-test')})
  console.log(JSON.stringify({origin,checkedAt:new Date().toISOString(),checks},null,2))
  if (checks.some(row => !row.ok)) process.exitCode = 1
}
