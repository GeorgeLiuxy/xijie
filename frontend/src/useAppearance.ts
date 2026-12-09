import { useSyncExternalStore } from 'react'
import { isNight, type Theme } from './model'

// App appearance and a visitor's chosen time inside a world are independent.
function subscribeTime(refresh: () => void) {
  let timer: number
  function update() {
    window.clearTimeout(timer)
    const now = new Date()
    const next = new Date(now)
    const hour = now.getHours()
    next.setHours(hour < 6 ? 6 : hour < 19 ? 19 : 30, 0, 0, 0)
    timer = window.setTimeout(update, next.getTime() - now.getTime() + 50)
    refresh()
  }
  update()
  document.addEventListener('visibilitychange', update)
  window.addEventListener('pageshow', update)
  return () => {
    window.clearTimeout(timer)
    document.removeEventListener('visibilitychange', update)
    window.removeEventListener('pageshow', update)
  }
}

function subscribeDevice(refresh: () => void) {
  const media = window.matchMedia?.('(prefers-color-scheme: dark)')
  media?.addEventListener('change', refresh)
  return () => media?.removeEventListener('change', refresh)
}

const fixed = () => () => {}

export function useAppearance(theme: Theme) {
  const subscribe = theme === 'auto' ? subscribeTime : theme === 'system' ? subscribeDevice : fixed
  return useSyncExternalStore(subscribe, () => isNight(theme))
}
