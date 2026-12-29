import { useRef } from 'react'
import { isZh, type Lang } from './i18n'
import { Sheet } from './ui'
import { useNativeBack } from './mobile/back'

// Local, transient help. No location permission, tracking, automated contact
// or claim about the delivery of the message that led the user here.
export function SafetySupport({ lang, onClose, chat = false }: { lang: Lang; onClose: () => void; chat?: boolean }) {
  const zh = isZh(lang)
  const root = useRef<HTMLDivElement>(null)
  useNativeBack(() => { onClose(); return true }, true, 95, root)
  return <div ref={root} className="absolute inset-0 z-[200]">
    <Sheet title={zh ? '先照顾好你自己' : 'Put your safety first'} onClose={onClose}
      footer={<button type="button" onClick={onClose} className="min-h-12 w-full rounded-full btn-dark px-4 text-[15px]">
        {chat ? (zh ? '返回聊天' : 'Return to chat') : (zh ? '返回' : 'Go back')}
      </button>}>
      <div className="space-y-3 text-[15px] leading-relaxed text-ink">
        <p>{zh ? '如果你已经受伤，或担心自己马上会伤害自己，请立即联系当地紧急服务，或请身边的人帮你联系。'
          : 'If you’re hurt or might hurt yourself soon, call local emergency services now.'}</p>
        <p>{zh ? '尽量远离可能伤害自己的物品，去有人的地方。你可以请信任的人来陪你。'
          : 'Move away from anything dangerous. Ask someone you trust to stay with you.'}</p>
        <p className="select-text">{zh ? '如果很难开口，可以直接说“我担心自己会受伤，你现在能来陪我吗？”'
          : 'Try saying “I might hurt myself. Can you stay with me now?”'}</p>
        <p className="text-[13px] text-ink-soft">{zh ? 'AI 无法替你呼救。' : 'AI can’t make the call for you.'}</p>
      </div>
    </Sheet>
  </div>
}
