import * as THREE from "three"
import type { WorldId } from "../../i18n"
import { journeyPhase, journeySeconds } from "../../gifts/journeyStory"
import { createGiftEffects } from "./giftEffects"
import { giftLight } from "./giftLight"
import { journeySky } from "./journeySky"
import { floor, sceneLight, wingOpening, wingPosition } from "./journeyLight"
import { makeWings } from "./wings"

type Frame = { phase: number, progress: number }
const fade = (x: number) => THREE.MathUtils.smoothstep(x, 0, 1)
const limit = (x: number, max: number) => THREE.MathUtils.clamp(x, -max, max)

// The camera follows a short keepsake replay of a verified receipt. It has
// no delivery clock, account information, upload logic or status transitions.
export function createCinematic(
  canvas: HTMLCanvasElement,
  world: WorldId,
  art: string,
  night: boolean,
  calm: boolean,
  items: { giftId: string, quantity: number }[],
  onFrame: (frame: Frame) => void,
  onDone: (photo: () => string) => void,
  onError: () => void,
) {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: "low-power",
    alpha: false,
  })
  renderer.outputColorSpace = THREE.SRGBColorSpace
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(39, 1, 0.08, 80)
  const horizon = journeySky(world, art, night, schedule)
  const wings = makeWings(schedule)
  const light = sceneLight(world)
  const gifts = createGiftEffects(items)
  const sparks = giftLight(gifts, calm)
  const key = new THREE.DirectionalLight(0xffe2bd, 2.18)
  key.position.set(-3, 5, 4)
  const rim = new THREE.DirectionalLight(0xd0e7ff, 1.72)
  rim.position.set(2, 3, -3)
  const skyLight = new THREE.HemisphereLight(0xfff5e7, 0xbbc8ea, 1.72)
  const accent = new THREE.PointLight(0xffc686, 0.58, 3, 2)
  scene.add(
    horizon.sky,
    gifts,
    sparks.dust,
    wings.group,
    light.group,
    key,
    rim,
    skyLight,
    accent,
  )
  let orbitX = 0,
    orbitY = 0,
    distance = 5,
    pixel = 16
  let frame = 0,
    previous = 0,
    seconds = calm ? 1.35 : 0,
    tick = -1
  let active = false,
    holding = false,
    paused = false,
    disposed = false,
    finished = false,
    failed = false
  let boost = 0
  const at = new THREE.Vector3(),
    toward = new THREE.Vector3()
  const pose = (time: number) => {
    const passing = fade((time - 1.62) / 1.84)
    const returning = fade((time - 6.54) / 2.12)
    const far = passing - returning
    const settle = fade((time - 8.28) / 1.94)
    const opening = wingOpening(time, calm)
    const size = opening * (1.1 - 0.28 * passing - 0.36 * returning)
    const pos = wingPosition(time, at)
    const heading = wingPosition(time + 0.18, toward).sub(pos)
    const speed = heading.length()
    wings.group.position.copy(pos)
    wings.group.rotation.set(
      -0.23 + 0.18 * far + 0.086 * Math.sin(time * 4.4),
      0.09 + limit(-heading.x * 0.81, 0.32),
      wings.tilt +
        limit(-heading.x * 1.18, 0.58) +
        0.15 * Math.sin(time * 2.17) -
        settle * 0.27,
    )
    wings.group.visible = opening > 0
    wings.group.scale.setScalar(Math.max(0.001, size))
    wings.beat(
      time,
      calm ? 0 : (0.45 + Math.min(0.55, speed * 2.5)) * (1 - 0.85 * settle),
      calm ? 0 : 0.24 * (1 - fade((time - 1.16) / 0.78)),
      boost,
    )
    gifts.visible = far < 0.999
    const giftScale = 0.76 * (1 - passing) + returning
    gifts.scale.setScalar(Math.max(0.001, giftScale))
    gifts.position.set(0, floor, 0)
    gifts.rotation.y = -0.33 + 0.55 * returning + 0.12 * Math.sin(time * 0.9)
    accent.position.copy(pos)
    accent.position.z += 0.46
    accent.intensity = 0.53 + 0.42 * boost
    sparks.update(time, pos, pixel)
    light.update(time, boost, pixel, pos, size, giftScale, opening)
    horizon.uniforms.focus.value =
      1 - fade((time - 0.74) / 2.12) + returning * 0.17
    horizon.uniforms.enter.value = passing
    const yaw = orbitX + 0.084 * far
    const pitch = 0.201 + orbitY - 0.075 * far + 0.044 * settle
    const range = distance * (1 - 0.12 * returning - 0.072 * far)
    const cy = 0.13 + pos.y * 0.19 * far - 0.105 * returning
    const cx = pos.x * 0.21 * far
    camera.position.set(
      cx + range * Math.sin(yaw) * Math.cos(pitch),
      cy + range * Math.sin(pitch),
      range * Math.cos(yaw) * Math.cos(pitch),
    )
    camera.lookAt(cx, cy, 0)
    horizon.sky.position.copy(camera.position)
  }

  function schedule() {
    if (
      active &&
      !disposed &&
      !failed &&
      !finished &&
      !document.hidden &&
      !frame
    )
      frame = requestAnimationFrame(draw)
  }
  function stop() {
    if (frame) cancelAnimationFrame(frame)
    frame = previous = 0
  }
  function lost() {
    if (disposed || failed || finished) return
    failed = true
    stop()
    onError()
  }
  const visibility = () => {
    stop()
    holding = false
    schedule()
  }
  const resize = () => {
    if (disposed || failed) return
    const width = canvas.clientWidth,
      height = canvas.clientHeight
    if (!width || !height) return
    renderer.setPixelRatio(
      Math.min(window.devicePixelRatio || 1, 2, 1200 / Math.max(width, height)),
    )
    renderer.setSize(width, height, false)
    camera.aspect = width / height
    camera.updateProjectionMatrix()
    distance = 4.84 / Math.min(1, camera.aspect)
    pixel = Math.min(canvas.width, canvas.height) / 31
    schedule()
  }
  const observer = new ResizeObserver(resize)
  observer.observe(canvas)
  canvas.addEventListener("webglcontextlost", lost)
  document.addEventListener("visibilitychange", visibility)
  resize()

  function draw(now: number) {
    frame = 0
    if (!active || document.hidden || failed || disposed || finished) return
    const dt = previous
      ? THREE.MathUtils.clamp((now - previous) / 1000, 0, 0.23)
      : 0
    previous = now
    if (!paused && !calm) {
      seconds = Math.min(journeySeconds, seconds + dt)
      boost += ((holding ? 1 : 0) - boost) * (1 - Math.exp(-dt * 5))
    }
    try {
      pose(seconds)
      renderer.render(scene, camera)
    } catch {
      lost()
      return
    }
    const phase = journeyPhase(seconds)
    if (tick !== Math.floor(seconds * 10)) {
      tick = Math.floor(seconds * 10)
      canvas.dataset.phase = String(phase)
      onFrame({ phase, progress: seconds / journeySeconds })
    }
    if (seconds >= journeySeconds) {
      finished = true
      onDone(() => {
        if (disposed || failed || renderer.getContext().isContextLost())
          return ""
        try {
          const source = canvas.toDataURL("image/jpeg", 0.89)
          return source.startsWith("data:image/jpeg;base64,") ? source : ""
        } catch {
          return ""
        }
      })
    } else if (!paused && !calm) schedule()
    else previous = 0
  }
  return {
    setActive(value: boolean) {
      active = value
      if (active) schedule()
      else stop()
    },
    setHold(value: boolean) {
      holding = value
    },
    setPaused(value: boolean) {
      paused = value
      previous = 0
      if (!paused) schedule()
    },
    setOrbit(x: number, y: number) {
      orbitX = limit(x, 0.7)
      orbitY = THREE.MathUtils.clamp(y, -0.114, 0.32)
      schedule()
    },
    advance() {
      if (!calm || disposed || failed || finished || document.hidden || !active)
        return
      seconds = [world === "tide" ? 6.25 : 4.72, 9.78, journeySeconds][
        journeyPhase(seconds)
      ]
      schedule()
    },
    dispose() {
      if (disposed) return
      disposed = true
      stop()
      observer.disconnect()
      canvas.removeEventListener("webglcontextlost", lost)
      document.removeEventListener("visibilitychange", visibility)
      const geometries = new Set<THREE.BufferGeometry>(),
        materials = new Set<THREE.Material>(),
        textures = new Set<THREE.Texture>()
      scene.traverse((obj) => {
        if (
          obj instanceof THREE.Mesh ||
          obj instanceof THREE.Points ||
          obj instanceof THREE.Line
        ) {
          geometries.add(obj.geometry)
          const mats = Array.isArray(obj.material)
            ? obj.material
            : [obj.material]
          mats.forEach((m) => {
            materials.add(m)
            Object.values(m).forEach((value) => {
              if (value instanceof THREE.Texture) textures.add(value)
            })
          })
        }
      })
      textures.forEach((t) => t.dispose())
      materials.forEach((m) => m.dispose())
      geometries.forEach((g) => g.dispose())
      horizon.dispose()
      wings.dispose()
      renderer.dispose()
    },
  }
}
