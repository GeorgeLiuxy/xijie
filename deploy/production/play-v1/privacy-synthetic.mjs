// Offline only. No database calls, live fetches or publication. The reviewed
// v8 bodies contain an operator email, so build the full text outside Git.
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { preparePrivacyNotice } from '../../../backend/services/identity/scripts/privacy-notice.mjs'
import { reviewText } from '../../../backend/services/identity/scripts/photo-review-notice.mjs'

const id = '014ab349-a7c7-4764-98ec-c00cbec15e15'
const contact = 'https://app.reunion.chat/privacy-help'
const locales = ['zh-CN', 'en']
const scopes = {
  private_story_storage: 2, private_person_photo_storage: 2,
  private_photo_storage: 2, virtual_gift_storage: 1,
}
const pins = {
  // Original publication receipt in deploy/operations/ROLLOUT.md.
  8: 'f5acea7361e5ae1f69f9353e74214e5479dc3ec7c05e9f2c011959942a8c9e36',
  9: '82e31f40d870deae85b0aded3c6d38b60d35f9ab1a3f414d98798ceeb0f517b9',
}

const additions = {
  'zh-CN': {
    google: 'Google 登录\n如果你选择用 Google 登录，西界会使用 Google 返回的账号标识和已验证的邮箱地址核实身份、检查账号关联并处理登录。使用 Google 登录不会自动开启消息通知或授予 AI 处理权限。',
    alerts: 'Android 消息通知\n你可以在「我 → 消息通知」为当前设备开启或关闭私聊提醒。只有你主动开启后，应用才会向 Google Firebase 云消息传递服务（FCM）请求推送令牌。Firebase 处理应用安装标识和推送令牌。西界将这台设备的通知绑定到当前账号和登录会话，加密保存推送令牌，并使用随机安装编号、时区、免打扰时段、静音选择和投递状态来安排提醒。\n发送提醒时，西界向 FCM 提供推送令牌、随机绑定编号和投递编号。提醒中不含聊天正文、人物姓名或照片。',
    recipients: '选择 Google 登录或开启 Android 消息通知时，Google 或其 Firebase 服务会按上述用途处理相应信息。',
    retention: '西界服务器核对并完成关闭通知的请求后，会移除这台设备的通知绑定和关联投递记录。注销清理也会移除这些记录。为避免重复处理通知设置请求，系统会记录请求编号和摘要，后台定期清理超过 7 天的记录。',
  },
  en: {
    google: 'Google sign-in\nIf you choose Google sign-in, Elynear uses the account identifier and verified email address returned by Google to verify your identity, check account links and sign you in. Signing in with Google does not turn on notifications or grant permission for AI processing.',
    alerts: 'Android message notifications\nIn Me → Message notifications, you can turn private chat alerts on or off for this device. The app requests a push token from Google Firebase Cloud Messaging (FCM) only after you opt in. Firebase processes an app installation ID and the push token. Elynear links this device to your account and session for notifications, stores the token in encrypted form and uses a random installation ID, your time zone, quiet hours, mute settings and delivery status to manage alerts.\nTo send an alert, Elynear provides FCM with the push token and random IDs for the device binding and delivery. Alerts contain no chat text, character names or photos.',
    recipients: 'If you choose Google sign-in or enable Android message notifications, Google or its Firebase service processes the relevant information for the purposes described above.',
    retention: 'Once our server verifies and completes your request to turn off alerts, it removes the notification binding for this device and its linked delivery records. Account deletion also removes these records. To avoid processing notification settings requests twice, we record request IDs and digests and periodically clear entries older than 7 days.',
  },
}

// The public text route may omit the final LF. All interior whitespace, both
// documents and their order must still match the exact release fingerprint.
function checkedBodies(bodies, version) {
  if (version !== 8 && version !== 9) throw Error('Expected notice v8 or v9')
  const texts = locales.map(locale => bodies[locale].replace(/^\uFEFF/, '').replaceAll('\r\n', '\n').replace(/\n?$/, '\n'))
  const sha = createHash('sha256').update(JSON.stringify([id, version, ...texts])).digest('hex')
  if (sha !== pins[version]) throw Error('Unexpected bilingual privacy notice v' + version + ' SHA-256: ' + sha)
  return { 'zh-CN': texts[0], en: texts[1] }
}

export function verifySyntheticSnapshot(index, bodies, version) {
  checkedBodies(bodies, version)
  for (const locale of locales) {
    const rows = index[locale]
    for (const [kind, expected] of Object.entries({privacy_notice:version, ...scopes})) {
      const matches = rows.filter(row => row.kind === kind)
      const row = matches[0]
      if (matches.length !== 1 || row.version !== expected || row.locale !== locale || row.decisionRequired !== true ||
          row.documentUrl !== '/v1/policies/' + row.id + '/' + expected + '?locale=' + locale ||
          (kind === 'privacy_notice' ? row.id !== id || row.publicContact !== contact : row.materialScope !== 'synthetic_only'))
        throw Error('Unexpected ' + locale + ' policy: ' + kind)
    }
  }
  return pins[version]
}

export function prepareSyntheticDisclosure(bodies) {
  const source = checkedBodies(bodies, 8)
  const config = {previousVersion:8, publicContact:contact, operationsAnalytics:true, photoReviewMode:'manual'}
  // Only this exact v8 has these paragraphs. The shared generator adds the
  // analytics clauses, photo review, contact and account controls itself.
  const paragraphs = {}
  for (const locale of locales) {
    const p = paragraphs[locale] = source[locale].trimEnd().split('\n\n')
    const {google, alerts, recipients, retention} = additions[locale]
    const afterHeading = text => text.slice(text.indexOf('\n') + 1)
    config[locale] = {
      operator:'Elynear',
      dataUses:[afterHeading(p[2]), p[3], google, alerts, ...p.slice(4,8)].join('\n\n'),
      recipientsAndRegions:afterHeading(p[11]) + '\n\n' + recipients,
      retention:[afterHeading(p[12]), retention, ...p.slice(13,17)].join('\n\n'),
    }
  }
  const notice = preparePrivacyNotice(config)
  const manual = reviewText('manual')
  // Independently reconstruct the allowed edit. Fail on changes to contact,
  // synthetic-only limits, analytics, rights, payment status or other text.
  for (const locale of locales) {
    const p = paragraphs[locale]
    const {google, alerts, recipients, retention} = additions[locale]
    p[0] = p[0].replace('8', '9')
    p[10] = locale === 'en' ? manual.en : manual.zh
    p[11] += '\n\n' + recipients
    p[12] += '\n\n' + retention
    p.splice(4, 0, google, alerts)
    if (notice.bodies[locale] !== p.join('\n\n') + '\n') throw Error('Unreviewed edit to ' + locale + ' policy')
  }
  checkedBodies(notice.bodies, 9)
  return {config, notice}
}

export async function readBodies(dir) {
  const read = lang => readFile(join(dir, 'privacy_notice.' + lang + '.txt'), 'utf8')
  return { 'zh-CN': await read('zh'), en: await read('en') }
}

async function main([action, source, target, ...extra]) {
  if (!source || extra.length || !['draft','check-v8','check-v9'].includes(action) || action !== 'draft' && target)
    throw Error('Usage: privacy-synthetic.mjs draft <v8-folder> [new-private-folder] | check-v8|check-v9 <snapshot-folder>')
  const bodies = await readBodies(source)
  const index = {}
  for (const locale of locales)
    index[locale] = JSON.parse((await readFile(join(source, 'current.' + locale + '.json'), 'utf8')).replace(/^\uFEFF/, '')).data
  const sha = verifySyntheticSnapshot(index, bodies, action === 'check-v9' ? 9 : 8)
  if (action !== 'draft') {
    console.log(action, 'synthetic_only', sha)
    return
  }
  const {config, notice} = prepareSyntheticDisclosure(bodies)
  if (target) {
    await mkdir(target, {mode:0o700})
    const write = (name, data) => writeFile(join(target, name), data, {flag:'wx', mode:0o600})
    await write('privacy-synthetic.candidate.json', JSON.stringify(config, null, 2) + '\n')
    await write('privacy_notice.en.txt', notice.bodies.en)
    await write('privacy_notice.zh.txt', notice.bodies['zh-CN'])
  }
  console.log('Unpublished privacy v' + notice.version, 'SHA-256', notice.fingerprint)
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url)
  await main(process.argv.slice(2))
