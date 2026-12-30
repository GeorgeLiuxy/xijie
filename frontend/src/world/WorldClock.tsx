import { useEffect, useRef, useState } from 'react'
import type { WorldTime } from './worldTheme'
import type { Season } from './panoramaMath'
import './world-clock.css'

const morning = 10 + 8 / 60

function deviceHour() {
  const date = new Date()
  return date.getHours() + date.getMinutes() / 60
}

export function useWorldClock(visit: WorldTime, suspended: boolean, calm = false) {
  const [season, setSeason] = useState<Season>(visit.season ?? 'original')
  const [local, setLocal] = useState(!!visit.followDeviceTime)
  const [hour, setHour] = useState(() => local ? deviceHour() : visit.manualHour ?? morning)
  const [playing, setPlaying] = useState(false)
  const [target, setTarget] = useState<number | null>(null)
  const current = useRef(hour)

  function chooseSeason(value: Season) {
    visit.season = value
    setSeason(value)
  }

  function show(value: number) {
    current.current = value
    setHour(value)
  }
  function choose(value: number, ease = false) {
    visit.followDeviceTime = false
    visit.manualHour = value
    setLocal(false)
    setPlaying(false)
    setTarget(ease ? value : null)
    if (!ease) show(value)
  }
  function sync() {
    if (local) return choose(hour)
    visit.followDeviceTime = true
    visit.manualHour = undefined
    setPlaying(false)
    setLocal(true)
    setTarget(deviceHour())
  }
  function toggle() {
    choose(hour)
    setPlaying(!playing)
  }

  useEffect(() => {
    if (suspended || (!local && !playing)) return
    let timer = 0
    function resume() {
      clearInterval(timer)
      if (document.hidden) return
      if (local) {
        const update = () => setTarget(deviceHour())
        update()
        timer = window.setInterval(update, 1000)
      } else {
        let last = performance.now()
        timer = window.setInterval(() => {
          const now = performance.now()
          const value = (current.current + Math.min(now - last, 180) * .00106) % 24
          last = now
          visit.manualHour = value
          show(value)
        }, 50)
      }
    }
    resume()
    document.addEventListener('visibilitychange', resume)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [local, playing, suspended, visit])

  // Preset taps glide to the new light. Dragging the slider always takes effect immediately.
  useEffect(() => {
    if (suspended || target === null) return
    // Light follows the shorter arc across midnight. Avoid a full daylight
    // flash when jumping between the two adjacent ends of the time bar.
    const delta = current.current - target
    const distance = delta > 12 ? delta - 24 : delta < -12 ? delta + 24 : delta
    if (calm || Math.abs(distance) <= 1 / 60 ||
        window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      show(target)
      return
    }
    const began = performance.now()
    let frame = 0
    const step = (now: number) => {
      // Bound the transition. A long exponential tail used to keep the entire
      // visit and GPU busy well after the displayed minute stopped changing.
      const progress = Math.max(0, now - began) / 360
      if (progress >= 1) show(target)
      else {
        show((target + distance * Math.pow(1 - progress, 3) + 24) % 24)
        frame = requestAnimationFrame(step)
      }
    }
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [local, suspended, target, calm])
  return { hour, local, playing, choose, sync, toggle, season, chooseSeason }
}

const horizon = 'M2 17h20M5 21h14M6 17a6 6 0 0 1 12 0M3 10l1.5 1.5M21 10l-1.5 1.5M12 2v6'
const marks = [
  [0, '午夜', 'Midnight', <path d="M20 15A9 9 0 0 1 9 4a9 9 0 1 0 11 11Z"/>],
  [6, '清晨', 'Dawn', <path d={horizon + 'M9 5l3-3 3 3'}/>],
  [12, '正午', 'Noon', <><circle cx="12" cy="12" r="4.8"/><path d="M12 1v2m0 18v2M1 12h2m18 0h2M4 4l1.5 1.5M18.5 18.5L20 20M20 4l-1.5 1.5M5.5 18.5L4 20"/></>],
  [18, '黄昏', 'Dusk', <path d={horizon + 'M9 5l3 3 3-3'}/>],
  [23.99, '夜晚', 'Night', <path d="M8 5Q8 13 1 14Q8 14 8 22Q9 14 15 14Q8 13 8 5ZM17 2Q17 7 13 7Q17 7 17 12Q17 7 22 7Q17 7 17 2Z"/>],
] as const
const ticks = Array.from({ length: 49 }, (_, i) => <b key={i}/>)
const svg = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.65,
  strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true } as const

const seasons = [
  ['original', '原景', 'Original', 'M4 10a8 8 0 1 1 1.5 7M4 4v6h6'],
  ['spring', '春', 'Spring', 'M12 7c3-8 10-3 5 3 8-1 6 8-1 5 4 7-5 10-6 2-6 6-11-2-4-5-7-4 0-11 6-5ZM12 10a2 2 0 1 0 .1 4A2 2 0 0 0 12 10'],
  ['summer', '夏', 'Summer', 'M3 14h18M7 14a5 5 0 0 1 10 0M12 3v2M4 6l1.5 1.5M20 6l-1.5 1.5M5 18q2-1 4 0t4 0t4 0t4 0M9 21h6'],
  ['autumn', '秋', 'Autumn', 'M4 21l6-7M13 10l3-3M10 14l-6-2 3-2-2-4 5 1 2-5 2 4 6-3-1 6 3 2-5 2 2 4-5-1-1 4-3-6Z'],
  ['winter', '冬', 'Winter', 'M12 2v20M3.3 7l17.4 10M3.3 17 20.7 7M9 4l3 3 3-3M9 20l3-3 3 3M3 11l4-1-1-4M18 18l-1-4 4-1M3 13l4 1-1 4M18 6l-1 4 4 1'],
] as const

export function WorldClock({ clock, zh, expanded = true, onExpand }: {
  clock: ReturnType<typeof useWorldClock>
  zh: boolean
  expanded?: boolean
  onExpand?: (open: boolean) => void
}) {
  const { hour, local, playing, choose, sync, toggle, season, chooseSeason } = clock
  const [picking, setPicking] = useState(false)
  const selected = seasons.find(([key]) => key === season) ?? seasons[0]
  const name = selected[zh ? 1 : 2]
  const seasonLabel = picking ? (zh ? '返回调时' : 'Back to time')
    : (zh ? `选择季节，当前为${name}` : `Choose season, currently ${name}`)
  const seasonButton = useRef<HTMLButtonElement>(null)
  const disclosure = useRef<HTMLButtonElement>(null)
  const [notice, setNotice] = useState<boolean | null>(null)
  useEffect(() => {
    if (notice === null) return
    const timeout = window.setTimeout(() => setNotice(null), 2300)
    return () => clearTimeout(timeout)
  }, [notice])
  const minutes = Math.round(hour * 60)
  const text = String(Math.floor(minutes / 60) % 24).padStart(2,'0') + ':' + String(minutes % 60).padStart(2,'0')
  const displayedHour = minutes % 1440 / 60
  const phase = displayedHour < 5 ? 0 : displayedHour < 8 ? 1 : displayedHour < 16 ? 2 : displayedHour < 19.5 ? 3 : 4
  const period = (zh ? ['深夜','晨曦','白昼','黄昏','月夜'] : ['Late night','Dawn','Day','Dusk','Night'])[phase]
  const playLabel = playing ? (zh ? '暂停昼夜变化' : 'Pause time lapse') : (zh ? '播放昼夜变化' : 'Play time lapse')
  const nowLabel = zh ? '跟随设备时间' : 'Use device time'
  const changePanel = () => {
    setNotice(null)
    setPicking(false)
    onExpand?.(!expanded)
    requestAnimationFrame(() => disclosure.current?.focus({ preventScroll: true }))
  }
  if (!expanded && onExpand) return <section className="visit-clock visit-clock-folded" aria-label={zh ? '彼岸时间' : 'World time'}>
    <button type="button" ref={disclosure} className="visit-clock-info" aria-expanded="false"
      aria-label={zh ? `展开彼岸时间，当前 ${text} ${period}` : `Show world time, ${text} ${period}`} onClick={changePanel}>
      <svg {...svg}><circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/></svg>
      <time>{text}</time><span>{period}</span>
      <svg {...svg}><path d="m6 15 6-6 6 6"/></svg>
    </button>
  </section>
  return <><section className="visit-clock" aria-label={zh ? '彼岸时间' : 'World time'} data-season={season}
    onKeyDown={event => {
      if (picking && event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation()
        setPicking(false)
        seasonButton.current?.focus({ preventScroll: true })
      }
    }}>
    <div className="visit-clock-head">
      <button type="button" className="visit-clock-play" aria-pressed={playing} aria-label={playLabel} title={playLabel} onClick={toggle}>
        <svg {...svg}>{playing ? <path d="M8 5v14M16 5v14" strokeWidth="4"/> :
          <path d="M6 4q0-2 2-1l13 8q1.5 1 0 2L8 21q-2 1-2-1z" fill="currentColor" stroke="none"/>}</svg>
      </button>
      {onExpand ? <button type="button" ref={disclosure} className="visit-clock-info" aria-expanded="true"
        aria-label={zh ? `收起彼岸时间，当前 ${text} ${period}` : `Hide world time controls, ${text} ${period}`} onClick={changePanel}>
        <time>{text}</time><span>{period}</span>
        <svg {...svg}><path d="m6 9 6 6 6-6"/></svg>
      </button> : <div className="visit-clock-info"><time>{text}</time><span>{period}</span></div>}
      <button type="button" ref={seasonButton} className="visit-season-switch" aria-expanded={picking} aria-label={seasonLabel} title={seasonLabel}
        onClick={() => setPicking(value => !value)}>
        <svg {...svg}><path d={picking ? 'M10 6l-6 6 6 6M4 12h16'
          : season === 'original' ? 'M5 18C1 5 16 8 20 3c1 12-3 17-13 15M3 22l11-11' : selected[3]} /></svg>
        {picking ? (zh ? '调时' : 'Time') : season === 'original' ? (zh ? '四季' : 'Seasons') : name}
      </button>
      <button className="visit-now" aria-pressed={local} onClick={() => { setNotice(!local); sync() }} aria-label={nowLabel} title={nowLabel}>
        <svg {...svg}><circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/></svg>{zh ? '此刻' : 'Now'}
      </button>
    </div>
    {picking ? <div className="visit-seasons" role="group" aria-label={zh ? '四季' : 'Seasons'}>
      {seasons.map(([id, chinese, english, path]) => <button key={id} data-season={id} aria-pressed={season === id}
        onClick={() => chooseSeason(id)}>
        <svg {...svg}><path d={path} /></svg>{zh ? chinese : english}
      </button>)}
    </div> : <><div className="visit-track">
      <div className="visit-clock-ticks" aria-hidden="true">{ticks}</div>
      <span className="visit-clock-spectrum"/>
      <span className="visit-clock-thumb" style={{ left: hour * 100 / 24 + '%' }}/>
      <input type="range" min={0} max={1440} step={1} value={minutes}
        aria-label={zh ? '拖动改变时间' : 'Adjust world time'} aria-valuetext={text + ' ' + period}
        onChange={event => choose(event.currentTarget.valueAsNumber / 60)}/>
    </div>
    <div className="visit-times">
      {marks.map(([value, chinese, english, icon]) => <button key={value} onClick={() => choose(value, true)}
        aria-label={zh ? chinese : english}><svg {...svg}>{icon}</svg></button>)}
    </div></>}
  </section>
  {notice !== null && notice === local && <div className="visit-clock-notice" role="status">
    {local ? (zh ? '已跟随设备时间' : 'Using device time') : (zh ? '已切换为自由调时' : 'Using manual time')}
  </div>}</>
}
