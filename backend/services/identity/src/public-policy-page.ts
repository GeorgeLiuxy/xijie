import { createHash } from 'node:crypto'
import { domainToASCII } from 'node:url'
import type { Response } from 'express'
import { contactText } from '../shared/public-contact.mjs'
import type { ConsentStore, PolicyLocale } from './consent-store.js'

type Notice = Awaited<ReturnType<ConsentStore['publicPrivacyNotice']>> | null
type Page = 'privacy' | 'delete-account'

function escape(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}

// Match the two reviewed documents published by scripts/privacy-notice.mjs.
// The development notice has no public contact. Do not guess an address from free text.
function published(notice: Notice, locale: PolicyLocale) {
  if (!notice?.public_contact) return null
  let contact: string
  try { contact = contactText(notice.public_contact) } catch { return null }
  const en = notice.document_en
  const cn = notice.document_zh_cn
  if (!en.startsWith('Elynear (西界) Privacy Policy · Version ' + notice.version + '\n\nService operator: ') ||
      !cn.startsWith('西界隐私政策 · 第 ' + notice.version + ' 版\n\n服务运营者：') ||
      en.split('\n', 4)[3] !== 'Public contact for privacy questions and rights requests: ' + contact ||
      cn.split('\n', 4)[3] !== '隐私问题与权利请求的公开联系渠道：' + contact) return null

  const zh = locale === 'zh-CN'
  const body = zh ? cn : en
  const start = zh ? '\n\n保存期限与删除安排\n' : '\n\nRetention and deletion\n'
  const end = zh ? '\n\n你的选择与联系途径\n' : '\n\nYour choices and how to reach us\n'
  const sections = body.split(start)
  const retention = sections[1]?.split(end)
  if (sections.length !== 2 || retention?.length !== 2 || !retention[0].trim()) return null
  const email = !contact.startsWith('https://')
  const [local, host] = contact.split('@')
  const href = email ? 'mailto:' + encodeURIComponent(local) + '@' + domainToASCII(host) : new URL(contact).href
  return { body, retention: retention[0], contact, href, email }
}

const css = `
:root{color-scheme:light dark;--bg:#fffdfa;--ink:#172440;--soft:#475574;--link:#3758c8;--line:#d8e0f5}
@media(prefers-color-scheme:dark){:root{--bg:#10162b;--ink:#f5f6ff;--soft:#c4cbea;--link:#a8bcff;--line:#354367}}
body{margin:0;background:var(--bg);color:var(--ink);font:1rem/1.7 system-ui,sans-serif;overflow-wrap:anywhere}
main{max-width:42rem;margin:auto;padding:1.25rem max(1.25rem,env(safe-area-inset-left)) 3rem}
header,strong{display:flex;align-items:center;gap:.7rem}header{justify-content:space-between;margin-bottom:2.3rem}
img{border-radius:24%}strong{font-size:1.1rem}h1,h2{line-height:1.3;text-wrap:balance}
h1{font-size:clamp(1.65rem,5vw,2.2rem)}h2{font-size:1.18rem;margin-top:2rem}
p{color:var(--soft);white-space:pre-wrap;margin-block:.7rem}
a{color:var(--link);text-underline-offset:.2em}a:focus-visible{outline:3px solid currentColor;outline-offset:4px}
.action{display:inline-block;margin-top:.5rem;padding:.7rem 1.35rem;line-height:1.5;background:var(--link);color:var(--bg);font-weight:600;text-decoration:none;border-radius:2rem}
footer{margin-top:2rem;padding-top:1rem;border-top:1px solid var(--line)}
`
const styleHash = createHash('sha256').update(css).digest('base64')

export function sendPublicPolicyPage(res: Response, page: Page, locale: PolicyLocale, notice: Notice, selfService = false) {
  const policy = published(notice, locale)
  const zh = locale === 'zh-CN'
  const deletion = page === 'delete-account'
  const other = zh ? 'en' : 'zh-CN'
  const title = deletion ? (zh ? '申请注销西界账号' : 'Delete your Elynear account') : (zh ? '西界隐私政策' : 'Elynear Privacy Policy')
  const switchPage = '/v1/policies/' + (deletion ? 'privacy' : 'delete-account') + '?locale=' + locale
  const switchLabel = deletion ? (zh ? '阅读隐私政策' : 'Read the privacy policy') : (zh ? '申请注销账号' : 'Request account deletion')
  const helpDesk = policy?.href === 'https://app.reunion.chat/privacy-help'
  const helpLink = helpDesk && policy
    ? `<a href="${escape(policy.href)}?locale=${locale}" rel="noreferrer">${zh ? '提交或查询隐私工单' : 'Open or check a privacy request'}</a>`
    : ''
  let content: string
  if (!policy) {
    content = '<p>' + (zh ? '此页面暂时无法打开，请稍后再试。' : 'This page is temporarily unavailable. Please try again later.') + '</p>'
  } else if (!deletion) {
    const [heading, ...paragraphs] = policy.body.trimEnd().split('\n\n')
    content = '<h1>' + escape(heading) + '</h1>' +
      '<p><a href="' + switchPage + '">' + switchLabel + '</a>' + (helpLink ? ' · ' + helpLink : '') + '</p>' +
      paragraphs.map(text => '<p>' + escape(text) + '</p>').join('')
  } else {
    const subject = zh ? '申请注销西界账号及删除相关资料' : 'Request to delete my Elynear account and associated data'
    const href = policy.href + (policy.email ? '?subject=' + encodeURIComponent(subject) : '')
    const action = policy.email ? (zh ? '撰写申请邮件' : 'Compose request email') : (zh ? '前往联系页面' : 'Open contact page')
    content = `<h1>${title}</h1>
      ${selfService ? `<p>${zh ? '可直接使用浏览器。登录后请核对当前账号，重新验证身份并确认注销。仅打开此页不会删除资料。' : 'Use your browser to sign in, check the account, verify your identity and confirm deletion. Visiting this page does not delete anything.'}</p>
      <a class="action" href="/?action=delete-account">${zh ? '前往核对账号' : 'Review my account'}</a>
      <h2>${zh ? '无法登录？' : 'Can’t sign in?'}</h2>` : ''}
      <p>${zh ? '即使已经卸载西界，也可以通过以下渠道联系运营者。请发送“' + subject + '”，并按回复指引验证账号归属。'
        : 'Even if you have uninstalled the app, contact the operator below. Send “' + subject + '” and follow the reply to verify account ownership.'}</p>
      ${helpLink || `<a${selfService ? '' : ' class="action"'} href="${escape(href)}" rel="noreferrer">${action}</a>`}
      <p>${escape(policy.contact)}</p>
      <p>${zh ? '请勿发送密码、验证码或私人回忆。打开链接不会自动提交申请或注销账号。'
        : 'Keep passwords, verification codes and personal memories private. Opening the link does not submit a request or delete your account.'}</p>
      <h2>${zh ? '在应用中申请' : 'Request deletion in the app'}</h2>
      <p>${zh ? '打开「我 → 账号管理 → 注销账号」，按提示验证身份并确认。如需保留副本，请先在「隐私与 AI 说明」中导出资料。'
        : 'Go to Me → Manage account → Delete account. Verify your identity and confirm. To keep a copy, export your data under Privacy & AI first.'}</p>
      <h2>${zh ? '哪些资料会被删除' : 'What gets deleted'}</h2>
      <p>${zh ? '申请受理后，所有设备将退出登录，系统将开始清除账号及关联的人物、对话、珍藏、私人动态和媒体资料。注销无法撤销。'
        : 'Once accepted, you are signed out on all devices. Deletion begins for your account, characters, conversations, treasured memories, private posts and associated media. This cannot be undone.'}</p>
      <h2>${zh ? '保存期限与删除安排' : 'Retention and deletion'}</h2>
      <p>${escape(policy.retention)}</p>`
  }
  res.status(policy ? 200 : 503).set({
    'Content-Language': locale,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': `default-src 'none'; style-src 'sha256-${styleHash}'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`,
  }).type('html').send(`<!doctype html>
<html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · Elynear</title><style>${css}</style></head>
<body><main><header><strong><img src="/elynear.png" width="40" height="40" alt="">Elynear · 西界</strong>
<a lang="${other}" hreflang="${other}" href="?locale=${other}">${zh ? 'English' : '简体中文'}</a></header>
${content}${policy ? '<footer><a href="' + switchPage + '">' + switchLabel + '</a></footer>' : ''}
</main></body></html>`)
}
