import {readTextPolicy,textPurposeAllowed,type TextPolicy} from '../../../runtime/managed-text.mjs'
import type {textControl} from '../../../runtime/text-control.mjs'
import {GenerationError} from './provider.js'
import {LetterEngine} from './letter-engine.js'
import {createLetterGenerationProvider} from './letter-provider.js'
import {StoryEngine} from './story-engine.js'
import {createStoryProvider} from './story-provider.js'
import {LETTER_QUEUE,OFFLINE_LIFE_QUEUE,type ConversationQueue} from './queue.js'
import type {ConversationStore} from './store.js'

// A managed text deployment has no general-purpose worker. Never subscribe to
// story branches or run their maintenance as a side effect of daily life.
export function managedCompanions(store:ConversationStore, queue:ConversationQueue,
  control:Pick<ReturnType<typeof textControl>,'credentials'>, fetcher?:typeof fetch) {
  const letters = new LetterEngine(store.letters,{
    async generate(input) {
      const managed=control.credentials(input.accountId,'letter_reply')
      if (!managed) throw new GenerationError('MODEL_EXECUTION_UNAVAILABLE',false,true)
      return createLetterGenerationProvider({managed,fetch:fetcher}).generate(input)
    },
  })
  const life = new StoryEngine(store.stories,{
    async generate(input) {
      const managed=control.credentials(input.accountId,'offline_life')
      if (!managed || input.mode!=='offline') throw new GenerationError('MODEL_EXECUTION_UNAVAILABLE',false,true)
      return createStoryProvider({managed,fetch:fetcher}).generate(input)
    },
  })
  let subscribedLetters=false, subscribedLife=false
  let maintenance:Promise<void>|undefined
  let interruptedLetters=false, interruptedLife=false
  return {
    status() {
      return {
        subscribed:{letter_reply:subscribedLetters,offline_life:subscribedLife},
        interrupted:{letter_reply:interruptedLetters,offline_life:interruptedLife},
      }
    },
    async sync(policy:TextPolicy|null) {
      const wantLetters=textPurposeAllowed(policy,'letter_reply')
      const wantLife=textPurposeAllowed(policy,'offline_life')
      if (wantLetters!==subscribedLetters) {
        if (wantLetters) await queue.workLetters(async id=>{
          if (textPurposeAllowed(readTextPolicy(),'letter_reply')) await letters.run(id)
        })
        else await queue.boss.offWork(LETTER_QUEUE,{wait:false})
        subscribedLetters=wantLetters
      }
      if (wantLife!==subscribedLife) {
        if (wantLife) await queue.workStories(async (mode,id)=>{
          if (mode==='offline' && textPurposeAllowed(readTextPolicy(),'offline_life')) await life.run(mode,id)
        },['offline'])
        else await queue.boss.offWork(OFFLINE_LIFE_QUEUE,{wait:false})
        subscribedLife=wantLife
      }
      // Account and memory checks can outlast a heartbeat. Do not block chat
      // readiness while checking pending letters and due daily plans.
      if (!maintenance && (wantLetters || wantLife)) {
        maintenance=Promise.allSettled([
          wantLetters && store.letters.reconcile(),
          wantLife && store.stories.reconcile(true),
        ]).then(results=>{
          interruptedLetters=results[0].status==='rejected'
          interruptedLife=results[1].status==='rejected'
          if (interruptedLetters || interruptedLife) console.error('Companion queue recovery interrupted.')
        }).finally(()=>{maintenance=undefined})
      }
    },
    stop() {
      letters.stop()
      life.stop()
    },
  }
}
