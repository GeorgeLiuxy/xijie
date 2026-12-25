import { randomUUID, timingSafeEqual } from 'node:crypto'
import type { PoolClient } from 'pg'
import { MediaError, MAX_OUTPUT, hash, identifier, missing, object, positive, type MediaRow } from './contracts.js'
import { capturedAuthority, permitted, type MediaStore } from './store.js'

export type MediaModerationConfig = {
  mode: 'disabled' | 'manual' | 'private'
  policyVersion: string
  operatorToken?: string
  operatorId: string
}

/** No provider is selected or contacted by this local manual-review adapter. */
export function readMediaModerationConfig(env: NodeJS.ProcessEnv = process.env): MediaModerationConfig {
  const production = env.NODE_ENV === 'production'
  const mode = env.MEDIA_REVIEW_MODE ?? (production ? 'private' : 'disabled')
  if (!['disabled', 'manual', 'private'].includes(mode) || production && mode === 'disabled')
    throw new Error('Production media review mode must be private or manual')
  const policyVersion = env.MEDIA_REVIEW_POLICY_VERSION?.trim() || 'manual-images-v1'
  const operatorId = env.MEDIA_REVIEW_OPERATOR_ID?.trim() || 'media-reviewer'
  const operatorToken = env.MEDIA_REVIEW_OPERATOR_TOKEN?.trim()
  if (!/^[-a-zA-Z0-9._]{1,80}$/.test(policyVersion) || !/^[a-zA-Z0-9_.-]{1,80}$/.test(operatorId))
    throw new Error('Invalid media review policy or operator label')
  if (mode !== 'disabled' && (!operatorToken || !/^[a-f0-9]{64}$/i.test(operatorToken)))
    throw new Error('Manual media review needs an independent operator credential')
  if (operatorToken && (!/^[a-f0-9]{64}$/i.test(operatorToken) || Object.entries(env).some(([key, value]) =>
    (key.endsWith('_SERVICE_TOKEN') || key === 'MEDIA_READ_PROOF_KEY') && value?.trim().toLowerCase() === operatorToken.toLowerCase())))
    throw new Error('Media review operator credential must be independent')
  return { mode: mode as MediaModerationConfig['mode'], policyVersion, operatorId, ...(operatorToken ? { operatorToken } : {}) }
}

export function authorizeMediaReview(config: MediaModerationConfig, authorization: string | undefined): string {
  if (config.mode === 'disabled' || !config.operatorToken) throw missing()
  const supplied = /^Bearer ([a-f0-9]{64})$/i.exec(authorization ?? '')?.[1]
  if (!supplied || !timingSafeEqual(Buffer.from(supplied, 'hex'), Buffer.from(config.operatorToken, 'hex')))
    throw new MediaError(403, 'FORBIDDEN')
  return config.operatorId
}

export type NormalizedReviewImage = {
  objectKey: string
  sha256: string
  mimeType: 'image/webp'
  byteSize: number
  width: number
  height: number
}
export type MediaReviewCase = {
  id: string
  accountId: string
  mediaId: string
  mediaVersion: number
  sourceStatus: 'verifying' | 'ready'
  policyVersion: string
  purpose: string
  state: 'pending' | 'approved' | 'rejected' | 'invalidated'
  version: number
  recoveryBlocked: boolean
  image: NormalizedReviewImage
  reasonCode: string | null
  reviewerId: string | null
  createdAt: string
  decidedAt: string | null
}
type ReviewRow = {
  id: string; account_id: string; media_id: string; media_version: number; source_status: 'verifying'|'ready'; policy_version: string
  purpose: string; input_sha256: string; sha256: string; object_key: string; mime_type: 'image/webp'
  byte_size: number; width: number; height: number; account_access_version: number; authorization_version: number
  storage_authorization_version: number | null; gift_storage_authorization_version: number | null
  photo_authorization_version: number; state: MediaReviewCase['state']; version: number
  recovery_blocked: boolean; reason_code: string | null; reviewer_id: string | null; created_at: Date; decided_at: Date | null
}
const dto = (r: ReviewRow): MediaReviewCase => ({
  id: r.id, accountId: r.account_id, mediaId: r.media_id, mediaVersion: r.media_version, sourceStatus: r.source_status,
  policyVersion: r.policy_version, purpose: r.purpose, state: r.state, version: r.version, recoveryBlocked: r.recovery_blocked,
  image: { objectKey: r.object_key, sha256: r.sha256, mimeType: r.mime_type, byteSize: r.byte_size, width: r.width, height: r.height },
  reasonCode: r.reason_code, reviewerId: r.reviewer_id, createdAt: r.created_at.toISOString(), decidedAt: r.decided_at?.toISOString() ?? null,
})
const changed = () => new MediaError(409, 'MEDIA_REVIEW_SOURCE_CHANGED')
export function mediaReviewDecision(body: unknown) {
  const value = object(body, ['decision', 'reasonCode'])
  if (!['approve', 'reject'].includes(String(value.decision)) || typeof value.reasonCode !== 'string' || !/^[a-z][a-z0-9_]{0,79}$/.test(value.reasonCode))
    throw new MediaError(422, 'VALIDATION_FAILED')
  return { decision: value.decision as 'approve' | 'reject', reasonCode: value.reasonCode }
}
export function mediaReviewRestriction(body: unknown) {
  const value = object(body, ['reasonCode'])
  if (typeof value.reasonCode !== 'string' || !/^[a-z][a-z0-9_]{0,79}$/.test(value.reasonCode)) throw new MediaError(422, 'VALIDATION_FAILED')
  return { reasonCode: value.reasonCode }
}

// Deletion, revocation and source replacement also invalidate cases. Only an
// explicit, attributable decision on this exact case may justify a sanction.
const violationReasons = new Set(['sexual_content', 'violent_content', 'child_safety',
  'privacy_violation', 'fraud_spam', 'confirmed_violation'])
type CaseWithDecision = ReviewRow & { manual_reason: string | null }
const manualDecision = `SELECT c.*, (
    SELECT a.reason_code FROM media_moderation_audit a
    WHERE a.account_id=c.account_id AND a.case_id=c.id AND a.command_id IS NOT NULL
      AND a.action IN ('rejected','restricted')
      AND ((c.state='rejected' AND a.action='rejected') OR (c.state='invalidated' AND a.action='restricted'))
  ) AS manual_reason
  FROM media_moderation_cases c JOIN media_account_write_gates g ON g.account_id=c.account_id`

export class MediaModerationStore {
  constructor(readonly store: MediaStore, readonly config: MediaModerationConfig) {}

  private enabled() { if (this.config.mode === 'disabled') throw new MediaError(503, 'MEDIA_REVIEW_UNAVAILABLE') }

  // These purposes bind only to resources owned by this account. Never extend
  // this to a shared destination or infer it from a client request flag.
  private ownerOnly(purpose: string) {
    return ['post_attachment', 'person_photo', 'conversation_attachment', 'gift_delivery_photo'].includes(purpose)
  }

  directAtCreation(purpose: string) {
    return this.config.mode === 'private' && this.ownerOnly(purpose)
  }

  requiresReview(media: MediaRow) {
    return this.config.mode !== 'disabled' && !(media.private_direct === true && this.ownerOnly(media.purpose))
  }
  private operator(value: string) { this.enabled(); if (value !== this.config.operatorId) throw new MediaError(403, 'FORBIDDEN') }
  private sameSource(r: ReviewRow, media: MediaRow, ready = false) {
    if (r.recovery_blocked || r.policy_version !== this.config.policyVersion || r.account_id !== media.account_id || r.media_id !== media.id
      || r.purpose !== media.purpose || r.input_sha256 !== media.input_sha256
      || r.account_access_version !== media.account_access_version || r.authorization_version !== media.authorization_version
      || r.storage_authorization_version !== media.storage_authorization_version || r.gift_storage_authorization_version !== media.gift_storage_authorization_version
      || r.photo_authorization_version !== media.photo_authorization_version
      || !(r.source_status === 'verifying' && media.status === 'verifying' && media.version === r.media_version
      || media.status === 'ready' && media.sha256 === r.sha256 && media.object_key === r.object_key && media.byte_size === r.byte_size && media.mime_type === r.mime_type && media.width === r.width && media.height === r.height
          && (r.source_status === 'ready' && media.version === r.media_version || ready && r.state === 'approved' && media.version === r.media_version + 1))) throw changed()
  }
  private async authority(media: MediaRow, db?: Pick<PoolClient, 'query'>) {
    const connection = db ?? this.store.pool
    const account = await this.store.dependencies.account(media.account_id)
    if (account.accountId !== media.account_id || account.status !== 'active') throw missing()
    // A saved ready image may be read after a new, explicit grant. Unfinished
    // uploads keep their original captured grant and never revive on regrant.
    if (media.status === 'ready') permitted(account, media.purpose)
    else capturedAuthority(account, media)
    if (media.purpose === 'person_photo') await this.store.dependencies.personTarget(media.account_id, media.person_draft_id!)
    if (media.purpose === 'gift_delivery_photo') await this.store.dependencies.giftTarget(media.account_id, media.gift_delivery_id!)
    if (media.purpose === 'conversation_attachment') await this.store.dependencies.conversationTarget(media.account_id, media.chat_conversation_id!)
    if (media.status !== 'ready') return
    // If the source has already accepted a binding, reviewers need the same
    // current-source proof as normal readers. An unbound candidate may still
    // be reviewed before its first business commit, under its current target.
    if (media.purpose === 'post_attachment') {
      const grants = (await connection.query('SELECT post_id,media_version FROM media_use_grants WHERE account_id=$1 AND media_id=$2 AND state=\'active\'', [media.account_id, media.id])).rows
      if (grants.length && !(await this.store.dependencies.validPosts(media.account_id, grants.map(g => ({ postId: g.post_id, mediaId: media.id, version: g.media_version })))).length) throw changed()
    } else if (media.purpose === 'person_photo') {
      const grants = (await connection.query('SELECT draft_id,media_version FROM media_person_grants WHERE account_id=$1 AND media_id=$2 AND state=\'active\'', [media.account_id, media.id])).rows
      if (grants.length && !(await this.store.dependencies.validPersonPhotos(media.account_id, grants.map(g => ({ draftId: g.draft_id, mediaId: media.id, version: g.media_version })))).length) throw changed()
    } else if (media.purpose === 'gift_delivery_photo') {
      const grants = (await connection.query('SELECT delivery_id,photo_version,media_version FROM media_gift_grants WHERE account_id=$1 AND media_id=$2 AND state=\'active\'', [media.account_id, media.id])).rows
      if (grants.length && !(await this.store.dependencies.validGiftPhotos(media.account_id, grants.map(g => ({ deliveryId: g.delivery_id, photoVersion: g.photo_version, mediaId: media.id, version: g.media_version })))).length) throw changed()
    } else if (media.purpose === 'conversation_attachment') {
      const grants = (await connection.query('SELECT conversation_id,client_message_id,message_version,media_version FROM media_conversation_grants WHERE account_id=$1 AND media_id=$2 AND state=\'active\'', [media.account_id, media.id])).rows
      if (grants.length && !(await this.store.dependencies.validConversationPhotos(media.account_id, grants.map(g => ({ conversationId: g.conversation_id, clientMessageId: g.client_message_id, messageVersion: g.message_version, mediaId: media.id, version: g.media_version })))).length) throw changed()
    }
  }
  private async find(id: string): Promise<ReviewRow> {
    const r = (await this.store.pool.query<ReviewRow>('SELECT c.* FROM media_moderation_cases c JOIN media_account_write_gates g ON g.account_id=c.account_id WHERE c.id=$1 AND g.erased_at IS NULL', [identifier(id)])).rows[0]
    if (!r) throw missing()
    return r
  }

  async ensure(media: MediaRow, image: Omit<NormalizedReviewImage, 'mimeType'> & { mimeType?: 'image/webp' }): Promise<MediaReviewCase> {
    this.enabled()
    if (!['verifying','ready'].includes(media.status) || !positive(media.version) || image.mimeType !== undefined && image.mimeType !== 'image/webp'
      || !/^[a-f0-9]{64}$/.test(image.sha256) || !positive(image.byteSize) || image.byteSize > MAX_OUTPUT
      || !positive(image.width) || image.width > 2048 || !positive(image.height) || image.height > 2048
      || !image.objectKey.startsWith('ready/' + media.account_id + '/' + media.id + '/')
      || !/^ready\/[a-f0-9-]+\/[a-f0-9-]+\/[a-f0-9-]+$/.test(image.objectKey)) throw changed()
    await this.authority(media)
    return this.store.tx(media.account_id, async db => {
      const current = (await db.query<MediaRow>('SELECT * FROM media_objects WHERE account_id=$1 AND id=$2 FOR UPDATE', [media.account_id, media.id])).rows[0]
      if (!current || !this.requiresReview(current) || current.status !== media.status || current.version !== media.version) throw changed()
      if (current.status === 'ready' && (current.sha256 !== image.sha256 || current.object_key !== image.objectKey || current.byte_size !== image.byteSize || current.width !== image.width || current.height !== image.height)) throw changed()
      await this.authority(current, db)
      const r = (await db.query<ReviewRow>(`INSERT INTO media_moderation_cases(id,account_id,media_id,media_version,policy_version,purpose,input_sha256,sha256,object_key,mime_type,byte_size,width,height,account_access_version,authorization_version,storage_authorization_version,gift_storage_authorization_version,photo_authorization_version,source_status)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
        ON CONFLICT(account_id,media_id,media_version,policy_version) DO NOTHING RETURNING *`,
        [randomUUID(), current.account_id, current.id, current.version, this.config.policyVersion, current.purpose, current.input_sha256,
          image.sha256, image.objectKey, 'image/webp', image.byteSize, image.width, image.height, current.account_access_version,
          current.authorization_version, current.storage_authorization_version, current.gift_storage_authorization_version, current.photo_authorization_version, current.status])).rows[0]
        ?? (await db.query<ReviewRow>('SELECT * FROM media_moderation_cases WHERE account_id=$1 AND media_id=$2 AND media_version=$3 AND policy_version=$4', [media.account_id, media.id, media.version, this.config.policyVersion])).rows[0]
      this.sameSource(r, current)
      if (r.sha256 !== image.sha256 || r.byte_size !== image.byteSize || r.width !== image.width || r.height !== image.height) throw changed()
      // The first immutable object key is authoritative. Concurrent retry output
      // with the same bytes must be discarded by the caller, never rebound here.
      return dto(r)
    })
  }

  async current(accountId: string, mediaId: string, mediaVersion: number): Promise<MediaReviewCase | undefined> {
    this.enabled()
    const media = await this.store.row(identifier(accountId), identifier(mediaId))
    await this.authority(media)
    const row = (await this.store.pool.query<ReviewRow>('SELECT * FROM media_moderation_cases WHERE account_id=$1 AND media_id=$2 AND media_version=$3 AND policy_version=$4', [accountId, mediaId, mediaVersion, this.config.policyVersion])).rows[0]
    if (!row) return
    this.sameSource(row, media, true)
    return dto(row)
  }

  async list(state: MediaReviewCase['state'] = 'pending', limit = 20, cursor?: string) {
    this.enabled()
    if (!['pending', 'approved', 'rejected', 'invalidated'].includes(state) || !positive(limit) || limit > 100) throw new MediaError(422, 'VALIDATION_FAILED')
    // A reviewer may process the last case on page one before opening page
    // two. Its immutable position remains valid even after its state changes.
    const pending = state === 'pending'
    const after = pending
      ? '(c.created_at,c.id) > (SELECT created_at,id FROM media_moderation_cases WHERE id=$3 AND policy_version=$2)'
      : 'c.id > $3'
    const rows = (await this.store.pool.query<CaseWithDecision>(`${manualDecision}
      WHERE g.erased_at IS NULL AND c.state=$1 AND c.policy_version=$2 AND NOT c.recovery_blocked
        AND ($3::uuid IS NULL OR ${after})
      ORDER BY ${pending ? 'c.created_at,c.id' : 'c.id'} LIMIT $4`,
      [state, this.config.policyVersion, cursor === undefined ? null : identifier(cursor), limit + 1])).rows
    if (pending && cursor && !rows.length) {
      // Physical erasure removes the anchor. A false end-of-queue would
      // conceal remaining work, so ask the operator to refresh explicitly.
      const anchor = await this.store.pool.query(
        'SELECT 1 FROM media_moderation_cases WHERE id=$1 AND policy_version=$2',
        [cursor, this.config.policyVersion])
      if (!anchor.rowCount) throw new MediaError(409, 'CURSOR_EXPIRED')
    }
    return { data: rows.slice(0, limit).map(row => ({
      ...dto(row), governanceEligible: violationReasons.has(row.manual_reason ?? ''),
      restrictionReasonCode: row.state === 'invalidated' ? row.manual_reason : null,
    })), meta: { nextCursor: rows.length > limit ? rows[limit - 1].id : null } }
  }

  async violation(caseId: string) {
    this.enabled()
    const row = (await this.store.pool.query<CaseWithDecision>(`${manualDecision}
      WHERE c.id=$1 AND g.erased_at IS NULL AND c.policy_version=$2 AND NOT c.recovery_blocked
      AND c.state IN ('rejected','invalidated')`, [identifier(caseId), this.config.policyVersion])).rows[0]
    if (!row || !violationReasons.has(row.manual_reason ?? '')) throw missing()
    return { id: row.id, accountId: row.account_id, mediaId: row.media_id, version: row.version,
      state: row.state, reasonCode: row.manual_reason }
  }

  async evidence(caseId: string, operator: string) {
    this.operator(operator)
    const row = await this.find(caseId), media = await this.store.row(row.account_id, row.media_id)
    this.sameSource(row, media, true); await this.authority(media)
    if (row.state === 'invalidated') throw changed()
    await this.store.tx(row.account_id, async db => {
      const locked = (await db.query<MediaRow>('SELECT * FROM media_objects WHERE account_id=$1 AND id=$2 FOR UPDATE', [row.account_id, row.media_id])).rows[0]
      if (!locked) throw missing(); this.sameSource(row, locked, true)
      await db.query('INSERT INTO media_moderation_audit(id,account_id,case_id,operator_id,action) VALUES($1,$2,$3,$4,\'evidence_read\')', [randomUUID(), row.account_id, row.id, operator])
    })
    const bytes = await this.store.storage.get(row.object_key, MAX_OUTPUT)
    if (bytes.length !== row.byte_size || hash(bytes) !== row.sha256) throw new MediaError(503, 'MEDIA_REVIEW_EVIDENCE_UNAVAILABLE')
    const after = await this.find(caseId), current = await this.store.row(row.account_id, row.media_id)
    this.sameSource(after, current, true); await this.authority(current)
    if (after.version !== row.version || after.state === 'invalidated') throw changed()
    return { case: dto(after), bytes }
  }

  async decide(caseId: string, commandId: string, expectedVersion: number, input: ReturnType<typeof mediaReviewDecision>, operator: string) {
    this.operator(operator); identifier(commandId)
    if (!positive(expectedVersion)) throw new MediaError(422, 'VALIDATION_FAILED')
    input = mediaReviewDecision(input)
    const row = await this.find(caseId), fingerprint = hash(JSON.stringify({ caseId, expectedVersion, input, operator }))
    return this.store.tx(row.account_id, async db => {
      const media = (await db.query<MediaRow>('SELECT * FROM media_objects WHERE account_id=$1 AND id=$2 FOR UPDATE', [row.account_id, row.media_id])).rows[0]
      if (!media) throw missing()
      const current = (await db.query<ReviewRow>('SELECT * FROM media_moderation_cases WHERE id=$1 FOR UPDATE', [row.id])).rows[0]
      if (!current) throw missing()
      const prior = (await db.query('SELECT request_hash,case_id FROM media_moderation_commands WHERE id=$1', [commandId])).rows[0]
      if (prior) {
        if (prior.request_hash !== fingerprint || prior.case_id !== caseId) throw new MediaError(409, 'IDEMPOTENCY_CONFLICT')
        return dto(current)
      }
      this.sameSource(current, media, true)
      await this.authority(media, db)
      if (current.state !== 'pending') throw new MediaError(409, 'MEDIA_REVIEW_ALREADY_DECIDED')
      if (current.version !== expectedVersion) throw new MediaError(412, 'VERSION_CONFLICT')
      await db.query('INSERT INTO media_moderation_commands(id,account_id,case_id,request_hash) VALUES($1,$2,$3,$4)', [commandId, row.account_id, caseId, fingerprint])
      const state = input.decision === 'approve' ? 'approved' : 'rejected'
      const result = (await db.query<ReviewRow>('UPDATE media_moderation_cases SET state=$2,reviewer_id=$3,reason_code=$4,decided_at=clock_timestamp(),updated_at=clock_timestamp(),version=version+1 WHERE id=$1 RETURNING *', [caseId, state, operator, input.reasonCode])).rows[0]
      await db.query('INSERT INTO media_moderation_audit(id,account_id,case_id,operator_id,action,command_id,reason_code) VALUES($1,$2,$3,$4,$5,$6,$7)', [randomUUID(), row.account_id, caseId, operator, state, commandId, input.reasonCode])
      if (state === 'approved' && media.status === 'verifying') {
        // Only a deliberately parked review job may resume. This never revives
        // revoked, failed, exhausted or quarantined work and never publishes bytes.
        // retry_at has millisecond precision. Rounding up can hide a just-approved
        // job from a worker polling immediately after the transaction commits.
        await db.query(`UPDATE media_jobs SET state='queued',attempt_id=NULL,lease_until=NULL,retry_at=date_trunc('milliseconds',clock_timestamp()),finished_at=NULL,failure_code=NULL,updated_at=clock_timestamp(),version=version+1
          WHERE account_id=$1 AND media_id=$2 AND media_version=$3 AND kind='verify' AND state='blocked' AND failure_code='MEDIA_REVIEW_PENDING'`, [row.account_id, row.media_id, row.media_version])
      } else if (state === 'rejected') {
        await this.reject(db, row)
      }
      return dto(result)
    })
  }

  private async reject(db: PoolClient, row: ReviewRow) {
    const rejected = (await db.query<{version:number}>(`UPDATE media_objects SET status='rejected',failure_code='CONTENT_REJECTED',version=version+1,authorization_version=authorization_version+1,updated_at=clock_timestamp()
      WHERE account_id=$1 AND id=$2 AND status IN('verifying','ready') RETURNING version`, [row.account_id, row.media_id])).rows[0]
    if (!rejected) throw changed()
    await db.query(`UPDATE media_jobs SET state='blocked',attempt_id=NULL,lease_until=NULL,failure_code='CONTENT_REJECTED',finished_at=clock_timestamp(),updated_at=clock_timestamp(),version=version+1
      WHERE account_id=$1 AND media_id=$2 AND kind='verify' AND state<>'succeeded'`, [row.account_id, row.media_id])
    await db.query(`INSERT INTO media_jobs(id,account_id,media_id,kind,media_version) VALUES($1,$2,$3,'purge',$4) ON CONFLICT(account_id,media_id,kind) DO NOTHING`, [randomUUID(), row.account_id, row.media_id, rejected.version])
  }

  async restrict(caseId: string, commandId: string, expectedVersion: number, input: ReturnType<typeof mediaReviewRestriction>, operator: string) {
    this.operator(operator); identifier(commandId)
    if (!positive(expectedVersion)) throw new MediaError(422, 'VALIDATION_FAILED')
    input = mediaReviewRestriction(input)
    const row = await this.find(caseId), fingerprint = hash(JSON.stringify({ operation: 'restrict', caseId, expectedVersion, input, operator }))
    return this.store.tx(row.account_id, async db => {
      const media = (await db.query<MediaRow>('SELECT * FROM media_objects WHERE account_id=$1 AND id=$2 FOR UPDATE', [row.account_id, row.media_id])).rows[0]
      if (!media) throw missing()
      const current = (await db.query<ReviewRow>('SELECT * FROM media_moderation_cases WHERE id=$1 FOR UPDATE', [caseId])).rows[0]
      if (!current) throw missing()
      const prior = (await db.query('SELECT request_hash,case_id FROM media_moderation_commands WHERE id=$1', [commandId])).rows[0]
      if (prior) {
        if (prior.request_hash !== fingerprint || prior.case_id !== caseId) throw new MediaError(409, 'IDEMPOTENCY_CONFLICT')
        return dto(current)
      }
      this.sameSource(current, media, true); await this.authority(media, db)
      if (current.state !== 'approved') throw new MediaError(409, 'MEDIA_REVIEW_NOT_APPROVED')
      if (current.version !== expectedVersion) throw new MediaError(412, 'VERSION_CONFLICT')
      await db.query('INSERT INTO media_moderation_commands(id,account_id,case_id,request_hash) VALUES($1,$2,$3,$4)', [commandId, row.account_id, caseId, fingerprint])
      const result = (await db.query<ReviewRow>("UPDATE media_moderation_cases SET state='invalidated',version=version+1,updated_at=clock_timestamp() WHERE id=$1 RETURNING *", [caseId])).rows[0]
      await db.query("INSERT INTO media_moderation_audit(id,account_id,case_id,operator_id,action,command_id,reason_code) VALUES($1,$2,$3,$4,'restricted',$5,$6)", [randomUUID(), row.account_id, caseId, operator, commandId, input.reasonCode])
      await this.reject(db, current)
      return dto(result)
    })
  }

  /** Only an exact, live review may hold a selection. A transcode or a stale
   * failure marker alone must never be treated as an accepted review. */
  async pendingSelection(db: PoolClient, media: MediaRow) {
    if (!this.requiresReview(media) || !(media.status === 'ready' ||
      media.status === 'verifying' && media.failure_code === 'MEDIA_REVIEW_PENDING')) return false
    const row = (await db.query<ReviewRow>(`SELECT * FROM media_moderation_cases
      WHERE account_id=$1 AND media_id=$2 AND media_version=$3 AND policy_version=$4
        AND state='pending' AND NOT recovery_blocked FOR SHARE`,
      [media.account_id, media.id, media.version, this.config.policyVersion])).rows[0]
    if (!row) return false
    this.sameSource(row, media)
    // A legacy ready object can be held for review without a verification job.
    if (media.status === 'ready') return true
    return (await db.query(`SELECT 1 FROM media_jobs WHERE account_id=$1 AND media_id=$2 AND media_version=$3
      AND kind='verify' AND state='blocked' AND failure_code='MEDIA_REVIEW_PENDING' FOR SHARE`,
      [media.account_id, media.id, media.version])).rowCount === 1
  }

  /** Call while holding the media row lock, immediately before ready commits. */
  async approved(db: PoolClient, accountId: string, mediaId: string, mediaVersion: number, sha256: string, objectKey?: string) {
    if (this.config.mode === 'disabled') return true
    const row = (await db.query<ReviewRow>('SELECT * FROM media_moderation_cases WHERE account_id=$1 AND media_id=$2 AND media_version=$3 AND policy_version=$4 FOR SHARE', [accountId, mediaId, mediaVersion, this.config.policyVersion])).rows[0]
    if (!row || row.state !== 'approved' || row.recovery_blocked || row.sha256 !== sha256 || objectKey !== undefined && row.object_key !== objectKey) return false
    const media = (await db.query<MediaRow>('SELECT * FROM media_objects WHERE account_id=$1 AND id=$2', [accountId, mediaId])).rows[0]
    if (!media) return false
    try { this.sameSource(row, media, true) } catch { return false }
    return true
  }

  async assertReadable(media: MediaRow, db?: Pick<PoolClient, 'query'>) {
    if (media.private_recovery_blocked) throw missing()
    if (this.config.mode === 'disabled') return
    if (media.status === 'rejected' && media.failure_code === 'CONTENT_REJECTED') throw new MediaError(403, 'CONTENT_REJECTED')
    if (media.status !== 'ready') throw new MediaError(423, 'MEDIA_REVIEW_PENDING')
    if (!this.requiresReview(media)) return
    const rows = (await (db ?? this.store.pool).query<ReviewRow>(`SELECT * FROM media_moderation_cases WHERE account_id=$1 AND media_id=$2 AND policy_version=$3
      AND media_version IN($4,$4::integer-1) AND state='approved' AND NOT recovery_blocked${db ? ' FOR SHARE' : ''}`, [media.account_id, media.id, this.config.policyVersion, media.version])).rows
    for (const row of rows) {
      try { this.sameSource(row, media, true); return } catch { /* Only an exact, current approval permits normal use. */ }
    }
    throw new MediaError(423, 'MEDIA_REVIEW_PENDING')
  }
}
