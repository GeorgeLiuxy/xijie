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

// The mark moves relative to its own box. The wake stays on the surface behind
// it, in surface coordinates. Both follow the same curve and easing, without
// reading layout or updating React on every frame.
export function plotFlight(surface: HTMLElement, mark: HTMLElement, target?: DOMRect) {
  const width = mark.offsetWidth
  const height = mark.offsetHeight
  if (!width || !height) return
  // A native launch can be offset from the safe viewport centre. Layout
  // coordinates stay stable even when the in-flight mark rotates or scales.
  const cx = target ? mark.offsetLeft + width / 2 : surface.clientWidth / 2
  const cy = target ? mark.offsetTop + height / 2 : surface.clientHeight / 2
  const startX = target ? 0 : -.29 * width
  const startY = target ? 0 : .52 * height
  const dx = target ? target.left + target.width / 2 - cx : 0
  const dy = target ? target.top + target.height / 2 - cy : 0
  const scale = target ? target.width / width : 1
  mark.style.setProperty('--land-x', dx + 'px')
  mark.style.setProperty('--land-y', dy + 'px')
  mark.style.setProperty('--land-scale', String(scale))
  if (!CSS.supports('offset-path', 'path("M0 0 L1 1")')) return

  const bend = Math.min(width * .57, Math.hypot(dx - startX, dy - startY) * .76)
  const travel = dy - startY
  function arc(x: number, y: number, wing: number) {
    return [
      'M', x + startX + wing * 5, y + startY,
      'C', x + startX + bend + wing * 16, y + startY + travel * .08,
      x + dx + bend * .62 + wing * 12, y + dy + travel * .02,
      x + dx + wing * 5, y + dy,
    ].join(' ')
  }
  mark.style.setProperty('--flight', 'path("' + arc(width / 2, height / 2, 0) + '")')
  const trails = surface.querySelector<SVGSVGElement>('.launch-trails')
  if (!trails) return
  trails.style.setProperty('--tail-origin', (cy + startY) + 'px')
  trails.style.setProperty('--rise', Math.max(1, -travel) + 'px')
  trails.querySelector('.launch-warm')?.setAttribute('d', arc(cx, cy, -1))
  trails.querySelector('.launch-cool')?.setAttribute('d', arc(cx, cy, 1))
}

export function finishNativeLaunch(frame: HTMLElement, calm: boolean) {
  const layer = document.querySelector<HTMLElement>('body > .native-launch')
  if (!layer) return
  const emblem = layer.querySelector<HTMLElement>('.launch-emblem')
  if (!emblem || calm || document.hidden || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    layer.remove()
    endTransition?.()
    return
  }
  const logo = frame.querySelector<HTMLElement>(':is(.auth-root, .session-recovery) .auth-butterfly')
  const destination = !logo ? 'home' : logo.closest('.session-recovery') ? 'recovery' : 'login'
  if (layer.dataset.into) {
    if (layer.dataset.into !== destination) endTransition?.()
    return
  }
  layer.setAttribute('aria-hidden', 'true')
  let resize: ResizeObserver | undefined
  if (logo) {
    // A live sign-in policy can replace the short local entry with a phone
    // form mid-flight. Retarget from the original, untransformed centre.
    const aim = () => {
      const to = logo.getBoundingClientRect()
      if (!to.width || !emblem.offsetWidth) return false
      plotFlight(layer, emblem, to)
      return true
    }
    if (!aim()) return layer.remove()
    if (typeof ResizeObserver !== 'undefined') {
      resize = new ResizeObserver(aim)
      resize.observe(logo.closest('.auth-identity') ?? logo, { box: 'border-box' })
      resize.observe(logo)
      const body = logo.closest('.auth-body')
      if (body) resize.observe(body)
    }
  }
  // Skip on the first interaction without swallowing it. The page is live
  // already. Don't remove the layer while the root is still empty.
  const skip = ['pointerdown', 'keydown', 'focusin', 'visibilitychange']
  let revealFrame = 0
  let fade: Animation | undefined
  const close = () => {
    if (revealFrame) window.cancelAnimationFrame(revealFrame)
    window.clearTimeout(timer)
    resize?.disconnect()
    for (const event of skip) document.removeEventListener(event, close, true)
    window.removeEventListener('resize', close)
    layer.remove()
    fade?.cancel()
    endTransition = undefined
  }
  endTransition = close
  for (const event of skip) document.addEventListener(event, close, true)
  window.addEventListener('resize', close)
  const timer = window.setTimeout(close, 650) // Fallback for interrupted animations.
  if (logo) {
    // Neither the glow nor a wing finishing should cut the flight short.
    emblem.onanimationend = event => {
      if (event.target === emblem && !event.pseudoElement) close()
    }
  } else {
    // WebView may stall during the first inbox layout. Advance just the
    // surface opacity, by at most a tenth per frame, without measuring layout.
    const duration = 200
    fade = layer.animate([{ opacity: 1 }, { opacity: 0 }], { duration, easing: 'ease-in-out', fill: 'both' })
    fade.pause()
    fade.currentTime = 0
    let previous: number | undefined
    let elapsed = 0
    const step = (now: number) => {
      elapsed += Math.min(duration / 10, now - (previous ?? now))
      previous = now
      if (elapsed >= duration) return close()
      fade!.currentTime = elapsed
      revealFrame = window.requestAnimationFrame(step)
    }
    revealFrame = window.requestAnimationFrame(step)
  }
  layer.dataset.into = destination
}
