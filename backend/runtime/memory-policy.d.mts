export type MemoryScopeMode = 'selected'|'all_authorized'
export type MemoryPolicy = {revision:string, model:string, scopeMode:MemoryScopeMode, accounts:string[], dailyLimit:number, dailyTotal:number, activatedAt:number}
export const memoryModels: readonly string[]
export function validTrialAccounts(accounts:unknown):boolean
export function validMemoryScope(policy:unknown):boolean
export function readMemoryPolicy():MemoryPolicy|null
export function memoryAllowed(policy:MemoryPolicy|null,accountId:string):boolean
