import { useContext, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import type { Post } from './model'
import { PrivatePhoto, type ReadPrivatePhoto } from './PrivatePhoto'
import { postPhotoSource } from './postPhotoSource'
import { NightCtx, Sheet } from './ui'

type Point = { x: number; y: number }
type View = Point & { scale: number }
type Drag = { start: Point; origin: View; distance?: number }
const fit: View = { x: 0, y: 0, scale: 1 }
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
const midpoint = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })

// Clamp to the actual object-contain photo, excluding the letterbox margins.
function constrain(host: HTMLElement, view: View): View {
  const photo = host.querySelector('img')
  if (!photo?.naturalWidth || !photo.naturalHeight || view.scale <= 1) return fit
  const w = host.clientWidth, h = host.clientHeight
  const factor = Math.min(w / photo.naturalWidth, h / photo.naturalHeight) * view.scale
  const bound = (value: number, excess: number) => Math.sign(value) * Math.min(Math.abs(value), Math.max(0, excess / 2))
  return { scale: view.scale, x: bound(view.x, photo.naturalWidth * factor - w), y: bound(view.y, photo.naturalHeight * factor - h) }
}

export function MomentGallery({ post, index, count, zh, read, select, close }: {
  post: Post; index: number; count: number; zh: boolean; read?: ReadPrivatePhoto
  select: (index: number) => void; close: () => void
}) {
  const night = useContext(NightCtx)
  const host = useRef<HTMLDivElement>(null)
  const pointers = useRef(new Map<number, Point>())
  const drag = useRef<Drag | null>(null)
  const moved = useRef(false)
  const [view, setView] = useState(fit)
  const [loaded, setLoaded] = useState(false)
  const zoom = view.scale > 1
  const label = zh ? '关闭照片' : 'Close photo'
  useLayoutEffect(() => {
    const element = host.current
    if (!element) return
    const resize = new ResizeObserver(() => setView(v => constrain(element, v)))
    resize.observe(element)
    return () => resize.disconnect()
  }, [])
  useLayoutEffect(() => {
    // The old photo or a boundary button can lose focus during keyboard navigation.
    const element = host.current
    if (!element) return
    const { activeElement, body } = element.ownerDocument
    if (activeElement === body || activeElement?.matches(':disabled')) {
      element.querySelector('button')?.focus({ preventScroll: true })
    }
  }, [index])
  function cancel() {
    pointers.current.clear()
    drag.current = null
    moved.current = true
  }
  function change(next: number) {
    if (next < 0 || next >= count || next === index) return
    cancel()
    setView(fit)
    setLoaded(false)
    select(next)
  }
  function keyDown(event: React.KeyboardEvent) {
    if (event.altKey || event.metaKey || event.ctrlKey) return
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
    event.preventDefault()
    change(index + (event.key === 'ArrowRight' ? 1 : -1))
  }
  const actions = 'min-h-11 min-w-11 rounded-full bg-white/10 px-3 text-[14px] text-pearl ring-1 ring-white/20 disabled:opacity-40 focus-visible:outline-sun'
  return <Sheet fullScreen dark onKeyDown={keyDown} title={<span aria-live="polite">{zh ? '照片' : 'Photo'} {index + 1} / {count}</span>} onClose={close}
    footer={<div className="flex flex-wrap items-center justify-evenly gap-2">
      {count > 1 && <button className={actions} disabled={index === 0} onClick={() => change(index - 1)}>{zh ? '上一张' : 'Previous'}</button>}
      <button className={actions} disabled={!loaded} aria-pressed={zoom} onClick={() => {
        if (host.current) setView(zoom ? fit : constrain(host.current, { ...fit, scale: 2 }))
      }}>{zoom ? zh ? '还原' : 'Fit' : zh ? '放大' : 'Zoom in'}</button>
      {count > 1 && <button className={actions} disabled={index === count - 1} onClick={() => change(index + 1)}>{zh ? '下一张' : 'Next'}</button>}
    </div>}>
    <div ref={host} className="moments-viewer h-full w-full touch-none select-none overflow-hidden"
      style={{ '--photo-transform': `translate(${view.x}px, ${view.y}px) scale(${view.scale})` } as CSSProperties}
      onLoadCapture={() => { setView(fit); setLoaded(true) }}
      onErrorCapture={() => { setView(fit); setLoaded(false) }}
      onPointerDown={event => {
        if (event.button !== 0 || pointers.current.size >= 2) return
        // Capture on the photo button so simple taps (including Retry) still reach it.
        const target = (event.target as Element).closest('button') ?? event.currentTarget
        target.setPointerCapture(event.pointerId)
        const point = { x: event.clientX, y: event.clientY }
        pointers.current.set(event.pointerId, point)
        const [first, second] = pointers.current.values()
        moved.current = !!second
        drag.current = second ? { origin: view, start: midpoint(first, second), distance: Math.max(1, distance(first, second)) }
          : { origin: view, start: first }
      }} onPointerMove={event => {
        const d = drag.current
        if (!d || !pointers.current.has(event.pointerId)) return
        pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
        const [first, second] = pointers.current.values()
        const point = second ? midpoint(first, second) : first
        if (distance(point, d.start) > 8) moved.current = true
        if (!second && d.origin.scale === 1) return
        const node = event.currentTarget, rect = node.getBoundingClientRect()
        const scale = second && d.distance ? Math.min(4, Math.max(1, d.origin.scale * distance(first, second) / d.distance)) : d.origin.scale
        // Keep the part of the image between both fingers under the same midpoint.
        const ratio = node.clientWidth / rect.width, factor = scale / d.origin.scale
        const x = (d.start.x - rect.left - rect.width / 2) * ratio
        const y = (d.start.y - rect.top - rect.height / 2) * ratio
        setView(constrain(node, { scale,
          x: x + (d.origin.x - x) * factor + (point.x - d.start.x) * ratio,
          y: y + (d.origin.y - y) * factor + (point.y - d.start.y) * ratio }))
      }} onPointerCancel={cancel} onPointerUp={event => {
        const d = drag.current
        if (!d || !pointers.current.delete(event.pointerId)) return
        // A pinch must never finish as a swipe or a tap on the next photo.
        if (d.distance) { cancel(); return }
        drag.current = null
        const x = event.clientX - d.start.x, y = event.clientY - d.start.y
        if (Math.hypot(x, y) > 8) moved.current = true
        if (d.origin.scale === 1 && Math.abs(x) > 36 && Math.abs(x) > Math.abs(y) * 1.3) change(index + (x < 0 ? 1 : -1))
      }} onClickCapture={event => {
        if (event.detail > 0 && moved.current) { event.stopPropagation(); event.preventDefault() }
        moved.current = false
      }}>
      {post.media?.[index] && read
        ? <PrivatePhoto key={post.media[index].id} postId={post.id} photo={post.media[index]} read={read} contain label={label} className="h-full w-full" onOpen={close} />
        : post.images[index] && <button type="button" className="block h-full w-full" aria-label={label} onClick={close}>
          <img draggable={false} src={postPhotoSource(post, post.images[index], night)} alt={zh ? '发布的照片' : 'Posted photo'} className="h-full w-full object-contain" />
        </button>}
    </div>
  </Sheet>
}
