import { parseAccountIdentifier } from './account-identifier.js'

export const GOOGLE_ISSUER = 'https://accounts.google.com'
export type GoogleProof = { subject:string; email:string }
const object = (value:unknown):Record<string,unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string,unknown> : {}

// Logto's Google connector saves the Google UserInfo response under details.rawData.
// A Logto primary email can be edited independently and is insufficient for this check.
export function verifiedGoogleIdentity(identities:unknown):GoogleProof {
  const entry = object(object(identities).google)
  const details = object(entry.details)
  const raw = object(details.rawData)
  const email = parseAccountIdentifier(raw.email)
  const subject = entry.userId
  if (typeof subject !== 'string' || !/^[A-Za-z0-9._-]{1,255}$/.test(subject) ||
      details.id !== subject || raw.sub !== subject || raw.email_verified !== true ||
      email?.method !== 'email' || details.email !== raw.email) throw Error('Verified Google identity required')
  return {subject,email:email.identifier}
}

export function googleTrialEmails(value:string|undefined) {
  if (value === undefined) return undefined
  return new Set(value.split(',').map(item=>{
    const email = parseAccountIdentifier(item)
    if (email?.method !== 'email') throw Error('Invalid XIJIE_GOOGLE_TRIAL_ALLOWED_EMAILS')
    return email.identifier
  }))
}
