import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'

const source = await readFile(new URL('../src/world/panoramaMath.ts', import.meta.url), 'utf8')
const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext } }).outputText
const { daylightWeights, entryView, nearestYaw, placeHotspot, projectPoint } = await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'))

test('time has no midnight discontinuity and always mixes a normalized set of three exposures', () => {
  assert.deepEqual(daylightWeights(0), daylightWeights(24))
  assert.deepEqual(daylightWeights(12), [1, 0, 0])
  assert.deepEqual(daylightWeights(18), [0, 1, 0])
  assert.deepEqual(daylightWeights(23), [0, 0, 1])
  for (let m = -1440; m <= 2880; m++) {
    const weights = daylightWeights(m / 60)
    assert.ok(weights.every(value => value >= 0 && value <= 1))
    assert.ok(Math.abs(weights.reduce((a, b) => a + b) - 1) < 1e-10)
  }
})

test('hotspots follow camera pitch, wrap behind the seam, and disappear outside the frustum', () => {
  const camera = { yaw: 179, pitch: 20, fov: 90 }
  assert.equal(nearestYaw(179, -179), 181)
  assert.equal(nearestYaw(-539, 179), -541)
  assert.ok(projectPoint(camera, [-179, 25], 400, 800).x > 200)
  assert.ok(projectPoint(camera, [-179, 25], 400, 800).y < 400)
  assert.equal(projectPoint(camera, [-1, -20], 400, 800), null)
  assert.equal(projectPoint(camera, [130, 20], 400, 800), null)
  for (const pitch of [-90, 90]) {
    const p = projectPoint({ ...camera, pitch }, [179, pitch], 400, 800)
    assert.deepEqual(p, { x: 200, y: 400 })
  }
})

test('portrait and landscape entries keep the subject in frame and close-ups centre the selected object', () => {
  for (const [width, height] of [[320, 568], [390, 844], [844, 390], [568, 320], [1280, 760]]) {
    for (const [scene, point] of [['tide', [7, 12]], ['cabin', [8, -41]], ['courtyard', [-17, -20]], ['isles', [0, -6]]]) {
      const far = entryView(scene, width, height, false, point)
      const near = entryView(scene, width, height, true, point)
      assert.ok(projectPoint(far, point, width, height), scene)
      assert.equal(near.fov, far.fov * .67)
      assert.deepEqual(projectPoint(near, point, width, height), { x: width / 2, y: height / 2 })
    }
  }
})

test('cabin opens on the room, with the journal label aligned to the V2 projection', () => {
  const journal = [8, -41]
  const camera = entryView('cabin', 390, 844, false, journal)
  assert.deepEqual(camera, { yaw: -5, pitch: -16, fov: 111 })
  const point = projectPoint(camera, journal, 390, 844)
  const spot = placeHotspot(point, {
    width: 390, height: 844, buttonWidth: 123, buttonHeight: 44, headerBottom: 84,
    obstacles: [{ left: 25, right: 226, top: 584 }, { left: 324, right: 368, top: 628 }, { left: 18, right: 372, top: 691 }],
  })
  // With an 8px clearance, a caption reaching 226px would push the pin upwards.
  assert.ok(Math.abs(spot.x - 232.47) < .01)
  assert.equal(spot.y, 584 - 9 - 44)
  const open = placeHotspot(point, { width: 390, height: 844, buttonWidth: 123, buttonHeight: 44, headerBottom: 84, obstacles: [] })
  assert.ok(Math.abs(open.y - 539.82) < .01)
  assert.deepEqual(entryView('cabin', 390, 844, true, journal), { yaw: 8, pitch: -41, fov: 111 * .67 })
})

test('short portrait screens still frame the cabin journal above the large text and time controls', () => {
  const target = [8, -41]
  for (const height of [568, 600, 640, 684]) {
    const point = projectPoint(entryView('cabin', 320, height, false, target), target, 320, height)
    const pin = placeHotspot(point, { width:320, height, buttonWidth:196, buttonHeight:55, headerBottom:68,
      obstacles: [{left:18,right:244,top:height-350}, {left:20,right:300,top:height-181}] })
    assert.ok(pin && pin.y >= 76 && pin.y + 55 <= height-358, String(height))
  }
})

test('the pin stays clear of the bar and overlapping controls, disappearing if too far from its object', () => {
  const layout = { width: 844, height: 390, buttonWidth: 123, buttonHeight: 44, headerBottom: 60,
    obstacles: [{ left: 12, right: 212, top: 265 }, { left: 459, right: 828, top: 221 }] }
  assert.deepEqual(placeHotspot({ x: 3, y: 85 }, layout), { x: 12, y: 68 })
  assert.deepEqual(placeHotspot({ x: 840, y: 245 }, layout), { x: 709, y: 168 })
  assert.deepEqual(placeHotspot({ x: 300, y: 240 }, layout), { x: 282, y: 218 })
  assert.equal(placeHotspot({ x: 750, y: 370 }, layout), null)
  assert.equal(placeHotspot({ x: 750, y: 120 }, { ...layout, headerBottom: 175 }), null)
  assert.equal(placeHotspot({ x: 844, y: 120 }, layout), null)
})
