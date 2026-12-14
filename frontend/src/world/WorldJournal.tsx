import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, BookOpenText, PencilSimpleLine } from '@phosphor-icons/react'
import { Lens } from '../fx'
import { isZh, useI18n } from '../i18n'
import type { Memory, Person } from '../model'
import { I, Sheet } from '../ui'
import { useBrowserBackStep } from '../mobile/back'
import { ContextSheet } from '../mobile/ContextSheet'
import './world-journal.css'

type ReadStory = (person: Person, signal: AbortSignal) => Promise<string>
type JournalProps = {
  residents: Person[]
  initialPerson?: Person
  guest: boolean
  guestReturnLabel?: string
  local: boolean
  readPersonStory?: ReadStory
  onClose: () => void
  onOpenMemory: (person: Person, item: Memory) => void
  onWriteMemory?: (id: number) => void
  onTalk: (id: number) => void
  onSeek: () => void
}

const identity = (person: Person) => JSON.stringify([person.world, person.id, person.serverId])
const hasStory = (person: Person) => typeof person.sourceStory === 'string' && !!person.sourceStory.trim()

/** Stays over the paused scene. Only opening an actual memory changes the world route. */
export function WorldJournal({ residents, initialPerson, guest, guestReturnLabel, local, readPersonStory,
  onClose, onOpenMemory, onWriteMemory, onTalk, onSeek }: JournalProps) {
  const { t, lang } = useI18n()
  const zh = isZh(lang)
  useBrowserBackStep(true)
  const [owner, setOwner] = useState(() => initialPerson && identity(initialPerson))
  const [opening, setOpening] = useState<{ owner: string; version?: number; read?: ReadStory } | null>(null)
  const person = guest ? undefined : residents.find(item => identity(item) === owner)
  const localStory = local && !person?.serverId
  const canRead = person && hasStory(person) && (localStory || (!!person.serverId && !!readPersonStory))
  // Drop an old page synchronously, including when a refresh changes its owner or permissions.
  const reading = opening && canRead && opening.owner === owner &&
    opening.version === person?.serverVersion && opening.read === readPersonStory
  useEffect(() => { if (opening && !reading) setOpening(null) }, [opening, reading])
  if (reading && person) {
    return <StoryPage person={person} read={readPersonStory} local={localStory}
      zh={zh} onIndex={() => setOpening(null)} onClose={onClose} />
  }

  const choosing = !guest && !person && residents.length > 0
  const state = person?.memoryReadState
  const count = person?.memories.length ?? 0
  const title = choosing ? (zh ? '想翻看谁的手记？' : 'Whose journal?')
    : canRead ? (zh ? '手记目录' : 'Journal')
    : person ? `${person.name} · ${zh ? '手记' : 'Journal'}`
    : (zh ? '留在这里的回忆' : 'Memories kept here')
  return <Sheet dark key={owner} onClose={onClose} title={title}>
    <div className="visit-memory-index">
      {choosing ? residents.map(item => <div className="visit-resident" key={identity(item)}>
        <button className="visit-resident-select" onClick={() => setOwner(identity(item))}>
          <Lens world={item.world} avatar={item.avatar} name={item.name} size={40} dark />
          <span><strong>{item.name}</strong><small>{item.relation}</small></span>
          <I.Chevron className="h-4 w-4" />
        </button>
      </div>) : !person ? <div className="visit-sheet-empty">
        <p>{guest ? (zh ? '登录后，可以翻阅你珍藏的回忆。' : 'Sign in to read your saved memories.')
          : (zh ? '这里还没有手记。先找到 TA，再把想留住的回忆珍藏在这里。' : 'This journal is empty. Find someone first, then save a memory together.')}</p>
        <button className="visit-text-action" onClick={onSeek}>
          {guest ? guestReturnLabel || (zh ? '登录后继续' : 'Sign in to continue') : t('atlas.seek')}<ArrowUpRight size={18} />
        </button>
      </div> : <>
        {residents.length > 1 && <button className="journal-owner" onClick={() => setOwner(undefined)}>
          <I.Back className="h-4 w-4" />{zh ? '换个人' : 'Change person'}
        </button>}
        {canRead && <button className="journal-story-link"
          onClick={() => setOpening({ owner: identity(person), version: person.serverVersion, read: readPersonStory })}>
          <BookOpenText size={23} weight="light" aria-hidden="true" />
          <span><strong>{person.name}</strong><small>{zh ? '人物故事' : 'Profile story'}</small></span>
          <span>{zh ? '读原文' : 'Read original'}<I.Chevron className="h-4 w-4" /></span>
        </button>}
        {(state === 'loading' || state === 'error') ? <p role="status" className="visit-sheet-empty">
          {state === 'loading' ? (zh ? '正在读取珍藏…' : 'Loading memories…')
            : (zh ? '珍藏暂时无法读取，稍后会自动重试。' : 'Memories could not be loaded. Retrying shortly.')}
        </p> : (!count || onWriteMemory) && <div className={count ? 'journal-saved' : 'visit-sheet-empty'}>
          {!count && <p>{onWriteMemory ? (zh ? '想留住今天的一件小事吗？' : 'Anything you want to keep from today?')
            : (zh ? `在${person.name}的资料里打开「记忆」，就能写下手记。` : 'Open Memories in the profile to write a journal entry.')}</p>}
          <div className="journal-actions">
            {!!count && <span>{zh ? `珍藏 · ${count}` : `${count} saved`}</span>}
            {onWriteMemory && <button className="visit-text-action journal-write" onClick={() => onWriteMemory(person.id)}>
              <PencilSimpleLine size={17} aria-hidden="true" />{zh ? '写一段手记' : 'Write an entry'}
            </button>}
            {!count && <button className="visit-text-action" onClick={() => onTalk(person.id)}>
              {zh ? '去说说话' : 'Chat'}<ArrowUpRight size={18} />
            </button>}
          </div>
        </div>}
        {person.memories.map(item => <button className="visit-memory-row" key={item.id} onClick={() => onOpenMemory(person, item)}>
          <span>{!onWriteMemory && <small>{person.name}{canRead && (zh ? ' · 珍藏' : ' · Saved memory')}</small>}
            <strong>{item.title}</strong>{localStory && !item.serverId && <p>{item.body}</p>}</span>
          <I.Chevron className="h-4 w-4" />
        </button>)}
      </>}
    </div>
  </Sheet>
}

type Page = { state: 'loading' | 'denied' | 'failed' } | { state: 'ready'; text: string }

function StoryPage({ person, read, local, zh, onIndex, onClose }: {
  person: Person; read?: ReadStory; local: boolean; zh: boolean; onIndex: () => void; onClose: () => void
}) {
  // Clock, portrait and memory updates can all replace the Person object mid-read.
  const target = useRef(person).current
  const [attempt, setAttempt] = useState(0)
  const [page, setPage] = useState<Page>({ state: 'loading' })
  useEffect(() => {
    let cancel: (() => void) | undefined
    function refresh() {
      cancel?.()
      setPage({ state: 'loading' })
      if (document.hidden) return
      if (local && !target.serverId && hasStory(target)) {
        setPage({ state: 'ready', text: target.sourceStory! })
        return
      }
      if (!read || !target.serverId) { setPage({ state: 'denied' }); return }
      const controller = new AbortController()
      const { signal } = controller
      const timer = window.setTimeout(() => {
        controller.abort()
        setPage({ state: 'failed' })
      }, 15000)
      cancel = () => { clearTimeout(timer); controller.abort() }
      async function load(fetchStory: ReadStory) {
        try {
          const text = await fetchStory(target, signal)
          if (!signal.aborted) setPage(typeof text === 'string' && text.trim() ? { state: 'ready', text } : { state: 'failed' })
        } catch (error) {
          if (signal.aborted) return
          const status = (error as { status?: number } | null)?.status
          setPage({ state: status === 401 || status === 403 || status === 404 ? 'denied' : 'failed' })
        } finally { clearTimeout(timer) }
      }
      void load(read)
    }
    refresh()
    document.addEventListener('visibilitychange', refresh)
    return () => { document.removeEventListener('visibilitychange', refresh); cancel?.() }
  }, [attempt, target, local, read])

  const label = zh ? '人物故事原文' : 'Original profile story'
  return <ContextSheet label={`${person.name} · ${label}`} className="visit-story-reader" onClose={onClose} backPriority={45}>
    <div className="journal-page">
      <header>
        <button onClick={onIndex}><I.Back className="h-4 w-4" />{zh ? '手记目录' : 'Journal'}</button>
        <button data-context-close onClick={onClose}>{zh ? '合上' : 'Close'}<I.X className="h-4 w-4" /></button>
      </header>
      <section className="scroll-quiet" tabIndex={0} aria-label={label}>
        <small>{label}</small>
        <h2>{person.name}</h2>
        {page.state === 'ready' ? <p dir="auto">{page.text}</p> : <div role="status">
          {page.state === 'loading' ? (zh ? '正在翻开故事…' : 'Opening the story…')
            : page.state === 'denied' ? (zh ? '这篇故事暂时无法查看。' : 'This story is unavailable.')
            : (zh ? '这次没能打开故事。' : 'Unable to open the story.')}
          {page.state === 'failed' && <button className="visit-text-action" onClick={() => setAttempt(n => n + 1)}>
            {zh ? '再试一次' : 'Try again'}
          </button>}
        </div>}
      </section>
    </div>
  </ContextSheet>
}
