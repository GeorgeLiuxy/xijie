import { useFeatureRequest } from '../auth/FeatureConsent'

/** Allow access to the records here. Spending and sending keep their own confirmation. */
export function GiftRecordAction({ code, zh, retry }: { code?: string; zh: boolean; retry: () => void }) {
  const request = useFeatureRequest(code)
  const feature = code === 'GIFT_PHOTO_PERMISSION_REQUIRED' ? 'giftPhoto'
    : code === 'GIFT_RETURN_PERMISSION_REQUIRED' ? 'giftReturn'
    : code === 'GIFT_STORAGE_PERMISSION_REQUIRED' || code === 'GIFT_PERMISSION_REQUIRED' ? 'gift' : undefined
  return <button type="button" className="min-h-11 px-3" onClick={async () => {
    if (!feature || await request(feature, 'review')) retry()
  }}>
    {feature === 'giftPhoto' ? zh ? '开启旅途留影' : 'Enable journey photos'
      : feature === 'giftReturn' ? zh ? '查看回礼说明' : 'Review return gifts'
      : feature ? zh ? '查看并开启' : 'Review and allow' : zh ? '重试' : 'Retry'}
  </button>
}
