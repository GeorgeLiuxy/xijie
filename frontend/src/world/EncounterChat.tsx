import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { isZh, useI18n, type WorldId } from '../i18n'
import type { ServiceConversation } from '../serviceConversations'
import { storyClient, type EncounterEvent, type StoryContext } from '../serviceStoryControls'
import { encounterPassage } from './encounter-passage'
import { encounterQuestion, selectEncounter, type RecallRequest, type RecallSelection } from './encounter-question'

type Turn = { context: StoryContext; question: string; request: RecallRequest; pinned?: string }
type Result = RecallSelection | {status:'loading'|'failed'}

export function useEncounterChat(service: ServiceConversation | undefined, personId: string | undefined, world: WorldId) {
  const target = service?.personId ?? (service?.target?.kind === 'direct' ? service.target.personId : undefined)
  const unauthorized = useRef(service?.onUnauthorized)
  unauthorized.current = service?.onUnauthorized
  const context = useMemo(() => service && !service.storyBranchId && personId && target === personId
    ? {accountId:service.accountId,sessionId:service.sessionId,personId,onUnauthorized:() => unauthorized.current?.()}
    : undefined, [service?.accountId, service?.sessionId, service?.storyBranchId, personId, target, world])
  const [stored, setTurn] = useState<Turn>()
  useEffect(() => { setTurn(previous => previous?.context === context ? previous : undefined) }, [context])
  const turn = context && stored?.context === context ? stored : undefined
  const [answer, setAnswer] = useState<{turn:Turn; result:Result}>()
  const result: Result = turn && answer?.turn === turn ? answer.result : {status:'loading'}
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    if (!turn) { setAnswer(undefined); return }
    let reading: AbortController | undefined
    const read = async (invalidate = false) => {
      if (reading && !invalidate) return
      reading?.abort()
      if (invalidate) setAnswer({turn,result:{status:'loading'}})
      if (document.hidden) { reading = undefined; return }
      const ctl = new AbortController()
      reading = ctl
      try {
        const rows = await storyClient(turn.context,ctl.signal).encounters()
        if (ctl.signal.aborted) return
        const selection = selectEncounter(rows,world,turn.request,turn.pinned)
        if (selection.status === 'found') turn.pinned = selection.event.id
        setAnswer({turn,result:selection})
      } catch {
        if (!ctl.signal.aborted) setAnswer({turn,result:{status:'failed'}})
      } finally {
        if (reading === ctl) reading = undefined
      }
    }
    const refresh = () => { void read(true) }
    void read()
    const timer = window.setInterval(() => { void read() }, 5000)
    document.addEventListener('visibilitychange',refresh)
    window.addEventListener('focus',refresh)
    window.addEventListener('xijie:encounter-withdrawn',refresh)
    window.addEventListener('xijie:consents-changed',refresh)
    return () => {
      reading?.abort()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange',refresh)
      window.removeEventListener('focus',refresh)
      window.removeEventListener('xijie:encounter-withdrawn',refresh)
      window.removeEventListener('xijie:consents-changed',refresh)
    }
  }, [turn, world, retry])
  return {
    turn, result,
    canAsk: (text: string) => !!context && !!encounterQuestion(text, !!turn),
    ask(text: string): 'pass' | 'wait' | 'accepted' {
      if (!context) return 'pass'
      const request = encounterQuestion(text,!!turn)
      if (!request) return 'pass'
      if (request.kind !== 'recent' && request.kind !== 'oldest') {
        const anchor = turn?.pinned ?? turn?.request.anchor
        if (!anchor && (result.status === 'loading' || result.status === 'failed')) return 'wait'
        // A follow-up on an empty journal cannot acquire a different source on refresh.
        if (anchor) request.anchor = anchor
        else request.emptyJournal = true
      }
      setTurn({context,question:text,request})
      return 'accepted'
    },
    close:() => setTurn(undefined),
    retry:() => setRetry(value => value + 1),
  }
}

const subjects = {
  postcards:['我和一位旅人一起收拾过明信片。','I met a traveler over a handful of postcards. '],
  lantern:['有一回，我和一位旅人停在了同一盏纸灯旁边。','A traveler and I both stopped beside the same paper lantern. '],
  leaves:['有一回，我和一位旅人一起摆弄地上的落叶。','A traveler and I spent a little while arranging fallen leaves. '],
}

function journalReply(turn: Turn, event: EncounterEvent, zh: boolean, worldName: string) {
  const passage = encounterPassage(event, zh ? 'zh' : 'en')
  const moment = passage.moment || passage.reflection
  if (turn.request.kind === 'identity') return zh ? '我知道的是一起做过的那件事。至于那位旅人叫什么，我说不上来。' : 'I can tell you what we did together. Their name, though? I couldn’t tell you.'
  if (turn.request.kind === 'place') return zh ? '那次是在'+worldName+'。' : 'That was in '+worldName+'.'
  if (turn.request.kind === 'initiative') {
    if (!event.social) return zh ? '是谁先提的，我记不准了。' : 'I couldn’t say who suggested it first.'
    const invited = event.social.initiative === event.role
    return zh ? invited ? '是我先开的口。' : '对方先提的。' : invited ? 'I suggested it.' : 'They suggested it.'
  }
  if (turn.request.kind === 'reaction') return passage.ending || moment
  if (turn.request.kind === 'ending') return passage.ending && passage.ending !== moment ? passage.ending : (zh ? '我能想起来的，就到这里了。' : 'That’s as far as I can remember.')
  if (turn.request.kind === 'detail') return zh ? '那一处我记不真切了。' : 'That detail is a little hazy for me.'
  if (turn.request.kind === 'again') return (zh ? '后来还真碰上过。' : 'We did cross paths again. ') + moment
  if (event.repeat && passage.ending !== moment && passage.reflection.endsWith(passage.ending)) return passage.reflection.slice(0,-passage.ending.length).trimEnd()
  return (event.social || event.repeat ? '' : subjects[event.activity][zh ? 0 : 1]) + moment
}

const notices = {
  loading:['正在翻看偶遇手记…','Opening the encounter journal…'],
  failed:['手记暂时打不开。','The journal isn’t available right now.'],
  none:['我手边的手记里，没有这一段。','I can’t find a meeting from then in my journal.'],
  gone:['这段偶遇已经无法回顾。','This encounter is no longer available to revisit.'],
  'no-older':['再往前翻，我手边就没有别的偶遇了。','That’s as far back as my encounter notes go.'],
  'no-later':['我手边的手记里，没找到后来又遇见那位旅人的一段。','I can’t find a later meeting with that traveler in my journal.'],
}

export function EncounterChatTurn({chat}:{chat:ReturnType<typeof useEncounterChat>}) {
  const {lang,t} = useI18n(), zh = isZh(lang)
  const {turn,result} = chat
  const section = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (turn) section.current?.scrollIntoView({block:'nearest'})
  }, [turn, result.status])
  if (!turn) return null
  const event = result.status === 'found' ? result.event : undefined
  return <section ref={section} aria-label={zh?'偶遇手记':'Encounter journal'} className="space-y-2">
    {result.status !== 'gone' && result.status !== 'failed' && result.status !== 'loading' && <p className="chat-message-bubble ml-auto w-fit max-w-[86%] rounded-2xl px-4 py-2.5 text-ink [overflow-wrap:anywhere]" data-direction="outgoing">{turn.question}</p>}
    <div className="chat-message-bubble w-fit max-w-[90%] space-y-1.5 rounded-2xl px-4 py-2.5 text-ink" data-direction="incoming">
      <small className="text-ink-soft">{zh?'偶遇手记':'Encounter journal'}{event && <> · {t('world.'+event.world)} · <time dateTime={event.occurredAt}>{new Date(event.occurredAt).toLocaleDateString(lang)}</time></>}</small>
      <p role="status">{result.status === 'found' ? journalReply(turn,result.event,zh,t('world.'+result.event.world)) : notices[result.status][zh?0:1]}</p>
      <div className="flex gap-4 text-[13px] text-ink-soft">
        {result.status === 'failed' && <button type="button" className="min-h-10 underline" onClick={chat.retry}>{zh?'重试':'Try again'}</button>}
        <button type="button" className="min-h-10 underline" onClick={chat.close}>{zh?'收起手记':'Close journal'}</button>
      </div>
    </div>
  </section>
}
