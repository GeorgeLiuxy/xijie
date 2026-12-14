import { useCallback, useEffect, useRef, useState, type SetStateAction } from 'react'
import type { Msg } from './model'

type Exchange = Exclude<Msg, { kind: 'note' }>

export function exchanges(history: Msg[] = [], greeting?: string): Exchange[] {
  // Past transcripts start with a notice and an automatically displayed greeting.
  const initial = history[0]?.kind === 'note' && history[1]?.kind === 'him' &&
    history[1].who == null && history[1].text === greeting ? history[1] : undefined
  return history.filter((msg): msg is Exchange => msg.kind !== 'note' && msg !== initial)
}

export function useConversationHistory(initial: Msg[] | undefined, persist: (messages: Msg[], saveNow?: boolean) => void | boolean, intro: () => Msg[]) {
  const [fallback, setFallback] = useState<Msg[]>(() => initial?.length ? initial : intro())
  const messages = initial ?? fallback
  const current = useRef(messages)
  const save = useRef(persist)
  current.current = messages
  save.current = persist
  const setMessages = useCallback((update: SetStateAction<Msg[]>, saveNow?: boolean) => {
    const next = typeof update === 'function' ? update(current.current) : update
    if (next === current.current) return true
    if (save.current(next, saveNow) === false) return false
    current.current = next
    setFallback(next)
    return true
  }, [])
  return [messages, setMessages] as const
}

const sessionDrafts = new Map<string, { value: string; pendingStorage: boolean }>()
const draftKey = (owner: string, threadId: string | number) => JSON.stringify([owner, threadId])
const storageKey = (part: string) => 'xijie.conversation.draft.' + part

function writePart(part: string, value: string, durable: boolean) {
  let pendingStorage = false
  if (durable) {
    try {
      if (value) sessionStorage.setItem(storageKey(part), value)
      else sessionStorage.removeItem(storageKey(part))
    } catch { pendingStorage = true }
  }
  // An unsuccessful removal must also take precedence over the obsolete stored copy.
  if (value || pendingStorage) sessionDrafts.set(part, { value, pendingStorage })
  else sessionDrafts.delete(part)
}

function readPart(part: string, durable: boolean) {
  const cached = sessionDrafts.get(part)
  if (!durable || cached?.pendingStorage) return cached?.value ?? ''
  try {
    const value = sessionStorage.getItem(storageKey(part)) ?? ''
    if (value) sessionDrafts.set(part, { value, pendingStorage: false })
    else sessionDrafts.delete(part)
    return value
  } catch { return cached?.value ?? '' }
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('xijie:private-drafts-erased', event => {
    const id = (event as CustomEvent<{ accountId?: string }>).detail?.accountId
    if (typeof id !== 'string') return
    for (const key of sessionDrafts.keys()) {
      if (JSON.parse(key)[0] === 'account.' + id) writePart(key, '', true)
    }
  })
}

export function clearConversationDraft(owner: string, threadId: string | number) {
  for (const key of [draftKey(owner, threadId), JSON.stringify([owner, threadId, 'dictated'])]) {
    writePart(key, '', true)
  }
}

export function hasConversationDraft(owner: string, threadId: string | number, durable = false) {
  return !!readPart(draftKey(owner, threadId), durable).trim()
}

export function useConversationDraft(owner: string, threadId: string | number, durable = false) {
  const key = draftKey(owner, threadId)
  const modeKey = JSON.stringify([owner, threadId, 'dictated'])
  const [draft, setDraft] = useState(() => readPart(key, durable))
  const [dictated, setDictated] = useState(() => Boolean(draft) && readPart(modeKey, durable) === '1')
  useEffect(() => {
    if (!durable) return
    for (const part of [key, modeKey]) {
      const cached = sessionDrafts.get(part)
      if (cached?.pendingStorage) writePart(part, cached.value, true)
    }
  }, [key, modeKey, durable])
  function update(value: string, fromDictation = false) {
    writePart(key, value, durable)
    writePart(modeKey, value && fromDictation ? '1' : '', durable)
    setDraft(value)
    setDictated(Boolean(value) && fromDictation)
  }
  return [draft, update, dictated] as const
}
