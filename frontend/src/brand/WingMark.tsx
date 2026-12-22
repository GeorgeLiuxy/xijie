import { useId } from "react"
import glass from "./glass.webp"
import { warmWing, coolWing } from "./wingContours"

// The original artwork at every size. Keep a vector underlay for cold or
// missing assets. The mark is never the only way to identify a state.
export function WingMark({ className = "" }: { className?: string }) {
  const id = useId()
  return (
    <svg
      viewBox="96 120 830 785"
      aria-hidden="true"
      focusable="false"
      className={"wing-mark " + className}
    >
      <defs>
        <clipPath id={id + "-wings"}>
          <path d={warmWing} />
          <path d={coolWing} />
        </clipPath>
        <linearGradient id={id + "-orange"} x2="0" y2="1">
          <stop stopColor="#ffb358" />
          <stop offset=".42" stopColor="#ff6f45" />
          <stop offset="1" stopColor="#f24096" />
        </linearGradient>
        <linearGradient id={id + "-blue"} x2="0" y2="1">
          <stop stopColor="#61dfff" />
          <stop offset=".54" stopColor="#4876fa" />
          <stop offset="1" stopColor="#9960f5" />
        </linearGradient>
      </defs>
      <path d={warmWing} fill={"url(#" + id + "-orange)"} />
      <path d={coolWing} fill={"url(#" + id + "-blue)"} />
      <image
        href={glass}
        width="1024"
        height="1024"
        clipPath={"url(#" + id + "-wings)"}
      />
    </svg>
  )
}
