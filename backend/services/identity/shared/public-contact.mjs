import { isIP } from 'node:net'
import { domainToASCII } from 'node:url'

export const placeholder = /(?:\{\{[^}]*\}\}|<[^>]+>|\b(?:TODO|TBD|PLACEHOLDER|LOREM IPSUM)\b|待填写|请替换|待补充|占位符)/i

function validPublicDomain(name) {
  const host = domainToASCII(name).toLowerCase()
  return host.length <= 253 && host.includes('.') && !isIP(host)
    && host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
    && !/(?:^|\.)(?:example\.(?:com|net|org)|localhost|local|internal|invalid|example|test|home\.arpa)$/.test(host)
    && !/^\d+$/.test(host.split('.').at(-1))
}

export function contactText(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\s\x00-\x1f\x7f\\]/.test(value) || placeholder.test(value)) throw Error('Supply a public contact email address or HTTPS page.')
  if (value.startsWith('https://')) {
    const url = new URL(value)
    if (url.username || url.password || !validPublicDomain(url.hostname)) throw Error('Supply a public HTTPS contact page.')
    // Our public policy pages explain the process, but cannot receive a request.
    const path = decodeURIComponent(url.pathname).replace(/\/{2,}/g, '/')
    if (/^\/v1\/policies\/(?:privacy|delete-account)\/?$/i.test(path)) throw Error('Supply a direct request channel, not a policy page.')
  } else {
    const email = /^([a-z0-9.!#$%&'*+/=?^_{}|~-]+)@([^@/]+)$/i.exec(value)
    if (!email || value.length > 254 || email[1].length > 64 || email[1].startsWith('.') || email[1].endsWith('.') || email[1].includes('..') || /[#?:%]/.test(email[2]) || !validPublicDomain(email[2])) throw Error('Supply a public contact email address.')
  }
  return value
}
