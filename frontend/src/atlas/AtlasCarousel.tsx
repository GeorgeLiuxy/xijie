import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { isZh, useI18n, type WorldId } from '../i18n'
import { I, fxPrefs } from '../ui'
import { Lens } from '../fx'
import type { Person } from '../model'
import { WORLDS } from '../worlds'
import dayStrip from './worlds.webp'
import nightStrip from './worlds-night.webp'
import unknownNebula from '../study/assets/isles/nebula.webp'
import { useAtlasDrag } from './useAtlasDrag'
import './atlas-carousel.css'

export type AtlasSlot = WorldId | 'unknown'
// The three equal square frames share a single network request and decode.
const frames = (strip: string) => ({ courtyard: strip, tide: strip, isles: strip, unknown: unknownNebula })
export const atlasPlanets = { day: frames(dayStrip), night: frames(nightStrip) }
const STEP = 174
const settle = 'transform .26s cubic-bezier(.2,.8,.2,1), opacity .18s ease-out'
const TICK = 44
const neighbours = (index: number, count: number, radius: number) => Array.from(
  { length: Math.min(count - 1, index + radius) - Math.max(0, index - radius) + 1 },
  (_, offset) => Math.max(0, index - radius) + offset,
)

function pose(offset: number) {
  const distance = Math.min(Math.abs(offset), 1.6)
  return {
    transform: `translate(-50%, -50%) translateX(${offset * STEP}px) translateZ(${-distance * 76}px) scale(${1 - distance * .58})`,
    opacity: Math.max(0, Math.min(1 - distance * .4, (2 - Math.abs(offset)) * .6)),
    zIndex: 10 - Math.round(Math.abs(offset) * 3),
  }
}

export function AtlasCarousel({ slots, images, index, disabled, onSelect, onEnter, residents, onResident }: {
  images: Record<AtlasSlot, string>
  slots: AtlasSlot[]; index: number; disabled: boolean
  onSelect: (index: number) => void; onEnter: () => void
  residents: Person[]; onResident: (id: number) => void
}) {
  const { t, lang } = useI18n()
  const stage = useRef<HTMLDivElement>(null)
  const surface = useRef<HTMLDivElement>(null)
  const needle = useRef<HTMLSpanElement>(null)
  const planets = useRef(new Map<number, HTMLDivElement>())
  const [fit, setFit] = useState(1)
  const [surfaceScale, setSurfaceScale] = useState(1)
  const paint = useCallback((position: number, dragging: boolean) => {
    surface.current?.setAttribute('data-dragging', String(dragging))
    if (needle.current) needle.current.style.transform = `translateX(${position * TICK}px)`
    for (const [i, element] of planets.current) {
      const next = pose(i - position)
      element.style.transition = dragging || fxPrefs.calm ? 'none' : settle
      element.style.transform = next.transform
      element.style.opacity = String(next.opacity)
      element.style.zIndex = String(next.zIndex)
    }
  }, [])
  const drag = useAtlasDrag({ index, count: slots.length, step: STEP, onSelect, paint, disabled,
    onSpread: slots[index] === 'unknown' ? undefined : onEnter,
    readPosition: () => {
      const element = planets.current.get(index)
      if (!element) return index
      const transform = getComputedStyle(element).transform
      if (transform === 'none') return index
      return index - (new DOMMatrixReadOnly(transform).m41 + element.offsetWidth / 2) / STEP
    },
  })
  useLayoutEffect(() => {
    const element = stage.current
    if (!element) return
    const measure = () => {
      setFit(Math.max(.48, Math.min(1.24, element.clientWidth / 364, (element.clientHeight - 16) / 214)))
      setSurfaceScale(element.getBoundingClientRect().width / Math.max(1, element.clientWidth))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const titleFor = (slot: AtlasSlot) => slot === 'unknown' ? t('atlas.unknown.title') : t(`world.${slot}`)
  const selected = slots[index]
  return <div ref={surface} className="atlas-carousel" inert={disabled} onPointerDownCapture={drag.onPointerDownCapture} onClickCapture={drag.onClickCapture}>
    <div ref={stage} className="atlas-stage" role="group" aria-label={t('atlas.swipe')} {...drag.bind(1 / (fit * surfaceScale), true)}>
      <div className="atlas-sky" aria-hidden="true">
        <span /><span /><span /><span /><span /><span />
      </div>
      <div className="atlas-orbits" style={{ transform: `scale(${fit})` }}>
        {neighbours(index, slots.length, 2).map(i => {
          const slot = slots[i]
          const title = titleFor(slot)
          return <div key={slot} ref={element => {
            if (element) planets.current.set(i, element); else planets.current.delete(i)
          }} className="atlas-planet" style={{ ...pose(i - index), transition: fxPrefs.calm ? 'none' : settle }}>
            <div data-atlas-globe={i === index && slot !== 'unknown' ? slot : undefined} className="atlas-globe">
              <img src={images[slot]} alt="" data-orb={slot} draggable={false} fetchPriority={i === index ? 'high' : 'auto'} />
              {slot === 'unknown' && <I.Beacon weight="duotone" />}
            </div>
            <button className="atlas-planet-target" disabled={Math.abs(i - index) > 1} tabIndex={i === index ? 0 : -1}
              aria-label={`${i === index ? (isZh(lang) ? '进入' : 'Enter ') : (isZh(lang) ? '切换到' : 'Switch to ')}${title}`}
              onClick={() => i === index ? onEnter() : onSelect(i)} />
            {i === index && slot !== 'unknown' && residents.slice(0, 3).map((person, j) => {
              // The markers follow their planet while its artwork scales. The hit
              // area stays finger-sized and never covers the central entry point.
              const middle = residents.length >= 3 && j === 1
              const side = middle ? 0 : j === 0 ? -1 : 1
              return <button key={person.id} className="atlas-planet-resident"
                style={{ left: 102 + side * Math.max(82, 49 / fit), top: middle ? 204 - 22 / fit : j === 0 ? 144 : 125,
                  transform: `translate(-50%, -50%) scale(${1 / fit})` }}
                aria-label={person.name} title={person.name} onClick={() => onResident(person.id)}>
                <Lens world={person.world} avatar={person.avatar} name={person.name} size={fit < .8 ? 31 : 37} />
              </button>
            })}
          </div>
        })}
      </div>
    </div>
    <div className="atlas-pages" {...drag.bind(STEP / (TICK * surfaceScale))}>
      {slots.map((slot, i) => <button key={slot} aria-label={titleFor(slot)} aria-current={i === index ? 'true' : undefined}
        onClick={() => onSelect(i)}><span aria-hidden="true" /></button>)}
      <span ref={needle} className="atlas-needle" aria-hidden="true" style={{ transform: `translateX(${index * TICK}px)` }} />
      <small aria-hidden="true">{selected === 'unknown' ? 'ELY·??' : WORLDS[selected].code}</small>
    </div>
    <div className="atlas-caption">
      <AtlasStep disabled={index === 0} onStep={() => onSelect(index - 1)} label={isZh(lang) ? '上一个世界' : 'Previous world'}><I.Back /></AtlasStep>
      <h2 aria-live="polite" className="font-serif">{titleFor(selected)}</h2>
      <AtlasStep disabled={index === slots.length - 1} onStep={() => onSelect(index + 1)} label={isZh(lang) ? '下一个世界' : 'Next world'}><I.Chevron /></AtlasStep>
    </div>
  </div>
}

function AtlasStep({ disabled, onStep, label, children }: { disabled: boolean; onStep: () => void; label: string; children: ReactNode }) {
  const touch = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null)
  const consumedUntil = useRef(0)
  return <button className="atlas-step" disabled={disabled} aria-label={label}
    onPointerDown={event => {
      if (!event.isPrimary || disabled) return
      consumedUntil.current = 0
      touch.current = null
      if (event.pointerType !== 'touch') return
      touch.current = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false }
    }}
    onPointerMove={event => {
      const start = touch.current
      if (start?.id === event.pointerId && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) start.moved = true
    }}
    onPointerCancel={() => { touch.current = null }}
    onPointerUp={event => {
      const start = touch.current
      touch.current = null
      if (!start || start.id !== event.pointerId || disabled) return
      // This WebView can omit click on the first tap following a swipe. Act on
      // a clean touch release and consume its later compatibility click once.
      consumedUntil.current = performance.now() + 500
      const bounds = event.currentTarget.getBoundingClientRect()
      if (!start.moved && Math.hypot(event.clientX - start.x, event.clientY - start.y) <= 8
        && event.clientX >= bounds.left && event.clientX <= bounds.right && event.clientY >= bounds.top && event.clientY <= bounds.bottom) onStep()
    }}
    onClick={event => { if (!disabled && (event.detail === 0 || performance.now() > consumedUntil.current)) onStep() }}>
    {children}
  </button>
}
