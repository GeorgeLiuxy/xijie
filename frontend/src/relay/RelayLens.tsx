import { useId } from "react"

// Four people, four strands. Only accepted contributions reach the centre.
// Keep the destination visible even if the device has no WebGL context.
export function RelayLens({
  sky,
  lit,
  anchors,
}: {
  sky: string
  lit: number
  anchors: number[][]
}) {
  const id = useId()
  const curves = [
    "C89 50 127 145 200 138",
    "C124 170 147 211 200 138",
    "C250 229 239 175 200 138",
    "C319 49 247 52 200 138",
  ]
  return (
    <div
      className="rw-plate"
      aria-hidden="true"
      style={{ backgroundImage: `url(${sky})` }}
    >
      <svg viewBox="0 0 400 300" preserveAspectRatio="none">
        <defs>
          <radialGradient id={id}>
            <stop stopColor="#ffefbc" stopOpacity=".85" />
            <stop offset=".36" stopColor="#ffe195" stopOpacity=".24" />
            <stop offset="1" stopColor="#fdf2df" stopOpacity="0" />
          </radialGradient>
        </defs>
        <circle cx="200" cy="138" fill={`url(#${id})`} r={21 + lit * 9} />
        {anchors.map(([x, y], index) => {
          const d = `M${x} ${y}${curves[index]}`
          const color = ["#ffcb82", "#ff9793", "#bbb4ff", "#9ddfff"][index]
          return (
            <g key={index}>
              <path
                d={d}
                stroke="#fff8de"
                opacity=".48"
                strokeDasharray="1 6"
              />
              <g>
                <path
                  d={d}
                  stroke={color}
                  pathLength={100}
                  strokeDasharray="100"
                  strokeDashoffset={lit > index ? 0 : 100}
                  strokeWidth="5"
                  opacity=".23"
                />
                <path
                  d={d}
                  stroke={color}
                  pathLength={100}
                  strokeDasharray="100"
                  strokeDashoffset={lit > index ? 0 : 100}
                  strokeWidth="1.25"
                />
              </g>
            </g>
          )
        })}
        <circle cx="200" cy="138" r={3 + lit} fill="#fff0cd" />
      </svg>
    </div>
  )
}
