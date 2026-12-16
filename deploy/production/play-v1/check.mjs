// Public GETs only. No login, uploads, consent, deletion or changes to the store.
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { playSigningFingerprints, validateLinks } from '../android-links.mjs'
import { preparePrivacyNotice } from '../../../backend/services/identity/scripts/privacy-notice.mjs'
import { prepareMaterialPolicies } from '../../../backend/services/identity/scripts/material-policies.mjs'

const own = name => new URL(name, import.meta.url)
const origin = 'https://app.reunion.chat'
const sha = body => createHash('sha256').update(body).digest('hex')
const normalize = body => body.replace(/\r\n?/g, '\n').trim()

export async function candidate() {
  const read = async name => JSON.parse(await readFile(own(name + '.candidate.json'), 'utf8'))
  const privacy = await read('privacy'), purposes = await read('material')
  if (privacy.photoReviewMode !== 'manual' || purposes.photoReviewMode !== 'manual' ||
      privacy.previousVersion + 1 !== purposes.noticeVersion) throw Error('Inconsistent manual-review candidate')
  return {notice:preparePrivacyNotice(privacy), material:prepareMaterialPolicies(purposes)}
}

export async function audit(request = fetch, certs = []) {
  const {notice, material} = await candidate()
  const results = []
  // Keep the anonymous probe serial. Reuse the public index between checks.
  let last = Promise.resolve()
  const reads = new Map()
  const get = (path, type, headers = {}) => {
    if (!reads.has(path)) {
      const pending = last.then(() => read(path, type, headers))
      reads.set(path,pending)
      last = pending.catch(() => {})
    }
    return reads.get(path)
  }
  const read = async (path, type, headers) => {
    const fetchOnce = () => request(origin + path, {redirect:'error', credentials:'omit', cache:'no-store',
      signal:AbortSignal.timeout(15000), headers})
    const response = await fetchOnce().catch(e => {
      if (e.cause?.code === 'UND_ERR_CONNECT_TIMEOUT') return fetchOnce()
      throw e
    })
    if (response.status !== 200 || response.redirected) throw Error('HTTP ' + response.status)
    if (response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== type)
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
  await Promise.all([
    check('google_android', async () => {
      const {data,meta} = await get('/v1/auth/providers','application/json', {
        'X-Xijie-Platform':'android', 'X-Xijie-Market':'global','X-Xijie-Login-Version':'2',
        'User-Agent':'Android ElynearMarket/global ElynearRelease/free-v1'})
      const google = data.filter(p => p.id === 'google')
      return google.length === 1 && google[0].enabled === true && google[0].nativeSdkEnabled === true &&
        google[0].nativeHandoffEnabled === true && meta?.loginPolicy?.channels?.includes('google') &&
        meta.loginPolicy.maintenance === false || 'Native Google login unavailable'
    }),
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
      check('notice_' + locale,async () => {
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
      }),
    ]),
  ])
  return results.sort((a,b) => a.name.localeCompare(b.name))
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const supplied = process.argv.slice(2)
  const checks = await audit(fetch, supplied.length ? supplied : await playSigningFingerprints())
  console.log(JSON.stringify({origin,checkedAt:new Date().toISOString(),checks},null,2))
  if (checks.some(row => !row.ok)) process.exitCode = 1
}
