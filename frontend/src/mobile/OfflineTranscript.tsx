import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { isZh, useI18n } from '../i18n'
import { readThread, type LocalThread } from './offlineThreads'

type Props = {
  owner: { accountId: string; sessionId: string; expiresAt: number }
  personId?: string
  conversationId?: string
  children?: ReactNode
  syncing?: boolean
  connecting?: boolean
}

// This surface never enters the live message list. Viewing it cannot mark a
// reply read, trigger an animation, open an attachment or submit a message.
export function OfflineTranscript({owner, personId, conversationId, children, syncing, connecting}: Props) {
  const { accountId, sessionId, expiresAt } = owner
  const { lang } = useI18n()
  const zh = isZh(lang)
  const key = JSON.stringify([accountId, sessionId, expiresAt, personId, conversationId])
  const [saved, setSaved] = useState<{ key: string; thread: LocalThread }>()
  const list = useRef<HTMLDivElement>(null)
  const thread = saved?.key === key && Date.now() < expiresAt ? saved.thread : undefined
  useLayoutEffect(() => {
    if (thread && list.current) list.current.scrollTop = list.current.scrollHeight
  }, [thread])
  useEffect(() => {
    if (!personId || !(expiresAt > Date.now())) return
    let active = true, generation = 0, timer = 0
    function hide() {
      generation++
      window.clearTimeout(timer)
      setSaved(undefined)
    }
    function invalidate() {
      active = false
      hide()
    }
    async function refresh() {
      hide()
      if (!active || document.visibilityState === 'hidden' || !personId || Date.now() >= expiresAt) return
      const attempt = generation
      const row = await readThread({accountId, sessionId, personId, conversationId})
      if (!active || attempt !== generation || !row) return
      const remaining = Math.min(expiresAt, row.savedAt + 14 * 86400000) - Date.now()
      if (remaining <= 0) return
      setSaved({ key, thread: row })
      timer = window.setTimeout(hide, remaining)
    }
    const reset = ['xijie:offline-home-cleared', 'xijie:reported-message-hidden', 'xijie:consents-changed', 'xijie:private-drafts-erased']
    for (const name of reset) window.addEventListener(name, invalidate)
    document.addEventListener('visibilitychange', refresh)
    void refresh()
    return () => {
      active = false
      window.clearTimeout(timer)
      for (const name of reset) window.removeEventListener(name, invalidate)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [key])
  if (!thread) return children ?? null
  const date = new Intl.DateTimeFormat(lang, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  return <div data-offline-thread className={syncing ? 'absolute inset-0 flex flex-col pt-12' : 'flex flex-col min-h-0 flex-1'}>
    <p className="py-2 text-xs text-center text-ink-soft" role="status">
      {zh ? '本机保存的近期文字' : 'Recent text on this device'} · {date.format(thread.savedAt)}
    </p>
    <div ref={list} className="flex-1 min-h-0 overflow-y-auto scroll-quiet px-4 pb-5 space-y-3">
      {thread.lines.map((line, i) => <div key={line.id}>
        {(i ? line.at - thread.lines[i-1].at > 300000 : Math.abs(thread.savedAt - line.at) > 300000) &&
          <p className="text-center text-xs text-ink-soft py-2">{date.format(line.at)}</p>}
        <div className={line.self ? 'flex justify-end' : 'flex justify-start'}>
          <p dir="auto" className={'chat-message-bubble max-w-[82%] whitespace-pre-wrap [overflow-wrap:anywhere] text-left text-[16px] leading-relaxed px-4 py-2.5 rounded-[20px] ' +
            (line.self ? 'btn-dark rounded-br-md' : 'glass-light text-ink rounded-bl-md')}>{line.text}</p>
        </div>
      </div>)}
    </div>
    {!syncing && <p className="py-3 text-xs text-center text-ink-soft">{connecting
      ? zh ? '正在连接，稍后可查看完整对话。' : 'Connecting to the full conversation…'
      : zh ? '联网后可查看完整对话并发送消息。' : 'Reconnect to see the full conversation and send messages.'}</p>}
  </div>
}
