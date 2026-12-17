import { lstatSync, readFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'

export const textModel = 'gpt-5.4-mini'
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
export function validScope({ accounts, dailyLimit, dailyTotal }) {
  return Array.isArray(accounts) && accounts.length > 0 && accounts.length <= 100 &&
    new Set(accounts).size === accounts.length &&
    ((accounts.length === 1 && accounts[0] === '*') || accounts.every(id => typeof id === 'string' && uuid.test(id))) &&
    Number.isSafeInteger(dailyLimit) && dailyLimit > 0 && dailyLimit <= 500 &&
    Number.isSafeInteger(dailyTotal) && dailyTotal >= dailyLimit && dailyTotal <= 10000
}

// A fresh, secret-free heartbeat from the text worker. Missing or stale means unavailable.
export function readTextPolicy() {
  try {
    const file = process.env.ELYNEAR_TEXT_POLICY_FILE
    if (!file || !isAbsolute(file)) return null
    const stat = lstatSync(file)
    if (!stat.isFile() || stat.size > 8192 || (process.platform !== 'win32' && (stat.mode & 0o027))) return null
    const value = JSON.parse(readFileSync(file, 'utf8'))
    const { revision, model, accounts, dailyLimit, dailyTotal, timestamp, activatedAt } = value
    const age = Date.now() - timestamp
    if (!Number.isSafeInteger(timestamp) || age < -2000 || age > 20000 ||
        !Number.isSafeInteger(activatedAt) || activatedAt < 1 || activatedAt > timestamp ||
        typeof revision !== 'string' || !uuid.test(revision) || model !== textModel || !validScope(value)) return null
    // Each additional use must be approved for this particular publication.
    // A new key, audience or budget always starts with direct replies only.
    return { revision, model, accounts, dailyLimit, dailyTotal, activatedAt,
      ...(value.letterReplyRevision === revision ? {letterReplyRevision:revision} : {}),
      ...(value.offlineLifeRevision === revision ? {offlineLifeRevision:revision} : {}),
    }
  } catch { return null }
}

export function textPurposeAllowed(policy, purpose) {
  return !!policy && !!policy.revision && (purpose === 'text_reply' ||
    (purpose === 'letter_reply' && policy.letterReplyRevision === policy.revision) ||
    (purpose === 'offline_life' && policy.offlineLifeRevision === policy.revision))
}

export function textAllowed(policy, accountId, purpose = 'text_reply') {
  return textPurposeAllowed(policy,purpose) && typeof accountId === 'string' && uuid.test(accountId.toLowerCase()) &&
    (policy.accounts[0] === '*' || policy.accounts.includes(accountId.toLowerCase()))
}
