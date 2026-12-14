import { useCallback, useEffect, useRef, useState } from 'react'
import type { PanoramaScene } from './panoramaMath'

type Soundscape = Exclude<PanoramaScene, 'courtyard'>
// The low swell and upper wash from the panorama preview: Hz, level, swell rate.
const bands = {
  tide:  [[190, .18, .095], [1050, .062, .121]],
  cabin: [[135, .16, .081], [430, .045, .116]],
  isles: [[310, .11, .043], [1480, .032, .068]],
} as const

function createSound(ctx: AudioContext) {
  const master = ctx.createGain()
  master.gain.value = 0
  master.connect(ctx.destination)
  const noise = ctx.createBuffer(2, Math.round(ctx.sampleRate * 8.7), ctx.sampleRate)
  for (let ch = 0; ch < noise.numberOfChannels; ch++) {
    const data = noise.getChannelData(ch)
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1
  }
  const layers = [1, .83].map(rate => {
    const source = ctx.createBufferSource()
    const filter = ctx.createBiquadFilter()
    const volume = ctx.createGain()
    const swell = ctx.createGain()
    source.buffer = noise
    source.loop = true
    source.playbackRate.value = rate
    filter.type = 'bandpass'
    filter.Q.value = .75
    volume.gain.value = 0
    source.connect(filter).connect(volume).connect(swell).connect(master)
    // Modulate gain only. These slow oscillators never feed the output directly.
    const waves = [.36, .19].map(depth => {
      const wave = ctx.createOscillator()
      const amount = ctx.createGain()
      wave.frequency.value = .05
      amount.gain.value = depth
      wave.connect(amount).connect(swell.gain)
      wave.start()
      return wave.frequency
    })
    source.start(0, rate === 1 ? 0 : 3)
    return { filter, volume, waves }
  })
  function tune(scene: Soundscape, hour: number, ducked: boolean) {
    const light = Number.isFinite(hour) ? .5 - .5 * Math.cos(hour * Math.PI / 12) : 1
    const smooth = (param: AudioParam, value: number) => param.setTargetAtTime(value, ctx.currentTime, .55)
    bands[scene].forEach(([hz, level, rate], i) => {
      const { filter, volume, waves } = layers[i]
      smooth(filter.frequency, hz * (.82 + .18 * light))
      smooth(volume.gain, level * (.75 + .25 * light))
      smooth(waves[0], rate)
      smooth(waves[1], rate * .397)
    })
    smooth(master.gain, ducked ? .23 : .68)
  }
  return { ctx, master, tune }
}

type Controller = { sync: () => void; toggle: () => void }
const off = { audioOn: false, audioFailed: false }

/** Sound belongs to this visit. Only a tap may allocate or unlock a new context. */
export function useWorldAmbience(scene: PanoramaScene, hour: number, suspended: boolean, ducked: boolean, hasSoundtrack = false) {
  const [state, setState] = useState(off)
  const controller = useRef<Controller | null>(null)
  const options = useRef({ scene, hour, suspended, ducked })
  options.current = { scene, hour, suspended, ducked }
  // Changing audio sources relinquishes the old playback request, unlike a
  // temporary pause for a sheet. Returning to ambience requires a fresh tap.
  const disabled = scene === 'courtyard' || hasSoundtrack

  useEffect(() => {
    setState(off)
    if (disabled) return
    let sound: ReturnType<typeof createSound> | undefined
    let leaving = false
    let fade: ReturnType<typeof setTimeout> | undefined
    let pending: 'resume' | 'suspend' | undefined
    let revision = 0
    const blocked = () => leaving || document.hidden || options.current.suspended
    const reflect = (audioOn: boolean, audioFailed = false) => setState(old =>
      old.audioOn === audioOn && old.audioFailed === audioFailed ? old : { audioOn, audioFailed })

    function release() {
      revision++
      clearTimeout(fade)
      fade = undefined
      pending = undefined
      if (!sound) return
      const { ctx, master } = sound
      sound = undefined
      ctx.onstatechange = null
      master.disconnect()
      if (ctx.state !== 'closed') void ctx.close().catch(() => {})
    }
    function fail() {
      release()
      reflect(false, true)
    }
    function sync() {
      if (!sound) return
      const { ctx, master, tune } = sound
      const { scene, hour, ducked } = options.current
      if (scene === 'courtyard' || ctx.state === 'closed') { release(); reflect(false); return }
      if (fade !== undefined) { if (blocked()) release(); return }
      const pause = blocked()
      if (pause) {
        // Silence immediately, even if a previous resume is still in flight.
        master.gain.cancelScheduledValues(ctx.currentTime)
        master.gain.setValueAtTime(0, ctx.currentTime)
        reflect(false)
        if (pending === 'suspend' || (!pending && ctx.state === 'suspended')) return
      } else {
        if (pending) return
        if (ctx.state === 'running') {
          tune(scene, hour, ducked)
          reflect(true)
          return
        }
      }
      const token = ++revision
      pending = pause ? 'suspend' : 'resume'
      const rejected = () => { if (token === revision) fail() }
      try {
        void ctx[pending]().then(() => {
          if (token !== revision) return
          pending = undefined
          // A sheet or visibility change can reverse the request before it settles.
          if (pause !== blocked() || (!pause && ctx.state === 'running')) sync()
          else if (!pause) reflect(false)
        }, rejected)
      } catch { rejected() }
    }
    function toggle() {
      if (blocked()) return
      if (sound && fade === undefined && (pending === 'resume' || sound.ctx.state === 'running')) {
        revision++
        pending = undefined
        sound.master.gain.setTargetAtTime(0, sound.ctx.currentTime, .04)
        fade = setTimeout(release, 240)
        reflect(false)
        return
      }
      clearTimeout(fade)
      fade = undefined
      if (!sound) {
        const AC = window.AudioContext || (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
        let ctx: AudioContext | undefined
        try {
          ctx = new AC()
          sound = createSound(ctx)
          ctx.onstatechange = () => {
            if (!ctx || sound?.ctx !== ctx) return
            if (ctx.state === 'closed') fail()
            else if (ctx.state === 'running') sync()
            else reflect(false)
          }
        } catch {
          if (ctx) void ctx.close().catch(() => {})
          fail()
          return
        }
      }
      reflect(false)
      sync()
    }
    const hide = () => { leaving = true; sync() }
    const show = () => { leaving = false; sync() }
    controller.current = { sync, toggle }
    document.addEventListener('visibilitychange', sync)
    window.addEventListener('pagehide', hide)
    window.addEventListener('pageshow', show)
    return () => {
      controller.current = null
      document.removeEventListener('visibilitychange', sync)
      window.removeEventListener('pagehide', hide)
      window.removeEventListener('pageshow', show)
      release()
    }
  }, [disabled])

  useEffect(() => { controller.current?.sync() }, [scene, hour, suspended, ducked])
  const toggleAudio = useCallback(() => controller.current?.toggle(), [])
  return { ...state, toggleAudio }
}
