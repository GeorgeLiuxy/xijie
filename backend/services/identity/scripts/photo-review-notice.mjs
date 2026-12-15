// Keep the mandatory-review release independent from the optional private delivery rollout.
const manual = {
  zh: '私人照片的预览与审核\n你可以在本机预览所选照片。预览不代表保存或发送成功。人物照片、私人动态配图、聊天照片和赠礼旅途留影分别需要相应用途的授权。上传后须经人工安全审核，通过后才能正式使用。待审或未通过的照片不会替换已保存的照片，也不影响你导出、删除资料或注销账号。仅获授权的审核人员可在西界受控环境内查看作出判断所需的照片。我们不会把照片送交第三方审核。审核通过不会授予 AI 看图权限，向模型发送照片需要另行授权。',
  en: 'Private photo previews and review\nYou can preview a photo on this device before saving or sending it. Character photos, private post images, chat photos and gift journey captures each require permission for their intended use. Uploaded photos require a manual safety review before use. Pending or rejected photos do not replace saved images or prevent export, deletion or account closure. Authorized reviewers can see only the images needed for the decision in systems controlled by Elynear. We do not send photos to third parties for review. Sending a photo to an AI model requires separate permission.',
}

export function reviewText(mode) {
  if (mode === 'manual') return manual
  if (mode === undefined || mode === 'private') return photoReviewNotice
  throw Error('Unknown photo review mode')
}

// Used for new whole-document publications and the scoped private-photo revision.
export const photoReviewNotice = {
  zh: '私人照片的预览与使用\n你可以在本机预览所选照片。预览不代表保存或发送成功。人物照片、私人动态配图、与虚构人物的聊天照片和赠礼旅途留影分别受原有资料范围与保存授权约束。新提交的私人照片默认在文件校验和处理完成后即可用于原用途，无需人工审核。照片不会向其他用户公开。AI 看图仍需另行授权。\n若某次提交启用了人工审核，页面会显示待审状态，通过后才能正式使用。此前待审或未通过的照片不会自动放行。仅获授权的审核人员可在西界受控环境内查看作出安全判断所需的照片，不会将照片发送给第三方审核。待审或未通过的照片不会替换已保存的照片，也不影响你申请导出、删除资料或注销账号。',
  en: 'Private photo previews and use\nYou can preview a photo on your device before it is saved or sent. Each use retains its own material limits and storage permission. New character photos, private post photos, photos in chats with fictional characters and gift journey captures are available for their intended use after file checks and processing by default, without manual review. Other users cannot see them. AI image processing still requires separate permission.\nIf manual review applies to a submission, the app shows a pending status until a decision is made. Only approved photos can then be used. Earlier pending or rejected photos are not automatically released. Only authorized reviewers may view the photos needed for a safety decision in systems controlled by Elynear. We do not send photos to third parties for review. Pending or rejected photos do not replace saved photos or prevent you from requesting export, deletion or account closure.',
}
