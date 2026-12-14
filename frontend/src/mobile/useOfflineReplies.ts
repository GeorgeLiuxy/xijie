import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react'
import { fmtTime, isZh, type Lang } from '../i18n'
import type { Chats, Msg, Person } from '../model'
import { settleLocalReply } from '../previewReplies'
import { localCall, localChat } from './offlineModels'

function promptFor(person: Person, history: Msg[], input: string, lang: Lang) {
  const zh = isZh(lang)
  const recent = history.filter(m => m.kind === 'me' || m.kind === 'him').slice(-3)
    .map(m => (m.kind === 'me' ? (zh ? '对方' : 'User') : person.name.slice(0, 15)) + '：' + m.text.slice(0, 55))
  const style = (person.personality ?? []).slice(0, 3).join('、').slice(0, 30)
  // Only recall a user-saved title that the current message mentions explicitly.
  const matched = person.memories.find(m => m.title.trim().length >= 2 && input.includes(m.title.trim()))
  const memory = matched ? [(zh ? '已记录的回忆：' : 'Saved memory: ') + matched.body.slice(0, 65)] : []
  const instruction = zh
    ? '你在模拟一段日常私聊，你的角色叫' + person.name.slice(0, 20) + '，性格' + style +
      '。用简短自然的中文直接回应对方最后一条消息。只写一两句话，不编造回忆，不声称自己是真人，不写旁白或角色名。'
    : 'Role-play a friendly chat as ' + person.name.slice(0, 20) + '. Respond in one or two short sentences in ' +
      ({ ja: 'Japanese', ko: 'Korean', en: 'English' }[lang as 'ja' | 'ko' | 'en'] ?? 'English') +
      '. Do not invent memories or claim to be human. No labels or stage directions.'
  return [instruction, ...memory, ...recent, (zh ? '对方最后说：' : 'Latest message: ') + input.slice(-330)]
    .join('\n').replace(/<\|[^<>]*?\|>/g, '').slice(0, 900)
}

// One in-flight job per WebView. Persist only the request marker on the original
// message. A cold restart can regenerate it without saving a second copy of the prompt.
export function useOfflineReplies(owner: string | null, chats: Chats, people: Person[], lang: Lang,
  setChats: Dispatch<SetStateAction<Chats>>) {
  const running = useRef<{ key: string; promise: Promise<string> } | undefined>(undefined)
  useEffect(() => {
    if (!owner) { running.current = undefined; return }
    for (const [key, thread] of Object.entries(chats)) {
      const index = thread.findIndex(m => m.kind === 'me' && m.pendingPreviewReply?.localGeneration)
      const message = thread[index]
      if (message?.kind !== 'me' || !message.pendingPreviewReply) continue
      const person = people.find(p => String(p.id) === key)
      const replyId = message.pendingPreviewReply.id
      const jobKey = JSON.stringify([owner, key, message.id, replyId])
      if (running.current?.key !== jobKey) {
        const previous = running.current?.promise
        const job = { key: jobKey, promise: (async () => {
          await previous?.catch(() => {})
          if (!localChat || !person || running.current?.key !== jobKey) throw new Error('Chat unavailable')
          const prompt = promptFor(person, thread.slice(0, index), message.text, lang)
          const response = await localCall<{ text: string }>('LocalChat', 'reply', { prompt })
          if (typeof response?.text !== 'string' || !response.text.trim()) throw new Error('Empty reply')
          return response.text.trim()
        })() }
        running.current = job
      }
      let live = true
      const finish = (text?: string) => {
        if (!live) return
        const at = Date.now()
        const result = text ? { text, at, time: fmtTime(lang, new Date(at)) }
          : { error: isZh(lang) ? '暂时没能生成回复，你的话已保留。' : 'A reply was unavailable. Your message is saved.' }
        setChats(current => settleLocalReply(current, key, message.id, replyId, result))
      }
      void running.current.promise.then(finish, () => finish())
      return () => { live = false }
    }
    running.current = undefined
  }, [owner, chats, people, lang, setChats])
}
