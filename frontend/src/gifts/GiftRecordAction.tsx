import { useState } from 'react'
import { useFeatureRequest } from '../auth/FeatureConsent'

/** Allow access to the records here. Spending and sending keep their own confirmation. */
export function GiftRecordAction({ code, zh, retry, choosing = false }: { code?: string; zh: boolean; retry: () => void; choosing?: boolean }) {
  const request = useFeatureRequest(code)
  const [saving, setSaving] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const feature = code === 'GIFT_PHOTO_PERMISSION_REQUIRED' ? 'giftPhoto'
    : code === 'GIFT_RETURN_PERMISSION_REQUIRED' ? 'giftReturn'
    : code === 'GIFT_STORAGE_PERMISSION_REQUIRED' || code === 'GIFT_PERMISSION_REQUIRED' ? 'gift' : undefined
  return <button type="button" disabled={saving} className={choosing ? 'gs-primary w-full' : 'min-h-11 px-3 font-semibold text-sky-deep'} onClick={async () => {
    if (saving) return
    setSaving(true); setUnavailable(false)
    try {
      if (!feature || await request(feature, feature === 'gift' ? 'save' : 'review', () => setUnavailable(true))) retry()
    } finally { setSaving(false) }
  }}>
    {saving ? zh ? '正在读取…' : 'Loading…'
      : unavailable && feature === 'gift' ? zh ? '暂时无法连接，点此重试' : 'Connection failed. Retry'
      : feature === 'giftPhoto' ? zh ? '开启旅途留影' : 'Enable journey photos'
      : feature === 'giftReturn' ? zh ? '查看回礼说明' : 'Review return gifts'
      : choosing && feature === 'gift' ? zh ? '保存记录并继续' : 'Save records and continue'
      : feature ? zh ? '保存并查看记录' : 'Save and view records' : zh ? '重试' : 'Retry'}
  </button>
}
