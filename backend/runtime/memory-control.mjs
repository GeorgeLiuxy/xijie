import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { privateSettings, publishPolicy, serveTextControl } from './text-control.mjs'
import { memoryModels, uuid, validTrialAccounts, validMemoryScope, readMemoryPolicy, memoryAllowed } from './memory-policy.mjs'
import { executeModel, ModelExecutionError } from './model-execution.mjs'

export const serveMemoryControl = serveTextControl
const validKey = key => typeof key === 'string' && /^sk-[a-zA-Z0-9_-]{20,500}$/.test(key)
const empty = () => ({revision:randomUUID(), enabled:false, activatedAt:null, key:null,
  model:memoryModels[0], scopeMode:'selected', accounts:[], trialAccounts:[], dailyLimit:5, dailyTotal:20})
const scopeOf = ({model,scopeMode='selected',accounts,dailyLimit,dailyTotal}) => ({model,scopeMode,accounts:[...accounts],dailyLimit,dailyTotal})
const exactFields = (input,names) => names.length === Object.keys(input).length && names.every(k => Object.hasOwn(input,k))
const validState = state => uuid.test(state.revision) && typeof state.enabled === 'boolean' &&
  validTrialAccounts(state.trialAccounts) && (state.scopeMode !== 'selected' || Array.isArray(state.accounts) &&
    state.accounts.length === state.trialAccounts.length && state.accounts.every((id,i) => id === state.trialAccounts[i])) &&
  (state.enabled ? Number.isSafeInteger(state.activatedAt) && state.activatedAt > 0 : state.activatedAt === null) &&
  (state.key === null ? !state.enabled && state.model === memoryModels[0] && state.scopeMode === 'selected' &&
    Array.isArray(state.accounts) && state.accounts.length === 0 &&
    state.dailyLimit === 5 && state.dailyTotal === 20 : validKey(state.key) && validMemoryScope(state))

export function memoryControl({vault,masterFile,clock=Date.now,policyFile=process.env.ELYNEAR_MEMORY_POLICY_FILE ?? (vault+'.policy')}) {
  if (!isAbsolute(policyFile) || [masterFile,vault].includes(policyFile)) throw Error('Invalid memory policy path')
  publishPolicy(policyFile,null)
  const settings = privateSettings(vault,masterFile,'elynear/automatic-memory/v1')
  let state = settings.load()
  if (!state) { state = empty(); settings.save(state) }
  else {
    if (!Object.hasOwn(state,'scopeMode')) state = {...state,scopeMode:'selected'}
    if (!Object.hasOwn(state,'trialAccounts')) state = {...state,trialAccounts:state.scopeMode==='selected'?state.accounts:[]}
  }
  if (!validState(state)) throw Error('Invalid stored memory configuration')
  let closed = false
  function heartbeat() {
    const policy = !closed && state.enabled ? {...scopeOf(state), activatedAt:state.activatedAt,
      revision:state.revision,timestamp:clock()} : null
    publishPolicy(policyFile,policy)
  }
  function summary() {
    return {...scopeOf(state),trialAccounts:[...state.trialAccounts],revision:state.revision,models:[...memoryModels],enabled:state.enabled,configured:!!state.key}
  }
  function commit(next) {
    publishPolicy(policyFile,null)
    next.revision = randomUUID()
    settings.save(next)
    state = next
    heartbeat()
    return summary()
  }
  async function command(input) {
    if (closed || !input || typeof input !== 'object' || Array.isArray(input)) return {error:'invalid'}
    const {action,revision} = input
    if (action === 'status') return exactFields(input,['action']) ? summary() : {error:'invalid'}
    const fields = ['action','revision']
    if (action === 'configure') {
      fields.push('model','accounts','dailyLimit','dailyTotal')
      if (Object.hasOwn(input,'scopeMode')) fields.push('scopeMode')
      if (Object.hasOwn(input,'key')) fields.push('key')
    }
    if (action === 'enable' && Object.hasOwn(input,'confirmAll')) fields.push('confirmAll')
    if (!exactFields(input,fields)) return {error:'invalid'}
    if (revision !== state.revision) return {error:'stale'}
    switch (action) {
      case 'configure': {
        if (!validMemoryScope(input)) return {error:'scope'}
        const key = Object.hasOwn(input,'key') ? input.key : state.key
        if (!validKey(key)) return {error:'invalidKey'}
        const scope = scopeOf(input)
        const trialAccounts = scope.scopeMode === 'selected' ? scope.accounts : state.trialAccounts
        return commit({...scope,trialAccounts,key,enabled:false,activatedAt:null})
      }
      case 'enable':
        if (!state.key || !validMemoryScope(state)) return {error:'empty'}
        if (state.scopeMode === 'all_authorized' ? input.confirmAll !== true :
            Object.hasOwn(input,'confirmAll') && input.confirmAll !== false) return {error:'scope'}
        return state.enabled ? summary() : commit({...state,enabled:true,activatedAt:clock()})
      case 'pause': return state.enabled ? commit({...state,enabled:false,activatedAt:null}) : summary()
      case 'remove': return commit(empty())
      default: return {error:'invalid'}
    }
  }
  heartbeat()
  return {command, heartbeat, active:() => !closed && state.enabled ? {...scopeOf(state),revision:state.revision,activatedAt:state.activatedAt} : null,
    credentials(accountId,sourceTime) {
      const active = state
      function valid() {
        if (closed || state !== active || !active.enabled || !Number.isFinite(sourceTime) || sourceTime < active.activatedAt) return false
        const live = readMemoryPolicy()
        return live?.revision === active.revision && memoryAllowed(active,accountId) && memoryAllowed(live,accountId)
      }
      if (!valid()) return null
      return {accountId, model:active.model, apiKey:active.key, valid,
        async execute(input,operation) {
          if (input.accountId !== accountId || !valid()) throw new ModelExecutionError('AI_PERMISSION_REQUIRED')
          return executeModel(input,'memories','automatic_memory',async () => {
            if (!valid()) throw new ModelExecutionError('AI_PERMISSION_REQUIRED')
            const value = await operation()
            if (!valid()) throw new ModelExecutionError('AI_PERMISSION_REQUIRED')
            return value
          },{provider:'openai',model:active.model})
        },
      }
    },
    close() { closed = true; heartbeat(); settings.close() },
  }
}
