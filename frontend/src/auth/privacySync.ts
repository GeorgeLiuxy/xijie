// A hint can only invalidate local views. No account, session, grant, purpose
// or user input crosses tabs. Only the identity service can establish access.
type Change = 'session' | 'consent' | 'restrict'
const channelName = 'xijie.privacy.v1'
const key = (change: Change) => channelName + '.' + change

export function announcePrivacyChange(change: Change) {
  try {
    localStorage.setItem(key(change), crypto.randomUUID())
    return
  } catch { /* The browser may disable persistent storage. */ }
  try {
    const channel = new BroadcastChannel(channelName)
    channel.postMessage(change)
    channel.close()
  } catch { /* Resuming the page also checks the live session. */ }
}

export function watchPrivacyChanges(invalidateSession: () => void) {
  function receive(change: unknown) {
    if (change === 'session') invalidateSession()
    if (change === 'consent' || change === 'restrict')
      window.dispatchEvent(Object.assign(new Event('xijie:consents-changed'), { stopCapture: change === 'restrict' }))
  }
  function stored(event: StorageEvent) {
    if (!event.newValue) return
    if (event.key === key('session')) receive('session')
    if (event.key === key('consent')) receive('consent')
    if (event.key === key('restrict')) receive('restrict')
  }
  function confirmed(event: Event & { confirmedChange?: boolean; stopCapture?: boolean }) {
    // Never rebroadcast a remote event or confer a grant from another tab.
    if (event.confirmedChange === true) announcePrivacyChange(event.stopCapture ? 'restrict' : 'consent')
  }
  let channel: BroadcastChannel | undefined
  try {
    channel = new BroadcastChannel(channelName)
    channel.onmessage = event => receive(event.data)
  } catch { /* Storage events are sufficient in older browsers. */ }
  window.addEventListener('storage', stored)
  window.addEventListener('xijie:consents-changed', confirmed)
  return () => {
    channel?.close()
    window.removeEventListener('storage', stored)
    window.removeEventListener('xijie:consents-changed', confirmed)
  }
}
