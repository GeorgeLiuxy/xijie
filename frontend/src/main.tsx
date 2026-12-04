import './platform/abortSignal'
import React from 'react'
import ReactDOM from 'react-dom/client'
import './index.css'
import './mobile/legacy-theme.css'
import { isNativeRuntime } from './mobile/back'

if (isNativeRuntime()) document.documentElement.classList.add('native-app')

const App = React.lazy(() => import('./App'))
const MiniRecords = React.lazy(() => import('./mini/MiniRecords'))
const GiftGoalEntry = React.lazy(() => import('./gifts/GiftGoals').then(module => ({ default: module.GiftGoalEntry })))
const InviteEntry = React.lazy(() => import('./gifts/InviteFriends').then(module => ({ default: module.InviteEntry })))
const RelayEntry = React.lazy(() => import('./relay/RelayStation').then(module => ({ default: module.RelayEntry })))
const InteractionPreview = React.lazy(() => import('./design/InteractionPreview'))
const identityMode = import.meta.env.VITE_XIJIE_AUTH_MODE === 'service'
const pathname = location.pathname.replace(/\/$/, '')
const isGiftInvitation = /\/gifts\/[^/]+$/.test(pathname)
const isNewUserInvitation = /\/invite\/[^/]+$/.test(pathname)
const isRelay = /\/relay(?:\/[^/]+)?$/.test(pathname)
const isInteractionPreview = pathname === '/design-interaction'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <React.Suspense fallback={<div className="min-h-screen flex items-center justify-center text-ink-soft">正在打开西界…</div>}>
      {pathname === '/mini/records' ? <MiniRecords /> : isNewUserInvitation ? <InviteEntry /> : isGiftInvitation ? <GiftGoalEntry /> : identityMode ? <App /> : isInteractionPreview ? <InteractionPreview /> : isRelay ? <RelayEntry /> : <App />}
    </React.Suspense>
  </React.StrictMode>,
)

// The app can render with its system font stack while the web fonts load.
const appFonts = document.querySelector<HTMLLinkElement>('#app-fonts')
if (appFonts) appFonts.rel = 'stylesheet'
