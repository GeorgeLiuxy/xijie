import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { Post } from './model'
import type { FeedReadIssue, FeedReadStatus } from './serviceSocial'

// Kept in the account's mounted shell only. Never store text, photo URLs or a copy of a post.
type Position = { top: number; ids: number[]; first: number; offset: number }
type Positions = Map<number | 'me' | 'feed', Position>
export function useMomentPositions(owner: string, session?: string) {
  return useMemo<Positions>(() => new Map(), [owner, session])
}

export function useMomentPosition(scroller: RefObject<HTMLDivElement | null>, positions: Positions,
  scope: number | 'me' | 'feed', posts: Post[], status: FeedReadStatus, issue?: FeedReadIssue) {
  const ids = useMemo(() => posts.map(post => post.id), [posts])
  const [newPosts, setNewPosts] = useState(false)
  useEffect(() => {
    if (!newPosts) return
    const timer = window.setTimeout(() => setNewPosts(false), 4500)
    return () => window.clearTimeout(timer)
  }, [newPosts])
  const atTop = useRef(true)
  const blocked = issue === 'reauth' || issue === 'permission' || issue === 'restricted'
  useLayoutEffect(() => {
    const sc = scroller.current
    if (!sc) return
    if (blocked || (!ids.length && status === 'ready')) {
      positions.delete(scope)
      setNewPosts(false)
      return
    }
    if (!ids.length) return
    const rows = Array.from(sc.querySelectorAll<HTMLElement>('article.moments-post'))
    const header = sc.querySelector('header')
    const scale = () => sc.getBoundingClientRect().height / sc.offsetHeight || 1
    const edge = () => header?.getBoundingClientRect().bottom ?? sc.getBoundingClientRect().top
    const save = () => {
      if (!sc.offsetHeight || !rows.length) return
      const top = sc.scrollTop, start = edge()
      // The list can be long. Locate the first visible row without measuring every article on each scroll.
      let lo = 0, hi = rows.length - 1
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        if (rows[mid].getBoundingClientRect().bottom <= start) lo = mid + 1
        else hi = mid
      }
      positions.set(scope, { ids, first: lo, top, offset: (rows[lo].getBoundingClientRect().top - start) / scale() })
      if (top <= 1 && !atTop.current) setNewPosts(false)
      atTop.current = top <= 1
    }
    const saved = positions.get(scope)
    if (saved && saved.top > 1 && rows.length) {
      const map = new Map(ids.map((id, i) => [id, i]))
      let target = map.get(saved.ids[saved.first])
      const same = target !== undefined
      for (let gap = 1; target === undefined && gap < saved.ids.length; gap++) {
        target = map.get(saved.ids[saved.first + gap]) ?? map.get(saved.ids[saved.first - gap])
      }
      if (target !== undefined) {
        const row = rows[target]
        const offset = same ? Math.max(saved.offset, 1 - row.offsetHeight) : 0
        sc.scrollTop += (row.getBoundingClientRect().top - edge()) / scale() - offset
        if (scope === 'feed' && (map.get(saved.ids[0]) ?? 0) > 0) setNewPosts(true)
      } else if (status === 'ready') sc.scrollTop = 0
    }
    save()
    sc.addEventListener('scroll', save, { passive: true })
    return () => sc.removeEventListener('scroll', save)
  }, [scroller, positions, scope, ids, status, blocked])
  return newPosts
}
