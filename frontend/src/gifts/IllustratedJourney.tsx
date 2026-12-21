import { useContext, useState } from 'react'
import { NightCtx } from '../ui'
import { worldPreview } from '../worlds'
import type { WorldId } from '../i18n'
import apron from '../post/assets/logistics/apron.webp'
import parcel from '../post/assets/logistics/case.webp'
import hold from '../post/assets/logistics/hatch.webp'
import lift from '../post/assets/logistics/loader.webp'
import pallet from '../post/assets/logistics/pallet.webp'
import courtyardHauler from '../post/assets/logistics/courtyard-bulk.webp'
import courier from '../post/assets/logistics/courtyard-last.webp'
import tideHauler from '../post/assets/logistics/tide-bulk.webp'
import boat from '../post/assets/logistics/tide-last.webp'
import islesHauler from '../post/assets/logistics/isles-bulk.webp'
import drone from '../post/assets/logistics/isles-last.webp'
import { GiftIcon } from './GiftIcon'
import './illustrated-journey.css'

const vehicles = {
  courtyard: [courtyardHauler, courier, '骑车穿过庭院的小路，车后的箱子稳稳当当。', 'A rider takes the garden path, the parcel snug behind the saddle.'],
  tide: [tideHauler, boat, '最后一程换了小船，水面留下一道细细的波纹。', 'A little boat takes the last leg, leaving a narrow ripple behind.'],
  isles: [islesHauler, drone, '小小的飞行器提着包裹，越过岛与岛之间的云。', 'A small drone carries the parcel over the clouds between islands.'],
}

// A manual, read-only illustration of a completed delivery. Turning the page
// has no effect on the receipt, transit state or private arrival photograph.
export function IllustratedJourney({ world, giftId, name, zh, onClose }: {
  world: WorldId; giftId: string; name: string; zh: boolean; onClose: () => void
}) {
  const night = useContext(NightCtx)
  const [page, setPage] = useState(0)
  const [missing, setMissing] = useState<string>()
  const [hauler, last, route, routeEn] = vehicles[world]
  const pages = [
    [parcel, '把心意装好', 'Packed with care', '扣好箱扣，把一路上的颠簸留在箱子外面。', 'Two clasps hold the lid tight against the bumps ahead.'],
    [hold, '舱门边', 'At the cargo door', '舱门外透进一点光。停机坪上，有人来接这批寄件了。', 'A line of light slips in. The ground crew are waiting outside.'],
    [lift, '轻轻接住', 'A gentle lift', '升降台一点点升高，正好接到舱门下沿。', 'The lift rises until its edge meets the floor of the ship.'],
    [pallet, '结伴同行', 'Side by side', '你的那一份，和许多别人的牵挂挨在一起。', 'Your parcel travels alongside many others, each meant for someone.'],
    [hauler, '驶离停机坪', 'Leaving the airfield', '转运车载着整托寄件，向下一站驶去。', 'The hauler carries the whole pallet to the local station.'],
    [last, '最后一程', 'The last leg', route, routeEn],
  ]
  const [image, title, titleEn, caption, captionEn] = pages[page]
  const end = page === pages.length - 1
  const backdrop = end ? worldPreview(world, night) : apron
  return <section className="illustrated-journey" aria-label={zh ? '旅途插画' : 'Illustrated journey'}>
    <div className="journey-plate" data-arrival={end ? world : undefined}
      style={{ backgroundImage: 'linear-gradient(#11273555,#18242a00 48%,#15232acc),url(' + backdrop + ')' }}>
      <div className="journey-label"><GiftIcon id={giftId}/><span>{name}</span></div>
      {missing === image
        ? <button className="journey-reload" onClick={() => setMissing(undefined)}>{zh ? '重新载入插画' : 'Reload illustration'}</button>
        : <img key={image} className="journey-object" src={image} alt="" onError={() => setMissing(image)} draggable={false}/>}
    </div>
    <div className="journey-legend" aria-live="polite" aria-atomic="true">
      <small>{zh ? '旅途插画' : 'Illustrated journey'}　{page + 1} / {pages.length}</small>
      <h2>{zh ? title : titleEn}</h2>
      <p>{zh ? caption : captionEn}</p>
    </div>
    <div className="journey-controls">
      <button disabled={!page} onClick={() => setPage(page - 1)}>{zh ? '上一幅' : 'Previous'}</button>
      <button onClick={() => end ? onClose() : setPage(page + 1)}>{end ? zh ? '回到回执' : 'Back to receipt' : zh ? '下一幅' : 'Next'}</button>
    </div>
  </section>
}
