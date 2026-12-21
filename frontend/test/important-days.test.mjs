import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import vm from 'node:vm'
import ts from '../../node_modules/typescript/lib/typescript.js'

async function compile(file) {
  const source = await readFile(new URL('../src/' + file + '.ts', import.meta.url), 'utf8')
  return ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText
}
const dates = {}
vm.runInNewContext(await compile('importantDates'), { exports: dates, Date })
const { dateStorageKey, localDay, occasions, parseDates, validMonthDay } = dates
const hook = await compile('useImportantDays')

test('preferences learn locally, respect explicit dates, forget old choices and tolerate damaged scores', () => {
  const { respondToIdea, preferredIdea } = dates
  const options = ['bookmark','visit','letter']
  const today = '2026-12-12', tomorrow = '2026-12-13'
  let state = parseDates(null)
  assert.equal(preferredIdea(options, state, today), 'bookmark')
  state = respondToIdea(state, 'bookmark', 'skip', today)
  assert.equal(preferredIdea(options, state, today), 'visit')
  for (let i = 0; i < 20; i++) state = respondToIdea(state,'letter','open',today)
  state = parseDates(JSON.stringify(state))
  assert.equal(state.ideas.letter, 4)
  assert.equal(preferredIdea(options,state,tomorrow), 'letter')
  assert.equal(preferredIdea([...options,'day'],state,today), 'day')
  assert.equal(preferredIdea(['bookmark','visit'],state,today), 'bookmark')
  for (let i = 0; i < 3; i++) state = respondToIdea(state,'visit','open',today)
  assert.equal(preferredIdea(options,state,tomorrow), 'visit')
  const invalid = parseDates(JSON.stringify({ ...state, ideas:{ visit:1000 } }))
  assert.ok(invalid)
  assert.equal(invalid.ideas, undefined)
})

test('hiding today never changes a preference, including on the first use', () => {
  const today = '2026-12-12', tomorrow = '2026-12-13'
  const options = ['bookmark','visit','letter']
  const fresh = parseDates(null)
  for (const before of [fresh,dates.respondToIdea(fresh,'visit','open',today)]) {
    const type = dates.preferredIdea(options,before,today)
    const saved = dates.respondToIdea(before,type,'hide',today)
    assert.deepEqual({...saved},{...before,hiddenOn:today})
    const later = parseDates(JSON.stringify(saved))
    assert.equal(dates.preferredIdea(options,later,tomorrow), dates.preferredIdea(options,before,tomorrow))
  }
})

test('a viewed or rotated date yields to other ideas until local midnight, even after navigation and reload', () => {
  const { respondToIdea, preferredIdea } = dates
  const today = '2026-12-12', tomorrow = '2026-12-13'
  const options = ['day','bookmark','visit','letter']
  const state = {custom:[],showToday:true}
  for (const action of ['open','skip']) {
    let saved = parseDates(JSON.stringify(respondToIdea(state,'day',action,today)))
    assert.equal(saved.ideas,undefined)
    assert.equal(preferredIdea(options,saved,today),'bookmark')
    saved = parseDates(JSON.stringify(respondToIdea(saved,'bookmark','open',today)))
    assert.equal(preferredIdea(options,saved,today),'visit')
    assert.equal(preferredIdea(options,saved,tomorrow),'day')
    assert.equal(preferredIdea(options.slice(1),saved,tomorrow),'bookmark')
    // Manual selection order stays unchanged, even with a new eligible date.
    assert.deepEqual(options,['day','bookmark','visit','letter'])
    saved = respondToIdea(saved,'letter','open',tomorrow)
    assert.deepEqual(JSON.parse(JSON.stringify(saved.dailyIdeas)),{date:tomorrow,types:['letter']})
  }
})

test('daily ranking stores only a bounded set of categories, damaged metadata leaves dates usable', () => {
  const today = '2026-12-12'
  let settings = parseDates(null)
  for (const id of ['letter','day','visit','letter','bookmark','visit'])
    settings = dates.respondToIdea(settings,id,'open',today)
  assert.deepEqual(JSON.parse(JSON.stringify(settings.dailyIdeas)),{date:today,types:['day','bookmark','visit','letter']})
  const custom = [customDay(randomUUID())]
  for (const dailyIdeas of [{date:today,types:[randomUUID()]},{date:'yesterday',types:['day']},{date:today,types:'day'}]) {
    const parsed = parseDates(JSON.stringify({custom,showToday:true,dailyIdeas}))
    assert.equal(parsed.dailyIdeas,undefined)
    assert.equal(parsed.custom[0].label,custom[0].label)
    assert.equal(parsed.showToday,true)
  }
})

function customDay(person, monthDay = '02-29') {
  return { id: randomUUID(), person, monthDay, label: '第一次看海' }
}

test('a date must be a real MM-DD, with leap day allowed and home reminders off by default', () => {
  for (const val of ['01-01', '02-29', '04-30', '12-31']) assert.equal(validMonthDay(val), true)
  for (const val of ['00-01', '01-00', '2-29', '02-30', '04-31', '13-01', ' 01-01', '2028-02-29']) {
    assert.equal(validMonthDay(val), false, val)
  }
  assert.equal(parseDates(null).showToday, false)
  assert.equal(parseDates(null).custom.length, 0)
  const day = customDay(randomUUID())
  const settings = { custom: [day], hiddenOn: '2028-02-29', showToday: true }
  assert.deepEqual(JSON.parse(JSON.stringify(parseDates(JSON.stringify(settings)))), settings)
  for (const invalid of ['{', 'null', '{"custom":[]}', JSON.stringify({ ...settings, showToday: 'true' }),
    JSON.stringify({ ...settings, hiddenOn: 'tomorrow' }), JSON.stringify({ ...settings, custom: [day, day] })]) {
    assert.equal(parseDates(invalid), undefined)
  }
  for (const patch of [{ person: 'name' }, { id: '1' }, { label: ' ' }, { label: 'x'.repeat(33) }, { monthDay: '11-31' }]) {
    assert.equal(parseDates(JSON.stringify({ ...settings, custom: [{ ...day, ...patch }] })), undefined)
  }
})

test('the next leap birthday, custom date and first anniversary skip 2100 rather than moving to March', () => {
  const owner = { accountId: randomUUID() }
  const person = { id: 12, serverId: randomUUID(), birthday: '02-29', foundAt: +new Date(2096, 1, 29, 14) }
  const list = now => occasions([person], owner, [customDay(person.serverId)], now)
  const first = list(new Date(2096, 1, 29, 23, 59))
  assert.deepEqual(Array.from(first, d => [d.kind, d.remaining]), [
    ['birthday', 0], ['custom', 0], ['meeting', 2921],
  ])
  assert.equal(first[2].years, 8)
  const after = list(new Date(2096, 2, 1))
  assert.deepEqual(Array.from(after, d => d.remaining), [2920, 2920, 2920])
  const nonLeap = list(new Date(2100, 1, 28))
  assert.deepEqual(Array.from(nonLeap, d => d.remaining), [1461, 1461, 1461])
  const arrival = list(new Date(2104, 1, 29))
  assert.deepEqual(Array.from(arrival, d => d.remaining), [0, 0, 0])
  assert.equal(arrival.find(d => d.kind === 'meeting').years, 8)
})

test('local calendar days stay sorted across midnight, the year boundary and daylight saving changes', t => {
  const original = process.env.TZ
  t.after(() => { if (original === undefined) delete process.env.TZ; else process.env.TZ = original })
  process.env.TZ = 'America/New_York'
  const owner = { accountId: randomUUID() }
  const person = { id: 47, serverId: randomUUID(), birthday: '01-02', foundAt: +new Date(2024, 11, 31, 22) }
  const now = new Date('2027-01-01T04:59:00Z')
  assert.equal(localDay(now), '2026-12-31')
  const result = occasions([person], owner, [customDay(person.serverId, '01-01')], now)
  assert.deepEqual(Array.from(result, item => [item.kind, item.remaining, item.years]), [
    ['meeting', 0, 2], ['custom', 1, undefined], ['birthday', 2, undefined],
  ])
  for (const [start, target] of [[new Date(2026, 2, 7, 23), '03-09'], [new Date(2026, 9, 31, 23), '11-02']]) {
    const [first] = occasions([{ ...person, birthday: target }], owner, [], start)
    assert.equal(first.remaining, 2)
  }
})

test('a custom date binds to the stable person in its own namespace, never a reused row or a missing person', () => {
  const id = randomUUID(), remote = { accountId: id }, local = { previewSession: id }
  const person = { id: 1, serverId: randomUUID(), localId: randomUUID() }
  const preview = { id: 1, localId: person.localId }
  const rows = [customDay(person.serverId), customDay(person.localId), customDay(randomUUID())]
  assert.equal(dateStorageKey(remote), 'xijie.days.v1.' + id + '.settings')
  assert.equal(dateStorageKey(local), 'elysium.days.v1.' + id + '.settings')
  assert.equal(dateStorageKey({ accountId: 'name', previewSession: id }), undefined)
  assert.equal(dateStorageKey({ accountId: '00000000-0000-0000-0000-000000000000' }), undefined)
  assert.equal(dateStorageKey({}), undefined)
  const bound = (people, owner) => Array.from(occasions(people, owner, rows, new Date(2031, 0, 1)), d => d.custom.id)
  assert.deepEqual(bound([{ ...person, id: 42 }], remote), [rows[0].id])
  assert.deepEqual(bound([preview], local), [rows[1].id])
  assert.deepEqual(bound([preview], remote), [])
  assert.deepEqual(bound([person], local), [])
})

// Use the real store and the hook's pruning effect. The clock and browser events
// are inert here so there is no live timer or device storage in this test.
function device() {
  const values = new Map(), exports = {}
  const localStorage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  }
  const react = {
    useEffect: run => run(), useMemo: compute => compute(),
    useState: init => [init(), () => {}], useSyncExternalStore: (_, read) => read(),
  }
  const window = Object.assign(new EventTarget(), { setTimeout: () => 1 })
  vm.runInNewContext(hook, { exports, Event, window, localStorage, document: new EventTarget(), clearTimeout: () => {},
    require: name => name === 'react' ? react : name === './importantDates' ? dates : assert.fail(name),
  })
  return { values, localStorage, render: exports.useImportantDays }
}

test('date storage isolates accounts and only retires absent people after an authoritative read', () => {
  const { render, values } = device()
  const a = { accountId: randomUUID() }, b = { accountId: randomUUID() }
  const p = { id: 1, serverId: randomUUID() }, q = { id: 2, serverId: randomUUID() }
  const settings = { showToday: true, custom: [customDay(p.serverId), customDay(q.serverId)] }
  assert.ok(render(a, [p, q], true).save(settings))
  assert.equal(render(b, [p, q], true).items.length, 0)
  assert.equal(render(b, [p, q], true).settings.showToday, false)
  assert.equal(render({ previewSession: a.accountId }, [], true).settings.custom.length, 0)
  assert.equal(render(a, [p], false).items.length, 0)
  assert.deepEqual(JSON.parse(values.get(dateStorageKey(a))), settings)
  assert.equal(render(a, [p], true, false).items.length, 1)
  assert.deepEqual(JSON.parse(values.get(dateStorageKey(a))), settings)
  assert.equal(render(a, [p], true).items.length, 1)
  assert.deepEqual(JSON.parse(values.get(dateStorageKey(a))), { ...settings, custom: [settings.custom[0]] })
  assert.equal(values.size, 1)
})

test('late writes cannot undo a newer edit or erasure, and unavailable storage never reports success', () => {
  const { render, values, localStorage } = device()
  const owner = { accountId: randomUUID() }, key = dateStorageKey(owner)
  const initial = render(owner, [], true)
  const next = { showToday: true, custom: [] }
  assert.ok(initial.save(next))
  assert.equal(initial.save(initial.settings), false)
  assert.deepEqual(JSON.parse(values.get(key)), next)
  const open = render(owner, [], true)
  values.set('xijie.private-drafts-erased.' + owner.accountId, '1')
  values.delete(key)
  assert.equal(open.save(next), false)
  assert.equal(render(owner, [], true).settings, undefined)
  assert.equal(values.has(key), false)
  const other = { accountId: randomUUID() }
  localStorage.setItem = () => { throw Error('quota') }
  assert.equal(render(other, [], true).save(next), false)
  localStorage.getItem = () => { throw Error('blocked') }
  assert.equal(render(other, [], true).settings, undefined)
  assert.equal(render(other, [], true).save(next), false)
})
