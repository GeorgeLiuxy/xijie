import type { PanoramaScene } from './panoramaMath'
import type { WorldId } from '../i18n'

// Stable names for the packaged scenes. The cabin is a place inside the
// crossing, so finding it must never create a fourth relationship world.
export const sceneTitles = {
  courtyard: ['雨后的旧院', 'The courtyard after rain'],
  tide: ['幽水渡口', 'Stillwater crossing'],
  cabin: ['灯下 · 船舱', 'By the cabin lantern'],
  isles: ['虹桥云站', 'Cloudbridge station'],
} as const satisfies Record<PanoramaScene, readonly [string, string]>

export const worldPlaces = {
  courtyard: [sceneTitles.courtyard],
  tide: [sceneTitles.tide, sceneTitles.cabin],
  isles: [sceneTitles.isles],
} as const satisfies Record<WorldId, readonly (readonly [string, string])[]>
