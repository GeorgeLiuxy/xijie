// Applied only when choosing a new password for an Elynear-managed credential.
export const MIN_ACCOUNT_PASSWORD_LENGTH = 8
export const MAX_ACCOUNT_PASSWORD_LENGTH = 128

const commonPasswords = new Set([
  '00000000', '11111111', '12345678', '123456789', '1234567890', '88888888',
  'abcdefgh', 'abc12345', 'password', 'password1', 'password123', 'password1234',
  'p@ssw0rd', 'qwerty123', 'qwertyuiop', 'iloveyou', 'admin123', 'welcome1',
])

export function newAccountPasswordError(value: unknown) {
  if (typeof value !== 'string' || value.length > MAX_ACCOUNT_PASSWORD_LENGTH * 2 ||
      !value.trim() || /[\p{Cc}\p{Cs}]/u.test(value)) return 'AUTH_PASSWORD_POLICY_REJECTED'
  const length = [...value].length
  if (length < MIN_ACCOUNT_PASSWORD_LENGTH || length > MAX_ACCOUNT_PASSWORD_LENGTH) return 'AUTH_PASSWORD_POLICY_REJECTED'
  // The comparison does not change the password that is hashed.
  if (commonPasswords.has(value.trim().toLowerCase())) return 'AUTH_PASSWORD_TOO_COMMON'
  return undefined
}
