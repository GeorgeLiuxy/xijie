import { consentPurposes, featureAvailability, featureUses, permissionOptions, permissionIntentKey, readPermissionDocument, type FeatureUse, type Purpose, type ProcessingPurpose } from './consentPurposes'

type Policy = { id: string; kind: Purpose; version: number; documentUrl: string; privateFeedProcessingEnabled?: boolean }
type Decision = { policyId: string; version: number; purpose: Purpose; decision: 'acknowledge' | 'grant'; expectedAuthorizationVersion: number; grantScope?: 'direct_chat' }
type Step = { key: string; body: Decision }
type Intent = { signature: string; steps: Step[]; storageOnly?: boolean }
export type ConsentSnapshot = {
  documents: Array<{ purpose: string; text: string }>; allowed: Record<string, boolean>; noticeAcknowledged: boolean; complete: boolean; signature: string
  policies: Record<Purpose, Policy>; versions: Record<Purpose, number>
  directChatModelAvailable?: boolean
  fullTextAllowed?: boolean
  previousTextGrant?: boolean
}
export class ConsentError extends Error { constructor(readonly status: number, readonly code: string) { super(code) } }
type Context = { sessionId: string; onUnauthorized: () => void; onChanged?: () => void }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const natural = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0
export type ConsentScope = 'all' | 'story' | 'personPhotos' | 'postPhotos' | 'directChat' | 'onboarding' | FeatureUse
const policySignature = (purposes: Purpose[], policies: ConsentSnapshot['policies']) =>
  JSON.stringify(purposes.map(purpose => [purpose, policies[purpose]?.id, policies[purpose]?.version]))
const validStep = (step: Step, purposes: Purpose[]) => !!step && uuid.test(step.key) && uuid.test(step.body?.policyId) && natural(step.body.version) && step.body.version > 0
  && natural(step.body.expectedAuthorizationVersion) && purposes.includes(step.body.purpose)
  && step.body.decision === (step.body.purpose === 'privacy_notice' ? 'acknowledge' : 'grant')

/** One explicit agreement, with real per-purpose receipts and resumable operation identities. */
export function consentBundle(context: Context, signal: AbortSignal, locale: 'zh-CN' | 'en', scope: ConsentScope = 'all') {
  if (!uuid.test(context.sessionId)) throw new ConsentError(400, 'INVALID_SESSION')
  const onboarding = scope === 'onboarding'
  const profile = scope === 'story' || scope === 'personPhotos'
  const directChat = scope === 'directChat' || onboarding
  const feature = Object.prototype.hasOwnProperty.call(featureUses, scope) ? scope as FeatureUse : undefined
  const uses: readonly ProcessingPurpose[] = feature ? featureUses[feature] : []
  const requestedFor = (production: boolean, includeChat = true) => feature
    ? permissionOptions.filter(({ purpose }) => uses.includes(purpose) && (production || purpose !== 'production_model_execution'))
    : consentPurposes.filter(({ purpose }) => {
        if (scope === 'all') return true
        if (scope === 'postPhotos') return purpose === 'private_photo_storage'
        if (purpose === 'private_story_storage') return scope !== 'directChat'
        if (purpose === 'private_person_photo_storage') return scope === 'personPhotos'
        return directChat && includeChat && (purpose === 'ai_text_processing' || production && purpose === 'production_model_execution')
      })
  const permitted: Purpose[] = ['privacy_notice', ...requestedFor(true).map(item => item.purpose)]
  const storageKey = 'xijie.consent-bundle.intent.' + context.sessionId + (scope === 'all' ? '' : '.' + scope)
  const displayed = new WeakSet<ConsentSnapshot>()
  // The storage controls name the precise outcome before the user taps.
  // Only a new, single-purpose save can use that action as the decision.
  // Never extend it to a notice, an AI service, sharing or device access.
  const savePurpose = scope === 'letter' ? 'private_letter_storage' : scope === 'gift' ? 'virtual_gift_storage' : undefined
  const firstSave = new WeakSet<ConsentSnapshot>()
  // A new letter or gift record cannot take away an existing conversation.
  // Keep that distinction local to a completed, verified grant. A resumed
  // intent, change of notice, renewal or withdrawal still resets the cache.
  const chatAccess = new WeakMap<ConsentSnapshot, string>()
  // The policy index and account decisions are always fetched afresh. Only immutable, versioned
  // document text is reused while this session’s action sheet is open.
  const readDocuments = new Map<string, string>()
  let intent: Intent | undefined, writing = false, unauthorizedNotified = false
  try {
    const value = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null') as Intent | null
    if (value && typeof value.signature === 'string' && value.signature.length < 12000 && Array.isArray(value.steps) && value.steps.length <= permitted.length
      && value.steps.every(step => validStep(step, permitted) && step.body.grantScope === (directChat && step.body.purpose === 'ai_text_processing' ? 'direct_chat' : undefined))
      && (!onboarding || typeof value.storageOnly === 'boolean' && value.steps.every(step => step.body.expectedAuthorizationVersion === 0
        && (!value.storageOnly || step.body.purpose === 'privacy_notice' || step.body.purpose === 'private_story_storage')))
      && new Set(value.steps.map(step => step.body.purpose)).size === value.steps.length) intent = value
  } catch { /* Local data never establishes a grant. */ }
  const remember = (value?: Intent) => {
    if (value) sessionStorage.setItem(storageKey, JSON.stringify(value))
    else sessionStorage.removeItem(storageKey)
    intent = value
  }
  async function request(path: string, init?: RequestInit) {
    signal.throwIfAborted()
    const headers = new Headers(init?.headers); headers.set('X-Xijie-Expected-Session', context.sessionId)
    const response = await fetch(path, { ...init, headers, signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]), credentials: 'same-origin', cache: 'no-store' })
    signal.throwIfAborted()
    if (!response.ok) {
      let code = 'CONSENT_REQUEST_FAILED'
      try { const value = (await response.json()).error?.code; if (typeof value === 'string' && /^[A-Z][A-Z0-9_]{1,79}$/.test(value)) code = value } catch { /* Keep only a bounded error code. */ }
      signal.throwIfAborted()
      if (response.status === 401 && !unauthorizedNotified) { unauthorizedNotified = true; context.onUnauthorized() }
      throw new ConsentError(response.status, code)
    }
    return response
  }
  async function isFirstUse(): Promise<boolean> {
    if (!onboarding) return false
    const { data, meta } = await (await request('/v1/accounts/me/consents?limit=1')).json()
    signal.throwIfAborted()
    const versions = meta?.currentAuthorizationVersions, decisions = meta?.currentDecisions
    if (!Array.isArray(data) || !versions || typeof versions !== 'object' || Array.isArray(versions)
      || !decisions || typeof decisions !== 'object' || Array.isArray(decisions)) throw new ConsentError(502, 'INVALID_RESPONSE')
    // A lost receipt may already have placed one or more decisions in the history.
    return !!intent || data.length === 0 && Object.keys(decisions).length === 0
      && versions.privacy_notice === 0 && versions.private_story_storage === 0 && versions.ai_text_processing === 0
      && Object.values(versions).every(version => version === 0)
  }
  // Fast, read-only check for an action initiated by the account holder.
  // The feature endpoint still enforces the live authorization on every use.
  async function alreadyAllowed(): Promise<boolean> {
    if (!feature || intent) return false
    const { data, meta } = await (await request('/v1/accounts/me/consents?limit=1')).json()
    signal.throwIfAborted()
    if (!Array.isArray(data) || meta?.currentDecisions?.privacy_notice !== 'acknowledge'
      || !natural(meta.currentAuthorizationVersions?.privacy_notice) || !meta.currentAuthorizationVersions.privacy_notice) return false
    if (uses.includes('production_model_execution') && typeof meta.requiresProductionModelConsent !== 'boolean') return false
    const availability = featureAvailability[feature]
    if (availability && meta[availability] !== undefined && meta[availability] !== true) return false
    return requestedFor(meta.requiresProductionModelConsent === true).every(({ purpose, authority }) => {
      const state = meta[authority], version = meta.currentAuthorizationVersions[purpose]
      if (scope === 'postAccess' && purpose === 'private_story_storage' && state?.privateFeedAllowed !== true) return false
      return natural(version) && version > 0 && meta.currentDecisions[purpose] === 'grant' && state?.allowed === true
        && state.authorizationVersion === version && !sessionStorage.getItem(permissionIntentKey(context.sessionId, purpose))
    })
  }
  async function load(storageOnly = false): Promise<ConsentSnapshot> {
    const [policyResponse, consentResponse] = await Promise.all([request('/v1/policies/current?locale=' + locale), request('/v1/accounts/me/consents?limit=1')])
    const policies = (await policyResponse.json()).data as Policy[]
    const meta = (await consentResponse.json()).meta as Record<string, any>
    if (!Array.isArray(policies) || !meta?.currentAuthorizationVersions || !meta.currentDecisions) throw new ConsentError(502, 'INVALID_RESPONSE')
    if (feature) {
      const availability = featureAvailability[feature]
      if (availability && meta[availability] === false) throw new ConsentError(503, 'FEATURE_UNAVAILABLE')
      if ((availability && meta[availability] !== undefined && typeof meta[availability] !== 'boolean')
        || (uses.includes('production_model_execution') && typeof meta.requiresProductionModelConsent !== 'boolean'))
        throw new ConsentError(502, 'INVALID_RESPONSE')
    }
    // A post photo flow must never renew a changed privacy notice or text storage implicitly.
    if (scope === 'postPhotos' && (meta.storyStorage?.allowed !== true || meta.storyStorage.privateFeedAllowed !== true
      || meta.currentDecisions.privacy_notice !== 'acknowledge' || !(meta.currentAuthorizationVersions.privacy_notice > 0)))
      throw new ConsentError(409, 'POST_STORAGE_REQUIRED')
    if (scope === 'directChat') {
      if (typeof meta.requiresProductionModelConsent !== 'boolean' || !meta.directTextProcessing) throw new ConsentError(409, 'DIRECT_CHAT_SCOPE_UNSUPPORTED')
      if (meta.directChatModelAvailable !== undefined && typeof meta.directChatModelAvailable !== 'boolean') throw new ConsentError(502, 'INVALID_RESPONSE')
      if (meta.storyStorage?.allowed !== true) throw new ConsentError(409, 'DIRECT_CHAT_STORAGE_REQUIRED')
    }
    // A first sign-in may precede both the storage grant and the rollout of private chat.
    // Only offer a private chat choice if this account can use it and the server supports its exact scope.
    const offerChat = !onboarding || !storageOnly && meta.directChatModelAvailable === true
      && typeof meta.requiresProductionModelConsent === 'boolean' && !!meta.directTextProcessing
    const requested = requestedFor(meta.requiresProductionModelConsent === true, offerChat)
    const purposes: Purpose[] = ['privacy_notice', ...requested.map(item => item.purpose)]
    const selected = {} as Record<Purpose, Policy>, versions = {} as Record<Purpose, number>, allowed: Record<string, boolean> = {}
    for (const purpose of purposes) {
      const matches = policies.filter(item => item.kind === purpose), policy = matches[0], counter = meta.currentAuthorizationVersions[purpose]
      if (matches.length !== 1 || !uuid.test(policy?.id) || !natural(policy.version) || policy.version === 0 || !natural(counter)
        || policy.privateFeedProcessingEnabled !== undefined && typeof policy.privateFeedProcessingEnabled !== 'boolean'
        || policy.documentUrl !== '/v1/policies/' + policy.id + '/' + policy.version + '?locale=' + locale) throw new ConsentError(502, 'INVALID_RESPONSE')
      selected[purpose] = policy; versions[purpose] = counter
      if (purpose !== 'privacy_notice') {
        const definition = permissionOptions.find(item => item.purpose === purpose)!
        const authority = directChat && purpose === 'ai_text_processing' ? meta.directTextProcessing : meta[definition.authority]
        if (typeof authority?.allowed !== 'boolean' || !natural(authority.authorizationVersion) || authority.authorizationVersion !== counter
          || authority.allowed && (counter === 0 || meta.currentDecisions[purpose] !== 'grant')) throw new ConsentError(502, 'INVALID_RESPONSE')
        allowed[purpose] = authority.allowed
          && (purpose !== 'private_story_storage' || (!!feature && scope !== 'postAccess') || authority.privateFeedAllowed === true)
          && (directChat || purpose !== 'ai_text_processing' || policy.privateFeedProcessingEnabled !== true || authority.privateFeedProcessingAllowed === true)
      }
    }
    const documents = await Promise.all(purposes.map(async purpose => {
      const url = selected[purpose].documentUrl
      const text = readDocuments.get(url) ?? await readPermissionDocument(await request(url))
      if (!text) throw new ConsentError(502, 'INVALID_RESPONSE')
      if (feature || directChat || scope === 'story' || scope === 'personPhotos') readDocuments.set(url, text)
      return { purpose, text }
    }))
    signal.throwIfAborted()
    const noticeAcknowledged = meta.currentDecisions.privacy_notice === 'acknowledge' && versions.privacy_notice > 0
    const signature = policySignature(purposes, selected)
    const snapshot: ConsentSnapshot = { documents, allowed, noticeAcknowledged, complete: noticeAcknowledged && requested.every(item => allowed[item.purpose]), signature, policies: selected, versions,
      ...((scope === 'storyAccess' || scope === 'postAccess') && !allowed.private_story_storage
        && versions.private_story_storage > 0 && meta.currentDecisions.private_story_storage === 'grant' ? { previousTextGrant:true } : {}),
      ...(directChat ? { directChatModelAvailable: onboarding ? offerChat : meta.directChatModelAvailable, fullTextAllowed: meta.aiTextProcessing?.allowed === true } : {}) }
    // An unresolved earlier withdrawal can still change a currently allowed purpose.
    if (legacyIntents(snapshot).some(item => item.steps.some(step => step.body.expectedAuthorizationVersion === versions[step.body.purpose]
      && step.body.policyId === selected[step.body.purpose].id && step.body.version === selected[step.body.purpose].version))) snapshot.complete = false
    if (savePurpose && requested.length === 1 && requested[0].purpose === savePurpose && noticeAcknowledged
      && versions[savePurpose] === 0 && !Object.prototype.hasOwnProperty.call(meta.currentDecisions, savePurpose)
      && !intent && !legacyIntents(snapshot).length) firstSave.add(snapshot)
    if (noticeAcknowledged && (feature === 'letter' || feature === 'letterReply' || feature === 'gift')) {
      const storage = meta.storyStorage, text = meta.aiTextProcessing, direct = meta.directTextProcessing
      const versions = meta.currentAuthorizationVersions
      if (storage?.allowed === true && storage.authorizationVersion === versions.private_story_storage
        && natural(storage.authorizationVersion) && storage.authorizationVersion > 0 && meta.currentDecisions.private_story_storage === 'grant'
        && natural(versions.ai_text_processing) && text?.authorizationVersion === versions.ai_text_processing
        && direct?.authorizationVersion === versions.ai_text_processing && typeof text.allowed === 'boolean' && typeof direct.allowed === 'boolean') {
        chatAccess.set(snapshot, JSON.stringify([versions.privacy_notice, storage.authorizationVersion, storage.privateFeedAllowed,
          versions.ai_text_processing, text.allowed, direct.allowed]))
      }
    }
    if (feature || profile || onboarding || scope === 'postPhotos') displayed.add(snapshot)
    return snapshot
  }
  function legacyIntents(snapshot: ConsentSnapshot) {
    const pending: Array<{ purpose: ProcessingPurpose; key: string; steps: Array<{ body: { purpose: Purpose; expectedAuthorizationVersion: number; policyId: string; version: number } }> }> = []
    for (const { purpose } of permissionOptions) {
      if (!snapshot.policies[purpose]) continue
      try {
        const key = permissionIntentKey(context.sessionId, purpose), value = JSON.parse(sessionStorage.getItem(key) ?? 'null')
        if (value && ['grant', 'revoke'].includes(value.decision) && Array.isArray(value.steps) && value.steps.length > 0 && value.steps.length <= 2
          && value.steps.every((step: Step) => uuid.test(step.key) && uuid.test(step.body?.policyId) && natural(step.body.version) && step.body.version > 0
            && natural(step.body.expectedAuthorizationVersion) && (step.body.purpose === purpose && step.body.decision === value.decision || step.body.purpose === 'privacy_notice' && step.body.decision === 'acknowledge')))
          pending.push({ purpose, key, steps: value.steps })
      } catch { /* Malformed untrusted data cannot create a write. */ }
    }
    return pending
  }
  function clearSuperseded(snapshot: ConsentSnapshot) {
    for (const old of legacyIntents(snapshot)) if (old.steps.every(step => snapshot.versions[step.body.purpose] > step.body.expectedAuthorizationVersion)) sessionStorage.removeItem(old.key)
  }
  async function execute(previousChatAccess?: string): Promise<ConsentSnapshot> {
    if (!intent) throw new ConsentError(409, 'CONSENT_INTENT_MISSING')
    try {
      while (intent.steps.length) {
        const step = intent.steps[0]
        const result = (await (await request('/v1/accounts/me/consents', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': step.key }, body: JSON.stringify(step.body) })).json()).data
        signal.throwIfAborted()
        if (!result || !uuid.test(result.id) || result.purpose !== step.body.purpose || result.decision !== step.body.decision
          || step.body.grantScope !== undefined && result.grantScope !== step.body.grantScope
          || result.authorizationVersion !== step.body.expectedAuthorizationVersion + 1) throw new ConsentError(502, 'INVALID_RESPONSE')
        remember({ ...intent, steps: intent.steps.slice(1) })
      }
      const snapshot = await load(onboarding && intent.storageOnly)
      if (snapshot.signature !== intent.signature || !snapshot.complete) {
        remember(); throw new ConsentError(412, 'CONSENT_CHANGED')
      }
      clearSuperseded(snapshot); remember()
      const retainChatCache = !!previousChatAccess && previousChatAccess === chatAccess.get(snapshot)
      context.onChanged?.()
      window.dispatchEvent(Object.assign(new Event('xijie:consents-changed'), { featureGranted: feature, retainChatCache, confirmedChange: !retainChatCache }))
      return snapshot
    } catch (error) {
      if (error instanceof ConsentError && error.status >= 400 && error.status < 500) remember()
      throw error
    }
  }
  const exclusive = async (run: () => Promise<ConsentSnapshot>) => {
    if (writing) throw new ConsentError(409, 'CONSENT_BUSY')
    writing = true
    try { return await run() } finally { writing = false }
  }
  // The welcome flow can fill missing decisions, never renew an expired policy or reverse a withdrawal.
  function previousDecisionChanged(snapshot: ConsentSnapshot) {
    return onboarding && Object.entries(snapshot.versions).some(([purpose, version]) =>
      version > 0 && !(purpose === 'privacy_notice' ? snapshot.noticeAcknowledged : snapshot.allowed[purpose]))
  }
  const grant = (shown: ConsentSnapshot, storageOnly: boolean, saving = false) => exclusive(async () => {
      if (intent) throw new ConsentError(409, 'CONSENT_PENDING')
      if (!shown || storageOnly && !onboarding || (feature || profile || onboarding || scope === 'postPhotos') && !displayed.has(shown)) throw new ConsentError(412, 'CONSENT_CHANGED')
      const current = await load(storageOnly)
      if (saving && (!firstSave.has(shown) || !firstSave.has(current))) throw new ConsentError(412, 'CONSENT_CHANGED')
      if (scope === 'directChat' && (current.directChatModelAvailable === false || shown.directChatModelAvailable === false)) throw new ConsentError(503, 'DIRECT_CHAT_MODEL_UNAVAILABLE')
      const reviewed = storageOnly ? policySignature(['privacy_notice', 'private_story_storage'], shown.policies) : shown.signature
      if (current.signature !== reviewed || previousDecisionChanged(current)) throw new ConsentError(412, 'CONSENT_CHANGED')
      if ((feature || profile || directChat || scope === 'postPhotos') && Object.entries(current.versions).some(([purpose, version]) =>
          shown.versions[purpose as Purpose] !== version ||
          (purpose === 'privacy_notice' ? shown.noticeAcknowledged !== current.noticeAcknowledged : shown.allowed[purpose] !== current.allowed[purpose])))
        throw new ConsentError(412, 'CONSENT_CHANGED')
      const old = legacyIntents(current)
      if ((feature || profile) && old.some(item => item.steps.some(step => step.body.expectedAuthorizationVersion === current.versions[step.body.purpose])))
        throw new ConsentError(409, 'FEATURE_PENDING_PERMISSION')
      if (scope === 'postPhotos' && old.some(item => item.steps.some(step => step.body.expectedAuthorizationVersion === current.versions[step.body.purpose])))
        throw new ConsentError(409, 'POST_PHOTO_PENDING_PERMISSION')
      if (onboarding && old.some(item => item.steps.some(step => step.body.expectedAuthorizationVersion === current.versions[step.body.purpose])))
        throw new ConsentError(409, 'DIRECT_CHAT_PENDING_PERMISSION')
      if (directChat && old.some(item => current.allowed[item.purpose] && item.steps.some(step =>
          step.body.expectedAuthorizationVersion === current.versions[step.body.purpose]))) throw new ConsentError(409, 'DIRECT_CHAT_PENDING_PERMISSION')
      // A still-pending old notice write must not invalidate a newly completed agreement later.
      const pendingNotice = old.some(item => item.steps.some(step => step.body.purpose === 'privacy_notice' && step.body.expectedAuthorizationVersion === current.versions.privacy_notice
        && step.body.policyId === current.policies.privacy_notice.id && step.body.version === current.policies.privacy_notice.version))
      const acknowledge = !current.noticeAcknowledged || pendingNotice
      const step = (purpose: Purpose): Step => ({ key: crypto.randomUUID(), body: { purpose, policyId: current.policies[purpose].id, version: current.policies[purpose].version,
        decision: purpose === 'privacy_notice' ? 'acknowledge' : 'grant', expectedAuthorizationVersion: current.versions[purpose],
        ...(directChat && purpose === 'ai_text_processing' ? {grantScope: 'direct_chat' as const} : {}) } })
      const requested = permissionOptions.filter(item => current.policies[item.purpose])
      const steps = [...(acknowledge ? [step('privacy_notice')] : []), ...requested.filter(item => acknowledge || !current.allowed[item.purpose]
        || old.some(value => value.purpose === item.purpose && value.steps.some(v => v.body.purpose === item.purpose && v.body.expectedAuthorizationVersion === current.versions[item.purpose]
          && v.body.policyId === current.policies[item.purpose].id && v.body.version === current.policies[item.purpose].version))).map(item => step(item.purpose))]
      if (!steps.length) { clearSuperseded(current); return current }
      remember({ signature: current.signature, steps, ...(onboarding ? { storageOnly } : {}) })
      const firstGrants = steps.every(({ body }) => body.decision === 'grant' && body.expectedAuthorizationVersion === 0
        && ['private_letter_storage', 'virtual_gift_storage', 'person_letter_replies', 'production_model_execution'].includes(body.purpose))
      return execute(firstGrants ? chatAccess.get(current) : undefined)
    })
  return {
    isFirstUse,
    alreadyAllowed,
    // Called only by an explicit save button with its scope disclosed inline.
    // If anything changed or was withdrawn, return to the normal review flow.
    async saveAsRequested(): Promise<boolean> {
      if (!savePurpose) return false
      const shown = await load()
      if (intent) {
        // A lost first-save response can already have been committed. Verify
        // the exact policy and receipt before continuing, never write twice.
        if (!shown.complete || shown.signature !== intent.signature || shown.versions[savePurpose] !== 1
          || intent.steps.length > 1 || intent.steps.some(({ body }) => body.purpose !== savePurpose
            || body.expectedAuthorizationVersion !== 0 || body.policyId !== shown.policies[savePurpose].id
            || body.version !== shown.policies[savePurpose].version) || legacyIntents(shown).length) return false
        remember()
        context.onChanged?.()
        window.dispatchEvent(Object.assign(new Event('xijie:consents-changed'), { confirmedChange: true }))
        return true
      }
      if (shown.complete) return true
      if (!firstSave.has(shown)) return false
      const result = await grant(shown, false, true)
      return result.complete && !intent
    },
    load: () => load(onboarding && intent?.storageOnly),
    get hasPending() { return !!intent },
    grant: (shown: ConsentSnapshot) => grant(shown, onboarding && shown?.directChatModelAvailable !== true),
    grantStorage: (shown: ConsentSnapshot) => grant(shown, true),
    retry: () => exclusive(async () => {
      if (!intent) throw new ConsentError(409, 'CONSENT_INTENT_MISSING')
      const current = await load(onboarding && intent.storageOnly)
      if (scope === 'directChat' && current.directChatModelAvailable === false) throw new ConsentError(503, 'DIRECT_CHAT_MODEL_UNAVAILABLE')
      if ((feature || profile || directChat) && legacyIntents(current).some(item => item.steps.some(step =>
          step.body.expectedAuthorizationVersion === current.versions[step.body.purpose]))) {
        throw new ConsentError(409, directChat ? 'DIRECT_CHAT_PENDING_PERMISSION' : 'FEATURE_PENDING_PERMISSION')
      }
      if (current.signature !== intent.signature || previousDecisionChanged(current) || intent.steps.some(({ body }) =>
        current.policies[body.purpose]?.id !== body.policyId || current.policies[body.purpose].version !== body.version)) {
        remember(); throw new ConsentError(412, 'CONSENT_CHANGED')
      }
      return execute()
    }),
  }
}
