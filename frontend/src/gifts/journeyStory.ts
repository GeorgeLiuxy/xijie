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
// Each line names the same detail that catches the first light in 3D.
// It also carries that detail for readers who choose the three still pages.
const openings: Record<string, [string, string]> = {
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
  "spark-wish-slip": [
    "笺上的小星星，借来了一点光。",
    "The little star on the wish slip borrows a glimmer.",
  ],
  postmark: [
    "印泥还没干，邮戳里的星就亮了。",
    "The ink is still wet. A star shines in the postmark.",
  ],
  "blessing-river-lantern": [
    "河灯的花瓣间，浮起一星灯火。",
    "A tiny flame rises between the lantern petals.",
  ],
  "star-lamp": [
    "星灯的五个角，把光拢在一起。",
    "Five points gather their light at the heart of the star.",
  ],
  flowers: [
    "最高的那朵花，花心里藏着一点金色。",
    "A fleck of gold rests in the tallest flower.",
  ],
  cloth: [
    "方巾上的浅色条纹，接住了一线光。",
    "A pale stripe on the scarf catches a thread of light.",
  ],
  cushion: [
    "靠垫正中，那颗小纽扣亮了一下。",
    "The button in the middle of the cushion glints.",
  ],
  umbrella: [
    "一点光，在伞沿停了停。",
    "A glimmer lingers at the rim of the umbrella.",
  ],
  nameplate: [
    "门牌上的小屋，亮起了灯。",
    "A light comes on in the tiny house on the nameplate.",
  ],
  bench: [
    "一点暖光，在长椅上坐了一会儿。",
    "A warm glimmer takes a seat on the bench.",
  ],
  bookshelf: [
    "书脊上的一道金线，先亮了起来。",
    "A gold line on a book spine catches the light.",
  ],
  hearth: [
    "从炉火里，轻轻跃出一颗火星。",
    "One small spark slips free of the fire.",
  ],
  "film-roll": [
    "胶片里空着的那一格，慢慢有了光。",
    "An empty frame on the film begins to glow.",
  ],
  "record-rack": [
    "唱片的细纹里，闪过一点光。",
    "Light catches in a groove on the record.",
  ],
  "path-lamp": [
    "路灯分出一点光，陪你走这一程。",
    "The path lamp lends a little light for the journey.",
  ],
  "station-clock": [
    "长针和短针之间，亮起小小的一点。",
    "Light glints where the clock hands meet.",
  ],
  "folded-bag": [
    "邮袋的铜扣上，闪过一道暖金。",
    "The brass clasp of the mailbag flashes gold.",
  ],
  beacon: [
    "航标亮了，远处浮起一抹蓝。",
    "The beacon glows. A soft blue rises in the distance.",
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
    gift && Object.prototype.hasOwnProperty.call(openings, gift) && openings[gift]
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
