import type { Person } from './model'

export type DateOwner = { accountId?: string; previewSession?: string }
export type CustomDay = { id: string; person: string; label: string; monthDay: string }
export type Idea = 'visit' | 'letter' | 'bookmark' | 'day'
type Scores = Record<Exclude<Idea, 'day'>, number>
type DailyIdeas = { date: string; types: Idea[] }
export type DaySettings = { showToday: boolean; custom: CustomDay[]; hiddenOn?: string; ideas?: Scores; dailyIdeas?: DailyIdeas }
const ideaTypes: Idea[] = ['day', 'bookmark', 'visit', 'letter']

// On-device preferences have no person, topic or event history. One affirmative
// choice outweighs a skip, and old habits fade as other options are opened.
export function respondToIdea(settings: DaySettings, id: Idea, action: 'open'|'skip'|'hide', today: string): DaySettings {
  if (action === 'hide') return { ...settings, hiddenOn: today }
  // One local day, in fixed type order. No timestamps, people or action log.
  const seen = settings.dailyIdeas?.date === today ? settings.dailyIdeas.types : []
  const dailyIdeas = { date: today, types: ideaTypes.filter(type => type === id || seen.includes(type)) }
  if (id === 'day') return { ...settings, dailyIdeas }
  const ideas = { visit: 0, letter: 0, bookmark: 0, ...settings.ideas }
  if (action === 'open') {
    for (const other of ['visit','letter','bookmark'] as const)
      if (other !== id) ideas[other] -= Math.sign(ideas[other])
  }
  ideas[id] = Math.min(4, Math.max(-3, ideas[id] + (action === 'open' ? 2 : -1)))
  return action === 'open' ? { ...settings, ideas, dailyIdeas } : { ...settings, ideas }
}

export function preferredIdea(options: Idea[], settings: DaySettings | undefined, today: string) {
  const seen = settings?.dailyIdeas?.date === today ? settings.dailyIdeas.types : []
  // Only affect the automatic pick. The manual carousel still has every
  // choice. Offset the +2 from opening so returning home offers a change.
  const score = (id: Idea) => {
    if (id === 'day') return seen.includes(id) ? -Infinity : 10
    const preference = settings?.ideas?.[id] ?? 0
    return seen.includes(id) ? preference - 3 : preference
  }
  return options.reduce((chosen, id) => score(id) > score(chosen) ? id : chosen)
}
export type Occasion = {
  person: Person; kind: 'birthday' | 'meeting' | 'custom'
  id: string; remaining: number; monthDay: string; years?: number; custom?: CustomDay
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
export const padDate = (v: number) => String(v).padStart(2, '0')
export const localDay = (time: Date) => time.getFullYear() + '-' + padDate(time.getMonth() + 1) + '-' + padDate(time.getDate())
export const personKey = (person: Person, owner: DateOwner) => owner.accountId ? person.serverId : !person.serverId ? person.localId : undefined

export function validMonthDay(value: string) {
  if (!/^\d{2}-\d{2}$/.test(value)) return false
  const [month, day] = value.split('-').map(Number)
  const date = new Date(Date.UTC(2000, month - 1, day))
  return date.getUTCMonth() + 1 === month && date.getUTCDate() === day
}

// Use local calendar components, then count whole calendar days independently of DST.
// Match the reminder service: a leap day next occurs on an actual February 29.
function nextDate(today: Date, monthDay: string, afterYear = 0) {
  if (!validMonthDay(monthDay)) return
  const [month, day] = monthDay.split('-').map(Number)
  const start = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())
  for (let year = Math.max(today.getFullYear(), afterYear + 1); year <= today.getFullYear() + 8; ++year) {
    const time = Date.UTC(year, month - 1, day)
    if (time >= start && new Date(time).getUTCMonth() + 1 === month) {
      return { remaining: (time - start) / 86400000, years: afterYear ? year - afterYear : undefined }
    }
  }
}

export function occasions(people: Person[], owner: DateOwner, items: CustomDay[], now: Date) {
  const result: Occasion[] = []
  const members = new Map<string, Person>()
  for (const person of people) {
    const key = personKey(person, owner)
    if (key) members.set(key, person)
    const birthday = person.birthday && nextDate(now, person.birthday)
    if (person.birthday && birthday) result.push({ person, kind: 'birthday', id: 'b' + person.id, monthDay: person.birthday, ...birthday })
    if (person.foundAt && Number.isFinite(person.foundAt)) {
      const first = new Date(person.foundAt)
      const monthDay = localDay(first).slice(5)
      const date = nextDate(now, monthDay, first.getFullYear())
      if (date) result.push({ person, kind: 'meeting', id: 'm' + person.id, monthDay, ...date })
    }
  }
  for (const custom of items) {
    const person = members.get(custom.person)
    const date = nextDate(now, custom.monthDay)
    if (person && date) result.push({ person, custom, kind: 'custom', id: 'c' + custom.id, monthDay: custom.monthDay, ...date })
  }
  return result.sort((a, b) => a.remaining - b.remaining)
}

export function dateStorageKey(owner: DateOwner) {
  const id = owner.accountId ?? owner.previewSession
  if (id && uuid.test(id)) return (owner.accountId ? 'xijie.days.v1.' : 'elysium.days.v1.') + id + '.settings'
}

export function parseDates(raw: string | null): DaySettings | undefined {
  if (raw === null) return { custom: [], showToday: false }
  try {
    const { custom, showToday, hiddenOn, ideas, dailyIdeas } = JSON.parse(raw)
    if (typeof showToday !== 'boolean' || !Array.isArray(custom) ||
      (hiddenOn !== undefined && (typeof hiddenOn !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(hiddenOn)))) return
    if (!custom.every((d: CustomDay) => d && typeof d.id === 'string' && uuid.test(d.id) &&
      typeof d.person === 'string' && uuid.test(d.person) && typeof d.monthDay === 'string' && validMonthDay(d.monthDay) &&
      typeof d.label === 'string' && d.label.trim() && d.label.length <= 32)) return
    if (new Set(custom.map(d => d.id)).size !== custom.length) return
    const settings: DaySettings = { custom, showToday, hiddenOn }
    if (ideas && [ideas.visit, ideas.letter, ideas.bookmark].every(n => Number.isInteger(n) && n >= -3 && n <= 4))
      settings.ideas = { visit: ideas.visit, letter: ideas.letter, bookmark: ideas.bookmark }
    if (dailyIdeas && typeof dailyIdeas.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dailyIdeas.date) &&
        Array.isArray(dailyIdeas.types) && dailyIdeas.types.length <= ideaTypes.length &&
        dailyIdeas.types.every((type: Idea) => ideaTypes.includes(type)))
      settings.dailyIdeas = { date: dailyIdeas.date, types: ideaTypes.filter(type => dailyIdeas.types.includes(type)) }
    return settings
  } catch { return }
}
