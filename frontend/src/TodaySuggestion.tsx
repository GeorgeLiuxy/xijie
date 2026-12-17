import { useContext, useState } from 'react'
import { ArrowsClockwise } from '@phosphor-icons/react'
import type { Person } from './model'
import { isZh, useI18n } from './i18n'
import { I, NightCtx } from './ui'
import { worldPreview } from './worlds'
import { useLatestMemoryBookmark } from './MemoryBookmarks'
import type { CalendarState } from './useImportantDays'
import { preferredIdea, respondToIdea, type Idea } from './importantDates'

type Props = {
  recent: Person
  state: CalendarState
  onDays: () => void
  onBookmarks: (id: number) => void
  onLetter: (id: number) => void
  onWorld: (person: Person) => void
}

// Recommendations use explicit actions and directory metadata only. Never read
// chat text, fetch memory contents or guess a mood to populate the home page.
export function TodaySuggestion({ recent, state, onDays, onBookmarks, onLetter, onWorld }: Props) {
  const { lang, t } = useI18n()
  const zh = isZh(lang)
  const night = useContext(NightCtx)
  const latest = useLatestMemoryBookmark()
  const { settings, items, today, save } = state
  const [selection, select] = useState<{ id: Idea; date: string }>()
  const [hiddenOn, setHiddenOn] = useState<string>()
  if (hiddenOn === today || settings?.hiddenOn === today) return null
  const choices: { id: Idea; person: Person; icon: typeof I.Mail; label: string; title: string; run: () => void }[] = []
  if (settings?.showToday && items[0]?.remaining === 0) choices.push({
    id: 'day', person: items[0].person, icon: I.Calendar,
    label: zh ? '今天' : 'Today',
    title: zh ? '查看重要日子' : 'Important dates', run: onDays,
  })
  if (latest) choices.push({
    id: 'bookmark', person: latest.person, icon: I.Keep,
    label: zh ? '上次的书签' : 'Latest bookmark',
    title: zh ? '翻翻和' + latest.person.name + '的回忆' : latest.person.name + ' · Memories',
    run: () => onBookmarks(latest.person.id),
  })
  choices.push({
    id: 'visit', person: recent, icon: I.Atlas, label: t('world.' + recent.world),
    title: zh ? '去' + recent.name + '那里坐坐' : 'Visit ' + recent.name,
    run: () => onWorld(recent),
  }, {
    id: 'letter', person: recent, icon: I.Mail,
    label: zh ? '见字如面' : 'Letters', title: zh ? '给' + recent.name + '写封信' : 'Write to ' + recent.name,
    run: () => onLetter(recent.id),
  })
  const kind = selection?.date === today && choices.some(item => item.id === selection.id)
    ? selection.id : preferredIdea(choices.map(item => item.id), settings, today)
  const index = choices.findIndex(item => item.id === kind)
  const current = choices[index]
  return <aside className="today-suggestion" aria-label={zh ? '今天的提议' : 'Ideas for today'}>
    <button className="today-choice" onClick={() => {
      if (settings) save(respondToIdea(settings, current.id, 'open', today))
      select(undefined)
      current.run()
    }}>
      <img src={worldPreview(current.person.world, night)} loading="lazy" alt="" />
      <span aria-live="polite"><small><current.icon />{current.label}</small><strong>{current.title}</strong></span>
    </button>
    <button type="button" aria-label={zh ? '换个提议' : 'Another idea'}
      onClick={() => {
        select({ id: choices[(index + 1) % choices.length].id, date: today })
        if (settings) save(respondToIdea(settings, current.id, 'skip', today))
      }}><ArrowsClockwise aria-hidden /></button>
    <button type="button" aria-label={zh ? '今天收起提议' : 'Hide suggestions for today'}
      onClick={() => { if (!settings || !save(respondToIdea(settings, current.id, 'hide', today))) setHiddenOn(today) }}><I.X /></button>
  </aside>
}
