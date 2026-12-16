import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose'
import { parseAccountIdentifier } from './account-identifier.js'
import { GOOGLE_ISSUER } from './google-proof.js'
import type { VerifiedPrincipal } from './oidc.js'

const keys = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'), { timeoutDuration: 5000 })
export type GoogleAndroidConfig = { webClientId: string } &
  ({ androidClientId: string } | { androidClientIds: readonly string[] })

export function googleAndroidConfig(webClientId?: string, androidClientId?: string, androidClientIds?: string): GoogleAndroidConfig | undefined {
  if (!webClientId && !androidClientId && !androidClientIds) return
  // Never merge a previously configured trial client into a Play allowlist.
  if (androidClientId !== undefined && androidClientIds !== undefined) {
    throw new Error('Configure only one of OIDC_GOOGLE_ANDROID_CLIENT_ID and OIDC_GOOGLE_ANDROID_CLIENT_IDS')
  }
  const clients = androidClientIds?.split(',').map(value => value.trim()) ?? [androidClientId ?? '']
  const id = /^([0-9]+)-[a-zA-Z0-9_-]+[.]apps[.]googleusercontent[.]com$/
  const project = id.exec(webClientId ?? '')?.[1]
  if (!webClientId || !project || clients.some(client => client === webClientId || id.exec(client)?.[1] !== project)) {
    throw new Error('Google Android and Web OAuth client IDs must belong to the same project')
  }
  if (new Set(clients).size !== clients.length) throw new Error('Duplicate Google Android OAuth client ID')
  return androidClientId ? { webClientId, androidClientId } : { webClientId, androidClientIds: clients }
}

// Sign-in only. Issuance of an ID token does not establish fresh reauthentication.
export async function verifyAndroidGoogle(token: string, nonce: string, config: GoogleAndroidConfig,
  getKey: JWTVerifyGetKey = keys): Promise<VerifiedPrincipal> {
  const { payload } = await jwtVerify(token, getKey, {
    algorithms: ['RS256'], issuer: [GOOGLE_ISSUER, 'accounts.google.com'],
    audience: config.webClientId, requiredClaims: ['sub','exp','iat','nonce'],
    maxTokenAge: '5m', clockTolerance: 15,
  })
  const email = parseAccountIdentifier(payload.email)
  const clients = 'androidClientId' in config ? [config.androidClientId] : config.androidClientIds
  if (payload.nonce !== nonce || payload.aud !== config.webClientId ||
      (payload.azp !== undefined && payload.azp !== config.webClientId &&
        (typeof payload.azp !== 'string' || !clients.includes(payload.azp))) ||
      payload.email_verified !== true || email?.method !== 'email' ||
      typeof payload.sub !== 'string' || !/^[A-Za-z0-9._-]{1,255}$/.test(payload.sub)) {
    throw Error('Invalid Google identity')
  }
  return { issuer: GOOGLE_ISSUER, subject: payload.sub, google: { subject: payload.sub, email: email.identifier } }
}
