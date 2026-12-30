import { mediaRoot } from '../worlds'
import { useEffect, useId, useRef, useState, type RefObject } from 'react'
import { CaretDown } from '@phosphor-icons/react'
import { clientInfo, platform } from './platform'
import { reportIssue } from './activity'

type Campaign = {
  id: string
  revision: number
  title: string
  message: string
  image: string
  expiresAt: number
  receipt: string
}

const images = new Set(['tide-sunset', 'courtyard-day', 'isles-night', 'cabin-sunset'])

function valid(value: unknown): value is Campaign {
  if (typeof value !== 'object' || !value) return false
  const c = value as Campaign
  const text = (v: unknown, max: number) => typeof v === 'string' && !!v.trim() && [...v].length <= max
  return typeof c.id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(c.id)
    && Number.isSafeInteger(c.revision) && c.revision > 0
    && Number.isSafeInteger(c.expiresAt) && c.expiresAt > Date.now()
    && typeof c.receipt === 'string' && /^[0-9a-f]{64}$/i.test(c.receipt)
    && text(c.title, 30) && text(c.message, 120) && images.has(c.image)
}

function post(path: 'resolve' | 'impression', body: object, signal: AbortSignal) {
  return fetch('/v1/operations/' + path, {
    method: 'POST', mode: 'same-origin', credentials: 'omit', redirect: 'error',
    referrerPolicy: 'no-referrer', cache: 'no-store', signal,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
}

function useCampaign(locale: 'zh' | 'en') {
  const [campaign, setCampaign] = useState<Campaign | null>(null)
  useEffect(() => {
    let active: AbortController | undefined
    let refresh: number | undefined
    let expiry: number | undefined
    let version: ReturnType<typeof clientInfo> | undefined
    function cancel() {
      active?.abort()
      active = undefined
      clearTimeout(refresh)
      clearTimeout(expiry)
    }
    function suspend() {
      cancel()
      setCampaign(null)
    }
    async function load() {
      const client = platform()
      if (!client || document.hidden || !navigator.onLine) return suspend()
      active?.abort()
      clearTimeout(refresh)
      const controller = new AbortController()
      active = controller
      const timeout = window.setTimeout(() => controller.abort(), 4500)
      let next: Campaign | null = null
      let failed = true
      try {
        const { build } = await (version ??= clientInfo(client))
        if (controller.signal.aborted) return
        const response = await post('resolve', {
          platform: client, webRevision: 'home-1', slot: 'home.recommendation', locale,
          ...(build ? { build } : {}),
        }, controller.signal)
        if (response.ok && response.headers.get('content-type')?.includes('application/json')) {
          const body = await response.text()
          const value = body.length <= 8192 ? JSON.parse(body)?.campaign : undefined
          if (valid(value)) next = value
          failed = value !== null && !next
        }
      } catch { /* An optional recommendation should never block the inbox. */ }
      finally { clearTimeout(timeout) }
      if (controller !== active) return
      if (document.hidden || !navigator.onLine) return suspend()
      if (failed) reportIssue('campaign_fetch')
      clearTimeout(expiry)
      setCampaign(next)
      // Longer campaigns are revalidated by the 30 s poll before this window.
      if (next && next.expiresAt - Date.now() < 60_000) {
        expiry = window.setTimeout(() => setCampaign(null), Math.max(0, next.expiresAt - Date.now()))
      }
      refresh = window.setTimeout(load, 30_000)
    }
    const restore = (event: PageTransitionEvent) => { if (event.persisted) void load() }
    void load()
    window.addEventListener('offline', suspend)
    window.addEventListener('online', load)
    window.addEventListener('pagehide', suspend)
    window.addEventListener('pageshow', restore)
    document.addEventListener('visibilitychange', load)
    return () => {
      cancel()
      window.removeEventListener('offline', suspend)
      window.removeEventListener('online', load)
      window.removeEventListener('pagehide', suspend)
      window.removeEventListener('pageshow', restore)
      document.removeEventListener('visibilitychange', load)
    }
  }, [locale])
  return campaign
}

function Card({ campaign, zh, seen }: { campaign: Campaign; zh: boolean; seen: RefObject<string> }) {
  const [expanded, setExpanded] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const messageId = useId()
  const heading = useRef<HTMLButtonElement>(null)
  const key = campaign.id + ':' + campaign.revision

  useEffect(() => {
    const button = heading.current
    if (!button || !loaded || seen.current === key || typeof IntersectionObserver === 'undefined') return
    let visible = false
    let frame = 0
    function check() {
      cancelAnimationFrame(frame)
      if (!visible || seen.current === key) return
      frame = requestAnimationFrame(() => {
        if (!button?.isConnected || document.hidden || button.closest('[hidden],[inert]') || campaign.expiresAt <= Date.now()) return
        const rect = button.getBoundingClientRect()
        if (!button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))) return
        seen.current = key
        const controller = new AbortController()
        const timer = window.setTimeout(() => controller.abort(), 4500)
        void post('impression', { receipt: campaign.receipt }, controller.signal).catch(() => {}).finally(() => clearTimeout(timer))
      })
    }
    const observer = new IntersectionObserver(entries => {
      visible = entries[entries.length - 1].intersectionRatio >= 0.5
      check()
    }, { threshold: 0.5 })
    observer.observe(button)
    const overlay = new MutationObserver(check)
    // A splash or sheet can be removed without changing the card's intersection.
    for (let p = button.parentElement; p; p = p.parentElement) overlay.observe(p, { childList: true, attributeFilter: ['hidden', 'inert'] })
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      overlay.disconnect()
    }
  }, [campaign, loaded, key, seen])

  return <article className="home-campaign relative isolate mb-2 overflow-hidden rounded-[18px] bg-slate-900 text-white"
    hidden={!loaded} data-campaign-id={campaign.id} data-campaign-revision={campaign.revision}>
    <img src={mediaRoot + 'world-themes/builtin/' + campaign.image + '.webp'} alt=""
      className="pointer-events-none absolute inset-0 -z-20 size-full object-cover" onLoad={() => setLoaded(true)}
      onError={() => { setLoaded(false); reportIssue('campaign_image') }} />
    <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 bg-linear-to-r from-slate-950/80 to-slate-950/50" />
    <button ref={heading} type="button" aria-expanded={expanded} aria-controls={messageId} onClick={() => setExpanded(!expanded)}
      className="flex min-h-[80px] w-full items-center justify-between gap-3 px-4 py-3 text-start focus-visible:outline-offset-[-4px]">
      <span className="min-w-0">
        <span className="block text-xs tracking-wide text-white/90">{zh ? '首页推荐' : 'Featured'}</span>
        <strong className="mt-1 block text-base font-semibold wrap-anywhere">{campaign.title}</strong>
      </span>
      <CaretDown aria-hidden size={18} className={expanded ? 'shrink-0 rotate-180' : 'shrink-0'} />
    </button>
    <p id={messageId} data-campaign-message="" hidden={!expanded}
      className="px-4 pb-4 text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere">{campaign.message}</p>
  </article>
}

function Recommendation({ zh }: { zh: boolean }) {
  const campaign = useCampaign(zh ? 'zh' : 'en')
  const seen = useRef('')
  if (!campaign) return null
  return <Card key={campaign.id + ':' + campaign.revision} campaign={campaign} zh={zh} seen={seen} />
}

export function HomeCampaign({ zh }: { zh: boolean }) {
  return import.meta.env.VITE_XIJIE_CAMPAIGNS === '1' ? <Recommendation key={zh ? 'zh' : 'en'} zh={zh} /> : null
}
