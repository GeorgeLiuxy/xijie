import { useEffect, useState } from 'react'
import { currentPrivacyNotice } from './currentPrivacyNotice'

type Help = { kind: 'contact'; label: string; href: string } | { kind: 'policy'; body: string } | { kind: 'error' }

function publicDomain(host: string) {
  return host.length <= 253 && host.includes('.') && !/^\d+$/.test(host.split('.').at(-1)!) &&
    host.split('.').every(label => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(label)) &&
    !/(?:^|\.)(?:localhost|local|internal|invalid|example|test|home\.arpa|example\.(?:com|org|net))$/i.test(host)
}

function contactLink(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048 || /[\s\x00-\x1f\x7f\\]/.test(value)) throw new Error('Invalid contact')
  if (value.startsWith('https://')) {
    const url = new URL(value)
    if (url.username || url.password || !publicDomain(url.hostname)) throw new Error('Invalid contact URL')
    return url.href
  }
  const email = /^([\w.!#$%&'*+/=?^`{|}~-]{1,64})@([^@/]+)$/i.exec(value)
  if (!email || value.length > 254 || /^\.|\.\.|\.$/.test(email[1]) || /[\s#?:%@/]/.test(email[2])) throw new Error('Invalid email')
  const domain = new URL('https://' + email[2]).hostname
  if (!publicDomain(domain)) throw new Error('Invalid email domain')
  return 'mailto:' + encodeURIComponent(email[1]) + '@' + domain
}

async function readHelp(zh: boolean, signal: AbortSignal): Promise<Help> {
  const notice = await currentPrivacyNotice(zh ? 'zh-CN' : 'en', signal)
  if (notice.publicContact !== undefined) {
    const href = contactLink(notice.publicContact)
    return { kind: 'contact', label: String(notice.publicContact), href }
  }
  // Older releases may publish the operator's contact only in the document.
  const response = await fetch(notice.documentUrl, {
    signal, mode: 'same-origin', credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
  })
  if (!response.ok || response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'text/plain') throw new Error('Policy unavailable')
  const body = await response.text()
  if (!body.trim() || body.length > 500_000) throw new Error('Invalid policy text')
  return { kind: 'policy', body }
}

type HelpMode = 'export' | 'delete' | 'devices' | 'sign-in'

export function VerificationHelp({ zh, mode }: { zh: boolean; mode: HelpMode }) {
  const [open, setOpen] = useState(false)
  return <div>
    <button type="button" aria-expanded={open} className="me-secondary btn-ghost" onClick={() => setOpen(!open)}>
      {mode==='sign-in' ? zh?'联系支持':'Contact support' : zh ? '无法使用这些验证方式？' : 'Can’t use these verification methods?'}
    </button>
    {open && <OperatorContact zh={zh} mode={mode} />}
  </div>
}

// Fetch the published contact anonymously. Never pass a receipt number, a
// signed-in account identifier or a pre-filled message to the destination.
export function OperatorContact({ zh, mode }: { zh:boolean; mode:HelpMode | 'record' }) {
  const [attempt, setAttempt] = useState(0)
  const [help, setHelp] = useState<Help>()
  useEffect(() => {
    setHelp(undefined)
    const controller = new AbortController()
    const timer = window.setTimeout(() => { setHelp({ kind: 'error' }); controller.abort() }, 12_000)
    void readHelp(zh, controller.signal)
      .then(value => { if (!controller.signal.aborted) setHelp(value) })
      .catch(() => { if (!controller.signal.aborted) setHelp({ kind: 'error' }) })
      .finally(() => clearTimeout(timer))
    return () => { clearTimeout(timer); controller.abort() }
  }, [attempt, zh])
  return <div className="mt-2 space-y-2" aria-live="polite">
      {!help && <p role="status">{zh ? '正在查找运营者公布的联系方式…' : 'Looking up the operator’s published contact…'}</p>}
      {help?.kind === 'contact' && <>
        <p>{mode==='record' ? zh?'运营者公布的联系方式':'Published operator contact'
          : mode==='sign-in' ? zh?'你可以通过以下方式获取登录帮助。':'Contact support for help with sign-in.'
          : mode === 'devices' ? zh ? '请联系运营者，询问无法使用原登录方式时如何验证身份和管理登录设备。' : 'Contact the operator for help verifying your identity to manage devices.' : mode === 'export'
          ? zh ? '联系运营者，说明你想导出资料、原验证方式已无法使用，并询问如何核验身份。' : 'Contact the operator to ask how to verify your identity for a data export when your linked sign-in methods are unavailable.'
          : zh ? '联系运营者，说明你想注销账号、原验证方式已无法使用，并询问如何核验身份。' : 'Contact the operator to ask how to verify your identity for account deletion when your linked sign-in methods are unavailable.'}</p>
        <a className="inline-flex min-h-11 max-w-full items-center break-all underline underline-offset-2" href={help.href} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">{help.label}</a>
      </>}
      {help?.kind === 'policy' && <>
        <p>{zh ? '当前版本未提供单独的联系入口。你可以查看隐私政策中的联系方式和资料请求说明。' : 'This version has no separate contact link. Check the privacy policy for contact details and information about data requests.'}</p>
        <details><summary className="min-h-11 cursor-pointer py-2 underline">{zh ? '查看当前隐私政策' : 'Read the current privacy policy'}</summary>
          <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{help.body}</p>
        </details>
      </>}
      {help?.kind === 'error' && <>
        <p role="status">{zh ? '暂时无法读取运营者的联系信息。' : 'The operator’s contact information could not be loaded.'}</p>
        <button type="button" className="me-secondary btn-ghost" onClick={() => { setHelp(undefined); setAttempt(n => n + 1) }}>{zh ? '重新查找联系方式' : 'Retry contact lookup'}</button>
      </>}
  </div>
}
