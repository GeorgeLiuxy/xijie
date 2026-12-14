import { useContext, useMemo, useRef, useState } from 'react'
import { ArrowRight, MagnifyingGlass } from '@phosphor-icons/react'
import { isZh, useI18n, WORLD_IDS, type WorldId } from './i18n'
import type { Person } from './model'
import { Lens } from './fx'
import { I, NightCtx, Sheet, haptic, useStatusTone } from './ui'
import { AtlasSearch } from './atlas/AtlasSearch'
import type { MemoryService } from './serviceMemories'
import { AtlasCarousel, atlasPlanets, type AtlasSlot } from './atlas/AtlasCarousel'
import { transitionAtlasWorld } from './atlas/worldTransition'
import { ScenicWorlds } from './world/ScenicWorlds'
import type { useWorldVisits } from './world/worldTheme'
import './atlas/atlas-theme.css'

export type Rect = { x: number; y: number; r: number }

export type AtlasView = { world?: AtlasSlot; searchOpen?: boolean; query?: string; list?: boolean }
export function Atlas({ people, view, onView, onWorld, onSeek, onOpen, onDiscoverSearch, onCloseSearch, memoryService, startVisit }: {
  startVisit: ReturnType<typeof useWorldVisits>
  people: Person[]; view: AtlasView; onView: (next: AtlasView) => void; memoryService?: MemoryService
  onWorld: (w: WorldId) => void; onSeek: (clue?: string) => void; onOpen: (id: number) => void
  onCloseSearch?: () => void
  onDiscoverSearch?: () => void
}) {
  const { t, lang } = useI18n()
  const zh = isZh(lang)
  const night = useContext(NightCtx)
  useStatusTone(night ? 'light' : 'dark')
  const images = night ? atlasPlanets.night : atlasPlanets.day
  const slots: AtlasSlot[] = [...WORLD_IDS, 'unknown']
  const [initialWorld] = useState(() => WORLD_IDS.find(world => people.some(person => person.world === world)) ?? WORLD_IDS[0])
  const found = slots.indexOf(view.world ?? initialWorld)
  const idx = found >= 0 ? found : 0
  const cur = slots[idx]
  const [showResidents, setShowResidents] = useState(false)
  const directoryOpen = Boolean(view.searchOpen || view.list)
  const searchMarkedNew = Boolean(onDiscoverSearch && !directoryOpen)
  const searchButton = useRef<HTMLButtonElement>(null)
  const residents = useMemo(() => people.filter(person => person.world === cur), [people, cur])
  const visibleResidents = residents.length > 3 ? 2 : residents.length
  const go = (index: number, closeDirectory = false) => {
    const next = Math.max(0, Math.min(slots.length - 1, index))
    if (next !== idx) haptic(10)
    if (next !== idx || closeDirectory) onView({ ...view, world: slots[next], ...(closeDirectory ? { searchOpen: false, list: false } : {}) })
    if (closeDirectory) requestAnimationFrame(() => searchButton.current?.focus({ preventScroll: true }))
  }
  const enter = () => {
    if (cur === 'unknown') { onSeek(); return }
    haptic(12)
    transitionAtlasWorld('in', () => onWorld(cur))
  }
  const closeDirectory = () => {
    if (onCloseSearch) { onCloseSearch(); return }
    onView({ ...view, searchOpen: false, list: false })
    requestAnimationFrame(() => searchButton.current?.focus({ preventScroll: true }))
  }
  return <div className="atlas-root absolute inset-0 overflow-hidden" lang={zh ? 'zh' : 'en'} data-world={cur} data-tone={night ? 'night' : 'day'}
    onKeyDown={event => {
      if (showResidents || directoryOpen || event.altKey || event.ctrlKey || event.metaKey) return
      if (event.key === 'ArrowRight') { event.preventDefault(); go(idx + 1) }
      if (event.key === 'ArrowLeft') { event.preventDefault(); go(idx - 1) }
    }}>
    <div className="atlas-layout absolute inset-0 flex flex-col overflow-y-auto overflow-x-hidden scroll-quiet" inert={directoryOpen || showResidents}>
      <header className="atlas-head relative z-20 shrink-0 pt-[calc(var(--app-status-height)+8px)] px-5 flex items-start justify-between">
        <div>
          <h1 className="font-serif text-[28px] leading-none tracking-[0.08em]">{t('atlas.title')}</h1>
          <p className="atlas-world-count">{zh ? `${WORLD_IDS.length} 个世界 · ${people.length} 位联系人` : `${WORLD_IDS.length} worlds · ${people.length} ${people.length === 1 ? 'contact' : 'contacts'}`}</p>
        </div>
        <ScenicWorlds startVisit={startVisit} />
        <button ref={searchButton} className="atlas-directory-trigger" aria-expanded={directoryOpen} aria-haspopup="dialog"
          data-search-new={searchMarkedNew || undefined}
          aria-label={searchMarkedNew ? (zh ? '全部世界，可搜索世界、人物和记忆' : 'All worlds, now with people and memory search') : undefined}
          onClick={() => {
            onDiscoverSearch?.()
            onView({ ...view, world: cur, searchOpen: true, list: false })
          }}><MagnifyingGlass aria-hidden />{zh ? '全部世界' : 'All worlds'}</button>
      </header>
      <AtlasCarousel images={images} slots={slots} index={idx} disabled={directoryOpen || showResidents}
        onSelect={go} onEnter={enter} residents={residents} onResident={onOpen} />
      <div className="atlas-world-info">
        <p className="atlas-law">{cur === 'unknown' ? t('atlas.unknown.desc') : t(`world.${cur}.law`)}</p>
        <div className="atlas-residents" data-count={residents.length} data-more={residents.length > visibleResidents || undefined}
          role="group" aria-label={t('atlas.residents')}>
          {residents.slice(0, visibleResidents).map(person => (
            <button key={person.id} className="atlas-resident-link" aria-label={person.name} onClick={() => onOpen(person.id)}>
              <Lens world={person.world} avatar={person.avatar} name={person.name} size={30} dark={night} />
              <span className="truncate">{person.name}</span>
            </button>
          ))}
          {residents.length > visibleResidents && (
            <button className="atlas-more" aria-haspopup="dialog" aria-label={`${t('atlas.residents')} · ${residents.length}`}
              onClick={() => setShowResidents(true)}>+{residents.length - visibleResidents}</button>
          )}
          {!residents.length && cur !== 'unknown' && <span>{t('atlas.none')}</span>}
        </div>
        <div className="atlas-world-actions">
          {cur !== 'unknown' && <button className="btn-dark" onClick={enter}>{t('atlas.enter')}<ArrowRight /></button>}
          <button className={cur === 'unknown' ? 'btn-dark' : 'atlas-seek'} onClick={() => onSeek()}>
            <I.Beacon />{t('atlas.seek')}
          </button>
        </div>
      </div>
    </div>
    {showResidents && <Sheet title={t('atlas.residents')} onClose={() => setShowResidents(false)}>
      {residents.map(person => (
        <button key={person.id} aria-label={person.name} className="flex w-full items-center gap-3 py-3 text-left" onClick={() => { setShowResidents(false); onOpen(person.id) }}>
          <Lens world={person.world} avatar={person.avatar} name={person.name} size={40} dark={night} />
          <span className="min-w-0 flex-1 wrap-anywhere">{person.name}</span><I.Chevron className="h-4 w-4" />
        </button>
      ))}
    </Sheet>}
    {directoryOpen && <AtlasSearch memoriesOnly={!!onCloseSearch} worldImages={images} people={people} memoryService={memoryService} currentWorld={cur} query={view.query ?? ''}
      onQuery={query => onView({ ...view, world: cur, query })} onClose={closeDirectory}
      onWorld={world => go(slots.indexOf(world), true)} onOpen={onOpen} onSeek={onSeek} />}
  </div>
}

export { WorldView, type WorldPlaceView } from './world/WorldView'
