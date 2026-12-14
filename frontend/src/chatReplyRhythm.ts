// Only an explicit blank line in a short conversational reply can mark a pause.
// A paragraph in a letter, quotation or structured answer is still a paragraph.
const composedText = /诗|詞牌|歌词|歌詞|散文|小说|剧本|代码|清单|步骤|分条|列出|列表|翻译|原文|照抄|代写|文案|帮我写|写(?:一?[封段句篇首]|信)|\b(?:poem|poetry|verse|lyrics|prose|script|essay|code|list|steps|translate|translation|verbatim|draft|rewrite|write)\b/iu
const structured = /[\r\n\t`|]|(?:^|\s)(?:[#>*•●▪_-]|\d+[.)、]|[一二三四五六七八九十]+[、.])|https?:\/\/|\*\*|\]\(|[《》「」『』“”"()（）【】\[\]]/u

export function replyParts(text: string, prompt: string) {
  if (!text.includes('\n\n') || [...text].length > 240 || composedText.test(prompt)) return
  const parts = text.split('\n\n')
  if (parts.length > 3) return
  for (const part of parts) {
    // A short nickname like “橘主任” can be part of a sentence.
    const prose = part.replace(/“[\p{L}\p{N} ·]{1,12}”/gu, '')
    if (!part || part.trim() !== part || structured.test(prose) || !/[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(prose) ||
      [...part].length > (/\p{Script=Han}/u.test(part) ? 80 : 120) ||
      /^[,，、:：;；.!?。！？]/u.test(part) || /[,，、:：;；—-]$/u.test(part)) return
  }
  return parts
}

// The whole message is laid out once. Only the later beats fade in. The
// original button, accessible name, message identity and actions never change.
export function revealReply(list: HTMLElement, id: string) {
  if (document.visibilityState !== 'visible' || !document.hasFocus() || list.closest('[hidden], [inert], .calm')) return
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)')
  if (reduce.matches) return
  const row = list.querySelector<HTMLElement>(`[data-server-message-id="${id}"]`)
  if (!row || row.offsetHeight > list.clientHeight - 56) return
  const parts = row.querySelectorAll<HTMLElement>('.chat-reply-part')
  if (parts.length < 2 || !parts[0].animate) return
  if (parts[0].parentElement!.offsetHeight - parts[0].offsetHeight > Math.min(128, list.clientHeight / 3)) return

  const animations: Animation[] = []
  let delay = 0
  for (let i = 1; i < parts.length; i++) {
    const length = [...(parts[i - 1].textContent ?? '')].length
    delay += Math.min(620, 300 + length * 12)
    animations.push(parts[i].animate([{ opacity: 0 }, { opacity: 1 }], {
      delay, duration: 145, easing: 'ease-out', fill: 'backwards',
    }))
  }
  row.dataset.replyPacing = 'true'
  const events = new AbortController()
  const finish = () => {
    if (events.signal.aborted) return
    events.abort()
    for (const animation of animations) animation.cancel()
    delete row.dataset.replyPacing
  }
  const options = { capture: true, passive: true, signal: events.signal }
  for (const name of ['pointerdown', 'touchstart', 'wheel', 'keydown', 'beforeinput', 'input', 'compositionstart', 'click', 'pagehide', 'visibilitychange'])
    window.addEventListener(name, finish, options)
  reduce.addEventListener('change', finish, options)
  void Promise.all(animations.map(animation => animation.finished)).then(finish, finish)
  return finish
}
