import { useEffect, type Dispatch, type SetStateAction } from 'react'
import type { Chats, Msg } from './model'

export function pendingPreviewReply(message: Msg) {
  return message.kind === 'me' || message.kind === 'photo' ? message.pendingPreviewReply : undefined
}

// The pending reply lives with its outgoing message in the local account's transcript.
// Consuming both in one update also makes resuming after a reload idempotent.
export function deliverPreviewReplies(chats: Chats, now: number): Chats {
  let next = chats
  for (const [key, thread] of Object.entries(chats)) {
    const replies: Msg[] = []
    const updated = thread.map(message => {
      if (message.kind !== 'me' && message.kind !== 'photo') return message
      const { pendingPreviewReply: reply, ...outgoing } = message
      if (!reply || reply.at > now) return message
      replies.push({ ...reply, kind: 'him' })
      return outgoing
    })
    if (!replies.length) continue
    if (next === chats) next = { ...chats }
    next[key] = [...updated, ...replies]
  }
  return next
}

export function usePreviewReplies(owner: string | null, chats: Chats, setChats: Dispatch<SetStateAction<Chats>>) {
  useEffect(() => {
    if (!owner) return
    let due = Infinity
    for (const thread of Object.values(chats)) {
      for (const message of thread) due = Math.min(due, pendingPreviewReply(message)?.at ?? Infinity)
    }
    if (!Number.isFinite(due)) return
    const timer = window.setTimeout(() => {
      const now = Math.max(Date.now(), due)
      setChats(previous => deliverPreviewReplies(previous, now))
    }, Math.max(0, due - Date.now()))
    return () => window.clearTimeout(timer)
  }, [owner, chats, setChats])
}
