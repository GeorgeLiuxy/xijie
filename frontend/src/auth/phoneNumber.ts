import { accountPhoneNumber } from '../../../backend/services/identity/src/phone-number.ts'

export function nationalPhoneInput(dial: string, value: string) {
  const compact = value.normalize('NFKC').replace(/[\s().-]/g, '')
  if (dial && compact.startsWith(dial) && compact.length > dial.length) return compact.slice(dial.length)
  return compact
}

export function phoneInputError(dial: string, phone: string, zh: boolean) {
  if (accountPhoneNumber(dial, phone)) return undefined
  if (!/^\+[1-9]\d{0,3}$/.test(dial)) return { field: 'dial' as const, text: zh ? '请选择或输入有效的国家或地区代码。' : 'Choose or enter a valid country calling code.' }
  if (!phone) return { field: 'phone' as const, text: zh ? '请输入手机号。' : 'Enter your phone number.' }
  if (phone.startsWith('+')) return { field: 'phone' as const, text: zh ? '请核对所选区号，再输入手机号。' : 'Check the selected calling code, then enter the phone number.' }
  if (dial === '+86' && /^\d+$/.test(phone)) return { field: 'phone' as const, text: zh ? `中国大陆手机号应为 11 位，当前输入了 ${phone.length} 位。` : `Enter an 11-digit mobile number for mainland China. You have entered ${phone.length} digits.` }
  return { field: 'phone' as const, text: zh ? '请检查手机号的数字和位数。' : 'Check the digits and length of your phone number.' }
}
