import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { createRequire } from 'node:module'
import test from 'node:test'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const source = await readFile(new URL('../src/atlas/AtlasCarousel.tsx', import.meta.url), 'utf8')
const { outputText } = ts.transpileModule(source, { fileName: 'AtlasCarousel.tsx', compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
} })
const slots = ['courtyard', 'tide', 'isles', 'unknown']
const residents = ['阿澄', '小舟', '向晚', '明月'].map((name, i) => ({ name, id: i + 30, world: 'tide' }))

// Render the real controls, without requiring a DOM, browser image decoder or pointer engine.
function render(index) {
  const api = {}, actions = []
  const modules = {
    'react/jsx-runtime': require('react/jsx-runtime'),
    react: { useState: value => [value], useRef: current => ({ current }), useCallback: fn => fn, useLayoutEffect() {} },
    '../ui': { fxPrefs: { calm: false }, I: { Beacon: 'svg', Back: 'svg', Chevron: 'svg' } },
    '../i18n': { isZh: () => true, useI18n: () => ({ t: key => key, lang: 'zh' }) },
    '../fx': { Lens: 'img' },
    '../worlds': { WORLDS: Object.fromEntries(slots.map(code => [code, { code }])) },
    './useAtlasDrag': { useAtlasDrag: () => ({ bind: () => ({}) }) },
  }
  runInNewContext(outputText, { exports: api, require: id => modules[id] ?? { default: id } })
  const tree = api.AtlasCarousel({
    slots, images: api.atlasPlanets.day, index, disabled: false, residents,
    onSelect: i => actions.push(['select', i]), onEnter: () => actions.push(['enter']),
    onResident: id => actions.push(['person', id]),
  })
  const controls = []
  function walk(node) {
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (!node?.props) return
    if (node.type === 'button') controls.push(node.props)
    walk(node.props.children)
  }
  walk(tree)
  return { actions, markers: controls.filter(button => button.className === 'atlas-planet-resident'),
    planets: controls.filter(button => button.className === 'atlas-planet-target'),
    stops: controls.filter(button => button['aria-label'] === 'world.isles') }
}

test('orbit avatars open the chosen resident without entering or changing the selected world', () => {
  const { actions, markers, planets, stops } = render(1)
  assert.deepEqual(markers.map(button => button['aria-label']), ['阿澄', '小舟', '向晚'])
  markers[1].onClick()
  assert.deepEqual(actions, [['person', 31]])
  planets[1].onClick()
  planets[0].onClick()
  stops[0].onClick()
  assert.deepEqual(actions.slice(1), [['enter'], ['select', 0], ['select', 2]])
})

test('the unknown planet cannot expose stale residents from the previous orbit', () => {
  assert.equal(render(3).markers.length, 0)
})
