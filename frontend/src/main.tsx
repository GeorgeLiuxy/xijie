import './platform/abortSignal'
import React from 'react'
import ReactDOM from 'react-dom/client'
import './index.css'
import './mobile/legacy-theme.css'
import { isNativeRuntime } from './mobile/back'
import { startNativeLaunch } from './mobile/launch'

const native = isNativeRuntime()
if (native) document.documentElement.classList.add('native-app')
if (native && location.pathname === '/') startNativeLaunch()

const App = React.lazy(async () => {
  if (import.meta.env.VITE_XIJIE_AUTH_MODE === 'preview' && import.meta.env.VITE_XIJIE_SPLIT_MODELS === 'true') {
    const { detectModelPacks } = await import('./mobile/offlineModels')
    await detectModelPacks()
  }
  return import('./App')
})
const MiniRecords = React.lazy(() => import('./mini/MiniRecords'))
const GiftGoalEntry = React.lazy(() => import('./gifts/GiftGoals').then(module => ({ default: module.GiftGoalEntry })))
const InviteEntry = React.lazy(() => import('./gifts/InviteFriends').then(module => ({ default: module.InviteEntry })))
const RelayEntry = React.lazy(() => import('./relay/RelayStation').then(module => ({ default: module.RelayEntry })))
const identityMode = import.meta.env.VITE_XIJIE_AUTH_MODE === 'service'
const InteractionPreview = identityMode ? null : React.lazy(() => import('./design/InteractionPreview'))
const pathname = location.pathname.replace(/\/$/, '')
const isGiftInvitation = /\/gifts\/[^/]+$/.test(pathname)
const isNewUserInvitation = /\/invite\/[^/]+$/.test(pathname)
const isRelay = /\/relay(?:\/[^/]+)?$/.test(pathname)
const isInteractionPreview = pathname === '/design-interaction'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <React.Suspense fallback={<div className="app-launch" role="status" aria-label="正在打开西界"><span aria-hidden>ELYNEAR</span></div>}>
      {pathname === '/mini/records' ? <MiniRecords /> : isNewUserInvitation ? <InviteEntry /> : isGiftInvitation ? <GiftGoalEntry /> : identityMode ? <App /> : isInteractionPreview && InteractionPreview ? <InteractionPreview /> : isRelay ? <RelayEntry /> : <App />}
    </React.Suspense>
  </React.StrictMode>,
)

// The app can render with its system font stack while the web fonts load.
const appFonts = document.querySelector<HTMLLinkElement>('#app-fonts')
if (appFonts) appFonts.rel = 'stylesheet'
