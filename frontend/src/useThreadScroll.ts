import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Msg } from './model'
import { fxPrefs } from './ui'

type ThreadRoute = {key: object; owner: string; person: number}
// Only a route remaining on the back stack can retain a reading position.
// Keep server IDs across remounts. Never retain message contents or DOM nodes.
const chatPositions = new WeakMap<object, { owner: string; person: number; row: string; server: boolean; offset: number }>()

// Both chat lists render contiguous, variable-height MessageRow children
// followed by optional controls. Find the first row below the header mask
// without forcing geometry reads for every earlier message on every scroll.
function readingIndex(list: HTMLDivElement) {
  const edge = list.scrollTop + 56
  const rows = list.children
  let low = 0, high = rows.length
  while (low < high) {
    const mid = (low + high) >>> 1
    const row = rows[mid] as HTMLElement
    if (row.dataset.messageId === undefined || row.offsetTop + row.offsetHeight > edge) high = mid
    else low = mid + 1
  }
  return low
}

export function useThreadScroll(thread: Msg[], typing: boolean, focusMessageId?: number | string, markRead?: (ids: string[]) => Promise<void>, route?: ThreadRoute) {
  const scroller = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  const previous = useRef<{ id?: number | string; thread: Msg[]; typing: boolean } | null>(null)
  const focused = useRef<number | string | undefined>(undefined)
  const position = useRef<{ id: string; offset: number } | null>(null)
  const [highlighted, setHighlighted] = useState<number | undefined>(undefined)
  const remember = (list: HTMLDivElement) => {
    const row = list.children[readingIndex(list)] as HTMLElement | undefined
    position.current = row?.dataset.messageId ? { id: row.dataset.messageId, offset: row.offsetTop - list.scrollTop } : null
  }
  useLayoutEffect(() => {
    const list = scroller.current
    if (!list) return
    const last = previous.current, opening = !last || last.id !== focusMessageId
    previous.current = { id: focusMessageId, thread, typing }
    if (opening) { focused.current = undefined; setHighlighted(undefined) }
    if (focusMessageId !== undefined && focused.current !== focusMessageId) {
      const attr = typeof focusMessageId === 'string' ? 'data-server-message-id' : 'data-message-id'
      const row = list.querySelector<HTMLElement>(`[${attr}="${focusMessageId}"]`)
      // Slow context reads must not consume the focus or its highlight timer before DOM arrival.
      if (!row) return
      list.scrollTop = row.offsetTop - Math.max(56, (list.clientHeight - row.offsetHeight) / 2)
      focused.current = focusMessageId; following.current = false
      setHighlighted(Number(row.dataset.messageId)); remember(list)
      return
    }
    const lastMessage = thread.at(-1), justSent = lastMessage?.kind === 'me' && lastMessage.id !== last?.thread.at(-1)?.id &&
      !last?.thread.some(message => message.id === lastMessage.id)
    if (opening || (focusMessageId === undefined && (following.current || justSent) && (last.thread !== thread || last.typing !== typing))) {
      const firstMessages = !last || last.thread.every(message => message.kind === 'note')
      list.scrollTo({ top: list.scrollHeight, behavior: opening || firstMessages || fxPrefs.calm ? 'auto' : 'smooth' })
    } else if (position.current && last?.thread !== thread) {
      const row = list.querySelector<HTMLElement>(`[data-message-id="${position.current.id}"]`)
      if (row) list.scrollTop = row.offsetTop - position.current.offset
    }
    remember(list)
  }, [focusMessageId, thread, typing])
  const routeKey = route?.key, owner = route?.owner, person = route?.person
  useLayoutEffect(() => {
    const list = scroller.current
    if (!list || !routeKey || owner === undefined || person === undefined) return
    const cancel = () => { chatPositions.delete(routeKey) }
    const interrupts = ['pointerdown', 'touchstart', 'wheel', 'keydown']
    for (const event of interrupts) list.addEventListener(event, cancel, { passive: true })
    return () => {
      for (const event of interrupts) list.removeEventListener(event, cancel)
      // A quick second navigation can occur before any history arrives.
      if (chatPositions.has(routeKey)) return
      if (list.scrollHeight - list.clientHeight - list.scrollTop < 90) return
      const row = list.children[readingIndex(list)] as HTMLElement | undefined
      if (row?.dataset.messageId) chatPositions.set(routeKey, {
        owner, person, row: row.dataset.serverMessageId || row.dataset.messageId,
        server: !!row.dataset.serverMessageId, offset: row.offsetTop - list.scrollTop,
      })
    }
  }, [routeKey, owner, person])
  useLayoutEffect(() => {
    const list = scroller.current
    const saved = routeKey && chatPositions.get(routeKey)
    if (!list || !routeKey || !saved) return
    if (saved.owner !== owner || saved.person !== person) { chatPositions.delete(routeKey); return }
    const attr = saved.server ? 'data-server-message-id' : 'data-message-id'
    const row = list.querySelector<HTMLElement>(`[${attr}="${saved.row}"]`)
    // Voice, call and text history can arrive separately. Only consume the
    // saved position when its exact row is mounted or the user takes over.
    if (!row) return
    list.scrollTop = row.offsetTop - saved.offset
    following.current = list.scrollHeight - list.clientHeight - list.scrollTop < 90
    remember(list)
    chatPositions.delete(routeKey)
  }, [routeKey, owner, person, thread])
  useEffect(() => {
    const list = scroller.current
    if (!list) return
    let height = list.clientHeight
    const resize = () => {
      const next = list.clientHeight
      if (!next || next === height) return
      height = next
      // Keep following the newest reply when the keyboard takes part of the screen.
      if (following.current && previous.current?.id === undefined) list.scrollTop = list.scrollHeight
    }
    const track = () => {
      // Android can deliver a scroll event before the resize observer fires.
      resize()
      following.current = list.scrollHeight - list.scrollTop - height < 90
      remember(list)
    }
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : undefined
    if (observer) observer.observe(list)
    else window.addEventListener('resize', resize)
    list.addEventListener('scroll', track, { passive: true })
    return () => {
      if (observer) observer.disconnect()
      else window.removeEventListener('resize', resize)
      list.removeEventListener('scroll', track)
    }
  }, [])
  useEffect(() => {
    const list = scroller.current
    if (!list || !markRead) return
    const unread = new Set(thread.filter(m => m.unreadReply && m.serverId).map(m => m.serverId!))
    if (!unread.size) return
    let disposed = false, timer = 0
    const inspect = async () => {
      if (disposed) return
      let revealing = false
      if (document.visibilityState === 'visible' && document.hasFocus()) {
        const bounds = list.getBoundingClientRect()
        const ids: string[] = []
        const end = list.scrollTop + list.clientHeight
        for (let index = readingIndex(list); index < list.children.length; index++) {
          const row = list.children[index] as HTMLElement
          if (row.offsetTop >= end) break
          const id = row.dataset.serverMessageId
          if (!id || !unread.has(id)) continue
          if (row.dataset.replyPacing === 'true') { revealing = true; continue }
          const rect = row.getBoundingClientRect()
          const top = Math.max(rect.top, bounds.top + 56, 0)
          const bottom = Math.min(rect.bottom, bounds.bottom, window.innerHeight)
          if (bottom - top < Math.min(20, rect.height) || bottom <= top) continue
          const visibleElement = document.elementFromPoint(rect.left + rect.width / 2, (top + bottom) / 2)
          if (visibleElement && row.contains(visibleElement)) ids.push(id)
        }
        if (ids.length) await markRead(ids)
      }
      if (!disposed) timer = window.setTimeout(inspect, revealing ? 350 : 2000)
    }
    timer = window.setTimeout(inspect, 350)
    return () => { disposed = true; window.clearTimeout(timer) }
  }, [thread, markRead])
  useEffect(() => {
    if (highlighted === undefined) return
    const timer = window.setTimeout(() => setHighlighted(undefined), 2200)
    return () => window.clearTimeout(timer)
  }, [highlighted])
  return { scroller, highlighted, following }
}
