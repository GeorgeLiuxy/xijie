// A policy bump changes which consent receipts are current. Keep publication
// separate from schema migration and never manufacture replacement consent.
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { photoReviewNotice } from './photo-review-notice.mjs'

const kinds = ['privacy_notice', 'private_photo_storage', 'private_person_photo_storage', 'gift_delivery_photo_storage', 'private_chat_photo_storage']
const sha = text => createHash('sha256').update(text).digest('hex')

// Match only the exact bilingual blocks from 036 or the earlier whole-document
// publisher. Never truncate a custom document, or change the surrounding scope.
const known = {
  zh: [
    ['图片内容安全审核修订', '0a965867e7871030a089c7919b37e7f8d893acbf5490b71af4990047422f9045'],
    ['照片内容安全审核', 'b85e280791e75be7720e68243208af4463488b03fff7c34916c31af225303e8f'],
  ],
  en: [
    ['Photo content safety review revision', '6ce0d4a8f71057435d9c8210e9f35fdad10319fdd5aedb20a47cdfc5850fb491'],
    ['Photo safety review', '092dcefed1a1847f3c8c3a93f8f6b3352e7e9d751f41939a1d984db638b0da9b'],
  ],
}

function revise(body, locale, version) {
  if (body.includes(photoReviewNotice[locale])) return body
  for (const [heading, digest] of known[locale]) {
    const start = body.indexOf('\n\n' + heading + '\n')
    if (start < 0) continue
    const end = body.indexOf('\n\n', start + 2)
    const block = body.slice(start, end < 0 ? undefined : end).trimEnd()
    if (sha(block) !== digest && sha(block.slice(2)) !== digest) continue
    const next = body.slice(0, start) + '\n\n' + photoReviewNotice[locale] + body.slice(start + block.length)
    return next.replace(/^((?:西界隐私政策 · 第 |Elynear \(西界\) Privacy Policy · Version ))(\d+)/,
      (_, title, n) => title + (Number(n) === version ? version + 1 : n))
  }
  throw Error('Unknown photo notice text. Review the complete source before publishing.')
}

export async function releasePrivatePhotos(pool, fingerprint) {
  const db = await pool.connect()
  try {
    await db.query('BEGIN')
    await db.query('SELECT pg_advisory_xact_lock($1)', [6427301])
    const { rows } = await db.query(`SELECT DISTINCT ON (kind) id,kind,version,document_zh_cn,document_en,
      public_contact,allows_personal_material,ai_automatic_memory_enabled,private_feed_enabled,
      private_feed_processing_enabled,world_event_history_enabled,
      effective_at <= statement_timestamp() AND (retired_at IS NULL OR retired_at > statement_timestamp()) AS active
      FROM policy_versions WHERE kind=ANY($1) ORDER BY kind,version DESC`, [kinds])
    if (rows.length !== kinds.length || rows.some(r => !r.active)) throw Error('Missing or scheduled photo policies')
    const policies = []
    for (const r of rows) {
      const zh = revise(r.document_zh_cn, 'zh', r.version), en = revise(r.document_en, 'en', r.version)
      if (zh !== r.document_zh_cn || en !== r.document_en)
        policies.push({ ...r, version: r.version + 1, document_zh_cn: zh, document_en: en })
    }
    const digest = sha(JSON.stringify(policies))
    if (fingerprint !== undefined && policies.length) {
      if (fingerprint !== digest) throw Error('Policy release SHA-256 changed. Review the current bilingual text again.')
      for (const p of policies) await db.query(`INSERT INTO policy_versions
        (id,kind,version,document_zh_cn,document_en,public_contact,allows_personal_material,ai_automatic_memory_enabled,
         private_feed_enabled,private_feed_processing_enabled,world_event_history_enabled)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [p.id,p.kind,p.version,p.document_zh_cn,p.document_en,p.public_contact,p.allows_personal_material,
          p.ai_automatic_memory_enabled,p.private_feed_enabled,p.private_feed_processing_enabled,p.world_event_history_enabled])
    }
    await db.query('COMMIT')
    return { policies, digest }
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  } finally { db.release() }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [action, digest, ...extra] = process.argv.slice(2)
  if (!process.env.DATABASE_URL || extra.length || (action === 'check' ? digest !== undefined : action !== 'publish' || !/^[0-9a-f]{64}$/.test(digest ?? '')))
    throw Error('Set Identity DATABASE_URL and run private-photo-release.mjs check | publish <reviewed-sha256>')
  const { Pool } = await import('pg')
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000, statement_timeout: 10000 })
  try {
    const result = await releasePrivatePhotos(pool, digest)
    if (!result.policies.length) console.log('Private photo revision already published.')
    else if (action === 'check') console.log(JSON.stringify(result, null, 2))
    else console.log('Published ' + result.policies.length + ' revised documents.')
  } finally { await pool.end() }
}
