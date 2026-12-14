export type InteractionPreference = 'listen' | 'ask' | 'brief'
export function interactionPreference(body: string): InteractionPreference | undefined
export function pendingUpdate(body: string): boolean
export function avoidFollowUp(body: string): boolean
