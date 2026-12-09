import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

const source = await readFile(new URL('../src/world/GuestWorlds.tsx', import.meta.url), 'utf8')
const { outputText } = ts.transpileModule(source, { fileName: 'GuestWorlds.tsx', compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
} })
const require = createRequire(import.meta.url)
const ids = ['courtyard', 'tide', 'isles']

// Exercise the route boundary without an account provider, browser storage, or network.
function harness(night = false) {
  const api = {}, state = [], actions = []
  let position = 0, back
  const modules = {
    'react/jsx-runtime': require('react/jsx-runtime'),
    react: {
      useState(value) {
        const i = position++
        if (!(i in state)) state[i] = value
        return [state[i], next => { state[i] = typeof next === 'function' ? next(state[i]) : next }]
      },
      useRef: current => ({ current }), useLayoutEffect() {}, useContext: () => night,
    },
    '@phosphor-icons/react': { ArrowRight: 'svg' },
    '../atlas/AtlasCarousel': { AtlasCarousel: 'carousel', atlasPlanets: { day: 'day', night: 'night' } },
    '../atlas/worldTransition': { transitionAtlasWorld: (_, navigate) => navigate() },
    '../i18n': { isZh: () => !night, useI18n: () => ({ t: key => key }), WORLD_IDS: ids },
    '../mobile/back': { useBrowserBackStep() {}, useNativeBack: handler => { back = handler } },
    '../ui': { fxPrefs: { calm: true }, I: { Back: 'svg' }, haptic() {}, useStatusTone() {} },
    './WorldView': { WorldView: 'world' },
  }
  runInNewContext(outputText, { exports: api, require: id => id.endsWith('.css') ? {} : modules[id] })
  function render() {
    position = 0
    const tree = api.GuestWorlds({ onSignIn: () => actions.push('login'), onBack: () => actions.push('back') })
    function find(node, type) {
      if (Array.isArray(node)) return node.map(item => find(item, type)).find(Boolean)
      if (!node?.props) return
      return node.type === type ? node.props : find(node.props.children, type)
    }
    return { atlas: find(tree, 'carousel'), room: find(tree, 'world') }
  }
  return { render, actions, back: () => back() }
}

test('guests can enter every public scene without residents, account services or an implicit login', () => {
  const h = harness()
  const { atlas } = h.render()
  assert.equal(atlas.slots, ids)
  assert.equal(atlas.slots[atlas.index], 'tide')
  assert.equal(atlas.images, 'day')
  assert.equal(atlas.residents.length, 0)
  for (const [index, world] of ids.entries()) {
    h.render().atlas.onSelect(index)
    h.render().atlas.onEnter()
    const { room } = h.render()
    assert.equal(room.world, world)
    assert.equal(room.guest, true)
    assert.equal(room.calm, true)
    assert.equal(room.people.length, 0)
    for (const key of ['memoryService', 'serviceContext', 'giftOwner', 'onTalk', 'onGather', 'onStory', 'onGiftReceipt']) {
      assert.equal(room[key], undefined)
    }
    assert.equal(room.visit.manualHour, undefined)
    room.visit.manualHour = 18
    room.onView({ quiet: true })
    assert.equal(h.render().room.visit.manualHour, 18)
    assert.equal(h.render().room.view.quiet, true)
    h.back()
    assert.equal(h.render().atlas.index, index)
  }
  assert.deepEqual(h.actions, [])
  h.back()
  assert.deepEqual(h.actions, ['back'])
})

test('the guest private action hands off to sign-in once and does not create a person', () => {
  const h = harness(true)
  const { atlas } = h.render()
  assert.equal(atlas.images, 'night')
  atlas.onEnter()
  h.render().room.onSeek()
  assert.deepEqual(h.actions, ['login'])
  assert.equal(h.render().room.people.length, 0)
})
