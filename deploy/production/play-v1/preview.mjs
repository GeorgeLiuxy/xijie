// Local draft review only. This path has no database or publication operations.
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { candidate } from './check.mjs'
import { sendPublicPolicyPage } from '../../../backend/services/identity/dist/public-policy-page.js'

const { notice, material } = await candidate()
const target = resolve('.tmp/play-v1/review')
await mkdir(target, {recursive:true})
const row = {
  version:notice.version, public_contact:notice.publicContact,
  document_en:notice.bodies.en, document_zh_cn:notice.bodies['zh-CN'],
}
for (const locale of ['zh-CN','en']) {
  let text = locale === 'en' ? '# Draft for operator review · Unpublished' : '# 运营者审核草案 · 尚未发布'
  for (const page of ['privacy','delete-account']) {
    let code, html
    const response = {
      status(value){ code = value; return this }, set(){ return this }, type(){ return this },
      send(value){ html = value },
    }
    sendPublicPolicyPage(response,page,locale,row,true)
    if (code !== 200 || !html.includes('/privacy-help') || html.includes('<script') ||
        (page === 'delete-account' && !html.includes('/?action=delete-account'))) {
      throw Error('Failed to render ' + page + ' for ' + locale)
    }
  }
  text += '\n\n' + notice.bodies[locale]
  for (const p of material.policies) text += '\n\n---\n\n' + (locale === 'en' ? p.en : p.zh)
  await writeFile(join(target, 'policy-' + locale + '.md'),text + '\n')
  console.log(locale, 'OK')
}
