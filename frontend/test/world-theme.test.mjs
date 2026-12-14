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

test('new worlds are opt-in data, never relationship-world keys or arbitrary remote assets',()=>{
  const id='w-71a7fce03510', rev='v1796538084000-a09b3b75ed42'
  const data=structuredClone(builtin)
  data.revision=rev
  data.scenes.tide.music=rev+'/tide.mp3'
  data.worlds=[{id,title:['湖畔','The lake'],description:['风','Wind'],hotspot:[180,-85],
    images:Object.fromEntries(['day','sunset','night'].map(phase=>[phase,rev+'/'+id+'-'+phase+'.webp'])),music:rev+'/'+id+'.mp3'}]
  const parsed=parseWorldTheme(validate(structuredClone(data)),'/art/')
  assert.equal(parsed.worlds[0].images.day,'/art/'+data.worlds[0].images.day)
  assert.equal(parsed.scenes.tide.music,'/art/'+data.scenes.tide.music)
  assert.equal(parsed.worlds[0].music,'/art/'+data.worlds[0].music)
  assert.deepEqual(Object.keys(parsed.scenes),Object.keys(builtin.scenes))
  assert.deepEqual(parseWorldTheme(builtin,'/').worlds,[])
  for(const change of [
    d=>d.worlds.push(d.worlds[0]),d=>d.worlds[0].description[0]='<img>',
    d=>d.worlds[0].hotspot[1]=86,d=>d.worlds[0].music='javascript:alert(1)',
    d=>d.worlds[0].images.day=rev+'/tide-day.webp',d=>d.scenes.tide.music=rev+'/cabin.mp3',
  ]) {
    const copy=structuredClone(data)
    change(copy)
    assert.equal(parseWorldTheme(copy,'/'),null,change.toString())
  }
})
