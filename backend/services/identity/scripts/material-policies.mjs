import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { reviewText } from './photo-review-notice.mjs'

// Published as independent permissions. Each text describes only its own data flow.
const texts = {
  private_story_storage: {
    zh: '人物故事与私人空间文字保存\n\n你可以保存自己写下、有权用于本服务的人物称呼、关系和故事。允许后，人物资料、文字对话、珍藏及你在私人空间写的动态、点赞和评论会按账号保存。私人空间也可显示你已完成的人物虚拟迁居记录。\n\n本项仅用于保存和展示这些文字及记录。人物照片、声音、与其他账号分享、向 AI 提供文字以生成回复或记忆，各有独立的使用条件。私人空间的普通动态和互动不会因本项选择交给模型。\n\n你可以在「我 → 隐私与 AI 说明 → 管理授权」撤回，之后停止新的保存及私人空间访问和互动。已有资料的删除、导出和账号注销仍可依相应流程申请。',
    en: 'Character stories and private-space text storage\n\nYou may save character names, relationships and stories that you write and have permission to use here. If you allow storage, your character details, text conversations, treasured memories, private posts, likes and comments are kept under your account. Your private space can also display completed virtual moves.\n\nThis choice covers storing and displaying this text and these records. Character photos, audio, sharing with other accounts and sending text to AI for replies or memories have separate requirements. Ordinary private posts and interactions are not sent to a model under this permission.\n\nWithdraw in Me → Privacy & AI → Manage permissions to stop new saves, private-space access and interactions. You may still request deletion, export and account erasure through their respective controls.',
  },
  private_person_photo_storage: {
    zh: '人物照片保存\n\n人物照片是选填项。你可以选用自己有权在此保存的照片。每个人物最多六张，首张用作头像。允许后，照片将保存在你的账号中，用于寻找 TA 的草稿和人物资料，可查看、替换、移除或导出。\n\n照片会校正方向、缩放并转为 WebP，移除原始元数据。请另行保管原图。此项只用于人物照片保存，不授权公开展示、聊天或动态附件、人脸识别、AI 看图或仿声。\n\n在「我 → 隐私与 AI 说明 → 管理授权」可撤回，停止新的上传、关联和读取。删除照片会使原读取凭证失效，对象在有效引用移除后清理。已下载的副本需自行管理。撤回后仍可申请资料导出或账号注销。',
    en: 'Character photo storage\n\nPhotos are optional. Choose photos you have permission to keep here. Each character can have up to six photos, with the first used as the avatar. If you allow storage, the photos are kept in your account for Find TA drafts and character profiles. You can view, replace, remove or export them.\n\nPhotos are oriented, resized and converted to WebP with original metadata removed. Keep your originals separately. This permission is for character photo storage. It does not authorize public display, chat or post attachments, facial recognition, AI image processing or voice imitation.\n\nWithdraw in Me → Privacy & AI → Manage permissions to stop new uploads, links and reads. Removing photos invalidates their read credentials. Objects are cleaned up after their valid references are gone. You manage downloaded copies. Export and account erasure remain available after withdrawal.',
  },
  private_photo_storage: {
    zh: '私人动态配图保存\n\n你可以在每条私人动态中选入最多九张自己有权在此保存的照片。允许后，配图保存在你的账号中，用于发布到私人空间、查看和导出。系统会校正方向、缩放并转为 WebP，移除原始元数据。请另行保管原图。\n\n这项授权不包含公开分享、其他账号访问、人物头像、聊天附件、人脸识别或 AI 看图。配图不会因本项授权交给模型。\n\n在「我 → 隐私与 AI 说明 → 管理授权」可撤回，停止新的配图上传、发布和读取。删帖会停止新的照片读取，再清理相应对象。独立的导出和注销流程仍可使用，已下载的副本需自行管理。',
    en: 'Private post photo storage\n\nYou may attach up to nine photos you have permission to keep here to each private post. If you allow storage, they are kept in your account for posting in your private space, viewing and export. Images are oriented, resized and converted to WebP with original metadata removed. Keep your originals separately.\n\nThis choice does not cover public sharing, access by other accounts, character avatars, chat attachments, facial recognition or AI image processing. Photos are not sent to a model under this permission.\n\nWithdraw in Me → Privacy & AI → Manage permissions to stop new photo uploads, photo posts and reads. Removing a post stops new reads before the objects are cleaned up. Export and account erasure remain available. You manage downloaded copies.',
  },
  virtual_gift_storage: {
    zh: '虚拟赠礼记录保存\n\n允许后，你主动寄出的虚拟礼物、数量、赠言、人物和世界快照、投递状态，以及使用试用邮资、券或库存的流水，会保存在当前账号，用于聊天卡片、寄件记录和余额核对。赠言选填，请只写自己有权在此保存的内容。\n\n本项不会发放试用额度、收取款项、允许提现或寄送实物。赠言和赠礼卡片不会因此交给 AI，也不会自动产生回礼、记忆或照片。每笔寄件只使用你确认的来源，失败的扣减按原流水退回，已过期的试用资产不会因此延期。\n\n在「我 → 隐私与 AI 说明 → 管理授权」可撤回，停止新的赠礼和正常读取。已产生的赠礼资料可通过导出或注销流程处理。涉及付费的独立交易按相应交易说明办理。',
    en: 'Virtual gift record storage\n\nIf you allow storage, virtual gifts you choose to send, quantities, optional notes, character and world snapshots, delivery status and trial postage, voucher or inventory entries are kept in your account for chat cards, delivery history and checking balances. Include only notes you have permission to keep here.\n\nThis permission does not award trial credit, charge you, allow cash withdrawal or ship physical goods. Notes and gift cards are not sent to AI under this permission and do not automatically create returns, memories or photos. Each delivery uses the source you confirm. Failed debits are reversed against the original entry without extending expired trial assets.\n\nWithdraw in Me → Privacy & AI → Manage permissions to stop new gifts and ordinary reads. Existing gift data can be handled through export or account erasure. Separate paid transactions are governed by their own transaction information.',
  },
}

export function prepareMaterialPolicies(config) {
  const { noticeVersion, purposes } = config ?? {}
  const photoReviewNotice = reviewText(config?.photoReviewMode)
  if (!Number.isSafeInteger(noticeVersion) || noticeVersion < 5 || !purposes || typeof purposes !== 'object' || Array.isArray(purposes) || !Object.keys(purposes).length)
    throw Error('Supply the reviewed privacy notice version and at least one purpose with its current version.')
  const policies = Object.keys(purposes).sort().map(kind => {
    const previousVersion = purposes[kind]
    if (!Object.hasOwn(texts, kind) || !Number.isSafeInteger(previousVersion) || previousVersion < 1 || previousVersion >= 2147483647)
      throw Error('Invalid storage purpose or previous version: ' + kind)
    const policy = {kind, previousVersion, version:previousVersion + 1, ...texts[kind]}
    if (kind === 'private_person_photo_storage' || kind === 'private_photo_storage') {
      policy.zh += '\n\n' + photoReviewNotice.zh
      policy.en += '\n\n' + photoReviewNotice.en
    }
    return policy
  })
  const fingerprint = createHash('sha256').update(JSON.stringify([noticeVersion,policies])).digest('hex')
  return {noticeVersion, policies, fingerprint}
}

export async function publishMaterialPolicies(pool, config, reviewedFingerprint) {
  const release = prepareMaterialPolicies(config)
  if (reviewedFingerprint !== release.fingerprint) throw Error('The reviewed SHA-256 must match the selected purposes and their bilingual text.')
  const db = await pool.connect()
  try {
    await db.query('BEGIN')
    await db.query('SELECT pg_advisory_xact_lock($1)', [6427301])
    const latest = async kind => (await db.query(
      `SELECT *, effective_at<=statement_timestamp() AND (retired_at IS NULL OR retired_at>statement_timestamp()) AS active
       FROM policy_versions WHERE kind=$1 ORDER BY version DESC LIMIT 1`, [kind])).rows[0]
    const notice = await latest('privacy_notice')
    if (!notice?.active || notice.version !== release.noticeVersion || !notice.public_contact)
      throw Error('Publish and verify the named privacy notice with a public contact before releasing these purposes.')
    let changed = false
    for (const policy of release.policies) {
      const row = await latest(policy.kind)
      if (!row?.active) throw Error('Missing active policy or a newer release is scheduled: ' + policy.kind)
      if (row.version === policy.version && row.allows_personal_material && row.document_zh_cn === policy.zh && row.document_en === policy.en) continue
      if (row.version !== policy.previousVersion || (policy.kind === 'private_story_storage' && !row.private_feed_enabled))
        throw Error('Recheck the current purpose version and scope: ' + policy.kind)
      await db.query(`INSERT INTO policy_versions (id,kind,version,document_zh_cn,document_en,private_feed_enabled,allows_personal_material)
        VALUES ($1,$2,$3,$4,$5,$6,true)`, [row.id,policy.kind,policy.version,policy.zh,policy.en,row.private_feed_enabled])
      changed = true
    }
    await db.query('COMMIT')
    return changed ? 'published' : 'already published'
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  } finally { db.release() }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [action,file,digest,...rest] = process.argv.slice(2)
  if (!file || rest.length || (action === 'check' ? digest !== undefined : action !== 'publish' || !/^[0-9a-f]{64}$/.test(digest ?? '')))
    throw Error('Usage: material-policies.mjs check <config.json> | publish <config.json> <reviewed-sha256>')
  const config = JSON.parse(await readFile(file,'utf8'))
  if (action === 'check') {
    const release = prepareMaterialPolicies(config)
    for (const policy of release.policies) console.log(policy.kind, 'v' + policy.version, '\n' + policy.zh + '\n\n' + policy.en + '\n')
    console.log('Privacy notice v' + release.noticeVersion, '\nSHA-256', release.fingerprint)
  } else {
    if (!process.env.DATABASE_URL) throw Error('Set DATABASE_URL for the intended Identity release database.')
    const {Pool} = await import('pg')
    const pool = new Pool({connectionString:process.env.DATABASE_URL,connectionTimeoutMillis:5000,statement_timeout:15000})
    try { console.log(await publishMaterialPolicies(pool,config,digest)) } finally { await pool.end() }
  }
}
