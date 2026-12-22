import { useId } from "react"

// Match the physical details of the 3D keepsakes at catalogue and receipt
// sizes. No real name, date, message or portrait is baked into the drawings.
const subjects = [
  "spark-wish-slip",
  "postmark",
  "flowers",
  "cushion",
  "umbrella",
  "nameplate",
  "bench",
  "bookshelf",
  "hearth",
  "film-roll",
  "record-rack",
  "station-clock",
  "folded-bag",
] as const
type Subject = typeof subjects[number]
export function isIllustrated(id: string): id is Subject {
  return subjects.some((item) => item === id)
}

const palette = {
  paper: ["#fff8da", "#ffebbd", "#ce925d"],
  wood: ["#ffa858", "#b95e32", "#743828"],
  oak: ["#ffc481", "#de8651", "#964934"],
  brass: ["#a75b32", "#ffdc89", "#ffbd5c", "#8d4528"],
  enamel: ["#7bb8bd", "#316374", "#202c40"],
  jade: ["#a6dfc9", "#52a99d", "#256160"],
  leaf: ["#b9d578", "#689d66", "#245951"],
  rose: ["#ffd8c0", "#fb917b", "#b1394f"],
  night: ["#475575", "#192739", "#0c1525"],
  sky: ["#9be5ff", "#60a3ed", "#435397"],
  fire: ["#fff3a2", "#ffb137", "#e05023"],
  cotton: ["#f8ecce", "#d0b886", "#9b7255"],
  indigo: ["#9994ed", "#6258ad", "#413365"],
}
type Paint = (shade: keyof typeof palette) => string

function Star({ x, y, r = 8 }: { x: number, y: number, r?: number }) {
  return (
    <path
      transform={`translate(${x} ${y}) scale(${r / 10})`}
      fill="#fff5bc"
      stroke="#f79543"
      strokeWidth=".75"
      d="M0-11 Q1-1 8 0 Q1 1 0 11 Q-1 1-8 0 Q-1-1 0-11Z"
    />
  )
}

function paperGift(id: Subject, paint: Paint) {
  if (id === "spark-wish-slip")
    return (
      <>
        <path
          d="M44 17C43 1 65 6 61 15S44 23 46 8"
          fill="none"
          stroke="#ba603f"
          strokeWidth="3"
        />
        <g transform="rotate(11 48 49)">
          <path
            d="M30 17H65V79L48 73L30 79Z"
            fill={paint("paper")}
            stroke="#bb7041"
            strokeWidth="1.8"
          />
          <path d="M34 21H61V72L48 68L34 72Z" fill={paint("indigo")} />
          <circle
            cx="48"
            cy="25"
            r="3.7"
            fill="#673439"
            stroke="#f2b357"
            strokeWidth="2"
          />
          <path
            d="M48 72v9m-4-1-2 9m6-8v10m4-11 2 9"
            fill="none"
            stroke="#c95a40"
            strokeWidth="3.4"
          />
          <circle cx="48" cy="78" r="4" fill={paint("brass")} />
          <path
            d="M39 61Q43 56 46 61T57 59M40 64h11"
            fill="none"
            stroke="#ffc578"
            strokeWidth="1.5"
          />
          <Star x={47} y={45} r={12} />
          <Star x={55} y={36} r={4} />
        </g>
        <Star x={23} y={34} r={6} />
        <Star x={72} y={53} r={9} />
      </>
    )
  if (id === "postmark")
    return (
      <>
        <g transform="rotate(-10 48 56)">
          <rect
            x="8"
            y="42"
            width="76"
            height="41"
            rx="3"
            fill={paint("paper")}
            stroke="#b67954"
            strokeWidth="2"
          />
          <path
            d="m9 45 38 24 35-24M9 81l25-20m27 0 21 20"
            fill="none"
            stroke="#bf825b"
            strokeWidth="1.7"
          />
          <circle
            cx="62"
            cy="65"
            r="15"
            fill="#ffeac4"
            stroke="#b73d3c"
            strokeWidth="3"
          />
          <circle
            cx="62"
            cy="65"
            r="10.5"
            fill="none"
            stroke="#da6c56"
            strokeWidth="1.8"
            strokeDasharray="2 2"
          />
          <path
            fill="#ba3a39"
            d="m62 57 2 5 6 1-4 4 1 5-5-3-5 3 1-5-4-4 6-1Z"
          />
          <path
            stroke="#bf5142"
            strokeWidth="2"
            fill="none"
            d="M22 65q5-4 11 0t19 0M22 70q5-4 11 0t19 0"
          />
        </g>
        <g transform="rotate(-21 34 40)">
          <path
            fill={paint("wood")}
            stroke="#76392c"
            strokeWidth="2"
            d="M29 44Q29 34 23 26C6 4 60-1 47 25Q40 35 41 44Z"
          />
          <path
            stroke="#ffe5ac"
            strokeWidth="3.6"
            fill="none"
            d="M26 19q0-6 9-7"
            opacity=".76"
          />
          <rect
            x="26"
            y="36"
            width="18"
            height="8"
            rx="3"
            fill={paint("brass")}
          />
          <rect
            x="14"
            y="48"
            width="42"
            height="10"
            rx="2"
            fill={paint("night")}
          />
          <rect
            x="13"
            y="42"
            width="44"
            height="10"
            rx="3"
            fill={paint("oak")}
            stroke="#733826"
            strokeWidth="1.5"
          />
          <path d="M16 57h38" stroke="#cf4337" strokeWidth="3.5" />
        </g>
      </>
    )
  return (
    <g transform="rotate(-7 48 48)">
      <path
        d="M28 34C27 1 70 1 68 34"
        fill="none"
        stroke="#704231"
        strokeWidth="8"
      />
      <path
        d="M28 32C27 2 70 2 68 32"
        fill="none"
        stroke="#df9653"
        strokeWidth="3"
      />
      <rect
        x="9"
        y="30"
        width="78"
        height="53"
        rx="11"
        fill={paint("enamel")}
        stroke="#38434a"
        strokeWidth="2"
      />
      <path d="M18 38Q48 26 78 38L80 75Q48 84 16 75Z" fill={paint("cotton")} />
      <path
        d="m10 36 11-9 55 1 10 10-6 17-30 9-35-10Z"
        fill={paint("jade")}
        stroke="#225558"
        strokeWidth="2"
      />
      <path
        d="m15 39 4 11 31 8 26-7 4-11"
        stroke="#fff5c5"
        fill="none"
        strokeWidth="1.5"
        strokeDasharray="3 3"
      />
      <rect
        x="40"
        y="32"
        width="16"
        height="43"
        rx="5"
        fill={paint("wood")}
        stroke="#803b22"
      />
      <rect
        x="38"
        y="50"
        width="20"
        height="15"
        rx="4"
        fill="none"
        stroke="#f8c465"
        strokeWidth="4"
      />
      <path d="m48 50v8" stroke="#ffdb81" strokeWidth="3" />
      <g transform="rotate(-9 28 57)">
        <rect
          x="19"
          y="48"
          width="17"
          height="14"
          rx="1"
          fill="#fff0d4"
          stroke="#af6d47"
        />
        <path
          d="m20 49 8 7 7-7"
          fill="none"
          stroke="#c77846"
          strokeWidth="1.6"
        />
      </g>
    </g>
  )
}

function bloom(paint: Paint) {
  return (
    <>
      <g stroke="#537957" strokeWidth="2.4" fill={paint("leaf")}>
        <path
          d="M45 60Q44 35 26 32M47 57Q46 37 51 18M50 60Q56 34 70 34"
          fill="none"
        />
        <path d="M42 53Q17 55 10 35Q34 35 42 53ZM51 50Q60 32 86 39Q76 55 51 50ZM40 35Q23 24 31 8Q48 15 40 35ZM54 33Q55 14 78 10Q72 29 54 33Z" />
      </g>
      {[
        [26, 30, 1],
        [50, 18, 0.93],
        [69, 34, 0.92],
        [46, 38, 0.8],
      ].map(([x, y, r], i) => (
        <g key={x} transform={`translate(${x} ${y}) scale(${r})`}>
          {Array.from({ length: 6 }, (_, j) => (
            <ellipse
              key={j}
              cy="-8"
              rx="6.5"
              ry="9"
              transform={`rotate(${j * 60 + i * 19})`}
              fill={i === 3 ? paint("paper") : paint("rose")}
              stroke={i === 3 ? "#dd9a61" : "#b65450"}
              strokeWidth="1.2"
            />
          ))}
          <circle
            r="6"
            fill={paint("fire")}
            stroke="#984724"
            strokeWidth="1.6"
          />
          <circle cx="-1.5" cy="-1.5" r="2" fill="#fff3b1" />
        </g>
      ))}
      <path
        d="M36 49Q47 52 60 49C58 66 73 63 67 79Q64 90 48 90T28 79C23 64 37 65 36 49Z"
        fill={paint("jade")}
        stroke="#375955"
        strokeWidth="1.8"
      />
      <path
        d="M34 52Q48 55 62 52M30 72Q47 78 66 72"
        fill="none"
        stroke="#f5d391"
        strokeWidth="3"
      />
      <path
        d="M37 65Q30 70 34 79"
        fill="none"
        stroke="#edfff2"
        strokeWidth="3"
        opacity=".7"
      />
    </>
  )
}

function softGift(id: Subject, paint: Paint) {
  if (id === "flowers") return bloom(paint)
  if (id === "cushion")
    return (
      <g transform="rotate(-12 48 49)">
        <path
          d="M11 27Q12 18 18 20Q49 29 76 19Q86 16 85 29Q80 53 85 74Q86 84 76 80Q47 75 17 81Q7 84 12 69Q15 49 11 27Z"
          fill={paint("enamel")}
          stroke="#334652"
          strokeWidth="2"
        />
        <path
          d="M12 23Q9 10 20 15Q46 22 77 14Q89 10 84 24Q78 47 84 67Q89 80 75 75Q47 68 17 76Q7 79 12 65Q18 47 12 23Z"
          fill={paint("jade")}
          stroke="#275d5d"
          strokeWidth="2"
        />
        <path
          d="M18 21Q48 29 78 20Q71 45 78 69Q48 62 18 70Q26 47 18 21Z"
          fill="none"
          stroke="#ffedbd"
          strokeWidth="2"
          strokeDasharray="3 2.5"
        />
        <path
          d="M32 44Q50 46 48 33M48 56Q48 44 64 44"
          fill="none"
          stroke="#336660"
          strokeWidth="2"
          opacity=".7"
        />
        <path
          d="M34 48Q48 45 45 55M51 33Q49 42 64 41"
          fill="none"
          stroke="#cce7ba"
          strokeWidth="2"
        />
        <circle
          cx="48"
          cy="45"
          r="6"
          fill={paint("brass")}
          stroke="#66513e"
          strokeWidth="1.5"
        />
        {[
          [14, 16],
          [82, 15],
          [13, 74],
          [83, 74],
        ].map(([x, y]) => (
          <path
            key={x}
            d={`M${x} ${y}l${x < 30 ? -4 : 4} ${y < 30 ? -5 : 5}`}
            stroke="#c97d43"
            strokeWidth="4"
          />
        ))}
      </g>
    )
  return (
    <g transform="rotate(15 48 43)" strokeLinecap="round">
      <path
        d="M48 6V76Q48 88 37 88T26 77"
        stroke="#573d34"
        fill="none"
        strokeWidth="6"
      />
      <path
        d="M48 6V76Q48 88 37 88T26 77"
        stroke="#f7b668"
        fill="none"
        strokeWidth="3"
      />
      <path
        d="M6 50Q15 44 26 50Q37 44 48 50Q59 44 70 50Q82 44 90 50C85 0 11 0 6 50Z"
        fill={paint("rose")}
        stroke="#853744"
        strokeWidth="2"
      />
      <path
        d="M26 50Q37 44 48 50V12Q30 16 26 50ZM70 50Q82 44 90 50Q86 19 48 12Q68 23 70 50Z"
        fill={paint("paper")}
        stroke="#b15a46"
        strokeWidth="1.4"
      />
      <path
        d="M12 39Q19 20 39 16M56 18Q62 24 64 30"
        stroke="#ffeab2"
        fill="none"
        strokeWidth="2.5"
      />
      {[6, 26, 48, 70, 90].map((x) => (
        <circle key={x} cx={x} cy="50" r="2.6" fill="#713833" />
      ))}
      <path
        d="M13 58q-7 12 0 12t0-12M74 58q-7 12 0 12t0-12"
        fill="#7cc5ee"
        stroke="#4d88b6"
        strokeWidth="1.6"
      />
    </g>
  )
}

function shelf(paint: Paint, records: boolean) {
  const colors = [
    "#cb6347",
    "#f5be61",
    "#448488",
    "#fbddac",
    "#5770a0",
    "#a14748",
  ]
  const volumes = (y: number, reverse: boolean) =>
    colors.map((color, i) => {
      const h = 19 + ((i * (reverse ? 7 : 11)) % 8)
      return (
        <g
          key={i}
          transform={`translate(${19 + i * 9} ${y}) rotate(${
            i === 5 ? -12 : 0
          })`}
        >
          <rect
            width="8.4"
            height={h}
            y={-h}
            rx="1.3"
            fill={reverse ? colors[5 - i] : color}
            stroke="#482939"
            strokeWidth=".9"
          />
          <path
            d={`M2 ${4 - h}h4.6M2 -4h4.6`}
            stroke="#ffecb1"
            strokeWidth="1.5"
          />
        </g>
      )
    })
  if (records)
    return (
      <>
        <path d="M12 34 70 24 84 41 24 53Z" fill="#704435" />
        <path d="M15 78V42L78 39V80Z" fill="#51342d" />
        <g transform="rotate(-12 46 43)">
          <rect
            x="14"
            y="15"
            width="54"
            height="53"
            rx="2"
            fill={paint("rose")}
            stroke="#82373e"
            strokeWidth="2"
          />
          <path d="M20 23h34M20 29h20" stroke="#ffe3bb" strokeWidth="3" />
        </g>
        <g transform="translate(58 36)">
          <circle
            r="28"
            fill={paint("night")}
            stroke="#754a43"
            strokeWidth="2"
          />
          {[16, 19, 23, 26].map((r) => (
            <circle
              key={r}
              r={r}
              stroke="#adc7d8"
              strokeOpacity=".46"
              strokeWidth=".85"
              fill="none"
            />
          ))}
          <path
            d="M0 0-19-18Q-14-24-7-25ZM0 0 23 14Q19 21 11 24Z"
            fill="#c6e3f3"
            opacity=".37"
          />
          <circle r="11" fill={paint("fire")} stroke="#ffd38d" />
          <circle r="3" fill="#28263b" />
        </g>
        <path
          d="M11 47 23 53V84L11 76Z"
          fill={paint("wood")}
          stroke="#743f2e"
          strokeWidth="1.6"
        />
        <path
          d="M22 53 85 47V79L22 85Z"
          fill={paint("oak")}
          stroke="#70392a"
          strokeWidth="2"
        />
        <path d="M24 64 83 58M24 74 83 68" stroke="#743d2a" strokeWidth="3" />
        <path d="M24 56 82 50" stroke="#ffd89c" strokeWidth="2" />
        <rect
          x="44"
          y="57"
          width="20"
          height="9"
          rx="2"
          fill={paint("brass")}
          stroke="#713b2a"
          transform="rotate(-5 54 61)"
        />
      </>
    )
  return (
    <>
      <path d="M13 78V90H23V78M73 77V90H83V77" fill="#583830" />
      <rect
        x="11"
        y="12"
        width="74"
        height="71"
        rx="3"
        fill={paint("wood")}
        stroke="#61392b"
        strokeWidth="2"
      />
      <rect x="17" y="17" width="62" height="59" fill={paint("night")} />
      {volumes(43, false)}
      <rect x="15" y="43" width="67" height="5" fill={paint("oak")} />
      {volumes(75, true)}
      <path
        d="M15 14V79H82M81 17V79"
        stroke="#f8ba79"
        strokeWidth="2"
        fill="none"
      />
      <rect
        x="7"
        y="7"
        width="82"
        height="9"
        rx="3"
        fill={paint("oak")}
        stroke="#6a3f31"
        strokeWidth="1.7"
      />
      <path d="M10 10H86" stroke="#ffe4a8" strokeWidth="2" />
    </>
  )
}

function furnishing(id: Subject, paint: Paint) {
  if (id === "bookshelf" || id === "record-rack")
    return shelf(paint, id === "record-rack")
  if (id === "nameplate")
    return (
      <>
        <path
          d="M16 39 48 12 80 39"
          stroke="#78482e"
          strokeWidth="4"
          fill="none"
        />
        <circle
          cx="48"
          cy="12"
          r="6"
          fill={paint("brass")}
          stroke="#68442b"
          strokeWidth="2"
        />
        <rect
          x="6"
          y="30"
          width="84"
          height="50"
          rx="8"
          fill={paint("wood")}
          stroke="#693925"
          strokeWidth="2"
        />
        <rect
          x="10"
          y="32"
          width="76"
          height="41"
          rx="6"
          fill={paint("enamel")}
          stroke="#ffd78c"
          strokeWidth="2"
        />
        <path
          d="M18 54 33 41 48 54M22 53V65H44V53"
          stroke="#ffd596"
          strokeWidth="3"
          fill="none"
        />
        <path d="M30 65V55H36V65" fill="#fff0b0" />
        <path
          d="M54 49H78M54 56H69"
          stroke="#fff0d2"
          strokeLinecap="round"
          strokeWidth="3"
        />
        {[17, 79].map((x) => (
          <circle key={x} cx={x} cy="39" r="2.3" fill="#f1b46e" />
        ))}
      </>
    )
  if (id === "bench")
    return (
      <g stroke="#593833" strokeWidth="1.7" strokeLinejoin="round">
        <g fill="none" stroke={paint("enamel")} strokeWidth="6">
          <path d="M20 21V63L16 81M73 17V58L76 77M25 59 31 72M67 57 64 69" />
        </g>
        <path d="M9 22 82 15 83 28 10 36Z" fill={paint("oak")} />
        <path d="M10 39 83 31 84 42 11 51Z" fill={paint("wood")} />
        <path d="M11 54 84 46 92 57 17 68 5 64Z" fill={paint("oak")} />
        <path d="M6 64 17 66 92 56 92 63 17 74 6 70Z" fill={paint("wood")} />
        <path
          d="M16 75 15 85H22L24 74M82 66 84 79H90L89 64"
          fill={paint("enamel")}
        />
        <path
          d="M12 25 79 18M13 42 81 34M8 61 87 51"
          stroke="#ffe0a5"
          strokeWidth="1.6"
        />
        {[20, 74].map((x, i) => (
          <g key={x} fill="#6b4b3c" stroke="none">
            <circle cx={x} cy={28 - i * 5} r="2.1" />
            <circle cx={x} cy={44 - i * 6} r="1.8" />
          </g>
        ))}
      </g>
    )
  return (
    <>
      <rect
        x="13"
        y="25"
        width="70"
        height="60"
        rx="5"
        fill={paint("wood")}
        stroke="#703a2f"
        strokeWidth="2"
      />
      <path
        fill="none"
        d="M14 40H82M14 52H82M14 64H82M14 76H82M27 27V40M70 27V40M22 40V52M75 40V52M20 64V76M76 64V76"
        stroke="#edab76"
        strokeWidth="2.5"
      />
      <path
        d="M24 82V57C24 27 72 27 72 57V82Z"
        fill={paint("night")}
        stroke="#ffce80"
        strokeWidth="3"
      />
      <rect
        x="7"
        y="21"
        width="82"
        height="11"
        rx="3"
        fill={paint("oak")}
        stroke="#703a2f"
        strokeWidth="2"
      />
      <rect
        x="8"
        y="79"
        width="80"
        height="9"
        rx="2"
        fill={paint("enamel")}
        stroke="#293941"
        strokeWidth="1.6"
      />
      <path
        d="M37 76Q26 64 41 51Q39 59 44 58Q55 50 49 42Q63 48 57 62L64 55Q70 70 56 76Z"
        fill="#f87932"
      />
      <path d="M44 76Q37 70 47 64L51 55Q61 69 53 76Z" fill="#ffed9c" />
      <path d="M32 74 60 78M39 78 65 74" stroke="#a34b32" strokeWidth="4" />
      <path
        d="M66 21V11H77V21"
        fill={paint("jade")}
        stroke="#355f61"
        strokeWidth="2"
      />
      <path
        d="M77 13Q87 14 77 19"
        stroke="#466461"
        strokeWidth="2.8"
        fill="none"
      />
    </>
  )
}

function film(paint: Paint) {
  return (
    <>
      <path
        d="M39 46Q70 56 87 40V77Q70 92 39 81Z"
        fill={paint("night")}
        stroke="#6f3c34"
        strokeWidth="2"
      />
      <path
        d="M46 52Q70 59 87 45M46 78Q70 86 87 73"
        fill="none"
        stroke="#fff1cc"
        strokeWidth="3"
        strokeDasharray="4 4"
      />
      <path
        d="M56 58 68 58 68 76 56 76ZM72 57 84 52 84 70 72 75Z"
        fill={paint("sky")}
      />
      <path
        d="M56 71 62 64 68 70V76H56ZM72 70 78 61 84 66V70L72 75Z"
        fill="#305369"
      />
      <g transform="rotate(-8 32 45)">
        <rect
          x="9"
          y="16"
          width="43"
          height="65"
          rx="10"
          fill={paint("night")}
          stroke="#263142"
          strokeWidth="1.6"
        />
        <path
          d="M9 27Q30 35 52 27V68Q30 76 9 68Z"
          fill={paint("fire")}
          stroke="#cc7432"
          strokeWidth="1.5"
        />
        <path d="M9 58Q30 66 52 58V65Q30 73 9 65Z" fill="#b6362e" />
        <circle
          cx="30"
          cy="46"
          r="11"
          fill="#ffe5a2"
          stroke="#e29a3b"
          strokeWidth="1.7"
        />
        <path d="M21 50 28 41 32 46 35 43 40 50Z" fill="#5f422f" />
        <ellipse
          cx="30.5"
          cy="17"
          rx="21"
          ry="6.8"
          fill={paint("enamel")}
          stroke="#171c32"
          strokeWidth="2"
        />
        <ellipse
          cx="30"
          cy="17"
          rx="9"
          ry="3"
          fill="#101f2a"
          stroke="#f0bf85"
          strokeWidth="2"
        />
        <path d="M14 33V64" stroke="#fff3b3" opacity=".42" strokeWidth="3" />
      </g>
      <Star x={71} y={26} r={9} />
    </>
  )
}

function clock(paint: Paint) {
  return (
    <>
      <rect
        x="40"
        y="44"
        width="16"
        height="42"
        rx="5"
        fill={paint("enamel")}
        stroke="#273747"
        strokeWidth="2"
      />
      <path
        d="M33 79H63L69 89H27Z"
        fill={paint("enamel")}
        stroke="#29384a"
        strokeWidth="2"
      />
      <rect x="37" y="70" width="22" height="6" rx="2" fill={paint("brass")} />
      <circle
        cx="48"
        cy="35"
        r="32"
        fill={paint("enamel")}
        stroke="#273647"
        strokeWidth="2"
      />
      <circle
        cx="48"
        cy="35"
        r="27"
        fill={paint("paper")}
        stroke={paint("brass")}
        strokeWidth="3"
      />
      {Array.from({ length: 12 }, (_, i) => (
        <path
          key={i}
          transform={`rotate(${30 * i} 48 35)`}
          d={i % 3 ? "M48 12V15" : "M48 12V18"}
          stroke="#494041"
          strokeWidth={i % 3 ? 2 : 3.5}
        />
      ))}
      <path
        d="M37 27 48 35 62 23"
        fill="none"
        stroke="#2d3442"
        strokeLinecap="round"
        strokeWidth="4"
      />
      <path d="M48 35 56 51" stroke="#c45238" strokeWidth="1.8" />
      <circle cx="48" cy="35" r="3.6" fill="#cc523d" />
    </>
  )
}

function draw(id: Subject, paint: Paint) {
  switch (id) {
    case "spark-wish-slip":
    case "postmark":
    case "folded-bag":
      return paperGift(id, paint)
    case "flowers":
    case "cushion":
    case "umbrella":
      return softGift(id, paint)
    case "film-roll":
      return film(paint)
    case "station-clock":
      return clock(paint)
    case "nameplate":
    case "bench":
    case "bookshelf":
    case "record-rack":
    case "hearth":
      return furnishing(id, paint)
  }
}

export function GiftIllustration({
  id,
  className = "",
}: {
  id: Subject
  className?: string
}) {
  const prefix = useId()
  // Repeated gifts and a modal can share one document. Limit each SVG to the
  // paint servers it actually uses and give every instance a separate scope.
  const used = new Set<keyof typeof palette>()
  const shape = draw(id, (shade) => {
    used.add(shade)
    return `url(#${prefix}-${shade})`
  })
  return (
    <svg
      className={className}
      viewBox="0 0 96 96"
      data-illustration={id}
      aria-hidden="true"
      focusable="false"
      strokeLinejoin="round"
    >
      <defs>
        {Array.from(used, (shade) => (
          <linearGradient
            key={shade}
            id={prefix + "-" + shade}
            x1=".15"
            x2=".82"
            y1="0"
            y2={shade === "brass" ? ".32" : "1"}
          >
            {palette[shade].map((color, i, colors) => (
              <stop
                key={i}
                offset={i / (colors.length - 1)}
                stopColor={color}
              />
            ))}
          </linearGradient>
        ))}
      </defs>
      {shape}
    </svg>
  )
}
