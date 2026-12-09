import { useLayoutEffect, useRef, type RefObject } from 'react'
import { placeHotspot, type HotspotLayout, type ScreenPoint } from './panoramaMath'

// Keep camera motion off React's render path. Measure the actual app frame; the
// mobile browser's layout viewport can be larger during a native transition.
export function useWorldHotspot(root: RefObject<HTMLDivElement | null>, enabled: boolean) {
  const button = useRef<HTMLButtonElement>(null)
  const last = useRef<ScreenPoint | null>(null)
  const layout = useRef<HotspotLayout | null>(null)
  function position(point: ScreenPoint | null) {
    last.current = point
    const el = button.current
    if (!el) return
    const spot = enabled && point && layout.current ? placeHotspot(point, layout.current) : null
    if (el.dataset.visible !== String(!!spot)) {
      el.dataset.visible = String(!!spot)
      el.inert = !spot
    }
    if (spot) el.style.transform = 'translate3d(' + spot.x + 'px,' + spot.y + 'px,0)'
  }
  useLayoutEffect(() => {
    const frame = root.current, pin = button.current
    if (!frame || !pin || !enabled) { position(last.current); return }
    const header = frame.querySelector<HTMLElement>('.visit-header')
    const controls = frame.querySelectorAll<HTMLElement>('.visit-content.visit-arrival.is-current,.visit-shortcuts,.visit-center,.visit-clock')
    // The clock can be centred with a transform. Convert its actual bounds back
    // to the same CSS pixels as the camera, and keep layout reads off drag frames.
    function measure() {
      if (!frame || !pin) return
      const bounds = frame.getBoundingClientRect()
      const width = frame.clientWidth, height = frame.clientHeight
      const sx = width / (bounds.width || 1), sy = height / (bounds.height || 1)
      const headerBottom = header ? (header.getBoundingClientRect().bottom - bounds.top) * sy : 0
      const obstacles = []
      for (const item of controls) {
        const rect = item.getBoundingClientRect()
        if (!rect.width || !rect.height || (rect.bottom - bounds.top) * sy <= headerBottom) continue
        obstacles.push({ left: (rect.left - bounds.left) * sx, right: (rect.right - bounds.left) * sx, top: (rect.top - bounds.top) * sy })
      }
      layout.current = { width, height, headerBottom, buttonWidth: pin.offsetWidth, buttonHeight: pin.offsetHeight, obstacles }
      position(last.current)
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    for (const el of [frame, pin, header, ...controls]) if (el) observer?.observe(el)
    if (!observer) window.addEventListener('resize', measure)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', measure)
      layout.current = null
    }
  }, [enabled, root])
  return { button, position }
}
