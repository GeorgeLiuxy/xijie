import { createContext, useContext } from 'react'
import type { GiftNotification, GiftService } from '../serviceGifts'
export const GiftServiceContext = createContext<GiftService | undefined>(undefined)
export const useGiftService = () => useContext(GiftServiceContext)
export function giftPhotoMessage(code: string | undefined, zh: boolean) {
  return code === 'MEDIA_REVIEW_PENDING' ? zh ? '留影审核中。你可以继续浏览，审核通过后会自动保存。' : 'You can keep browsing. Your photo will save automatically once approved.'
    : code === 'MEDIA_REVIEW_UNAVAILABLE' ? zh ? '留影安全审核暂时不可用，尚未完成保存。原有留影会保留，请稍后重试。' : 'Photo safety review is unavailable and the save is not complete. Your previous photo is kept; please retry later.'
    : code === 'CONTENT_REJECTED' ? zh ? '这次留影未通过安全审核，未替换原有留影。可以重新观看旅途。' : 'This photo did not pass safety review and has not replaced your previous photo. You can watch the journey again.'
    : code === 'GIFT_PHOTO_PERMISSION_REQUIRED' ? zh ? '可以直接观看旅途。需要留影时可在回执里开启。' : 'You can watch without saving a photo. Turn photos on from the receipt if you like.'
    : code === 'DELIVERY_NOT_ARRIVED' ? zh ? '礼物抵达后，就可以观看这次旅途。' : 'You can watch this journey once the gift has arrived.'
    : code === 'JOURNEY_UNAVAILABLE' ? zh ? '这份礼物的旅途暂时无法观看，请稍后重试。' : 'This gift journey is unavailable. Please try again later.'
    : code === 'VERSION_CONFLICT' ? zh ? '留影已有更新，已保留当前照片。可以重新观看这次旅途。' : 'The photo has changed. The current photo is kept; you can watch the journey again.'
    : code === 'NOT_FOUND' ? zh ? '这份礼物的记录暂时无法读取。' : 'This gift record is unavailable.'
    : code === 'GIFT_STORAGE_PERMISSION_REQUIRED' ? zh ? '请在「我 → 隐私与 AI 说明」查看「虚拟赠礼与资产记录」。' : 'Check Virtual gifts and asset records in Me → Privacy & AI.'
    : zh ? '暂时看不到这次留影是否保存成功。可再点「观看这次旅途」继续，原有留影会保留。' : 'We could not check whether this photo was saved. Select Watch the journey to continue; your previous photo is kept.'
}
export function giftNoticeText(type: GiftNotification['type'], zh: boolean) {
  return type === 'gift_received' ? zh ? '收到一份心意' : 'A gift has arrived for you' : type === 'gift_failed' ? zh ? '礼物投递未完成' : 'Gift delivery was not completed' : zh ? '礼物已抵达' : 'Your gift has arrived'
}
export const giftServiceMessage = (code: string | undefined, zh: boolean, action: 'read' | 'save' = 'read') => code === 'GIFT_RETURN_PERMISSION_REQUIRED'
  ? zh ? '回礼需要单独允许，不影响普通赠礼。' : 'Return gifts are optional. You can still send a regular gift.'
  : code === 'VERSION_CONFLICT' ? zh ? '这份礼物的状态刚刚更新，请刷新后再操作。' : 'This gift’s status has changed. Refresh before trying again.'
  : code === 'NOT_FOUND' ? zh ? '这份礼物的记录暂时无法读取。' : 'This gift record is unavailable.'
  : code === 'GIFT_NOT_DISPLAYABLE' ? zh ? '这份心意可以保存在礼物记录里。' : 'This gift can be kept in your gift records.'
  : code === 'FORBIDDEN' ? zh ? '当前账号无法查看或修改这份礼物，请返回礼物记录。' : 'This account cannot view or change this gift. Return to your gift records.'
  : code === 'GIFT_STORAGE_PERMISSION_REQUIRED' || code === 'GIFT_PERMISSION_REQUIRED'
  ? zh ? '账号会保存赠礼、赠言、背包和邮资记录。这一步不会付款或寄送。' : 'Your account will keep gift notes, deliveries, inventory and postage records. Nothing will be charged or sent.'
  : code === 'AUTHORIZATION_CHANGED' ? zh ? '授权刚有变化，请刷新后再试。' : 'Permissions changed. Refresh and try again.'
  : action === 'save' ? zh ? '暂时看不到这次操作是否保存成功，请重试。' : 'We could not check whether this change was saved. Please retry.'
  : zh ? '礼物和邮资暂时加载不出来，请重试。' : 'Gifts and postage could not be loaded. Please retry.'
