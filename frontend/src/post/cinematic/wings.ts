import * as THREE from "three"
import glass from "../../brand/glass.webp"
import { warmWing, coolWing } from "../../brand/wingContours"

// The centre seam in the launch artwork is tilted. Build each piece in
// hinge coordinates so the fingertips stay open even on a steep upstroke.
const tilt = Math.atan2(15, 63)
const c = Math.cos(tilt),
  s = Math.sin(tilt)
function outline(path: string) {
  const shape = new THREE.Shape()
  const commands = path.match(/[MLCQZ][^MLCQZ]*/g) ?? []
  for (const op of commands) {
    const coords = op.slice(1).trim().split(/ +/).map(Number)
    const point = (i: number): [number, number] => {
      const x = (coords[i] - 543.5) / 800,
        y = (548.5 - coords[i + 1]) / 800
      return [c * x + s * y, -s * x + c * y]
    }
    switch (op[0]) {
      case "M":
        shape.moveTo(...point(0))
        break
      case "L":
        shape.lineTo(...point(0))
        break
      case "C":
        shape.bezierCurveTo(...point(0), ...point(2), ...point(4))
        break
      case "Q":
        shape.quadraticCurveTo(...point(0), ...point(2))
        break
      case "Z":
        shape.closePath()
        break
    }
  }
  return shape
}

function makeWing(
  path: string,
  warm: boolean,
  artwork: { value: THREE.Texture | null },
  ready: { value: number },
) {
  const surface = new THREE.ExtrudeGeometry(outline(path), {
    depth: 0.012,
    bevelThickness: 0.009,
    bevelSize: 0.005,
    bevelSegments: 4,
    curveSegments: 14,
  })
  surface.translate(0, 0, -0.006)
  // The split edges are opaque, with a glass rim and soft coloured interior.
  // Lighting responds to the actual view angle, independent of the backdrop.
  const material = new THREE.ShaderMaterial({
    uniforms: {
      warm: { value: warm ? 1 : 0 },
      lift: { value: 0 },
      light: { value: 0 },
      artwork,
      ready,
    },
    vertexShader: `
      uniform float lift;
      varying vec3 point;
      varying vec3 eye;
      varying vec3 facing;
      void main(){
        vec3 p = position;
        point = p;
        p.z += p.x*p.x*(.29 + lift*.17) + p.x*p.y*.11;
        vec3 n = normal;
        n.xy -= n.z*vec2(p.x*(.58+lift*.34)+p.y*.11, p.x*.11);
        facing = normalMatrix*n;
        vec4 scene = modelViewMatrix*vec4(p,1.);
        eye = -scene.xyz;
        gl_Position = projectionMatrix*scene;
      }`,
    fragmentShader: `
      uniform sampler2D artwork;
      uniform float ready;
      uniform float warm;
      uniform float light;
      varying vec3 point;
      varying vec3 eye;
      varying vec3 facing;
      void main(){
        vec3 n = normalize(facing);
        vec2 q = vec2(abs(point.x),point.y);
        float y = q.y + (warm>.5 ? .16*q.x : -.08*q.x);
        vec3 orange = mix(vec3(.99,.045,.43),vec3(1.,.135,.037),smoothstep(-.42,.04,y));
        orange = mix(orange,vec3(1.,.54,.1),smoothstep(.035,.4,y));
        vec3 blue = mix(vec3(.285,.086,1.),vec3(.064,.21,1.),smoothstep(-.34,.03,y));
        blue = mix(blue,vec3(.117,.77,1.),smoothstep(.02,.43,y));
        vec2 original=mat2(.972806,.231621,-.231621,.972806)*point.xy;
        vec2 uv=vec2(543.5,475.5)/1024.+original*(800./1024.);
        vec3 base = mix(mix(blue,orange,warm), texture2D(artwork,uv).rgb, .94*ready);
        vec3 view = normalize(eye);
        float rim = pow(max(0.,1.-abs(dot(view,n))),2.15);
        float gloss = pow(max(0.,dot(reflect(-view,n),normalize(vec3(-.2,.8,.8)))),6.);
        float caustic = pow(max(0.,1.-abs(y-.13-q.x*.19 + n.x*.14)),13.);
        float vein = 1. - smoothstep(.0,.13,q.x);
        vec3 color = base * (.96+.25*light);
        color += vec3(.66,.81,.96)*gloss*.67 + vec3(.35,.30,.25)*caustic*.38;
        color += (.13 + .22*light)*vein*vec3(1.,.78,.6);
        color = mix(color, vec3(1.,.96,.93), min(.92,rim*1.5));
        gl_FragColor = vec4(color,1.);
        #include <colorspace_fragment>
      }`,
    side: THREE.DoubleSide,
    toneMapped: false,
  })
  return new THREE.Mesh(surface, material)
}

export function makeWings(redraw: () => void) {
  const artwork = { value: null as THREE.Texture | null },
    ready = { value: 0 }
  let disposed = false
  const texture = new THREE.TextureLoader().load(glass, (image) => {
    if (disposed) return
    image.colorSpace = THREE.SRGBColorSpace
    artwork.value = image
    ready.value = 1
    redraw()
  })
  const group = new THREE.Group()
  group.name = "elynear"
  const left = makeWing(warmWing, true, artwork, ready),
    right = makeWing(coolWing, false, artwork, ready)
  left.name = "warm"
  right.name = "cool"
  group.add(left, right)
  const beat = (
    time: number,
    strength: number,
    separation: number,
    light: number,
  ) => {
    const cycle = 2 * Math.PI * (time * 1.58 - 0.105 * Math.sin(time * 3.4))
    const flap = Math.sin(cycle) + Math.sin(2 * cycle + 0.48) * 0.16
    const opening = 0.07 + strength * (0.32 + 0.48 * flap)
    left.rotation.y = opening
    right.rotation.y = -opening
    left.position.x = -separation
    right.position.x = separation
    for (const wing of [left, right]) {
      wing.material.uniforms.lift.value = flap * strength
      wing.material.uniforms.light.value = light
    }
  }
  return {
    group,
    beat,
    tilt,
    dispose() {
      disposed = true
      texture.dispose()
    },
  }
}
