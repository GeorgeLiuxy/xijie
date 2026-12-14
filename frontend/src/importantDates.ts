import type { Person } from './model'

export type DateOwner = { accountId?: string; previewSession?: string }
export type CustomDay = { id: string; person: string; label: string; monthDay: string }
export type DaySettings = { showToday: boolean; custom: CustomDay[]; hiddenOn?: string }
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
    const { custom, showToday, hiddenOn } = JSON.parse(raw)
    if (typeof showToday !== 'boolean' || !Array.isArray(custom) ||
      (hiddenOn !== undefined && (typeof hiddenOn !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(hiddenOn)))) return
    if (!custom.every((d: CustomDay) => d && typeof d.id === 'string' && uuid.test(d.id) &&
      typeof d.person === 'string' && uuid.test(d.person) && typeof d.monthDay === 'string' && validMonthDay(d.monthDay) &&
      typeof d.label === 'string' && d.label.trim() && d.label.length <= 32)) return
    if (new Set(custom.map(d => d.id)).size !== custom.length) return
    return { custom, showToday, hiddenOn }
  } catch { return }
}
