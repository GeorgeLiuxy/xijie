import { useCallback, useEffect, useRef, useState } from 'react'
import { isZh, useI18n } from './i18n'
import { I } from './ui'
import { useBrowserBackStep } from './mobile/back'
import { ContextSheet } from './mobile/ContextSheet'
import { accountCopy, readDevice, type SavedCopy } from './keepsakeSync'

type Props = { accountId: string; sessionId: string; active: Set<string>; onClose: () => void }
type Action = 'save'|'remove'
export function KeepsakeSheet({ accountId, sessionId, active, onClose }: Props) {
  const { lang, t } = useI18n()
  const zh = isZh(lang)
  const title = zh ? '日子与书签' : 'Dates & bookmarks'
  const [copy, setCopy] = useState<SavedCopy>()
  const [device, setDevice] = useState<ReturnType<typeof readDevice>>()
  const [confirm, setConfirm] = useState<Action>()
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef<AbortController | null>(null)
  useBrowserBackStep(true)
  const run = useCallback(async (operation: (signal: AbortSignal) => Promise<string>) => {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    const timeout = window.setTimeout(() => controller.abort(), 15000)
    setBusy(true)
    setConfirm(undefined)
    setMessage('')
    setError('')
    try {
      const result = await operation(controller.signal)
      if (pending.current === controller) {
        try { setDevice(readDevice(accountId)) } catch { setDevice(undefined) }
        setMessage(result)
      }
    } catch (err) {
      if (pending.current !== controller) return
      setCopy(undefined)
      const reason = err instanceof Error ? err.message : ''
      setError(reason === 'changed' ? (zh ? '已在别处更新，请重新读取。' : 'Changes detected. Refresh to continue.')
        : reason === 'directory' ? (zh ? '人物列表已变化，请刷新人物后重试。' : 'Refresh your people before importing.')
        : reason === 'limit' ? (zh ? '最多可备份 256 个日子和 1024 个书签。' : 'A copy can hold up to 256 dates and 1,024 bookmarks.')
        : (zh ? '暂时无法确认结果。请检查网络和本机存储后重新读取。' : 'Could not confirm. Check your connection and storage, then refresh.'))
    } finally {
      clearTimeout(timeout)
      if (pending.current === controller) { pending.current = null; setBusy(false) }
    }
  }, [accountId])
  const refresh = useCallback(() => run(async signal => {
    const data = await accountCopy(sessionId, signal)
    if (!signal.aborted) setCopy(data)
    return ''
  }), [run, sessionId])
  useEffect(() => {
    void refresh()
    return () => { pending.current?.abort(); pending.current = null }
  }, [refresh])

  function save(action: Action) {
    if (!copy) return
    void run(async signal => {
      const data = action === 'remove' ? { custom: [], bookmarks: [] } : device?.current() ? device.data : undefined
      if (!data) throw Error('changed')
      const saved = await accountCopy(sessionId, signal, { version: copy.version, data })
      if (!signal.aborted) setCopy(saved)
      return action === 'remove' ? (zh ? '账号副本已删除，本机内容不变。' : 'Account copy deleted. This device is unchanged.')
        : (zh ? '已保存到账号，可在其他设备导入。' : 'Saved to your account. You can import on another device.')
    })
  }
  const saved = !!(copy?.custom.length || copy?.bookmarks.length)
  const local = !!(device?.data.custom.length || device?.data.bookmarks.length)
  function count(data: SavedCopy | ReturnType<typeof readDevice>['data']) {
    return zh ? data.custom.length + ' 个日子，' + data.bookmarks.length + ' 个书签'
      : 'Dates ' + data.custom.length + ' · Bookmarks ' + data.bookmarks.length
  }
  return <ContextSheet label={title} className="day-editor" onClose={onClose}>
    <header className="dates-header"><h2>{title}</h2><button type="button" data-context-close onClick={onClose} aria-label={t('common.close')}><I.X /></button></header>
    <div className="day-fields keepsake-fields" aria-busy={busy}>
      <p>{zh ? '仅在你点保存时上传自定义日子的名称、日期和关联编号，以及书签编号。不包含聊天、照片或记忆原文。'
        : 'Only custom date labels, dates and related IDs, plus bookmark IDs, are saved. No chats, photos or memory text. No automatic uploads.'}</p>
      {busy && <p role="status">{zh ? '正在处理…' : 'Working…'}</p>}
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {!busy && !copy && <button type="button" onClick={refresh}>{zh ? '重新读取' : 'Refresh'}</button>}
      {!busy && copy && <>
        <p>{zh ? '账号 · ' : 'Account · '}{count(copy)}<br/>
          {device ? (zh ? '本机 · ' : 'Device · ') + count(device.data) : (zh ? '本机存储不可用。' : 'Device storage unavailable.')}</p>
        {confirm ? <>
          <p>{confirm === 'remove' ? (zh ? '删除账号中的全部日子与书签副本？各设备本机内容不变。' : 'Delete the whole account copy? Local items on all devices stay as they are.')
            : (zh ? '用本机内容覆盖账号副本？仅在账号中保存的条目将丢失。' : 'Replace the account copy? Items saved only there will be lost.')}</p>
          <button type="button" className="text-coral" onClick={() => save(confirm)}>{confirm === 'remove' ? (zh ? '确认删除' : 'Confirm deletion') : (zh ? '确认覆盖' : 'Confirm replacement')}</button>
          <button type="button" onClick={() => setConfirm(undefined)}>{zh ? '取消' : 'Cancel'}</button>
        </> : <>
          {saved && device && <>
            <p>{zh ? '导入只补充缺少的条目，会恢复本机已删的条目。已编辑的日子以本机为准。' : 'Import adds missing items, including locally deleted ones. Local edits are kept.'}</p>
            <button type="button" onClick={() => run(async () => {
              const added = device.importCopy(copy, active)
              return zh ? '本机已新增 ' + added + ' 项。' : 'Added to this device · ' + added
            })}>{zh ? '导入到本机' : 'Import to device'}</button>
          </>}
          {!copy.canSave && <p>{zh ? '启用故事存储授权后可保存副本。' : 'Allow story storage to save a copy.'}</p>}
          {local && copy.canSave && <button type="button" className="btn-dark" onClick={() => saved ? setConfirm('save') : save('save')}>
            {zh ? '保存本机副本到账号' : 'Save device copy to account'}</button>}
          {saved && <button type="button" className="text-coral" onClick={() => setConfirm('remove')}>{zh ? '删除账号副本' : 'Delete account copy'}</button>}
        </>}
      </>}
    </div>
  </ContextSheet>
}
