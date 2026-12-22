import type { WorldId } from "../i18n"

// The timeline belongs exclusively to a replay. Neither its duration nor the
// user's interactions advance delivery, payment, read or reply state.
export const beats = [0, 3.2, 7.1] as const
export const journeySeconds = 10.8
export function journeyPhase(seconds: number) {
  return seconds < beats[1] ? 0 : seconds < beats[2] ? 1 : 2
}

type Line = readonly [string, string, string, string]
const crossings: Record<WorldId, Line> = {
  courtyard: [
    "穿过树影",
    "Through the leaves",
    "风吹开枝叶，斑驳的日光落在翅尖。",
    "The leaves part. Dappled sunlight falls on a wingtip.",
  ],
  tide: [
    "掠过水面",
    "Over the water",
    "翅尖轻触水面，涟漪一圈圈荡向回廊。",
    "A wingtip brushes the water. Ripples spread towards the gallery.",
  ],
  isles: [
    "飞过云隙",
    "Between the islands",
    "云海露出一道缝，翅尖的光连起两座小岛。",
    "A break in the clouds. A thread of light joins two little islands.",
  ],
}
const endings: Record<WorldId, Line> = {
  courtyard: [
    "停一停",
    "A quiet moment",
    "叶影在这份心意上，轻轻晃了一下。",
    "A leaf’s shadow brushes across your gift.",
  ],
  tide: [
    "水声渐轻",
    "As the water stills",
    "最后一圈水纹慢慢散开，留下一点光。",
    "The last ripple fades. A glimmer remains.",
  ],
  isles: [
    "一颗小星",
    "A little star",
    "翅膀歇下来，一颗星亮在旁边。",
    "The wings come to rest beside a single star.",
  ],
}
const paper: Record<string, [string, string]> = {
  "paper-crane": [
    "纸鹤的折痕里，亮起了一点光。",
    "A glimmer slips out from a fold in the paper crane.",
  ],
  postcard: [
    "明信片的一角亮起来，像是要起飞了。",
    "One corner of the postcard catches the light and lifts.",
  ],
  "family-letter": [
    "一点暖光，从信封的封口处飞起。",
    "A warm glimmer lifts from the seal of the letter.",
  ],
}
export function journeyStory(
  world: WorldId,
  phase: number,
  zh: boolean,
  gift?: string,
  night = false,
) {
  const start: Line = [
    "从这里出发",
    "Taking wing",
    "一缕暖光，借着远处的蓝，轻轻起飞。",
    "A warm glimmer rises from your gift. A flash of blue meets it halfway.",
  ]
  const first =
    gift && Object.prototype.hasOwnProperty.call(paper, gift) && paper[gift]
  const passage: Line =
    world === "courtyard" && night
      ? [
          "穿过树影",
          "Through the leaves",
          "叶子轻轻一晃，月光落在翅尖。",
          "The leaves stir. Moonlight touches the tips of the wings.",
        ]
      : crossings[world]
  const [title, enTitle, detail, enDetail] =
    phase === 0
      ? first
        ? [start[0], start[1], ...first]
        : start
      : phase === 1
        ? passage
        : endings[world]
  return zh ? { title, detail } : { title: enTitle, detail: enDetail }
}
