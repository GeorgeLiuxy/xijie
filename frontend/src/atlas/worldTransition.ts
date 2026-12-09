import { flushSync } from 'react-dom'
import { fxPrefs } from '../ui'

let active: ViewTransition | undefined

/** Only the direct atlas ↔ world route shares a snapshot. Navigation never waits for media. */
export function transitionAtlasWorld(direction: 'in' | 'out', navigate: () => void) {
  if (fxPrefs.calm || typeof document === 'undefined' || !document.startViewTransition
    || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    navigate()
    return
  }

  const root = document.documentElement
  root.dataset.atlasTransition = direction
  let transition: ViewTransition
  try {
    transition = document.startViewTransition(() => { flushSync(navigate) })
  } catch {
    delete root.dataset.atlasTransition
    navigate()
    return
  }
  active = transition
  const cleanup = () => {
    if (active !== transition) return
    active = undefined
    delete root.dataset.atlasTransition
  }
  // A skipped capture still runs the update callback, even on a rapid native back.
  void transition.ready.catch(() => {})
  void transition.finished.then(cleanup, cleanup)
}
