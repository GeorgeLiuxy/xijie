// Keep client hints and the local credential lookup on the same canonical spelling.
export function parseAccountIdentifier(input: unknown): {identifier: string; method: 'account' | 'email'} | null {
  if (typeof input !== 'string' || input.length > 254 || /[^\x21-\x7e]/.test(input.trim())) return null
  const identifier = input.trim().toLowerCase()
  if (/^[a-z][a-z0-9._-]{3,31}$/.test(identifier)) return { identifier, method: 'account' }
  const [local, domain, ...extra] = identifier.split('@')
  if (extra.length || !domain || !local || local.length > 64 || !domain.includes('.') ||
      !/^[a-z0-9!#$%&'*+/=?^_`{|}~.-]+$/.test(local) || local.startsWith('.') || local.endsWith('.') ||
      local.includes('..') || !domain.split('.').every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))) {
    return null
  }
  return { identifier, method: 'email' }
}
