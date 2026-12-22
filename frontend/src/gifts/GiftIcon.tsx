import { useState } from 'react'
import type { Icon, IconProps } from '@phosphor-icons/react'
import {
  ArchiveIcon, ArmchairIcon, BatteryChargingIcon, BicycleIcon, BirdIcon,
  BookOpenIcon, BooksIcon, BroadcastIcon, CameraIcon, CampfireIcon, CircleIcon,
  ClockIcon, CoffeeIcon, EnvelopeSimpleIcon, FeatherIcon, FilmStripIcon,
  FlowerIcon, ForkKnifeIcon, FrameCornersIcon, GiftIcon as PresentIcon,
  HammerIcon, HouseSimpleIcon, ImagesIcon, LampIcon, MagicWandIcon,
  MusicNotesIcon, NotePencilIcon, PackageIcon, PawPrintIcon, PlanetIcon,
  PlantIcon, RainbowIcon, SparkleIcon, SquareIcon,
  StackIcon, StampIcon, SunHorizonIcon, SunIcon, TagIcon, TentIcon,
  TicketIcon, TreeIcon, UmbrellaIcon, WavesIcon, WaveformIcon,
} from '@phosphor-icons/react'
import { getGift } from './catalog'
import ball from '../post/assets/ball.webp'
import cloth from '../post/assets/cloth.webp'
import crane from './art/paper-crane.webp'
import postcard from './art/postcard.webp'
import letter from './art/family-letter.webp'
import { GiftLight, isLight } from './GiftLight'
import { GiftIllustration, isIllustrated } from './GiftIllustration'

const illustrations = new Map([
  ['paper-crane', crane], ['postcard', postcard], ['family-letter', letter], ['ball', ball], ['cloth', cloth],
])

const glyphs: Record<string, Icon> = {
  bird: BirdIcon, mail: EnvelopeSimpleIcon, 'audio-lines': WaveformIcon,
  images: ImagesIcon, stamp: StampIcon, sparkles: SparkleIcon,
  coffee: CoffeeIcon, utensils: ForkKnifeIcon, 'flower-2': FlowerIcon,
  layers: StackIcon, square: SquareIcon, umbrella: UmbrellaIcon,
  circle: CircleIcon, feather: FeatherIcon, trees: TreeIcon,
  flower: FlowerIcon, sun: SunIcon, footprints: PawPrintIcon,
  tag: TagIcon, armchair: ArmchairIcon, 'book-open': BookOpenIcon,
  'panel-top': FrameCornersIcon, flame: CampfireIcon, house: HouseSimpleIcon,
  film: FilmStripIcon, camera: CameraIcon, 'disc-3': MusicNotesIcon,
  library: BooksIcon, bike: BicycleIcon, archive: ArchiveIcon,
  sprout: PlantIcon, rainbow: RainbowIcon, orbit: PlanetIcon,
  lamp: LampIcon, waves: WavesIcon, 'clock-3': ClockIcon,
  sunset: SunHorizonIcon, music: MusicNotesIcon, tent: TentIcon,
  'notebook-pen': NotePencilIcon, 'wand-sparkles': MagicWandIcon,
  'battery-charging': BatteryChargingIcon, package: PackageIcon,
  ticket: TicketIcon, 'radio-tower': BroadcastIcon, ship: TicketIcon,
  construction: HammerIcon,
}

export function GiftIcon({ id, className = '', ...props }: { id: string; className?: string } & Omit<IconProps, 'id' | 'className'>) {
  const [missing, setMissing] = useState<string>()
  const src = illustrations.get(id)
  if (src && missing !== src) {
    return <img className={'gift-icon gift-icon-photo ' + className} src={src} alt="" draggable={false}
      decoding="async" onError={() => setMissing(src)} />
  }
  if (isLight(id)) return <GiftLight id={id} className={'gift-icon gift-icon-light ' + className} />
  if (isIllustrated(id)) return <GiftIllustration id={id} className={'gift-icon gift-icon-photo gift-icon-illustration ' + className} />
  const definition = getGift(id)
  const Glyph = definition ? glyphs[definition.icon] ?? PresentIcon : PackageIcon
  return <Glyph className={'gift-icon ' + className} weight="duotone" aria-hidden="true" {...props} />
}
