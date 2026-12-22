import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import vm from 'node:vm'
import * as THREE from 'three'
import ts from '../../node_modules/typescript/lib/typescript.js'

async function load(path, dependencies = {}) {
  const source = await readFile(new URL('../src/' + path, import.meta.url), 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
  const exports = {}
  vm.runInNewContext(code, { exports, require: id => {
    assert.ok(Object.hasOwn(dependencies, id), 'Unexpected dependency ' + id)
    return dependencies[id]
  } })
  return exports
}
const catalog = await load('gifts/catalog.ts')
const { createGiftEffects } = await load('post/cinematic/giftEffects.ts', { three: THREE, '../../gifts/catalog': catalog })
const { giftLight } = await load('post/cinematic/giftLight.ts', { three: THREE })
const gifts = catalog.giftCatalog
  .filter(item => item.available && item.audience.includes('person') && !['fuel', 'build'].includes(item.effect))
  .map(item => item.id)

function bounds(object) {
  const volume = new THREE.Box3().setFromObject(object, true)
  const size = volume.getSize(new THREE.Vector3())
  assert.ok(size.x > 0 && size.y > 0 && size.z > 0 && size.x <= 1.60001 && size.y <= 1.00001 && size.z <= 1.30001)
  assert.ok(Math.abs(volume.min.y) < .00001, 'the sculpture should rest on the floor')
  return volume
}

test('all the direct gifts for a person have distinct solid geometry, with normals and a footprint', () => {
  assert.equal(gifts.length, 21)
  const designs = new Set()
  for (const giftId of gifts) {
    const object = createGiftEffects([{ giftId, quantity: 1 }])
    assert.equal(object.children[0].children[0].name, 'gift:' + giftId)
    bounds(object)
    const shapes = []
    object.traverse(mesh => {
      if (!mesh.isMesh) return
      const { position, normal } = mesh.geometry.attributes
      assert.equal(normal.count, position.count)
      assert.ok(position.array.every(Number.isFinite) && normal.array.every(Number.isFinite))
      assert.equal(mesh.castShadow, true)
      shapes.push([mesh.geometry.type, position.count, mesh.position.toArray(), mesh.scale.toArray()])
    })
    const signature = JSON.stringify(shapes)
    assert.ok(shapes.length > 1 && !designs.has(signature), giftId)
    designs.add(signature)
  }
})

test('one point of light belongs to a physical detail on each gift and disappears before capture', () => {
  const locations = new Set()
  for (const id of gifts) {
    const object = createGiftEffects([{ giftId: id, quantity: 1 }])
    const space = bounds(object).expandByScalar(.035)
    const { dust, update } = giftLight(object)
    const { seed, position } = dust.geometry.attributes
    let sources = 0
    for (let i = 0; i < seed.count; i++) {
      if (seed.getX(i) >= 0) continue
      const point = new THREE.Vector3().fromBufferAttribute(position, i)
      assert.ok(space.containsPoint(point), id + ' glint should sit on the gift')
      const marker = object.getObjectByName('first-light').getWorldPosition(new THREE.Vector3())
      assert.ok(point.distanceTo(marker) < .00001)
      locations.add(point.toArray().map(n => n.toFixed(4)).join(','))
      sources++
    }
    assert.equal(sources, 1, id)
    const hinge = new THREE.Vector3(0,.625,0)
    for (const [time,visible] of [[0,false],[.75,true],[1.35,true],[2.2,true],[5,false],[8.6,true],[9.78,false],[10.8,false]]) {
      update(time,hinge,12)
      assert.equal(dust.visible,visible,id)
      if (visible) assert.equal(dust.material.uniforms.leaving.value, Number(time < 5))
    }
  }
  assert.equal(locations.size, gifts.length)
})

test('a mixed parcel stays within the stage, with separate footprints and at most three copies of each item', () => {
  const object = createGiftEffects(gifts.map(giftId => ({ giftId, quantity: 12 })))
  bounds(object)
  assert.equal(object.children.length, gifts.length * 3)
  const { dust } = giftLight(object)
  assert.equal(dust.geometry.attributes.seed.array.filter(n => n < 0).length, gifts.length * 3)
  const placed = []
  for (const slot of object.children) {
    const volume = new THREE.Box3().setFromObject(slot, true)
    for (const other of placed) assert.equal(volume.intersectsBox(other), false, slot.name)
    placed.push(volume)
  }
})
