import * as THREE from "three"
import type { WorldId } from "../../i18n"

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z)
const fade = (n: number) => THREE.MathUtils.smoothstep(n, 0, 1)
export const floor = -0.73

// A moving replay starts with the chosen gift. The small light reaches the
// meeting point before the two hands open. A still needs both in one frame.
export function wingOpening(time: number, calm: boolean) {
  return calm ? 1 : fade((time - 1.13) / 0.66)
}

// A single spatial curve for the two trailing threads and the wing hinge.
// It leaves the foreground, dips through an arch and glides back over the gift.
const path = new THREE.CatmullRomCurve3([
  // Leave air above the tallest gift, including the tips of an open umbrella.
  v(-0.02, 0.625, 0),
  v(-0.48, 0.81, -0.28),
  v(-1.15, 0.49, -0.94),
  v(-0.73, -0.14, -1.55),
  v(0.25, 0.24, -1.68),
  v(0.05, 0.9, -1.48),
  v(-0.62, 0.43, -0.9),
  v(-0.42, -0.48, -0.43),
  v(0.27, -0.45, -0.35),
  v(1.05, 0.44, -0.26),
  v(0.6, 0.93, 0.05),
  v(0.15, 0.86, 0.06),
  v(0.64, 0.59, 0.05),
])
export function wingPosition(t: number, target: THREE.Vector3) {
  const progress = fade((t - 1.62) / 7.75)
  path.getPoint(progress, target)
  target.y += Math.sin(t * 4.4) * 0.032 + Math.sin(t * 10) * 0.008
  return target
}

const additive = {
  transparent: true,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
  toneMapped: false,
}
function thread(side: number) {
  const count = 72
  const geometry = new THREE.BufferGeometry()
  const points = new THREE.BufferAttribute(
    new Float32Array(count * 6),
    3,
  ).setUsage(THREE.DynamicDrawUsage)
  const uvs = new THREE.BufferAttribute(new Float32Array(count * 4), 2)
  const indices: number[] = []
  for (let i = 0; i < count; i++) {
    uvs.setXY(i * 2, i / (count - 1), 0)
    uvs.setXY(i * 2 + 1, i / (count - 1), 1)
    const k = i * 2
    if (i) indices.push(k - 2, k - 1, k, k - 1, k + 1, k)
  }
  geometry.setAttribute("position", points)
  geometry.setAttribute("uv", uvs)
  geometry.setIndex(indices)
  const obj = new THREE.Mesh(
    geometry,
    new THREE.ShaderMaterial({
      ...additive,
      side: THREE.DoubleSide,
      uniforms: {
        color: { value: new THREE.Color(side < 0 ? 0xffaa67 : 0x89dfff) },
        intensity: { value: 1 },
      },
      vertexShader: `
    varying vec2 coords;
    void main(){
      coords=uv;
      gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
    }`,
      fragmentShader: `
    uniform vec3 color;
    uniform float intensity;
    varying vec2 coords;
    void main(){
      float edge=abs(coords.y*2.-1.);
      float core=exp(-135.*edge*edge);
      float shine=pow(1.-edge,2.)*.29;
      gl_FragColor=vec4(color+core*vec3(.59,.37,.24),intensity*(core+shine)*pow(1.-coords.x,1.2));
    }`,
    }),
  )
  obj.frustumCulled = false
  obj.material.forceSinglePass = true
  const a = new THREE.Vector3(),
    b = new THREE.Vector3()
  function point(t: number, p: THREE.Vector3) {
    wingPosition(t, p)
    const intro = 1 - fade((t - 0.05) / 1.6)
    p.x += side * (Math.sin(t * 4.1) * 0.065 + 0.98 * intro)
    p.y -= intro * (0.48 * intro - 0.1)
    return p
  }
  const draw = (t: number, accent: number, opening: number) => {
    obj.material.uniforms.intensity.value =
      opening * (1 - fade((t - 8.3) / 2.4)) * (0.95 + 0.5 * accent)
    for (let i = 0; i < count; i++) {
      const k = i / (count - 1),
        tick = t - k * 1.24
      point(tick, a)
      point(tick - 0.05, b)
      const dx = b.x - a.x,
        dy = b.y - a.y
      const width =
        ((0.05 + 0.025 * accent) * (1 - 0.72 * k)) /
        Math.max(0.00001, Math.hypot(dx, dy))
      points.setXYZ(i * 2, a.x + dy * width, a.y - dx * width, a.z)
      points.setXYZ(i * 2 + 1, a.x - dy * width, a.y + dx * width, a.z)
    }
    points.needsUpdate = true
  }
  return { obj, draw }
}

// Light scattered on the ground anchors the sculpture without putting it
// on a pedestal or inventing a location in the user's personal space.
function stillWater() {
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      time: { value: 0 },
      opacity: { value: 1 },
      ripple: { value: 0 },
      warm: { value: 0 },
    },
    vertexShader: `
      varying vec2 point;
      void main(){
        point=position.xy;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
      }`,
    fragmentShader: `
      uniform float time, opacity, ripple, warm;
      varying vec2 point;
      void main(){
        float r=length(point);
        float base=exp(-r*r*3.3);
        float contact=exp(-r*r*11.);
        float waves=0.;
        for(int i=0;i<3;i++){
          float span=time*.39-float(i)*.14;
          if(span<0. || span>=1.) continue;
          float d=abs(r-.1-span*1.38);
          waves += (1.-smoothstep(.0,.025,d))*(1.-span);
        }
        // Only an actual wing dip can leave rings. Elsewhere keep the contact
        // shadow and a little diffuse light, even in the final photograph.
        float reflected=waves*ripple;
        float alpha=opacity*(base*.24+contact*.66)+reflected;
        vec3 tint=mix(vec3(.55,.87,.99),vec3(1.,.70,.32),warm);
        vec3 ground=mix(tint,vec3(.045,.024,.024),contact);
        gl_FragColor=vec4(mix(ground,vec3(.91,.95,1.),min(1.,reflected*2.)),min(1.,alpha));
        #include <colorspace_fragment>
      }`,
  })
  material.forceSinglePass = true
  const disc = new THREE.Mesh(new THREE.PlaneGeometry(5, 5), material)
  disc.rotation.x = -Math.PI * 0.5
  disc.position.y = floor - 0.006
  return disc
}

function fireflies(world: WorldId) {
  const count = 104,
    geometry = new THREE.BufferGeometry()
  const points = new THREE.BufferAttribute(
    new Float32Array(count * 3),
    3,
  ).setUsage(THREE.DynamicDrawUsage)
  const intensity = new THREE.BufferAttribute(
    new Float32Array(count),
    1,
  ).setUsage(THREE.DynamicDrawUsage)
  geometry.setAttribute("position", points)
  geometry.setAttribute("aSize", intensity)
  const clouds = new THREE.Points(
    geometry,
    new THREE.ShaderMaterial({
      ...additive,
      uniforms: {
        pixel: { value: 1 },
        accent: {
          value: new THREE.Color(world === "tide" ? 0x92eeff : 0xffda92),
        },
      },
      vertexShader: `
      attribute float aSize;
      uniform float pixel;
      varying float amount;
      void main(){
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
        amount=min(1.,aSize);
        gl_PointSize=clamp(pixel*aSize*6./gl_Position.w,1.,72.);
      }`,
      fragmentShader: `
      uniform vec3 accent;
      varying float amount;
      void main(){
        vec2 q=gl_PointCoord-.5;
        float r=length(q);
        float flare=exp(-sqrt(abs(q.x*q.y))*36.)*max(0.,1.-r*2.);
        float alpha=exp(-r*r*142.)+.29*exp(-r*r*12.)+.69*flare;
        gl_FragColor=vec4(accent+vec3(.35,.3,.24),alpha*amount);
      }`,
    }),
  )
  clouds.frustumCulled = false
  const tmp = new THREE.Vector3()
  return {
    clouds,
    draw(t: number, boost: number, scale: number, opening: number) {
      clouds.material.uniforms.pixel.value = scale
      for (let i = 0; i < count; i++) {
        const n = (i * 0.618034) % 1
        const glow = 0.6 + 0.4 * Math.sin(i * 67.3 + t * (1.6 + n))
        if (i < 50) {
          const age = (n + t * 0.68) % 1
          wingPosition(t - 1.55 * age, tmp)
          const d = 0.23 * age + 0.025
          points.setXYZ(
            i,
            tmp.x + Math.sin(i * 813) * d,
            tmp.y + Math.cos(i * 61) * d - age * 0.13,
            tmp.z + 0.12 * Math.sin(i * 8),
          )
          intensity.setX(i, opening * (0.7 + boost) * glow * (1 - age) * 1.5)
        } else {
          points.setXYZ(
            i,
            (n - 0.5) * 4 + 0.07 * Math.sin(t + i),
            ((i * 97.61 + t * 0.047) % 4) - 2,
            Math.cos(i * 39.7) * 2 - 1.5,
          )
          intensity.setX(
            i,
            (0.26 + 0.74 * opening) * glow * (i % 9 === 2 ? 1.9 : 0.82),
          )
        }
      }
      points.needsUpdate = true
      intensity.needsUpdate = true
    },
  }
}

// A slight fold along the vein catches the directional lights as each
// leaf turns. The leaves stay behind the subject and drift out of frame.
function foliage() {
  const geo = new THREE.BufferGeometry()
  geo.setAttribute(
    "position",
    new THREE.Float32BufferAttribute(
      [
        -0.11, 0, -0.008, -0.04, 0.035, 0, 0.035, 0.029, 0.004, 0.11, -0.008,
        0.009, 0.036, -0.034, -0.003, -0.047, -0.027, 0, -0.008, 0, 0.02,
      ],
      3,
    ),
  )
  geo.setIndex([6, 1, 0, 6, 2, 1, 6, 3, 2, 6, 4, 3, 6, 5, 4, 6, 0, 5])
  geo.computeVertexNormals()
  const materials = [0xa0ab55, 0xd69845, 0xe7cd6f].map(
    (color) =>
      new THREE.MeshStandardMaterial({
        color,
        side: THREE.DoubleSide,
        roughness: 0.76,
      }),
  )
  const leaves = Array.from(
    { length: 11 },
    (_, i) => new THREE.Mesh(geo, materials[i % materials.length]),
  )
  const group = new THREE.Group()
  group.add(...leaves)
  return {
    group,
    update(t: number) {
      for (let i = 0; i < leaves.length; i++) {
        const leaf = leaves[i],
          d = t * 1.7 + i * 7.37
        const lifetime = (t * 0.126 + i * 0.384) % 1
        const amplitude = 0.18 + Math.sin(i * 13) * 0.07
        leaf.position.set(
          (((i * 0.618) % 1) - 0.5) * 3.7 + amplitude * Math.sin(d),
          2.28 - 3.12 * lifetime + 0.064 * Math.cos(d * 2),
          -0.62 - 0.78 * (1 + Math.sin(i * 15)) + 0.14 * Math.sin(d * 0.74),
        )
        leaf.rotation.set(
          0.48 + 0.62 * Math.cos(0.97 * d),
          0.7 * Math.sin(d),
          0.49 * Math.sin(d * 0.93) + 0.35 * Math.cos(i),
        )
        leaf.scale.setScalar(
          (0.58 + (i % 5) * 0.14) *
            fade(lifetime * 8) *
            fade((1 - lifetime) * 6),
        )
      }
    },
  }
}

function glow(star = false) {
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.ShaderMaterial({
      ...additive,
      uniforms: { power: { value: 0.75 }, star: { value: star ? 1 : 0 } },
      vertexShader: `
      varying vec2 point;
      void main(){
        point=position.xy;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
      }`,
      fragmentShader: `
      uniform float power,star;
      varying vec2 point;
      void main(){
        float r=length(point);
        vec3 a=mix(vec3(1.,.44,.18),vec3(.28,.61,1.),smoothstep(-.08,.13,point.x));
        float rays = star*exp(-31.*sqrt(abs(point.x*point.y)));
        gl_FragColor=vec4(a+vec3(rays),power*(rays+.72*exp(-23.*r*r)+.26*exp(-9.*r*r))*(1.-smoothstep(.35,.5,r)));
      }`,
    }),
  )
  return mesh
}

export function sceneLight(world: WorldId) {
  const group = new THREE.Group()
  const warm = thread(-1),
    cool = thread(1),
    flies = fireflies(world)
  const halo = glow(),
    disc = stillWater()
  const trees = world === "courtyard" ? foliage() : undefined
  if (trees) group.add(trees.group)
  const star = glow(true)
  star.position.set(0.965, 0.72, -0.18)
  star.scale.setScalar(0.35)
  star.visible = world === "isles"
  group.add(warm.obj, cool.obj, flies.clouds, halo, disc, star)
  function update(
    time: number,
    boost: number,
    scale: number,
    position: THREE.Vector3,
    size: number,
    giftScale: number,
    opening = wingOpening(time, false),
  ) {
    trees?.update(time)
    warm.draw(time, boost, opening)
    cool.draw(time, boost, opening)
    flies.draw(time, boost, scale, opening)
    halo.visible = opening > 0
    halo.position.copy(position)
    halo.position.z -= 0.11
    halo.scale.setScalar(Math.max(0.001, size * 1.63))
    halo.material.uniforms.power.value = opening * (0.79 + boost * 0.45)
    star.material.uniforms.power.value =
      fade((time - 8.7) / 0.8) * (1.3 + 0.3 * Math.sin(time * 5))
    const water = disc.material.uniforms
    water.time.value = time - 5.97
    // A single disturbance as the lower wingtip dips. No water in the trees or clouds.
    water.ripple.value =
      world === "tide"
        ? 0.9 * fade((time - 5.82) / 0.27) * (1 - fade((time - 7.08) / 1.46))
        : 0
    water.warm.value = world === "tide" ? 0.13 : 0.89
    disc.position.z = world === "tide" ? -0.38 * (1 - giftScale) : 0
    water.opacity.value = giftScale
    disc.scale.setScalar(0.7 + giftScale * 0.37)
  }
  return { group, update }
}
