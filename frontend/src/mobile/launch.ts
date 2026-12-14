import { isNight, STORE, type Theme } from '../appearance'
import './launch.css'

// The React tree can remount when a saved session is verified or the user
// changes accounts. Keep the single launch layer outside that tree.
export function startNativeLaunch() {
  const layer = document.querySelector<HTMLElement>('#root > .app-launch')
  const emblem = layer?.querySelector<HTMLElement>('.launch-emblem')
  if (!layer || !emblem) return

  let prefs: { theme?: Theme; calm?: boolean } | null = null
  try { prefs = JSON.parse(localStorage.getItem(STORE) ?? 'null') } catch { /* Storage is optional. */ }
  layer.classList.add('native-launch')
  layer.classList.toggle('night', isNight(prefs?.theme ?? 'auto'))
  layer.classList.toggle('calm', !!prefs?.calm)
  emblem.hidden = false
  layer.parentElement!.before(layer)
}

let endTransition: (() => void) | undefined

export function finishNativeLaunch(frame: HTMLElement, calm: boolean) {
  const layer = document.querySelector<HTMLElement>('body > .native-launch')
  if (!layer) return
  const emblem = layer.querySelector<HTMLElement>('.launch-emblem')
  if (!emblem || calm || document.hidden || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    layer.remove()
    endTransition?.()
    return
  }
  const logo = frame.querySelector<HTMLElement>('.auth-root .auth-butterfly')
  if (layer.dataset.into) {
    if ((layer.dataset.into === 'login') !== !!logo) endTransition?.()
    return
  }
  layer.setAttribute('aria-hidden', 'true')
  let resize: ResizeObserver | undefined
  if (logo) {
    // A live sign-in policy can replace the short local entry with a phone
    // form mid-flight. Retarget from the original, untransformed centre.
    const from = emblem.getBoundingClientRect()
    const aim = () => {
      const to = logo.getBoundingClientRect()
      if (!to.width || !from.width) return false
      emblem.style.setProperty('--land-x', `${to.left - from.left + (to.width - from.width) / 2}px`)
      emblem.style.setProperty('--land-y', `${to.top - from.top + (to.height - from.height) / 2}px`)
      emblem.style.setProperty('--land-scale', String(to.width / from.width))
      return true
    }
    if (!aim()) return layer.remove()
    if (typeof ResizeObserver !== 'undefined') {
      resize = new ResizeObserver(aim)
      resize.observe(logo.closest('.auth-identity') ?? logo, { box: 'border-box' })
    }
  }
  // Skip on the first interaction without swallowing it. The page is live
  // already. Don't remove the layer while the root is still empty.
  const skip = ['pointerdown', 'keydown', 'focusin', 'visibilitychange']
  const close = () => {
    window.clearTimeout(timer)
    resize?.disconnect()
    for (const event of skip) document.removeEventListener(event, close, true)
    window.removeEventListener('resize', close)
    layer.remove()
    endTransition = undefined
  }
  endTransition = close
  for (const event of skip) document.addEventListener(event, close, true)
  window.addEventListener('resize', close)
  const timer = window.setTimeout(close, 650) // Fallback for interrupted animations.
  // The local read can finish midway through a wingbeat. Pick up at that
  // angle instead of snapping both wings open at the start of the landing.
  for (const wing of emblem.querySelectorAll<HTMLElement>('.brand-wing')) {
    wing.style.setProperty('--takeoff', getComputedStyle(wing).transform)
  }
  // ::before's glow finishes earlier and also reports the emblem as its target.
  emblem.onanimationend = event => { if (event.target === emblem && !event.pseudoElement) close() }
  layer.dataset.into = logo ? 'login' : 'home'
}
