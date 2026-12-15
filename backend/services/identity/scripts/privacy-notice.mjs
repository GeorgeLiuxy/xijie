import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { contactText, placeholder } from '../shared/public-contact.mjs'
import { reviewText } from './photo-review-notice.mjs'

const locales = ['zh-CN', 'en']
const noticeId = '014ab349-a7c7-4764-98ec-c00cbec15e15'
const fields = ['operator', 'dataUses', 'recipientsAndRegions', 'retention']

// Include this only on deployments offering both the home slot and opt-in reporting.
// Keep the retention details in the section also rendered on the deletion page.
const operations = {
  'zh-CN': {
    use: '使用统计默认关闭。你可以在当前设备上分别为访客和各个账号选择是否开启。开启后，西界接收每日随机标识、活跃时间、平台、版本、渠道和异常类型，用于了解使用情况和改善稳定性。登录时，服务器核验会话，按天对账号和会话标识做带密钥的摘要，用于去重。统计不包含对话或回忆。你可以随时关闭，停止后续上报。\n\n首页推荐按平台、语言和版本匹配，无需发送登录凭据。西界使用短时回执统计推荐的送达和展示次数。这些计数独立于可选的使用统计。',
    retention: '使用统计和首页推荐的每日汇总按上海时间保留最近 30 个自然日，系统在启动或读写统计时清理过期记录。关闭统计不会立即清除此前的记录。推荐回执最长有效 2 分钟，按内容版本和平台累计的送达及展示次数不关联账号，单独保留。',
  },
  en: {
    use: 'Usage analytics are off by default. On each device you can choose separately for guests and each account. If enabled, Elynear receives a daily random ID, activity times, platform, versions, distribution channel and error categories to understand usage and improve reliability. When you are signed in, the server verifies the session and uses daily keyed hashes of account and session IDs to avoid counting either twice. Reports contain no chats or memories. You can turn reporting off at any time to stop new reports.\n\nHome recommendations are matched by platform, language and version without sending sign-in credentials. Short-lived receipts count deliveries and views independently of optional usage analytics.',
    retention: 'We keep usage records and daily recommendation totals for the most recent 30 calendar days in Shanghai time. Older rows are cleared on startup or when statistics are read or written. Turning off reporting does not immediately erase previous records. Recommendation receipts are valid for up to two minutes. Cumulative deliveries and views by content version and platform are kept separately without account links.',
  },
}

function content(value, key) {
  if (typeof value !== 'string' || !value.trim() || value.length > 50_000 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value) || placeholder.test(value)) throw Error('Missing or invalid public text: ' + key)
  return value.trim().replace(/\r\n?/g, '\n')
}

export function preparePrivacyNotice(config) {
  if (!Number.isSafeInteger(config?.previousVersion) || config.previousVersion < 4 || config.previousVersion >= 2_147_483_647) throw Error('previousVersion must identify the last published privacy notice (v4 or later).')
  const version = config.previousVersion + 1
  const photoReviewNotice = reviewText(config.photoReviewMode)
  const contact = contactText(config.publicContact)
  if (config.operationsAnalytics !== undefined && typeof config.operationsAnalytics !== 'boolean') throw Error('operationsAnalytics must be a boolean.')
  const bodies = {}
  for (const locale of locales) {
    const info = Object.fromEntries(fields.map(field => [field, content(config[locale]?.[field], locale + '.' + field)]))
    if (/^(?:example(?: company)?|company name|operator|运营者|西界服务运营者|公司名称|示例公司)$/i.test(info.operator)) throw Error('Supply the actual operator name in ' + locale)
    if (info.operator.includes('\n')) throw Error('Supply a single operator name in ' + locale)
    const zh = locale === 'zh-CN'
    if (config.operationsAnalytics) {
      info.dataUses += '\n\n' + operations[locale].use
      info.retention += '\n\n' + operations[locale].retention
    }
    // These delimiters are used to extract the deletion page. Ambiguous copy
    // must fail before publication, not turn a reviewed page into a 503.
    const delimiters = zh ? ['保存期限与删除安排', '你的选择与联系途径'] : ['Retention and deletion', 'Your choices and how to reach us']
    if (delimiters.some(label => Object.values(info).some(value => ('\n\n' + value + '\n').includes('\n\n' + label + '\n')))) throw Error('Duplicate document heading in ' + locale)
    const facts = [info.dataUses, info.recipientsAndRegions, info.retention].join(' ')
    if (!(zh ? /\p{Script=Han}/u : /[A-Za-z]{2,}/).test(facts)) throw Error('Supply processing information in ' + locale)
    bodies[locale] = [
      zh ? '西界隐私政策 · 第 ' + version + ' 版' : 'Elynear (西界) Privacy Policy · Version ' + version,
      zh ? '服务运营者：' + info.operator + '\n隐私问题与权利请求的公开联系渠道：' + contact
        : 'Service operator: ' + info.operator + '\nPublic contact for privacy questions and rights requests: ' + contact,
      (zh ? '收集哪些资料，以及怎样使用\n' : 'Data we collect and how we use it\n') + info.dataUses,
      zh ? photoReviewNotice.zh : photoReviewNotice.en,
      (zh ? '资料接收方与处理地点\n' : 'Recipients and processing locations\n') + info.recipientsAndRegions,
      (zh ? '保存期限与删除安排\n' : 'Retention and deletion\n') + info.retention,
      zh ? '你的选择与联系途径\n你可以在「我 → 隐私与 AI 说明」查看处理用途与已有授权。允许一项用途后，可以在「管理授权」调整选择。撤回会停止相关的新处理，删除已有资料可使用对应的删除入口。'
        : 'Your choices and how to reach us\nYou can review uses of your data and existing permissions under Me → Privacy & AI. Use Manage permissions to change a choice. Withdrawal stops new processing for the relevant use. Use the deletion controls to request removal of existing data.',
      zh ? '提供资料导出的版本可在同一页的「下载我的资料」提交请求。注销账号可从「我 → 账号管理 → 注销账号」发起，按页面提示验证身份并查看进度。无法使用相关入口、没有账号，或对涉及你的资料有疑问时，可通过本文开头的公开渠道联系运营者。'
        : 'Where export is available, select Download my data on the same page to request a copy. To request account deletion, open Me → Manage account → Delete account and follow the instructions for identity verification and progress updates. If you cannot access these controls, do not have an account or have a question about information concerning you, use the public contact above.',
    ].join('\n\n') + '\n'
  }
  const fingerprint = createHash('sha256').update(JSON.stringify([noticeId, version, bodies['zh-CN'], bodies.en])).digest('hex')
  return { previousVersion: config.previousVersion, version, bodies, publicContact: contact, fingerprint }
}

export async function publishPrivacyNotice(pool, notice, reviewedFingerprint) {
  const digest = createHash('sha256').update(JSON.stringify([noticeId, notice.version, notice.bodies['zh-CN'], notice.bodies.en])).digest('hex')
  if (!reviewedFingerprint || reviewedFingerprint !== digest || digest !== notice.fingerprint) throw Error('The reviewed SHA-256 must match the current bilingual text. Run check and review both documents.')
  const contact = contactText(notice.publicContact)
  if (notice.bodies.en.split('\n')[3] !== 'Public contact for privacy questions and rights requests: ' + contact ||
      notice.bodies['zh-CN'].split('\n')[3] !== '隐私问题与权利请求的公开联系渠道：' + contact) throw Error('The contact must match both reviewed documents.')
  const db = await pool.connect()
  try {
    await db.query('BEGIN')
    // Share the Identity migration lock so release roles need only SELECT and INSERT on policy_versions.
    await db.query('SELECT pg_advisory_xact_lock($1)', [6427301])
    const { rows: [latest] } = await db.query(
      "SELECT id, version, public_contact, document_zh_cn, document_en, effective_at <= statement_timestamp() AND (retired_at IS NULL OR retired_at > statement_timestamp()) AS active FROM policy_versions WHERE kind = 'privacy_notice' ORDER BY version DESC LIMIT 1",
    )
    if (latest?.id !== noticeId || !latest.active) throw Error('No matching active privacy notice, or another release is already scheduled. Check the release history.')
    let result = 'published'
    if (latest.version === notice.version && latest.public_contact === contact && latest.document_zh_cn === notice.bodies['zh-CN'] && latest.document_en === notice.bodies.en) {
      result = 'already published'
    } else {
      if (latest.version !== notice.previousVersion) throw Error('The database privacy notice version changed. Check the previous version before publishing.')
      await db.query(
        "INSERT INTO policy_versions (id, kind, version, document_zh_cn, document_en, public_contact) VALUES ($1, 'privacy_notice', $2, $3, $4, $5)",
        [noticeId, notice.version, notice.bodies['zh-CN'], notice.bodies.en, contact],
      )
    }
    await db.query('COMMIT')
    return result
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  } finally {
    db.release()
  }
}

async function main() {
  const [action, file, fingerprint, ...extra] = process.argv.slice(2)
  if (!file || extra.length || (action === 'check' ? fingerprint !== undefined : action !== 'publish' || !/^[0-9a-f]{64}$/.test(fingerprint ?? ''))) {
    throw Error('Usage: privacy-notice.mjs check <private-config.json> | publish <private-config.json> <reviewed-sha256>')
  }
  const notice = preparePrivacyNotice(JSON.parse(await readFile(file, 'utf8')))
  if (action === 'check') {
    process.stdout.write(notice.bodies['zh-CN'] + '\n' + notice.bodies.en + '\nSHA-256 ' + notice.fingerprint + '\n')
    return
  }
  if (!process.env.DATABASE_URL) throw Error('Set DATABASE_URL for the intended Identity release database.')
  const { Pool } = await import('pg')
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000, statement_timeout: 10000 })
  try {
    const result = await publishPrivacyNotice(pool, notice, fingerprint)
    console.log('Privacy notice v' + notice.version + ' ' + result + ' (' + notice.fingerprint + ').')
  } finally { await pool.end() }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1 })
}
