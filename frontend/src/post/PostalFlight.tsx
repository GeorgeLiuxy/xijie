import { useEffect, useRef, useState } from "react"
import type { WorldId } from "../i18n"
import { worldPreview } from "../worlds"
import { beats, journeyStory } from "../gifts/journeyStory"
import type { createCinematic } from "./cinematic/engine"
import "./cinematic/cinematic.css"

type Engine = ReturnType<typeof createCinematic>
export function PostalFlight({
  zh,
  active,
  world,
  calm,
  night,
  onLand,
  items,
  captureMode,
  name,
  illustrations = false,
}: {
  zh: boolean
  active: boolean
  world: WorldId
  calm: boolean
  night: boolean
  name: string
  illustrations?: boolean
  items: { giftId: string, quantity: number }[]
  captureMode: "new" | "replace" | "none"
  onLand: (photo?: string, captureFailed?: boolean) => void
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const engine = useRef<Engine | null>(null)
  const finish = useRef(onLand),
    underway = useRef(active),
    ended = useRef(false)
  finish.current = onLand
  underway.current = active
  const [phase, setPhase] = useState(0),
    [progress, setProgress] = useState(0)
  const [ready, setReady] = useState(false),
    [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0),
    [paused, setPaused] = useState(false),
    [holding, setHolding] = useState(false)
  const [save, setSave] = useState(captureMode === "new")
  const capture = useRef(false)
  capture.current = captureMode !== "none" && save
  const drag = useRef<{
    x: number
    y: number
    offsetX: number
    offsetY: number
  } | null>(null)
  const orbit = useRef({ x: 0, y: 0 })
  const manifest = JSON.stringify(items)
  const { title, detail } = journeyStory(
    world,
    phase,
    zh,
    items[0]?.giftId,
    night,
  )
  function complete(makePhoto?: () => string) {
    if (ended.current || !underway.current) return
    ended.current = true
    engine.current?.setActive(false)
    const requested = capture.current && !!makePhoto
    const photo = requested ? makePhoto() : undefined
    finish.current(photo || undefined, requested && !photo)
  }
  useEffect(() => {
    let live = true
    let own: Engine | null = null
    setReady(false)
    setFailed(false)
    setPaused(false)
    setHolding(false)
    setPhase(0)
    setProgress(0)
    orbit.current = { x: 0, y: 0 }
    drag.current = null
    import("./cinematic/engine")
      .then(({ createCinematic }) => {
        if (!live || !canvas.current) return
        own = createCinematic(
          canvas.current,
          world,
          worldPreview(world, night),
          night,
          calm,
          JSON.parse(manifest),
          (f) => {
            if (live) {
              setPhase(f.phase)
              setProgress(f.progress)
            }
          },
          (makePhoto) => {
            if (live) complete(makePhoto)
          },
          () => {
            if (live) setFailed(true)
          },
        )
        engine.current = own
        own.setActive(underway.current)
        setReady(true)
      })
      .catch(() => {
        if (live) setFailed(true)
      })
    return () => {
      live = false
      own?.dispose()
      engine.current = null
    }
  }, [world, night, calm, attempt, manifest])
  useEffect(() => {
    engine.current?.setActive(active)
    if (!active) {
      release()
      drag.current = null
    }
  }, [active])
  useEffect(() => {
    engine.current?.setPaused(paused)
  }, [paused])
  function release() {
    engine.current?.setHold(false)
    setHolding(false)
  }
  function hold() {
    if (active && !paused) {
      engine.current?.setHold(true)
      setHolding(true)
    }
  }
  useEffect(() => {
    document.addEventListener("visibilitychange", release)
    return () => document.removeEventListener("visibilitychange", release)
  }, [])
  return (
    <div className="pp-flight cinema" inert={!active} aria-hidden={!active}>
      <div className="cinema-view">
        <canvas
          key={attempt}
          ref={canvas}
          className="cinema-canvas"
          aria-label={
            zh ? "可环视的三维旅途回放" : "Interactive 3D journey replay"
          }
          onPointerDown={(e) => {
            if (!ready || failed) return
            e.currentTarget.setPointerCapture(e.pointerId)
            drag.current = {
              x: e.clientX,
              y: e.clientY,
              offsetX: orbit.current.x,
              offsetY: orbit.current.y,
            }
          }}
          onPointerMove={(e) => {
            const d = drag.current
            if (!d) return
            orbit.current = {
              x: Math.max(
                -0.7,
                Math.min(0.7, d.offsetX + (e.clientX - d.x) * 0.003),
              ),
              y: Math.max(
                -0.114,
                Math.min(0.32, d.offsetY + (e.clientY - d.y) * 0.003),
              ),
            }
            engine.current?.setOrbit(orbit.current.x, orbit.current.y)
          }}
          onPointerUp={() => {
            drag.current = null
          }}
          onPointerCancel={() => {
            drag.current = null
          }}
          onLostPointerCapture={() => {
            drag.current = null
          }}
        />
        <div className="cinema-hud">
          <span>{name}</span>
          {captureMode !== "none" && ready && !failed && (
            <label>
              <input
                type="checkbox"
                checked={save}
                onChange={(e) => setSave(e.target.checked)}
              />
              {captureMode === "replace"
                ? zh
                  ? "替换原留影"
                  : "Replace photo"
                : zh
                  ? "看完后留影"
                  : "Save at the end"}
            </label>
          )}
        </div>
        {ready && !failed && (
          <span className="cinema-hint">
            {zh ? "拖动画面 · 环视" : "Drag to look around"}
          </span>
        )}
        {(!ready || failed) && (
          <div className="cinema-load" role="status">
            <p>
              {failed
                ? illustrations
                  ? zh
                    ? "这次未能打开立体画面，仍可看静态插画。"
                    : "Scene unavailable. You can still view the illustrations."
                  : zh
                    ? "这次未能打开立体画面，仍可查看回执。"
                    : "Scene unavailable. You can still view the receipt."
                : zh
                  ? "正在展开这段旅途…"
                  : "Opening your journey…"}
            </p>
            {failed && (
              <button onClick={() => setAttempt((n) => n + 1)}>
                {zh ? "重新载入" : "Retry"}
              </button>
            )}
          </div>
        )}
      </div>
      <div className="pp-flightpanel cinema-panel">
        <div className="pp-code">
          {zh ? "旅途回放" : "Journey replay"}　{phase + 1} / {beats.length}
        </div>
        <div aria-live="polite" aria-atomic="true">
          <h2>{title}</h2>
          <p>{detail}</p>
        </div>
        <div
          className="cinema-progress"
          role="progressbar"
          aria-label={zh ? "回放进度" : "Replay progress"}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress * 100)}
        >
          <i style={{ transform: "scaleX(" + progress + ")" }} />
        </div>
        <div className="pp-row">
          {ready && !failed && !calm && (
            <>
              <button
                className="cinema-hold"
                aria-pressed={holding}
                disabled={paused}
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId)
                  hold()
                }}
                onPointerUp={release}
                onPointerCancel={release}
                onLostPointerCapture={release}
                onBlur={release}
                onKeyDown={(e) => {
                  if (e.key === " " || e.key === "Enter") {
                    e.preventDefault()
                    hold()
                  }
                }}
                onKeyUp={(e) => {
                  if (e.key === " " || e.key === "Enter") {
                    e.preventDefault()
                    release()
                  }
                }}
              >
                {holding
                  ? zh
                    ? "微光亮起"
                    : "Glowing"
                  : zh
                    ? "按住添光"
                    : "Hold to glow"}
              </button>
              <button
                className="cinema-pause"
                onClick={() => {
                  release()
                  setPaused((n) => !n)
                }}
              >
                {paused ? (zh ? "继续" : "Resume") : zh ? "暂停" : "Pause"}
              </button>
            </>
          )}
          {ready && !failed && calm && (
            <button onClick={() => engine.current?.advance()}>
              {phase === beats.length - 1
                ? save && captureMode !== "none"
                  ? zh
                    ? "保存留影"
                    : "Save photo"
                  : zh
                    ? "回到回执"
                    : "Back to receipt"
                : zh
                  ? "下一幕"
                  : "Next scene"}
            </button>
          )}
          {(!calm || phase !== beats.length - 1 || save || failed) && (
            <button onClick={() => complete()}>
              {ready && !failed && captureMode !== "none" && save
                ? zh
                  ? "退出不留影"
                  : "Exit without saving"
                : zh
                  ? "结束观看"
                  : "Finish watching"}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
