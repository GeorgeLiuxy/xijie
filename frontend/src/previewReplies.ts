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
      if (!reply || reply.localGeneration || reply.at > now) return message
      replies.push({ ...reply, kind: 'him' })
      return outgoing
    })
    if (!replies.length) continue
    if (next === chats) next = { ...chats }
    next[key] = [...updated, ...replies]
  }
  return next
}

// Consume the saved request and its result atomically. Navigation, deletion and
// the delivery timer must never turn a placeholder into an empty AI message.
export function settleLocalReply(chats: Chats, key: string, outgoingId: number, replyId: number,
  result: { text: string; time: string; at: number } | { error: string }): Chats {
  const thread = chats[key]
  const index = thread?.findIndex(m => m.id === outgoingId && m.kind === 'me' &&
    m.pendingPreviewReply?.id === replyId && m.pendingPreviewReply.localGeneration)
  if (index == null || index < 0) return chats
  const message = thread[index]
  if (message.kind !== 'me') return chats
  const { pendingPreviewReply: request, ...sent } = message
  const next = [...thread]
  next[index] = sent
  next.push('error' in result ? { kind: 'note', id: replyId, text: result.error }
    : { kind: 'him', id: replyId, ...result, canRemember: request?.canRemember })
  return { ...chats, [key]: next }
}

export function usePreviewReplies(owner: string | null, chats: Chats, setChats: Dispatch<SetStateAction<Chats>>) {
  useEffect(() => {
    if (!owner) return
    let due = Infinity
    for (const thread of Object.values(chats)) {
      for (const message of thread) {
        const reply = pendingPreviewReply(message)
        if (reply && !reply.localGeneration) due = Math.min(due, reply.at)
      }
    }
    if (!Number.isFinite(due)) return
    const timer = window.setTimeout(() => {
      const now = Math.max(Date.now(), due)
      setChats(previous => deliverPreviewReplies(previous, now))
    }, Math.max(0, due - Date.now()))
    return () => window.clearTimeout(timer)
  }, [owner, chats, setChats])
}
