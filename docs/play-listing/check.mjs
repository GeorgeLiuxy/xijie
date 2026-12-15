// Validate exported files and keep the offline bilingual proof in sync. Node 22+.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { crc32 } from 'node:zlib'

const path = name => new URL(name, import.meta.url)
const read = name => readFileSync(path(name), 'utf8').replaceAll('\r\n', '\n').trim()
const escape = s => s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;')
const copy = (name, limit) => {
  const text = read(name)
  assert(text.length && text.length <= limit, name)
  console.log(name, text.length + '/' + limit)
  return escape(text)
}
function png(name, width, height, alpha = false) {
  const file = readFileSync(path(name))
  assert.equal(file.toString('hex', 0, 8), '89504e470d0a1a0a', name)
  assert.equal(file.readUInt32BE(16), width, name)
  assert.equal(file.readUInt32BE(20), height, name)
  assert.equal(file[24], 8, name)
  assert.equal(file[25], alpha ? 6 : 2, name)
  assert(file.length < (alpha ? 1 : 8) * 1024 * 1024, name)
  let pos = 8
  for (;;) {
    const end = pos + 8 + file.readUInt32BE(pos)
    assert.equal(crc32(file.subarray(pos + 4, end)), file.readUInt32BE(end), name)
    if (file.toString('ascii', pos+4, pos+8) === 'IEND') {
      assert.equal(end + 4, file.length, name)
      break
    }
    pos = end + 4
  }
  console.log(name, width + '×' + height, alpha ? 'RGBA' : 'RGB', file.length)
}

png('icon.png', 512, 512, true)
copy('app-access-en.txt', 500)
const phones = ['01-chat.png', '02-memory.png', '03-discover.png', '04-world.png']
const sections = ['zh-CN','en-US'].map(locale => {
  const zh = locale === 'zh-CN'
  const title = copy(locale+'/title.txt', 30)
  const short = copy(locale+'/short.txt', 80)
  const full = copy(locale+'/full.txt', 4000)
  const release = copy(locale+'/release.txt', 500)
  const alt = JSON.parse(read(locale+'/alt.json'))
  const figure = name => {
    const href = locale + '/' + name
    if (name === 'feature.png') png(href,1024,500)
    else png(href,1080,1920)
    assert(alt[name] && alt[name].length <= 140, href)
    return '<a href="'+href+'"><img src="'+href+'" alt="'+escape(alt[name])+'"></a>'
  }
  return `<section lang="${locale}" id="${locale}">
<header><a href="icon.png"><img src="icon.png" alt="Elynear"></a>
<div><h1>${title}</h1><p>${short}</p></div></header>
${figure('feature.png')}
<div class="phones">${phones.map(figure).join('')}</div>
<details><summary>${zh?'完整介绍和版本说明':'Full description and release notes'}</summary>
<p>${full}</p><h2>${zh?'版本说明':'Release notes'}</h2><p>${release}</p></details>
</section>`
})
const html = `<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>西界 · Elynear | Google Play</title>
<style>
*{box-sizing:border-box}body{background:#fff9f1;color:#18274d;margin:0 auto;max-width:1072px;padding:0 24px 64px;font:16px/1.6 system-ui,sans-serif}
nav{display:flex;align-items:center;gap:18px;padding:17px 0;font-size:14px;border-bottom:1px solid #dbcfc5}nav span{margin-right:auto}nav a{color:#3555aa}
header{display:flex;align-items:center;gap:20px;margin:26px 0}header img{width:86px;border-radius:21px;box-shadow:0 4px 25px #c5ae9b60}
h1{margin:0;font:500 36px Georgia,serif}p{white-space:pre-wrap;margin:8px 0 0;max-width:72ch}
img{display:block;width:100%;border-radius:12px}section{padding:1px 0 28px;border-bottom:1px solid #dbcfc5}
.phones{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin:12px 0 20px}details{padding:10px 0}summary{cursor:pointer}h2{font-size:18px}
@media(max-width:660px){body{padding:0 14px 30px;font-size:14px}nav{gap:10px;font-size:12px}header img{width:62px}h1{font-size:26px}.phones{grid-template-columns:1fr 1fr}}
</style>
<nav><span>Elynear · 商店预览</span><a href="#zh-CN">简体中文</a><a href="#en-US">English</a></nav>
<p>界面来自本地合成测试，正式发布前须对照 Play 安装包。点击素材可查看原图。</p>
<p lang="en">Local previews with fictional test content. Check against the Play build before publishing.</p>
${sections.join('\n')}
</html>`
if (process.argv.includes('--write')) writeFileSync(path('index.html'), html+'\n')
else assert.equal(read('index.html'), html, 'Run node docs/play-listing/check.mjs --write to refresh')
