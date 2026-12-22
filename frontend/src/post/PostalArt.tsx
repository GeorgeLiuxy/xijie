import type { Gift } from "../model"
import { GiftIcon } from '../gifts/GiftIcon'

import ball from "./assets/ball.webp"

import cloth from "./assets/cloth.webp"

export function GiftArt({ gift }: { gift: Gift }) {
  if(gift!=='ball'&&gift!=='cloth')return <GiftIcon id={gift} className="pp-giftart"/>
  return (
    <img
      className="pp-giftart"
      src={gift === "ball" ? ball : cloth}
      alt=""
      draggable={false}
    />
  )
}
