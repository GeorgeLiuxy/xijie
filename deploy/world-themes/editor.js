export async function mountPage(page) {
  const $ = page?.byId ?? (id => document.getElementById(id))
  const scenes = { courtyard: '日光庭院', tide: '潮汐回廊', isles: '折光星屿', cabin: '船舱' }
  const times = { day: '白天', sunset: '黄昏', night: '夜晚' }
  const files = new Map()
  let token, state, source, draft, scene = 'courtyard', time = 'day'
  let previewId = 0, imageUrl, musicUrl, musicId = 0, timer, dirty = false, busy = false
  const find = (manifest, id) => manifest.scenes[id] || manifest.worlds?.find(world => world.id === id)
  const entry = () => find(draft, scene)
  const slot = () => scene + '-' + time + '.webp'
  const track = () => scene + '.mp3'
  const label = id => scenes[id] || find(draft, id)?.title[0].trim() || '新漫游世界'
  const totalFiles = () => [...files.values()].reduce((sum, file) => sum + file.size, 0)
  const mib = size => (size / 1048576).toFixed(2) + ' MiB'
  const maxUpload = 240 * 1024 * 1024
  const maxWorlds = 12
  const named = id => state.history.find(item => item.id === id)?.name || id
  const stamp = item => item.created ? new Date(item.created).toLocaleString('zh-CN', { hour12: false }) : '随应用提供'
  const staff = page?.session

  async function api(path, options = {}) {
    const response = staff ? await staff.fetch('themes/'+path,options) : await fetch('/api/' + path, {
      ...options, headers: { ...options.headers, Authorization: 'Bearer ' + token },
      cache: 'no-store', credentials: 'omit', redirect: 'error',
    })
    if (!response.ok) {
      const error = new Error((await response.json().catch(()=>null))?.error ||
        (response.status === 413 ? '上传内容过大，请分批保存。' : '请求失败，请刷新后核对最新结果。'))
      error.status = response.status
      throw error
    }
    const result = await (path.startsWith('assets/') ? response.blob() : response.json())
    page?.signal.throwIfAborted()
    return result
  }

  function message(value, error = false) {
    if (page?.signal.aborted) return
    clearTimeout(timer)
    $('status').textContent = value
    $('status').classList.toggle('error', error)
    $('status').hidden = false
    timer = setTimeout(() => { $('status').hidden = true }, error ? 8000 : 4000)
  }
  function clearError() {
    if ($('status').classList.contains('error')) $('status').hidden = true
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
      dialog.onclose = () => resolve(!page?.signal.aborted && dialog.returnValue === 'ok')
    })
  }

  function update() {
    const active = state.current.revision === source.manifest.revision
    const count = draft.worlds?.length || 0
    $('worldCount').textContent = '漫游世界 ' + count + ' / ' + maxWorlds
    $('addWorld').disabled = count >= maxWorlds
    for (const button of $('scenes').children) {
      const id = button.value
      const edited = JSON.stringify(find(draft, id)) !== JSON.stringify(find(source.manifest, id)) ||
        files.has(id + '.mp3') ||
        Object.keys(times).some(t => files.has(id + '-' + t + '.webp'))
      button.firstElementChild.textContent = label(id)
      button.title = label(id)
      button.classList.toggle('changed', edited)
      button.setAttribute('aria-pressed', id === scene)
    }
    for (const button of $('times').children) {
      const filled = entry().images[button.value] || files.has(scene + '-' + button.value + '.webp')
      button.setAttribute('aria-pressed', button.value === time)
      button.classList.toggle('missing', !filled)
      button.title = times[button.value] + (filled ? ' · 已配图' : ' · 待上传')
    }
    dirty = !!files.size || JSON.stringify(draft) !== JSON.stringify(source.manifest) || $('name').value !== source.name
    $('uploadSize').textContent = files.size ? '本次新增 ' + mib(totalFiles()) + ' / 240 MiB' : '每次保存新增文件合计不超过 240 MiB'
    $('version').textContent = dirty ? '有未保存的修改' : active ? '正在使用' : '已保存，可发布'
    $('save').disabled = !dirty
    $('publish').disabled = dirty || active
    $('publish').textContent = active && !dirty ? '当前生效版本' : '发布此版本'
    $('title').textContent = entry().title[0].trim() || label(scene)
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
    const saved = entry().images[time]
    $('filename').textContent = pending?.name || (saved ? slot() : times[time] + '全景图')
    $('fileinfo').textContent = pending ? '新图片 · 未保存' : saved ? '沿用已保存的图片' : '待上传'
    $('undo').hidden = !pending
    $('undo').textContent = saved ? '恢复原图' : '移除图片'
    $('uploadLabel').textContent = saved || pending ? '替换图片' : '上传图片'
    $('picture').removeAttribute('src')
    if (imageUrl) URL.revokeObjectURL(imageUrl)
    imageUrl = null
    if (!pending && !saved) {
      $('loading').textContent = '上传' + times[time] + '全景图，在画面上点选热点位置'
      return
    }
    let next
    try {
      const blob = pending || await api('assets/' + saved)
      if (current !== previewId) return
      next = URL.createObjectURL(blob)
      const image = new Image()
      image.src = next
      await image.decode()
      if (current !== previewId) return
      $('picture').src = next
      imageUrl = next
      next = null
      $('dimensions').textContent = image.width + ' × ' + image.height + '  ·  ' + mib(blob.size)
      $('loading').hidden = true
    } catch (error) {
      if (current === previewId) $('loading').textContent = '无法预览图片。' + error.message
    } finally { if (next) URL.revokeObjectURL(next) }
  }

  async function previewMusic() {
    const current = ++musicId
    const player = $('musicPlayer')
    player.onerror = null
    player.pause()
    player.hidden = true
    player.removeAttribute('src')
    player.load()
    if (musicUrl) URL.revokeObjectURL(musicUrl)
    musicUrl = null
    const pending = files.get(track())
    const saved = entry().music
    const changed = (find(source.manifest, scene)?.music ?? null) !== (saved ?? null)
    $('undoMusic').hidden = !pending && !changed
    $('clearMusic').hidden = !pending && !saved
    $('musicLabel').textContent = pending || saved ? '替换音乐' : '上传音乐'
    $('musicInfo').textContent = changed ? '待移除 · 未保存' : '未配置背景音乐'
    if (!pending && !saved) return
    $('musicInfo').textContent = '正在载入音乐…'
    try {
      const blob = pending || await api('assets/' + saved)
      if (current !== musicId) return
      musicUrl = URL.createObjectURL(blob)
      player.onerror = () => {
        if (current === musicId) $('musicInfo').textContent = '浏览器无法解码音乐，请更换 MP3 后重试。'
      }
      player.src = musicUrl
      player.hidden = false
      $('musicInfo').textContent = (pending ? pending.name + ' · 未保存' : '已保存的音乐') + ' · ' + mib(blob.size)
    } catch (error) {
      if (current === musicId) $('musicInfo').textContent = '无法试听音乐。' + error.message
    }
  }

  function openScene(id) {
    scene = id
    const custom = !!entry().id
    $('code').textContent = custom ? '漫游世界  /  ' + String(draft.worlds.indexOf(entry()) + 1).padStart(2, '0') : scenes[id] + '  /  ' + id.toUpperCase()
    ;[$('zh').value, $('en').value] = entry().title
    ;[$('yaw').value, $('pitch').value] = entry().hotspot
    $('worldNotes').hidden = $('removeWorld').hidden = !custom
    if (custom) {
      $('noteZh').value = entry().description[0]
      $('noteEn').value = entry().description[1]
    }
    update()
    const selected = $('scenes').querySelector('[aria-pressed=true]')
    $('scenes').scrollLeft = selected.offsetLeft - $('scenes').offsetLeft
    preview()
    previewMusic()
  }

  function refreshHistory() {
    $('history').replaceChildren(...state.history.map(row =>
      new Option(row.name + ' · ' + stamp(row) + (row.id === state.current.revision ? ' ✓' : ''), row.id)))
    $('history').value = source.manifest.revision
    $('active').textContent = named(state.current.revision)
  }
  function load(item) {
    source = item
    draft = structuredClone(item.manifest)
    files.clear()
    $('name').value = item.name
    refreshHistory()
    sceneButtons()
    openScene(find(draft, scene) ? scene : 'courtyard')
  }

  function buttons(id, labels, action) {
    for (const [value, text] of Object.entries(labels)) {
      const button = document.createElement('button')
      button.value = value
      const title = document.createElement('span')
      title.textContent = text
      button.append(title)
      button.dataset.index = String($(id).children.length + 1).padStart(2, '0')
      button.onclick = () => action(value)
      $(id).append(button)
    }
  }
  function sceneButtons() {
    $('scenes').replaceChildren()
    buttons('scenes', scenes, openScene)
    buttons('scenes', Object.fromEntries((draft.worlds || []).map(w => [w.id, label(w.id)])), openScene)
  }
  buttons('times', times, value => { time = value; preview() })

  $('addWorld').onclick = () => {
    if (draft.worlds?.length >= maxWorlds) return
    const id = 'w-' + Array.from(crypto.getRandomValues(new Uint8Array(6)), b => b.toString(16).padStart(2, '0')).join('')
    draft.worlds ||= []
    draft.worlds.push({
      id, title: ['', ''], description: ['', ''], hotspot: [0, 0],
      images: { day: '', sunset: '', night: '' }, music: null,
    })
    time = 'day'
    sceneButtons()
    openScene(id)
    if (matchMedia('(min-width:741px)').matches) $('zh').focus({preventScroll:true})
  }
  $('removeWorld').onclick = () => run(async () => {
    if (!entry().id || !await ask('移除「' + label(scene) + '」？',
      '该世界及待上传素材将从当前草稿移除。保存并发布新版本后才会影响用户，历史版本仍然保留。', '移除')) return
    files.delete(track())
    for (const t of Object.keys(times)) files.delete(scene + '-' + t + '.webp')
    draft.worlds = draft.worlds.filter(w => w.id !== scene)
    if (!draft.worlds.length && !source.manifest.worlds) delete draft.worlds
    sceneButtons()
    openScene(draft.worlds?.at(-1)?.id || 'courtyard')
  })

  async function openStudio() {
    state = await api('state')
    load({ name: named(state.current.revision), manifest: state.current })
    if (!staff) {
      $('token').value = ''
      $('login').hidden = true
      $('exit').hidden = false
    }
    $('studio').hidden = false
  }
  if (!staff) $('login').onsubmit = async event => {
    event.preventDefault()
    if (busy) return
    token = $('token').value
    busy = $('login').inert = true
    try {
      await openStudio()
    } catch (error) {
      token = ''
      $('loginError').textContent = error.message
    } finally { busy = $('login').inert = false }
  }
  if (page) {
    page.onLogout(() => run(async () => {
      if (dirty && !await ask('退出运营中心？','退出后将丢失未保存的修改及待上传素材。','确认退出')) return
      await staff.logout()
    }))
  } else $('exit').onclick = () => { if (!busy) location.reload() }
  $('history').onchange = () => run(async () => {
    const id = $('history').value
    $('history').value = source.manifest.revision
    if (dirty && !await ask('放弃未保存的修改？', '切换主题后，当前编辑内容和待上传素材将被清除。', '放弃并切换')) return
    load(await api('version/' + id))
  })

  for (const id of ['name', 'zh', 'en', 'yaw', 'pitch', 'noteZh', 'noteEn']) {
    $(id).oninput = () => {
      clearError()
      entry().title = [$('zh').value, $('en').value]
      entry().hotspot = [$('yaw').valueAsNumber, $('pitch').valueAsNumber]
      if (entry().id) entry().description = [$('noteZh').value, $('noteEn').value]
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
      page?.signal.throwIfAborted()
      if (image.width < 1536 || image.width > 8192 || image.width !== image.height * 2)
        throw new Error('全景图须为 2:1，宽度 1536–8192 像素')
    } finally { URL.revokeObjectURL(url) }
    clearError()
    files.set(slot(), file)
    update()
    preview()
  })
  $('undo').onclick = () => { files.delete(slot()); update(); preview() }

  $('musicUpload').onchange = () => run(async () => {
    const file = $('musicUpload').files[0]
    $('musicUpload').value = ''
    if (!file) return
    if (!file.size || file.size > 12 * 1024 * 1024 || !/\.mp3$/i.test(file.name))
      throw new Error('请选择不超过 12 MiB 的 MP3 音乐')
    clearError()
    files.set(track(), file)
    update()
    previewMusic()
  })
  $('clearMusic').onclick = () => {
    files.delete(track())
    if (entry().music) entry().music = null
    update()
    previewMusic()
  }
  $('undoMusic').onclick = () => {
    files.delete(track())
    const original = find(source.manifest, scene)
    if (original?.music !== undefined) entry().music = original.music
    else if (entry().id) entry().music = null
    else delete entry().music
    update()
    previewMusic()
  }

  $('save').onclick = () => run(async () => {
    const invalid = text => !text.trim() || /[\p{Cc}\p{Cf}<>\u2028\u2029]/u.test(text)
    if (invalid($('name').value)) throw new Error('请填写纯文本主题名称')
    if (totalFiles() > maxUpload) throw new Error('新增文件合计超过 240 MiB，请压缩素材或分批另存版本')
    for (const button of $('scenes').children) {
      const id = button.value
      const value = find(draft, id)
      if (value.title.some(invalid) || value.description?.some(invalid) ||
        value.hotspot.some((v, i) => !Number.isFinite(v) || Math.abs(v) > [180, 85][i])) {
        openScene(id)
        throw new Error('请检查「' + label(id) + '」的双语标题' + (value.id ? '、双语手记' : '') + '和热点角度')
      }
      for (const t of Object.keys(times)) {
        if (value.images[t] || files.has(id + '-' + t + '.webp')) continue
        time = t
        openScene(id)
        throw new Error('请为「' + label(id) + '」上传' + times[t] + '全景图')
      }
    }
    const form = new FormData()
    form.set('name', $('name').value.trim())
    form.set('manifest', JSON.stringify(draft))
    for (const [name, file] of files) form.set(name, file)
    const result = await api('save', { method: 'POST', body: form })
    try { state = await api('state') }
    catch {
      if (page?.signal.aborted) return
      state.history.unshift({id:result.manifest.revision, name:result.name, created:Date.now()})
      load(result)
      message('已保存私有版本，暂时无法刷新列表。请重新登录核对后再发布。', true)
      return
    }
    load(result)
    message('新主题已保存，当前版本未改变。')
  })
  $('publish').onclick = () => run(async () => {
    const count = draft.worlds?.length || 0
    if (!await ask('发布「' + source.name + '」？', '将替换「' + named(state.current.revision) + '」，发布 4 个内置场景和 ' + count + ' 个漫游世界。使用此主题源的客户端下次进入时生效，旧版只读取内置场景。', '确认发布')) return
    try {
      state.current = await api('activate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revision: source.manifest.revision, expected: state.current.revision }),
      })
    } catch (error) {
      if (error.status === 409) {
        state = await api('state')
        refreshHistory()
        update()
        throw new Error(error.message + '。已刷新生效版本，请核对后再操作。')
      }
      throw error
    }
    load(source)
    message('已发布「' + source.name + '」。')
  })
  window.addEventListener('beforeunload', event => {
    if (dirty || busy) { event.preventDefault(); event.returnValue = true }
  }, {signal:page?.signal})

  if (page) {
    page.canLeave(() => {
      if (busy) { message('请等待当前操作完成。'); return false }
      return !dirty || window.confirm('主题有未保存的修改，放弃编辑及待上传素材并离开？')
    })
    page.onDispose(() => {
      ++previewId
      ++musicId
      clearTimeout(timer)
      files.clear()
      $('confirm').close('cancel')
      $('musicPlayer').pause()
      if (imageUrl) URL.revokeObjectURL(imageUrl)
      if (musicUrl) URL.revokeObjectURL(musicUrl)
    })
    try { await openStudio() }
    catch { if (!page.signal.aborted) $('staffNotice').hidden = false }
  } else $('login').hidden = false
}

if (!document.body.hasAttribute('data-ops-shell')) mountPage(null)
