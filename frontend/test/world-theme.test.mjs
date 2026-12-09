import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'
import { checkImage, validate } from '../../deploy/world-themes/themes.mjs'

const root = new URL('../public/world-themes/', import.meta.url)
const builtin = JSON.parse(await readFile(new URL('builtin.json', root), 'utf8'))
const source = await readFile(new URL('../src/world/worldTheme.ts', import.meta.url), 'utf8')
const js = ts.transpileModule(source.split('async function fetchTheme')[0], {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext },
}).outputText
const { parseWorldTheme, publishedRoot } = await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'))

test('the packaged panoramas match the public manifest and the publisher contract', async () => {
  const pack = parseWorldTheme(validate(structuredClone(builtin)), root.href)
  assert.equal(pack.revision, 'builtin')
  const paths = Object.values(pack.scenes).flatMap(scene => Object.values(scene.images))
  assert.equal(new Set(paths).size, 12)
  for (const path of paths) checkImage(await readFile(new URL(path)))
})

test('a published pack can retain an older asset alongside new exposures', () => {
  const data = structuredClone(builtin)
  data.revision = 'v1796538084000-a09b3b75ed42'
  data.scenes.cabin.images.day = data.revision + '/cabin-day.webp'
  const result = parseWorldTheme(data, '/app/world-themes/')
  assert.equal(result.scenes.cabin.images.day, '/app/world-themes/' + data.scenes.cabin.images.day)
  assert.equal(result.scenes.cabin.images.night, '/app/world-themes/builtin/cabin-night.webp')
})

test('published themes cannot redirect the viewer or substitute invalid slots', () => {
  for (const change of [
    d => { d.revision = 'latest' },
    d => { d.scenes.tide.images.night = 'https://example.test/tide-night.webp' },
    d => { d.scenes.tide.images.night = '../tide-night.webp' },
    d => { d.scenes.tide.images.night = 'builtin/tide-day.webp' },
    d => { d.scenes.tide.images.night = 'builtin/cabin-night.webp' },
    d => { d.scenes.courtyard.hotspot[0] = NaN },
    d => { d.scenes.cabin.hotspot[1] = -86 },
    d => { d.scenes.isles.title[0] = '<a>' },
    d => { d.scenes.isles.title[1] = 'a\u202eb' },
    d => { delete d.scenes.cabin },
  ]) {
    const data = structuredClone(builtin)
    change(data)
    assert.equal(parseWorldTheme(data, '/'), null, change.toString())
  }
})

test('only a credential-free HTTPS origin can opt into remote updates', () => {
  for (const origin of [undefined, '', 'http://example.test', 'https://user@example.test', '//example.test', 'https://example.test/app', 'https://example.test/?key=0']) {
    assert.equal(publishedRoot(origin, '/local/'), '/local/')
  }
  assert.equal(publishedRoot('https://app.example.test/', '/local/'), 'https://app.example.test/world-themes/')
})
