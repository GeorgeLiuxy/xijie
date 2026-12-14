import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

async function load(file) {
  const source = await readFile(new URL('../src/' + file, import.meta.url), 'utf8')
  const exports = {}
  runInNewContext(ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText, { exports })
  return exports
}
const { searchWorlds } = await load('atlas/worldSearch.ts')
const { worldPlaces } = await load('world/sceneTitles.ts')
const { scenes } = JSON.parse(await readFile(new URL('../public/world-themes/builtin.json', import.meta.url), 'utf8'))
const worlds = ['courtyard', 'tide', 'isles'].map((id, index) => ({
  id, name: ['日光庭院', '潮汐回廊', '折光星屿'][index],
  law: ['黄昏', '潮水', '浮岛'][index], code: 'ELY·0' + (index + 1), places: worldPlaces[id],
}))
const people = [{ world: 'tide', name: '小舟', relation: '同学' }]
const find = (query, options) => searchWorlds(worlds, people, query, options)

test('all packaged panorama titles resolve to the owning world in either language', () => {
  for (const [id, scene] of Object.entries(scenes)) {
    for (const name of scene.title) {
      const matches = find(name)
      assert.equal(matches.length, 1, name)
      assert.equal(matches[0].world.id, id === 'cabin' ? 'tide' : id)
      assert.deepEqual([...matches[0].place], scene.title)
    }
  }
  assert.equal(find('渡口')[0].world.id, 'tide')
  assert.equal(find('船舱')[0].world.id, 'tide')
  assert.equal(find('云站')[0].world.id, 'isles')
  assert.equal(find('ＣＬＯＵＤＢＲＩＤＧＥ')[0].world.id, 'isles')
})

test('place clues preserve resident, code, connected-only and ordering constraints', () => {
  const mixed = find('同学 cabin', { connectedOnly: true })
  assert.equal(mixed[0].residentCount, 1)
  assert.equal(mixed[0].place[0], scenes.cabin.title[0])
  assert.equal(find('云站', { connectedOnly: true }).length, 0)
  assert.equal(find('小舟 云站').length, 0)
  assert.equal(find('ELY-02')[0].world.id, 'tide')
  assert.equal(find('ELY-2').length, 0)
  assert.equal(find('潮水')[0].place, undefined)
  assert.equal(find('旧院 云站').length, 0)
  assert.equal(find('地中海橘园').length, 0)
  assert.equal(find('!!!').length, 0)
  assert.deepEqual(Array.from(find('', { currentWorld: 'isles' }), hit => hit.world.id), ['isles', 'courtyard', 'tide'])
})
