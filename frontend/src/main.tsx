import './platform/abortSignal'
import React from 'react'
import ReactDOM from 'react-dom/client'
import './index.css'
import './mobile/legacy-theme.css'
import { isNativeRuntime } from './mobile/back'
import { startNativeLaunch } from './mobile/launch'
import { useIdentitySession } from './auth/useIdentitySession'
import { clearCheckoutReturnParameters } from './commerce/checkoutReturn'

const native = isNativeRuntime()
if (native) document.documentElement.classList.add('native-app')
if (native && location.pathname === '/') startNativeLaunch()

function lazyEntry<Props extends object>(load: () => Promise<{ default: React.ComponentType<Props> }>) {
  return React.lazy<React.ComponentType<Props>>(() => load().catch(() => {
    window.dispatchEvent(new Event('xijie:entry-unavailable'))
    return { default: () => null }
  }))
}

const App = lazyEntry(async () => {
  if (import.meta.env.VITE_XIJIE_AUTH_MODE === 'preview' && import.meta.env.VITE_XIJIE_SPLIT_MODELS === 'true') {
    const { detectModelPacks } = await import('./mobile/offlineModels')
    await detectModelPacks()
  }
  return import('./App')
})
const MiniRecords = lazyEntry(() => import('./mini/MiniRecords'))
const GiftGoalEntry = lazyEntry(async () => ({ default: (await import('./gifts/GiftGoals')).GiftGoalEntry }))
const InviteEntry = lazyEntry(async () => ({ default: (await import('./gifts/InviteFriends')).InviteEntry }))
const RelayEntry = lazyEntry(async () => ({ default: (await import('./relay/RelayStation')).RelayEntry }))
const identityMode = import.meta.env.VITE_XIJIE_AUTH_MODE === 'service'
const InteractionPreview = identityMode ? null : lazyEntry(() => import('./design/InteractionPreview'))
const pathname = location.pathname.replace(/\/$/, '')
const isGiftInvitation = /\/gifts\/[^/]+$/.test(pathname)
const isNewUserInvitation = /\/invite\/[^/]+$/.test(pathname)
const isRelay = /\/relay(?:\/[^/]+)?$/.test(pathname)
const isInteractionPreview = pathname === '/design-interaction'
if (pathname !== '/mini/records' && !isNewUserInvitation && !isGiftInvitation &&
    (identityMode || (!isInteractionPreview && !isRelay))) clearCheckoutReturnParameters()
const launch = <div className="app-launch" role="status" aria-label="正在打开西界"><span aria-hidden>ELYNEAR</span></div>

// Commit the single session owner before the main screen is ready. Its normal
// checks can run during the import without caching or replaying credentials.
function ServiceEntry() {
  const [deletionEntry, setDeletionEntry] = React.useState(() => {
    const actions = new URLSearchParams(location.search).getAll('action')
    return location.pathname === '/' && actions.length === 1 && actions[0] === 'delete-account'
  })
  const identity = useIdentitySession(false, deletionEntry)
  const leaveDeletionEntry = React.useCallback(() => {
    setDeletionEntry(false)
    const url = new URL(location.href)
    if (url.searchParams.get('action') !== 'delete-account') return
    url.searchParams.delete('action')
    history.replaceState(history.state, '', url)
  }, [])
  return <React.Suspense fallback={launch}>
    <App service={{ identity, deletionEntry, leaveDeletionEntry }} />
  </React.Suspense>
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <React.Suspense fallback={launch}>
      {pathname === '/mini/records' ? <MiniRecords /> : isNewUserInvitation ? <InviteEntry /> : isGiftInvitation ? <GiftGoalEntry /> : identityMode ? <ServiceEntry /> : isInteractionPreview && InteractionPreview ? <InteractionPreview /> : isRelay ? <RelayEntry /> : <App />}
    </React.Suspense>
  </React.StrictMode>,
)

// The app can render with its system font stack while the web fonts load.
const appFonts = document.querySelector<HTMLLinkElement>('#app-fonts')
if (appFonts) appFonts.rel = 'stylesheet'
