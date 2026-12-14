import { useEffect, useState, type ComponentType } from 'react'
import { isZh, useI18n } from './i18n'

type PageExit = { onBack: () => void } | { onClose: () => void }

export function deferredPage<Props extends PageExit>(load: () => Promise<ComponentType<Props>>) {
  let resolved: ComponentType<Props> | undefined
  let pending: Promise<ComponentType<Props>> | undefined

  function preload() {
    if (resolved) return Promise.resolve(resolved)
    pending ??= load().then(component => {
      resolved = component
      return component
    }).finally(() => { pending = undefined })
    return pending
  }

  function DeferredPage(props: Props) {
    const { lang } = useI18n()
    const [Page, setPage] = useState(() => resolved)
    const [attempt, setAttempt] = useState(0)
    const [failed, setFailed] = useState(false)
    useEffect(() => {
      if (Page) return
      let current = true
      preload().then(component => { if (current) setPage(() => component) }, () => { if (current) setFailed(true) })
      return () => { current = false }
    }, [attempt, Page])

    if (Page) return <Page {...props} />
    const zh = isZh(lang)
    return <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-canvas text-ink">
      <p role="status">{failed ? (zh ? '页面暂时无法打开。' : 'This page could not be loaded.') : (zh ? '正在打开…' : 'Opening…')}</p>
      <div className="flex flex-wrap justify-center gap-2">
        {failed && <button type="button" className="btn-dark min-h-11 rounded-full px-5" onClick={() => { setFailed(false); setAttempt(value => value + 1) }}>{zh ? '重试' : 'Retry'}</button>}
        {failed && attempt > 0 && <button type="button" className="min-h-11 rounded-full px-4" onClick={() => location.reload()}>{zh ? '重新加载应用' : 'Reload app'}</button>}
        <button type="button" className="min-h-11 rounded-full px-4" onClick={'onBack' in props ? props.onBack : props.onClose}>{zh ? '返回' : 'Back'}</button>
      </div>
    </div>
  }
  return Object.assign(DeferredPage, { preload })
}
