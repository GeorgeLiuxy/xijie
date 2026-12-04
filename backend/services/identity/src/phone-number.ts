// Both the account service and its clients accept separate calling code and national number fields.
export function accountPhoneNumber(dial: unknown, phone: unknown): string | null {
  if (typeof dial !== 'string' || !/^\+[1-9]\d{0,3}$/.test(dial)) return null
  if (typeof phone !== 'string' || !/^\d{6,14}$/.test(phone)) return null
  if (dial === '+86' && phone.length !== 11) return null
  const number = dial + phone
  return number.length <= 16 ? number : null
}
