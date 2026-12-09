'use strict'
const $ = id => document.getElementById(id)
const scenes = { courtyard: '日光庭院', tide: '潮汐回廊', isles: '折光星屿', cabin: '船舱' }
const times = { day: '白天', sunset: '黄昏', night: '夜晚' }
const files = new Map()
let token, state, source, draft, scene = 'courtyard', time = 'day'
let previewId = 0, imageUrl, timer, dirty = false, busy = false
const entry = () => draft.scenes[scene]
const slot = () => scene + '-' + time + '.webp'
const named = id => state.history.find(item => item.id === id)?.name || id
const stamp = item => item.created ? new Date(item.created).toLocaleString('zh-CN', { hour12: false }) : '随应用提供'

async function api(path, options = {}) {
  const response = await fetch('/api/' + path, {
    ...options, headers: { ...options.headers, Authorization: 'Bearer ' + token }, cache: 'no-store',
  })
  if (!response.ok) throw new Error((await response.json()).error || '请求失败')
  return path.startsWith('assets/') ? response.blob() : response.json()
}

function message(value, error = false) {
  clearTimeout(timer)
  $('status').textContent = value
  $('status').classList.toggle('error', error)
  $('status').hidden = false
  timer = setTimeout(() => { $('status').hidden = true }, error ? 8000 : 4000)
}
async function run(action) {
  if (busy) return
  busy = $('studio').inert = true
  try { await action() }
  catch (error) { message(error.message, true) }
  finally { busy = $('studio').inert = false }
}
function ask(title, detail, label) {
  $('question').textContent = title
  $('detail').textContent = detail
  $('accept').textContent = label
  const dialog = $('confirm')
  dialog.returnValue = 'cancel'
  dialog.showModal()
  return new Promise(resolve => {
    dialog.onclose = () => resolve(dialog.returnValue === 'ok')
  })
}

function update() {
  const active = state.current.revision === source.manifest.revision
  const original = source.manifest.scenes
  let changed = false
  for (const button of $('scenes').children) {
    const id = button.value
    const edited = JSON.stringify(draft.scenes[id]) !== JSON.stringify(original[id]) ||
      Object.keys(times).some(t => files.has(id + '-' + t + '.webp'))
    button.classList.toggle('changed', edited)
    button.setAttribute('aria-pressed', id === scene)
    changed ||= edited
  }
  dirty = changed || $('name').value !== source.name
  $('version').textContent = dirty ? '有未保存的修改' : active ? '正在使用' : '已保存，可发布'
  $('save').disabled = !dirty
  $('publish').disabled = dirty || active
  $('publish').textContent = active && !dirty ? '当前生效版本' : '发布此版本'
  $('title').textContent = entry().title[0].trim() || scenes[scene]
  const [yaw, pitch] = entry().hotspot
  $('marker').hidden = !Number.isFinite(yaw) || !Number.isFinite(pitch) || Math.abs(yaw) > 180 || Math.abs(pitch) > 85
  $('marker').style.left = (50 + yaw / 3.6) + '%'
  $('marker').style.top = (50 - pitch / 1.8) + '%'
}

async function preview() {
  const current = ++previewId
  const pending = files.get(slot())
  for (const button of $('times').children) button.setAttribute('aria-pressed', button.value === time)
  $('loading').hidden = false
  $('loading').textContent = '正在载入全景图…'
  $('dimensions').textContent = ''
  $('filename').textContent = pending?.name || slot()
  $('fileinfo').textContent = pending ? '新图片 · 未保存' : '沿用已保存的图片'
  $('undo').hidden = !pending
  let next
  try {
    const blob = pending || await api('assets/' + entry().images[time])
    if (current !== previewId) return
    next = URL.createObjectURL(blob)
    const image = new Image()
    image.src = next
    await image.decode()
    if (current !== previewId) return
    $('picture').src = next
    if (imageUrl) URL.revokeObjectURL(imageUrl)
    imageUrl = next
    next = null
    $('dimensions').textContent = image.width + ' × ' + image.height + '  ·  ' + (blob.size / 1048576).toFixed(2) + ' MiB'
    $('loading').hidden = true
  } catch (error) {
    if (current === previewId) $('loading').textContent = '无法预览图片。' + error.message
  } finally { if (next) URL.revokeObjectURL(next) }
}

function openScene(id) {
  scene = id
  $('code').textContent = scenes[id] + '  /  ' + id.toUpperCase()
  ;[$('zh').value, $('en').value] = entry().title
  ;[$('yaw').value, $('pitch').value] = entry().hotspot
  update()
  preview()
}

function load(item) {
  source = item
  draft = structuredClone(item.manifest)
  files.clear()
  $('name').value = item.name
  $('history').replaceChildren(...state.history.map(row =>
    new Option(row.name + ' · ' + stamp(row) + (row.id === state.current.revision ? ' ✓' : ''), row.id)))
  $('history').value = item.manifest.revision
  $('active').textContent = named(state.current.revision)
  openScene(scene)
}

function buttons(id, labels, action) {
  for (const [value, text] of Object.entries(labels)) {
    const button = document.createElement('button')
    button.value = value
    button.textContent = text
    button.dataset.index = '0' + ($(id).children.length + 1)
    button.onclick = () => action(value)
    $(id).append(button)
  }
}
buttons('scenes', scenes, openScene)
buttons('times', times, value => { time = value; preview() })

$('login').onsubmit = async event => {
  event.preventDefault()
  if (busy) return
  token = $('token').value
  busy = $('login').inert = true
  try {
    state = await api('state')
    load({ name: named(state.current.revision), manifest: state.current })
    $('token').value = ''
    $('login').hidden = true
    $('studio').hidden = $('exit').hidden = false
  } catch (error) {
    token = ''
    $('loginError').textContent = error.message
  } finally { busy = $('login').inert = false }
}
$('exit').onclick = () => { if (!busy) location.reload() }
$('history').onchange = () => run(async () => {
  const id = $('history').value
  $('history').value = source.manifest.revision
  if (dirty && !await ask('放弃未保存的修改？', '切换主题后，当前编辑内容和待上传图片将被清除。', '放弃并切换')) return
  load(await api('version/' + id))
})

for (const id of ['name', 'zh', 'en', 'yaw', 'pitch']) {
  $(id).oninput = () => {
    entry().title = [$('zh').value, $('en').value]
    entry().hotspot = [$('yaw').valueAsNumber, $('pitch').valueAsNumber]
    update()
  }
}
$('frame').onclick = event => {
  if (!$('loading').hidden) return
  const rect = $('frame').getBoundingClientRect()
  $('yaw').value = (360 * (event.clientX - rect.left) / rect.width - 180).toFixed(1)
  $('pitch').value = Math.max(-85, Math.min(85, 90 - 180 * (event.clientY - rect.top) / rect.height)).toFixed(1)
  $('yaw').oninput()
}
$('upload').onchange = () => run(async () => {
  const file = $('upload').files[0]
  $('upload').value = ''
  if (!file) return
  if (file.size > 20 * 1024 * 1024 || file.type !== 'image/webp') throw new Error('请选择不超过 20 MiB 的 WebP 图片')
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    try { await image.decode() } catch { throw new Error('浏览器无法解码图片，请检查文件是否完整') }
    if (image.width < 1536 || image.width > 8192 || image.width !== image.height * 2)
      throw new Error('全景图须为 2:1，宽度 1536–8192 像素')
  } finally { URL.revokeObjectURL(url) }
  files.set(slot(), file)
  update()
  preview()
})
$('undo').onclick = () => { files.delete(slot()); update(); preview() }

$('save').onclick = () => run(async () => {
  for (const [id, value] of Object.entries(draft.scenes)) {
    if (value.title.some(t => !t.trim() || /[\p{Cc}\p{Cf}<>]/u.test(t)) ||
      value.hotspot.some((v, i) => !Number.isFinite(v) || Math.abs(v) > [180, 85][i])) {
      openScene(id)
      throw new Error('请检查' + scenes[id] + '的双语标题和热区角度')
    }
  }
  if (!$('name').value.trim()) throw new Error('请填写主题名称')
  const form = new FormData()
  form.set('name', $('name').value.trim())
  form.set('manifest', JSON.stringify(draft))
  for (const [name, file] of files) form.set(name, file)
  const result = await api('save', { method: 'POST', body: form })
  state = await api('state')
  load(result)
  message('新主题已保存，当前版本未改变。')
})
$('publish').onclick = () => run(async () => {
  if (!await ask('发布「' + source.name + '」？', '将替换当前主题「' + named(state.current.revision) + '」。用户下次进入世界时生效，之后可从历史版本切回。', '确认发布')) return
  const manifest = await api('activate', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ revision: source.manifest.revision, expected: state.current.revision }),
  })
  state.current = manifest
  load(source)
  message('已发布「' + source.name + '」。')
})
window.addEventListener('beforeunload', event => {
  if (dirty) { event.preventDefault(); event.returnValue = true }
})
