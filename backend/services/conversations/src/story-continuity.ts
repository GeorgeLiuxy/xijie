export type LifeContinuity = { moodQuote?: string; interestQuote?: string }

type ContinuityEvent = {
  worldId?: string
  worldVersion?: number
  occurredAt?: string
  memory: string
  lifeContinuity?: LifeContinuity
}

export function isGroundedLifeContinuity(value: unknown, memory: string): value is LifeContinuity {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const entries = Object.entries(value)
  return entries.length > 0 && entries.every(([key, quote]) =>
    (key === 'moodQuote' || key === 'interestQuote') &&
    typeof quote === 'string' && quote.trim().length > 0 && [...quote].length <= 120 &&
    memory.includes(quote),
  )
}

// An excerpt may name the object of an explicit question elsewhere in the same
// clause. Merely labelling a settled observation as "interestQuote" does not open it again.
export function ongoingLifeCues(cues:LifeContinuity,memory:string):LifeContinuity|undefined {
  const {moodQuote,interestQuote}=cues
  const open=/想知道|想弄清|还想|仍想|好奇|还(?:在)?惦记|放不下|还没(?:弄清|试|看完|听完|想好)|没想明白|尚未|(?:是否|会不会).{0,18}[？?]|\b(?:still curious|curious about|wonder(?:ed|ing)? (?:if|how|why|whether|what)|still wanted|want(?:ed)? to (?:try|learn|find out)|haven't yet|not yet)\b/iu
  const settled=/已经(?:看清|弄清|知道|分清)|很清楚|不再好奇|不想再|终于(?:明白|看清|弄清)|\b(?:no longer (?:curious|interested)|already knew|had figured out)\b/iu
  const unresolved=interestQuote&&memory.split(/[。.!！？?；;，,\n]|但是|不过|\bbut\b/iu)
    .some(clause=>clause.includes(interestQuote.replace(/[。.!！？?；;，,]+$/u,''))&&open.test(clause)&&!settled.test(clause))
  if(!moodQuote&&!unresolved)return
  return {...(moodQuote?{moodQuote}:{}),...(unresolved?{interestQuote}:{})}
}

// The store exposes a mood only on the latest episode, and an interest only on
// the latest episode that changed it. Each excerpt ages from its own source.
export function projectLifeContinuity(
  events: readonly ContinuityEvent[],
  scene: { worldId: string; worldVersion: number },
  asOfMs = Date.now(),
) {
  let mood: {evidence: string; strength: 'fresh' | 'fading'} | undefined
  let interest: {evidence: string; occurredAt: string} | undefined
  let moodDate: string | undefined
  for (const event of events) {
    if (event.worldId !== scene.worldId || event.worldVersion !== scene.worldVersion ||
      !event.occurredAt || !isGroundedLifeContinuity(event.lifeContinuity, event.memory)) continue
    const age = (asOfMs - Date.parse(event.occurredAt)) / 3_600_000
    if (!Number.isFinite(age) || age < 0 || age >= 7 * 24) continue
    const cues = ongoingLifeCues(event.lifeContinuity, event.memory)
    if (cues?.moodQuote && age < 48 && (!moodDate || event.occurredAt > moodDate)) {
      mood = {evidence: cues.moodQuote, strength: age < 24 ? 'fresh' : 'fading'}
      moodDate = event.occurredAt
    }
    if (cues?.interestQuote && (!interest || event.occurredAt > interest.occurredAt)) {
      interest = {evidence: cues.interestQuote, occurredAt: event.occurredAt}
    }
  }
  if (!mood && !interest) return
  return {
    sourceOccurredAt: moodDate ?? interest!.occurredAt,
    ...(mood ? { mood } : {}),
    ...(interest ? {openInterest: {evidence: interest.evidence,
      ...(moodDate && moodDate !== interest.occurredAt ? {sourceOccurredAt: interest.occurredAt} : {})}} : {}),
  }
}
