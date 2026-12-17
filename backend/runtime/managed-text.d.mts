export const textModel: 'gpt-5.4-mini'
export type TextPolicy = {revision:string, accounts:string[], model:typeof textModel, dailyLimit:number, dailyTotal:number, activatedAt:number, letterReplyRevision?:string, offlineLifeRevision?:string}
export function readTextPolicy(): TextPolicy | null
export function validScope(scope: Pick<TextPolicy,'accounts'|'dailyLimit'|'dailyTotal'>): boolean
export function textPurposeAllowed(policy: TextPolicy|null, purpose:string):boolean
export function textAllowed(policy: TextPolicy|null, accountId:string, purpose?:string):boolean
