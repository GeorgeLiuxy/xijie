export type PanoramaScene = 'courtyard' | 'tide' | 'isles' | 'cabin'
export type PanoramaKey = PanoramaScene | `w-${string}`
export type Season = 'original' | 'spring' | 'summer' | 'autumn' | 'winter'

// The original artwork has no seasonal light. A crossfade always starts at the
// colour currently on screen, even if another season is chosen halfway through.
export function seasonWeights(season: Season = 'original'): number[] {
  return ['spring', 'summer', 'autumn', 'winter'].map(key => key === season ? 1 : 0)
}
export type Camera = { yaw: number; pitch: number; fov: number }
export type ScreenPoint = { x: number; y: number }
export const radians = Math.PI / 180
export const clamp = (x: number, min: number, max: number) => Math.max(min, Math.min(max, x))
export const nearestYaw = (from: number, to: number) => to + 360 * Math.round((from - to) / 360)

export function entryView(scene: PanoramaKey, width: number, height: number, near: boolean, hotspot: [number, number]): Camera {
  const aspect = width / height
  const fov = clamp(116 / Math.sqrt(aspect), 67, 111)
  if (near) return { yaw: hotspot[0], pitch: hotspot[1], fov: fov * .67 }
  if (scene.startsWith('w-')) return { yaw: hotspot[0], pitch: hotspot[1], fov }
  if (scene === 'cabin') {
    // On short phones the journal is behind the caption and the three rows
    // of touch targets. Frame it higher instead of hiding or detaching its pin.
    const pitch = aspect > 1 && height < 555 ? -36
      : height < 700 ? -23 - (aspect < 1 ? clamp((700 - height) / 7, 0, 23) : 0)
      : aspect >= 1 ? -29 : -16
    return { yaw: -5, pitch, fov }
  }
  if (scene === 'tide') return { yaw: aspect < .8 ? -14 : -3, pitch: -4, fov }
  return { yaw: 0, pitch: scene === 'courtyard' ? -10 : -7, fov }
}

type Obstacle = { left: number; right: number; top: number }
export type HotspotLayout = {
  width: number; height: number; buttonWidth: number; buttonHeight: number
  headerBottom: number; obstacles: Obstacle[]
}

/** The small leading dot, rather than the label's centre, marks the projected object. */
export function placeHotspot(point: ScreenPoint, layout: HotspotLayout): ScreenPoint | null {
  const { width, height, buttonWidth: w, buttonHeight: h, headerBottom, obstacles } = layout
  if (w <= 0 || h <= 0 || width < w + 24 || point.x <= 0 || point.x >= width || point.y <= 0 || point.y >= height) return null
  const x = clamp(point.x - 18, 12, width - w - 12)
  const top = headerBottom + 8
  let bottom = height - 10
  for (const box of obstacles) {
    if (x + w + 8 > box.left && x < box.right + 8) bottom = Math.min(bottom, box.top - 9)
  }
  if (bottom - top < h) return null
  const y = clamp(point.y - h / 2, top, bottom - h)
  return Math.abs(y + h / 2 - point.y) < Math.max(100, height * .19) ? { x, y } : null
}

// Inverse of the shader's camera rotation. Yaw increases to the right, pitch upwards.
export function projectPoint(camera: Camera, [yaw, pitch]: [number, number], width: number, height: number): ScreenPoint | null {
  const a = (yaw - camera.yaw) * radians, b = pitch * radians, c = camera.pitch * radians
  const side = Math.sin(a) * Math.cos(b), forward = Math.cos(a) * Math.cos(b), up = Math.sin(b)
  const depth = forward * Math.cos(c) + up * Math.sin(c)
  if (depth <= 0 || width <= 0 || height <= 0) return null
  const scale = height / (2 * Math.tan(camera.fov * radians / 2) * depth)
  const x = width / 2 + side * scale, y = height / 2 - (up * Math.cos(c) - forward * Math.sin(c)) * scale
  return x >= 0 && x <= width && y >= 0 && y <= height ? { x, y } : null
}

const stops = [
  [0, 0, 0, 1], [4.7, 0, 0, 1], [6, .22, .78, 0], [8.3, 1, 0, 0],
  [15.5, 1, 0, 0], [18, 0, 1, 0], [18.5, 0, 1, 0], [20.5, 0, 0, 1], [24, 0, 0, 1],
]

export function daylightWeights(hour: number) {
  const t = Number.isFinite(hour) ? (hour % 24 + 24) % 24 : 12
  const i = stops.findIndex(([h], index) => index > 0 && h >= t)
  const a = stops[i - 1], b = stops[i], v = (t - a[0]) / (b[0] - a[0])
  const f = v * v * (3 - 2 * v)
  return [1, 2, 3].map(k => a[k] + (b[k] - a[k]) * f)
}
