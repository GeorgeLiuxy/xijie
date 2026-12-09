import { useContext, useLayoutEffect, useRef, useState } from 'react'
import { ArrowRight } from '@phosphor-icons/react'
import { AtlasCarousel, atlasPlanets } from '../atlas/AtlasCarousel'
import { transitionAtlasWorld } from '../atlas/worldTransition'
import '../atlas/atlas-theme.css'
import { isZh, useI18n, WORLD_IDS, type WorldId } from '../i18n'
import { useBrowserBackStep, useNativeBack } from '../mobile/back'
import type { Person } from '../model'
import { fxPrefs, haptic, I, NightCtx, useStatusTone } from '../ui'
import { WorldView, type WorldPlaceView } from './WorldView'
import type { WorldVisit } from './worldTheme'
import './guest-worlds.css'

const noResidents: Person[] = []

/** Guest visits use the public scenery only. No account, drafts or private services are loaded. */
export function GuestWorlds({ onBack, onSignIn }: { onBack: () => void; onSignIn: () => void }) {
  const { lang, t } = useI18n()
  const zh = isZh(lang)
  const night = useContext(NightCtx)
  const layer = useRef<HTMLDivElement>(null)
  const [world, setWorld] = useState<WorldId>('tide')
  const [visit, setVisit] = useState<{ session: WorldVisit; view: WorldPlaceView } | null>(null)
  const index = WORLD_IDS.indexOf(world)
  const inside = !!visit
  useStatusTone(night ? 'light' : 'dark', !inside)
  useBrowserBackStep(true)
  function toAtlas() { transitionAtlasWorld('out', () => setVisit(null)) }
  useNativeBack(() => { if (inside) toAtlas(); else onBack(); return true }, true, 5, layer)
  useLayoutEffect(() => {
    const target = inside ? '.visit-header button' : '.atlas-planet-target[tabindex="0"]'
    layer.current?.querySelector<HTMLElement>(target)?.focus({ preventScroll: true })
  }, [inside])
  function select(next: number) {
    const selected = WORLD_IDS[next]
    if (!selected || selected === world) return
    haptic(10)
    setWorld(selected)
  }
  function enter() {
    haptic(12)
    transitionAtlasWorld('in', () => setVisit({ session: {}, view: {} }))
  }

  return <div ref={layer} role="dialog" aria-modal="true" aria-label={t('atlas.title')}
    className="guest-worlds absolute inset-0 z-[100] overflow-hidden bg-canvas" lang={zh ? 'zh' : 'en'}>
    {visit ? <WorldView world={world} visit={visit.session} view={visit.view} calm={fxPrefs.calm}
      people={noResidents} guest onSeek={onSignIn} onOpen={onSignIn} onBack={toAtlas} onAtlas={toAtlas}
      onView={view => setVisit(current => current && { ...current, view })} />
      : <div className="atlas-root absolute inset-0 overflow-hidden" data-world={world} data-tone={night ? 'night' : 'day'}
          onKeyDown={event => {
            if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return
            if (event.key === 'Escape') { event.preventDefault(); onBack() }
            if (event.key === 'ArrowLeft') { event.preventDefault(); select(index - 1) }
            if (event.key === 'ArrowRight') { event.preventDefault(); select(index + 1) }
          }}>
          <div className="atlas-layout absolute inset-0 flex flex-col overflow-y-auto overflow-x-hidden scroll-quiet">
            <header className="guest-atlas-head">
              <button className="atlas-step" onClick={onBack} aria-label={t('common.back')}><I.Back /></button>
              <h1 className="font-serif">{t('atlas.title')}</h1>
              <button className="atlas-directory-trigger" onClick={onSignIn}>{zh ? '登录' : 'Sign in'}</button>
            </header>
            <AtlasCarousel images={night ? atlasPlanets.night : atlasPlanets.day} slots={WORLD_IDS}
              index={index} disabled={false} onSelect={select} onEnter={enter} residents={noResidents} onResident={onSignIn} />
            <div className="atlas-world-info">
              <p className="atlas-law">{t(`world.${world}.law`)}</p>
              <div className="atlas-world-actions">
                <button className="btn-dark" onClick={enter}>{t('atlas.enter')}<ArrowRight /></button>
              </div>
              <p className="guest-world-hint">{zh ? '左右滑动切换世界' : 'Swipe to switch worlds'}</p>
            </div>
          </div>
        </div>}
  </div>
}
