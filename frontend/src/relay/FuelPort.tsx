import { useEffect, useRef, useState, type CSSProperties } from "react"
import { GiftArt } from "../post/PostalArt"
import { WingMark } from "../brand/WingMark"
import { wishes, type Wish, type Flight } from "./types"
import { RelayLens } from "./RelayLens"

// Keep the touch targets and text inside the narrowest supported viewport.
const anchors = [
  [44, 126],
  [85, 223],
  [315, 223],
  [356, 126],
]
export function FuelPort({
  flight,
  sky,
  zh,
  busy,
  onFuel,
}: {
  flight: Flight
  sky: string
  zh: boolean
  busy: boolean
  onFuel: (wish: Wish) => void
}) {
  const start = useRef<{ y: number; distance: number } | null>(null)
  const [pull, setPull] = useState(0),
    [cancelled, setCancelled] = useState(false)
  const previous = useRef({ id: flight.id, count: flight.count }),
    [surge, setSurge] = useState(false)
  useEffect(() => {
    const last = previous.current
    previous.current = { id: flight.id, count: flight.count }
    if (last.id !== flight.id || last.count >= flight.count) return
    setSurge(true)
    const timer = window.setTimeout(() => setSurge(false), 1000)
    return () => clearTimeout(timer)
  }, [flight.id, flight.count])
  const [wish, setWish] = useState<Wish>("light")
  const [selected, setSelected] = useState<number | null>(null)
  const displaySeat = selected ?? flight.count - 1
  const chosen = flight.wishes[displaySeat]
  const [travel, setTravel] = useState(100)
  const eligible = flight.count < flight.capacity && flight.seat === null
  function release() {
    const d = start.current
    if (!d) return
    start.current = null
    if (Math.abs(d.distance) < 7 || d.distance >= 55) {
      setCancelled(false)
      onFuel(wish)
    } else {
      setPull(0)
      setCancelled(true)
    }
  }
  useEffect(() => {
    if (!busy) setPull(0)
  }, [busy])
  return (
    <div
      className={
        "rw-port " +
        (busy ? "energizing" : "") +
        (surge ? " received" : "") +
        (flight.count === 4 ? " open" : "")
      }
      style={{ "--pull": pull, "--travel": travel + "px" } as CSSProperties}
    >
      <RelayLens sky={sky} lit={flight.count} anchors={anchors} />
      <svg
        viewBox="0 0 400 300"
        preserveAspectRatio="none"
        role="img"
        aria-label={
          zh
            ? `已点亮 ${flight.count} 处信标`
            : `${flight.count} beacons connected`
        }
      >
        {anchors.map(([x, y], i) => {
          const on = i < flight.count
          return (
            <g key={i} className={on ? "lit" : ""}>
              <circle
                cx={x}
                cy={y}
                r="9"
                fill="#0a151d"
                stroke={on ? "#edc48b" : "#607278"}
              />
              <circle
                cx={x}
                cy={y}
                r={on ? 4 : 1}
                fill={on ? "#ffe4b1" : "#72878c"}
              />
              <text
                x={x}
                y={y - 13}
                textAnchor="middle"
                fill={on ? "#f1d6a5" : "#a6b4b5"}
              >
                {i === flight.seat ? (zh ? "我 · " : "ME · ") : ""}0{i + 1}
              </text>
            </g>
          )
        })}
      </svg>
      {flight.count === flight.capacity && <WingMark className="rw-wing" />}
      {!eligible && anchors.slice(0, flight.count).map(([x,y],i) =>
        <button key={i} className="rw-signal-hit"
          style={{left: x/4+"%", top: y/3+"%"}}
          aria-label={(zh ? "查看信标 " : "Read beacon ") + (i+1)}
          aria-pressed={displaySeat===i} onClick={()=>setSelected(i)} />)}
      {!eligible && <output className="rw-radio">0{displaySeat+1}　/　{
        chosen ? wishes[chosen][zh?0:1] : displaySeat===0 ? (zh?"礼物已封好":"Gift sealed") : (zh?"信标已点亮":"Beacon lit")}</output>}
      {eligible && <label className="rw-wish">
        <span>{zh ? "捎一句祝愿" : "Enclose a wish"}</span>
        <select value={wish} disabled={busy} onChange={e=>setWish(e.target.value as Wish)}>
          {(Object.keys(wishes) as Wish[]).map(k=><option key={k} value={k}>{wishes[k][zh?0:1]}</option>)}
        </select>
      </label>}
      <div className="rw-manifest">
        <GiftArt gift={flight.gift} />
        <span>
          GIFT / 01
          <b>
            {flight.gift === "ball"
              ? zh
                ? "旧红球"
                : "Red ball"
              : zh
                ? "条纹方巾"
                : "Woven scarf"}
          </b>
        </span>
      </div>
      {eligible && (
        <div className="rw-transfer">
          <button
            className="rw-core"
            disabled={busy}
            aria-label={zh ? "送出祝愿，点亮信标" : "Send your wish and light a beacon"}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId)
              start.current = { y: e.clientY, distance: 0 }
              setCancelled(false)
              const port = e.currentTarget
                .closest(".rw-port")!
                .getBoundingClientRect()
              const cell = e.currentTarget.getBoundingClientRect()
              setTravel(
                Math.max(
                  55,
                  cell.top + cell.height / 2 - port.top - port.height * 0.44,
                ),
              )
            }}
            onPointerMove={(e) => {
              if (!start.current) return
              start.current.distance = start.current.y - e.clientY
              setPull(Math.min(1, Math.max(0, start.current.distance / travel)))
            }}
            onPointerUp={release}
            onPointerCancel={() => {
              start.current = null
              setPull(0)
            }}
            onClick={(e) => {
              if (e.detail === 0 && !busy) onFuel(wish)
            }}
          >
            <i className="rw-glimmer" aria-hidden="true" />
          </button>
          <span>
            {busy
              ? zh
                ? "正在点亮…"
                : "Lighting…"
              : cancelled
                ? zh
                  ? "再向上推一点，或轻点这束光"
                  : "Push a little further or tap"
                : zh
                  ? "上推或轻点这束光，送出祝愿"
                  : "Push upward or tap to send"}
          </span>
        </div>
      )}
    </div>
  )
}
