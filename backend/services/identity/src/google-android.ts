import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose'
import { parseAccountIdentifier } from './account-identifier.js'
import { GOOGLE_ISSUER } from './google-proof.js'
import type { VerifiedPrincipal } from './oidc.js'

const keys = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'), { timeoutDuration: 5000 })
export type GoogleAndroidConfig = { webClientId: string; androidClientId: string }

export function googleAndroidConfig(webClientId?: string, androidClientId?: string): GoogleAndroidConfig | undefined {
  if (!webClientId && !androidClientId) return
  const id = /^([0-9]+)-[a-zA-Z0-9_-]+[.]apps[.]googleusercontent[.]com$/
  if (!webClientId || !androidClientId || webClientId === androidClientId ||
      !id.test(webClientId) || id.exec(androidClientId)?.[1] !== id.exec(webClientId)?.[1]) {
    throw new Error('Google Android and Web OAuth client IDs must belong to the same project')
  }
  return { webClientId, androidClientId }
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
  if (payload.nonce !== nonce || payload.aud !== config.webClientId ||
      (payload.azp !== undefined && payload.azp !== config.androidClientId && payload.azp !== config.webClientId) ||
      payload.email_verified !== true || email?.method !== 'email' ||
      typeof payload.sub !== 'string' || !/^[A-Za-z0-9._-]{1,255}$/.test(payload.sub)) {
    throw Error('Invalid Google identity')
  }
  return { issuer: GOOGLE_ISSUER, subject: payload.sub, google: { subject: payload.sub, email: email.identifier } }
}
