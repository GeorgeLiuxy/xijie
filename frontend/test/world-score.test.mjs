import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

async function compile(fileName) {
  const source = await readFile(new URL('../src/world/' + fileName, import.meta.url), 'utf8')
  return ts.transpileModule(source.replaceAll('import.meta.env.BASE_URL', "'/'"), {
    fileName, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
}
const [worldCode, mediaCode] = await Promise.all([compile('WorldView.tsx'), compile('useWorldMedia.ts')])
const jsx = (type, props) => ({ type, props })
function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes)
  return tree?.props ? [tree, ...nodes(tree.props.children)] : []
}

// Render the actual scene and media hook. Simulate a mounted browser audio
// element, with no network, stored preferences, visitors or device microphone.
function visit(world, language = 'en') {
  const values = [], effects = [], pending = [], plays = []
  let index, hook, replacesAmbience, element
  const document = Object.assign(new EventTarget(), { hidden: false })
  const react = {
    useRef: current => react.useState(() => ({ current }))[0],
    useState(initial) {
      const slot = index++
      if (!(slot in values)) values[slot] = typeof initial === 'function' ? initial() : initial
      return [values[slot], value => { values[slot] = typeof value === 'function' ? value(values[slot]) : value }]
    },
    useEffect() {}, useContext: () => false, useMemo: create => create(), useCallback: fn => fn,
  }
  const media = {}
  runInNewContext(mediaCode, {
    exports: media, document, window: { matchMedia: () => new EventTarget() }, performance,
    cancelAnimationFrame() {}, requestAnimationFrame() { return 1 },
    require: () => ({ ...react, useEffect(run, deps) {
      const slot = hook++
      if (!effects[slot] || deps.some((value, i) => effects[slot].deps[i] !== value)) {
        pending.push(() => {
          effects[slot]?.cleanup?.()
          effects[slot] = { deps, cleanup: run() }
        })
      }
    } }),
  })
  const api = {}
  const scenes = Object.fromEntries(['courtyard', 'tide', 'isles', 'cabin'].map(id => [id, { title: [id, id] }]))
  const modules = {
    react, 'react/jsx-runtime': { jsx, jsxs: jsx }, './useWorldMedia': media,
    '../i18n': { isZh: () => language === 'zh', useI18n: () => ({ lang: language, t: key => key }) },
    '../worlds': { DAY_WORLD_SCENES: {}, worldPreview: id => id },
    '../ui': { I: {}, Sheet: 'sheet', useStatusTone() {} }, '../mobile/back': { useNativeBack() {} },
    './WorldClock': { useWorldClock: () => ({ hour: 12 }) }, './Panorama': { Panorama: 'panorama' },
    './worldTheme': { useWorldTheme: () => ({ theme: { scenes } }) },
    './sceneTitles': { sceneTitles: Object.fromEntries(Object.entries(scenes).map(([id, scene]) => [id, scene.title])) },
    './useWorldAmbience': { useWorldAmbience(...args) { replacesAmbience = args[4]; return {} } },
    './useWorldHotspot': { useWorldHotspot: () => ({}) },
  }
  runInNewContext(worldCode, {
    exports: api, document, HTMLElement: class {}, requestAnimationFrame() {},
    require: id => id.endsWith('.mp3') ? { default: id } : modules[id] ?? {},
  })
  function render(view = {}) {
    index = hook = 0
    const tree = nodes(api.WorldView({ world, view, people: [] }))
    const tracks = tree.filter(node => node.type === 'audio')
    assert.ok(tracks.length <= 1)
    assert.equal(replacesAmbience, tracks.length === 1)
    if (tracks.length) {
      const { src, ref, preload, autoPlay } = tracks[0].props
      assert.equal(preload, 'none')
      assert.ok(!autoPlay)
      if (element?.src !== src) element = Object.assign(new EventTarget(), {
        src, paused: true, play() { plays.push(src); this.paused = false }, pause() { this.paused = true },
      })
      ref.current = element
    }
    pending.splice(0).forEach(fn => fn())
    return {
      src: tracks[0]?.props.src, element,
      byType: type => tree.find(n => n.type === type)?.props,
      byLabel: label => tree.find(n => n.props['aria-label']?.endsWith(label))?.props,
      option: text => tree.find(n => n.type === 'button' && n.props.children === text)?.props,
    }
  }
  render().byType('panorama').onReady(true)
  return { render, scenes, plays, close: () => effects.forEach(effect => effect.cleanup?.()) }
}

for (const scene of ['courtyard', 'tide', 'isles']) {
  test(scene + ' keeps its original sound until the visitor chooses music and taps the speaker', () => {
    const { render, scenes, plays, close } = visit(scene)
    assert.equal(render().src, scene === 'courtyard' ? '/experience/courtyard-v2.mp4' : undefined)
    render().byLabel('about this world').onClick()
    assert.equal(render().option('Ambience')['aria-pressed'], true)
    render().option('Music').onClick()
    assert.equal(render().option('Music')['aria-pressed'], true)
    render().byType('sheet').onClose()
    const chosen = render()
    assert.equal(chosen.src, './music/' + scene + '.mp3')
    assert.deepEqual(plays, [])
    chosen.byLabel('Play background music').onClick()
    assert.deepEqual(plays, [chosen.src])
    assert.equal(chosen.element.paused, false)
    scenes[scene].music = '/published.mp3'
    assert.equal(render().src, '/published.mp3')
    assert.equal(chosen.element.paused, true)
    render().byLabel('about this world').onClick()
    assert.equal(render().option('Music'), undefined)
    assert.deepEqual(plays, [chosen.src])
    close()
  })
}

test('switching back to ambience or boarding leaves the previous score silent', () => {
  const { render, plays, close } = visit('tide', 'zh')
  render().byLabel('了解这个世界').onClick()
  render().option('配乐').onClick()
  render().byType('sheet').onClose()
  const first = render()
  first.byLabel('播放背景音乐').onClick()
  const cabin = { aboard: true }
  assert.equal(render(cabin).src, undefined)
  assert.equal(first.element.paused, true)
  render(cabin).byLabel('了解这个世界').onClick()
  assert.equal(render(cabin).option('配乐'), undefined)
  render(cabin).byType('sheet').onClose()
  render().byLabel('了解这个世界').onClick()
  render().option('环境音').onClick()
  render().byType('sheet').onClose()
  assert.equal(render().src, undefined)
  assert.deepEqual(plays, [first.src])
  close()
})
