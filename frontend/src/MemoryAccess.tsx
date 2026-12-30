import { isZh, useI18n } from './i18n'
import { useFeatureRequest } from './auth/FeatureConsent'
import type { Person } from './model'

export function MemoryAccess({ person, bookmarks, count }: {
  person: Person
  bookmarks?: boolean
  count?: number
}) {
  const { lang } = useI18n()
  const zh = isZh(lang)
  const review = useFeatureRequest(person.serverId)
  const state = person.memoryReadState
  if (!state || state === 'ready') return null
  const saved = !bookmarks ? '' : count === undefined
    ? zh ? '暂时无法核实本机书签。' : 'Can’t check bookmarks on this device. '
    : count ? zh ? `本机保留了 ${count} 个书签。` : `${count} bookmark${count === 1 ? '' : 's'} saved on this device. `
    : zh ? '本机还没有这位人物的书签。' : 'No bookmarks for this character on this device. '
  const message = state === 'loading' ? (zh ? '正在读取珍藏…' : 'Loading memories…')
    : state === 'permission' ? (zh ? '暂时无法读取珍藏正文，请查看文字保存范围。' : 'To read memories, check your private text storage choices.')
    : state === 'reauth' ? (zh ? '正在核实登录状态。' : 'Checking your sign-in.')
    : state === 'error' ? (zh ? '暂时连不上，恢复连接后会自动更新。' : 'Memories will sync when the connection returns.')
    : (zh ? '这位人物的珍藏暂不可用。' : 'Memories for this character are unavailable.')
  return <div className="my-3 rounded-2xl border border-line px-4 py-3 text-[14px] leading-relaxed text-ink-soft">
    <p role="status" data-memory-state={state}>{saved}{message}</p>
    {state === 'permission' && <button type="button" className="min-h-12 font-medium text-sky-deep" onClick={() => void review('storyAccess', 'review')}>
      {zh ? '查看保存说明' : 'Review storage'}
    </button>}
  </div>
}
