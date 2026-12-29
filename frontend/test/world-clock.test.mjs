import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'

const source = await readFile(new URL('../src/world/WorldClock.tsx', import.meta.url), 'utf8')
const js = ts.transpileModule(source, { fileName: 'WorldClock.tsx', compilerOptions: {
  target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
} }).outputText
const require = createRequire(import.meta.url)
const clockModule = {}
runInNewContext(js, {
  exports: clockModule,
  require: id => id.endsWith('.css') ? {} : require(id),
  Date: class extends Date { constructor() { super(2026, 5, 2, 19, 31) } },
})

function render(visit, zh = true) {
  let clock
  function View() {
    clock = clockModule.useWorldClock(visit, false)
    return createElement(clockModule.WorldClock, { clock, zh })
  }
  const html = renderToStaticMarkup(createElement(View))
  return { clock, html }
}

test('a new visit opens at 10:08 with the full time bar and all five stops', () => {
  const { html, clock } = render({})
  assert.equal(clock.local, false)
  assert.equal(clock.playing, false)
  assert.match(html, /<time>10:08<\/time><span>白昼<\/span>/)
  assert.match(html, /type="range".*max="1440".*value="608"/)
  assert.equal(html.match(/<b><\/b>/g)?.length, 49)
  for (const title of ['午夜', '清晨', '正午', '黄昏', '夜晚']) assert.ok(html.includes('aria-label="' + title + '"'))
  assert.match(html, /class="visit-season-switch" aria-expanded="false"/)
  assert.match(html, /class="visit-clock-play" aria-pressed="false"/)
  assert.match(html, /class="visit-now" aria-pressed="false"/)
})

test('a visit retains manual or device time across remounts while new visits stay independent', () => {
  const visit = {}
  render(visit).clock.choose(18)
  assert.match(render(visit, false).html, /<time>18:00<\/time><span>Dusk<\/span>/)
  render(visit).clock.sync()
  const local = render(visit)
  assert.equal(local.clock.local, true)
  assert.match(local.html, /<time>19:31<\/time><span>月夜<\/span>/)
  local.clock.sync()
  assert.equal(render(visit).clock.local, false)
  assert.equal(render(visit).clock.hour, 19 + 31 / 60)
  assert.equal(render({}).clock.hour, 10 + 8 / 60)
})

test('the right endpoint displays midnight and keeps the thumb at the end of the track', () => {
  const { html } = render({ manualHour: 24 })
  assert.match(html, /<time>00:00<\/time><span>深夜<\/span>/)
  assert.match(render({ manualHour: 0 }).html, /<time>00:00<\/time><span>深夜<\/span>/)
  assert.match(html, /left:100%/)
  assert.match(html, /value="1440"/)
})

test('season follows this visit across clock changes without taking over manual or device time', () => {
  const visit = { manualHour: 18 }
  const start = render(visit)
  assert.equal(start.clock.season, 'original')
  assert.match(start.html, /选择季节，当前为原景/)
  start.clock.chooseSeason('winter')
  const cabin = render(visit, false)
  assert.match(cabin.html, /Choose season, currently Winter/)
  assert.equal(cabin.clock.hour, 18)
  cabin.clock.sync()
  assert.equal(render(visit).clock.season, 'winter')
  render(visit).clock.chooseSeason('original')
  assert.equal(render(visit).clock.local, true)
  assert.equal(render(visit).clock.hour, 19 + 31 / 60)
  assert.equal(render({}).clock.season, 'original')
})
