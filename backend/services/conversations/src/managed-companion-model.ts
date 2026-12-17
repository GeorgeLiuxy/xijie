import {textModel} from '../../../runtime/managed-text.mjs'
import {GenerationError,type ManagedTextModel} from './provider.js'

export type CompanionCredentials = ManagedTextModel & {purpose:string}

// The managed worker never reads the general worker's endpoint, model or API
// key. Check the same credentials again after obtaining the execution lease.
export function companionModel(managed:CompanionCredentials|undefined,purpose:'letter_reply'|'offline_life') {
  if (!managed) return undefined
  const {apiKey,model} = managed
  return {
    baseURL:'https://api.openai.com/v1',model,apiKey,
    check(accountId:string) {
      if (model !== textModel || managed.model !== model || managed.apiKey !== apiKey ||
          managed.purpose !== purpose || managed.valid(accountId) !== true)
        throw new GenerationError('MODEL_EXECUTION_UNAVAILABLE',false,true)
    },
  }
}
