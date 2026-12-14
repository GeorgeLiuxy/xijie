import { lstatSync, readFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'

export const memoryModels = Object.freeze(['gpt-4.1-mini','gpt-4.1-nano','gpt-4.1'])
export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
export function validTrialAccounts(accounts) {
  return Array.isArray(accounts) && accounts.length <= 50 &&
    accounts.every(id => typeof id === 'string' && uuid.test(id)) && new Set(accounts).size === accounts.length
}
export function validMemoryScope(value) {
  if (!value || typeof value !== 'object') return false
  const {model,scopeMode='selected',accounts,dailyLimit,dailyTotal} = value
  if (!Array.isArray(accounts)) return false
  const validAudience = scopeMode === 'all_authorized' ? accounts.length === 0 :
    scopeMode === 'selected' && accounts.length >= 1 && validTrialAccounts(accounts)
  return validAudience && memoryModels.includes(model) &&
    Number.isSafeInteger(dailyLimit) && dailyLimit >= 1 && dailyLimit <= 100 &&
    Number.isSafeInteger(dailyTotal) && dailyTotal >= dailyLimit && dailyTotal <= 1000
}
export function readMemoryPolicy() {
  try {
    const file = process.env.ELYNEAR_MEMORY_POLICY_FILE
    if (!file || !isAbsolute(file)) return null
    const stat = lstatSync(file)
    if (!stat.isFile() || stat.size > 8192 || (process.platform !== 'win32' && stat.mode & 0o027)) return null
    const value = JSON.parse(readFileSync(file,'utf8'))
    const {revision,model,scopeMode='selected',accounts,dailyLimit,dailyTotal,activatedAt,timestamp} = value
    const age = Date.now() - timestamp
    if (!validMemoryScope(value) || typeof revision !== 'string' || !uuid.test(revision) || !Number.isSafeInteger(timestamp) || age < -2000 || age > 20000 ||
        !Number.isSafeInteger(activatedAt) || activatedAt < 1 || activatedAt > timestamp) return null
    return {revision,model,scopeMode,accounts,dailyLimit,dailyTotal,activatedAt}
  } catch { return null }
}
export function memoryAllowed(policy,accountId) {
  if (!policy || typeof accountId !== 'string' || !uuid.test(accountId)) return false
  return policy.scopeMode === 'all_authorized' ? policy.accounts.length === 0 :
    (policy.scopeMode === undefined || policy.scopeMode === 'selected') && policy.accounts.includes(accountId)
}
