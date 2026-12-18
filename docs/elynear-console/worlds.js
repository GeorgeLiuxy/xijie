// Elynear Console · local prototype. All snapshots are isolated from the publisher.
;(() => {
  const C = window.C
  const worlds = {
    tide: ['潮汐回廊', 'Tidal Passage', '02', 7, 12, '12-08 17:20'],
    courtyard: ['雨后的旧院', 'The Courtyard After Rain', '01', -17, -20, '12-07 14:30'],
    isles: ['云上浮岛', 'Floating Isles', '03', 0, -6, '12-05 11:08'],
    cabin: ['灯下·船舱', 'By the Cabin Lantern', '04', 8, -41, '12-03 19:42']
  }
  const periods = { day: ['白昼', 'Sun'], sunset: ['黄昏', 'SunHorizon'], night: ['夜晚', 'MoonStars'] }
  const esc = value => String(value).replace(/[&<>"']/g, x => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]))
  const pad = n => String(n).padStart(2, '0')
  const now = () => {
    const t = new Date()
    return [pad(t.getMonth()+1), pad(t.getDate())].join('-') + ' ' + [pad(t.getHours()), pad(t.getMinutes())].join(':')
  }
  let active = 'tide', period = 'day', expanded = false
  const version = v => 'v' + Math.floor(v / 10) + '.' + v % 10
  function record(id) {
    const [title, en, , yaw, pitch, date] = worlds[id]
    const data = C.state.worlds ||= {}
    if (!data[id]) {
      const current = { title, en, yaw, pitch, date, v: 14, note: '更新昼夜场景与交互热点' }
      data[id] = {
        history: [current,
          { ...current, v: 13, yaw: yaw - 4, note: '微调全景视角', date: '11-27 15:00' },
          { ...current, v: 12, pitch: pitch + 8, note: '同步中英文场景名称', date: '11-18 10:18' }],
        draft: id === 'tide' ? { ...current, v: 15, yaw: 10, pitch: 8, date: '12-09 10:42', note: '将交互热点移至船舱入口' } : null
      }
    }
    return data[id]
  }
  const current = id => record(id).history[0]
  C.worldName = id => current(id).title
  C.worldDraftCount = () => Object.keys(worlds).filter(k => record(k).draft).length

  // Same equirectangular orientation as the app. Resize and drag are the only render loops.
  class WorldPreview extends HTMLElement {
    connectedCallback() {
      const id = this.dataset.id
      let yaw = id === 'tide' ? -3 : 0, pitch = id === 'cabin' ? -28 : -5
      let frame, down, gl, uniform, loaded = false
      const canvas = document.createElement('canvas')
      this.replaceChildren(canvas)
      const form = this.closest('.wo-form')
      const marker = form && document.createElement('span')
      if (marker) {
        marker.className = 'wo-marker'
        marker.hidden = true
        this.append(marker)
      }
      const image = new Image()
      const rad = Math.PI / 180
      const view = () => {
        const aspect = this.clientWidth / Math.max(1, this.clientHeight)
        const fov = Math.max(64, Math.min(100, 103 / Math.sqrt(aspect)))
        return {aspect, k:Math.tan(fov * rad / 2), s:Math.sin(pitch * rad), c:Math.cos(pitch * rad)}
      }
      const draw = () => {
        if (!loaded || !this.isConnected) return
        if (!gl) {
          this.style.backgroundPosition = (50 + yaw / 3.6) + '% ' + (50 - pitch / 2) + '%'
          return
        }
        const {aspect,k,s,c} = view()
        gl.uniform4f(uniform, yaw * rad, pitch * rad, k, aspect)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
        if (marker) {
          const a = (+form.elements.yaw.value - yaw) * rad, b = +form.elements.pitch.value * rad
          const dy = Math.sin(b), dz = Math.cos(b) * Math.cos(a), depth = dz*c + dy*s
          const left = .5 + Math.cos(b) * Math.sin(a) / (2*depth*k*aspect)
          const top = .5 - (dy*c - dz*s) / (2*depth*k)
          marker.hidden = !(depth > 0 && left >= 0 && left <= 1 && top >= 0 && top <= 1)
          marker.style.left = left * 100 + '%'
          marker.style.top = top * 100 + '%'
        }
      }
      const schedule = () => {
        cancelAnimationFrame(frame)
        frame = requestAnimationFrame(draw)
      }
      const resize = () => {
        if (gl) {
          const dpr = Math.min(1.5, devicePixelRatio)
          canvas.width = Math.max(1, Math.round(this.clientWidth * dpr))
          canvas.height = Math.max(1, Math.round(this.clientHeight * dpr))
          gl.viewport(0, 0, canvas.width, canvas.height)
        }
        schedule()
      }
      const observer = new ResizeObserver(resize)
      observer.observe(this)
      form?.addEventListener('input', schedule)
      const texture = () => {
        if (gl) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image)
        else { canvas.hidden = true; this.style.backgroundImage = 'url("' + image.src + '")' }
      }
      image.onload = () => {
        if (!this.isConnected) return
        if (loaded) {
          texture()
          schedule()
          if (!matchMedia('(prefers-reduced-motion: reduce)').matches) this.animate([{opacity:.73},{opacity:1}], { duration:260 })
          return
        }
        gl = canvas.getContext('webgl2', { alpha: false, antialias: false })
        if (gl) {
          const program = gl.createProgram()
          const shader = (type, source) => {
            const sh = gl.createShader(type)
            gl.shaderSource(sh, '#version 300 es\n' + source)
            gl.compileShader(sh)
            gl.attachShader(program, sh)
            gl.deleteShader(sh)
          }
          shader(gl.VERTEX_SHADER, 'out vec2 uv; void main(){uv=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(uv*2.-1.,0.,1.);}')
          shader(gl.FRAGMENT_SHADER, 'precision highp float; in vec2 uv; out vec4 col; uniform sampler2D tex; uniform vec4 eye; void main(){vec2 q=(uv*2.-1.)*vec2(eye.w,1.)*eye.z; float c=cos(eye.y),s=sin(eye.y); vec3 d=normalize(vec3(q.x,q.y*c+s,c-s*q.y)); col=texture(tex,vec2(.5+(atan(d.x,d.z)+eye.x)/6.2831853,.5-asin(d.y)/3.14159265));}')
          gl.linkProgram(program)
          if (gl.getProgramParameter(program, gl.LINK_STATUS)) {
            gl.useProgram(program)
            uniform = gl.getUniformLocation(program, 'eye')
            gl.bindTexture(gl.TEXTURE_2D,gl.createTexture())
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
          } else gl = null
        }
        texture()
        if (form) form.querySelector('.wo-hint').hidden = !gl
        loaded = true
        resize()
        this.classList.add('wo-loaded')
      }
      this.setPeriod = key => {
        this.dataset.period = key
        image.src = C.asset(id + '-' + key)
      }
      this.setPeriod(this.dataset.period)
      const move = (x, y) => {
        yaw = (x + 540) % 360 - 180
        pitch = Math.min(86, Math.max(-86, y))
        schedule()
      }
      this.onpointerdown = e => {
        if (!e.isPrimary || e.button !== 0) return
        this.setPointerCapture(e.pointerId)
        down = [e.clientX, e.clientY, yaw, pitch]
      }
      this.onpointermove = e => {
        if (down && this.hasPointerCapture(e.pointerId)) move(down[2] - (e.clientX - down[0]) * .19, down[3] + (e.clientY - down[1]) * .19)
      }
      this.onpointerup = e => {
        if (!form || !gl || !down || Math.hypot(e.clientX-down[0], e.clientY-down[1]) > 3) return
        const r = this.getBoundingClientRect(), {aspect,k,s,c} = view()
        const x = (2*(e.clientX-r.left)/r.width - 1)*k*aspect
        const y = (1 - 2*(e.clientY-r.top)/r.height)*k
        const a = yaw + Math.atan2(x,c-s*y)/rad
        form.elements.yaw.value = Math.round((a+540)%360-180)
        form.elements.pitch.value = Math.max(-85,Math.min(85,Math.round(Math.asin((y*c+s)/Math.hypot(x,y,1))/rad)))
        schedule()
      }
      this.onlostpointercapture = () => down = null
      this.onkeydown = e => {
        const offset = {ArrowDown:[0,-10], ArrowUp:[0,10], ArrowLeft:[-15,0], ArrowRight:[15,0]}[e.key]
        if (offset) { e.preventDefault(); move(yaw+offset[0],pitch+offset[1]) }
      }
      this.dispose = () => {
        image.onload = null
        form?.removeEventListener('input', schedule)
        observer.disconnect()
        cancelAnimationFrame(frame)
        gl?.getExtension('WEBGL_lose_context')?.loseContext()
      }
    }
    disconnectedCallback() { this.dispose?.() }
  }
  customElements.define('wo-preview', WorldPreview)
  const act = (action, id, label, style = 'btn', extra = '') =>
    `<button type="button" class="${style}" data-action="wo${action}" data-id="${id}" ${extra}>${label}</button>`
  const days = () => `<div class="wo-days" aria-label="光照时段">${Object.entries(periods).map(([key, [name, icon]]) =>
    act('Time', key, C.icon(icon, 16) + name, '', `aria-pressed="${key === period}"`)).join('')}</div>`
  const pano = (id, entry, compact = false) => `
    <div class="wo-pano ${compact ? 'wo-compact' : ''}">
      <wo-preview data-id="${id}" data-period="${period}" tabindex="0" role="img" aria-label="${esc(entry.title)}，拖动或用方向键转动全景"></wo-preview>
      <div class="wo-top">${days()}${!compact ? act('Expand',id,C.icon('ArrowsOut',19),'wo-glass','aria-label="全屏预览" title="全屏预览"') : ''}</div>
      <div class="wo-label"><small>ELY · ${worlds[id][2]} &nbsp; / &nbsp; 360°</small><strong>${esc(entry.title)}</strong></div>
      <span class="wo-drag">${C.icon('HandGrabbing',16)} 拖动查看全景</span>
    </div>`
  const tag = (draft, live) => draft ? '<span class="tag warn">草稿</span>' : live ? '<span class="tag good">使用中</span>' : '<span class="tag">历史版本</span>'
  const entryAt = (id, v) => {
    const {draft, history} = record(id)
    return draft?.v === v ? draft : history.find(item => item.v === v)
  }
  function versionRows(id) {
    const {draft,history} = record(id)
    const rows = [draft,...history].filter(Boolean)
    return rows.slice(0,expanded ? rows.length : 4).map(entry => {
      const key = id + ':' + entry.v
      return `<div class="wo-row">
        <b>${version(entry.v)}</b>
        <div>${tag(entry === draft, entry === history[0])}</div>
        <span class="wo-note" title="${esc(entry.note)}">${esc(entry.note)}</span>
        <time>${esc(entry.date)}</time>
        <div class="wo-ops">${act('View',key,'查看','wo-link')}
        ${entry === draft ? act('Publish',key,'发布','wo-link') : entry === history[0] ? '' : act('Publish',key,'回退','wo-link')}</div>
      </div>`
    }).join('') + (rows.length > 4 ? act('More', id, expanded ? '收起记录' : '查看全部 ' + rows.length + ' 个版本','wo-more wo-link') : '')
  }
  C.pages.worlds = () => {
    const live = current(active), draft = record(active).draft
    return `<div class="wo-work">
      <section class="panel wo-view">
        <div class="wo-screen">${pano(active, live)}</div>
        <div class="wo-list">
          <div class="wo-heading"><h3>场景列表</h3><span>4 个场景</span></div>
          ${Object.keys(worlds).map(id => {
            const entry = current(id)
            return act('Pick',id,`
              <img alt="" src="${C.asset(id+'-'+period)}">
              <span><b>${esc(entry.title)}</b><small>ELY · ${worlds[id][2]} &nbsp; ${version(entry.v)}</small></span>
              ${record(id).draft ? '<i title="有未发布草稿" aria-label="有未发布草稿"></i>' : ''}
              ${C.icon('CaretRight',15)}`, 'wo-scene',`aria-pressed="${id === active}"`)
          }).join('')}
        </div>
      </section>
      <section class="panel wo-versions">
        <div class="wo-heading">
          <div><h3>版本记录</h3><span>${esc(live.title)}</span></div>
          <div>${act('Edit',active,C.icon('PencilSimple',16)+(draft ? '编辑草稿' : '新建草稿'),draft ? 'btn' : 'btn primary')}
          ${draft ? act('Publish',active+':'+draft.v,'发布草稿','btn primary') : ''}</div>
        </div>
        <div class="wo-row wo-head"><span>版本</span><span>状态</span><span>更新说明</span><span>更新时间</span><span>操作</span></div>
        ${versionRows(active)}
      </section>
    </div>`
  }
  function details(id, item) {
    const draft = item === record(id).draft, live = item === current(id), key = id+':'+item.v
    C.open('主题详情',`<div class="wo-body">
      ${pano(id,item,true)}
      <div class="wo-heading"><h3>${esc(item.title)} · ${version(item.v)}</h3>${tag(draft,live)}</div>
      <dl class="wo-lines">
        <dt>英文名称</dt><dd>${esc(item.en)}</dd>
        <dt>热点坐标</dt><dd>水平 ${item.yaw}°　俯仰 ${item.pitch}°</dd>
        <dt>更新时间</dt><dd>${esc(item.date)}</dd>
        <dt>更新说明</dt><dd>${esc(item.note)}</dd>
      </dl>
      <div class="wo-heading"><h3>全景资源</h3><span>3 / 3</span></div>
      <div class="wo-assets">${Object.entries(periods).map(([p,[label]])=>act('Time',p,`<img src="${C.asset(id+'-'+p)}" alt=""><span>${label}</span>`, 'wo-asset',`aria-pressed="${p===period}"`)).join('')}</div>
    </div>`, (draft || live ? act('Edit',id,record(id).draft ? '编辑草稿' : '新建草稿',draft ? 'btn' : 'btn primary') : '') +
      (!live ? act('Publish',key,draft?'发布草稿':'回退至此版本','btn primary') : ''))
  }
  C.worldDetail = id => {
    if (!Object.hasOwn(worlds, id)) return
    active = id
    if (document.querySelector('.wo-work')) C.render()
    details(id,record(id).draft || current(id))
  }
  function edit(id) {
    const item = record(id).draft || current(id)
    const field = (name, label, value, attrs) => `<label>${label}<input class="field" name="${name}" value="${esc(value)}" required ${attrs}></label>`
    C.open('编辑主题草稿',`<form class="wo-form" id="wo-form">
      ${pano(id,item,true)}
      <p class="wo-hint" hidden>单击全景图可重新放置交互热点</p>
      ${field('title','场景名称',item.title,'maxlength="30"')}
      ${field('en','英文名称',item.en,'maxlength="60"')}
      <div class="wo-pair">
        ${field('yaw','热点水平角度 (°)',item.yaw,'type="number" min="-180" max="180"')}
        ${field('pitch','热点俯仰角度 (°)',item.pitch,'type="number" min="-85" max="85"')}
      </div>
      <label>更新说明<textarea required class="field" rows="3" name="note" maxlength="100" placeholder="简述本次修改">${record(id).draft ? esc(item.note) : ''}</textarea></label>
    </form>`,act('Cancel',id,'取消') + act('Save',id,'保存草稿','btn primary'))
  }
  function confirm(id, item) {
    const old = current(id), draft = item === record(id).draft
    if (!item || item === old) return
    const label = draft ? '发布' : '回退'
    C.open('确认'+label,`<div class="wo-body">
      ${pano(id,item,true)}
      <div class="wo-heading"><h3>${esc(item.title)}</h3>${tag(draft,false)}</div>
      <dl class="wo-lines"><dt>当前版本</dt><dd>${version(old.v)}</dd>
        <dt>目标版本</dt><dd>${version(item.v)}</dd><dt>更新说明</dt><dd>${esc(item.note)}</dd>
        <dt>热点坐标</dt><dd>水平 ${item.yaw}°　俯仰 ${item.pitch}°</dd></dl>
      <p class="wo-caution">Android、iOS 与 Web 共用主题包。仅配置同一主题源的客户端可读取更新，离线时保留内置场景。</p>
      <p class="wo-caution">${draft ? '草稿将成为使用中的版本，原版本会保留在历史记录中。' : '所选历史版本将重新启用，现有版本和草稿都会保留。'}仅在本地原型中生效。</p>
    </div>`,act('Cancel',id,'取消')+act('Apply',id+':'+item.v+':'+old.v,'确认'+label,'btn primary'))
  }
  const parse = b => b.dataset.id.split(':')
  function finish(id, action, entry) {
    active = id
    C.log(action, entry.title+' · '+version(entry.v))
    C.save()
    C.close()
    C.render()
    C.toast(action+' · '+version(entry.v)+'（本地原型）')
  }
  Object.assign(C.actions,{
    woPick(b) { active = b.dataset.id; expanded = false; C.render() },
    woMore() { expanded = !expanded; C.render() },
    woExpand(b) { b.closest('.wo-pano').requestFullscreen?.().catch(()=>C.toast('当前浏览器无法全屏预览')) },
    woTime(b) {
      period = b.dataset.id
      document.querySelectorAll('.wo-days button,.wo-asset').forEach(t => t.setAttribute('aria-pressed',String(t.dataset.id===period)))
      document.querySelectorAll('.wo-scene').forEach(t => t.querySelector('img').src = C.asset(t.dataset.id+'-'+period))
      document.querySelectorAll('wo-preview').forEach(node => node.setPeriod(period))
    },
    woView(b) { const [id,v] = parse(b); details(id,entryAt(id,+v)) },
    woPublish(b) { const [id,v] = parse(b); confirm(id,entryAt(id,+v)) },
    woCancel() { C.close() },
    woEdit(b) { edit(b.dataset.id) },
    woSave(b) {
      const id=b.dataset.id, form=document.getElementById('wo-form')
      if (!form || !form.reportValidity()) return
      const f = Object.fromEntries(new FormData(form))
      for (const name of ['title','en','note']) {
        f[name] = f[name].trim()
        if (!f[name] || /[<>\p{Cc}\p{Cf}]/u.test(f[name].replaceAll('\n',''))) {
          C.toast('请填写完整的纯文本内容')
          form.elements[name].focus()
          return
        }
      }
      const r = record(id), v = r.draft?.v || Math.max(...r.history.map(x=>x.v))+1
      r.draft = {...f, yaw:+f.yaw, pitch:+f.pitch, v, date:now()}
      finish(id,'已保存主题草稿',r.draft)
    },
    woApply(b) {
      const [id, v, old] = parse(b), r = record(id), entry=entryAt(id,+v)
      if (!entry || current(id).v !== +old || entry === current(id)) return C.toast('版本已变更，请重新查看')
      const draft = entry === r.draft
      if (draft) r.draft = null
      r.history = [{...entry, date:now()}, ...r.history.filter(item => item !== entry)]
      finish(id,draft ? '已发布主题' : '已回退主题',entry)
    }
  })
})();
