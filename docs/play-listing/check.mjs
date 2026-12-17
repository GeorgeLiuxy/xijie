// Validate exported files and keep the offline bilingual proof in sync. Node 22+.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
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
const phones = ['01-chat.png','02-world.png','03-memory.png','04-letter.png','05-moments.png','06-dates.png','07-discover.png']
assert(phones.length >= 4 && phones.length <= 8)
const sections = ['zh-CN','en-US'].map(locale => {
  const zh = locale === 'zh-CN'
  const title = copy(locale+'/title.txt', 30)
  const short = copy(locale+'/short.txt', 80)
  const full = copy(locale+'/full.txt', 4000)
  const release = copy(locale+'/release.txt', 500)
  const alt = JSON.parse(read(locale+'/alt.json'))
  // The free listing must remain accurate when scheduled AI replies are disabled.
  const claims = [short, full, alt['04-letter.png'], read('feature.html')].join('\n')
  assert.doesNotMatch(claims, /明早.*回信|回信.*明早|tomorrow morning|in the morning/i)
  assert.match(full, zh ? /合成素材/ : /synthetic media/)
  assert.match(full, zh ? /人工审核/ : /manual review/)
  assert.deepEqual(Object.keys(alt), ['feature.png', ...phones], 'Upload order or alt text differs')
  assert.deepEqual(readdirSync(path(locale+'/')).filter(n=>n.endsWith('.png')).sort(), [...phones,'feature.png'])
  const figure = name => {
    const href = locale + '/' + name
    const feature = name === 'feature.png'
    if (feature) png(href,1024,500)
    else png(href,1080,1920)
    assert(typeof alt[name]==='string' && alt[name].trim() && alt[name].length <= 140, href)
    return '<a class="'+(feature?'hero':'shot')+'" href="'+href+'"><img width="'+(feature?1024:1080)+'" height="'+(feature?500:1920)+'" src="'+href+'" alt="'+escape(alt[name])+'"></a>'
  }
  const description = full.split('\n\n').map((p,i)=>i===2||i===4||i===8?'<h3>'+p+'</h3>':'<p>'+p+'</p>').join('')
  return `<section lang="${locale}" id="${locale}">
<header><a class="icon" href="icon.png"><img src="icon.png" alt="Elynear"></a>
<div><h1>${title}</h1><p>${short}</p></div></header>
${figure('feature.png')}
<div class="rail"><div class="phones" tabindex="0" aria-label="${zh?'手机截图':'Phone screenshots'}">${phones.map(figure).join('')}</div></div>
<details><summary>${zh?'关于西界':'About this app'}</summary><div class="story">${description}</div></details>
<details><summary>${zh?'版本说明':'Release notes'}</summary><p>${release}</p></details>
</section>`
})
const html = `<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>西界 · Elynear | Google Play</title>
<style>
*{box-sizing:border-box}
:root{color-scheme:light dark;--page:#fff;--ink:#161d2e;--mute:#475163;--line:#e1e4ea;--accent:#2851a7}
@media(prefers-color-scheme:dark){:root{--page:#11151e;--ink:#f7f4f1;--mute:#b6bdd0;--line:#343949;--accent:#afc8ff}}
body{background:var(--page);color:var(--ink);max-width:1112px;margin:auto;padding:0 28px 36px;font:16px/1.55 system-ui,"Microsoft YaHei",sans-serif}
nav,header{display:flex;align-items:center;gap:20px}
nav{padding:15px 0;font-size:14px;border-bottom:1px solid var(--line)}
nav span{margin-right:auto;color:var(--mute)}
a{color:inherit;text-decoration:none}
nav a[aria-current]{color:var(--accent);font-weight:650}
header{margin:30px 0 26px;gap:24px}
.icon{flex:0 0 90px}
img{display:block;width:100%;height:auto}
.icon img{border-radius:22%}
h1{margin:0;font-size:clamp(24px,3.5vw,34px);font-weight:550;line-height:1.25;letter-spacing:-.025em}
p{white-space:pre-wrap;margin:8px 0;color:var(--mute)}
header p{margin:7px 0 0}
.hero,.shot{display:block;border-radius:15px;overflow:hidden}
.phones{display:flex;overflow-x:auto;gap:14px;scroll-snap-type:x proximity;scrollbar-width:thin;scrollbar-color:var(--line) transparent;padding:0 0 13px;margin:17px 0 6px}
.shot{scroll-snap-align:start;flex:0 0 calc((100% - 42px)/4)}
details{padding:16px 0;border-top:1px solid var(--line)}
summary{font-size:19px;font-weight:550;cursor:pointer}
summary::marker{color:var(--mute);font-size:14px}
.story{max-width:700px;line-height:1.8;padding:0 4px}.story h3{margin:1em 0 .15em}
footer{font-size:13px;border-top:1px solid var(--line);padding-top:14px;color:var(--mute)}
dialog{inset:0;max-width:100%;max-height:100dvh;padding:0;border:0;background:transparent;color:#fff;overflow:visible}
dialog::backdrop{background:#060a16ed}
dialog img{max-height:82dvh;max-width:94vw;width:auto;object-fit:contain;border-radius:9px;margin:auto}
.controls{display:flex;justify-content:center;align-items:center;gap:26px;margin:8px auto}
button{border:none;color:inherit;background:transparent;font-size:25px;cursor:pointer;min-width:44px;min-height:44px}
button:disabled{opacity:.2}
#close{position:fixed;top:8px;right:12px;z-index:2;border-radius:50%;background:#0a112bc9}
@media(max-width:760px){body{padding:0 18px 30px;font-size:14px}nav{gap:12px;font-size:13px}header{margin:22px 0;gap:15px;align-items:flex-start}.icon{flex-basis:68px}h1{font-size:22px}
.phones{gap:10px;scroll-snap-type:x mandatory;margin-top:13px}.shot{flex-basis:46%}.hero,.shot{border-radius:10px}summary{font-size:17px}}
</style>
<nav><span>Google Play · 商店预览</span><a href="#zh-CN">简体中文</a><a href="#en-US" lang="en">English</a></nav>
${sections.join('\n')}
<footer>上架前预览 · 截图使用虚构示例。横向滚动浏览，点图放大。<br>Listing preview with fictional examples. Swipe to browse or open an image.</footer>
<dialog><button id="close" aria-label="关闭 Close">×</button><img alt="">
<div class="controls"><button id="prev" aria-label="上一张 Previous">‹</button><output></output><button id="next" aria-label="下一张 Next">›</button></div></dialog>
<script>
const all = s => Array.from(document.querySelectorAll(s))
const dialog = document.querySelector('dialog')
let index = 0, images = [], start
function selectLocale(){
  const lang = location.hash==='#en-US'?'en-US':'zh-CN'
  document.documentElement.lang=lang
  all('section').forEach(s=>s.hidden=s.id!==lang)
  all('nav a').forEach(a=>a.toggleAttribute('aria-current',a.hash==='#'+lang))
  scrollTo(0,0)
}
all('nav a').forEach(a=>a.onclick=e=>{e.preventDefault();history.pushState({},'',a.hash);selectLocale()})
window.addEventListener('popstate',selectLocale)
selectLocale()
function openAt(i){
  if(i<0||i>=images.length)return
  index=i
  const pic=dialog.querySelector('img')
  pic.src=images[i].href
  pic.alt=images[i].querySelector('img').alt
  dialog.querySelector('output').textContent=(i+1)+' / '+images.length
  dialog.querySelector('#prev').disabled=i===0
  dialog.querySelector('#next').disabled=i===images.length-1
  if(!dialog.open)dialog.showModal()
}
all('section a').forEach(a=>a.onclick=e=>{
  if(e.metaKey||e.ctrlKey||e.shiftKey)return
  e.preventDefault()
  images=a.classList.contains('shot')?Array.from(a.closest('section').querySelectorAll('.shot')):[a]
  openAt(images.indexOf(a))
})
dialog.querySelector('#close').onclick=()=>dialog.close()
dialog.querySelector('#prev').onclick=()=>openAt(index-1)
dialog.querySelector('#next').onclick=()=>openAt(index+1)
dialog.onkeydown=e=>{if(e.key==='ArrowLeft')openAt(index-1);if(e.key==='ArrowRight')openAt(index+1)}
dialog.ontouchstart=e=>start=e.changedTouches[0].clientX
dialog.ontouchend=e=>{const dx=e.changedTouches[0].clientX-start;if(Math.abs(dx)>48)openAt(index-Math.sign(dx))}
dialog.onclick=e=>{if(e.target===dialog)dialog.close()}
</script>
</html>`
if (process.argv.includes('--write')) writeFileSync(path('index.html'), html+'\n')
else assert.equal(read('index.html'), html, 'Run node docs/play-listing/check.mjs --write to refresh')
