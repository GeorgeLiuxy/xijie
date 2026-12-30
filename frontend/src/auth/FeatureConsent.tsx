import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState } from 'react'
import { useI18n, isZh } from '../i18n'
import { useNativeBack } from '../mobile/back'
import { Sheet } from '../ui'
import { consentBundle, ConsentError, type ConsentSnapshot } from './consentBundle'
import type { FeatureUse } from './consentPurposes'
import { documentTitles, PrivacyStatement } from './PrivacyStatement'

type Bilingual = [string, string]
type Copy = { title: Bilingual; body: Bilingual; allow: Bilingual; resume: Bilingual }
const copy: Record<FeatureUse, Copy> = {
  storyAccess: {
    title: ['查看人物与对话保存范围', 'Review private text storage'],
    body: ['你的账号会私密保存人物资料、对话、珍藏和私人动态中的文字。确认后可以重新读取获准的内容，不会发送草稿，也不会开启 AI 回复或自动记忆。',
      'Your account privately stores character details, conversations, treasures and text in private posts. Allowing this lets you read them again. It won’t send drafts or enable AI replies or automatic memories.'],
    allow: ['同意保存并返回', 'Allow storage and return'], resume: ['返回', 'Return'],
  },
  postAccess: {
    title: ['查看私人动态保存范围', 'Review private post storage'],
    body: ['文字保存包括私人动态、人物资料、对话和珍藏。确认后可重新读取已获准的动态。草稿不会自动发表，也不会开启照片保存或 AI 处理。',
      'Text storage includes private posts, character details, chats and treasures. You can read permitted posts again. Your draft stays unpublished. Photo storage and AI processing are separate choices.'],
    allow: ['同意文字保存并返回', 'Allow text storage and return'], resume: ['返回', 'Return'],
  },
  letter: {
    title: ['把信留在信匣', 'Keep this letter'],
    body: ['原信、收到的回信、时间偏好和已读记录会保存在你的账号里，仅自己可见。这封信只保存，不会请 AI 回信。',
      'Letters, replies, timing and read status stay private to your account. This letter won’t get an AI reply.'],
    allow: ['同意并保存原信', 'Allow and save letter'], resume: ['保存原信', 'Save letter'],
  },
  letterAccess: {
    title: ['打开私人信匣', 'Open your letterbox'],
    body: ['允许在账号里私密保存信件、回信、时间偏好和已读记录，方便随时回看。不会开启 AI 回信。',
      'Keep letters, replies, timing preferences and read status private to your account so you can revisit them. AI replies stay separate.'],
    allow: ['同意并打开信匣', 'Allow and open letterbox'], resume: ['打开信匣', 'Open letterbox'],
  },
  letterReply: {
    title: ['请 TA 回一封信', 'Ask for a reply'],
    body: ['信件、回信、时间偏好和已读记录会保存在你的账号里。OpenAI 会用这封信、必要的人物文字、虚拟世界和最近迁居信息，按你选的时间生成一次回信。不会读取其他信件或聊天。',
      'Letters, replies, timing and read status stay in your account. OpenAI uses this letter, profile details, world and recent moves for one timed reply. Other letters and chats stay out.'],
    allow: ['同意并寄出', 'Allow and send letter'], resume: ['寄出并请 TA 回信', 'Send and request a reply'],
  },
  gift: {
    title: ['使用赠礼和邮资', 'Use gifts and postage'],
    body: ['赠言、寄件、邮资、赠礼券和背包记录会保存在你的账号里，方便查询。不会开启 AI 回礼、寄出礼物、扣邮资或付款。',
      'Your account saves gift notes, deliveries, postage, vouchers and inventory for review. This does not enable AI return gifts, send a gift, spend postage or make a purchase.'],
    allow: ['允许保存赠礼记录', 'Allow gift records'], resume: ['继续挑选', 'Continue browsing'],
  },
  giftPhoto: {
    title: ['保存旅途留影', 'Keep a journey photo'],
    body: ['完整观看后，虚拟场景的留影会随赠礼记录私密保存。重看会替换这次留影，提前退出不会保存。留影不发给 AI。',
      'A full viewing saves the virtual scene privately with your gift record. Replaying replaces the photo. Leaving early saves nothing. Photos are not shared with AI.'],
    allow: ['允许保存留影', 'Allow journey photos'], resume: ['继续观看', 'Continue watching'],
  },
  giftReturn: {
    title: ['让 TA 回礼', 'Allow return gifts'],
    body: ['OpenAI 会根据之后新寄出的礼物、数量、赠言和必要的人物资料生成虚拟回礼。赠礼和资产记录保存在你的账号里。不会付款，也不代你寄送。',
      'OpenAI uses future gifts, quantities, notes and necessary character details to create virtual return gifts. Gift and asset records stay in your account. No purchase or delivery is made for you.'],
    allow: ['允许 AI 回礼', 'Allow AI return gifts'], resume: ['继续', 'Continue'],
  },
  profilePhoto: {
    title: ['保存人物照片', 'Save profile photos'],
    body: ['这张照片会私密保存在人物资料里，仅用于展示，不会交给生成回复的 AI。系统会进行安全审核，获授权的审核人员可按需查看。',
      'Profile photos are saved privately for display. The AI that writes replies won’t receive them. Safety checks apply and authorized reviewers may see the photos when needed.'],
    allow: ['同意并保存照片', 'Allow and save photos'], resume: ['保存照片', 'Save photos'],
  },
  characterVoice: {
    title: ['保存 TA 的原声', 'Keep the original voice'],
    body: ['你选择的录音会私密保存在人物资料里，供你回听。请确认有权保存这段声音。不会交给 AI、克隆声音或用于通话。',
      'The recording is saved privately to the character for playback. Make sure you have permission to keep it. It is never sent to AI, cloned or used in calls.'],
    allow: ['同意并保存录音', 'Allow and save recording'], resume: ['保存录音', 'Save recording'],
  },
  chatPhoto: {
    title: ['发送照片，请 TA 看看', 'Send a photo for an AI reply'],
    body: ['这张照片会在聊天里私密保存，经过安全审核后，OpenAI 会结合必要的人物资料和所在世界生成一次回应。不读取旧聊天，也不会把照片加入长期记忆。',
      'Your photo is saved privately in chat and checked for safety. OpenAI uses it with necessary character and world details for one reply. No previous chats are read or long-term memories added.'],
    allow: ['同意并发送照片', 'Allow and send photo'], resume: ['发送照片', 'Send photo'],
  },
  chatCamera: {
    title: ['拍照发给 TA', 'Take a photo for an AI reply'],
    body: ['相机里确认使用的照片会直接发到聊天并私密保存。安全审核后，OpenAI 会结合必要的人物资料和所在世界生成一次回复。不会读取旧聊天或添加长期记忆。你仍可以在相机里取消。',
      'Confirming a photo in the camera sends it to chat and saves it privately. After a safety check, OpenAI uses the photo, character details and world for one reply. No old chats or long-term memories. You can cancel in the camera.'],
    allow: ['同意并打开相机', 'Allow and open camera'], resume: ['打开相机', 'Open camera'],
  },
  speech: {
    title: ['听 TA 读出这句回应', 'Hear this reply'],
    body: ['只把你选中的这条回应文字交给 OpenAI 合成标准 AI 语音。音频随回应私密保存。不用麦克风或人物原声。',
      'Only the selected reply text goes to OpenAI to generate a standard AI voice. Audio is saved privately with the reply. No microphone or original voice is used.'],
    allow: ['同意并合成朗读', 'Allow and create audio'], resume: ['合成朗读', 'Create audio'],
  },
  voiceCall: {
    title: ['和 TA 语音通话', 'Talk with this character'],
    body: ['接通后，OpenAI 会使用麦克风声音和必要的人物资料生成标准 AI 语音。西界保留通话时间、时长和声音设置，不保存录音或逐字稿。接通和麦克风权限还需你确认。',
      'Once connected, OpenAI uses microphone audio and necessary character details for a standard AI voice. Elynear keeps timing and voice settings, without recordings or transcripts. You still control the microphone and when to connect.'],
    allow: ['同意并继续', 'Allow and continue'], resume: ['继续', 'Continue'],
  },
  gather: {
    title: ['听听大家的回应', 'Get replies in a gathering'],
    body: ['OpenAI 会用这次发言、各自的人物资料、世界和参与过的围坐，生成最多三位人物的回应。如已允许 AI 整理记忆，TA 也可能提及自己的珍藏和记忆。',
      'OpenAI uses your message and each character’s profile, world and previous gatherings for up to three replies. Characters may mention their own memories and treasures if you enabled AI memory processing.'],
    allow: ['同意并发送', 'Allow and send'], resume: ['发送', 'Send'],
  },
  memories: {
    title: ['让 AI 帮忙整理', 'Ask AI to help'],
    body: ['OpenAI 会根据你选择的内容和相关人物资料提出记忆建议。你可以返回自己填写，建议需要你确认才会珍藏。',
      'OpenAI uses the selected material and relevant character details to suggest a memory. You can write it yourself or review the suggestion before saving it.'],
    allow: ['允许并查看建议', 'Allow and see suggestions'], resume: ['查看建议', 'See suggestions'],
  },
  worldAction: {
    title: ['让 TA 在世界里行动', 'Allow virtual actions'],
    body: ['OpenAI 会结合你的请求、人物资料、对话、记忆和所在世界生成有限的虚拟经历。已发生的故事会保存，可影响后续回应。不涉及迁居、赠礼或付款。',
      'OpenAI uses your request, character details, chats, memories and world to create limited virtual experiences. Saved events may inform future replies. Moving, gifts and payments are excluded.'],
    allow: ['允许世界行动', 'Allow virtual actions'], resume: ['继续', 'Continue'],
  },
  storyBranch: {
    title: ['另开一段故事', 'Start another storyline'],
    body: ['OpenAI 会用这个人物获准的资料、珍藏、分支对话和共同经历生成回应。分开后的经历独立保存，不写入主线的长期记忆。',
      'OpenAI uses the character’s permitted profile, treasures, branch chats and shared experiences for replies. New events stay in this branch, outside the main story’s long-term memory.'],
    allow: ['同意并创建故事线', 'Allow and create storyline'], resume: ['创建故事线', 'Create storyline'],
  },
  offlineLife: {
    title: ['你不在时的生活', 'Life while you’re away'],
    body: ['为这位 TA 开启后，OpenAI 可在你离开时使用人物资料、对话、记忆和所在世界，每天最多生成一次虚拟经历，保存在主线。可以单独暂停，不消费资产或代你发消息。',
      'When enabled for this character, OpenAI can use their profile, chats, memories and world while you’re away to add up to one daily event to the main story. You can pause it. No spending or messages on your behalf.'],
    allow: ['同意并为 TA 开启', 'Allow and enable for them'], resume: ['为 TA 开启', 'Enable for them'],
  },
}

function disclosure(feature: FeatureUse, index: 0 | 1, value?: ConsentSnapshot) {
  const missing = value?.documents.filter(d => d.purpose !== 'privacy_notice' && !value.allowed[d.purpose]) ?? []
  const needs = (purpose: string) => missing.some(item => item.purpose === purpose)
  return <>
    <p>{copy[feature].body[index]}</p>
    {value?.previousTextGrant && <p>{index ? 'Your earlier choice doesn’t cover the current scope. The older terms aren’t available to compare. Review the current terms below.'
      : '之前的选择没有涵盖当前范围。这里无法逐条对照旧版，请查看下方现行说明。'}</p>}
    {feature !== 'storyAccess' && feature !== 'postAccess' && needs('private_story_storage') && <p>{index ? 'This also needs private storage of profiles, chats, treasures and post text on your account.' : '这也需要在账号里保存人物资料、对话、珍藏和私人动态的文字。'}</p>}
    {needs('ai_text_processing') && <p>{index ? 'This goes beyond private chat. OpenAI may use profiles, chats and treasures for replies and automatic memories. New or edited treasures may generate private echoes.' : '这项授权超出文字私聊。OpenAI 可使用人物资料、聊天和珍藏生成回复、自动整理记忆。新建或修改的珍藏也可能产生私人回响。'}</p>}
    {needs('person_world_actions') && feature === 'offlineLife' && <p>{copy.worldAction.body[index]}</p>}
    {missing.length > 0 && <p className="text-ink">{index ? 'Allow ' : '这次需要开启'}{missing.map(d => documentTitles[d.purpose][index]).join(index ? ', ' : '、')}{index ? '.' : '。'}</p>}
    <p>{index ? 'Applies to future use. Withdraw in Me → Privacy & AI.' : '本账号下次使用时会沿用你的选择，可在「我 → 隐私与 AI 说明」随时撤回。'}</p>
  </>
}

type Trigger = 'check' | 'review' | 'save'
type Request = (feature: FeatureUse, signal: AbortSignal, mode: Trigger, onSaveUnavailable?: () => void) => Promise<FeatureUse | undefined>
type Prompt = { updated?: boolean; feature: FeatureUse; checking: boolean; finish: (result?: FeatureUse) => void }
export const FeatureRequestContext = createContext<Request | null>(null)

/** Tie each continuation to the originating screen, target and session. */
export function useFeatureRequest(key: string | number | undefined) {
  const request = useContext(FeatureRequestContext)
  const lifetime = useRef<AbortController | null>(null)
  useLayoutEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    return () => { controller.abort(); lifetime.current = null }
  }, [key, request])
  return useCallback((feature: FeatureUse, mode: Trigger = 'check', onSaveUnavailable?: () => void) => {
    const controller = lifetime.current
    if (!controller || !request) return Promise.resolve(undefined)
    return request(feature, controller.signal, mode, onSaveUnavailable)
  }, [request, key])
}

export function useFeaturePrompts(sessionId: string | undefined, onUnauthorized: () => void, night: boolean) {
  const { lang } = useI18n(), i = isZh(lang) ? 0 : 1
  const [prompt, setPrompt] = useState<Prompt>()
  const current = useRef<Prompt | null>(null)
  const refresh = useRef(onUnauthorized)
  refresh.current = onUnauthorized
  const request = useCallback<Request>((feature, signal, mode, onSaveUnavailable) => new Promise(resolve => {
    if (!sessionId || signal.aborted || current.current || document.visibilityState === 'hidden') { resolve(undefined); return }
    const controller = new AbortController()
    const cancel = () => finish()
    const hidden = () => { if (document.visibilityState === 'hidden') cancel() }
    const finish = (result?: FeatureUse) => {
      if (current.current !== task) return
      current.current = null
      controller.abort()
      signal.removeEventListener('abort', cancel)
      document.removeEventListener('visibilitychange', hidden)
      setPrompt(undefined)
      resolve(!signal.aborted && document.visibilityState !== 'hidden' ? result : undefined)
    }
    const review = mode === 'review'
    const save = mode === 'save' && (feature === 'letter' || feature === 'gift')
    const task = { feature, checking: !review, finish }
    current.current = task
    signal.addEventListener('abort', cancel, { once: true })
    document.addEventListener('visibilitychange', hidden)
    if (review) { setPrompt(task); return }
    // A save already has a progress indicator on the initiating control.
    const timer = save ? undefined : window.setTimeout(() => { if (current.current === task) setPrompt(task) }, 450)
    const client = consentBundle({ sessionId, onUnauthorized: () => refresh.current() }, controller.signal, i ? 'en' : 'zh-CN', feature)
    const result = save ? client.saveAsRequested() : client.alreadyAllowed()
    void result.then(allowed => {
      if (current.current !== task) return
      if (allowed) finish(feature)
      else setPrompt({ ...task, checking: false })
    }).catch(error => {
      if (current.current !== task) return
      if (error instanceof ConsentError && error.status === 401) cancel()
      else if (save && onSaveUnavailable && (!(error instanceof ConsentError) || error.status >= 500 || [408, 429].includes(error.status))) {
        // A connection error is not a reason to ask for a new permission.
        cancel()
        onSaveUnavailable()
      } else setPrompt({ ...task, checking: false })
    }).finally(() => window.clearTimeout(timer))
  }), [sessionId, i])
  useLayoutEffect(() => () => current.current?.finish(), [request])
  useNativeBack(() => { current.current?.finish(); return true }, !!prompt, 110)
  const feature = prompt?.feature
  const stop = () => prompt?.finish()
  const sheet = prompt && feature && sessionId && <div className="absolute inset-0 z-[190]">
    <Sheet title={copy[feature].title[i]} dark={night} onClose={stop}
      footer={<button type="button" className="w-full min-h-12 text-sm" onClick={stop}>{i ? 'Not now' : '暂不开启，返回'}</button>}>
      {prompt.checking ? <p role="status">{i ? 'Checking your choices…' : '正在确认你的选择…'}</p>
        : <PrivacyStatement key={feature} scope={feature} sessionId={sessionId} onUnauthorized={() => refresh.current()}
            explanation={value => disclosure(feature, i, value)}
            actionLabel={copy[feature].allow[i]} continuedLabel={copy[feature].resume[i]}
            onChanged={() => { prompt.updated = true }}
            onAgreed={() => {
              // Another device may have completed this review already. The
              // statement re-reads the active scope before continuing.
              if ((feature === 'storyAccess' || feature === 'postAccess') && !prompt.updated)
                window.dispatchEvent(new Event('xijie:consents-changed'))
              prompt.finish(feature)
            }} />}
    </Sheet>
  </div>
  return { request, sheet }
}
