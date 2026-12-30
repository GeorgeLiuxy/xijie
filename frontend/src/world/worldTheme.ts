import { useEffect, useMemo, useState } from 'react'
import { reportIssue } from '../operations/activity'
import type { Season } from './panoramaMath'

const sceneIds = ['courtyard', 'tide', 'isles', 'cabin'] as const
const phases = ['day', 'sunset', 'night'] as const
type Scene = {
  title: [string, string]
  hotspot: [number, number]
  images: Record<typeof phases[number], string>
  music?: string | null
}
export type ScenicWorld = Scene & {
  id: `w-${string}`
  description: [string,string]
  music: string | null
}
export type WorldTheme = { revision: string; scenes: Record<typeof sceneIds[number], Scene>; worlds: ScenicWorld[] }
// This cache belongs to a single route, including returns from a chat or a receipt.
export type WorldTime = { manualHour?: number; followDeviceTime?: boolean; season?: Season }
export type WorldVisit = { theme?: WorldTheme; clock?: WorldTime; guide?: { seen: boolean; clockOpen?: boolean } }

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

function words(value: unknown, limit: number): value is [string,string] {
  return Array.isArray(value) && value.length === 2 && value.every(s =>
    typeof s === 'string' && s.trim() && s.length <= limit && !/[\p{Cc}\p{Cf}<>\u2028\u2029]/u.test(s))
}
function parseScene(scene: Scene, key: string, base: string): Scene | null {
  if (!words(scene?.title,60) || !Array.isArray(scene.hotspot) || scene.hotspot.length !== 2 ||
    ![180,85].every((max,i) => Number.isFinite(scene.hotspot[i]) && Math.abs(scene.hotspot[i]) <= max)) return null
  const images = {} as Scene['images']
  for (const phase of phases) {
    const path = scene.images?.[phase]
    if (typeof path !== 'string' || !/^(builtin|v\d{13}-[a-f0-9]{12})\/[a-z0-9-]+\.webp$/.test(path) ||
      !path.endsWith('/' + key + '-' + phase + '.webp') || (key.startsWith('w-') && path.startsWith('builtin/'))) return null
    images[phase] = base + path
  }
  const music = scene.music
  if (music != null && (typeof music !== 'string' || !/^v\d{13}-[a-f0-9]{12}\/[a-z0-9-]+\.mp3$/.test(music)
      || !music.endsWith('/' + key + '.mp3'))) return null
  return { title: scene.title, hotspot: scene.hotspot, images, music: music ? base + music : null }
}
export function parseWorldTheme(raw: unknown, base: string): WorldTheme | null {
  const pack = raw as {schema: number} & WorldTheme
  if (pack?.schema !== 1 || typeof pack.revision !== 'string' || !/^(builtin|v\d{13}-[a-f0-9]{12})$/.test(pack.revision)) return null
  const scenes = {} as WorldTheme['scenes']
  for (const key of sceneIds) {
    const scene = parseScene(pack.scenes?.[key], key, base)
    if (!scene) return null
    scenes[key] = scene
  }
  const worlds: ScenicWorld[] = []
  if (pack.worlds !== undefined) {
    if (!Array.isArray(pack.worlds) || pack.worlds.length > 12) return null
    for (const world of pack.worlds) {
      if (typeof world?.id !== 'string' || !/^w-[a-f0-9]{12}$/.test(world.id) ||
        worlds.some(x => x.id === world.id) || !words(world.description,240) || world.music === undefined) return null
      const scene = parseScene(world, world.id, base)
      if (!scene) return null
      worlds.push({...scene, id:world.id, description:world.description, music:scene.music ?? null})
    }
  }
  return { revision: pack.revision, scenes, worlds }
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

// Keep the clock for this login only. A new route still fetches the published
// theme, so remembering a time never freezes the current pack or its assets.
export function useWorldVisits(owner: string) {
  return useMemo(() => {
    const clocks = new Map<string, WorldTime>()
    const guide = { seen: false }
    return (world: string) => {
      const clock = clocks.get(world) ?? {}
      clocks.set(world, clock)
      return { clock, guide }
    }
  }, [owner])
}

export function useWorldTheme(visit: WorldVisit) {
  const local = import.meta.env.BASE_URL + 'world-themes/'
  const published = publishedRoot(import.meta.env.VITE_XIJIE_THEME_ORIGIN, local)
  const [theme, setTheme] = useState(visit.theme)
  const [fallback, setFallback] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  useEffect(() => {
    if (visit.theme && !fallback) return
    const controller = new AbortController()
    const { signal } = controller
    void (async () => {
      // The iOS HTTPS page cannot read bundle files via the public service.
      // Keep explicitly configured publisher updates ahead of local artwork.
      const builtin = typeof __ELYNEAR_BUNDLED_THEME__ !== 'undefined' &&
        typeof __ELYNEAR_BUNDLED_MEDIA__ === 'string'
        ? parseWorldTheme(__ELYNEAR_BUNDLED_THEME__, __ELYNEAR_BUNDLED_MEDIA__ + 'world-themes/') : null
      const current = fallback || (builtin && published === local) ? null : await fetchTheme('current', signal, published)
      if (signal.aborted) return
      const chosen = current ?? builtin ?? await fetchTheme('builtin', signal, local)
      if (signal.aborted) return
      // A packaged edition may ship just builtin.json with no published revision.
      if (!chosen || (published !== local && !fallback && !current)) reportIssue('theme_fetch')
      visit.theme = chosen ?? undefined
      setUnavailable(!chosen)
      setTheme(visit.theme)
    })()
    return () => controller.abort()
  }, [visit, fallback, local, published])
  return { theme, unavailable, onFailure: () => {
    reportIssue('panorama_load')
    if (!fallback && theme && (theme.revision !== 'builtin' || published !== local)) setFallback(true)
    else setUnavailable(true)
  } }
}
