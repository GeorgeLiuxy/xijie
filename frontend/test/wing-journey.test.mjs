import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import * as THREE from "three"
import { giftCatalog } from "../src/gifts/catalog.ts"
import { warmWing, coolWing } from "../src/brand/wingContours.ts"
import {
  beats,
  journeyPhase,
  journeyStory,
  journeySeconds,
} from "../src/gifts/journeyStory.ts"
import {
  sceneLight,
  wingOpening,
  wingPosition,
  floor,
} from "../src/post/cinematic/journeyLight.ts"
import { giftLight } from "../src/post/cinematic/giftLight.ts"

test("the two wing contours rejoin into the original launch mark including both hand silhouettes", async () => {
  const mask = await readFile(
    new URL("../src/auth/auth-launch-mask.svg", import.meta.url),
    "utf8",
  )
  const outline = mask.match(/ d="([^"]+)"/)[1]
  assert.equal(
    warmWing.slice(0, -2) +
      coolWing.replace(/^M551 580/, "").replace(" L536 517 Z", " Z"),
    outline,
  )
})

test("the replay is bounded and the same scenes have day, night and accessible copy in both languages", () => {
  assert.ok(journeySeconds > beats[2] && journeySeconds < 12)
  const direct = giftCatalog.filter(g => g.available && g.audience.includes("person") && !["build", "fuel"].includes(g.effect))
  assert.equal(direct.length, 21)
  for (const [i, at] of beats.entries()) {
    assert.equal(journeyPhase(at), i)
    assert.equal(journeyPhase((beats[i + 1] ?? journeySeconds) - 0.001), i)
    for (const zh of [true, false]) {
      const copy = new Set()
      for (const world of ["tide", "isles", "courtyard"]) {
        for (const gift of [...direct.map(g => g.id), "constructor"]) {
          const { title, detail } = journeyStory(world, i, zh, gift)
          assert.ok(title && detail)
          assert.equal(/[\u4e00-\u9fff]/.test(detail), zh)
          assert.doesNotMatch(
            detail,
            /航班|邮船|运输|装载|快递|卸货|收到|签收|已读|回信|courier|cargo|unload|delivered|received|replied/i,
          )
          copy.add(detail)
        }
      }
      // Previously only the paper gifts had their own departure. Keep a
      // separate, safe fallback for historical or unrecognised identifiers.
      assert.equal(copy.size, i === 0 ? direct.length + 1 : 3)
    }
  }
  assert.match(
    journeyStory("courtyard", 1, true, undefined, true).detail,
    /月光/,
  )
  assert.match(
    journeyStory("courtyard", 1, false, undefined, false).detail,
    /sunlight/,
  )
  assert.equal(journeyPhase(journeySeconds), 2)
})

test("a moving journey starts on the object, while the first still shows the glint and open wings together", () => {
  const gift = new THREE.Group()
  const source = new THREE.Object3D()
  source.name = "first-light"
  gift.add(source)
  const hinge = new THREE.Vector3()
  const moving = giftLight(gift)
  const { rise, glint } = moving.dust.material.uniforms
  const scene = sceneLight("tide")
  for (const t of [0, 0.6, 1.04]) {
    const pos = wingPosition(t, hinge)
    moving.update(t, pos, 12)
    scene.update(t, 0.5, 12, pos, 0, 0.76)
    assert.equal(wingOpening(t, false), 0)
    assert.equal(moving.dust.visible, t > 0)
    if (t > 0) assert.equal(glint.value, 1)
    if (t === 0.6) assert.equal(rise.value, 0)
    if (t === 1.04) assert.ok(rise.value > 0 && rise.value < 1)
    scene.group.traverse((obj) => {
      const u = obj.material?.uniforms
      if (u?.power || u?.intensity) assert.equal((u.power ?? u.intensity).value, 0)
    })
  }
  moving.update(1.35, hinge, 12)
  assert.equal(rise.value, 1)
  assert.ok(wingOpening(1.35, false) > 0 && wingOpening(1.35, false) < 1)
  assert.equal(wingOpening(1.8, false), 1)
  const still = giftLight(gift, true)
  still.update(1.35, hinge, 12)
  assert.equal(wingOpening(1.35, true), 1)
  assert.equal(still.dust.material.uniforms.rise.value, 0)
  assert.ok(still.dust.material.uniforms.glint.value > 0.9)
})

test("wings take a continuous spatial route, dip towards the water and settle above the original gift", () => {
  const a = new THREE.Vector3(),
    b = new THREE.Vector3()
  wingPosition(0, a)
  for (let n = 1; n <= 1080; n++) {
    wingPosition(n / 100, b)
    assert.ok(b.toArray().every(Number.isFinite))
    if (n <= 162) assert.ok(b.y >= .58, "leave air above the tallest object")
    assert.ok(b.distanceTo(a) < 0.04 && b.y > floor)
    a.copy(b)
  }
  assert.ok(a.x > 0.4 && a.y > 0.4 && a.y < 0.7)
  assert.ok(wingPosition(4.6, b).z < -1.5)
  assert.ok(wingPosition(6.2, b).y - floor < 0.29)
  for (const world of ["courtyard", "isles", "tide"]) {
    const effect = sceneLight(world)
    for (const t of [0, 3.25, 6.25, 7.6, 8.6, 9.3, journeySeconds]) {
      effect.update(t, 0.5, 16, wingPosition(t, b), 1, 1)
      effect.group.traverse((object) => {
        if (!object.geometry) return
        assert.ok(
          object.geometry.attributes.position.array.every(Number.isFinite),
        )
        if (object.material.uniforms?.ripple)
          assert.equal(
            object.material.uniforms.ripple.value > 0,
            world === "tide" && t > 5.82 && t < 8.54,
          )
      })
    }
  }
})

test("both real mesh outlines are sampled without moving the gifts, with no sparks in a saved photo", () => {
  const gifts = new THREE.Group()
  for (const x of [-2, 2]) {
    const box = new THREE.Mesh(new THREE.BoxGeometry())
    box.position.x = x
    gifts.add(box)
  }
  const { dust, update } = giftLight(gifts)
  const points = dust.geometry.attributes.position
  assert.ok(points.count > 100)
  assert.equal(points.getX(0) < -1.4, true)
  assert.equal(points.getX(1) > 1.4, true)
  assert.deepEqual(
    gifts.children.map((c) => c.position.x),
    [-2, 2],
  )
  for (const t of [0, 2.5, 5, 7.5, journeySeconds]) {
    const hinge = wingPosition(t, new THREE.Vector3())
    update(t, hinge, 11)
    assert.equal(dust.visible, t === 2.5 || t === 7.5)
    if (dust.visible)
      assert.ok(dust.material.uniforms.hinge.value.equals(hinge))
  }
  assert.equal(
    giftLight(new THREE.Group()).dust.geometry.attributes.position.count,
    0,
  )
})
