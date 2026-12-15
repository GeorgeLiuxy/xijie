import { useEffect, useRef, useState } from 'react'
import { isZh, useI18n } from '../i18n'
import { Sheet } from '../ui'
import { currentPrivacyNotice } from './currentPrivacyNotice'
import { isFreePlayRelease } from '../commerce/freePlay'
import { ActivitySetting } from '../operations/ActivitySetting'

export type LoginDocumentKind = 'terms' | 'privacy' | 'ai'

export function loginDocumentTitle(kind: LoginDocumentKind, zh: boolean) {
  if (kind === 'terms') return zh ? '服务条款' : 'Terms of Service'
  if (kind === 'privacy') return zh ? '隐私政策' : 'Privacy Policy'
  return zh ? 'AI 呈现说明' : 'AI Presence Notice'
}

async function readDocument(kind: 'terms' | 'privacy', locale: 'zh-CN' | 'en', signal: AbortSignal) {
  const options: RequestInit = { signal, mode: 'same-origin', credentials: 'omit', redirect: 'error', cache: 'no-store' }
  // A release can publish the approved, localized terms as a same-origin plain text asset.
  let path = import.meta.env.BASE_URL + 'legal/terms.' + locale + '.txt'
  if (kind === 'privacy') {
    path = (await currentPrivacyNotice(locale, signal)).documentUrl
  }
  const response = await fetch(path, options)
  const mediaType = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase()
  if (kind === 'terms' && (response.status === 404 || response.status === 410)) return null
  // Vite and the production SPA route can return the app shell for a missing file.
  // Other HTML, including a gateway or sign-in page, is a retryable read failure.
  if (kind === 'terms' && response.ok && mediaType === 'text/html') {
    const html = await response.text()
    if (html.includes('<title>西界 · Elynear</title>') && html.includes('<div id="root"></div>')
      && /<script\b[^>]*\bsrc="[^"]*\/(?:src\/main\.tsx|assets\/index-[\w-]+\.js)(?:\?[^"]*)?"/.test(html)) return null
  }
  if (!response.ok || mediaType !== 'text/plain') throw new Error('Document unavailable')
  const body = await response.text()
  if (!body.trim() || body.length > 500000) throw new Error('Invalid document')
  return body
}

type DocumentText = { status: 'loading' | 'missing' | 'retryable' } | { status: 'ready'; body: string; sha256?: string }

export function useLoginDocumentText(kind: 'terms' | 'privacy' | undefined, locale: 'zh-CN' | 'en') {
  const [attempt, setAttempt] = useState(0)
  const [loaded, setLoaded] = useState<{ key: string; result: DocumentText }>()
  const key = JSON.stringify([kind, locale, attempt])
  useEffect(() => {
    if (!kind) return
    const controller = new AbortController()
    const finish = (result: DocumentText) => {
      if (!controller.signal.aborted) setLoaded({ key, result })
    }
    const timer = window.setTimeout(() => {
      finish({ status: 'retryable' })
      controller.abort()
    }, 15000)
    void readDocument(kind, locale, controller.signal)
      .then(async body => {
        if (body === null) return finish({ status: 'missing' })
        if (kind !== 'terms') return finish({ status: 'ready', body })
        const bytes = new TextEncoder().encode(body.replace(/\r\n?/g, '\n'))
        const digest = await crypto.subtle.digest('SHA-256', bytes)
        const sha256 = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
        finish({ status: 'ready', body, sha256 })
      })
      .catch(() => finish({ status: 'retryable' }))
      .finally(() => clearTimeout(timer))
    return () => { clearTimeout(timer); controller.abort() }
  }, [kind, locale, key])
  const result: DocumentText = loaded?.key === key ? loaded.result : { status: 'loading' }
  return { result, retry: () => setAttempt(n => n + 1) }
}

function TermsBody({ body }: { body: string }) {
  const sections = body.split(/\r?\n\r?\n/)
  const headingLine = /^(\d+\. [^\r\n]+)\r?\n([\s\S]*)$/
  const textClass = 'whitespace-pre-wrap text-[15px] leading-relaxed [overflow-wrap:anywhere]'
  if (!sections.some(section => headingLine.test(section))) return <p className={textClass}>{body}</p>
  return <article className={textClass + ' space-y-4'}>
    {sections.map((block, i) => {
      const heading = headingLine.exec(block)
      return heading ? <section key={i}><h3 className="mb-1 font-semibold">{heading[1]}</h3><p>{heading[2]}</p></section> : <p key={i}>{block}</p>
    })}
  </article>
}

function DocumentContent({ kind, document, onGuest }: {
  kind: LoginDocumentKind; document: ReturnType<typeof useLoginDocumentText>; onGuest?: () => void
}) {
  const { t, lang } = useI18n(), zh = isZh(lang)
  const { result, retry } = document
  const content = useRef<HTMLDivElement>(null)
  return <div ref={content} role="region" aria-label={zh ? '文件正文' : 'Document text'} tabIndex={0}>
      {kind === 'terms' && isFreePlayRelease() && <p className="mb-3 font-medium">
        {zh ? '此 Google Play 版本仅供年满 18 岁的用户使用。其他版本的监护人同意条款不适用于此版本。' : 'This Google Play edition is for adults aged 18 or older. Guardian consent for other editions does not grant access to this edition.'}
      </p>}
      {kind === 'ai' ? <p>{t('ai.body')}</p>
        : result.status === 'ready' ? kind === 'terms' ? <TermsBody body={result.body} /> : <p className="whitespace-pre-wrap text-[15px] leading-relaxed [overflow-wrap:anywhere]">{result.body}</p>
        : result.status === 'missing' ? <p role="status">{zh ? '当前版本未提供这份服务条款的正文。' : 'The Terms of Service are unavailable in this version.'}</p>
        : result.status === 'retryable' ? <div><p role="status">{zh ? '暂时无法读取这份文件的正文。' : 'The text of this document is currently unavailable.'}</p>
          <button type="button" onClick={() => { content.current?.focus(); retry() }} className="auth-accent min-h-11 underline">{zh ? '重新读取' : 'Try again'}</button></div>
        : <p role="status">{zh ? '正在读取正文…' : 'Loading document…'}</p>}
      {kind === 'terms' && (result.status === 'missing' || result.status === 'retryable') && onGuest &&
        <button type="button" onClick={onGuest} className="auth-accent min-h-11 underline">{zh ? '暂不登录，先在本机写回忆' : 'Write a memory without signing in'}</button>}
    </div>
}

export function LoginDocument({ kind, terms, dark, onGuest, onClose }: {
  kind: LoginDocumentKind; terms: ReturnType<typeof useLoginDocumentText>; dark: boolean; onGuest?: () => void; onClose: () => void
}) {
  const { lang } = useI18n(), zh = isZh(lang)
  const privacy = useLoginDocumentText(kind === 'privacy' ? kind : undefined, zh ? 'zh-CN' : 'en')
  return <Sheet dark={dark} onClose={onClose} title={loginDocumentTitle(kind, zh)}>
    <DocumentContent kind={kind} document={kind === 'terms' ? terms : privacy} onGuest={onGuest} />
    {import.meta.env.VITE_XIJIE_OPERATIONS_STATS === '1' && kind === 'privacy' && onGuest &&
      <ActivitySetting zh={zh} dark={dark} />}
  </Sheet>
}

type TermsReceipt = {version: string; locale:'zh-CN' | 'en'; sha256:string; submittedAt:string; confirmedAt:string; body:string}

function TermsHistory({sessionId, zh}: {sessionId:string; zh:boolean}) {
  const [rows,setRows] = useState<TermsReceipt[]>()
  const [failed,setFailed] = useState(false)
  const [attempt,setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setFailed(false)
    const timer = window.setTimeout(() => { setFailed(true); controller.abort() }, 15000)
    void (async () => {
      const response = await fetch('/v1/accounts/me/terms-receipts', {credentials:'same-origin', cache:'no-store',
        redirect:'error', signal:controller.signal, headers:{'X-Xijie-Expected-Session':sessionId}})
      if (!response.ok) throw new Error('Terms history unavailable')
      const records = (await response.json()).data
      if (!Array.isArray(records) || !records.every(row => row && typeof row.version === 'string' &&
          ['en','zh-CN'].includes(row.locale) && /^[a-f0-9]{64}$/.test(row.sha256) &&
          typeof row.submittedAt === 'string' && Number.isFinite(Date.parse(row.submittedAt)) &&
          typeof row.confirmedAt === 'string' && Number.isFinite(Date.parse(row.confirmedAt)) &&
          typeof row.body === 'string' && row.body.trim())) throw new Error('Invalid terms history')
      if (!controller.signal.aborted) setRows(records)
    })().catch(() => { if (!controller.signal.aborted) setFailed(true) }).finally(() => clearTimeout(timer))
    return () => { clearTimeout(timer); controller.abort() }
  }, [sessionId,attempt])
  return <section className="my-4">
    <h3 className="font-semibold">{zh ? '本账号同意过的版本' : 'Terms accepted by this account'}</h3>
    {rows ? rows.length ? rows.map(row => <details key={row.sha256} className="my-2">
      <summary>{zh ? '版本 ' : 'Version '}{row.version} · {row.locale === 'en' ? 'English' : '中文'} · {new Date(row.confirmedAt).toLocaleDateString(zh ? 'zh-CN' : 'en')}</summary>
      <p>{zh ? '提交同意' : 'Agreement submitted'} · <time dateTime={row.submittedAt}>{new Date(row.submittedAt).toLocaleString(zh ? 'zh-CN' : 'en')}</time></p>
      <p>{zh ? '登录确认' : 'Sign-in confirmed'} · <time dateTime={row.confirmedAt}>{new Date(row.confirmedAt).toLocaleString(zh ? 'zh-CN' : 'en')}</time></p>
      <TermsBody body={row.body} />
    </details>) : <p>{zh ? '还没有可查的版本回执。早期登录未记录条款版本。' : 'No version receipts are available. Earlier sign-ins did not record the terms version.'}</p>
      : failed ? <div role="status">{zh ? '暂时无法读取同意记录。' : 'Your terms history could not be loaded.'}
        <button className="me-secondary min-h-11" onClick={() => setAttempt(n => n+1)}>{zh ? '重新读取' : 'Try again'}</button></div>
      : <p role="status">{zh ? '正在读取同意记录…' : 'Loading your terms history…'}</p>}
  </section>
}

export function TermsDisclosure({sessionId}: {sessionId?:string}) {
  const { lang } = useI18n(), zh = isZh(lang)
  const [open, setOpen] = useState(false)
  const terms = useLoginDocumentText(open ? 'terms' : undefined, zh ? 'zh-CN' : 'en')
  return <details className="me-rights-disclosure" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{loginDocumentTitle('terms', zh)}</summary>
    {open && sessionId && <TermsHistory key={sessionId} sessionId={sessionId} zh={zh} />}
    {open && sessionId && <h3 className="font-semibold">{zh ? '当前条款' : 'Current terms'}</h3>}
    {open && <DocumentContent kind="terms" document={terms} />}
  </details>
}
