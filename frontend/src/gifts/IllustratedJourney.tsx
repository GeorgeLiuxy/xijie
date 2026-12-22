import { useContext, useId, useState } from "react"
import { NightCtx } from "../ui"
import { worldPreview } from "../worlds"
import type { WorldId } from "../i18n"
import { WingMark } from "../brand/WingMark"
import { GiftIcon } from "./GiftIcon"
import { beats, journeyStory } from "./journeyStory"
import "./illustrated-journey.css"

const arcs = [
  ["M194 293C73 231 61 76 195 168", "M207 286C323 277 362 75 198 173"],
  [
    "M-36 342C96 371 206 241 124 213S102 318 230 230L296 148",
    "M-16 338C143 338 198 174 114 205S128 323 238 215L299 144",
  ],
  [
    "M399 -18C354 115 190 53 168 129S243 207 281 161",
    "M430 16C338 140 199 45 160 124S245 219 280 158",
  ],
]

// Static strokes for people who prefer to turn pages themselves. None of
// these positions, images or gestures can update an account or create a photo.
function LightPath({ page, world }: { page: number, world: WorldId }) {
  const id = useId()
  const spark = (x: number, y: number, size: number) => (
    <path
      transform={"translate(" + x + " " + y + ") scale(" + size + ")"}
      d="M0 -9 Q.7 -.6 6 0 Q.7 .6 0 9 Q-.7 .6 -6 0 Q-.7 -.6 0 -9Z"
      fill="#fff6ce"
    />
  )
  return (
    <svg
      className="journey-ink"
      viewBox="0 0 400 420"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={id + "-line"} x1="0" y1="1" x2="1" y2="0">
          <stop stopColor="#ff9a75" stopOpacity=".05" />
          <stop offset=".36" stopColor="#ffdaa1" />
          <stop offset=".66" stopColor="#ffffe6" />
          <stop offset="1" stopColor="#83cbff" />
        </linearGradient>
        <radialGradient id={id + "-light"}>
          <stop stopColor="#fff4bb" stopOpacity=".86" />
          <stop offset=".42" stopColor="#ffb870" stopOpacity=".29" />
          <stop offset="1" stopColor="#ffc581" stopOpacity="0" />
        </radialGradient>
      </defs>
      {page === 1 && world === "courtyard" && (
        <g fill="#fff9ce">
          <circle cx="112" cy="131" r="7" />
          <circle cx="139" cy="113" r="4" />
          <circle cx="128" cy="123" r="86" fill={"url(#" + id + "-light)"} />
          {[
            [59, 270, 32],
            [168, 152, -15],
            [251, 295, 80],
            [150, 361, 158],
            [348, 189, 30],
          ].map(([x, y, a]) => (
            <path
              key={x}
              transform={"translate(" + x + " " + y + ") rotate(" + a + ")"}
              fill="#fbea9c"
              d="M-10 1Q-2 -7 10 -2Q2 5 -10 1Z"
            />
          ))}
        </g>
      )}
      {page === 1 && world === "tide" && (
        <g fill="none" stroke="#e1ffff">
          {[33, 70, 112, 150].map((r, i) => (
            <ellipse
              key={r}
              opacity={0.88 - i * 0.19}
              cx="162"
              cy="309"
              rx={r}
              ry={r * 0.16}
            />
          ))}
        </g>
      )}
      {page === 1 && world === "isles" && (
        <g>
          <path
            d="M31 163L124 99L150 144L218 71L297 130"
            fill="none"
            stroke="#ffebcc88"
            strokeWidth=".8"
          />
          {spark(31, 163, 1.5)}
          {spark(124, 99, 0.8)}
          {spark(150, 144, 1.4)}
          {spark(218, 71, 0.7)}
        </g>
      )}
      <g fill="none" stroke={"url(#" + id + "-line)"} strokeLinecap="round">
        <path d={arcs[page][0]} strokeWidth="6" opacity=".15" />
        <path d={arcs[page][0]} strokeWidth="1.55" />
        <path d={arcs[page][1]} strokeWidth="1" strokeDasharray="1 6" />
      </g>
      {page !== 1 && (
        <g>
          <ellipse
            cx="200"
            cy="340"
            rx={page === 0 ? 80 : 141}
            ry="25"
            fill={"url(#" + id + "-light)"}
          />
          <ellipse
            cx="200"
            cy="340"
            rx={page === 0 ? 57 : 110}
            ry="12"
            stroke="#ffecaaad"
            fill="none"
          />
          <ellipse
            cx="200"
            cy="340"
            rx={page === 0 ? 67 : 122}
            ry="16"
            stroke="#ffecaa55"
            fill="none"
          />
        </g>
      )}
      {spark(98, 181, 1.05)}
      {spark(311, 211, 0.7)}
      {spark(259, 83, 0.64)}
      {spark(71, 304, 0.56)}
      {spark(147, 203, 0.45)}
      {spark(252, 234, 1.5)}
      {spark(321, 120, 1.07)}
      {Array.from({ length: 42 }, (_, i) => (
        <circle
          key={i}
          cx={(i * 137 + 43) % 400}
          cy={((i * i * 53 + 31) % 306) + 63}
          r={0.52 + (i % 7) * 0.18}
          opacity={0.27 + (i % 5) * 0.14}
          fill="#fff3bd"
        />
      ))}
    </svg>
  )
}

export function IllustratedJourney({
  world,
  giftId,
  name,
  zh,
  onClose,
}: {
  world: WorldId
  giftId: string
  name: string
  zh: boolean
  onClose: () => void
}) {
  const night = useContext(NightCtx)
  const [page, setPage] = useState(0)
  const [missing, setMissing] = useState<string>()
  const { title, detail } = journeyStory(world, page, zh, giftId, night)
  const end = page === beats.length - 1
  const backdrop = worldPreview(world, night)
  return (
    <section
      className="illustrated-journey"
      aria-label={zh ? "旅途插画" : "Illustrated journey"}
    >
      <div
        className="journey-plate"
        data-scene={world}
        data-step={page}
        data-arrival={end ? world : undefined}
      >
        {missing !== backdrop && (
          <img
            className="journey-backdrop"
            src={backdrop}
            alt=""
            onError={() => setMissing(backdrop)}
            draggable={false}
          />
        )}
        <div className="journey-arrangement" aria-hidden="true">
          <LightPath page={page} world={world} />
          <WingMark className="journey-object" />
          {page !== 1 && (
            <div className="journey-gift">
              <GiftIcon id={giftId} />
            </div>
          )}
        </div>
        <div className="journey-label">
          <GiftIcon id={giftId} />
          <span>{name}</span>
        </div>
        {missing === backdrop && (
          <button
            className="journey-reload"
            onClick={() => setMissing(undefined)}
          >
            {zh ? "重新载入背景" : "Reload scenery"}
          </button>
        )}
      </div>
      <div className="journey-legend" aria-live="polite" aria-atomic="true">
        <small>
          {zh ? "旅途插画" : "Illustrated journey"}　{page + 1} / {beats.length}
        </small>
        <h2>{title}</h2>
        <p>{detail}</p>
      </div>
      <div className="journey-controls">
        <button disabled={!page} onClick={() => setPage(page - 1)}>
          {zh ? "上一幅" : "Previous"}
        </button>
        <button onClick={() => (end ? onClose() : setPage(page + 1))}>
          {end ? (zh ? "回到回执" : "Back to receipt") : zh ? "下一幅" : "Next"}
        </button>
      </div>
    </section>
  )
}
