import { useLayoutEffect, useRef } from 'react'
import { createPanoramaRenderer } from './panoramaGL'
import { clamp, daylightWeights, entryView, nearestYaw, projectPoint, radians, seasonWeights, type PanoramaKey, type ScreenPoint, type Season } from './panoramaMath'

export type PanoramaProps = {
  scene: PanoramaKey
  images: { day: string; sunset: string; night: string }
  hour: number
  season?: Season
  near: boolean
  calm: boolean
  paused: boolean
  zh: boolean
  hotspot: [number, number]
  onPoint: (point: ScreenPoint | null) => void
  onReady: (ready: boolean) => void
  onFailure?: () => void
  onTap: () => void
  onZoomOut: () => void
  onApproachEnd?: () => void
  resetKey: number
  controlsHidden?: boolean
}

export function Panorama(props: PanoramaProps) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const engine = useRef<ReturnType<typeof attach> | null>(null)
  useLayoutEffect(() => {
    const view = attach(canvas.current!, props)
    engine.current = view
    return () => { engine.current = null; view.dispose() }
  }, [])
  useLayoutEffect(() => { engine.current?.update(props) })
  return <canvas ref={canvas} className="world-panorama" tabIndex={props.paused ? -1 : 0}
    style={{ touchAction: 'none' }}
    aria-label={props.controlsHidden
      ? props.zh ? '轻触画面或按回车键，恢复漫游控件' : 'Tap the view or press Enter to show controls.'
      : props.zh ? '拖动环顾全景，双指缩放，也可使用方向键和加减键' : 'Drag to look around. Pinch to zoom or use the arrow and plus or minus keys.'} />
}

type Contact = { x: number; y: number; startX: number; startY: number; time: number }

function attach(canvas: HTMLCanvasElement, initial: PanoramaProps) {
  let props = initial
  const motion = matchMedia('(prefers-reduced-motion: reduce)')
  const still = () => props.calm || motion.matches
  const suspended = () => props.paused || document.hidden
  let renderer: ReturnType<typeof createPanoramaRenderer> | undefined
  let active = false, destroyed = false, loading = false, cancelLoad = () => {}
  let resident: (Pick<PanoramaProps, 'scene' | 'images'> & {
    available: boolean[]; hour: number; cancel: () => void; resume: () => void; failed?: boolean
  }) | undefined
  let crossing = false
  let width = 0, height = 0, frame = 0, timer = 0, last = 0, elapsed = 0, fade = 1
  let fullRatio = 1, dragRatio = 1, bufferRatio = 0, restoreAt = 0
  let interacting = false, fastFrame = false, dirty = true
  let season = seasonWeights(initial.season)
  let seasonChange: { from: number[]; to: number[]; start: number } | undefined
  const entry = () => entryView(props.scene, width || 1, height || 1, props.near, props.hotspot)
  let camera = entry(), goal = { ...camera }, vx = 0, vy = 0, moved = false
  let compassYaw = NaN
  let approaching = false
  let lastPoint: ScreenPoint | null = null
  const contacts = new Map<number, Contact>()
  let dragged = false, pinch = 0, pinchedOut = false

  function report(point: ScreenPoint | null, settled = false) {
    if (lastPoint === point || (!settled && point && lastPoint && Math.hypot(point.x - lastPoint.x, point.y - lastPoint.y) < .25)) return
    lastPoint = point
    props.onPoint(point)
  }
  function stop() {
    approaching = false
    cancelAnimationFrame(frame)
    clearTimeout(timer)
    frame = timer = last = 0
  }
  function resetGesture() {
    vx = vy = 0
    contacts.clear()
    if (canvas.parentElement) delete canvas.parentElement.dataset.dragging
    pinch = 0
    interacting = false
    restoreAt = 0
  }
  function finishTransition(redraw = true) {
    if (fade === 1) return
    fade = 1
    crossing = false
    renderer?.releaseSnapshot()
    dirty = true
    if (redraw) invalidate()
  }
  function invalidate() {
    if (destroyed || !active || !width || !height || suspended() || frame) return
    clearTimeout(timer)
    frame = requestAnimationFrame(tick)
  }
  function home(snap: boolean) {
    approaching = false
    resetGesture()
    moved = false
    goal = entry()
    goal.yaw = nearestYaw(camera.yaw, goal.yaw)
    if (snap) { camera = { ...goal }; dirty = true }
    invalidate()
  }
  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight
    if (!w || !h) { width = height = 0; stop(); report(null); return }
    const ratio = Math.min(2, devicePixelRatio || 1, 2200 / Math.max(w, h), Math.sqrt(2_000_000 / (w * h)))
    if (w === width && h === height && ratio === fullRatio) return
    finishTransition()
    width = w
    height = h
    fullRatio = ratio
    // Keep CSS geometry and hotspot coordinates fixed. Avoid reallocating low-DPR buffers.
    dragRatio = ratio >= 1.5 ? Math.min(1.25, Math.sqrt(800_000 / (w * h))) : ratio
    bufferRatio = 0
    if (!moved) home(true)
    invalidate()
  }
  function paint(fast = false) {
    const ratio = fast ? dragRatio : fullRatio
    if (bufferRatio !== ratio) {
      const w = Math.max(1, Math.round(width * ratio)), h = Math.max(1, Math.round(height * ratio))
      if (canvas.width !== w) canvas.width = w
      if (canvas.height !== h) canvas.height = h
      bufferRatio = ratio
    }
    renderer!.draw(camera, width / height, resident?.hour ?? props.hour, elapsed, fade, fast, crossing, season)
    fastFrame = fast
    dirty = false
  }
  function tick(now: number) {
    frame = 0
    if (!active || suspended() || destroyed) return
    const dt = last ? clamp((now - last) / 1000, 0, .12) : 1 / 60
    last = now
    const reduced = still()
    if (seasonChange) {
      const { from, to, start } = seasonChange
      const t = reduced ? 1 : clamp((now - start) / 480, 0, 1)
      const mix = t * t * (3 - 2 * t)
      season = t === 1 ? to : from.map((v, i) => v + mix * (to[i] - v))
      if (t === 1) seasonChange = undefined
      dirty = true
    }
    if (!reduced) elapsed += dt
    if (!contacts.size && !reduced) {
      goal.yaw += vx * dt
      goal.pitch = clamp(goal.pitch + vy * dt, -90, 90)
      vx *= Math.exp(-dt * 6)
      vy *= Math.exp(-dt * 6)
      if (Math.abs(vx) + Math.abs(vy) < .4) vx = vy = 0
    }
    const amount = reduced || contacts.size ? 1 : 1 - Math.exp(-dt * 9)
    let moving = false
    const changed = camera.yaw !== goal.yaw || camera.pitch !== goal.pitch || camera.fov !== goal.fov
    for (const key of ['yaw', 'pitch', 'fov'] as const) {
      camera[key] += (goal[key] - camera[key]) * amount
      if (Math.abs(goal[key] - camera[key]) < .002) camera[key] = goal[key]
      else moving = true
    }
    if (fade < 1) {
      dirty = true
      const next = reduced ? 1 : fade + dt / (crossing ? .925 : .6)
      if (next >= 1) finishTransition(false)
      else fade = next
    }
    // A short grace period spans gaps between touch/wheel events, including in reduced motion.
    if (interacting && changed) restoreAt = now + 160
    const animating = moving || (!contacts.size && !!(vx || vy))
    if (!animating && !contacts.size) interacting = false
    const fast = now < restoreAt || (crossing && fade < .85)
    // Schedule against the exposure we can actually show. An upload may be
    // outstanding when the user jumps to another time of day.
    if (resident && resident.hour !== props.hour && (resident.available.every(Boolean) ||
      daylightWeights(props.hour).every((weight, i) => !weight || resident!.available[i]))) resident.hour = props.hour
    // In the courtyard the shader only animates sunlight (1 - night weight).
    // The night sky is static. Camera input and clock changes still invalidate it.
    const animatedLight = !reduced && !resident?.scene.startsWith('w-') &&
      (resident?.scene !== 'courtyard' || daylightWeights(resident.hour)[2] < 1)
    if (animatedLight || dirty || changed || !bufferRatio || fast !== fastFrame) paint(fast)
    if (camera.yaw !== compassYaw) {
      compassYaw = camera.yaw
      canvas.parentElement?.style.setProperty('--yaw', -compassYaw + 'deg')
    }
    report(loading || fade < (crossing ? .85 : .6) || props.near || (contacts.size > 0 && dragged)
      ? null : projectPoint(camera, props.hotspot, width, height), changed && !animating)
    if (animating || fade < 1) invalidate()
    else if (seasonChange) timer = window.setTimeout(invalidate, 20)
    else if (animatedLight) timer = window.setTimeout(invalidate, 80)
    else if (now < restoreAt) timer = window.setTimeout(invalidate, Math.ceil(restoreAt - now))
    // Only a deliberate approach in the current room can open its object.
    // Read the latest callback after painting, including the reduced-motion snap.
    if (approaching && props.near && !loading && !contacts.size && !moved &&
      Math.abs(camera.yaw - goal.yaw) <= .5 && Math.abs(camera.pitch - goal.pitch) <= .5 && Math.abs(camera.fov - goal.fov) <= .5) {
      approaching = false
      props.onApproachEnd?.()
    }
  }
  function fail() {
    stop()
    resetGesture()
    active = loading = false
    cancelLoad()
    resident?.cancel()
    resident = undefined
    crossing = false
    fade = 1
    report(null)
    props.onReady(false)
    renderer?.dispose()
    renderer = undefined
    props.onFailure?.()
  }
  function load() {
    approaching = false
    cancelLoad()
    report(null)
    resetGesture()
    // Reversing while the other room is still downloading keeps the original
    // textures. A stale image load must not replace a room we already restored.
    if (active && resident && !resident.failed && resident.scene === props.scene && resident.images.day === props.images.day
      && resident.images.sunset === props.images.sunset && resident.images.night === props.images.night) {
      loading = false
      resident.resume()
      finishTransition()
      home(false)
      return
    }
    loading = true
    if (!active) props.onReady(false)
    try { renderer ??= createPanoramaRenderer(canvas) } catch { fail(); return }
    const pending = [props.images.day, props.images.sunset, props.images.night].map(() => new Image())
    const decoded = [false, false, false]
    const available = [false, false, false]
    const sources = pending.map<HTMLImageElement | undefined>(() => undefined)
    let cancelled = false, started = false, backgroundFrame = 0
    const timeout = window.setTimeout(reject, 15000)
    const cancel = () => {
      cancelled = true
      document.removeEventListener('visibilitychange', present)
      clearTimeout(timeout)
      if (backgroundFrame) cancelAnimationFrame(backgroundFrame)
      for (const image of pending) {
        image.onload = image.onerror = null
        image.removeAttribute('src')
      }
      pending.length = 0
      sources.length = 0
    }
    cancelLoad = cancel
    function reject() {
      if (cancelled) return
      cancel()
      // A delayed failure from the previous room cannot abort its replacement.
      if (loading && resident?.available === available) { resident.failed = true; return }
      fail()
    }
    function fillRemaining() {
      backgroundFrame = 0
      if (cancelled || loading || suspended()) return
      const index = decoded.findIndex((ready, i) => ready && !available[i])
      if (index < 0) return
      sources[index] = pending[index]
      try { renderer!.upload(props.scene, sources, false, index) } catch { reject(); return }
      available[index] = true
      if (props.hour !== resident?.hour) { dirty = true; invalidate() }
      if (available.every(Boolean)) cancel()
      else scheduleBackground()
    }
    function scheduleBackground() {
      if (!cancelled && !backgroundFrame && !loading && !suspended() && decoded.some((ready, i) => ready && !available[i])) {
        backgroundFrame = requestAnimationFrame(fillRemaining)
      }
    }
    function loaded(index: number) {
      if (cancelled) return
      decoded[index] = true
      if (decoded.every(Boolean)) clearTimeout(timeout)
      if (started) { scheduleBackground(); return }
      present()
    }
    function present() {
      if (cancelled || started) return
      // A decode may finish while the app is away. Avoid allocating GPU
      // textures until the foreground needs them, using the latest clock.
      if (document.hidden) {
        document.addEventListener('visibilitychange', present)
        return
      }
      document.removeEventListener('visibilitychange', present)
      // A 10:08 landing only samples the day sphere. At dawn or dusk wait for
      // every layer in the actual blend, then upload the rest one per frame.
      const weights = daylightWeights(props.hour)
      if (weights.some((weight, i) => weight && !decoded[i])) return
      started = true
      weights.forEach((weight, i) => {
        if (weight) { sources[i] = pending[i]; available[i] = true }
      })
      try {
        const transition = active && !!width && !!height && !suspended() && !still()
        const passage = transition && ((resident?.scene === 'tide' && props.scene === 'cabin')
          || (resident?.scene === 'cabin' && props.scene === 'tide'))
        if (transition) paint(passage)
        resident?.cancel()
        renderer!.upload(props.scene, sources, transition)
        resident = { scene: props.scene, images: props.images, available, hour: props.hour, cancel, resume: scheduleBackground }
        // Keep the original room usable during a download and an immediate Back.
        // Ownership passes to the resident until another room actually replaces it.
        cancelLoad = () => {}
        crossing = passage
        fade = transition ? 0 : 1
        active = true
        loading = false
        home(true)
        if (width && height && !suspended()) {
          stop()
          tick(performance.now())
        }
      } catch { reject(); return }
      if (available.every(Boolean)) cancel()
      else scheduleBackground()
      props.onReady(true)
    }
    const urls = [props.images.day, props.images.sunset, props.images.night]
    pending.forEach((image, i) => {
      image.decoding = 'async'
      image.crossOrigin = 'anonymous'
      image.referrerPolicy = 'no-referrer'
      image.fetchPriority = daylightWeights(props.hour)[i] ? 'high' : 'low'
      image.onload = () => {
        if (image.decode) void image.decode().then(() => loaded(i), reject)
        else loaded(i)
      }
      image.onerror = reject
      image.src = urls[i]
    })
  }

  function sync() {
    if (suspended() || still()) { resetGesture(); finishTransition() }
    if (suspended()) { stop(); dirty = true }
    else { resident?.resume(); invalidate() }
  }
  const distance = () => {
    const [a, b] = contacts.values()
    return Math.hypot(a.x - b.x, a.y - b.y)
  }
  function down(e: PointerEvent) {
    if (!active || loading || suspended() || e.button !== 0 || contacts.size >= 2) return
    approaching = false
    finishTransition()
    canvas.setPointerCapture(e.pointerId)
    contacts.set(e.pointerId, { x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, time: e.timeStamp })
    vx = vy = 0
    if (contacts.size === 1) {
      dragged = pinchedOut = false
      goal = { ...camera }
    } else {
      pinch = distance()
      dragged = true
    }
  }
  function move(e: PointerEvent) {
    const a = contacts.get(e.pointerId)
    if (!a || suspended() || !height) return
    const x = e.clientX, y = e.clientY, dt = Math.max(9, e.timeStamp - a.time)
    if (!dragged && Math.hypot(a.startX - x, a.startY - y) < 5) return
    if (canvas.parentElement && canvas.parentElement.dataset.dragging !== 'true') canvas.parentElement.dataset.dragging = 'true'
    interacting = dragged = moved = true
    const dx = x - a.x, dy = y - a.y
    Object.assign(a, { x, y, time: e.timeStamp })
    if (contacts.size === 2) {
      const next = distance()
      if (pinch > 1 && next > 1) {
        const zoom = 2 * Math.atan(Math.tan(goal.fov * radians / 2) * pinch / next) / radians
        goal.fov = clamp(zoom, 35, 118)
        if (zoom >= 118 && !pinchedOut) { pinchedOut = true; props.onZoomOut() }
      }
      pinch = next
      vx = vy = 0
    } else {
      const gain = goal.fov * 1.2 / height
      goal.yaw -= dx * gain
      goal.pitch = clamp(goal.pitch + dy * gain, -90, 90)
      vx = clamp(-dx * gain * 1000 / dt, -180, 180)
      vy = clamp(dy * gain * 1000 / dt, -150, 150)
    }
    invalidate()
  }
  function release(e: PointerEvent) {
    const a = contacts.get(e.pointerId)
    if (!a) return
    contacts.delete(e.pointerId)
    if (contacts.size) return
    if (canvas.parentElement) delete canvas.parentElement.dataset.dragging
    if (!dragged && e.type === 'pointerup') props.onTap()
    if (e.timeStamp - a.time > 70 || still() || e.type !== 'pointerup') vx = vy = 0
    if (dragged) invalidate()
  }
  function wheel(e: WheelEvent) {
    if (!active || loading || suspended()) return
    approaching = false
    finishTransition()
    e.preventDefault()
    const fov = clamp(goal.fov + clamp(e.deltaY * (e.deltaMode ? 1 : .055), -12, 12), 35, 118)
    if (goal.fov === fov) return
    interacting = moved = true
    goal.fov = fov
    invalidate()
  }
  function keydown(e: KeyboardEvent) {
    if (!active || loading || suspended() || e.altKey || e.ctrlKey || e.metaKey) return
    switch (e.key) {
      case 'ArrowRight': goal.yaw += 18; break
      case 'ArrowLeft': goal.yaw -= 18; break
      case 'ArrowUp': goal.pitch = Math.min(90, goal.pitch + 12); break
      case 'ArrowDown': goal.pitch = Math.max(-90, goal.pitch - 12); break
      case '+': case '=': goal.fov = Math.max(35, goal.fov - 8); break
      case '-': goal.fov = Math.min(118, goal.fov + 8); break
      case 'Home': e.preventDefault(); finishTransition(); home(false); return
      case ' ': case 'Enter': approaching = false; e.preventDefault(); if (!e.repeat) props.onTap(); return
      default: return
    }
    e.preventDefault()
    finishTransition()
    approaching = false
    moved = true
    vx = vy = 0
    invalidate()
  }
  // Some older WebViews ignore the signal option on addEventListener.
  const remove: (() => void)[] = []
  function listen<K extends keyof HTMLElementEventMap>(event: K, callback: (e: HTMLElementEventMap[K]) => void) {
    canvas.addEventListener(event, callback)
    remove.push(() => canvas.removeEventListener(event, callback))
  }
  listen('pointerdown', down)
  listen('pointermove', move)
  listen('pointerup', release)
  listen('pointercancel', release)
  listen('lostpointercapture', release)
  listen('wheel', wheel)
  listen('keydown', keydown)
  const lost = (event: Event) => { event.preventDefault(); cancelLoad(); fail() }
  canvas.addEventListener('webglcontextlost', lost)
  canvas.addEventListener('webglcontextrestored', load)
  document.addEventListener('visibilitychange', sync)
  if (motion.addEventListener) motion.addEventListener('change', sync)
  else motion.addListener(sync)
  const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(resize)
  if (observer) observer.observe(canvas)
  else window.addEventListener('resize', resize)
  resize()
  load()
  return {
    update(next: PanoramaProps) {
      const old = props
      props = next
      if (old.season !== next.season) {
        seasonChange = { from: season, to: seasonWeights(next.season), start: performance.now() }
        dirty = true
      }
      const retargeted = old.hotspot[0] !== next.hotspot[0] || old.hotspot[1] !== next.hotspot[1]
      if (retargeted) approaching = false
      if (old.scene !== next.scene || old.images.day !== next.images.day || old.images.sunset !== next.images.sunset || old.images.night !== next.images.night) load()
      else if (old.near !== next.near || old.resetKey !== next.resetKey || (retargeted && next.near)) {
        finishTransition()
        home(false)
        approaching = !old.near && next.near && old.resetKey === next.resetKey && !retargeted
          && active && !loading && !suspended() && width > 0 && height > 0
      }
      if (old.paused !== next.paused || old.calm !== next.calm) sync()
      if (old.hour !== next.hour) dirty = true
      if (dirty || retargeted) invalidate()
    },
    dispose() {
      destroyed = true
      resetGesture()
      cancelLoad()
      resident?.cancel()
      stop()
      remove.forEach(unsubscribe => unsubscribe())
      canvas.removeEventListener('webglcontextlost', lost)
      canvas.removeEventListener('webglcontextrestored', load)
      document.removeEventListener('visibilitychange', sync)
      if (motion.removeEventListener) motion.removeEventListener('change', sync)
      else motion.removeListener(sync)
      observer?.disconnect()
      window.removeEventListener('resize', resize)
      renderer?.dispose()
    },
  }
}
