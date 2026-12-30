/** Existing server purposes and pending keys remain stable across both permission interfaces. */
export const consentPurposes = [
  { purpose: 'private_story_storage', authority: 'storyStorage', pending: 'text-storage' },
  { purpose: 'private_photo_storage', authority: 'photoStorage', pending: 'photo-storage' },
  { purpose: 'private_person_photo_storage', authority: 'personPhotoStorage', pending: 'person-photo-storage' },
  { purpose: 'private_person_voice_storage', authority: 'personVoiceStorage', pending: 'person-voice' },
  { purpose: 'virtual_gift_storage', authority: 'giftStorage', pending: 'gift-storage' },
  { purpose: 'gift_delivery_photo_storage', authority: 'giftPhotoStorage', pending: 'gift-photo' },
  { purpose: 'private_letter_storage', authority: 'letterStorage', pending: 'letter-storage' },
  { purpose: 'private_chat_photo_storage', authority: 'chatPhotoStorage', pending: 'chat-photo' },
  { purpose: 'ai_text_processing', authority: 'aiTextProcessing', pending: 'ai-text' },
  { purpose: 'person_gift_returns', authority: 'giftReturns', pending: 'gift-returns' },
  { purpose: 'person_letter_replies', authority: 'letterReplies', pending: 'letter-replies' },
  { purpose: 'person_gather_replies', authority: 'gatherReplies', pending: 'gather-replies' },
  { purpose: 'person_chat_image_replies', authority: 'chatImageReplies', pending: 'chat-image-replies' },
  { purpose: 'person_world_actions', authority: 'worldActionProcessing', pending: 'world-action' },
  { purpose: 'person_story_branches', authority: 'storyBranches', pending: 'story-branches' },
  { purpose: 'person_offline_life', authority: 'offlineLife', pending: 'offline-life' },
  { purpose: 'person_voice_calls', authority: 'voiceCalls', pending: 'voice-calls' },
  { purpose: 'production_model_execution', authority: 'productionModelExecution', pending: 'production-model' },
] as const
// Speech is independent of chat and never part of an older bundled agreement.
export type ProcessingPurpose = (typeof consentPurposes)[number]['purpose'] | 'private_chat_reply_speech'
export type Purpose = 'privacy_notice' | ProcessingPurpose
export const permissionOptions = [...consentPurposes,
  { purpose: 'private_chat_reply_speech', authority: 'chatReplySpeech', pending: 'chat-reply-speech' }] as const

// A feature can request only its listed dependencies. Resolving an intent
// never opts an account into another feature, a purchase, or an OS permission.
export const featureUses = {
  storyAccess: ['private_story_storage'],
  postAccess: ['private_story_storage'],
  letter: ['private_letter_storage'],
  letterAccess: ['private_letter_storage'],
  letterReply: ['private_story_storage', 'private_letter_storage', 'person_letter_replies', 'production_model_execution'],
  gift: ['virtual_gift_storage'],
  giftPhoto: ['virtual_gift_storage', 'gift_delivery_photo_storage'],
  giftReturn: ['virtual_gift_storage', 'person_gift_returns', 'production_model_execution'],
  characterVoice: ['private_story_storage', 'private_person_voice_storage'],
  profilePhoto: ['private_story_storage', 'private_person_photo_storage'],
  chatPhoto: ['private_story_storage', 'private_chat_photo_storage', 'person_chat_image_replies', 'production_model_execution'],
  chatCamera: ['private_story_storage', 'private_chat_photo_storage', 'person_chat_image_replies', 'production_model_execution'],
  speech: ['private_story_storage', 'private_chat_reply_speech', 'production_model_execution'],
  voiceCall: ['private_story_storage', 'person_voice_calls', 'production_model_execution'],
  gather: ['private_story_storage', 'person_gather_replies', 'production_model_execution'],
  memories: ['private_story_storage', 'ai_text_processing', 'production_model_execution'],
  worldAction: ['private_story_storage', 'ai_text_processing', 'person_world_actions', 'production_model_execution'],
  storyBranch: ['private_story_storage', 'ai_text_processing', 'person_story_branches', 'production_model_execution'],
  offlineLife: ['private_story_storage', 'ai_text_processing', 'person_world_actions', 'person_offline_life', 'production_model_execution'],
} as const satisfies Record<string, readonly ProcessingPurpose[]>
export type FeatureUse = keyof typeof featureUses
export const featureAvailability = {
  letterReply: 'letterReplyModelAvailable', chatPhoto: 'photoReplyModelAvailable', chatCamera: 'photoReplyModelAvailable', voiceCall: 'voiceCallModelAvailable',
  gather: 'gatherReplyModelAvailable', worldAction: 'worldActionModelAvailable', storyBranch: 'storyBranchModelAvailable',
  offlineLife: 'offlineLifeModelAvailable', memories: 'memorySuggestionModelAvailable', speech: 'speechModelAvailable',
  giftReturn: 'giftReturnModelAvailable',
} as Partial<Record<FeatureUse, string>>
export const permissionIntentKey = (sessionId: string, purpose: ProcessingPurpose) => {
  const pending = permissionOptions.find(item => item.purpose === purpose)!.pending
  return 'xijie.' + pending + '-permission.intent.' + sessionId
}

// The identity service serves versioned permission documents as complete plain text.
// An HTML fallback or a JSON envelope cannot be shown as the terms of a decision.
export async function readPermissionDocument(response: Response): Promise<string | undefined> {
  const type = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase()
  if (response.status !== 200 || type !== 'text/plain') return
  const text = await response.text()
  if (text.length <= 500_000 && text.trim()) return text
}
