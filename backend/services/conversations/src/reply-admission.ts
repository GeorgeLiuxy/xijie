import { ConversationError } from './contracts.js'
import type { AccountContext } from './dependencies.js'

// These actions create a reply job with no storage-only variant. A private
// text publication alone cannot consume these queues. Existing history and
// replays of accepted commands remain readable under their usual checks.
type Route = 'gatherReplyModelAvailable' | 'storyBranchModelAvailable' | 'photoReplyModelAvailable'

export function replyAdmission(account: AccountContext, route: Route): ConversationError | undefined {
  const production = process.env.NODE_ENV === 'production'
  if (account[route] === false || (production && account[route] !== true)) {
    return new ConversationError(409, 'MODEL_EXECUTION_UNAVAILABLE', 'This reply is temporarily unavailable.')
  }
  if (production && !account.productionModelExecution?.allowed) {
    return new ConversationError(403, 'AI_PERMISSION_REQUIRED', 'Allow production model execution to continue.')
  }
}
