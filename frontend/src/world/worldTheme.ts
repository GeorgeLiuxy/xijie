import { useEffect, useState } from 'react'
import type { PanoramaScene } from './panoramaMath'

const sceneIds = ['courtyard', 'tide', 'isles', 'cabin'] as const
const phases = ['day', 'sunset', 'night'] as const
type Scene = {
  title: [string, string]
  hotspot: [number, number]
  images: Record<typeof phases[number], string>
}
export type WorldTheme = { revision: string; scenes: Record<PanoramaScene, Scene> }
// This cache belongs to a single route, including returns from a chat or a receipt.
export type WorldVisit = { theme?: WorldTheme; manualHour?: number }

// Only a build-time setting can opt an installed client into a remote publisher.
export function publishedRoot(origin: unknown, local: string) {
  if (typeof origin !== 'string' || !origin) return local
  try {
    const url = new URL(origin)
    if (url.protocol === 'https:' && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash) {
      return url.origin + '/world-themes/'
    }
  } catch { /* Use the packaged edition if the build setting is invalid. */ }
  return local
}

export function parseWorldTheme(raw: unknown, base: string): WorldTheme | null {
  const pack = raw as {schema: number} & WorldTheme
  if (pack?.schema !== 1 || typeof pack.revision !== 'string' || !/^(builtin|v\d{13}-[a-f0-9]{12})$/.test(pack.revision)) return null
  const scenes = {} as WorldTheme['scenes']
  for (const key of sceneIds) {
    const scene = pack.scenes?.[key]
    if (!Array.isArray(scene?.title) || scene.title.length !== 2 ||
      !scene.title.every(s => typeof s === 'string' && s.trim() && [...s].length <= 60 && !/[\p{Cc}\p{Cf}<>\u2028\u2029]/u.test(s))) return null
    if (!Array.isArray(scene.hotspot) || scene.hotspot.length !== 2 ||
      ![180,85].every((max,i) => Number.isFinite(scene.hotspot[i]) && Math.abs(scene.hotspot[i]) <= max)) return null
    const images = {} as Scene['images']
    for (const phase of phases) {
      const path = scene.images?.[phase]
      if (typeof path !== 'string' || !/^(builtin|v\d{13}-[a-f0-9]{12})\/[a-z-]+\.webp$/.test(path) ||
        !path.endsWith('/' + key + '-' + phase + '.webp')) return null
      images[phase] = base + path
    }
    scenes[key] = { title: scene.title, hotspot: scene.hotspot, images }
  }
  return { revision: pack.revision, scenes }
}

async function fetchTheme(name: 'current' | 'builtin', signal: AbortSignal, root: string) {
  const controller = new AbortController()
  const cancel = () => controller.abort()
  signal.addEventListener('abort', cancel)
  const timeout = setTimeout(cancel, 3200)
  try {
    const response = await fetch(root + name + '.json', {
      signal: controller.signal, credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
    })
    if (!response.ok || !response.headers.get('content-type')?.toLowerCase().startsWith('application/json')) return null
    const body = await response.text()
    return body.length > 65536 ? null : parseWorldTheme(JSON.parse(body), root)
  } catch {
    return null
  } finally {
    clearTimeout(timeout)
    signal.removeEventListener('abort', cancel)
  }
}

export function useWorldTheme(visit: WorldVisit) {
  const local = import.meta.env.BASE_URL + 'world-themes/'
  const published = publishedRoot(import.meta.env.VITE_XIJIE_THEME_ORIGIN, local)
  const [theme, setTheme] = useState(visit.theme)
  const [fallback, setFallback] = useState(false)
  useEffect(() => {
    if (visit.theme && !fallback) return
    const controller = new AbortController()
    const { signal } = controller
    void (async () => {
      const current = fallback ? null : await fetchTheme('current', signal, published)
      if (signal.aborted) return
      const chosen = current ?? await fetchTheme('builtin', signal, local)
      if (signal.aborted) return
      visit.theme = chosen ?? undefined
      setTheme(visit.theme)
    })()
    return () => controller.abort()
  }, [visit, fallback, local, published])
  return { theme, onFailure: () => { if (theme && (theme.revision !== 'builtin' || published !== local)) setFallback(true) } }
}
