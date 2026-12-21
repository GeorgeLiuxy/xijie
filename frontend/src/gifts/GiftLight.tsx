import { useId } from 'react'
import './gift-light.css'

const lights = ['star-lamp', 'blessing-river-lantern', 'path-lamp', 'beacon'] as const
type Light = typeof lights[number]
export function isLight(id: string): id is Light {
  return lights.some(light => light === id)
}

// In the catalogue each silhouette occupies the same square. The space uses
// the same object on the existing wall hook or on a freestanding base.
export function GiftLight({ id, mount = 'icon', className = '' }: {
  id: Light; mount?: 'icon' | 'wall' | 'rail'; className?: string
}) {
  const token = useId()
  const wall = mount === 'wall'
  const star = id === 'star-lamp', lotus = id === 'blessing-river-lantern'
  const beacon = id === 'beacon'
  const glass = 'url(#' + token + '-glass)'
  const brass = 'url(#' + token + '-brass)'
  const halo = 'url(#' + token + '-halo)'
  return <svg className={'gift-light ' + className} data-light={id} viewBox="0 0 80 80" aria-hidden="true" focusable="false">
    <defs>
      <linearGradient id={token+'-brass'}>
        <stop stopColor="#765134"/><stop offset=".42" stopColor="#eac78c"/><stop offset=".72" stopColor="#b88950"/><stop offset="1" stopColor="#785433"/>
      </linearGradient>
      <radialGradient id={token+'-glass'} cx=".42" cy=".6" r=".68">
        <stop stopColor="var(--lamp-core)"/><stop offset=".49" stopColor="var(--lamp-glass)"/><stop offset="1" stopColor="#d5883a"/>
      </radialGradient>
      <radialGradient id={token+'-halo'}>
        <stop stopColor="#fff8c4" stopOpacity=".86"/><stop offset=".45" stopColor="#ffca64" stopOpacity=".43"/><stop offset="1" stopColor="#ffa24a" stopOpacity="0"/>
      </radialGradient>
    </defs>
    {wall && <g stroke="#394e50" strokeWidth="3" fill="none" strokeLinecap="round">
      <path d="M72 5v22M72 9H42q-5 0-3 5M53 9l19 15"/><path d="M39 14v8" strokeWidth="1.8"/>
      {lotus && <path d="M39 15 10 59M39 15l31 44" strokeWidth="1.4"/>}
    </g>}
    <g transform={wall ? 'translate(7 14) scale(.82)' : undefined} strokeLinejoin="round" strokeLinecap="round">
      <g className="gift-light-halo" fill={halo}>
        {beacon ? <>
          <ellipse cx="40" cy="23" rx="32" ry="24"/>
          <path d="M40 23 -17 3v32Z M40 23l57-20v32Z" fill="#ffe9ac" opacity=".42"/>
        </> : lotus ? <ellipse cx="40" cy="40" rx="48" ry="33"/>
          : star ? <circle cx="40" cy="37" r="48"/> : <>
            <ellipse cx="40" cy="30" rx="35" ry="33"/><ellipse cx="40" cy="72" rx="41" ry="9"/>
          </>}
      </g>
      {star ? <>
        <circle cx="40" cy="8" r="4" stroke="#97693b" strokeWidth="2.5" fill="none"/>
        <path fill={glass} stroke="#975029" strokeWidth="2" d="M40 9 50 28 73 31 56 46 60 68 40 56 20 68 24 46 7 31 30 28Z"/>
        <path fill="#c46e38" opacity=".85" d="M40 9v31l10-12ZM73 31 40 40l16 6ZM60 68 40 40v16ZM20 68l20-28-16 6ZM7 31l33 9-10-12Z"/>
        <path d="M40 27 43 37 52 40 43 43 40 53 37 43 28 40 37 37Z" fill="#fffbe0"/>
        <path d="M40 57v12" stroke="#906034" strokeWidth="2"/><circle cx="40" cy="71" r="3" fill="#c34d32"/>
      </> : lotus ? <>
        <path d="M14 54Q40 43 66 54L60 66Q40 74 20 66Z" fill="#355864" stroke="#1b3c49" strokeWidth="2"/>
        <path d="M20 64Q40 71 60 64" fill="none" stroke={brass} strokeWidth="3"/>
        <g stroke="#a84d3d" strokeWidth="1.6">
          <path fill="#db7050" d="M40 58Q14 51 19 26Q36 31 40 51Q44 31 61 26Q66 51 40 58Z"/>
          <path d="M40 56Q23 42 42 8Q39 19 47 29Q54 42 40 56Z" fill={glass}/>
          <path d="M43 43Q23 38 5 40Q10 62 40 61Q70 62 75 40Q57 38 43 43Z" fill="#eb9175"/>
          <path d="M40 62Q25 54 19 39Q35 41 40 46Q45 41 61 39Q55 54 40 62Z" fill="#ffc095"/>
          <path d="M40 62Q24 49 40 33Q56 49 40 62Z" fill="#ffe0ac"/>
        </g>
        <path d="M18 58Q40 68 62 58" fill="none" stroke={brass} strokeWidth="2.4"/>
      </> : beacon ? <>
        <path d="M30 30 20 70H60L50 30Z" fill="#f4e4c1" stroke="#2c5154" strokeWidth="2.5"/>
        <path d="m29 35 24 10 2 9-28-11Zm-4 16 32 13 1 6h-9L23 59Z" fill="#b84838"/>
        <path d="M45 31 51 69H60L50 31Z" fill="#193f47" opacity=".24"/>
        <path d="M17 70H63V75H17Z M25 28H55V33H25Z" fill="#234f58"/>
        <rect x="30" y="13" width="20" height="16" rx="2" fill={glass} stroke="#234f58" strokeWidth="2"/>
        <path d="M40 13V28" stroke={brass} strokeWidth="2.5"/>
        <path d="M25 15 40 5 55 15Z" fill="#28717a" stroke="#234f58" strokeWidth="2"/>
        <circle cx="40" cy="5" r="2.7" fill="#c78850"/>
        <path d="M35 70V61Q40 55 45 61V70Z" fill="#234f58"/>
      </> : <>
        <g fill="#2d4a45" stroke="#233d3b" strokeWidth="1.8">
          <path d="M37 37H43L44 66 52 71V75H28V71L36 66Z"/>
          <path d="M24 21 29 44H51L56 21Z" fill={glass} strokeWidth="3"/>
          <path d="M18 22 38 9H42L62 22 59 25H21Z"/>
          <path d="M27 43H53L48 49H32Z"/>
          <path d="M40 24V43M32 24 35 43M48 24 45 43" fill="none"/>
        </g>
        <path d="M23 23H57M35 49H45M34 65H46M29 72H51" stroke={brass} strokeWidth="2.5"/>
        <circle cx="40" cy="7" r="4" fill={brass} stroke="#685030" strokeWidth="1.5"/>
      </>}
    </g>
  </svg>
}
