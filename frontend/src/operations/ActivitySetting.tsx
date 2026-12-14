import { useState, useSyncExternalStore } from 'react'
import { Switch } from '../ui'
import { blocked, chooseReporting, observeConsent, permitted } from './consent'

export function ActivitySetting({ accountId, zh, dark }: { accountId?: string; zh: boolean; dark: boolean }) {
  const allowed = useSyncExternalStore(observeConsent, () => permitted(accountId))
  const [error, setError] = useState(false)
  if (blocked()) return <p className="my-3 text-sm">{zh ? '已遵循浏览器的隐私偏好，使用统计已关闭。' : 'Usage analytics are off in accordance with your browser privacy settings.'}</p>
  const label = accountId ? (zh ? '分享使用统计' : 'Share usage analytics') : (zh ? '分享访客使用统计' : 'Share guest usage analytics')
  const scope = accountId
    ? (zh ? '仅此设备上的当前账号。通过登录会话核验并按日去重用户及登录次数。' : 'For this account on this device only. Your session is verified to count distinct users and sign-ins each day.')
    : (zh ? '仅此设备的访客模式，不关联登录账号。' : 'For guest use on this device only, without account credentials.')
  return <section className="my-4 rounded-2xl border border-current/10" data-activity-choice="">
    <Switch label={label} dark={dark} on={allowed} onToggle={() => setError(!chooseReporting(accountId, !allowed))}
      desc={scope + (zh ? '为改善稳定性，发送每日随机标识、活跃情况、平台、版本、渠道和异常类型，保留 30 天。不含对话和回忆。可随时关闭，不影响使用。'
        : ' To improve reliability, we collect a daily random ID, activity, platform, versions, distribution channel and error categories for 30 days. No chats or memories. You can turn this off at any time.')}/>
    {error && <p className="px-4 pb-3 text-sm" role="status">{zh ? '未能保存，请检查浏览器的存储权限。' : 'Could not save. Check your browser storage settings.'}</p>}
  </section>
}
