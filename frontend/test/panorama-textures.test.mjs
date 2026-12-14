import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

const source = await readFile(new URL('../src/world/panoramaGL.ts', import.meta.url), 'utf8')
const js = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText

// Record the actual texture sources passed to WebGL. Error injection covers a
// context with less free GPU memory than its reported RAM tier suggests.
function fixture(deviceMemory, errors = [], maxWidth = 8192) {
  const uploads = [], freed = [], api = {}
  let unit
  const gl = new Proxy({
    NO_ERROR: 0, OUT_OF_MEMORY: 1285, TEXTURE0: 0, TEXTURE3: 3,
    createProgram: () => ({}), createShader: () => ({}), createTexture: () => ({}),
    getProgramParameter: () => true, getParameter: () => maxWidth,
    getError: () => errors.shift() ?? 0,
    activeTexture: index => { unit = index },
    texImage2D(...args) {
      if (unit === 3) return
      if (args.length === 9) freed.push(unit)
      else uploads.push([unit, args[5].naturalWidth ?? args[5].width])
    },
  }, { get: (target, key) => target[key] ?? (() => {}) })
  const ctx = { drawImage() {}, getImageData: () => ({ data: new Uint8Array(256) }) }
  runInNewContext(js, {
    exports: api, require: () => ({}), navigator: { deviceMemory },
    document: { createElement: () => ({ getContext: () => ctx }) },
  })
  const renderer = api.createPanoramaRenderer({ getContext: () => gl })
  return { uploads, freed, renderer, load: (width = 4096) => renderer.upload('tide',
    Array(3).fill({ naturalWidth: width, naturalHeight: width / 2 }), false) }
}

test('inactive light layers use complete placeholders and a late OOM rebuilds previously visible layers', () => {
  const errors = []
  const {renderer, uploads, freed} = fixture(8, errors)
  const sphere = {naturalWidth:4096, naturalHeight:2048}
  const layers = [undefined, undefined, sphere]
  renderer.upload('tide', layers, false)
  assert.deepEqual(uploads, [[2,4096]])
  assert.deepEqual(freed, [0,1])
  layers[0] = sphere
  errors.push(1285)
  renderer.upload('tide', layers, false, 0)
  assert.deepEqual(uploads, [[2,4096],[0,4096],[0,2048],[2,2048]])
  layers[1] = sphere
  renderer.upload('tide', layers, false, 1)
  assert.deepEqual(uploads.slice(4), [[1,2048]])
})

test('GPU budgets apply to every exposure without enlarging packaged artwork', () => {
  for (const [memory, limit] of [[2,2048],[undefined,3072],[4,3072],[8,4096]]) {
    const f = fixture(memory)
    f.load(8192)
    f.load(1774)
    assert.deepEqual(f.uploads, [[0,limit],[1,limit],[2,limit],[0,1774],[1,1774],[2,1774]])
  }
  const hardware = fixture(16, [], 2048)
  hardware.load()
  assert.deepEqual(hardware.uploads, [[0,2048],[1,2048],[2,2048]])
})

test('GPU memory pressure shrinks all three textures, including subsequent scenes', () => {
  const f = fixture(8, [1285])
  f.load()
  f.load()
  assert.deepEqual(f.freed, [0, 1, 2])
  assert.deepEqual(f.uploads.map(entry => entry[1]), [4096,4096,4096,2048,2048,2048,2048,2048,2048])
})

test('a repeated failure, an invalid sphere or a non-memory error returns to the existing fallback', () => {
  const f = fixture(8, [1285, 1285])
  assert.throws(() => f.load(), /upload failed/)
  assert.equal(f.uploads.length, 6)
  const invalid = fixture(8, [1282])
  assert.throws(() => invalid.load(), /upload failed/)
  assert.deepEqual(invalid.freed, [])
  assert.throws(() => fixture(8).load(9000), /full sphere/)
})
