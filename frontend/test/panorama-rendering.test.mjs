import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

// Drive the component's actual event handlers and frame scheduler with a deterministic clock.
async function compile(name, extra = '') {
  const source = await readFile(new URL('../src/world/' + name, import.meta.url), 'utf8')
  return ts.transpileModule(source + extra, { fileName: name, compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText
}
const engine = await compile('Panorama.tsx', '\nexport { attach }')
const math = {}
runInNewContext(await compile('panoramaMath.ts'), { exports: math })

function mount(dpr, calm, initial = {}, rejectScene) {
  let now = 100, index = 0, resize, taps = 0
  const tasks = new Map(), draws = [], sizes = [], points = [], uploads = [], pendingImages = [], layers = []
  let releases = 0
  const schedule = (fn, ms = 16) => {
    tasks.set(++index, { fn, at: now + ms })
    return index
  }
  function advance(ms = 16) {
    const end = now + ms
    while (tasks.size) {
      const [id, task] = [...tasks].sort((a,b) => a[1].at - b[1].at)[0]
      if (task.at > end) break
      tasks.delete(id)
      now = task.at
      task.fn(now)
    }
    now = end
  }
  const parentElement = { dataset: {}, style: { setProperty() {} } }
  const canvas = Object.assign(new EventTarget(), { clientWidth: 390, clientHeight: 844, parentElement, setPointerCapture() {} })
  for (const key of ['width', 'height']) {
    let size = 0
    Object.defineProperty(canvas, key, { get: () => size, set: value => { sizes.push(value); size = value } })
  }
  const renderer = {
    upload(scene, images, capture, append) {
      if (scene === rejectScene) throw Error('upload failed')
      if (append === undefined) uploads.push({ scene, capture })
      layers.push({ scene, append, ready: Array.from(images, Boolean) })
    }, dispose() {}, releaseSnapshot() { releases++ },
    draw(camera, aspect, hour, elapsed, fade, fast, crossing, season) {
      draws.push({ ...camera, hour, fade, fast, crossing, season: Array.from(season), width: canvas.width, height: canvas.height })
    },
  }
  const api = {}, cancel = id => tasks.delete(id)
  const document = new EventTarget()
  runInNewContext(engine, {
    exports: api, require: id => id === './panoramaMath' ? math : { createPanoramaRenderer: () => renderer },
    devicePixelRatio: dpr, document, matchMedia: () => new EventTarget(), performance: { now: () => now },
    window: Object.assign(new EventTarget(), { setTimeout: schedule }), clearTimeout: cancel,
    requestAnimationFrame: schedule, cancelAnimationFrame: cancel,
    ResizeObserver: class { constructor(fn) { resize = fn } observe() {} disconnect() {} },
    Image: class {
      set src(url) { if (url.startsWith('defer')) pendingImages.push(this.onload); else this.onload() }
      removeAttribute() {}
    },
  })
  let props = {
    images: { day: 'day', sunset: 'sunset', night: 'night' }, hour: 12, scene: 'tide', hotspot: [-14,-4],
    calm, paused: false, near: false, resetKey: 0, onReady() {}, onPoint: point => points.push(point),
    onTap: () => taps++, onFailure: () => assert.fail('failed to load'),
    ...initial,
  }
  const view = api.attach(canvas, props)
  function send(type, x, id = 1) {
    const event = Object.assign(new Event(type), { button: 0, pointerId: id, clientX: x, clientY: 350, deltaY: x })
    Object.defineProperty(event, 'timeStamp', { value: now })
    canvas.dispatchEvent(event)
  }
  return {
    advance, send, draws, sizes, points, resize, tasks, taps: () => taps, last: () => draws.at(-1),
    uploads, layers, pendingImages, releases: () => releases, dataset: parentElement.dataset,
    update: next => view.update(props = { ...props, ...next }), dispose: view.dispose,
    hide: hidden => { document.hidden = hidden; document.dispatchEvent(new Event('visibilitychange')) },
  }
}

test('season transitions are bounded, interruptible, and reuse the existing camera and textures', () => {
  const p = mount(2, false, { scene: 'courtyard', hour: 0 })
  p.advance(500)
  const initial = p.last(), layers = p.layers.length
  assert.deepEqual(initial.season, [0, 0, 0, 0])
  p.update({ season: 'spring' })
  p.advance(240)
  const halfway = p.last().season[0]
  assert.ok(halfway > .3 && halfway < .7)
  p.update({ season: 'winter' })
  p.advance(16)
  assert.ok(Math.abs(p.last().season[0] - halfway) < .01)
  p.advance(600)
  assert.deepEqual(p.last().season, [0, 0, 0, 1])
  assert.equal(p.tasks.size, 0)
  p.update({ season: 'original' })
  p.advance(600)
  assert.deepEqual(p.last(), initial)
  assert.equal(p.layers.length, layers)
  assert.equal(p.uploads.length, 1)
  assert.deepEqual(p.sizes, [780, 1688])
  assert.equal(p.tasks.size, 0)
  p.dispose()
})

test('calm season changes draw once, suspend behind a journal, and stay in the cabin', () => {
  const p = mount(1, true, { scene: 'tide', hour: 18 })
  p.advance(300)
  const count = p.draws.length
  p.update({ season: 'summer' })
  p.advance(500)
  assert.equal(p.draws.length, count + 1)
  assert.deepEqual(p.last().season, [0, 1, 0, 0])
  p.update({ paused: true })
  p.update({ season: 'autumn' })
  p.advance(500)
  assert.equal(p.draws.length, count + 1)
  p.update({ paused: false })
  p.advance(200)
  assert.deepEqual(p.last().season, [0, 0, 1, 0])
  p.update({ scene: 'cabin' })
  p.advance(1000)
  assert.deepEqual(p.last().season, [0, 0, 1, 0])
  assert.equal(p.last().hour, 18)
  assert.equal(p.tasks.size, 0)
  p.dispose()
})

test('first frame waits only for the visible exposures, missing light never paints black', () => {
  const images = { day: 'defer-day', sunset: 'defer-sunset', night: 'defer-night' }
  const p = mount(2, true, { images })
  p.pendingImages[0]()
  assert.equal(p.last().hour, 12)
  assert.deepEqual(p.layers[0].ready, [true,false,false])
  p.update({hour: 22})
  p.advance(100)
  assert.equal(p.last().hour, 12)
  p.pendingImages[2]()
  p.advance(100)
  assert.equal(p.last().hour, 22)
  assert.equal(p.layers[1].append, 2)
  p.hide(true)
  p.pendingImages[1]()
  p.advance(20000)
  assert.equal(p.layers.length, 2)
  p.hide(false)
  p.advance(100)
  assert.equal(p.layers[2].append, 1)
  assert.equal(p.tasks.size, 0)
  p.dispose()
  const dawn = mount(2, true, { hour: 6, images })
  dawn.pendingImages[1]()
  assert.equal(dawn.draws.length, 0)
  dawn.pendingImages[0]()
  assert.deepEqual(dawn.layers[0].ready, [true,true,false])
  dawn.dispose()
  dawn.pendingImages[2]()
  dawn.advance(200)
  assert.equal(dawn.layers.length, 1)
})

test('failure of the next scene still reports fallback while an older room is visible', () => {
  let errors = 0
  const p = mount(2, false, { onFailure() { errors++ } }, 'cabin')
  p.update({ scene: 'cabin' })
  p.advance(1000)
  assert.equal(errors, 1)
  assert.equal(p.tasks.size, 0)
  p.dispose()
})

test('custom worlds stop drawing at rest but respond to time and camera changes', () => {
  const p = mount(2, false, {scene: 'w-123456789abc'})
  p.advance(1000)
  assert.equal(p.draws.length, 1)
  assert.equal(p.tasks.size, 0)
  p.update({hour: 22})
  p.advance(50)
  assert.equal(p.last().hour, 22)
  p.send('wheel', -20)
  p.advance(2000)
  assert.ok(p.last().fov < 111)
  assert.equal(p.last().fast, false)
  assert.equal(p.tasks.size, 0)
  p.dispose()
})

test('night in the courtyard sleeps at rest, then wakes for the camera and the first light', () => {
  const p = mount(2, false, { scene: 'courtyard', hour: 0 })
  p.advance(2000)
  assert.equal(p.draws.length, 1)
  assert.equal(p.tasks.size, 0)
  p.send('wheel', -16)
  p.advance(2500)
  assert.ok(p.last().fov < p.draws[0].fov)
  assert.equal(p.tasks.size, 0)
  p.update({ hour: 5 })
  const dawn = p.draws.length
  p.advance(500)
  assert.ok(p.draws.length > dawn + 1)
  p.update({ hour: 23 })
  p.advance(500)
  assert.equal(p.last().hour, 23)
  assert.equal(p.tasks.size, 0)
  p.dispose()
})

test('a first exposure decoded in the background waits for visibility and honors the new time', () => {
  const images = { day: 'defer-day', sunset: 'defer-sunset', night: 'defer-night' }
  for (const leave of [true, false]) {
    const p = mount(2, true, { images })
    p.hide(true)
    p.pendingImages.forEach(finish => finish())
    p.update({ hour: 23 })
    p.advance(20000)
    assert.equal(p.layers.length, 0)
    if (leave) p.dispose()
    p.hide(false)
    p.advance(100)
    assert.equal(p.uploads.length, leave ? 0 : 1)
    if (!leave) {
      assert.deepEqual(p.layers[0].ready, [false, false, true])
      assert.equal(p.last().hour, 23)
      p.dispose()
    }
    assert.equal(p.tasks.size, 0)
  }
})

test('drag and inertia share one smaller buffer, then restore the original size', () => {
  const p = mount(3, false)
  p.resize()
  assert.deepEqual(p.sizes, [780, 1688])
  assert.equal(p.last().fast, false)
  p.send('pointerdown', 40)
  for (let i = 1; i <= 20; i++) { p.send('pointermove', 40+5*i); p.advance() }
  const yaw = p.last().yaw
  p.send('pointerup', 140)
  p.advance(200)
  assert.notEqual(p.last().yaw, yaw)
  assert.equal(p.last().fast, true)
  assert.deepEqual(p.sizes, [780, 1688, 488, 1055])
  p.advance(2200)
  assert.equal(p.last().fast, false)
  assert.deepEqual(p.sizes, [780, 1688, 488, 1055, 780, 1688])
  p.dispose()
  assert.equal(p.tasks.size, 0)
})

test('tide and cabin use the same short crossing in both directions, reduced motion skips it', () => {
  for (const calm of [false, true]) {
    const p = mount(3, calm)
    for (const [scene, yaw, pitch] of [['cabin', -5, -16], ['tide', -14, -4]]) {
      p.update({ scene })
      assert.equal(p.uploads.at(-1).capture, !calm)
      p.advance(250)
      const frame = p.last()
      assert.deepEqual([frame.yaw, frame.pitch, frame.fov], [yaw, pitch, 111])
      assert.equal(frame.crossing, !calm)
      assert.equal(frame.fast, !calm)
      if (calm) assert.equal(frame.fade, 1)
      else assert.ok(frame.fade > .25 && frame.fade < .33)
      p.advance(710)
      assert.equal(p.last().fade, 1)
      assert.equal(p.last().crossing, false)
      assert.equal(p.last().width, 780)
    }
    assert.equal(p.releases(), calm ? 0 : 2)
    p.dispose()
  }
})

test('a late cabin download cannot replace the jetty after a quick return', () => {
  const p = mount(2, false)
  p.update({ scene: 'cabin', images: { day: 'defer-day', sunset: 'defer-sunset', night: 'defer-night' } })
  assert.equal(p.pendingImages.length, 3)
  p.update({ scene: 'tide', images: { day: 'day', sunset: 'sunset', night: 'night' } })
  p.pendingImages.forEach(load => load())
  p.advance(1500)
  assert.deepEqual(p.uploads, [{ scene: 'tide', capture: false }])
  assert.equal(p.last().yaw, -14)
  assert.equal(p.last().fade, 1)
  p.dispose()
})

test('an interrupted crossing settles immediately and every drag exit restores the title', () => {
  for (const end of ['pointerup', 'pointercancel', 'lostpointercapture', 'pause', 'hide', 'switch', 'dispose']) {
    const p = mount(2, false)
    p.update({ scene: 'cabin' })
    p.advance(220)
    p.send('pointerdown', 40)
    p.send('pointermove', 110)
    p.advance()
    assert.equal(p.last().fade, 1)
    assert.equal(p.dataset.dragging, 'true')
    if (end === 'pause') p.update({ paused: true })
    else if (end === 'hide') p.hide(true)
    else if (end === 'switch') p.update({ scene: 'tide' })
    else if (end === 'dispose') p.dispose()
    else p.send(end, 110)
    assert.equal(p.dataset.dragging, undefined, end)
    if (end !== 'dispose') p.dispose()
    assert.equal(p.tasks.size, 0)
  }
})

test('reduced motion updates pinch, time and hotspot without an idle animation loop', () => {
  const p = mount(3, true)
  p.send('pointerdown', 20)
  p.send('pointerup', 20)
  p.advance()
  assert.equal(p.taps(), 1)
  assert.equal(p.draws.length, 1)
  p.send('pointerdown', 20)
  p.send('pointerdown', 120, 2)
  p.send('pointermove', 220, 2)
  p.advance()
  assert.ok(p.last().fov < p.draws[0].fov)
  assert.equal(p.last().fast, true)
  p.send('pointerup', 220, 2)
  p.send('pointerup', 20)
  p.advance(250)
  assert.equal(p.last().width, 780)
  assert.equal(p.tasks.size, 0)
  const count = p.draws.length
  p.update({ hotspot: [-8, -4] })
  p.advance()
  assert.ok(p.points.at(-1).x > 195)
  assert.equal(p.draws.length, count)
  p.update({ hour: 21, resetKey: 1, hotspot: [-14, -4] })
  p.advance()
  assert.equal(p.last().hour, 21)
  assert.equal(p.last().fov, p.draws[0].fov)
  assert.equal(p.points.at(-1).x, 195)
  p.dispose()
})

test('low DPR keeps the same buffer and hidden or paused views suspend pending frames', () => {
  const p = mount(1, false)
  for (let i = 0; i < 10; i++) { p.send('wheel', -16); p.advance() }
  assert.equal(p.last().fast, true)
  p.hide(true)
  const count = p.draws.length
  p.advance(500)
  p.update({ paused: true, hour: 17 })
  p.hide(false)
  p.advance(500)
  assert.equal(p.draws.length, count)
  p.update({ paused: false, scene: 'cabin', near: true })
  p.advance(1000)
  assert.equal(p.last().hour, 17)
  assert.equal(p.last().fade, 1)
  assert.equal(p.last().fast, false)
  assert.deepEqual(p.sizes, [390, 844])
  p.dispose()
})

test('cabin arrival, journal approach and compass return use distinct poses without losing the pin', () => {
  for (const calm of [false, true]) {
    const p = mount(3, calm)
    p.update({ scene: 'cabin', hotspot: [8, -41], near: false })
    p.advance(1100)
    const room = p.last()
    assert.deepEqual([room.yaw, room.pitch, room.fov], [-5, -16, 111])
    assert.ok(Math.abs(p.points.at(-1).x - 250.47) < .01)
    p.update({ near: true })
    p.advance()
    assert.equal(p.points.at(-1), null)
    if (!calm) assert.ok(p.last().fov < 111 && p.last().fov > 111 * .67)
    else assert.equal(p.last().fov, 111 * .67)
    p.advance(1300)
    assert.deepEqual([p.last().yaw, p.last().pitch, p.last().fov], [8, -41, 111 * .67])
    p.update({ near: false, resetKey: 1 })
    p.advance(1300)
    assert.deepEqual([p.last().yaw, p.last().pitch, p.last().fov], [-5, -16, 111])
    assert.ok(Math.abs(p.points.at(-1).y - 561.82) < .01)
    p.send('pointerdown', 120)
    p.send('pointermove', 138)
    p.advance()
    assert.equal(p.points.at(-1), null)
    p.send('pointercancel', 138)
    p.advance()
    assert.ok(p.points.at(-1))
    if (calm) { p.advance(250); assert.equal(p.tasks.size, 0) }
    p.dispose()
  }
})

test('arrival at the journal uses the latest callback once, after a close frame is visible', () => {
  for (const calm of [false, true]) {
    const seen = []
    const p = mount(3, calm, { scene: 'cabin', hotspot: [8, -41] })
    p.update({ near: true, onApproachEnd: () => assert.fail('outdated callback') })
    p.update({ onApproachEnd: () => seen.push(p.last()) })
    p.advance()
    assert.equal(seen.length, calm ? 1 : 0)
    p.advance(1500)
    assert.equal(seen.length, 1)
    assert.ok(Math.abs(seen[0].yaw - 8) <= .5 && Math.abs(seen[0].pitch + 41) <= .5)
    assert.ok(Math.abs(seen[0].fov - 111 * .67) <= .5)
    p.update({ hour: 6, near: true, resetKey: 1 })
    p.advance(1000)
    assert.equal(seen.length, 1)
    p.update({ near: false })
    p.advance(1200)
    p.update({ near: true })
    p.advance(1200)
    assert.equal(seen.length, 2)
    p.dispose()
  }
})

test('opening near, reloading and interrupted approaches never auto-open a memory', () => {
  for (const action of ['mount', 'back', 'reset', 'drag', 'wheel', 'scene', 'image', 'hotspot', 'hide', 'sheet', 'dispose']) {
    let opened = 0
    const p = mount(2, false, { scene: 'cabin', hotspot: [8, -41], near: action === 'mount', onApproachEnd: () => opened++ })
    p.update({ near: true })
    p.advance(120)
    switch (action) {
      case 'back': p.update({ near: false }); break
      case 'reset': p.update({ resetKey: 1 }); break
      case 'drag': p.send('pointerdown', 100); p.send('pointermove', 180); p.send('pointerup', 180); break
      case 'wheel': p.send('wheel', 32); break
      case 'scene': p.update({ scene: 'courtyard' }); break
      case 'image': p.update({ images: { day: 'other', sunset: 'sunset', night: 'night' } }); break
      case 'hotspot': p.update({ hotspot: [20, -32] }); break
      case 'hide': p.hide(true); p.hide(false); break
      case 'sheet': p.update({ paused: true }); p.update({ paused: false }); break
      case 'dispose': p.dispose(); break
    }
    p.advance(2200)
    assert.equal(opened, 0, action)
    if (action !== 'dispose') p.dispose()
    assert.equal(p.tasks.size, 0)
  }
})
