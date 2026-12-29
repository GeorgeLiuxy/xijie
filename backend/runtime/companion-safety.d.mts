export const SELF_HARM_SUPPORT_REQUIRED: 'SELF_HARM_SUPPORT_REQUIRED'
export function needsCurrentSelfHarmSupport(text: string): boolean
export function crossesCompanionBoundary(output: string): boolean
export function companionSafetyInstruction(locale?: string): string
export const COMPANION_BOUNDARY: 'COMPANION_BOUNDARY'
export function wantsCompanionPause(text: string): boolean
export function visibleCompanionText(text: string): string
