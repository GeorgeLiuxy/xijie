// Keep the entry chunk independent of the contact model and its translations.
export const STORE = 'elysium.v1'
export type Theme = 'auto' | 'system' | 'day' | 'night'

export const isNight = (theme: Theme) => {
  if (theme === 'system') return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-color-scheme: dark)').matches
  if (theme === 'night') return true
  if (theme === 'day') return false
  const h = new Date().getHours(); return h < 6 || h >= 19
}
