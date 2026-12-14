// Consent is specific to this browser and account. A visitor and a signed-in
// user never opt each other in, even if the same WebView is shared.
const consentKey = (accountId?: string) => 'elynear.activity.consent.v1.' + (accountId || 'guest')
export const dailyKey = (accountId?: string) => accountId ? 'elynear.activity.day.signed-in' : 'elynear.activity.day'
const changed = 'elynear:activity-consent'
export function blocked() {
  return navigator.doNotTrack === '1' || (navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl === true
}
export function permitted(accountId?: string) {
  if (blocked()) return false
  try { return localStorage.getItem(consentKey(accountId)) === 'yes' }
  catch { return false }
}

export function chooseReporting(accountId: string | undefined, allow: boolean) {
  try {
    if (allow && !blocked()) localStorage.setItem(consentKey(accountId), 'yes')
    else {
      localStorage.removeItem(consentKey(accountId))
      localStorage.removeItem(dailyKey(accountId))
    }
    return permitted(accountId) === allow
  } catch { return false }
  finally { window.dispatchEvent(new Event(changed)) }
}

export function observeConsent(update: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith('elynear.activity.consent.')) update()
  }
  window.addEventListener(changed, update)
  window.addEventListener('storage', onStorage)
  window.addEventListener('pageshow', update)
  return () => {
    window.removeEventListener(changed, update)
    window.removeEventListener('storage', onStorage)
    window.removeEventListener('pageshow', update)
  }
}
